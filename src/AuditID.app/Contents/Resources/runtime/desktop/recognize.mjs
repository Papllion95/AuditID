#!/usr/bin/env node
/**
 * recognize.mjs — identify the song playing in a captured system-audio clip (Node only).
 *
 * A-plan (hardened NetEase engine):
 *   - afp.wasm is loaded ONCE in this process and reused for every window, so a run
 *     costs zero extra node starts (it used to spawn match.mjs once per window).
 *   - Windows are cut at 4 s with 2 s hops over the 10 s capture, fingerprinted and
 *     posted straight to interface.music.163.com. Two deeper tiers (6 s, then 9 s)
 *     only run when the cheap pass is inconclusive.
 *   - Concurrent requests are capped at 4 in flight, and the same fingerprint is
 *     answered from a 60 s in-process cache, so a replay costs nothing.
 *   - A silent window (all zeros) makes the wasm encoder throw; that is classified
 *     as "no audio in this window", not as a network failure.
 *   - Every failure mode ends up in "diagnostics" so the host can tell "this song is
 *     unknown" apart from "the endpoint changed" apart from "the network is down".
 *
 * Usage: node recognize.mjs <raw-or-audio> [--json]
 * Output: one JSON line {songs, votes, loudness_db, silent, tier, diagnostics}
 */
import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Tier 1: cheap sweep of the whole capture. 4 s / 2 s hop measured 24/24 hits on six
// tracks with a ~280 ms round trip, the best latency-to-hit ratio of the durations tried.
const WINDOW = 4.0;
// 采集总时长 15 秒，所以第一层铺满整个片段：0/2/4/6/8/10 六个窗口，
// 各留 1 秒余量给 4 秒窗（10+4=14 ≤ 15）。窗口多了但每个窗口只发一次请求，
// 命中立刻返回，代价是「完全听不出来」那一档多花约 1 秒。
const OFFSETS = [0.0, 2.0, 4.0, 6.0, 8.0, 10.0];
// Tier 2: 6 s windows, run only when tier 1 is inconclusive.
const MID_WINDOW = 6.0;
const MID_OFFSETS = [0.0, 2.0, 4.0];
// Tier 3: 9 s windows over the two halves of the capture. Slow, last resort.
const DEEP_WINDOW = 9.0;
const DEEP_OFFSETS = [0.0, 1.0];

// The endpoint fingerprints 1..10 s. Anything outside throws or silently misses, so a
// probe with a second duration is the cheapest way to prove "protocol still works".
const FALLBACK_DURATIONS = [6, 9];

// Politeness cap. Eight concurrent requests never got rate limited, four is plenty.
const MAX_INFLIGHT = 4;
const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 64;

// MUSICID_NCM_ENDPOINT exists so a bad network / changed host can be reproduced on purpose.
const ENDPOINT = process.env.MUSICID_NCM_ENDPOINT || "https://interface.music.163.com/api/music/audio/match";
const SESSION_ID = "441df692-afea-4a54-8aff-f5f20fd34f12";
const AFP_BUNDLE = path.join(HERE, "..", "vendor", "ncm-afp", "sandbox.bundle.cjs");

// Optional extra engines, configured in ~/.dsh/music-id/providers.json:
//   { "audd": { "token": "..." },
//     "acrcloud": { "host": "identify-xxx.acrcloud.com", "access_key": "...", "access_secret": "..." } }
const PROVIDERS_FILE = path.join(homedir(), ".dsh", "music-id", "providers.json");
function loadProviders() {
  try {
    return JSON.parse(readFileSync(PROVIDERS_FILE, "utf8"));
  } catch {
    return {};
  }
}
const CONFIG = loadProviders();
const AUDD = CONFIG?.audd?.token ? { token: String(CONFIG.audd.token) } : null;
const ACR =
  CONFIG?.acrcloud?.host && CONFIG?.acrcloud?.access_key && CONFIG?.acrcloud?.access_secret
    ? {
        host: String(CONFIG.acrcloud.host).replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
        access_key: String(CONFIG.acrcloud.access_key),
        access_secret: String(CONFIG.acrcloud.access_secret),
      }
    : null;

