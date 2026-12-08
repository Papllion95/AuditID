#!/bin/bash
# AuditID CLI — 通过本地服务操作菜单栏 App（作者：papllion95）
# 用法：auditid.sh <status|listen|cancel|search|preview|download|reveal|quit> [...]
set -euo pipefail

APP="${AUDITID_APP:-/Applications/AuditID.app}"
NODE="$APP/Contents/Resources/runtime/bin/node"
STATE="${AUDITID_STATE:-$HOME/.dsh/music-id/desktop-server.json}"

if [ ! -x "$NODE" ]; then
  echo "找不到 ${NODE} —— 请把 AuditID.app 放进 /Applications，或设置 AUDITID_APP" >&2
  exit 1
fi
if [ ! -f "$STATE" ]; then
  # 服务是惰性启动的：拉起 App（会顺带打开面板）并等它写出状态文件
  open "$APP" >/dev/null 2>&1 || true
  for _ in $(seq 1 48); do
    [ -f "$STATE" ] && break
    sleep 0.25
  done
fi
if [ ! -f "$STATE" ]; then
  echo "AuditID 服务没起来：请手动打开 ${APP}，确认菜单栏出现波形图标后重试。" >&2
  exit 1
fi

exec "$NODE" - "$STATE" "$@" <<'JS'
const fs = require('node:fs');
const statePath = process.argv[2];
const args = process.argv.slice(3);
const cmd = args.shift() || 'status';
const meta = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const base = `http://127.0.0.1:${meta.port}`;
const headers = { 'x-token': meta.token, 'content-type': 'application/json' };

async function call(path, body) {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { ok: false, error: text.slice(0, 300) }; }
}

function out(value) { console.log(JSON.stringify(value, null, 2)); }
function fail(message) { console.error(message); process.exit(1); }

(async () => {
  switch (cmd) {
    case 'status': {
      const s = await call('/api/state');
      if (!s.ok) return fail(s.error || '状态读取失败');
      const h = s.history || [];
      console.log(`AuditID v${s.version || '?'} · ${s.listening ? '识别中' : '空闲'} · 采集 ${s.seconds || 9}s`);
      console.log(`历史 ${h.length} 条 · 最近 ${h[0] ? h[0].at : '—'}`);
      for (const e of h.slice(0, 5)) {
        const song = (e.songs || [])[0];
        console.log(`  ${e.at || ''}  ${song ? `${song.title} / ${song.artist} (${song.source || ''})` : '（未识别）'}`);
      }
      break;
    }
    case 'listen': {
      const seconds = Number(args[0] || 10);
      const r = await call('/api/listen', { seconds });
      if (!r.ok) return fail(r.error || '识别失败');
      const songs = (r.entry && r.entry.songs) || [];
      if (!songs.length) console.log('没有识别到歌曲（可能太安静，或网络不通）。');
      for (const s of songs) {
        console.log(`${s.title} — ${s.artist}  [${s.source || '?'} · ${s.votes || 0} 票 · ${s.confidence || ''}]`);
      }
      break;
    }
    case 'cancel': out(await call('/api/cancel', {})); break;
    case 'search': {
      const [title, artist] = args;
      if (!title) return fail('用法：auditid.sh search <标题> [歌手]');
      const r = await call('/api/search', { title, artist: artist || '' });
      if (!r.ok) return fail(r.error || '搜索失败');
      (r.matches || []).forEach((m, i) => {
        const f = (m.formats || []).map(x => `${x.format}/${x.bitrate}`).join(' ');
        console.log(`${i + 1}. ${m.title} — ${m.artist}  ${m.album || ''}  ${m.duration || ''}  ${f}  score=${m.score}`);
      });
      console.log(`best: ${r.best ? `${r.best.title} — ${r.best.artist}` : '无'}`);
      break;
    }
    case 'preview': {
      const [title, artist] = args;
      const r = await call('/api/preview', { title, artist: artist || '' });
      if (!r.ok) return fail(`${r.error}${r.detail ? '（' + r.detail + '）' : ''}`);
      console.log(`${r.title} — ${r.artist}  ${r.format}  ${r.url}`);
      break;
    }
    case 'download': {
      const flags = args.filter(a => a.startsWith('--'));
      const rest = args.filter(a => !a.startsWith('--'));
      const [title, artist] = rest;
      if (!title) return fail('用法：auditid.sh download <标题> [歌手] [--flac|--mp3] [--out 路径]');
      const format = flags.includes('--mp3') ? 'mp3' : 'flac';
      const search = await call('/api/search', { title, artist: artist || '' });
      if (!search.ok || !search.best) return fail(search.error || '没有搜到匹配的曲目');
      const match = search.best;
      const format_ = (match.formats || []).find(f => f.format === format) || (match.formats || [])[0];
      if (!format_) return fail('这首没有可下载的音源');
      const outIdx = flags.indexOf('--out');
      const target = outIdx >= 0 ? args[outIdx + 1] : `${process.env.HOME}/Downloads/${match.title} - ${match.artist}.${format_.format}`;
      const r = await call('/api/download', { match, format: format_.format, bitrate: format_.bitrate, path: target });
      if (!r.ok) return fail(r.error || '下载失败');
      console.log(`已保存 ${r.done && r.done.path ? r.done.path : target}`);
      break;
    }
    case 'reveal': {
      const target = args[0];
      if (!target) return fail('用法：auditid.sh reveal <文件或目录>');
      out(await call('/api/reveal', { path: target }));
      break;
    }
    case 'quit': out(await call('/api/quit', {})); break;
    case 'providers': {
      const file = `${process.env.HOME}/.dsh/music-id/providers.json`;
      let cfg = {};
      try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      console.log(`网易云 fingerprint: 内置（始终启用）`);
      console.log(`Shazam: ${process.env.MUSICID_PYTHON ? '已指定 python' : '检测本机 python + shazamio'}`);
      console.log(`AudD: ${cfg?.audd?.token ? '已配置' : '未配置（~/.dsh/music-id/providers.json 的 audd.token）'}`);
      console.log(`ACRCloud: ${cfg?.acrcloud?.host ? '已配置' : '未配置（acrcloud.host/access_key/access_secret）'}`);
      console.log(`配置路径：${file}`);
      break;
    }
    case 'context': out({ port: meta.port, token: meta.token, base }); break;
    default: fail(`未知命令：${cmd}\n可用：status listen cancel search preview download reveal quit providers context`);
  }
})().catch((error) => fail(error.message));
JS
