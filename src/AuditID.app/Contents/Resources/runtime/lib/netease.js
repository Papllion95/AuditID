/**
 * 网易云音乐 —— 登录凭据、无损直链解析、下载。
 *
 * 三条实测出来的规矩，改代码前先读一遍：
 *
 *  1. 搜索必须不带头 cookie。带上 MUSIC_U 之后 search/get 恒返回
 *     {"code":405,"msg":"操作频繁，请稍候再试"}，不带就 200。
 *     只有 player/url/v1 需要带 cookie。
 *  2. 漏传 encodeType 时服务端返回的是两段拼接的 400 JSON，
 *     JSON.parse 会抛 SyntaxError，必须 try/catch 才能判出「参数错误」。
 *  3. 无版权/下架曲目在 outer/url 上返回的是 HTTP 200 + 一页 HTML，
 *     所以校验只能看 content-type，不能只看状态码。
 *
 * 另外：网络层下发的一直是明文音频（mp3 的 "ID3" / flac 的 "fLaC"），
 * .ncm 只存在于官方桌面客户端的本地缓存，这里不存在解密环节。
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://interface.music.163.com/api';
const TIMEOUT_MS = 12000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

export class NeteaseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'NeteaseError';
    this.code = code == null ? 0 : code;
  }
}

const runtimeDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helperPath = path.join(runtimeDir, 'bin', 'ncm-login');

export function helperAvailable() {
  return existsSync(helperPath);
}

/* ------------------------------------------------------------------ 凭据 */

function credFile(dataDir) {
  return path.join(dataDir, 'netease.json');
}

/**
 * 读本地凭据。只认 MUSIC_U 一个值——实测另外 38 条 cookie 全是装饰，
 * 把 MUSIC_U 末四位改掉服务端立刻回 -110，说明它被真验签。
 */
export function readCred(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(credFile(dataDir), 'utf8'));
    if (!raw || typeof raw.cookie !== 'string' || !raw.cookie.includes('MUSIC_U=')) return null;
    if (raw.expiresAt && Number(raw.expiresAt) < Date.now()) return null;
    return {
      cookie: raw.cookie,
      userId: Number(raw.userId) || 0,
      nickname: String(raw.nickname || ''),
      vipType: Number(raw.vipType) || 0,
      expiresAt: Number(raw.expiresAt) || 0,
    };
  } catch {
    return null;
  }
}

export function writeCred(dataDir, cred) {
  mkdirSync(dataDir, { recursive: true });
  const file = credFile(dataDir);
  writeFileSync(file, JSON.stringify({ ...cred, savedAt: Date.now() }, null, 2), { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // 不支持 chmod 的文件系统上忽略
  }
  return cred;
}

export function clearCred(dataDir) {
  rmSync(credFile(dataDir), { force: true });
}

/* ------------------------------------------------------------------ 登录 */

/**
 * 弹 WKWebView 扫码登录。helper 与 bin/save-panel 同一套约定：
 * stdout 一行 JSON，退出码 0 成功 / 2 用户取消 / 1 失败。
 */
/**
 * 正在跑的那个登录 helper。用户点了「取消」得有人去杀它 ——
 * 以前没有任何句柄暴露出去，扫码窗口开着就等于一条 5 分钟的挂起请求，
 * 面板里的登录按钮一直是「登录中…」，谁也停不下来。
 */
let activeLogin = null;

export function cancelLogin() {
  // 扫码面板可能走的是桥接进程（--qr），那条也得一起收掉，
  // 否则退出登录后还留着一个后台 WebKit 挂着旧账号的 cookie。
  bridgeKill();
  const current = activeLogin;
  activeLogin = null;
  if (!current) return false;
  try {
    if (current.child && !current.child.killed) current.child.kill('SIGTERM');
  } catch {
    // 已经退出了
  }
  return true;
}

export function loginInteractive(timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    if (!existsSync(helperPath)) {
      reject(new NeteaseError('缺少登录组件（bin/ncm-login）'));
      return;
    }
    if (activeLogin) {
      reject(new NeteaseError('已经有一个登录窗口开着了'));
      return;
    }
    const child = spawn(helperPath, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs + 5000);
    activeLogin = { child, startedAt: Date.now() };
    const done = () => {
      clearTimeout(timer);
      if (activeLogin && activeLogin.child === child) activeLogin = null;
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      done();
      reject(new NeteaseError(error && error.message ? error.message : String(error)));
    });
    child.on('close', (code) => {
      done();
      const line = stdout.trim().split('\n').filter(Boolean).pop();
      let payload = null;
      try {
        payload = line ? JSON.parse(line) : null;
      } catch {
        payload = null;
      }
      if (code === 0 && payload && payload.ok) {
        resolve({
          cookie: String(payload.cookie || ''),
          userId: Number(payload.userId) || 0,
          nickname: String(payload.nickname || ''),
          vipType: Number(payload.vipType) || 0,
          expiresAt: Number(payload.expiresAt) || 0,
        });
        return;
      }
      if (code === 2 || (payload && payload.reason === 'cancelled')) {
        resolve(null);
        return;
      }
      const reason = (payload && payload.error) || stderr.trim() || ('登录组件退出码 ' + code);
      reject(new NeteaseError(reason));
    });
  });
}

/** 只确认当前凭据还有效，不弹窗。 */
export async function verifyCred(cred) {
  const detail = await verifyCredDetail(cred);
  return detail.status === 'ok' ? detail.cred : null;
}

/**
 * 同上，但要分清「票真的死了」和「这次没问成」。
 *
 * verifyCred 把两者都压成 null，于是调用方只能二选一：要么把网络抖动
 * 当成过期（开机断个网就把凭据删了，用户下次得重新扫码），要么永远不清理。
 * 这个版本把结论分开：
 *   ok      服务端认了，附带回填后的凭据
 *   invalid 服务端明确说这个 cookie 不对了（account/profile 都是 null）
 *   unknown 请求本身失败（断网、超时、接口 5xx）—— 什么都不该做
 */
export async function verifyCredDetail(cred) {
  if (!cred) return { status: 'none' };
  try {
    const payload = await call('/nuser/account/get', {}, cred.cookie);
    const profile = payload && payload.profile;
    if (!profile || !profile.nickname) return { status: 'invalid' };
    return { status: 'ok', cred: { ...cred, nickname: profile.nickname, userId: profile.userId, vipType: profile.vipType } };
  } catch {
    return { status: 'unknown' };
  }
}