/** Lowercase and drop punctuation / whitespace so "I Do" and "i do." collapse. */
function normText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\s*(?:feat\.?|ft\.?|featuring)\s.*$/u, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** CJK vs latin artist names for the same track (Shazam romanizes, 网易云 keeps 中文). */
function scriptOf(value) {
  return /[\u3400-\u9fff]/.test(String(value ?? "")) ? "cjk" : "latin";
}

/** Merge duplicate votes: same title (normalized) and identical / nested / cross-script artist. */
function mergeDuplicates(entries) {
  const result = [];
  for (const entry of entries) {
    const title = normText(entry.song.title);
    const artist = normText(entry.song.artist);
    const target = result.find((other) => {
      if (normText(other.song.title) !== title) return false;
      const a = normText(other.song.artist);
      if (!artist || !a) return true;
      if (artist === a || a.includes(artist) || artist.includes(a)) return true;
      return scriptOf(entry.song.artist) !== scriptOf(other.song.artist);
    });
    if (!target) {
      result.push({ song: entry.song, count: entry.count });
      continue;
    }
    target.count += entry.count;
    // Keep whichever copy has richer metadata (cover / external link / longer payload).
    const richer = JSON.stringify(entry.song).length > JSON.stringify(target.song).length ? entry.song : target.song;
    target.song = richer;
    // 合并时最容易丢的就是 netease_id：非网易云的引擎（AudD / ACRCloud）不返回它，
    // 但它们的信息更全，会被选成 richer。这里补回来，否则下载页会退化成搜索。
    if (!target.song.netease_id) {
      const donor = [entry.song, target.song].find((item) => item && item.netease_id);
      if (donor) target.song = { ...target.song, netease_id: donor.netease_id };
    }
  }
  return result;
}

const NCM_TIMEOUT_MS = Number(process.env.MUSICID_NCM_TIMEOUT || 20) * 1000;
const SHAZAM_TIMEOUT_MS = Number(process.env.MUSICID_RECOGNIZE_TIMEOUT || 4) * 1000;

function isExecutable(p) {
  try {
    return Boolean(p) && statSync(p).isFile() && existsSync(p);
  } catch {
    return false;
  }
}

function findFfmpeg() {
  const candidates = [
    process.env.MUSICID_FFMPEG,
    path.join(HERE, "..", "bin", "ffmpeg"),
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ].filter(Boolean);
  return candidates.find(isExecutable) || "ffmpeg";
}

function findPython() {
  const candidates = [
    process.env.MUSICID_PYTHON,
    path.join(homedir(), "Library", "Application Support", "ShotPal", "runtime", "engine-music", "bin", "python"),
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ].filter(Boolean);
  return candidates.find(isExecutable) || null;
}

const FFMPEG = findFfmpeg();
const PYTHON = findPython();
const SHAZAM_PY = path.join(HERE, "..", "scripts", "recognize.py");

function trace(...args) {
  if (process.env.MUSICID_DEBUG === "1") console.error("[recognize]", ...args);
}

function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve({ code: -1, stdout, stderr, timedOut: true });
      }
    }, timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -2, stdout, stderr, error: true });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function inputArgs(src) {
  return src.endsWith(".f32") ? ["-f", "f32le", "-ar", "48000", "-ac", "1", "-i", src] : ["-i", src];
}

async function meanDb(src) {
  const result = await run(FFMPEG, [...inputArgs(src), "-af", "volumedetect", "-f", "null", "-"], 30000);
  const match = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(result.stderr || "");
  if (!match) return -91;
  return Number(match[1]);
}

async function cut(src, offset, seconds, target, kind) {
  const args = [...inputArgs(src), "-ss", String(offset), "-t", String(seconds)];
  if (kind === "raw") {
    args.push("-ar", "48000", "-ac", "1", "-f", "f32le", "-y", target);
  } else {
    args.push("-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", "-y", target);
  }
  const result = await run(FFMPEG, args, 30000);
  return result.code === 0;
}

