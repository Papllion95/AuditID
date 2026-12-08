/**
 * Host half of the music-id (听歌识曲) bundle: HTTP routes for the panel and
 * one Agent tool, both backed by lib/service.js.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import path from 'node:path';
import { createMusicIdService } from './service.js';
import { chooseSavePath, downloadTo, parseSize, resolvePlayable, resolveUrl, sameSong, searchSong, suggestedFileName, DownloadError } from './download.js';

const ROUTE_BASE = '/plugins/dsh-music-id/api';
const BODY_LIMIT_BYTES = 8 * 1024;

const pluginDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.env.MUSICID_PLUGIN_DIR = pluginDir;

/** Refuse to fetch anything that is not a public http(s) host. */
function isPublicUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname;
    if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function withWebAdmission(route, admission) {
  return {
    ...route,
    handler: (req, res) => {
      const rejection = admission()?.(req);
      if (rejection === undefined) return route.handler(req, res);
      res.writeHead(rejection, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: rejection === 401 ? 'unauthorized' : 'forbidden' }));
      return undefined;
    },
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > BODY_LIMIT_BYTES) {
        fail(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('请求体必须是 JSON 对象'), { status: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 }));
      }
    });
    req.on('error', fail);
  });
}

function describeEntry(entry) {
  if (!entry) return '还没有识别记录';
  if (entry.silent) return '刚才没有采集到声音（系统没有在放东西？）';
  if (!entry.songs?.length) return '没有认出来，换个时间点再试一次';
  const [top] = entry.songs;
  return `${top.title}${top.artist ? ` — ${top.artist}` : ''}（${top.votes ?? 1} 票${top.confidence === 'high' ? '，高置信' : ''}）`;
}

