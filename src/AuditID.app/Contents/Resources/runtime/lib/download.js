/**
 * Host half of "download the recognized song from flac.music.hi.cn".
 *
 * The site is a small aggregator (kuwo / wyy backends) that exposes its own UI
 * calls as `POST /ajax.php?act=<action>` with form bodies:
 *   act=search  { platform, keyword, page, size } -> data.list[]
 *   act=getUrl  { platform, songid, format, bitrate, time, sign } -> data.url
 * The returned URL is a plain CDN link (kuwo / migu), no cookies needed.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const SITE = 'https://flac.music.hi.cn';
const TIMEOUT_MS = 25_000;

export class DownloadError extends Error {}

function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, ' ')
    .replace(/\b(feat|ft|remix|live|inst|伴奏|纯音乐)\b\.?.*$/i, ' ')
    .replace(/[\s\-_—·.,，。!！?？'"“”‘’/\\]+/g, '');
}

function scoreMatch(item, title, artist) {
  const wantTitle = normalize(title);
  const wantArtist = normalize(artist);
  const gotTitle = normalize(item.name);
  const gotArtist = normalize(item.artist);
  let score = 0;
  if (wantTitle && gotTitle === wantTitle) score += 100;
  else if (wantTitle && (gotTitle.includes(wantTitle) || wantTitle.includes(gotTitle))) score += 45;
  else if (wantTitle) score -= 30;
  if (wantArtist && gotArtist === wantArtist) score += 70;
  else if (wantArtist && (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist))) score += 30;
  if ((item.minfo ?? []).some((entry) => entry.format === 'flac')) score += 15;
  return score;
}

async function siteFetch(action, form) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(form)) body.append(key, value == null ? '' : String(value));
  const response = await fetch(`${SITE}/ajax.php?act=${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      referer: `${SITE}/`,
      origin: SITE,
    },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new DownloadError(`站点返回 HTTP ${response.status}`);
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== 'object') throw new DownloadError('站点返回的不是 JSON');
  if (payload.code !== 0) throw new DownloadError(payload.msg || `站点错误码 ${payload.code}`);
  return payload.data ?? {};
}

/* ---------------------------------------------------------------------------
 * 「付费提示音」过滤
 *
 * 聚合站偶尔不返回歌曲，而是返回一段十几秒的语音播报（「该歌曲需付费收听…」）。
 * 它不是错误码，就是一个 200 + 76KB 的 mp3，URL 长得和正常音频几乎一样，
 * 只有文件名是纯数字。播出来用户听到的是机器念白，下载下来是一个 76KB 的
 * 假文件。约每十次遇到一次，随机。
 *
 * 三条判据，命中任意一条就换下一个候选：
 *   ① 文件名是纯数字（正常是 M500002BamVb2VHZi0 这种带字母的 ID）
 *   ② 实际 Content-Length 与站点声明的 size 差 35% 以上
 *   ③ 按时长折算的码率低于 64kbps（正常 mp3 是 128 / 320）
 * ------------------------------------------------------------------------- */

const ANNOUNCEMENT_NAME = /\/\d+\.(mp3|flac|m4a)$/i;

/** HEAD 一次拿 Content-Length；拿不到就返回 0（单条判据拿不到不否掉候选）。 */
export async function probeLength(url) {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      headers: { referer: SITE + '/', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) dsh-music-id' },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return 0;
    return Number(response.headers.get('content-length')) || 0;
  } catch {
    return 0;
  }
}

/**
 * 这个直链像不像播报片段。bytes 是探到的真实长度，duration 是站点给的歌曲时长；
 * 没有时长时判据 ③ 自动跳过。下载侧也用同一个函数复检一遍。
 */
export function looksLikeAnnouncement(url, { bytes = 0, duration = 0 } = {}) {
  if (ANNOUNCEMENT_NAME.test(String(url))) return true;
  if (!bytes) return false;
  if (duration >= 60) {
    const kbps = (bytes * 8) / (duration * 1000);
    if (kbps < 64) return true;
  }
  return false;
}

/** 站点声明的 size 和实际 Content-Length 差太多 → 这个直链不是那首歌。 */
function sizeMismatch(declaredBytes, actualBytes) {
  if (!declaredBytes || !actualBytes) return false;
  return Math.abs(actualBytes - declaredBytes) / declaredBytes > 0.35;
}

/**
 * Try the candidates in order until one of them resolves to a playable URL.
 * Returns null when the site has nothing playable for any of them.
 *
 * 1.9.11：拿到 URL 不再直接返回，先探一次长度做三项校验，不过就 continue ——
 * 老版本「第一个能拿到 URL 的就赢」正是播报片段能被播出来的原因。
 */