/* --------------------------------------------------- 扫码登录（App 内自建） */

/**
 * App 内自助扫码登录 —— 走 bin/ncm-login 的桥接模式（--qr）。
 *
 * 为什么不用 node 直接打接口：803 那一包的 MUSIC_U 是 httpOnly cookie，
 * 只有浏览器的 cookie store 收得到。node 侧读 Set-Cookie 响应头永远拿不到
 * （实测 801 阶段服务端根本不发 cookie，803 的票也不在响应头里），于是
 * 每一次真扫码成功都会被判成「没拿到凭据」。helper 里整个流程在 WKWebView
 * 页面内 fetch，成功后用 httpCookieStore.getAllCookies 取票 —— 同机唯一
 * 验证过能成功的路径。
 *
 * 协议：stdin 一行一个命令（START / POLL <key> / STATUS / QUIT），
 * stdout 一行一个 JSON 事件（ready / key / wait / scanned / ok / expired /
 * risk / error）。命令串行发，一条命令对应一个事件，前端不用自己拼状态。
 */

let bridge = null;
let bridgeReady = null;
let bridgePending = null;
let bridgeQueue = Promise.resolve();
let bridgeIdleTimer = 0;
let bridgeWaiter = null;

/** 一条命令一个事件：等下一个事件回来，超时就当失败，别把界面挂在「加载中」。 */
function bridgeNext(timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      bridgePending = null;
      reject(new NeteaseError('登录组件没有响应', 504));
    }, timeoutMs);
    bridgePending = (event) => {
      clearTimeout(timer);
      bridgePending = null;
      resolve(event);
    };
  });
}

function bridgeKill() {
  const current = bridge;
  bridge = null;
  bridgeReady = null;
  bridgePending = null;
  bridgeWaiter = null;
  if (bridgeIdleTimer) {
    clearTimeout(bridgeIdleTimer);
    bridgeIdleTimer = 0;
  }
  if (!current) return;
  try {
    current.child.stdin.end('QUIT\n');
  } catch {
    // 已经退了
  }
  try {
    if (!current.child.killed) current.child.kill('SIGTERM');
  } catch {
    // 已经退了
  }
}

/** 空闲 15 分钟就把这个隐藏的浏览器壳收掉，别让一个后台 WebKit 进程挂一整天。 */
function bridgeTouch() {
  if (bridgeIdleTimer) clearTimeout(bridgeIdleTimer);
  bridgeIdleTimer = setTimeout(() => bridgeKill(), 15 * 60 * 1000);
  if (typeof bridgeIdleTimer === 'object' && bridgeIdleTimer.unref) bridgeIdleTimer.unref();
}

/** 起一个（或复用）桥接进程，等到页面加载完再返回。 */
function bridgeStart() {
  if (bridge && bridgeReady) return bridgeReady;
  if (!existsSync(helperPath)) {
    return Promise.reject(new NeteaseError('缺少登录组件（bin/ncm-login）'));
  }
  const child = spawn(helperPath, ['--qr'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child };
  bridge = state;
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.ev === 'ready' && bridgeWaiter) {
        const done = bridgeWaiter;
        bridgeWaiter = null;
        done();
        continue;
      }
      if (bridgePending) bridgePending(event);
    }
  });
  child.on('error', () => {
    if (bridgeWaiter) {
      const done = bridgeWaiter;
      bridgeWaiter = null;
      done();
    }
    if (bridgePending) bridgePending({ ev: 'error', reason: 'spawn-failed', error: '登录组件起不来' });
  });
  child.on('exit', () => {
    if (bridge === state) {
      bridge = null;
      bridgeReady = null;
    }
    if (bridgePending) bridgePending({ ev: 'error', reason: 'bridge-exit', error: '登录组件意外退出' });
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => {});

  bridgeReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new NeteaseError('登录组件启动超时', 504)), 20000);
    bridgeWaiter = () => {
      clearTimeout(timer);
      bridgeTouch();
      resolve(state);
    };
  });
  bridgeReady.catch(() => {
    bridgeReady = null;
    bridgeKill();
  });
  return bridgeReady;
}

/** 发一条命令并等它的事件；桥接进程没起来就现起一个。 */
function bridgeSend(command, timeoutMs = 15000) {
  const run = async () => {
    await bridgeStart();
    bridgeTouch();
    const child = bridge && bridge.child;
    if (!child) throw new NeteaseError('登录组件不可用', 503);
    const waiting = bridgeNext(timeoutMs);
    child.stdin.write(command + '\n');
    return waiting;
  };
  const result = bridgeQueue.then(run, run);
  bridgeQueue = result.then(
    () => {},
    () => {},
  );
  return result;
}

/** 建一个扫码 key，返回 { key, url }；url 就是二维码里要编的那条链接。 */
export async function qrLoginStart() {
  const event = await bridgeSend('START', 20000);
  if (event.ev !== 'key' || !event.key) {
    throw new NeteaseError(event.error || '拿不到二维码', 502);
  }
  return { key: String(event.key), url: String(event.url || 'https://music.163.com/login?codekey=' + event.key) };
}

/**
 * 查一次扫码状态。
 * status: wait 待扫 / scanned 已扫待确认 / ok 成功 / expired 过期 / risk 没拿到凭据
 * ok 时把凭据一起交回去，由调用方落盘（这里不碰 dataDir，保持这个模块无状态）。
 */
