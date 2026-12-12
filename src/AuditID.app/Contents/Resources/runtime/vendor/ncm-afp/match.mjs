// NetEase audio-match fallback.
// Fingerprint computed by NetEase's own afp.wasm (taken from the npm package
// ncm-audio-recognize@1.2.0, itself a wrapper around the NetEase Chrome
// extension's matcher). Usage: node match.mjs <pcm-s16? no: f32le 48k mono> <seconds>
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ncm = require('./sandbox.bundle.cjs');

const SESSION_ID = '441df692-afea-4a54-8aff-f5f20fd34f12';
const ENDPOINT = 'https://interface.music.163.com/api/music/audio/match';

function fail(message) {
  process.stdout.write(JSON.stringify({ error: String(message) }) + '\n');
  process.exit(0);
}

const [, , file, durationArg] = process.argv;
const duration = Math.max(1, Math.min(10, Number(durationArg) || 3));
if (!file) fail('missing pcm file');

let raw;
try {
  raw = fs.readFileSync(file);
} catch (error) {
  fail(`cannot read pcm: ${error.message}`);
}
const samples = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
if (samples.length < 48000) fail('audio too short');
const audio = { sampleRate: 48000, getChannelData: () => samples };

let fp;
try {
  fp = await ncm.Encode(audio, 0, duration, 0);
} catch (error) {
  fail(`fingerprint failed: ${error.message || error}`);
}

const body = new URLSearchParams({
  sessionId: SESSION_ID,
  algorithmCode: 'shazam_v2',
  duration: String(duration),
  rawdata: fp,
  times: '2',
  decrypt: '1',
});

let payload;
try {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      origin: 'chrome-extension://pgphbbekcgpfaekhcbjamjjkegcclhhd',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
    body,
    signal: AbortSignal.timeout(12000),
  });
  payload = await response.json();
} catch (error) {
  fail(`request failed: ${error.message}`);
}

const result = payload?.data?.result;
const top = Array.isArray(result) && result.length ? result[0] : null;
if (!top || !top.song) {
  process.stdout.write(JSON.stringify({ matched: false }) + '\n');
  process.exit(0);
}

const song = top.song;
const artist = (song.artists || []).map((item) => item?.name).filter(Boolean).join(' / ');
process.stdout.write(JSON.stringify({
  matched: true,
  id: song.id,
  title: song.name || '',
  artist,
  album: song.album?.name || '',
  cover: song.album?.picUrl || '',
  url: song.id ? `https://music.163.com/song?id=${song.id}` : '',
  // 毫秒 → 秒，和 recognize.mjs 保持一致（见那里的说明）。
  startTime: Math.round((Number(top.startTime) || 0) / 1000),
  durationSec: duration,
}) + '\n');