export async function resolvePlayable(matches) {
  for (const match of matches) {
    const formats = match.formats ?? [];
    const ordered = [
      ...formats.filter((entry) => entry.format === 'mp3'),
      ...formats.filter((entry) => entry.format !== 'mp3'),
    ];
    for (const entry of ordered) {
      try {
        const url = await resolveUrl(match, entry.format, entry.bitrate);
        if (!url) continue;
        if (ANNOUNCEMENT_NAME.test(url)) continue;
        const bytes = await probeLength(url);
        if (sizeMismatch(parseSize(entry.size), bytes)) continue;
        if (looksLikeAnnouncement(url, { bytes, duration: Number(match.duration) || 0 })) continue;
        return { url, match, format: entry.format, bytes: bytes || parseSize(entry.size) };
      } catch {
        // This candidate cannot be played; move on to the next one.
      }
    }
  }
  return null;
}

const strip = (value) => String(value || '').toLowerCase().replace(/[\s\-_\(\)\[\]【】,，.。!！?？'"]+/g, '');

/** Rough comparison so the panel can warn when the audio is a different version. */
export function sameSong(a, b) {
  const left = strip(a);
  const right = strip(b);
  if (!left || !right) return true;
  return left.includes(right) || right.includes(left);
}

/** Search both backends and return the candidates, best first. */
/** Keep one chip per format+bitrate; drop the "0k" placeholders the site sometimes returns. */
function normalizeFormats(minfo = []) {
  const seen = new Map();
  for (const entry of Array.isArray(minfo) ? minfo : []) {
    const format = entry?.format === 'flac' ? 'flac' : entry?.format === 'mp3' ? 'mp3' : null;
    const bitrate = String(entry?.bitrate ?? '').trim();
    if (!format || !bitrate || bitrate === '0') continue;
    if (!seen.has(`${format}:${bitrate}`)) seen.set(`${format}:${bitrate}`, { format, bitrate, size: entry.size ?? '' });
  }
  const rank = (entry) => (entry.format === 'flac' ? 0 : 1);
  const numeric = (value) => Number(String(value).replace(/[^\d.]/g, '')) || 0;
  return [...seen.values()].sort(
    (a, b) => rank(a) - rank(b) || numeric(b.bitrate) - numeric(a.bitrate) || numeric(b.size) - numeric(a.size),
  );
}

export async function searchSong({ title, artist }) {
  const keyword = [title, artist].filter(Boolean).join(' ').trim();
  if (!keyword) throw new DownloadError('没有歌名可以用来搜索');
  // 这个搜索站会间歇性返回空列表（不是报错，是 200 + 空 list），实测同一首歌
  // 连发五次有两次一条都搜不到。以前这个空结果一路传到界面就成了「暂无版权
  // 或暂无资源」—— 一句假话，用户会以为这首歌真的没有。空手而归时重试两轮，
  // 每轮两个平台都试，只有全都拿不回东西才算真的没有。
  const collected = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 220 * attempt));
    for (const platform of ['kuwo', 'wyy']) {
      try {
        const data = await siteFetch('search', { platform, keyword, page: 1, size: 20 });
        for (const item of Array.isArray(data.list) ? data.list : []) {
          collected.push({ ...item, platform, score: scoreMatch(item, title, artist) });
        }
      } catch {
        // One backend being down must not hide the other one's results.
      }
      if (collected.some((item) => item.score >= 140)) break;
    }
    if (collected.length) break;
  }
  collected.sort((a, b) => b.score - a.score);
  const matches = collected.slice(0, 8).map((item) => ({
    id: item.id,
    platform: item.platform,
    title: item.name,
    artist: item.artist,
    album: item.album_name,
    cover: String(item.pic_url ?? '').replace('http://', 'https://'),
    duration: Number(item.duration) || 0,
    score: item.score,
    link: item.link,
    formats: normalizeFormats(item.minfo),
    time: item.time,
    sign: item.sign,
  }));
  return { keyword, matches, best: matches.find((match) => match.score >= 140) ?? matches[0] ?? null };
}

/** Resolve one format of one match into a direct download URL. */
export async function resolveUrl(match, format = 'flac', bitrate = '2000') {
  const data = await siteFetch('getUrl', {
    platform: match.platform,
    songid: match.id,
    format,
    bitrate,
    time: match.time,
    sign: match.sign,
  });
  if (!data?.url) throw new DownloadError('站点没有返回下载地址');
  return String(data.url);
}

/** "20.43Mb" / "8.02 MB" -> bytes (0 when unknown). */
export function parseSize(text) {
  const match = /([\d.]+)\s*([kmg])b/i.exec(String(text ?? ''));
  if (!match) return 0;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factor = unit === 'g' ? 1024 ** 3 : unit === 'm' ? 1024 ** 2 : 1024;
  return Math.round(value * factor);
}

export function suggestedFileName(title, artist, format) {
  const safe = (value) => String(value ?? '').replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const base = [safe(title), safe(artist)].filter(Boolean).join(' - ') || '未命名';
  return `${base}.${format === 'flac' ? 'flac' : 'mp3'}`;
}

/**
 * Ask macOS for a save location. The Swift helper shows an NSSavePanel and
 * prints the chosen POSIX path; MUSICID_PANEL_TEST=1 short-circuits it for
 * automated tests.
 */
