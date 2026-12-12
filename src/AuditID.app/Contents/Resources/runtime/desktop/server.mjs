/**
 * Local backend for the standalone menu-bar app.
 *
 * Reuses the same service/download modules as the DSH plugin, so the desktop
 * panel and the sidebar panel share one history file and one recognizer.
 *
 * Usage: node server.mjs [--data-dir <dir>]
 * Prints one JSON line on stdout: {"port":12345,"token":"..."}
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, createReadStream, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encode as encodeQr } from '../lib/qr.js';
import { createMusicIdService } from '../lib/service.js';
import {
  chooseSavePath,
  downloadTo,
  looksLikeAnnouncement,
  parseSize,
  probeLength,
  resolvePlayable,
  resolveUrl,
  sameSong,
  searchSong,
  suggestedFileName,
  DownloadError,
} from '../lib/download.js';
import {
  NeteaseError,
  clearCred,
  fetchAudio,
  helperAvailable,
  loginInteractive,
  cancelLogin,
  findLyrics,
  findMatch as neteaseFindMatch,
  lyrics as neteaseLyrics,
  qrLoginPoll,
  qrLoginStart,
  qrLoginProfile,
  qrLoginClear,
  readCred,
  resolveUrl as neteaseResolveUrl,
  search as neteaseSearch,
  verifyCred,
  verifyCredDetail,
  writeCred,
} from '../lib/netease.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const uiDir = path.join(here, 'ui');
const token = randomBytes(18).toString('hex');

const args = process.argv.slice(2);
const dataArg = args.indexOf('--data-dir');
const dataDir = dataArg >= 0 ? args[dataArg + 1] : path.join(homedir(), '.dsh', 'music-id');

const service = createMusicIdService({ pluginDir, dataDir });

/**
 * 写文件的目标必须在 $HOME 之内 —— 面板只会存到「下载」或用户自己选的文件夹，
 * 任何跑出 HOME 的路径都说明请求不是来自正常 UI，直接拒。
 */
function isInsideHome(target) {
  try {
    const home = path.resolve(process.env.HOME || homedir());
    const resolved = path.resolve(target);
    return resolved === home || resolved.startsWith(home + path.sep);
  } catch {
    return false;
  }
}

/**
 * 同名歌曲的不同版本常常被两个源各收录一次（酷我 + 网易云），歌名、艺人、
 * 时长一模一样 —— 在「上一版/下一版」里就是两条点不出差别的死条目。
 * 按 歌名+艺人+时长 去重，保留 score 高的那条（searchSong 已按 score 降序）。
 */
function dedupeMatches(matches) {
  const seen = new Set();
  const out = [];
  for (const match of matches) {
    const key = [match.title, match.artist, Math.round(Number(match.duration) || 0)]
      .join('|')
      .toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(match);
  }
  return out;
}

/** 把歌名归一化到"可以互相比较"的形态：全半角统一、去掉括号里的版本说明、
 *  去掉标点与空白、小写。用来判断两条搜索结果到底是不是"同一首歌的不同版本"。
 *
 *  为什么必须做这一步：搜「冬热」时，源会把「冬热巧克力暖洋洋」也算相关，
 *  score 还不低 —— 那不是同一首歌的另一个录音版，是另一首歌。用户点
 *  「下一版」期待听到"同一个歌、换个音源/换个人唱"，听到一首完全不同的歌
 *  就是错的。所以版本列表必须先按歌名筛，只留归一化后包含/被包含的。 */
function normalizeTitle(value) {
  return String(value || '')
    .replace(/[（(【\[].*?[）)】\]]/g, '')      // 去掉 (Live) (Remastered) 这类括注
    .replace(/[\s·・\-—–_、,，.。:：!！?？'"“”‘’]/g, '')
    .toLowerCase();
}

/** 判断两条结果是不是"同一首歌的不同版本"。 */
function sameSongTitle(a, b) {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // 一边是另一边的完整子串：允许「冬热」↔「冬热 (Live)」，但不允许
  // 「冬热」↔「冬热巧克力暖洋洋」—— 后者多了 5 个字，是另一首。
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2) return false;
  if (!long.includes(short)) return false;
  return long.length - short.length <= 3;
}

function isPublicUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    // URL 把 IPv6 主机放在方括号里（[::1]），以前比的是 '::1'，永远不命中。
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '::1' || host === '::' || host === '0.0.0.0') return false;
    if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    // IPv6 内网/链路本地：fe80::/10（链路本地）、fc00::/7（唯一本地）、ff00::/8（组播）。
    if (/^fe[89ab][0-9a-f]:/.test(host) || /^f[cd][0-9a-f]{2}:/.test(host) || /^ff[0-9a-f]{2}:/.test(host)) return false;
    // 纯数字/十六进制写法（http://2130706433/ = 127.0.0.1）直接拒掉。
    if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  // 1.9.11 起界面音效是 wav 文件（runtime/desktop/ui/sfx/），不是实时合成。
  '.wav': 'audio/wav',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new DownloadError('请求体太大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new DownloadError('请求体不是 JSON'));
      }
    });
    req.on('error', reject);
  });
}

const VERSION = "2.2.1";

/* ------------------------------------------------------------ Dock 图标 */

// DockTile.app 是独立的 .regular 小程序，只负责在 Dock 里画那颗六态五柱 logo；
// 它自己不碰网络，全部状态都从这里的 /api/state 拉。
// 后端一启动就把它领起来，图标跟着 App 一起出现、一起退出。
const DOCK_APP = path.join(here, '..', 'bin', 'DockTile.app');
const DOCK_PID = path.join(dataDir, 'dock-tile.pid');

function dockTilePid() {
  try {
    const pid = Number(readFileSync(DOCK_PID, 'utf8').trim());
    if (!pid) return 0;
    process.kill(pid, 0);       // 0 号信号只探活，不真的发信号
    return pid;
  } catch {
    return 0;
  }
}

