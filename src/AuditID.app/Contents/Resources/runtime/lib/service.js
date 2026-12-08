/**
 * Host half of the music-id (听歌识曲) bundle.
 *
 * Captures what macOS is currently playing (ScreenCaptureKit, audio only),
 * converts it to a short WAV, then asks two recognizers: Shazam (international
 * catalogue) and NetEase audio-match (much better for Chinese songs). All
 * network work happens in scripts/recognize.py so the Host stays plain Node.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

// 15 秒是「一直听下去」的上限：4.2 秒先抢一次识别，命中就返回；没命中就听满 15 秒
// 再整体扫一遍，仍然没有就报错。以前是 10 秒，用户抱怨「有伴奏/前奏的歌听不出来」。
const CAPTURE_SECONDS = 15;
const HISTORY_LIMIT = 200;
// 同一首歌在这个窗口内重复识别会被合并（15 分钟：一首歌的时长量级）。
const MERGE_WINDOW = 15 * 60 * 1000;
const CAPTURE_TIMEOUT_MS = 40_000;
const RECOGNIZE_TIMEOUT_MS = 120_000;

const TOOL_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

// 全局快捷键默认值。修饰键顺序固定 ctrl → alt → shift → meta，主键永远写小写；
// 菜单栏那份原生代码按同一套字符串去问 Carbon 对应的 keycode，两边必须一致。
const DEFAULT_HOTKEY = 'ctrl+alt+r';
const HOTKEY_MODS = ['ctrl', 'alt', 'shift', 'meta'];
const HOTKEY_KEY = /^(?:[a-z0-9]|f(?:[1-9]|1[0-9]))$/;

/**
 * 把用户敲的组合规范化成 "ctrl+alt+r"，认不出来就返回 null。
 *
 * 只接受「修饰键 + 恰好一个主键」：Carbon 的 RegisterEventHotKey 要的是
 * 一个虚拟键码，两个主键它表示不了。空串是合法值，表示「不用快捷键」。
 */
function normalizeHotkey(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw) return '';
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return '';
  const mods = new Set();
  let key = '';
  for (const part of parts) {
    if (HOTKEY_MODS.includes(part)) { mods.add(part); continue; }
    // 同一个键既收 "r" 也收 "keyr" / "0x0f" 这种手写形式就太宽容了，只认裸主键。
    if (key || !HOTKEY_KEY.test(part)) return null;
    key = part;
  }
  if (!key) return null;
  // 一个修饰键都不带的单键会抢走正常打字，直接拒掉。
  if (!mods.size) return null;
  const ordered = HOTKEY_MODS.filter((mod) => mods.has(mod));
  return [...ordered, key].join('+');
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return undefined;
}

function findPython() {
  return (
    process.env.MUSICID_PYTHON ||
    firstExisting([
      path.join(homedir(), 'Library', 'Application Support', 'ShotPal', 'runtime', 'engine-music', 'bin', 'python'),
      '/opt/homebrew/bin/python3',
      '/usr/local/bin/python3',
      '/usr/bin/python3',
    ]) ||
    'python3'
  );
}

function findFfmpeg(pluginDir) {
  const bundled = path.join(pluginDir, 'bin', 'ffmpeg');
  if (existsSync(bundled)) return bundled;
  const fromEnv = process.env.MUSICID_FFMPEG;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return process.env.MUSICID_FFMPEG || firstExisting(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) || 'ffmpeg';
}

/**
 * 把一份历史按「窗口内同一首只留一条」压一遍（新→旧扫描，保持原顺序）。
 * 老版本的记录里同一首歌能连着出现几十条，打开面板就是满屏同名行。
 * 合并时把次数累加到 repeat 上，信息不丢。
 */