export async function qrLoginPoll(key) {
  // 803 之后 helper 还要等账号态落库（最多 8 次 × ~0.6s），给足时间，
  // 别在真成功前一刻超时把它判成失败。
  const event = await bridgeSend('POLL ' + String(key || ''), 45000);
  const type = String(event.ev || '');
  if (type === 'ok' && event.cookie && String(event.cookie).includes('MUSIC_U=')) {
    const base = {
      cookie: String(event.cookie),
      userId: Number(event.userId) || 0,
      nickname: String(event.nickname || ''),
      vipType: Number(event.vipType) || 0,
      expiresAt: Number(event.expiresAt) || Date.now() + 180 * 24 * 3600 * 1000,
    };
    // 票本身是对的；昵称/VIP 问不到也不算失败，开机那条 session 会补。
    const verified = await verifyCred(base);
    return { status: 'ok', cred: verified || base };
  }
  if (type === 'scanned') return { status: 'scanned' };
  if (type === 'expired') return { status: 'expired' };
  if (type === 'risk' || type === 'error') {
    return {
      status: 'risk',
      detail: {
        event: type,
        reason: event.reason || '',
        error: event.error || '',
        // 失败时把浏览器壳里实际的 cookie 名字带回来：没有 MUSIC_U 是「票没发」，
        // 有别的名字是「票改名了」，两种修法完全不同。
        cookieNames: event.cookieNames || '',
      },
    };
  }
  return { status: 'wait' };
}

/**
 * 问一次「这个浏览器壳里现在是不是已经登录了」。
 * 已经登录就直接把票交回来 —— 用户以前在这个 App 里登过，就不该再扫一次。
 */
export async function qrLoginProfile() {
  const event = await bridgeSend('PROFILE', 20000);
  if (event.ev === 'ok' && event.cookie && String(event.cookie).includes('MUSIC_U=')) {
    const base = {
      cookie: String(event.cookie),
      userId: Number(event.userId) || 0,
      nickname: String(event.nickname || ''),
      vipType: Number(event.vipType) || 0,
      expiresAt: Number(event.expiresAt) || Date.now() + 180 * 24 * 3600 * 1000,
    };
    const verified = await verifyCred(base);
    return { status: 'ok', cred: verified || base };
  }
  return { status: 'none', detail: { reason: event.reason || '' } };
}

/** 退出登录：把浏览器壳里的 cookie 一起清掉，否则换号时 PROFILE 还报上一个账号。 */
export async function qrLoginClear() {
  try {
    await bridgeSend('CLEAR', 12000);
  } catch {
    // 桥接没起来就没什么可清的
  }
  bridgeKill();
  return true;
}

/** 关掉桥接进程（退出登录 / 取消 / 进程退出时调用）。 */
export function cancelLoginBridge() {
  bridgeKill();
  return true;
}

/* ------------------------------------------------------------------ 请求 */

async function call(pathname, query, cookie) {
  const url = new URL(API + pathname);
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, String(value));
  const headers = { 'user-agent': UA, referer: 'https://music.163.com/' };
  if (cookie) headers.cookie = cookie;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    // 漏参数时服务端回的是两段 400 JSON 拼接，这里统一当「参数错误」。
    throw new NeteaseError('接口返回无法解析（多半是参数不全）', 400);
  }
}

/* ------------------------------------------------------------------ 歌词 */

/**
 * 拿一首歌的歌词（原文 + 译文）。
 *
 * 接口：POST /api/song/lyric，参数 id / tv / lv / rv / kv 全填 -1（网易云的惯例，
 * -1 = 最新版本）。返回 lrc.lyric 是原文，tlyric.lyric 是中文译文（中文歌通常为空）。
 * 不需要 cookie，也不需要签名 —— 实测未登录直接 200。
 *
 * 只有网易云来源的歌有 id；AudD / ACRCloud 识别出来的要先按歌名艺人搜一次换 id。
 * 拿不到（纯音乐 / 无歌词 / 接口挂）就返回 null，让上层隐藏歌词入口。
 */
export async function lyrics(id) {
  const songId = String(id == null ? '' : id).trim();
  if (!/^\d+$/.test(songId)) return null;
  const url = new URL(API + '/song/lyric');
  url.searchParams.set('id', songId);
  for (const key of ['tv', 'lv', 'rv', 'kv']) url.searchParams.set(key, '-1');
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'user-agent': UA,
      referer: 'https://music.163.com/',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: '',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return null;
  }
  if (!payload || payload.code !== 200) return null;
  const plain = payload.lrc && typeof payload.lrc.lyric === 'string' ? payload.lrc.lyric : '';
  const trans = payload.tlyric && typeof payload.tlyric.lyric === 'string' ? payload.tlyric.lyric : '';
  const lines = parseLrc(plain, trans);
  // 网易云对「没歌词」的曲子回的不是空串，而是一行「暂无歌词」（时间 0）。
  // 这种也算没有，让上层把入口藏掉，而不是点开看到一片空白。
  if (!lines.length) return null;
  // 占位词（「纯音乐，请欣赏」+ 只有作曲/编曲两行）不是歌词，但**这里不能直接
  // 返回 null**：调用方需要区分「这首没词」和「这首有词只是我们没敢用」，
  // 两种情况的文案完全不同。打上标记让上层决定怎么展示。
  return {
    id: songId,
    lines,
    hasTranslation: lines.some((line) => line.tr),
    placeholder: isPlaceholderLyrics(lines),
  };
}

/** 曲目信息行：作词/作曲/编曲 …… 它们出现在每首歌的歌词开头，不是歌词。 */
const CREDIT_LINE = /^(作词|作曲|作詞|編曲|编曲|混音|制作|制作人|录音|錄音|母带|母帶|监制|監製|吉他|钢琴|鋼琴|弦乐|弦樂|和声|和聲|出品|發行|发行|OP|SP)\s*[:：]/;

/** 明确写着「没有词」的占位行。 */
const PLACEHOLDER_LINE = [
  /^暂无歌词?$/,
  /^暫無歌詞?$/,
  /^纯音乐[，,]?\s*请?欣赏$/,
  /^純音樂[，,]?\s*請?欣賞$/,
  /^纯音乐$/,
  /^純音樂$/,
  /^此歌曲为没有填词的纯音乐.*$/,
  /^instrumental(\s+track)?$/i,
];

/**
 * 这段「歌词」其实不是歌词吗？
 *
 * 实测：`稻香(治愈版)` 的歌词是 3 行 —— 「作曲 : 呱唧 / 编曲 : 呱唧 /
 * 纯音乐，请欣赏」。以前这种会原样铺进歌词面板：歌名对得上、面板正常滚动，
 * 用户看到的是别人翻唱的曲目信息页，而不是词。判断标准取保守的一侧：
 * 只有整篇都是占位/曲目信息才判占位，一句都不留。
 */