// 1.9.7 起 Dock 图标默认不再出现：六态动效已经搬到菜单栏图标里（MenuIcon.dylib），
// Dock 里再摆一颗只画同一套动效的图标是重复的。保留这段代码是因为
// 想拿回来的话只要设 MUSICID_DOCK_TILE=1 就行。
function ensureDockTile() {
  if (process.env.MUSICID_DOCK_TILE !== '1') return;
  if (!existsSync(DOCK_APP)) return;
  if (dockTilePid()) return;
  try {
    // -g：别把焦点抢走，App 本体还在前台的时候图标只是安静地出现
    spawn('open', ['-g', DOCK_APP], { stdio: 'ignore', detached: true }).unref();
  } catch {}
}

function stopDockTile() {
  const pid = dockTilePid();
  if (!pid) return;
  try { process.kill(pid, 'SIGTERM'); } catch {}
  try { rmSync(DOCK_PID, { force: true }); } catch {}
}

/* ------------------------------------------------------------ 网易云会话 */

// 凭据只有 MUSIC_U 一个值，别的 cookie 都是装饰；登录一次能用大半年。
// 进程内缓存，避免每次下载都读盘。
let credCache;
function neteaseCred() {
  if (credCache === undefined) credCache = readCred(dataDir);
  return credCache;
}

function neteasePublicState() {
  const cred = neteaseCred();
  return {
    available: helperAvailable(),
    loggedIn: Boolean(cred),
    nickname: cred ? cred.nickname : '',
    vipType: cred ? cred.vipType : 0,
    expiresAt: cred ? cred.expiresAt : 0,
  };
}

/** 下载页要把「会不会有真无损」这件事提前告诉用户，别下完才发现是 320k。 */
function neteaseFileName(target, actualType) {
  const wanted = path.extname(target).toLowerCase();
  const actual = actualType === 'flac' ? '.flac' : actualType === 'mp3' ? '.mp3' : wanted;
  if (!actual || wanted === actual) return target;
  return target.slice(0, target.length - wanted.length) + actual;
}

function traceNetease(message) {
  if (process.env.MUSICID_DEBUG === '1') console.error('[netease]', message);
}

/**
 * 网易云直连下载。直链 20 分钟就过期，所以这里必须现场解析、
 * 解析完立刻下载，任何缓存 URL 的做法都会在用户挑文件夹时失效。
 */
async function tryNeteaseDownload(songId, target, prefer) {
  const cred = neteaseCred();
  try {
    const info = await neteaseResolveUrl(songId, { cred, prefer });
    // 扩展名跟着实际拿到的格式走：没会员时 lossless 会被静默降级成 mp3，
    // 硬存成 .flac 会让播放器认不出来。
    const finalPath = neteaseFileName(target, info.type);
    // 这条（网易云直链）是主路径，绝大多数下载都走这里 —— 进度必须也在这里登记，
    // 只登记聚合站那条的话，用户点下载看到的永远是「下载中…」不带百分比。
    const declaredSize = Number(info.size) || 0;
    downloadJob = { path: finalPath, partial: finalPath + '.part', expected: declaredSize, startedAt: Date.now(), lastBytes: 0 };
    let saved;
    try {
      saved = await fetchAudio(info.url, finalPath);
    } finally {
      downloadJob = null;
    }
    service.setDefaultDirectory(path.dirname(saved.path ?? finalPath));
    return {
      ok: true,
      path: saved.path,
      bytes: saved.bytes,
      source: 'netease',
      format: info.type,
      level: info.level,
      bitrate: info.bitrate,
      lossless: info.type === 'flac',
    };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error), code: error?.code ?? 0 };
  }
}

/**
 * 试听用的「网易云正版优先」通道。
 *
 * 识别结果本来就带 netease_id，可 /api/preview 以前完全不看它，一律去聚合站
 * 拿翻唱 —— 用户识别出周杰伦的《晴天》，听到的是别人的女声治愈版。这里把
 * 网易云接成「0 号音源」：解析得出直链就放正版，解析不出来就当场认输，
 * 由前端顺延到 1 号（聚合站）那一条，不弹错、不拖时间。
 *
 * 两个缓存各管一件事：
 *  · nmePreviewCache 管「这首歌在网易云是哪一条」，30 分钟内不再搜第二次；
 *  · nmeUrlCache 管「这条直链还能用多久」，直链 20 分钟过期，提前 90 秒丢弃。
 * 分开是因为前者稳定、后者短命，混在一起会让上一首/下一首每按一次都重搜。
 */
const nmePreviewCache = new Map();
const nmeUrlCache = new Map();
const NME_PREVIEW_TTL = 30 * 60 * 1000;

function nmePreviewKey(title, artist) {
  return normalizeTitle(title) + '|' + normalizeTitle(artist);
}

/** 这首歌在网易云是哪一条。返回 {id,title,artist,album,cover,duration} 或 {id:''}。 */
async function neteasePreviewLookup(body, prefer) {
  const key = nmePreviewKey(body.title, body.artist);
  const rawId = String(body.neteaseId ?? '').trim();
  // 识别结果自带 id：直接认，省掉一次搜索，也绕开「同歌名不同录音」的歧义。
  // 这一步必须排在缓存前面 —— 缓存键是歌名+艺人，一首歌的翻唱和原唱会撞在
  // 同一个键上，先读缓存的话用户点开的是识别到的那一条，放的却是别人的。
  if (/^\d+$/.test(rawId)) {
    const hit = {
      at: Date.now(),
      id: rawId,
      title: String(body.title || ''),
      artist: String(body.artist || ''),
      album: '',
      cover: String(body.cover || ''),
      duration: Number(body.duration) || 0,
    };
    nmePreviewCache.set(key, hit);
    return hit;
  }
  const cached = nmePreviewCache.get(key);
  if (cached && Date.now() - cached.at < NME_PREVIEW_TTL) return cached;
  const cred = neteaseCred();
  if (!cred) {
    const miss = { at: Date.now(), id: '' };
    nmePreviewCache.set(key, miss);
    return miss;
  }
  try {
    // duration 从识别结果来，单位是毫秒（audd 的 duration_ms）。曾经在这里
    // 又乘了一次 1000，匹配打分的时长差直接错到天上，回查永远判不中。
    const match = await neteaseFindMatch(
      { title: body.title, artist: body.artist, duration: Math.round(Number(body.duration) || 0) },
      { cred, prefer },
    );
    if (match && match.id && !match.blocked) {
      const hit = {
        at: Date.now(),
        id: match.id,
        title: match.title || body.title || '',
        artist: match.artist || body.artist || '',
        album: match.album || '',
        cover: match.cover || '',
        duration: Number(match.duration) || 0,
      };
      nmePreviewCache.set(key, hit);
      return hit;
    }
    if (match && match.blocked) traceNetease('preview lookup blocked: ' + (match.reason || match.blocked));
  } catch (error) {
    traceNetease('preview lookup failed: ' + (error?.message ?? error));
  }
  // 查不到也要记一笔：否则用户每按一次下一首就重搜一次网易云。
  const miss = { at: Date.now(), id: '' };
  nmePreviewCache.set(key, miss);
  return miss;
}