function condense(entries) {
  const out = [];
  const norm = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  for (const entry of entries) {
    const prev = out[out.length - 1];
    const a = prev && Array.isArray(prev.songs) ? prev.songs[0] : null;
    const b = entry && Array.isArray(entry.songs) ? entry.songs[0] : null;
    const sameHead = a && b && norm(a.title) === norm(b.title) && norm(a.artist) === norm(b.artist);
    const bothEmpty = prev && !a && !b;
    // 列表是新→旧存的，所以 prev 比 entry 新，间隔要取绝对值。
    const gap = prev ? Math.abs(Date.parse(entry.at) - Date.parse(prev.at)) : Infinity;
    if ((sameHead || bothEmpty) && gap <= MERGE_WINDOW) {
      prev.repeat = (prev.repeat || 1) + (entry.repeat || 1);
      // 保留较新的时间戳：列表里按时间排，用户找的是「最近那次」。
      if (Date.parse(entry.at) > Date.parse(prev.at)) prev.at = entry.at;
      continue;
    }
    out.push({ ...entry, repeat: entry.repeat || 1 });
  }
  return out;
}

function run(command, args, { timeoutMs = 30_000, env = process.env, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, PATH: `${TOOL_PATH}:${env.PATH ?? ''}` },
    });
    if (onSpawn) onSpawn(child);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${path.basename(command)} 超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(stderr.trim() || `${path.basename(command)} exited ${code}`), { code, stdout, stderr }));
    });
  });
}