export function isPlaceholderLyrics(lines) {
  const texts = (Array.isArray(lines) ? lines : [])
    .map((line) => String((line && line.text) || '').trim())
    .filter(Boolean);
  if (!texts.length) return true;
  return texts.every((text) => PLACEHOLDER_LINE.some((re) => re.test(text)) || CREDIT_LINE.test(text));
}

/**
 * 候选艺人里是否有目标艺人。候选常写成「周杰伦. / 街道办GDC/欧阳耀莹.」这种
 * 多艺人串，必须先切开再逐项比；只做整体 includes 会让「周杰伦」命中一串
 * 无关的合唱。
 */
function artistMatches(want, got) {
  const target = norm(want);
  if (!target) return true;
  const parts = String(got == null ? '' : got)
    .split(/[/、&,，;；]|\s(?:feat\.?|ft\.?)\s/iu)
    .map(norm)
    .filter(Boolean);
  if (!parts.length) return false;
  return parts.some((part) => {
    if (part === target) return true;
    // 允许「周杰伦」↔「周杰伦♚」这种带装饰符的写法，但不容忍长度差太大：
    // 「周杰伦」不该匹配上「周杰伦的伴奏乐队」。
    const short = part.length <= target.length ? part : target;
    const long = part.length <= target.length ? target : part;
    return long.includes(short) && short.length / long.length >= 0.6;
  });
}

/**
 * 按「歌名 + 艺人」找一份**敢用**的歌词。
 *
 * 为什么不复用 `findMatch`：那条路要的是「能下发音频的条目」，会真的去 resolve
 * 直链；歌词不需要能播，但需要**同名同人**，判据完全不同。
 *
 * 三道闸，缺一不可（每一道都对应一个实测过的错配）：
 *  1. 标题打分 ≥ minScore；`scoreCandidate` 已经把「(Live)」「(钢琴版)」压下去。
 *  2. 艺人必须对得上 —— 网易云的搜索结果里，同名翻唱的数量远多于原唱，
 *     而且标题打分对同名翻唱是无差别的（一律 100 分），只靠标题必然挑错。
 *  3. 目标标题没有版本括号、候选却有时，直接否掉 —— 「稻香」被匹配成
 *     「稻香(治愈版)」就是栽在这条上：括号里是「治愈版」，`scoreCandidate`
 *     只扣 22 分，它反而因为艺人写法近似而拿到 106 分排第一。
 *
 * 返回 { ok, ... }，失败时带 reason，让面板能说清是「没搜到」「只有翻唱」
 * 还是「搜到了但没词」—— 这三种对用户意味着完全不同的下一步。
 */
/** 候选标题里声明的「原唱是谁」：`晴天 (原唱 周杰伦)` / `[原唱: 周杰伦]` → 周杰伦。 */
function declaredOriginal(title) {
  const text = String(title == null ? '' : title);
  const re = /[（(\[【]\s*(?:原唱|原曲|原唱版)\s*[:：]?\s*([^)）\]】]{1,24})[)）\]】]/giu;
  const out = [];
  let hit;
  while ((hit = re.exec(text))) out.push(hit[1]);
  return out.join('/');
}

/** 真正算「词」的行数：曲目信息行和占位行都不算。 */
function meaningfulLines(lines) {
  return (Array.isArray(lines) ? lines : []).filter((line) => {
    const text = String((line && line.text) || '').trim();
    return text && !CREDIT_LINE.test(text) && !PLACEHOLDER_LINE.some((re) => re.test(text));
  }).length;
}

export async function findLyrics(want, options) {
  const opts = options || {};
  const keyword = [want.title, want.artist].filter(Boolean).join(' ').trim();
  if (!keyword) throw new NeteaseError('缺少歌名');
  const limit = Number(opts.limit) || 12;
  const tries = Number(opts.tries) || 6;
  const minScore = opts.minScore == null ? 70 : Number(opts.minScore);

  // ── 第一顺位：艺人自己的曲库 ──────────────────────────────────────────
  // 歌曲搜索拿不到原唱（见 findOriginal 的注释），所以只要艺人名可用，就先
  // 去他的曲库里点名。命中即用，不再看搜索。
  let candidates = [];
  let searched = null;
  if (want.artist) {
    try {
      const original = await findOriginal(want, { limit: 100 });
      if (original) candidates = [Object.assign({}, original, { declared: '', via: 'artist' })];
    } catch {
      // 艺人接口挂了不该让整次查词失败，落到搜索。
    }
  }

  // ── 第二顺位：歌曲搜索 ────────────────────────────────────────────────
  if (!candidates.length) {
    const list = await search(keyword, limit);
    if (!list.length) {
      return {
        ok: false,
        reason: 'not-found',
        error: want.artist ? '网易云没有搜到这首歌' : '网易云没有搜到这首歌',
      };
    }
    const wantBase = baseTitle(want.title);
    const wantBracket = bracketText(want.title);
    searched = list.map((cand) => Object.assign({}, cand, {
      score: scoreCandidate(cand, want),
      declared: declaredOriginal(cand.title),
      via: 'search',
    }));

    // 搜索里值得一试的只有两种（各自对应一类实测过的坑）：
    //  a) 同名同人 —— 原唱条目本身（英文歌常见，艺人名不会撞）；
    //  b) 标题主体相同、且括号里自己声明了「原唱: 目标艺人」——这类翻唱
    //     通常直接挂原曲歌词（实测 #2668397359「晴天 (原唱 周杰伦)」65 行，
    //     正文就是真词），而**没声明原唱的同名条目**（`晴天/Jay`、
    //     `稻香/何兵兵`）是三行完全不同的原创小样，绝不能拿来充数。
    // 声明型条目分数往往低于 minScore（艺人列是翻唱者，拿不到艺人分），
    // 所以它不受 minScore 拦截，只看「主体同名 + 声明对得上」。
    candidates = searched
      .filter((cand) => {
        const byArtist = cand.score >= minScore
          && artistMatches(want.artist, cand.artist)
          && !(!wantBracket && bracketText(cand.title) && !cand.declared);
        if (byArtist) return true;
        return Boolean(wantBase) && baseTitle(cand.title) === wantBase
          && Boolean(cand.declared) && artistMatches(want.artist, cand.declared);
      })
      .sort((a, b) => {
        const aCover = Boolean(a.declared) && !artistMatches(want.artist, a.artist);
        const bCover = Boolean(b.declared) && !artistMatches(want.artist, b.artist);
        if (aCover !== bCover) return aCover ? 1 : -1; // 原唱优先于声明翻唱
        return b.score - a.score;
      })
      .slice(0, tries);

    if (!candidates.length) {
      // 区分「压根没这首歌」和「有同名但都是别人的作品」：后者用户能自己
      // 判断要不要认，前者只能换个词再搜。
      const sameTitle = searched.some((cand) => wantBase && baseTitle(cand.title) === wantBase);
      return {
        ok: false,
        reason: sameTitle ? 'cover-only' : 'not-found',
        error: sameTitle
          ? '网易云上的同名版本都是翻唱或二次创作，歌词与这首歌无关，没有采用'
          : '网易云没有搜到这首歌',
      };
    }
  }

  let sawPlaceholder = false;
  for (const cand of candidates) {
    let found = null;
    try {
      found = await lyrics(cand.id);
    } catch {
      // 单条取词失败不该中断整轮：候选表里还有别的版本。
      continue;
    }
    if (!found) continue;
    if (found.placeholder || meaningfulLines(found.lines) < 2) {
      // 曲目信息页（「纯音乐，请欣赏」）或只剩一两行字，换下一个候选。
      sawPlaceholder = true;
      continue;
    }
    const cover = Boolean(cand.declared) && !artistMatches(want.artist, cand.artist);
    return {
      ok: true,
      id: found.id,
      lines: found.lines,
      hasTranslation: found.hasTranslation,
      matched: {
        title: cand.title,
        artist: cand.artist,
        cover,
        declared: cand.declared || '',
        via: cand.via || 'search',
      },
      score: cand.score == null ? 0 : cand.score,
    };
  }

  return {
    ok: false,
    reason: sawPlaceholder ? 'instrumental' : 'empty',
    error: sawPlaceholder ? '这首歌在网易云只有纯音乐曲目，没有歌词' : '这首歌没有歌词',
  };
}