/** 解析这条网易云歌曲的试听直链。失败是常态（版权/会员），所以只回原因不抛。 */
async function neteasePreviewPlay(id, prefer) {
  const cred = neteaseCred();
  if (!cred) return { ok: false, reason: '没有登录网易云' };
  const cacheKey = id + '|' + prefer;
  const cached = nmeUrlCache.get(cacheKey);
  if (cached && Date.now() < cached.until) return { ok: true, info: cached.info };
  try {
    const info = await neteaseResolveUrl(id, { cred, prefer });
    if (!info || !info.url) return { ok: false, reason: '网易云没有返回可播放地址' };
    // 网易云给的是 http 直链（m801.music.126.net）。App 里的 WKWebView 没有配
    // ATS 例外，http 音源会被系统直接拦下来 —— 用户看到的就是「识别成功了、
    // 进度条一动不动、一点声音没有」。同一条链接的 https 端口实测可用
    // （HTTP/2 206、content-type: audio/mpeg），所以在这里统一升级，缓存里
    // 存的也是升级后的地址，下一首/上一首复用时不会又退回 http。
    if (/^http:\/\//i.test(info.url)) info.url = info.url.replace(/^http:\/\//i, 'https://');
    if (!isPublicUrl(info.url)) return { ok: false, reason: '网易云返回的地址不可用' };
    const life = Math.max(60, (Number(info.expiresIn) || 1200) - 90) * 1000;
    nmeUrlCache.set(cacheKey, { at: Date.now(), until: Date.now() + life, info });
    return { ok: true, info };
  } catch (error) {
    return { ok: false, reason: error?.message ?? String(error) };
  }
}

const routes = {
  'GET /api/state': async () => ({
    ok: true,
    version: VERSION,
    ...service.state(),
    netease: neteasePublicState(),
  }),
  // 扫码登录（App 内面板版）：建 key + 出二维码矩阵。
  // 二维码在后端编，前端只管画 —— runtime 里没有 node_modules，
  // 而前端也不该为了画一个码再 vendor 一套编码器。
  'POST /api/netease/qr/start': async () => {
    try {
      // 先问一句「这个壳里是不是已经登录了」：以前在这个 App 里登过的人
      // 不该再扫一次码 —— 桥接进程的 cookie store 是持久的，票还在。
      const known = await qrLoginProfile();
      if (known.status === 'ok' && known.cred) {
        writeCred(dataDir, known.cred);
        credCache = known.cred;
        return { ok: true, loggedIn: true, netease: neteasePublicState() };
      }
      const { key, url } = await qrLoginStart();
      const qr = encodeQr(url);
      return { ok: true, key, url, qr };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  },
  // 轮询扫码状态。ok 时落盘并热更新 credCache —— 不用重启 App 就能用会员曲。
  'POST /api/netease/qr/poll': async (body) => {
    const key = String(body.key ?? '').trim();
    if (!key) return { ok: false, error: '缺少扫码 key', status: 'wait' };
    try {
      // 票由 WKWebView 的 cookie store 收下再交回来（803 的 MUSIC_U 是 httpOnly，
      // node 侧读 Set-Cookie 头永远拿不到）。risk 只在桥接进程真出错时出现。
      const result = await qrLoginPoll(key);
      if (result.status === 'ok' && result.cred) {
        writeCred(dataDir, result.cred);
        credCache = result.cred;
      }
      return { ok: true, status: result.status, detail: result.detail, netease: neteasePublicState() };
    } catch (error) {
      return { ok: false, status: 'error', error: error?.message ?? String(error) };
    }
  },
  // 取消扫码登录：helper 是我们自己 spawn 的子进程，只有这个进程能把它收走。
  // 少了这条路由，用户关了扫码窗之后面板会一直停在「登录中…」直到 5 分钟超时。
  'POST /api/netease/login/cancel': async () => ({
    ok: true,
    cancelled: cancelLogin(),
    netease: neteasePublicState(),
  }),
  'POST /api/netease/login': async () => {
    try {
      const fresh = await loginInteractive();
      // 取消是正常结果：不要清掉已有凭据，也不当作错误弹提示。
      if (!fresh) return { ok: true, cancelled: true, netease: neteasePublicState() };
      const verified = (await verifyCred(fresh)) ?? fresh;
      writeCred(dataDir, verified);
      credCache = verified;
      return { ok: true, cancelled: false, netease: neteasePublicState() };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error), netease: neteasePublicState() };
    }
  },
  'POST /api/netease/logout': async () => {
    clearCred(dataDir);
    credCache = null;
    // 浏览器壳里那套 cookie 也得清，否则下次 PROFILE 还会把上一个账号捞回来。
    await qrLoginClear();
    return { ok: true, netease: neteasePublicState() };
  },
  'POST /api/netease/session': async () => {
    // 面板打开时探一次，凭据过期能立刻反映到 UI 上。
    // 只认「服务端明确说这票不对」才算过期：断网/超时是 unknown，
    // 那种情况下删凭据等于让用户为一次网络抖动重新扫码。
    const current = neteaseCred();
    if (!current) return { ok: true, netease: neteasePublicState() };
    const detail = await verifyCredDetail(current);
    if (detail.status === 'invalid') {
      clearCred(dataDir);
      credCache = null;
      return { ok: true, expired: true, netease: neteasePublicState() };
    }
    if (detail.status === 'unknown') {
      return { ok: true, offline: true, netease: neteasePublicState() };
    }
    writeCred(dataDir, detail.cred);
    credCache = detail.cred;
    return { ok: true, netease: neteasePublicState() };
  },
  'POST /api/netease/search': async (body) => {
    try {
      const keyword = [body.title, body.artist].filter(Boolean).join(' ').trim();
      if (!keyword) throw new NeteaseError('缺少歌名');
      const list = await neteaseSearch(keyword, 8);
      return { ok: true, list };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  },
  'POST /api/netease/resolve': async (body) => {
    const songId = String(body.id ?? '').trim();
    // 先判「这首歌有没有 id」，再判登录态。以前顺序反了：没登录就直接抛
    // 「还没有登录网易云」，可实际上常常是这首歌压根没有网易云音源。
    if (!/^\d+$/.test(songId)) {
      return { ok: false, error: '这首歌没有网易云音源', code: 'no-source' };
    }
    try {
      const cred = neteaseCred();
      if (!cred) return { ok: false, error: '还没有登录网易云', code: 'no-login' };
      const info = await neteaseResolveUrl(songId, { cred, prefer: body.prefer === 'mp3' ? 'mp3' : 'lossless' });
      return {
        ok: true,
        id: songId,
        type: info.type,
        level: info.level,
        bitrate: info.bitrate,
        size: info.size,
        lossless: info.type === 'flac',
        expiresIn: info.expiresIn,
      };
    } catch (error) {
      // 无版权 / 下架 / 会员专享都算「没有音源」，不是登录问题。
      const msg = error?.message ?? String(error);
      const code = Number(error?.code);
      const noSource = code === -110 || code === 404 || /下架|会员|版权|没有可下载/.test(msg);
      return { ok: false, error: msg, code: noSource ? 'no-source' : 'resolve-failed' };
    }
  },
  'POST /api/netease/match': async (body) => {
    // 识别结果没带网易云 id（AudD / ACRCloud 那两条路），或者带了 id 但那条
    // 下架 / 只剩翻唱 —— 这时按歌名+艺人回查一次，挑一个真能下发的。
    // 打分规则在 lib/netease.js:scoreCandidate，别在这里另写一套。
    const title = String(body.title ?? '').trim();
    if (!title) return { ok: false, error: '缺少歌名', code: 'no-source' };
    try {
      const hit = await neteaseFindMatch(
        {
          title,
          artist: String(body.artist ?? '').trim(),
          // 客户端传秒；netease 那边一律毫秒，别混。
          duration: Math.round(Number(body.duration) || 0) * 1000,
        },
        { cred: neteaseCred(), prefer: body.prefer === 'mp3' ? 'mp3' : 'lossless' },
      );
      if (!hit) return { ok: false, error: '这首歌没有可下载的网易云音源', code: 'no-source' };
      // findMatch 点到了原唱却拿不到直链时会带回 blocked，而不是退回翻唱。
      // 这里是唯一能把它翻译成"用户下一步该做什么"的地方。
      if (hit.blocked) {
        return {
          ok: false,
          code: hit.blocked === 'login' ? 'no-login' : 'no-source',
          error: hit.reason || '原唱暂时没有可用的音频',
          id: hit.id,
          title: hit.title,
          artist: hit.artist,
          blocked: hit.blocked,
        };
      }
      const info = hit.info;
      return {
        ok: true,
        id: hit.id,
        title: hit.title,
        artist: hit.artist,
        cover: hit.cover,
        score: hit.score,
        type: info.type,
        level: info.level,
        bitrate: info.bitrate,
        size: info.size,
        lossless: info.type === 'flac',
        expiresIn: info.expiresIn,
      };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error), code: 'match-failed' };
    }
  },
  'POST /api/listen': async (body) => {
    const seconds = Number(body.seconds);
    const clamped = Number.isFinite(seconds) ? Math.min(20, Math.max(6, seconds)) : 10;
    try {
      const result = await service.listen(clamped);
      // merged 告诉前端「这次和上一条是同一首、已经合并」，否则用户会以为
      // 识别结果丢了（列表条数没变）。
      return { ok: true, entry: result.entry, state: result.state, merged: Boolean(result.merged) };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error), state: service.state() };
    }
  },
  'POST /api/cancel': async () => {
    const next = service.cancel();
    return { ok: true, state: next };
  },
  'POST /api/clear': async () => {
    const next = service.clear();
    return { ok: true, ...next };
  },
  'POST /api/forget': async (body) => {
    const next = service.forget(String(body.id ?? ''));
    return { ok: true, ...next };
  },
  // 真问一次系统：到底有没有屏幕录制权限。
  // 面板打开时调一次，没有权限才显示「去授权」—— 以前那个按钮是无条件渲染的，
  // 于是权限明明开着，用户还是被指去系统设置里翻一个早就打开的开关。
  'GET /api/permission': async () => {
    try {
      const next = await service.checkPermission();
      // 必须带上 netease：面板把这条响应当成一份新的 state 直接替换（pickState），
      // 少一个字段就等于「网易云登录态丢了」—— 底部那行登录入口会自己消失。
      return { ok: true, permission: next.permission, state: { ...next, netease: neteasePublicState() } };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error), permission: null };
    }
  },
  'POST /api/permissions': async () => {
    try {
      await service.openPermissionSettings();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  },
  // 歌词：只认网易云 id。识别结果里带了 netease_id 就直接用；没有（AudD /
  // ACRCloud 命中，或者老记录）就先按「歌名 + 艺人」在网易云搜一次换 id。
  // 换不到 / 没歌词就回 ok:false + reason，面板据此把歌词入口藏起来。
  'POST /api/lyrics': async (body) => {
    try {
      let id = String(body.id == null ? '' : body.id).trim();
      let matched = null;
      if (!/^\d+$/.test(id)) {
        const title = String(body.title == null ? '' : body.title).trim();
        if (!title) return { ok: false, reason: 'no-id', error: '缺少网易云 id' };
        const artist = String(body.artist == null ? '' : body.artist).trim();
        // 回查规则全部收在 lib/netease.js:findLyrics 里：标题打分 + 艺人逐项
        // 比对 + 版本括号否决 + 占位词跳过。以前这里用 sameSong（只做双向
        // includes）挑第一条，实测「稻香 / 周杰伦」会挑中「稻香(治愈版)」，
        // 然后把「纯音乐，请欣赏」当歌词铺满面板 —— 歌名对得上，词是别人的。
        const hit = await findLyrics(
          { title, artist, duration: Math.round((Number(body.duration) || 0) * 1000) },
          {},
        );
        if (!hit.ok) return hit;
        id = hit.id;
        matched = hit.matched;
        return {
          ok: true,
          id,
          lines: hit.lines,
          hasTranslation: hit.hasTranslation,
          matched,
        };
      }
      const found = await neteaseLyrics(id);
      // 识别结果直接给的 id 也可能只是一条纯音乐翻奏（`稻香(治愈版)` 那种），
      // 面板不该把「作曲 : XXX / 纯音乐，请欣赏」当词铺开。这时先别急着报错：
      // 拿歌名再走一次可信回查，往往能换到原唱那条有词的。
      if (!found || found.placeholder) {
        const title = String(body.title == null ? '' : body.title).trim();
        if (title) {
          const fallback = await findLyrics(
            {
              title,
              artist: String(body.artist == null ? '' : body.artist).trim(),
              duration: Math.round((Number(body.duration) || 0) * 1000),
            },
            {},
          );
          if (fallback.ok && fallback.id !== id) return fallback;
        }
        if (!found) return { ok: false, reason: 'empty', error: '这首歌没有歌词', id };
        return {
          ok: false,
          reason: 'instrumental',
          error: '这首歌在网易云只有纯音乐曲目，没有歌词',
          id,
        };
      }
      return { ok: true, id: found.id, lines: found.lines, hasTranslation: found.hasTranslation, matched };
    } catch (error) {
      return { ok: false, reason: 'failed', error: error?.message ?? String(error) };
    }
  },
  'POST /api/search': async (body) => {
    try {
      const result = await searchSong({ title: body.title, artist: body.artist });
      return { ok: true, ...result, defaultDirectory: service.state().defaultDirectory };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  },
  'POST /api/save-dir': async (body) => {
    const next = service.setDefaultDirectory(String(body.directory ?? ''));
    return { ok: true, defaultDirectory: next.defaultDirectory };
  },
  // 全局快捷键同理：存后端一份，菜单栏那个原生进程轮询 /api/state 拿它去
  // Carbon 注册。面板只负责把用户敲的键发过来，合法性由 service.normalizeHotkey 判。
  'POST /api/hotkey': async (body) => {
    const next = service.setHotkey(String(body.hotkey ?? ''));
    return { ok: true, hotkey: next.hotkey };
  },
  // 音效开关的唯一真相在后端：菜单栏右键菜单（注入的 dylib）和面板里的
  // 小喇叭按钮都读写这一个键，否则两边会各说各话。
  'POST /api/sfx': async (body) => {
    const next = service.setSound(body.enabled !== false);
    return { ok: true, sound: next.sound };
  },
  'POST /api/preview': async (body) => {
    try {
      if (!body.title) throw new DownloadError('缺少歌名');
      const prefer = body.format === 'mp3' ? 'mp3' : 'lossless';
      const wanted = Number(body.index);
      const at = Number.isInteger(wanted) && wanted >= 0 ? wanted : 0;
      // 音源是一张「有序清单」，不是「聚合站的第 N 个版本」：
      //   0 号 = 网易云正版（识别结果带 netease_id、或回查得到时才占这一位）
      //   1..n = 聚合站的各个录音版本
      // 上一首/下一首就是在这张清单上 ±1，用户按一下听到的确实是「换了个源」。
      // 网易云那一路必须和聚合站并行发出：网易云解析常常 0.3s 就有结论，
      // 聚合站要 0.7-2.6s；串行的话网易云失败会把等待时间白白叠上去，
      // 而「等太久没声音」正是用户以为卡死的直接原因。
      const nmePromise = (async () => {
        const look = await neteasePreviewLookup(body, prefer);
        if (!look.id) return { ok: false, reason: 'no-source', look };
        const play = await neteasePreviewPlay(look.id, prefer);
        if (!play.ok) return { ok: false, reason: play.reason, look };
        return { ok: true, look, info: play.info };
      })().catch((error) => ({ ok: false, reason: error?.message ?? String(error), look: { id: '' } }));
      let found = await searchSong({ title: body.title, artist: body.artist });
      // 「歌名 + 艺人」这个关键词组合在这个聚合站上是会搜空的（实测「晴天 周杰伦」
      // 返回 0 条，「晴天」返回 8 条）—— 它的搜索不认艺人字段，反倒被那个词拖累。
      // 空手而归时退回"只搜歌名"，宁可多出来一堆翻唱，也好过告诉用户没这首歌。
      if (!found.matches || found.matches.length === 0) {
        if (body.artist) found = await searchSong({ title: body.title });
      }
      // 候选表（去重后）就是「这首歌有多少个版本」的唯一真相：前端不另开接口，
      // 只拿 index 一轮轮往上试，试到 out-of-range 就知道转完一圈了。
      // 先按歌名筛「是同一首歌」，再去重、再按分数过滤。
      // 顺序很重要：不先筛歌名的话，「冬热」的第 2 版会是「冬热巧克力暖洋洋」——
      // 那是另一首歌，用户点「下一版」听到它只会以为软件乱了。
      const wantTitle = String(body.title || '');
      const sameTitled = (found.matches ?? []).filter((entry) => sameSongTitle(entry.title, wantTitle));
      const pool = sameTitled.length ? sameTitled : (found.matches ?? []);
      // 同一首歌会搜出一堆翻唱：排序时把"原唱/艺人能对上"的排前面，
      // 第 0 版尽量就是识别到的那个人，后面才是翻唱与其它录音版。
      // 稳定排序 —— 同档内保留原来的 score 顺序。
      const wantArtist = normalizeTitle(body.artist);
      const scored = pool
        .filter((entry) => entry.score >= 60)
        .map((entry, i) => ({
          entry,
          i,
          rank: wantArtist && normalizeTitle(entry.artist).includes(wantArtist.slice(0, 4)) ? 0 : 1,
        }))
        .sort((a, b) => (a.rank - b.rank) || (a.i - b.i))
        .map((item) => item.entry);
      const all = dedupeMatches(scored);
      // 副歌剪辑 / 试听片段会混进候选表：实测同一首《起风了》里有 138 秒和
      // 149 秒的两条，歌名艺人全对，点下去才发现只有半首。用户按「下一个
      // 音源」最不想撞上的就是这种东西 —— 而它正好夹在真·录音版中间。
      // 识别结果带了总时长，就拿它当尺子：短于一半的不算一条「源」。
      // 没有时长信息（手动搜的歌、老记录）时不过滤，宁可多留也不误杀。
      const wantMs = Number(body.duration) || 0;
      const usable = wantMs > 0
        ? all.filter((entry) => {
            const secs = Number(entry.duration) || 0;
            return !(secs > 0) || secs >= (wantMs / 1000) * 0.5;
          })
        : all;
      // 等网易云那一路的结论。它和上面的聚合站搜索是并行跑的，所以这里
      // 通常已经就绪；真没就绪也只是再等它自己那点时间。
      const nme = await nmePromise;
      if (nme && !nme.ok) traceNetease('preview netease skip: ' + (nme.reason || ''));
      // 有正版才占 0 号位；没有就整张清单从聚合站开始，序号不会错位。
      const lead = nme && nme.ok ? 1 : 0;
      // noSource：这张清单里一条网易云正版都没有。前端据此在副标题里
      // 把「这一首没有正版」说清楚，而不是让用户以为网易云那边还有没试到的源。
      const noSource = !lead;
      const count = usable.length + lead;
      if (count === 0) {
        return { ok: false, reason: 'empty', error: '暂无版权或暂无资源', detail: '站内没有搜到这首歌。' };
      }
      // 越过最后一条：前端据此绕回第 0 条，不用猜总数。
      if (at >= count) {
        return { ok: false, reason: 'out-of-range', versionCount: count, versionIndex: at, noSource, error: '没有更多音源了' };
      }
      // 0 号位 = 网易云正版。它和聚合站那条走同一套返回字段，前端不需要
      // 为「正版」单开一条分支，只是多拿一个 source 用来写副标题。
      if (lead && at === 0) {
        // duration 两个来源单位不同：网易云是毫秒，聚合站是秒。统一成秒，
        // 否则播放条的「总时长」会显示成 325:868 这种鬼东西。
        const ms = Number(nme.look.duration) || Number(body.duration) || 0;
        const secs = ms > 1000 ? Math.round(ms / 1000) : Math.round(ms);
        return {
          ok: true,
          url: nme.info.url,
          format: nme.info.type === 'flac' ? 'flac' : 'mp3',
          source: 'netease',
          title: nme.look.title || body.title,
          artist: nme.look.artist || body.artist || '',
          album: nme.look.album || '',
          duration: secs,
          cover: nme.look.cover || body.cover || '',
          requestedTitle: body.title,
          versionIndex: 0,
          versionCount: count,
          mismatch: false,
          note: '网易云原曲',
        };
      }
      // 只试这一条。不要「顺便帮你挑个能播的」——那样报回去的 versionIndex
      // 和真正在放的版本对不上，用户按「下一首」会跳过中间几条。
      const pick = usable[at - lead];
      const playable = await resolvePlayable([pick]);
      if (!playable) {
        // 这一条没音源：把总数带回去，前端据此顺延到下一条，
        // 而不是整条播放条消失再让用户自己再按一次。
        return {
          ok: false,
          reason: 'unavailable',
          versionCount: count,
          versionIndex: at,
          noSource,
          error: '暂无版权或暂无资源',
          detail: '搜到了同名歌曲，但站内没有可播放的音源。',
        };
      }
      if (!isPublicUrl(playable.url)) throw new DownloadError('试听地址不可用');
      const mismatch = !sameSong(body.title, playable.match.title);
      // 回给前端「你在第几条音源」：上一首/下一首按这个计数走。
      return {
        ok: true,
        url: playable.url,
        format: playable.format,
        source: playable.match.platform || 'aggregate',
        title: playable.match.title,
        artist: playable.match.artist,
        album: playable.match.album || '',
        duration: playable.match.duration,
        cover: playable.match.cover,
        requestedTitle: body.title,
        versionIndex: at,
        versionCount: count,
        noSource,
        mismatch,
        note: mismatch ? '这是站内最接近的版本，和识别结果可能不完全一致' : '第三方音源，可能与识别结果略有出入',
      };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  },
  'POST /api/save-path': async (body) => {
    try {
      const picked = await chooseSavePath({
        defaultName: body.defaultName,
        // Empty directory means "wherever we landed last time", not ~/Downloads.
        directory: String(body.directory ?? '').trim() || service.state().defaultDirectory,
        target: body.path,
      });
      // Cancelling is a normal outcome, not an error: report it and leave the
      // remembered folder alone.
      if (!picked) {
        return { ok: true, cancelled: true, path: null, defaultDirectory: service.state().defaultDirectory };
      }
      // Remember the folder (not the file name) so the next sheet opens there
      // instead of falling back to ~/Downloads.
      if (path.isAbsolute(picked)) service.setDefaultDirectory(path.dirname(picked));
      return { ok: true, cancelled: false, path: picked, defaultDirectory: service.state().defaultDirectory };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error), defaultDirectory: service.state().defaultDirectory };
    }
  },
  'POST /api/download': async (body) => {
    try {
      const target = String(body.path ?? '').trim();
      // 只校验「是绝对路径」等于把任意写文件的能力交给任何拿到 token 的页面：
      // 路径里带 .. 就能写到 /etc、~/Library 里去，下载失败时还会顺手 mkdir -p
      // 出一串目录。这里把范围收紧到「用户自己的目录里」。
      if (!target || !path.isAbsolute(target)) throw new DownloadError('保存路径不合法');
      if (target.includes('\0') || target.split(path.sep).includes('..')) throw new DownloadError('保存路径不合法');
      if (!isInsideHome(target)) throw new DownloadError('保存路径必须在个人目录内');
      if (/^\/(System|Library|bin|sbin|usr|etc|private|var|opt|Applications|Volumes)\b/.test(target)) {
        throw new DownloadError('保存路径不能在系统目录内');
      }

      const prefer = body.format === 'mp3' ? 'mp3' : 'lossless';
      const cred = neteaseCred();
      const neteaseId = String(body.neteaseId ?? '').trim();
      const selfTitle = String(body.title ?? '').trim();

      // 一级：有网易云 ID 且已登录，就先走官方直链。
      // 这条路的音质和曲目准确性都碾压聚合站（聚合站「最佳匹配」常常只有 128k）。
      if (neteaseId && /^\d+$/.test(neteaseId) && cred) {
        const attempt = await tryNeteaseDownload(neteaseId, target, prefer);
        if (attempt.ok) return attempt;
        body.__neteaseFailure = attempt.error;
        traceNetease('direct failed: ' + attempt.error);
      }

      // 二级（1.9.18 新增）：没有 id，或者那个 id 指向的版本下架 / 只剩翻唱时，
      // 按歌名+艺人回查一次。这一步以前完全不存在 —— 用户的抱怨正是
      // 「网易云 App 里明明搜得到，面板却报没有音源」。
      if (cred && selfTitle) {
        const hit = await neteaseFindMatch(
          {
            title: selfTitle,
            artist: String(body.artist ?? '').trim(),
            duration: Math.round(Number(body.duration) || 0) * 1000,
          },
          { cred, prefer },
        ).catch((error) => {
          traceNetease('match failed: ' + (error?.message ?? error));
          return null;
        });
        if (hit) {
          const attempt = await tryNeteaseDownload(hit.id, target, prefer);
          if (attempt.ok) return { ...attempt, matched: { id: hit.id, title: hit.title, artist: hit.artist, score: hit.score } };
          body.__neteaseFailure = attempt.error;
        } else if (!body.__neteaseFailure) {
          body.__neteaseFailure = '按歌名没有搜到可下载的版本';
        }
      }

      const format = body.format === 'mp3' ? 'mp3' : 'flac';
      const match = body.match;
      if (!match?.platform || !match?.id) throw new DownloadError('缺少曲目信息');
      const offered = (match.formats ?? []).filter((entry) => entry.format === format);
      const wanted = offered.find((entry) => String(entry.bitrate) === String(body.bitrate)) ?? offered[0];
      const bitrate = wanted?.bitrate ?? (format === 'flac' ? '2000' : '320');
      let url = body.url;
      if (!url || !isPublicUrl(url)) {
        try {
          url = await resolveUrl(match, format, bitrate);
        } catch (resolveError) {
          const again = await searchSong({ title: body.title, artist: body.artist });
          const fresh =
            (again.matches ?? []).find((item) => item.platform === match.platform && item.id === match.id) ??
            again.best;
          if (!fresh) throw resolveError;
          url = await resolveUrl(fresh, format, bitrate);
        }
      }
      if (!isPublicUrl(url)) throw new DownloadError('站点返回的下载地址不可信');

      // 1.9.11：下载前先把「播报片段」拦掉。聚合站约每十次会返回一段十几秒的
      // 语音念白（不是错误码，就是一个 200 的 76KB mp3），老代码只在下载完比对
      // 了 size，而 76979 字节比 64KB 的门槛大，拦不住，76KB 假文件就落到桌面了。
      // 这里先 HEAD 一次，判据命中就重新拿一个直链；再不行才报错。
      const declared = parseSize(wanted?.size);
      let probe = await probeLength(url);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!looksLikeAnnouncement(url, { bytes: probe, duration: Number(wanted?.duration ?? match.duration) || 0 })) break;
        traceNetease('announcement link, retrying: ' + url);
        let again = null;
        try {
          again = await resolveUrl(match, format, bitrate);
        } catch { /* 换不到就下去报错 */ }
        if (!again || !isPublicUrl(again) || again === url) {
          throw new DownloadError('站点返回的是付费提示语音，不是歌曲本身');
        }
        url = again;
        probe = await probeLength(url);
      }
      if (looksLikeAnnouncement(url, { bytes: probe, duration: Number(wanted?.duration ?? match.duration) || 0 })) {
        throw new DownloadError('站点返回的是付费提示语音，不是歌曲本身');
      }

      downloadJob = { path: target, partial: target + '.part', expected: declared > 0 ? declared : 0, startedAt: Date.now(), lastBytes: 0 };
      let saved;
      try {
        saved = await downloadTo(url, target);
      } finally {
        downloadJob = null;
      }
      service.setDefaultDirectory(path.dirname(saved.path ?? target));
      // 落盘后再兜一道：文件小到不像整首歌，或者比站点声明的 size 小太多，删掉报错。
      if (saved.bytes < 64 * 1024 || (declared > 0 && saved.bytes < declared * 0.6)) {
        rmSync(saved.path, { force: true });
        throw new DownloadError('站点返回的是试听片段而不是完整文件，换个候选或音质再试');
      }
      return { ok: true, ...saved, source: 'aggregator' };
    } catch (error) {
      const reason = body.__neteaseFailure ? `${error?.message ?? error}（网易云：${body.__neteaseFailure}）` : (error?.message ?? String(error));
      return { ok: false, error: reason };
    }
  },
  // 下载没有真进度一直是这个 App 的老问题：/api/download 是一次性 await，
  // 前端只能干瘪地写「下载中」。但文件是分块落到 <name>.part 的 ——
  // 直接报这个文件的大小，就是真实进度，不需要给下载器加回调。
  'GET /api/download-progress': async () => {
    const job = downloadJob;
    if (!job) return { ok: true, active: false };
    let bytes = 0;
    try { bytes = statSync(job.partial).size; } catch { bytes = job.lastBytes; }
    job.lastBytes = bytes;
    return {
      ok: true, active: true, path: job.path, bytes,
      expected: job.expected || 0, startedAt: job.startedAt,
    };
  },
  'POST /api/reveal': async (body) => {
    try {
      const target = String(body.path ?? '').trim();
      if (!target || !path.isAbsolute(target)) throw new DownloadError('路径不合法');
      await new Promise((resolve, reject) => {
        const child = spawn('open', ['-R', target], { stdio: 'ignore' });
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve() : reject(new DownloadError(`open -R 退出码 ${code}`))));
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error) };
    }
  },
  'POST /api/quit': async () => {
    setTimeout(() => process.exit(0), 80);
    return { ok: true };
  },
};