/* ---------------------------------------------------------------- fingerprints */

let afpEngine = null;
let afpFailed = false;

// sandbox.bundle.cjs prints "Module loading/loaded" to stdout while it initialises and its
// emscripten print hook falls back to console.log. Several windows are fingerprinted
// concurrently, so the mute has to be reference counted — saving/restoring a local copy
// per call lets one window restore a muted console.log and silence the JSON payload.
const realLog = console.log;
let muteDepth = 0;
function muteStdout() {
  if (muteDepth === 0) console.log = () => {};
  muteDepth += 1;
}
function unmuteStdout() {
  muteDepth = Math.max(0, muteDepth - 1);
  if (muteDepth === 0) console.log = realLog;
}

function loadFingerprinter() {
  if (afpEngine || afpFailed) return afpEngine;
  muteStdout();
  try {
    afpEngine = require(AFP_BUNDLE);
  } catch (error) {
    afpFailed = true;
    afpEngine = null;
    trace("afp bundle failed to load", error && error.message);
  } finally {
    unmuteStdout();
  }
  return afpEngine;
}

/**
 * Base64 fingerprint of a 48 kHz mono float32 window, or null when the window carries
 * no usable signal. Encode() throws ("Buffer length(64) is too short") on pure digital
 * silence, which is exactly the case we want to report as an empty window.
 */
async function fingerprint(samples, duration) {
  const engine = loadFingerprinter();
  if (!engine) return null;
  muteStdout();
  try {
    const value = await engine.Encode({ sampleRate: 48000, getChannelData: () => samples }, 0, duration, 0);
    if (typeof value === "string" && value.length > 200) return value;
    return null;
  } catch (error) {
    trace("encode failed", duration + "s", error && error.message);
    return null;
  } finally {
    unmuteStdout();
  }
}

/* ---------------------------------------------------------------- rate limiting */

let inflight = 0;
const waiting = [];