/**
 * LRC → [{ t: 秒, text, tr }]。
 * 一行可能有多个时间标签（[00:12.00][01:20.00]同一句），每个都要出。
 * 元信息行（[ti:] [ar:] [by:]）跳过；译文按时间就近配对（±0.35 秒）。
 */
function parseLrc(plain, trans) {
  const parse = (source) => {
    const out = [];
    if (!source) return out;
    for (const raw of source.split(/\r?\n/)) {
      const stamps = [];
      const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      let hit;
      while ((hit = re.exec(raw))) {
        const minutes = Number(hit[1]);
        const seconds = Number(hit[2]);
        const frac = hit[3] ? Number(('0.' + hit[3]).slice(0, 4)) : 0;
        stamps.push(minutes * 60 + seconds + frac);
      }
      const text = raw.replace(/\[[^\]]*\]/g, '').trim();
      if (!text || !stamps.length) continue;
      for (const t of stamps) out.push({ t, text });
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  };
  const main = parse(plain);
  if (!main.length) return [];
  const sub = parse(trans);
  return main.map((line) => {
    let best = null;
    let bestGap = 0.35;
    for (const cand of sub) {
      const gap = Math.abs(cand.t - line.t);
      if (gap <= bestGap) { bestGap = gap; best = cand; }
    }
    return { t: Math.round(line.t * 100) / 100, text: line.text, tr: best ? best.text : '' };
  });
}

/* ------------------------------------------------------------------ 搜索 */

/**
 * 搜索。刻意不带 cookie——带上就是恒 405。
 * 返回的 id 只用于展示，不要拿它覆盖识别结果里的 neteaseId：
 * 实测「稻香 周杰伦」首条是翻唱、「晴天 周杰伦」首条是 RyaVocal 的翻唱，
 * 用搜索去猜原唱会错；识别接口给的 song.id 才是精确的。
 */
export async function search(keyword, limit = 8) {
  const payload = await call('/search/get', { s: keyword, type: 1, limit: limit, offset: 0 }, null);
  if (!payload || payload.code !== 200) {
    throw new NeteaseError((payload && payload.msg) || '搜索失败', payload && payload.code);
  }
  const songs = (payload.result && payload.result.songs) || [];
  return songs.map((song) => ({
    id: String(song.id),
    title: song.name,
    artist: (song.artists || song.ar || []).map((entry) => entry.name).filter(Boolean).join(' / '),
    album: (song.album && song.album.name) || (song.al && song.al.name) || '',
    duration: Number(song.duration || song.dt || 0),
    cover: (song.album && song.album.picUrl) || (song.al && song.al.picUrl) || '',
  }));
}

/* ------------------------------------------------------------ 艺人主页曲库 */

/**
 * 网易云的**歌曲搜索**几乎不给原唱条目。
 *
 * 实测（未登录 + 已登录都一样）：搜「晴天 周杰伦」前 10 条全是翻唱
 * （RyaVocal / Jay / 舟子 / GYBeat / 纪钧瀚 / Lucky小爱），扩到 50 条也没有
 * 周杰伦本人那一条；「告白气球 周杰伦」同样。三个搜索入口
 * （interface.music.163.com /api/search/get、music.163.com /api/cloudsearch/pc
 * 的 GET 和 POST）返回的顺序完全一致，换接口解决不了。
 *
 * 但**艺人主页的歌列表**里原唱都在：`/api/v1/artist/songs?id=6452&limit=100&order=hot`
 * 第一页就同时有 稻香 #185709、晴天 #186016、七里香 #186001、夜曲 #185904、
 * 告白气球 #418603077。所以「找原唱」要按艺人走，不能按歌名走。
 *
 * 代价是要多一次请求（先按名字找艺人 id），因此只在需要原唱时才走这条。
 */
async function findArtist(name) {
  const keyword = String(name == null ? '' : name).trim();
  if (!keyword) return null;
  const payload = await call('/search/get', { s: keyword, type: 100, limit: 8, offset: 0 }, null);
  if (!payload || payload.code !== 200) return null;
  const list = ((payload.result && payload.result.artists) || []).slice();
  if (!list.length) return null;
  const target = norm(keyword);
  // 精确同名优先，其次才是「包含」（「买辣椒也用券」在库里叫「_-买辣椒也用券-_」）。
  const exact = list.find((entry) => norm(entry.name) === target);
  const loose = list.find((entry) => {
    const got = norm(entry.name);
    if (!got || !target) return false;
    const short = got.length <= target.length ? got : target;
    const long = got.length <= target.length ? target : got;
    return long.includes(short) && short.length / long.length >= 0.6;
  });
  return exact || loose || null;
}