function serveStatic(req, res, pathname) {
  let relative;
  try {
    // %2e%2e%2f 这类编码过的穿越串要先解码再判，否则 isFile 看到的是字面文件名。
    relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  if (relative.includes('\0')) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  const target = path.join(uiDir, relative);
  if (!target.startsWith(uiDir + path.sep) || !existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  createReadStream(target).pipe(res);
}

// 当前正在进行的下载（同一时刻只可能有一个：前端下载页是模态的）。
let downloadJob = null;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/')) {
    // 客户端半途跑掉（面板被关）时不要再往死连接里写，也别让 req 挂着不放。
    req.setTimeout(30_000, () => { try { req.destroy(); } catch { /* 已断开 */ } });
    res.setTimeout(30_000, () => { try { res.destroy(); } catch { /* 已断开 */ } });
    return serveStatic(req, res, url.pathname);
  }

  if (req.headers['x-token'] !== token) return sendJson(res, 403, { ok: false, error: 'bad token' });
  const key = `${req.method} ${url.pathname}`;
  // 下载和登录是「长活」：一个 60 MB 的 FLAC 在慢源上要几分钟，登录要等用户
  // 在手机/浏览器上点确认。以前这两条也吃 30 秒的空闲超时 —— 大文件下到一半
  // 连接被自己掐掉，前端只有「下载中…」永不结束（实测 59.7 MB 的文件早就
  // 落盘了，请求还挂着）。短请求仍然保持 30 秒，免得面板关掉后留一堆死连接。
  // 扫码这两条也算长活：POLL 在 803 之后要等浏览器壳把账号态落库（最多约 8 秒），
  // 加起来可能超过 30 秒的空闲线；被自己的超时掐掉，前端只会看到「连不上网易云」。
  const slow = key === 'POST /api/download'
    || key === 'POST /api/netease/login'
    || key === 'POST /api/netease/qr/poll'
    || key === 'POST /api/netease/qr/start';
  req.setTimeout(slow ? 10 * 60_000 : 30_000, () => { try { req.destroy(); } catch { /* 已断开 */ } });
  res.setTimeout(slow ? 10 * 60_000 : 30_000, () => { try { res.destroy(); } catch { /* 已断开 */ } });
  const handler = routes[key];
  if (!handler) return sendJson(res, 404, { ok: false, error: 'not found' });
  try {
    const body = req.method === 'POST' ? await readJson(req) : {};
    const payload = await handler(body);
    sendJson(res, 200, payload);
  } catch (error) {
    sendJson(res, 200, { ok: false, error: error?.message ?? String(error) });
  }
});