export function apply(ctx) {
  let webAdmission;
  ctx.inject(['connection'], (connectionCtx) => {
    webAdmission = (request) => connectionCtx.connection.requestRejection(request);
  });

  const service = createMusicIdService({
    pluginDir,
    dataDir: process.env.MUSICID_DATA ?? path.join(homedir(), '.dsh', 'music-id'),
  });

  ctx.inject(['tools'], (toolsCtx) => {
    try {
      ctx.effect(
        () =>
          toolsCtx.tools.register({
            name: 'music_id_listen',
            description:
              '识别 Mac 上正在播放的声音是什么歌：抓取系统音频 15 秒，用 Shazam 与网易云双引擎对多个窗口投票。返回歌名、歌手、封面、来源与置信度。',
            parameters: {
              seconds: {
                type: 'number',
                description: '采集时长（秒），默认 15，范围 6–25',
              },
            },
            output: {
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  title: { type: 'string' },
                  artist: { type: 'string' },
                  source: { type: 'string' },
                  confidence: { type: 'string' },
                  artwork_url: { type: 'string' },
                  external_url: { type: 'string' },
                  silent: { type: 'boolean' },
                  candidates: { type: 'array' },
                },
              },
              render: (_args, value) => [{ type: 'text', text: describeEntry({ songs: value?.title ? [value] : [], silent: value?.silent }) }],
            },
            execute: async (args) => {
              const requested = Number(args?.seconds);
              const seconds = Number.isFinite(requested) ? Math.min(25, Math.max(6, requested)) : 15;
              const { entry } = await service.listen(seconds);
              const [top] = entry.songs ?? [];
              return {
                title: top?.title ?? '',
                artist: top?.artist ?? '',
                source: top?.source ?? '',
                confidence: top?.confidence ?? '',
                artwork_url: top?.artwork_url ?? '',
                external_url: top?.external_url ?? '',
                silent: Boolean(entry.silent),
                candidates: entry.songs ?? [],
              };
            },
          }),
        'music-id: listen tool',
      );
    } catch (error) {
      ctx.logger?.warn?.(`music-id: 注册工具失败：${error?.message ?? String(error)}`);
    }
  });

  ctx.inject(['webServer'], (webCtx) => {
    const register = (route) => withWebAdmission(route, () => webAdmission);

    const routes = {
      state: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/state`,
        handler: async (req, res) => {
          if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
          sendJson(res, 200, { ok: true, ...service.state() });
        },
      }),
      listen: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/listen`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            const requested = Number(body.seconds);
            const seconds = Number.isFinite(requested) ? Math.min(25, Math.max(6, requested)) : 15;
            const result = await service.listen(seconds);
            sendJson(res, 200, { ok: true, entry: result.entry, state: result.state });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error), state: service.state() });
          }
        },
      }),
      clear: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/clear`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          sendJson(res, 200, { ok: true, state: service.clear() });
        },
      }),
      forget: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/forget`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            if (!body.id) return sendJson(res, 400, { error: '缺少 id' });
            sendJson(res, 200, { ok: true, state: service.forget(body.id) });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
      search: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/search`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            const result = await searchSong({ title: body.title, artist: body.artist });
            sendJson(res, 200, { ok: true, ...result });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
      savePath: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/save-path`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            const format = body.format === 'mp3' ? 'mp3' : 'flac';
            const defaultName = suggestedFileName(body.title, body.artist, format);
            const chosen = await chooseSavePath({ defaultName, directory: body.directory, target: body.path });
            sendJson(res, 200, { ok: true, path: chosen, cancelled: chosen === null, defaultName });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
      download: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/download`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            const target = String(body.path ?? '').trim();
            if (!target || !path.isAbsolute(target)) throw new DownloadError('保存路径不合法');
            const format = body.format === 'mp3' ? 'mp3' : 'flac';
            const match = body.match;
            if (!match?.platform || !match?.id) throw new DownloadError('缺少曲目信息');
            // Always resolve with a bitrate the site actually offered for this
            // format — a mismatched bitrate can come back as a short preview.
            const offered = (match.formats ?? []).filter((entry) => entry.format === format);
            const wanted = offered.find((entry) => String(entry.bitrate) === String(body.bitrate)) ?? offered[0];
            const bitrate = wanted?.bitrate ?? (format === 'flac' ? '2000' : '320');
            // Re-resolve right before downloading: the site's URLs expire.
            let url = body.url;
            if (!url || !isPublicUrl(url)) {
              try {
                url = await resolveUrl(match, format, bitrate);
              } catch (resolveError) {
                // The site's sign/time expire; search again and retry once.
                const again = await searchSong({ title: body.title, artist: body.artist });
                const fresh = (again.matches ?? []).find((item) => item.platform === match.platform && item.id === match.id) ?? again.best;
                if (!fresh) throw resolveError;
                url = await resolveUrl(fresh, format, bitrate);
              }
            }
            if (!isPublicUrl(url)) throw new DownloadError('站点返回的下载地址不可信');
            const saved = await downloadTo(url, target);
            // The site sometimes hands back a short preview; compare with the
            // size it advertised and drop the file instead of pretending.
            const expected = parseSize(wanted?.size);
            if (expected > 0 && saved.bytes < expected * 0.6) {
              rmSync(saved.path, { force: true });
              throw new DownloadError('站点返回的是试听片段而不是完整文件，换个候选或音质再试');
            }
            sendJson(res, 200, { ok: true, ...saved });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
      preview: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/preview`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            if (!body.title) throw new DownloadError('缺少歌名');
            const found = await searchSong({ title: body.title, artist: body.artist });
            const candidates = (found.matches ?? []).filter((entry) => entry.score >= 60);
            if (candidates.length === 0) {
              return sendJson(res, 200, {
                ok: false,
                reason: 'empty',
                error: '暂无版权或暂无资源',
                detail: '站内没有搜到这首歌。',
              });
            }
            const playable = await resolvePlayable(candidates);
            if (!playable) {
              return sendJson(res, 200, {
                ok: false,
                reason: 'unavailable',
                error: '暂无版权或暂无资源',
                detail: '搜到了同名歌曲，但站内没有可播放的音源。',
              });
            }
            if (!isPublicUrl(playable.url)) throw new DownloadError('试听地址不可用');
            const mismatch = !sameSong(body.title, playable.match.title);
            sendJson(res, 200, {
              ok: true,
              url: playable.url,
              format: playable.format,
              title: playable.match.title,
              artist: playable.match.artist,
              duration: playable.match.duration,
              cover: playable.match.cover,
              requestedTitle: body.title,
              mismatch,
              note: mismatch
                ? '这是站内最接近的版本，和识别结果可能不完全一致'
                : '第三方音源，可能与识别结果略有出入',
            });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
      reveal: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/reveal`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJsonBody(req);
            const target = String(body.path ?? '').trim();
            if (!target || !path.isAbsolute(target)) throw new DownloadError('路径不合法');
            await new Promise((resolve, reject) => {
              const child = spawn('open', ['-R', target], { stdio: 'ignore' });
              child.on('error', reject);
              child.on('close', (code) => (code === 0 ? resolve() : reject(new DownloadError(`open -R 退出码 ${code}`))));
            });
            sendJson(res, 200, { ok: true });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
      permissions: register({
        kind: 'exact',
        path: `${ROUTE_BASE}/permissions`,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            await service.openPermissionSettings();
            sendJson(res, 200, { ok: true });
          } catch (error) {
            sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
          }
        },
      }),
    };

    for (const [label, route] of Object.entries(routes)) {
      ctx.effect(() => webCtx.webServer.register(route), `music-id: ${label} route`);
    }
  });
}

export const name = 'dsh-music-id';