/** 艺人主页的热门曲目（第一页 100 首，足够覆盖绝大多数查歌词场景）。 */
async function artistSongs(artistId, limit = 100) {
  const payload = await call('/v1/artist/songs', {
    id: artistId,
    offset: 0,
    limit,
    order: 'hot',
  }, null);
  if (!payload || payload.code !== 200) return [];
  return (payload.songs || []).map((song) => ({
    id: String(song.id),
    title: song.name,
    artist: (song.artists || song.ar || []).map((entry) => entry.name).filter(Boolean).join(' / '),
    album: (song.album && song.album.name) || (song.al && song.al.name) || '',
    duration: Number(song.duration || song.dt || 0),
    cover: (song.album && song.album.picUrl) || (song.al && song.al.picUrl) || '',
    // noCopyrightRcmd 非空 = 这条在库里但不能播（「其它版本可播」）。
    // 只要歌词的话它可以照用，所以这里只记下来，不筛掉。
    playable: !song.noCopyrightRcmd,
  }));
}

/**
 * 按「歌名 + 艺人」在**艺人自己的曲库**里找原唱条目。
 *
 * 判据比搜索严得多：标题主体必须一致，且候选艺人必须真的等于目标艺人 ——
 * 曲库列表本来就属于这个艺人，所以这里几乎不会错配，唯一要防的是
 * 「同一首歌的 Live / 钢琴版 / 伴奏版」排在同名前头。
 */
export async function findOriginal(want, options) {
  const opts = options || {};
  const title = String(want.title == null ? '' : want.title).trim();
  const artist = String(want.artist == null ? '' : want.artist).trim();
  if (!title || !artist) return null;
  const found = await findArtist(artist);
  if (!found) return null;
  const songs = await artistSongs(found.id, Number(opts.limit) || 100);
  if (!songs.length) return null;

  const wantBase = baseTitle(title);
  const wantBracket = bracketText(title);
  const ranked = songs
    .map((song) => Object.assign({}, song, { score: scoreCandidate(song, { title, artist, duration: want.duration }) }))
    .filter((song) => {
      const base = baseTitle(song.title);
      if (!wantBase || base !== wantBase) return false;
      if (!artistMatches(artist, song.artist)) return false;
      // 目标没写版本括号时，不让 (Live) / (钢琴版) 顶掉录音室版。
      if (!wantBracket && bracketText(song.title)) return false;
      return true;
    })
    .sort((a, b) => b.score - a.score);

  return ranked[0] || null;
}

/* ------------------------------------------------------- 按名字回查（兜底） */

/* 识别结果给的 song.id 是精确的，但它指向的那一条未必「能下发」：
 * 下架、会员过期、只剩翻唱版本，都会让 resolve 回 -110 / 404。
 * 用户看到的却是「这首歌没有网易云音源」，而他在网易云 App 里搜一下就找到了。
 *
 * 所以拿不到直链时按「歌名 + 艺人」再搜一次，但不是盲取第一条 ——
 * 实测「稻香 周杰伦」首条是街道办GDC 的治愈版翻唱、「晴天 周杰伦」首条是
 * RyaVocal 的翻唱。必须打分挑，再用 resolve 验证，能解析的才算数。
 */

const VERSION_HINT = /live|remix|acoustic|instrumental|inst\b|伴奏|纯音乐|cover|翻唱|片段|demo|dj|女声|男声|加快|减速|原唱/i;

function norm(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/\s*(?:feat\.?|ft\.?|featuring)\s.*$/u, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 括号里的版本标记（治愈版 / Live / 原唱 周杰伦 …），用来压掉翻唱和改编。 */
function versionTag(title) {
  const text = String(title == null ? '' : title);
  let tag = '';
  const re = /[（(\[【]([^)）\]】]{0,24})[)）\]】]/g;
  let hit;
  while ((hit = re.exec(text))) {
    if (VERSION_HINT.test(hit[1])) tag += hit[1];
  }
  return norm(tag);
}

/** 去掉所有括号内容（含 (Live) / （治愈版） / [原唱: 周杰伦]）后的标题主体。 */
function baseTitle(title) {
  return norm(String(title == null ? '' : title).replace(/[（(\[【][^)）\]】]*[)）\]】]/g, ''));
}

/** 括号里的全部内容（不带版本判断），用来区分同名不同版本。 */
function bracketText(title) {
  const text = String(title == null ? '' : title);
  const out = [];
  const re = /[（(\[【]([^)）\]】]{0,32})[)）\]】]/g;
  let hit;
  while ((hit = re.exec(text))) out.push(hit[1]);
  return norm(out.join(''));
}

/**
 * 给一个搜索候选打分。want = { title, artist, duration }，duration 单位必须是毫秒。
 * 标题对不上直接判负 —— 宁可回「没有」，也不要给用户下错歌。
 *
 * ★ 包含判断必须带长度比：实测「不存在的歌名XYZQW」会被判成命中「存在」，
 * 因为前者字面上包含后者（不**存在**的歌名）。只按 includes 判会下错歌。
 */