export function chooseSavePath({ defaultName, directory, target }) {
  return new Promise((resolve, reject) => {
    const current = typeof target === 'string' && path.isAbsolute(target) ? target : '';
    const dir = current ? path.dirname(current) : directory || path.join(homedir(), 'Downloads');
    const name = current ? path.basename(current) : defaultName;
    if (process.env.MUSICID_PANEL_TEST === '1') {
      resolve(path.join(dir, name));
      return;
    }
    // The desktop server is spawned without MUSICID_PLUGIN_DIR, so fall back to
    // this file's own location (lib/ -> runtime/) instead of a relative 'bin/...'
    // path that resolves against the cwd and never exists.
    const pluginDir = process.env.MUSICID_PLUGIN_DIR
      || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    // The panel lives inside SavePanel.app so AppKit can resolve a localized
    // language bundle: a bare executable has no Info.plist, so AppKit falls back
    // to English for "Save As / Where / Cancel / Save" no matter what the system
    // language is. CFBundleDevelopmentRegion=zh_CN in the bundle fixes that.
    const bundled = path.join(pluginDir, 'bin', 'SavePanel.app', 'Contents', 'MacOS', 'save-panel');
    const bare = path.join(pluginDir, 'bin', 'save-panel');
    const helper = existsSync(bundled) ? bundled : bare;
    if (!existsSync(helper)) {
      reject(new DownloadError('缺少保存对话框组件（bin/SavePanel.app）'));
      return;
    }
    const child = spawn(helper, ['--name', name, '--dir', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        const chosen = stdout.trim().split('\n').pop();
        if (chosen) {
          resolve(chosen);
          return;
        }
      }
      if (code === 2) {
        resolve(null); // user cancelled
        return;
      }
      reject(new DownloadError(stderr.trim() || `保存对话框退出码 ${code}`));
    });
  });
}

/** Stream a direct link into `targetPath` and return what landed on disk. */
/**
 * 把响应体读进文件，带「停滞即收尾」。见 netease.js 里的同名函数说明：
 * CDN 发完最后一个字节不关连接，for-await 会永远挂在等 EOF 上。
 */
async function writeBodyWithStallGuard(response, partial) {
  const STALL_MS = 15000;
  const expected = Number(response.headers.get('content-length')) || 0;
  const out = createWriteStream(partial);
  const reader = response.body.getReader();
  let seen = 0;
  let stalled = false;
  try {
    for (;;) {
      let timer = 0;
      const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ stall: true }), STALL_MS); });
      let chunk;
      try {
        chunk = await Promise.race([reader.read(), deadline]);
      } finally {
        clearTimeout(timer);
      }
      if (!chunk || chunk.stall) { stalled = true; break; }
      if (chunk.done) break;
      seen += chunk.value.length;
      if (!out.write(Buffer.from(chunk.value))) {
        await new Promise((resolve) => out.once('drain', resolve));
      }
      if (expected && seen >= expected) break;
    }
  } finally {
    try { reader.cancel(); } catch { /* 可能已经关了 */ }
    out.end();
    await new Promise((resolve) => out.on('close', resolve));
  }
  return { bytes: seen, stalled, expected };
}

export async function downloadTo(url, targetPath) {
  const absolute = path.resolve(targetPath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  const partial = `${absolute}.part`;
  // 和 netease.js 的 fetchAudio 同一套理由：聚合站的 CDN 也会发完不关连接，
  // for-await 等 EOF 会一直挂着。15 秒没有新字节就主动 abort，按已收到的收尾。
  const ac = new AbortController();
  const HARD_MS = 10 * 60 * 1000;
  let timedOut = false;
  const hard = setTimeout(() => { timedOut = true; ac.abort(); }, HARD_MS);
  try {
    const response = await fetch(url, {
      headers: { referer: `${SITE}/`, 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) dsh-music-id' },
      signal: ac.signal,
    });
    if (!response.ok || !response.body) throw new DownloadError(`下载失败：HTTP ${response.status}`);
    const guarded = await writeBodyWithStallGuard(response, partial);
    if (guarded.stalled && guarded.expected > 0 && guarded.bytes < guarded.expected * 0.98) {
      throw new DownloadError(`下载中断（只收到 ${Math.round((guarded.bytes / guarded.expected) * 100)}%）`);
    }
    const size = statSync(partial).size;
    if (size < 64 * 1024) throw new DownloadError(`下载的文件太小（${size} 字节），可能未授权或链接过期`);
    const { renameSync } = await import('node:fs');
    renameSync(partial, absolute);
    return { path: absolute, bytes: size };
  } catch (error) {
    rmSync(partial, { force: true });
    if (timedOut || error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new DownloadError('下载超时（10 分钟）');
    throw error instanceof DownloadError ? error : new DownloadError(error?.message ?? String(error));
  } finally {
    clearTimeout(hard);
  }
}