// 端口被占用时以前直接抛未捕获的 'error' 事件，进程带栈退出、握手文件不写，
// 面板那边就是「打开了但一直空白」。现在说人话，并且把已经写下的握手文件清掉。
server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    console.error('[music-id] 本地端口被占用，稍后会自动换一个端口重试');
  } else {
    console.error('[music-id] 服务启动失败：' + (error && error.message ? error.message : String(error)));
  }
  // 不退出：菜单栏进程还活着，用户点面板时还会再来一次。
});

// The menu bar app is our only parent: if it dies we should not linger.
setInterval(() => { if (process.ppid === 1) { cleanupHandshake(); process.exit(0); } }, 2000).unref();

// 图标意外消失（被手动退出 / 崩溃）时自己补回来，别让 App 看着像少了一块。
setInterval(() => { if (!dockTilePid()) ensureDockTile(); }, 15000).unref();

// The menu bar app keeps our stdin open; when it dies we should go with it.
process.stdin.on('end', () => { cleanupHandshake(); process.exit(0); });
process.stdin.on('close', () => { cleanupHandshake(); process.exit(0); });
process.stdout.on('error', () => { cleanupHandshake(); process.exit(0); });

const handshakeFile = path.join(dataDir, 'desktop-server.json');

server.listen(0, '127.0.0.1', () => {
  ensureDockTile();
  const { port } = server.address();
  try {
    writeFileSync(handshakeFile, JSON.stringify({ pid: process.pid, port, token }), { mode: 0o600 });
  } catch {}
  process.stdout.write(JSON.stringify({ port, token }) + '\n');
});

function cleanupHandshake() {
  try {
    const current = JSON.parse(readFileSync(handshakeFile, 'utf8'));
    if (current.pid === process.pid) rmSync(handshakeFile, { force: true });
  } catch {}
  stopDockTile();
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    cleanupHandshake();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 400);
  });
}