export function scoreCandidate(cand, want) {
  const wantTitle = norm(want.title);
  const gotTitle = norm(cand.title);
  const wantBase = baseTitle(want.title);
  const gotBase = baseTitle(cand.title);
  const wantArtist = norm(want.artist);
  const gotArtist = norm(cand.artist);
  const wantBracket = bracketText(want.title);
  const gotBracket = bracketText(cand.title);
  let score = 0;

  if (wantTitle && gotTitle === wantTitle) score += 100;
  // 主体一样但括号里不一样，不该和完全同名同分：用户要 (A Capella Version)，
  // 只给一个朴素版 "Angel" 是另一首录音，得让它排后面。
  else if (wantBase && gotBase && wantBase === gotBase) score += wantBracket === gotBracket ? 100 : 72;
  else {
    const a = wantBase || wantTitle;
    const b = gotBase || gotTitle;
    const short = a.length <= b.length ? a : b;
    const long = a.length <= b.length ? b : a;
    const ratio = long ? short.length / long.length : 0;
    if (a && b && (a.includes(b) || b.includes(a)) && ratio >= 0.6) score += 46;
    else score -= 80;
  }

  if (wantArtist && gotArtist === wantArtist) score += 60;
  else if (wantArtist && gotArtist && (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist))) score += 34;

  const wantVer = versionTag(want.title);
  const gotVer = versionTag(cand.title);
  if (!wantVer && gotVer) score -= 26;
  else if (wantVer && gotVer && wantVer !== gotVer) score -= 20;
  // 括号内容对不上再压一层（cand 少了那个版本说明，或者说的是另一个版本）。
  if (wantBracket && !gotBracket) score -= 22;
  else if (wantBracket && gotBracket && wantBracket !== gotBracket) score -= 18;

  const wd = Number(want.duration) || 0;
  const gd = Number(cand.duration) || 0;
  if (wd > 1000 && gd > 1000) {
    const diff = Math.abs(wd - gd) / 1000;
    if (diff <= 2) score += 30;
    else if (diff <= 6) score += 14;
    else if (diff > 25) score -= 45;
  }
  return score;
}

/**
 * 按名字回查一首能下发的歌：打分 → 取前几名逐个 resolve → 第一个能解析的胜出。
 * 全部失败返回 null（调用方据此说「没有网易云音源」，那是真的没有）。
 */
export async function findMatch(want, options) {
  const opts = options || {};
  const keyword = [want.title, want.artist].filter(Boolean).join(' ').trim();
  if (!keyword) throw new NeteaseError('缺少歌名');
  const limit = Number(opts.limit) || 12;
  const tries = Number(opts.tries) || 4;
  const minScore = opts.minScore == null ? 70 : Number(opts.minScore);

  // ★ 先走艺人曲库点名。
  //
  // 这里以前直接拿搜索结果打分排序，实测会下错歌：搜「稻香 周杰伦」，首条是
  // 「稻香(治愈版) / 周杰伦. / 街道办GDC/欧阳耀莹.」，120 秒，能解析、能下载，
  // 打分 106 排第一（`norm('周杰伦.')` 会把点去掉，艺人算精确相等）。于是用户
  // 点「稻香」，下来的是别人的两分钟翻唱，文件名还写着稻香。
  // 「晴天」同理下来的是 #3440441479「晴天 / Jay」112 秒的原创小样。
  //
  // 艺人曲库里原唱是真在的（稻香 #185709、晴天 #186016），所以先按艺人点名。
  let original = null;
  if (want.artist) {
    try {
      original = await findOriginal(want, { limit: 100 });
    } catch {
      // 艺人接口挂了就只走搜索。
    }
  }

  let originalFailure = null;
  if (original) {
    try {
      const info = await resolveUrl(original.id, { cred: opts.cred, prefer: opts.prefer || 'lossless' });
      return {
        id: original.id,
        title: original.title,
        artist: original.artist,
        album: original.album,
        cover: original.cover,
        duration: original.duration,
        score: original.score,
        via: 'artist',
        info,
      };
    } catch (error) {
      // 原唱点名成功、但拿不到直链。这里**不能**顺手落到搜索候选：
      // 搜索里全是翻唱，用户点「稻香」下来两分钟翻唱比"下不到"更糟 ——
      // 下不到至少知道自己该登录/换源，下错了是听完才发现。
      // 把原因带回去，由上层决定提示登录还是提示无版权。
      originalFailure = error;
    }
  }

  // 原唱确定存在却下不了：直接返回阻塞信息，不再往下挑翻唱。
  if (original && originalFailure) {
    const message = originalFailure && originalFailure.message ? originalFailure.message : '';
    // 没登录时匿名请求会被服务端回 404，看着像"这首歌下架了"，其实只是
    // 缺凭据。把「压根没有 cred」也算成需要登录，提示才不会误导。
    const needsLogin = !opts.cred
      || /登录|会员/.test(message)
      || Number(originalFailure && originalFailure.code) === -110;
    return {
      id: original.id,
      title: original.title,
      artist: original.artist,
      album: original.album,
      cover: original.cover,
      duration: original.duration,
      score: original.score,
      via: 'artist',
      blocked: needsLogin ? 'login' : 'unavailable',
      reason: needsLogin
        ? '原唱这条需要登录网易云才能拿到音频'
        : (message || '原唱这条暂时没有可用的音频'),
      info: null,
    };
  }

  const list = await search(keyword, limit);
  if (!list.length) return null;
  const ranked = list
    .map((cand) => Object.assign({}, cand, { score: scoreCandidate(cand, want), via: 'search' }))
    .filter((cand) => cand.score >= minScore)
    .filter((cand) => !original || cand.id !== original.id)
    .sort((a, b) => b.score - a.score)
    .slice(0, tries);

  for (const cand of ranked) {
    try {
      const info = await resolveUrl(cand.id, { cred: opts.cred, prefer: opts.prefer || 'lossless' });
      return {
        id: cand.id,
        title: cand.title,
        artist: cand.artist,
        album: cand.album,
        cover: cand.cover,
        duration: cand.duration,
        score: cand.score,
        via: cand.via || 'search',
        info,
      };
    } catch {
      // 这一条下不了（下架 / 会员 / 解析失败），换下一名。
    }
  }
  return null;
}

/* ------------------------------------------------------------------ 直链 */

/**
 * 会员曲目的直链会带 authSecret=...&，m7xx/m8xx 边缘节点把这个参数当成
 * "来源鉴权"，任何请求都回 403 + x-auth-msg: auth failed - origin failed。
 * 去掉它之后同一个 host 立刻回 200 并吐完整音频（实测十年 21.8MB / 起风了
 * 115MB 无损全程可下）。免费曲目本来就没这个参数，处理一次无副作用。
 * 注意：vuutv 是要保留的，真正触发 403 的只有 authSecret。
 */