function acquire() {
  if (inflight < MAX_INFLIGHT) {
    inflight += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function release() {
  const next = waiting.shift();
  if (next) next();
  else inflight = Math.max(0, inflight - 1);
}

/* ---------------------------------------------------------------- result cache */

const cache = new Map();
// Every listen() is a fresh node process, so an in-memory map alone would never survive
// two consecutive attempts on the same audio. The host hands us a scratch directory and
// we also keep the answer on disk for the same TTL.
const CACHE_DIR = process.env.MUSICID_CACHE_DIR || "";
const cachePath = (key) => (CACHE_DIR ? path.join(CACHE_DIR, key + ".json") : "");

function cacheGet(key) {
  const entry = cache.get(key);
  if (entry) {
    if (Date.now() - entry.at > CACHE_TTL_MS) cache.delete(key);
    else return entry.value;
  }
  const file = cachePath(key);
  if (!file) return null;
  try {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    if (!stored || Date.now() - Number(stored.at) > CACHE_TTL_MS) {
      rmSync(file, { force: true });
      return null;
    }
    cache.set(key, { at: Number(stored.at), value: stored.value });
    return stored.value;
  } catch {
    return null;
  }
}

function cacheSet(key, value) {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const at = Date.now();
  cache.set(key, { at, value });
  const file = cachePath(key);
  if (!file) return;
  try {
    writeFileSync(file, JSON.stringify({ at, value }));
    if (cache.size === 1) pruneCacheDir();
  } catch {}
}

/** Drop cache files older than the TTL so the scratch directory cannot grow forever. */
function pruneCacheDir() {
  if (!CACHE_DIR) return;
  try {
    for (const name of readdirSync(CACHE_DIR)) {
      const file = path.join(CACHE_DIR, name);
      try {
        if (Date.now() - statSync(file).mtimeMs > CACHE_TTL_MS) rmSync(file, { force: true });
      } catch {}
    }
  } catch {}
}

/* ---------------------------------------------------------------- diagnostics */

const diag = {
  requests: 0,
  hits: 0,
  misses: 0,
  fastMisses: 0,
  protocolErrors: 0,
  silentWindows: 0,
  shortWindows: 0,
  netErrors: 0,
  cacheHits: 0,
  durations: [],
};

/* ---------------------------------------------------------------- NetEase query */

const NCM_HEADERS = {
  "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
  origin: "chrome-extension://pgphbbekcgpfaekhcbjamjjkegcclhhd",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
};

/**
 * Hit vs miss. A miss carries noMatchReason: 10 means "no idea what this is" (a real
 * negative). Anything else — notably 0 — means the request shape was rejected, which
 * must never be reported to the user as "song not found".
 */
function classify(payload) {
  // A wrong path answers {"code":404,"message":"接口未找到！"} and an empty body answers
  // {"msg":"参数错误","code":400}. Both are protocol drift, not "unknown song".
  if (!payload || typeof payload !== "object") return { status: "protocol", reason: -1 };
  if (Number(payload.code) !== 200) return { status: "protocol", reason: Number(payload.code) };
  const data = payload.data;
  const result = data && data.result;
  const top = Array.isArray(result) && result.length ? result[0] : null;
  if (top && top.song && top.song.name) return { status: "hit", top };
  if (!data) return { status: "protocol", reason: -1 };
  const reason = Number(data.noMatchReason);
  return { status: "miss", reason: Number.isFinite(reason) ? reason : 10 };
}

async function ncmQuery(samples, duration) {
  const fp = await fingerprint(samples, duration);
  if (!fp) {
    diag.silentWindows += 1;
    return { status: "silent" };
  }
  const key = createHash("sha1").update(fp).digest("hex");
  const cached = cacheGet(key);
  if (cached) {
    diag.cacheHits += 1;
    return cached;
  }
  if (!diag.durations.includes(duration)) diag.durations.push(duration);
  await acquire();
  const startedAt = Date.now();
  let payload = null;
  try {
    diag.requests += 1;
    const body = new URLSearchParams({
      sessionId: SESSION_ID,
      algorithmCode: "shazam_v2",
      duration: String(duration),
      rawdata: fp,
      times: "2",
      decrypt: "1",
    });
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: NCM_HEADERS,
      body,
      signal: AbortSignal.timeout(NCM_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    payload = await response.json();
  } catch (error) {
    diag.netErrors += 1;
    trace("ncm request failed", error && error.message);
    return { status: "net", ms: Date.now() - startedAt };
  } finally {
    release();
  }
  const ms = Date.now() - startedAt;
  const verdict = classify(payload);
  let outcome;
  if (verdict.status === "hit") {
    const song = verdict.top.song;
    const artist = (song.artists || [])
      .map((item) => (item && item.name) || "")
      .filter(Boolean)
      .join(" / ");
    const title = String(song.name || "").trim();
    if (!title) {
      diag.misses += 1;
      outcome = { status: "miss", ms, reason: 10 };
    } else {
      diag.hits += 1;
      outcome = {
        status: "hit",
        ms,
        song: {
          title,
          artist,
          artwork_url: String((song.album && song.album.picUrl) || "").replace("http://", "https://"),
          external_url: song.id ? "https://music.163.com/song?id=" + song.id : "",
          // 识别接口拿到的 id 天生精确，是整条下载/歌词链路的锚点。
          // 不要用搜索得到的 id 替换它 —— 实测搜索结果经常是翻唱。
          netease_id: song.id ? String(song.id) : "",
          album: String((song.album && song.album.name) || ""),
          duration_ms: Number(song.duration) || 0,
          // 识别到的播放位置。接口给的是【毫秒】（实测 26440 = 26.4 秒），
          // 以前原样当秒传下去，前端 audio.currentTime = 26440 被夹到
          // duration-0.25，表现就是「一点播放直接跳到最后」。
          // 这里统一换算成秒；前端目前也不再 seek，永远从头放，保留这个
          // 字段只为「识别到第几秒」这类信息将来还能用。
          startTime: Math.round((Number(verdict.top && verdict.top.startTime) || 0) / 1000),
          source: "netease",
        },
      };
    }
  } else if (verdict.status === "protocol") {
    diag.protocolErrors += 1;
    outcome = { status: "protocol", ms, reason: verdict.reason };
  } else {
    diag.misses += 1;
    if (verdict.reason === 0) diag.protocolErrors += 1;
    else if (ms < 100) diag.fastMisses += 1;
    outcome = { status: "miss", ms, reason: verdict.reason };
  }
  outcome.duration = duration;
  // Only real answers are worth caching; a protocol error must be re-probed every run so
  // the service can recover on its own without waiting out a TTL.
  if (outcome.status === "hit" || outcome.status === "miss") cacheSet(key, outcome);
  return outcome;
}

/* ---------------------------------------------------------------- other engines */

async function shazamMatch(wav) {
  if (!PYTHON) return null;
  const result = await run(PYTHON, [SHAZAM_PY, "--shazam", wav], SHAZAM_TIMEOUT_MS + 4000);
  const lines = (result.stdout || "").trim().split("\n");
  if (!lines.length) return null;
  try {
    const payload = JSON.parse(lines[lines.length - 1]);
    return payload.song || null;
  } catch {
    return null;
  }
}

async function auddMatch(wav) {
  if (!AUDD) return null;
  try {
    const form = new FormData();
    form.append("api_token", AUDD.token);
    form.append("return", "apple_music,spotify");
    form.append("file", new Blob([readFileSync(wav)], { type: "audio/wav" }), "sample.wav");
    const res = await fetch("https://api.audd.io/", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(9000),
    });
    const payload = await res.json();
    const hit = payload?.result;
    if (!hit || !hit.title) return null;
    const cover = String(hit.apple_music?.artwork?.url || "")
      .replace("{w}x{h}", "400x400")
      .replace("http://", "https://");
    return {
      title: String(hit.title).trim(),
      artist: String(hit.artist || "").trim(),
      artwork_url: cover,
      external_url: String(hit.song_link || ""),
      source: "audd",
    };
  } catch {
    return null;
  }
}

async function acrMatch(wav) {
  if (!ACR) return null;
  try {
    const data = readFileSync(wav);
    const timestamp = Math.floor(Date.now() / 1000);
    const stringToSign = ["POST", "/v1/identify", ACR.access_key, "audio", "1", timestamp].join("\n");
    const signature = createHmac("sha1", ACR.access_secret).update(stringToSign).digest("base64");
    const form = new FormData();
    form.append("access_key", ACR.access_key);
    form.append("data_type", "audio");
    form.append("signature_version", "1");
    form.append("signature", signature);
    form.append("sample_bytes", String(data.length));
    form.append("timestamp", String(timestamp));
    form.append("sample", new Blob([data], { type: "audio/wav" }), "sample.wav");
    const res = await fetch("https://" + ACR.host + "/v1/identify", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(9000),
    });
    const payload = await res.json();
    const music = payload?.metadata?.music?.[0];
    if (!music || !music.title) return null;
    const isrc = music.external_ids?.isrc;
    return {
      title: String(music.title).trim(),
      artist: String(music.artists?.[0]?.name || "").trim(),
      artwork_url: "",
      external_url: isrc ? "https://isrcsearch.ifpi.org/#!/search?isrc=" + isrc : "",
      source: "acrcloud",
    };
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- windows */

/** Read a float32 LE file into an owned buffer (no shared ArrayBuffer surprises). */
function readSamples(file) {
  try {
    const buffer = readFileSync(file);
    const bytes = Math.floor(buffer.byteLength / 4) * 4;
    const copy = new ArrayBuffer(bytes);
    new Uint8Array(copy).set(buffer.subarray(0, bytes));
    return new Float32Array(copy);
  } catch {
    return null;
  }
}

/**
 * Slice [offset, offset+seconds) out of the capture. When the tier needs more audio
 * than the window holds (a 9 s fingerprint over a 6 s window), zero-pad instead of
 * handing the encoder a short buffer — the wasm reads past the end otherwise.
 */
function takeWindow(samples, offset, seconds, padTo) {
  const start = Math.floor(offset * 48000);
  if (!samples || start >= samples.length) return null;
  const want = Math.round(Math.max(seconds, padTo || 0) * 48000);
  const available = Math.min(want, samples.length - start);
  if (available < 48000) {
    diag.shortWindows += 1;
    return null;
  }
  if (available === want) return samples.subarray(start, start + want);
  const padded = new Float32Array(want);
  padded.set(samples.subarray(start, start + available));
  return padded;
}

async function windowMatches(src, offset, index, tmp, seconds, duration, extras) {
  const raw = path.join(tmp, "seg" + index + ".f32");
  const haveRaw = await cut(src, offset, seconds, raw, "raw");
  const found = [];
  let hit = null;
  if (haveRaw) {
    const samples = readSamples(raw);
    const window = takeWindow(samples, 0, seconds, duration);
    if (window) {
      const outcome = await ncmQuery(window, duration);
      if (outcome.status === "hit") {
        hit = outcome.song;
        found.push(outcome.song);
        trace("hit", index, outcome.duration + "s", outcome.ms + "ms", outcome.song.title);
      } else {
        trace("miss", index, outcome.status, outcome.reason, outcome.ms + "ms");
      }
    }
  }
  const needsWav = Boolean(PYTHON) || extras;
  if (needsWav && !hit) {
    const wav = path.join(tmp, "seg" + index + ".wav");
    const haveWav = await cut(src, offset, seconds, wav, "wav");
    if (haveWav && PYTHON) {
      const song = await shazamMatch(wav);
      if (song) found.push(song);
    }
    if (extras && haveWav) {
      const [audd, acr] = await Promise.all([auddMatch(wav), acrMatch(wav)]);
      if (audd) found.push(audd);
      if (acr) found.push(acr);
    }
  }
  return found;
}

function collect(votes, found) {
  for (const song of found) {
    if (!song) continue;
    const key = normText(song.title) + "|" + normText(song.artist);
    const entry = votes.get(key) || { song, count: 0 };
    entry.count += 1;
    if (JSON.stringify(song).length > JSON.stringify(entry.song).length) entry.song = song;
    votes.set(key, entry);
  }
}

async function pass(src, offsets, seconds, duration, tmp, tag, votes, extras = false) {
  const startedAt = Date.now();
  const windows = await Promise.all(
    offsets.map((offset, index) =>
      windowMatches(src, offset, tag + index, tmp, seconds, duration, extras),
    ),
  );
  trace(
    "pass " + tag + " (" + seconds + "s/" + duration + "s) found=" + windows.map((w) => w.length).join("/") +
      " in " + (Date.now() - startedAt) + "ms",
  );
  for (const found of windows) collect(votes, found);
  return mergeDuplicates([...votes.values()]).sort((a, b) => b.count - a.count);
}

function weakVerdict(ordered) {
  return !ordered.length || ordered.every((entry) => entry.count < 2);
}

async function main() {
  const src = process.argv[2];
  if (!src) {
    console.log(JSON.stringify({ error: "usage: recognize.mjs <raw-or-audio>" }));
    process.exit(2);
  }
  if (!existsSync(src)) {
    console.log(JSON.stringify({ error: "file not found: " + src }));
    process.exit(2);
  }
  // --quick：只听了一个 4 秒窗口就提前判断（service.listen 里 4.2 秒时切快照调用）。
  // 命中就直接当结果返回，单票即算高置信度 —— 这一个窗口是完整 4 秒音频，
  // 不是被截断的碎片，历史里那些「2/4 票」是因为窗口之间有重叠/静音差异，
  // 而这里只有一个窗口，本来就不该拿票数去要求它。
  const quick = process.argv.includes("--quick");
  const loudness = await meanDb(src);
  if (loudness <= -50) {
    console.log(JSON.stringify({ songs: [], votes: {}, loudness_db: loudness, silent: true, tier: "none", diagnostics: diag }));
    return;
  }
  if (CACHE_DIR) {
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
    } catch {}
  }
  const tmp = mkdtempSync(path.join(tmpdir(), "auditid-"));
  const votes = new Map();
  let ordered = [];
  let tier = "a";
  try {
    if (quick) {
      tier = "quick";
      ordered = await pass(src, [0.0], WINDOW, Math.round(WINDOW), tmp, "q", votes);
      ordered = ordered.filter((entry) => entry.count >= 1);
    } else {
    ordered = await pass(src, OFFSETS, WINDOW, Math.round(WINDOW), tmp, "a", votes);
    if (weakVerdict(ordered)) {
      tier = "b";
      ordered = await pass(src, MID_OFFSETS, MID_WINDOW, Math.round(MID_WINDOW), tmp, "b", votes);
    }
    if (weakVerdict(ordered)) {
      tier = "c";
      ordered = await pass(src, DEEP_OFFSETS, DEEP_WINDOW, Math.round(DEEP_WINDOW), tmp, "c", votes, true);
    }
    // Still nothing, but the endpoint answered every single window in under 100 ms or
    // with noMatchReason 0? That is protocol drift, not an unknown song. Probe once with
    // another duration so the next run cannot get stuck on a dead parameter set.
    if (!ordered.length && (diag.protocolErrors > 0 || (diag.requests > 0 && diag.misses >= diag.requests && diag.fastMisses >= diag.requests))) {
      tier = "probe";
      await pass(src, [0.0], MID_WINDOW, FALLBACK_DURATIONS[0], tmp, "p", votes);
      if (!votes.size) await pass(src, [0.0], DEEP_WINDOW, FALLBACK_DURATIONS[1], tmp, "q", votes);
      ordered = mergeDuplicates([...votes.values()]).sort((a, b) => b.count - a.count);
    }
    }
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
  const songs = ordered.map((entry) => ({
    ...entry.song,
    votes: entry.count,
    // 提前返回那条路只跑了一个窗口，单票就是它能拿到的全部证据，标 low 会让
    // 界面给正常的识别结果挂一个「弱」标签 —— 那是给「多窗口只有一票」用的。
    confidence: entry.count >= 2 || quick ? "high" : "low",
  }));
  const voteCounts = {};
  for (const entry of ordered) voteCounts[entry.song.title + "|" + entry.song.artist] = entry.count;
  if (!songs.length) {
    const windowsSeen = diag.requests + diag.silentWindows + diag.shortWindows;
    let error = "";
    if (diag.netErrors >= 2) {
      error = "连不上识别服务（interface.music.163.com），请检查网络后重试";
    } else if (diag.netErrors > 0 && diag.hits === 0 && diag.misses === 0) {
      error = "识别服务请求全部失败，请检查网络或代理设置";
    } else if (diag.protocolErrors > 0) {
      error = "识别服务接口已变更（返回错误码），请更新离线指纹组件后再试";
    } else if (windowsSeen > 0 && diag.silentWindows >= windowsSeen) {
      error = "抓到的片段里没有声音，请确认系统正在播放且音量未静音";
    }
    console.log(JSON.stringify({
      ...(error ? { error } : {}),
      songs: [],
      votes: voteCounts,
      loudness_db: loudness,
      silent: false,
      tier,
      diagnostics: diag,
    }));
    return;
  }
  console.log(JSON.stringify({
    songs,
    votes: voteCounts,
    loudness_db: loudness,
    silent: false,
    tier,
    diagnostics: diag,
  }));
}

export { mergeDuplicates, normText, AUDD, ACR, fingerprint, classify };

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("recognize.mjs");
if (invokedDirectly) main().catch((error) => {
  console.log(JSON.stringify({ error: error.name + ": " + error.message, songs: [], votes: {} }));
});