export function createMusicIdService({ pluginDir, dataDir }) {
  mkdirSync(dataDir, { recursive: true });
  const historyFile = path.join(dataDir, 'history.json');
  // Fingerprint answers survive between listens for a minute; keeping them on disk is what
  // makes "识别不出来 → 马上再点一次" cheap instead of a full re-sweep.
  const cacheDir = path.join(dataDir, 'ncm-cache');
  // Where the last "选择文件夹" landed. Without this the sheet reopened at ~/Downloads
  // every time, so a folder picked once looked like it had been ignored.
  const settingsFile = path.join(dataDir, 'settings.json');
  const captureBin = path.join(pluginDir, 'bin', 'audio-capture');
  const recognizeScript = path.join(pluginDir, 'desktop', 'recognize.mjs');
  const python = findPython();
  const ffmpeg = findFfmpeg(pluginDir);

  let history = [];
  let condensed = false;
  try {
    const parsed = JSON.parse(readFileSync(historyFile, 'utf8'));
    if (Array.isArray(parsed)) {
      // 老版本没有合并逻辑，同一首歌能被识别几十次（日志里「Angel」连着 19 条）。
      // 打开时按新规则压一遍，用户不必自己一条条删。
      const pressed = condense(parsed);
      condensed = pressed.length !== parsed.length;
      history = pressed;
    } else {
      throw new Error('history 不是数组');
    }
  } catch (error) {
    history = [];
    // 文件存在却读不出来 = 历史坏了（旧版本非原子写 + 断电就会这样）。
    // 以前直接当空数组继续跑，下一次 persist() 就把坏文件覆盖掉，记录永久没了。
    // 现在先把它挪到一边留证，用户想找回还能找到。
    try {
      if (existsSync(historyFile)) {
        renameSync(historyFile, `${historyFile}.broken-${Date.now()}`);
      }
    } catch { /* 挪不动就只能作罢 */ }
    if (error && error.code !== 'ENOENT') {
      console.warn(`[music-id] history.json 读取失败，已备份：${error.message}`);
    }
  }
  // 压缩结果要落盘，否则每次启动都要重算一遍（记录多了这一下不便宜）。
  if (condensed) {
    try {
      writeJsonAtomic(historyFile, history.slice(0, HISTORY_LIMIT));
      console.log(`[music-id] 历史已合并：${history.length} 条`);
    } catch { /* 只读数据目录：这次不落盘，下次再试 */ }
  }

  const fallbackDirectory = path.join(homedir(), 'Downloads');
  let settings = {};
  try {
    const parsed = JSON.parse(readFileSync(settingsFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) settings = parsed;
  } catch {
    settings = {};
  }

  let listening = false;
  let cancelled = false;
  let activeChild = null;
  // 一次识别里会切好几份快照。以前 finally 只删最后一份，一次没命中就是
  // 3~4 个几十 MB 的 f32 文件留在 /tmp —— 一晚上能攒出几个 GB。
  let snapshotFiles = [];
  // 系统「屏幕录制」授权的最近一次实测结论（见 probePermission）。
  // at === 0 表示还没探过 —— 没探过就别说没权限。
  let probeCache = { at: 0, granted: false };
  /** 权限结论：null = 还没探过（别猜）。 */
  function permissionOf() {
    if (probeCache.at === 0) return null;
    return Boolean(probeCache.granted);
  }

  /**
   * 先写临时文件再 rename —— rename 在同一个卷上是原子的。
   * 直接覆盖原文件有两个后果：写到一半断电/被杀，history.json 变成半截 JSON，
   * 下次启动 readJson 解析失败就把整份历史当成空的（用户丢了几百条记录，
   * 界面上也看不出发生了什么）；另外写盘那几毫秒里读文件会读到空内容。
   */
  function writeJsonAtomic(file, value) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(value, null, 2));
      renameSync(tmp, file);
      return true;
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* 临时文件删不掉不影响结果 */ }
      return false;
    }
  }

  function persist() {
    // History is a convenience; failing to write it must not break listening.
    writeJsonAtomic(historyFile, history.slice(0, HISTORY_LIMIT));
  }

  function state() {
    return {
      listening,
      history,
      seconds: CAPTURE_SECONDS,
      // captureReady 只是「采集组件在不在」，跟系统授权无关 —— 它恒为 true，
      // 拿它决定要不要显示「去授权」等于永远不显示。真正的答案是 permission：
      // null = 还没探过（别猜），true/false = 最近一次真实采集的结论。
      permission: permissionOf(),
      captureReady: existsSync(captureBin),
      python,
      pythonReady: existsSync(python) || python === 'python3',
      defaultDirectory: settings.saveDirectory || fallbackDirectory,
      // 音效开关存在后端：面板里的按钮和菜单栏右键菜单是同一个开关，
      // 不能各存一份（一个开了另一个不知道）。
      sound: settings.sound !== false,
      // 全局快捷键：后端只负责存与校验，真正注册在菜单栏那个进程里
      // （Carbon RegisterEventHotKey）。格式固定 ctrl+alt+shift+meta 的小写
      // 修饰键加一个主键，例如 "ctrl+alt+r"。空串 = 不用快捷键。
      hotkey: typeof settings.hotkey === 'string' ? settings.hotkey : DEFAULT_HOTKEY,
    };
  }

  function persistSettings() {
    // Same as history: a read-only data dir must not break the app.
    writeJsonAtomic(settingsFile, settings);
  }

  /**
   * Remember the folder the user picked so the next sheet opens there.
   * Only absolute, existing directories are accepted; anything else keeps the
   * previous value and returns it unchanged.
   */
  /**
   * 存全局快捷键。只接受 normalizeHotkey 认可的写法，其余原样返回不改 ——
   * 界面上那个输入框拿错了键的组合不应该悄悄把设置清掉。
   */
  function setHotkey(value) {
    const next = normalizeHotkey(value);
    if (next !== null) {
      settings = { ...settings, hotkey: next };
      persistSettings();
    }
    return state();
  }

  function setDefaultDirectory(directory) {
    const candidate = typeof directory === 'string' ? directory.trim() : '';
    if (candidate && path.isAbsolute(candidate)) {
      try {
        if (statSync(candidate).isDirectory()) {
          settings = { ...settings, saveDirectory: candidate };
          persistSettings();
        }
      } catch {
        // Missing folder: keep whatever we had.
      }
    }
    return state();
  }

  /**
   * 真问一次系统：屏幕录制到底授没授。
   *
   * captureBin 只有在 SCShareableContent / startCapture 抛错时才会打 ERR，
   * 但系统在 TCC 已授权的情况下也会偶发返回 declined（重启后第一次、
   * 显示器睡眠唤醒、SCK 服务重启）。这时候把用户赶去系统设置里找那个
   * 早就开着的开关，是最糟的体验 —— 所以这里真采一小段来判断：
   * 能采到样本就是有权限，采不到才是真没权限。
   *
   * 结果缓存 60 秒：连续点几次识别时不该每次都多花 1.5 秒去探。
   */
  // 同一个探测同时只允许跑一份。面板启动、窗口 focus、页面可见性变化会在
  // 几十毫秒内各问一次 /api/permission；三路并发就是三个 audio-capture 同时
  // 开 SCK 音频流，彼此干扰，其中一路拿到 0 字节就把缓存写成「没权限」——
  // 用户明明早就授权了，面板却弹出橙色提示。这里把并发调用合并成同一个 Promise。
  let probeInflight = null;

  function captureArgs(seconds, raw) {
    return [String(seconds), raw];
  }

  // 采一小段，看是否真拿到了样本。失败不立刻下结论（见 probePermission 的重试）。
  async function samplePermissionOnce() {
    const raw = path.join(tmpdir(), `music-id-probe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.f32`);
    try {
      // 1.5 秒足够判断权限：SCK 的拒绝是立刻抛的，不会等到采满。
      const { stdout } = await run(captureBin, captureArgs(1.5, raw), { timeoutMs: 8000 });
      // 走到这里说明 exit 0，再看有没有真采到东西（0 字节等于没权限）。
      const m = /BYTES\s+(\d+)/.exec(stdout);
      return { granted: Boolean(m) && Number(m[1]) > 0, detail: String(stdout || '').trim() };
    } catch (error) {
      return { granted: false, detail: String(error?.message || error || '').trim() };
    } finally {
      rmSync(raw, { force: true });
    }
  }

  async function probePermission() {
    const now = Date.now();
    const cache = probeCache;
    // 有权限的结论可以信一分钟（开关被关掉是罕见事件）；
    // 没权限的结论只信 10 秒 —— 用户被指去系统设置之后很可能马上就拨开了开关，
    // 让他等一分钟才看到按钮消失，等于告诉他「你改的没生效」。
    const ttl = cache.granted ? 60_000 : 10_000;
    if (cache.at > 0 && now - cache.at < ttl) return { granted: cache.granted, cached: true };
    // 正在识别时不要再抢一份采集：SCK 同时开两路会互相干扰，直接用上次结论。
    if (listening && cache.at > 0) return { granted: cache.granted, cached: true };
    if (!existsSync(captureBin)) {
      probeCache = { at: now, granted: false };
      return { granted: false, cached: false, reason: 'missing-bin' };
    }
    if (probeInflight) return probeInflight;

    probeInflight = (async () => {
      let first = await samplePermissionOnce();
      // 一次拿不到不代表没授权：SCK 在系统刚从睡眠醒来、显示器刚接上、
      // 或者上一路流刚释放时会短暂给 0 字节。等到 250ms 再采一次，
      // 两次都拿不到才判定为「没有权限」—— 误报的代价（把人赶去翻一个
      // 早就打开的开关）远高于多花这 1.6 秒。
      if (!first.granted) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const second = await samplePermissionOnce();
        if (second.granted) first = second;
        else first = { granted: false, detail: second.detail || first.detail };
      }
      probeCache = { at: Date.now(), granted: first.granted };
      return { granted: first.granted, cached: false, detail: first.detail || undefined };
    })().finally(() => {
      probeInflight = null;
    });

    return probeInflight;
  }

  async function capture(seconds) {
    const raw = path.join(tmpdir(), `music-id-${Date.now()}.f32`);
    const injected = process.env.MUSICID_CAPTURE_FILE;
    if (injected && existsSync(injected)) {
      const target = path.join(tmpdir(), `music-id-${Date.now()}${path.extname(injected) || '.audio'}`);
      copyFileSync(injected, target);
      return target;
    }
    let stdout = '';
    cancelled = false;
    try {
      const fake = process.env.MUSICID_FAKE_CAPTURE === '1';
      try {
        ({ stdout } = await run(fake ? '/bin/sleep' : captureBin, fake ? [String(seconds)] : [String(seconds), raw], {
          timeoutMs: CAPTURE_TIMEOUT_MS,
          onSpawn: (child) => {
            activeChild = child;
          },
        }));
      } finally {
        activeChild = null;
      }
    } catch (error) {
      if (cancelled) {
        rmSync(raw, { force: true });
        throw Object.assign(new Error('已取消识别'), { code: 'cancelled' });
      }
      stdout = String(error?.stdout || '');
      const message = `${stdout}\n${error?.message || ''}`;
      if (/ERR (.*declined|.*denied|.*permission|.*TCC)/i.test(message) || /declined TCC|not authorized|permission/i.test(message)) {
        rmSync(raw, { force: true });
        // 采集组件报「权限被拒」并不总是真被拒：系统有时在 TCC 已授权的情况下
        // 仍返回 declined（重启后第一次、显示器睡眠、SCK 服务重启等）。
        // 直接去问一次系统 —— probePermission 真采一小段，采到就是有权限。
        // 有权限却抓不到，唯一合理的解释是这段时间系统没在出声，
        // 那就该说「没有抓到声音」，而不是把用户赶去系统设置里找一个早就开着的开关。
        const probe = await probePermission();
        if (probe.granted) {
          throw Object.assign(
            new Error('没有抓到声音：确认系统正在播放音频后重试'),
            { code: 'no-audio', detail: message.trim() },
          );
        }
        throw Object.assign(
          new Error('没有屏幕录制权限：请在「系统设置 → 隐私与安全性 → 屏幕录制」里允许「识别音乐」，然后重试'),
          { code: 'permission', detail: message.trim() },
        );
      }
      rmSync(raw, { force: true });
      throw Object.assign(new Error(`采集失败：${message.trim() || '未知错误'}`), { code: error?.code, detail: message.trim() });
    }
    if (/ERR (.*declined|.*denied|.*permission)/i.test(stdout)) {
      rmSync(raw, { force: true });
      const probe = await probePermission();
      if (probe.granted) {
        throw Object.assign(new Error('没有抓到声音：确认系统正在播放音频后重试'), {
          code: 'no-audio',
          detail: stdout.trim(),
        });
      }
      throw Object.assign(new Error('没有屏幕录制权限：请在「系统设置 → 隐私与安全性 → 屏幕录制」里允许「识别音乐」，然后重试'), {
        code: 'permission',
        detail: stdout.trim(),
      });
    }
    if (cancelled) {
      rmSync(raw, { force: true });
      throw Object.assign(new Error('已取消识别'), { code: 'cancelled' });
    }
    if (process.env.MUSICID_FAKE_CAPTURE === '1') {
      writeFileSync(raw, Buffer.alloc(48_000 * 4 * 2));
    }
    if (!existsSync(raw) || statSync(raw).size < 48_000 * 4) {
      rmSync(raw, { force: true });
      throw new Error('没有抓到声音：确认系统正在播放音频后重试');
    }
    return raw;
  }

  // ===== 边听边判（提前返回）=====
  // 采集组件每收到一个 sample buffer 就 append 落盘（≈192 KB/s），所以采集还在
  // 进行时文件就已经在变长。采到 4.2 秒就切一份快照先跑单窗口识别：命中就立刻
  // 掐掉采集返回结果，用户不必干等满 10 秒；没命中才继续听，采满后跑完整流程。
  const BYTES_PER_SECOND = 48_000 * 4;
  const QUICK_SECONDS = 4.2;
  const QUICK_BYTES = Math.round(QUICK_SECONDS * BYTES_PER_SECOND);
  // 第一次没听出来的话，之后每 3 秒再判一次（取这段音频的尾巴），
  // 15 秒的窗口里大概有 4 次机会。步长太小会让 --quick 请求堆起来。
  const QUICK_STEP_MS = 3000;
  const QUICK_STEP_BYTES = BYTES_PER_SECOND * (QUICK_STEP_MS / 1000);
  const QUICK_POLL_MS = 120;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function sizeOf(file) {
    try {
      return statSync(file).size;
    } catch {
      return 0;
    }
  }

  /** 只拷前 limit 字节，得到一份「此刻已经录到」的快照（采集仍在往里追加）。 */
  function snapshot(file, limit) {
    const target = path.join(tmpdir(), `music-id-quick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.f32`);
    // 名字里带随机后缀：同一毫秒内连开两次不会互相覆盖（覆盖会让前一个
    // 快照在识别途中被截断，报出来的就是莫名其妙的解析错误）。
    const buffer = readFileSync(file);
    writeFileSync(target, buffer.subarray(0, Math.min(limit, buffer.length)));
    snapshotFiles.push(target);
    return target;
  }

  /**
   * 拷最后 limit 字节。第二次之后的快照都取尾巴：开头那几秒可能正好是上一首的
   * 拖尾或者安静段，越往后越接近「现在在放的是什么」。
   * 快照文件自己从 0 开始，所以喂给 --quick 仍然用 offset 0。
   */
  function snapshotTail(file, limit) {
    const target = path.join(tmpdir(), `music-id-quick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.f32`);
    const buffer = readFileSync(file);
    const from = Math.max(0, buffer.length - limit);
    writeFileSync(target, buffer.subarray(from, from + Math.min(limit, buffer.length - from)));
    snapshotFiles.push(target);
    return target;
  }

  function startCaptureProcess(seconds, raw) {
    const child = spawn(captureBin, captureArgs(seconds, raw), {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${TOOL_PATH}:${process.env.PATH || ''}` },
    });
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => {
      output.stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output.stderr += chunk;
    });
    const closed = new Promise((resolve) => {
      child.on('error', (error) => {
        resolve({ code: -1, signal: null, stdout: output.stdout, stderr: `${output.stderr}\n${error?.message || ''}` });
      });
      child.on('close', (code, signal) => {
        resolve({ code, signal, stdout: output.stdout, stderr: output.stderr });
      });
    });
    return { child, closed };
  }

  async function recognizeFile(file, quick) {
    const args = quick ? [recognizeScript, file, '--quick'] : [recognizeScript, file];
    const { stdout } = await run(process.execPath, args, {
      timeoutMs: RECOGNIZE_TIMEOUT_MS,
      env: {
        ...process.env,
        MUSICID_FFMPEG: ffmpeg,
        MUSICID_PYTHON: python,
        MUSICID_CACHE_DIR: cacheDir,
      },
    });
    const lines = stdout.trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  }

  /** 没权限时该给用户看的那句话。 */
  function permissionMessage() {
    return '没有屏幕录制权限：请在「系统设置 → 隐私与安全性 → 屏幕录制」里允许「识别音乐」，然后重试';
  }

  /** 采集进程非零退出时，把它的报错翻译成用户能看懂的话。 */
  /** 子进程输出可能夹着 ffmpeg 的整屏日志，塞进 toast 会糊成一大段。只留头几行。 */
  function clip(text, limit = 240) {
    const value = String(text == null ? '' : text).trim();
    if (value.length <= limit) return value;
    return `${value.slice(0, limit)}…`;
  }

  async function explainCaptureFailure(stdout, stderr) {
    // 先去掉 ffmpeg 每行的前缀和空行，只留「看起来像错误」的几行。
    const noise = /^(ffmpeg version|built with|configuration:|lib\w+\s|Input #|Output #|Stream #|Duration:|Metadata:|Press \[q\])/i;
    const lines = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !noise.test(line));
    const message = clip(lines.slice(0, 4).join(' · '), 240) || '未知错误';
    if (/ERR (.*declined|.*denied|.*permission|.*TCC)/i.test(message) || /declined TCC|not authorized|permission/i.test(message)) {
      const probe = await probePermission();
      if (probe.granted) {
        return Object.assign(new Error(noAudioMessage()), {
          code: 'no-audio',
          detail: message.trim(),
        });
      }
      return Object.assign(
        new Error(permissionMessage()),
        { code: 'permission', detail: message.trim() },
      );
    }
    return Object.assign(new Error(`采集失败：${message}`), { detail: message });
  }

  /** 「采到了流但没声音」的提示。 */
  function noAudioMessage() {
    return '没有抓到声音：确认系统正在播放音频后重试';
  }

  async function listen(seconds = CAPTURE_SECONDS) {
    if (listening) throw new Error('正在听，请稍等');
    if (!existsSync(captureBin)) throw new Error('缺少音频采集组件（bin/audio-capture）');
    listening = true;
    cancelled = false;
    const raw = path.join(tmpdir(), `music-id-${Date.now()}.f32`);
    const injected = process.env.MUSICID_CAPTURE_FILE;
    let quickRaw = null;
    try {
      let parsed = null;

      if (injected && existsSync(injected)) {
        // 回归测试用的注入音频：没有增量落盘过程，直接一次性识别。
        // 目标路径必须保留原扩展名 —— recognize.mjs 靠 `.f32` 判断是不是
        // 裸 PCM（48k/单声道/float32）。以前一律叫 `.f32`，于是注入一个
        // flac/mp3 会被当成裸 PCM 解出满屏噪声，识别器报「片段里没有声音」，
        // 看起来像识别坏了，其实是测试脚手架把文件读错了。
        const ext = path.extname(injected) || '.f32';
        const injectedCopy = path.join(tmpdir(), `music-id-${Date.now()}${ext}`);
        copyFileSync(injected, injectedCopy);
        parsed = await recognizeFile(injectedCopy, false);
      } else {
        const proc = startCaptureProcess(seconds, raw);
        activeChild = proc.child;
        let exited = false;
        let exitInfo = null;
        proc.closed.then((info) => {
          exited = true;
          exitInfo = info;
        });

        // 第一次采满 4.2 秒就判；之后每多 3 秒就再判一次（取尾巴）。15 秒里
        // 大约有 4 次机会，命中就走，不必等采完。每次 --quick 只发 1 个请求，
        // 成本远低于让用户多等 10 秒。
        let nextMark = QUICK_BYTES;
        while (!exited && !cancelled) {
          if (sizeOf(raw) >= nextMark) {
            const first = nextMark === QUICK_BYTES;
            const shot = first ? snapshot(raw, QUICK_BYTES) : snapshotTail(raw, QUICK_BYTES);
            quickRaw = shot;
            nextMark += QUICK_STEP_BYTES;
            let quick = null;
            try {
              quick = await recognizeFile(shot, true);
            } catch {
              // 快照识别失败不算错 —— 走完整流程就是了。
              quick = null;
            }
            if (quick && Array.isArray(quick.songs) && quick.songs.length) {
              parsed = quick;
              break;
            }
          }
          await sleep(QUICK_POLL_MS);
        }

        // 快照识别那 0.5 秒里用户可能已经点了「取消」—— 识别结果是好的也不能
        // 再写进历史，否则取消了还蹦出一条记录。
        if (parsed && cancelled) throw Object.assign(new Error('已取消识别'), { code: 'cancelled' });
        if (parsed) {
          // 提前命中：掐掉采集，别让用户多等那 6 秒。
          try {
            proc.child.kill('SIGKILL');
          } catch {
            // 已经自己退出了，无所谓。
          }
          try {
            await proc.closed;
          } catch {
            // 同上。
          }
        } else {
          await proc.closed;
          if (cancelled) throw Object.assign(new Error('已取消识别'), { code: 'cancelled' });
          if (exitInfo && exitInfo.code !== 0) {
            throw await explainCaptureFailure(exitInfo.stdout, exitInfo.stderr);
          }
          if (sizeOf(raw) < 48_000 * 4) {
            throw Object.assign(new Error(noAudioMessage()), { code: 'no-audio' });
          }
          parsed = await recognizeFile(raw, false);
        }
      }

      if (parsed.error) throw new Error(`识别失败：${parsed.error}`);
      const entry = {
        id: `m${Date.now()}`,
        at: new Date().toISOString(),
        silent: Boolean(parsed.silent),
        songs: Array.isArray(parsed.songs) ? parsed.songs : [],
        loudness: parsed.loudness_db,
        // 用了多重的流程：quick = 4 秒单窗口就命中，a/b/c = 完整流程。
        tier: parsed.tier || 'a',
        diagnostics: parsed.diagnostics || null,
      };
      // 连着识别同一首歌（电台循环、单曲循环放一下午）不该在列表里堆成 19 条，
      // 那是把「历史」变成了噪声。时间窗内同一首就合并成一条，记一个次数。
      const merged = mergeIntoTop(entry);
      if (!merged) history = [entry, ...history].slice(0, HISTORY_LIMIT);
      persist();
      return { entry: merged || entry, state: state(), merged: Boolean(merged) };
    } finally {
      if (raw) rmSync(raw, { force: true });
      if (quickRaw) rmSync(quickRaw, { force: true });
      snapshotFiles.forEach((file) => {
        try { rmSync(file, { force: true }); } catch { /* 删不掉就算了，别盖住真正的错误 */ }
      });
      snapshotFiles = [];
      activeChild = null;
      listening = false;
    }
  }

  /**
   * 与上一条记录是同一首歌、且间隔在 MERGE_WINDOW 之内 —— 就并进去。
   * 只比较主结果（songs[0]）：一次识别可能带两个候选，候选变了不算同一首。
   * 合并后 at 用新的，列表里这条会跳回最前面，看起来仍是「刚刚识别到」。
   */
  /** 歌名/艺人归一：大小写、全角空格、首尾空白、连续空白都不该让同一首歌逃过合并。 */
  function normKey(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function sameSong(a, b) {
    if (!a || !b) return false;
    return normKey(a.title) === normKey(b.title) && normKey(a.artist) === normKey(b.artist);
  }

  function mergeIntoTop(entry) {
    const top = history[0];
    if (!top) return null;
    const gap = Date.parse(entry.at) - Date.parse(top.at);
    if (!(gap >= 0 && gap <= MERGE_WINDOW)) return null;
    const aList = Array.isArray(top.songs) ? top.songs : [];
    const bList = Array.isArray(entry.songs) ? entry.songs : [];
    if (!aList.length && !bList.length) {
      // 连着几次都没听到声音（房间安静、暂停中反复点）也会堆成一串同样的空记录，
      // 同样合并成一条带次数的 —— 用户想看的是「试过几次」，不是十行一样的字。
      top.at = entry.at;
      top.repeat = (top.repeat || 1) + 1;
      top.diagnostics = entry.diagnostics || top.diagnostics;
      history = [top, ...history.slice(1)];
      return top;
    }
    if (!sameSong(aList[0], bList[0])) return null;
    // 候选也并进去（都来自同一次识别流程时会有重复，按 title+artist 去重）。
    const seen = new Set(top.songs.map((x) => normKey(x.title) + '|' + normKey(x.artist)));
    bList.forEach((x) => {
      const key = normKey(x.title) + '|' + normKey(x.artist);
      if (!seen.has(key)) { seen.add(key); top.songs.push(x); }
    });
    top.at = entry.at;
    top.repeat = (top.repeat || 1) + 1;
    top.tier = entry.tier;
    top.loudness = entry.loudness;
    top.diagnostics = entry.diagnostics || top.diagnostics;
    history = [top, ...history.slice(1)];
    return top;
  }

  function cancel() {
    if (!listening) return state();
    cancelled = true;
    try {
      activeChild?.kill('SIGKILL');
    } catch {
      // Killing an already-exited child is fine.
    }
    return state();
  }

  function clear() {
    history = [];
    persist();
    return state();
  }

  /**
   * 删一条记录。id 可以是整条 entry 的 id（"m1796593127232"），
   * 也可以是「某条里的第几首歌」（"m1796593127232:2"）。
   * 以前只认前者，而面板里一行对应一首歌 —— 一次识别出三个候选版本时，
   * 删一行会把另外两行一起删掉。现在按歌删，删空了才带走整条 entry。
   */
  function forget(rawId) {
    const id = String(rawId == null ? '' : rawId);
    const cut = id.lastIndexOf(':');
    if (cut > 0) {
      const entryId = id.slice(0, cut);
      const index = Number(id.slice(cut + 1));
      history = history
        .map((entry) => {
          if (entry.id !== entryId) return entry;
          if (!Number.isInteger(index) || index < 0) return entry;
          const songs = (entry.songs || []).filter((_, i) => i !== index);
          return songs.length ? { ...entry, songs } : null;
        })
        .filter(Boolean);
    } else {
      history = history.filter((entry) => entry.id !== id);
    }
    persist();
    return state();
  }

  async function openPermissionSettings() {
    // 用户刚从「去授权」跳过去拨了开关，之前那次探测结论立刻作废，
    // 回来点识别时重新问一遍系统，而不是拿 60 秒缓存的旧答案。
    probeCache = { at: 0, granted: false };
    await run('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'], { timeoutMs: 8000 });
  }

  /** 给面板显式探一次权限（打开面板时用，别让「去授权」按钮一直挂着）。 */
  async function checkPermission() {
    const probe = await probePermission();
    return { ...state(), permission: probe.granted };
  }

  /** 菜单栏右键菜单里的音效开关；面板打开时读 state.sound 同步外观。 */
  function setSound(enabled) {
    settings = { ...settings, sound: Boolean(enabled) };
    persistSettings();
    return state();
  }

  return { state, listen, cancel, clear, forget, openPermissionSettings, checkPermission, setDefaultDirectory, setSound, setHotkey };
}