function stripAuthSecret(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has('authSecret')) return url;
    parsed.searchParams.delete('authSecret');
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * 解析一首歌的无损直链。
 *
 * level 阶梯：先 lossless（能拿就一定是真 flac），拿不到退 exhigh（320k mp3）。
 * 没有会员时服务端会把 lossless 静默降级成 exhigh，所以既要看 code 也要看 type。
 */
export async function resolveUrl(id, options) {
  const opts = options || {};
  const songId = String(id == null ? '' : id).trim();
  if (!/^\d+$/.test(songId)) throw new NeteaseError('没有可用的网易云歌曲 ID');

  const ladder = opts.prefer === 'mp3'
    ? [['exhigh', 'mp3']]
    : [['lossless', 'flac'], ['exhigh', 'mp3']];

  let lastError = null;
  for (const step of ladder) {
    const level = step[0];
    const encodeType = step[1];
    let payload;
    try {
      payload = await call('/song/enhance/player/url/v1', {
        ids: '[' + songId + ']',
        level: level,
        encodeType: encodeType,
      }, opts.cred && opts.cred.cookie);
    } catch (error) {
      lastError = error;
      continue;
    }
    const list = (payload && payload.data) || [];
    const item = list[0];
    if (!item) {
      lastError = new NeteaseError('接口没有返回数据', payload && payload.code);
      continue;
    }
    if (item.code !== 200 || !item.url) {
      // -110 = 会员失效 / 曲目下架；404 = 查无此曲。都先试下一档再报。
      const message = item.code === -110
        ? '这首歌需要会员或已下架'
        : (item.message || ('无法获取下载地址（' + item.code + '）'));
      lastError = new NeteaseError(message, item.code);
      continue;
    }
    // ★ 必须剥掉 authSecret 再交给 CDN。带会员凭据解析出的直链多一个
    // authSecret 参数，m7xx/m8xx 边缘节点会把它当"来源鉴权"，回
    // 403 + x-auth-msg: auth failed - origin failed（238 字节 HTML）。
    // 同一个 URL 去掉 authSecret 立刻 200 并回完整音频；免费曲目本来
    // 就没有这个参数，所以这步对两种曲目都安全。
    return {
      url: stripAuthSecret(String(item.url)),
      type: String(item.type || '').toLowerCase(),
      level: String(item.level || level),
      bitrate: Number(item.br) || 0,
      size: Number(item.size) || 0,
      md5: String(item.md5 || ''),
      expiresIn: Number(item.expi) || 1200,
      fee: Number(item.fee) || 0,
    };
  }
  throw lastError || new NeteaseError('无法获取下载地址');
}

/* ------------------------------------------------------------------ 下载 */

/**
 * 把直链落到磁盘。和 download.js 的 downloadTo 不是一回事：
 * 那边只校验「文件别太小」，这边必须额外挡掉 HTML——无版权曲目
 * 在 outer/url 上回 200 + 107191 字节的 404 页面，能骗过大小检查。
 */
/**
 * 把响应体读进文件，带「停滞即收尾」。
 *
 * 为什么不用 pipeline / for-await：这个 CDN（网易云 outer 链、聚合站 CDN 都有）
 * 会把最后一个字节发完却**不关闭连接**，响应体永远等不到 EOF。
 * 实测 59.7 MB 的 FLAC 在 3 秒内就写满了，请求却挂了 6 分钟 ——
 * 界面上只剩「下载中…」，用户只能强退。
 *
 * 所以自己 getReader()，每次 read 和 15 秒定时器赛跑：谁先到算谁。
 * 定时器赢了就 abort 请求并按「已收到的字节」收尾（大小检查在后面兜着）。
 */
async function writeBodyWithStallGuard(response, partial) {
  const fs = await import('node:fs');
  const STALL_MS = 15000;
  const expected = Number(response.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(partial);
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
      // 不进 abort：只要把 reader 停掉就够了。abort 会让 fetch 抛 AbortError，
      // 外面会把它误判成「硬超时」。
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

export async function fetchAudio(url, targetPath) {
  const absolute = path.resolve(targetPath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  const partial = absolute + '.part';
  const fs = await import('node:fs');
  const { Readable } = await import('node:stream');
  // 这个 CDN 会「发完最后一个字节但不关连接」，响应体既不结束也不报错。
  // pipeline / for-await 都会一直等 EOF —— 实测 59.7 MB 的 FLAC 早就写完，
  // 请求却挂了 6 分钟，界面上只剩「下载中…」。
  // 所以自己控一个 AbortController：15 秒没有新字节就主动 abort，
  // 把「已经落盘的部分」当成完整文件收尾（大小检查在后面兜着）。
  const ac = new AbortController();
  const HARD_MS = 10 * 60 * 1000;
  let timedOut = false;
  const hard = setTimeout(() => { timedOut = true; ac.abort(); }, HARD_MS);
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': UA, referer: 'https://music.163.com/' },
      signal: ac.signal,
    });
    if (!response.ok || !response.body) {
      throw new NeteaseError('下载失败：HTTP ' + response.status);
    }
    const type = String(response.headers.get('content-type') || '').toLowerCase();
    if (type.includes('text/html') || type.includes('application/json')) {
      throw new NeteaseError('服务器返回的是网页而不是音频，多半是链接已过期或该曲无版权');
    }
    const guarded = await writeBodyWithStallGuard(response, partial);
    // 停滞后收的尾只有在「本来就该收完了」时才可信：站点报了长度却差一大截，
    // 说明是真断了，不能把半个文件当成歌交出去。
    if (guarded.stalled && guarded.expected > 0 && guarded.bytes < guarded.expected * 0.98) {
      throw new NeteaseError('下载中断（只收到 ' + Math.round((guarded.bytes / guarded.expected) * 100) + '%）');
    }
    const size = fs.statSync(partial).size;
    if (size < 64 * 1024) throw new NeteaseError('下载的文件太小（' + size + ' 字节）');
    fs.renameSync(partial, absolute);
    return { path: absolute, bytes: size };
  } catch (error) {
    rmSync(partial, { force: true });
    if (timedOut || (error && (error.name === 'TimeoutError' || error.name === 'AbortError'))) {
      throw new NeteaseError('下载超时（10 分钟）');
    }
    if (error instanceof NeteaseError) throw error;
    throw new NeteaseError(error && error.message ? error.message : String(error));
  } finally {
    clearTimeout(hard);
  }
}
