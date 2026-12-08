/**
 * Client half of the music-id (听歌识曲) bundle: a left-rail entry, a
 * Music.app-style list panel, and the "download from flac.music.hi.cn" sheet.
 */
window.__ModuleLoader__.load({
  id: 'dsh-music-id',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState, useCallback, useRef } = React;

    const PANEL_ID = 'music-id';
    const API = '/plugins/dsh-music-id/api';

    const STYLES = `
.mi-root{--mi-fg:var(--dsw-alias-label-primary,rgba(20,20,22,.92));
  --mi-fg2:var(--dsw-alias-label-secondary,rgba(60,60,67,.62));
  --mi-line:var(--dsw-alias-border-l1,rgba(60,60,67,.14));
  --mi-line-soft:var(--dsw-alias-border-l2,rgba(60,60,67,.08));
  --mi-bg:var(--dsw-alias-bg-base,transparent);
  --mi-accent:var(--dsw-alias-brand-primary,#3f6fd8);
  --mi-ok:var(--dsw-alias-state-success-primary,#2f9e57);
  --mi-err:var(--dsw-alias-state-error-primary,#d93025);
  display:flex;flex-direction:column;height:100%;width:100%;min-height:0;overflow:hidden;position:relative;
  background:var(--mi-bg);color:var(--mi-fg);
  font:13px/1.5 -apple-system,BlinkMacSystemFont,"Helvetica Neue","PingFang SC","Hiragino Sans GB",sans-serif}

/* ---------- header ---------- */
.mi-head{position:relative;flex:0 0 auto;padding:16px 18px 12px;overflow:hidden}
.mi-ambient{position:absolute;inset:-40px -20px auto -20px;height:190px;background-size:cover;
  background-position:center;filter:blur(38px) saturate(1.5);opacity:.18;transform:scale(1.15);pointer-events:none}
.mi-head-in{position:relative;display:flex;align-items:flex-end;gap:14px}
.mi-mark{width:52px;height:52px;border-radius:13px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
  color:#fff;background:linear-gradient(150deg,#5b8cff,#3f6fd8 55%,#7a4bd8);
  box-shadow:0 6px 18px rgba(63,111,216,.32)}
.mi-head-text{flex:1 1 auto;min-width:0}
.mi-h1{font-size:22px;font-weight:700;letter-spacing:-.01em;line-height:1.2;margin:0;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mi-count{font-size:12px;color:var(--mi-fg2);margin-top:3px}
.mi-rec{flex:0 0 auto;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 14px;border-radius:999px;
  border:0;cursor:pointer;font:inherit;font-size:12.5px;font-weight:600;color:#fff;background:var(--mi-accent);
  box-shadow:0 2px 8px rgba(63,111,216,.28);transition:transform .15s ease,filter .15s ease}
.mi-rec:hover:not(:disabled){filter:brightness(1.06)}
.mi-rec:active:not(:disabled){transform:scale(.97)}
.mi-rec:disabled{opacity:.75;cursor:default}
.mi-rec[data-busy="1"]{background:var(--mi-accent);opacity:1}
.mi-bars{display:inline-flex;align-items:flex-end;gap:2px;height:12px}
.mi-bars i{width:2.5px;border-radius:2px;background:currentColor;animation:mi-eq .9s ease-in-out infinite}
.mi-bars i:nth-child(1){height:5px;animation-delay:-.2s}
.mi-bars i:nth-child(2){height:11px;animation-delay:-.5s}
.mi-bars i:nth-child(3){height:7px;animation-delay:-.8s}
.mi-bars i:nth-child(4){height:9px;animation-delay:-.35s}
@keyframes mi-eq{0%,100%{transform:scaleY(.45)}50%{transform:scaleY(1)}}
.mi-shimmer{height:2px;background:linear-gradient(90deg,transparent,var(--mi-accent),transparent);
  background-size:40% 100%;background-repeat:no-repeat;animation:mi-sh 1.3s linear infinite;opacity:.85}
@keyframes mi-sh{0%{background-position:-40% 0}100%{background-position:140% 0}}

/* ---------- list ---------- */
.mi-list{flex:1 1 auto;min-height:0;overflow:auto;padding:2px 10px 18px}
.mi-group{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;
  letter-spacing:.06em;text-transform:uppercase;color:var(--mi-fg2);padding:10px 10px 6px}
.mi-group button{font:inherit;font-size:11px;font-weight:500;letter-spacing:0;text-transform:none;color:var(--mi-fg2);
  background:transparent;border:0;border-radius:6px;padding:2px 6px;cursor:pointer}
.mi-group button:hover{color:var(--mi-err);background:rgba(128,128,128,.1)}
.mi-row{display:flex;align-items:center;gap:13px;padding:10px 10px;border-radius:10px;position:relative;
  transition:background .13s ease}
.mi-row:hover{background:rgba(128,128,128,.085)}
.mi-row+.mi-row::before{content:"";position:absolute;left:79px;right:10px;top:0;height:1px;background:var(--mi-line)}
.mi-row:hover::before,.mi-row:hover+.mi-row::before{background:transparent}
.mi-art{width:56px;height:56px;border-radius:9px;flex:0 0 auto;background-size:cover;background-position:center;
  background-color:rgba(128,128,128,.14);box-shadow:0 1px 3px rgba(0,0,0,.12);
  display:flex;align-items:center;justify-content:center;color:var(--mi-fg2)}
.mi-txt{min-width:0;flex:1 1 auto}
.mi-song{font-size:15px;font-weight:600;letter-spacing:-.005em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mi-artist{font-size:13px;color:var(--mi-fg2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
.mi-side{flex:0 0 auto;display:flex;align-items:center;gap:2px;min-width:64px;justify-content:flex-end;position:relative}
.mi-date{font-size:12px;color:var(--mi-fg2);font-variant-numeric:tabular-nums;transition:opacity .13s ease}
.mi-acts{position:absolute;right:0;display:flex;gap:2px;opacity:0;pointer-events:none;transition:opacity .13s ease}
.mi-row:hover .mi-acts{opacity:1;pointer-events:auto}
.mi-row:hover .mi-date{opacity:0}
.mi-ico{width:28px;height:28px;border-radius:7px;border:0;background:transparent;color:var(--mi-fg2);
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background .13s,color .13s}
.mi-ico:hover{background:rgba(128,128,128,.16);color:var(--mi-fg)}
.mi-ico[data-tone="ok"]:hover{color:var(--mi-ok)}
.mi-ico[data-tone="err"]:hover{color:var(--mi-err)}
.mi-multi{font-size:11px;color:var(--mi-accent);margin-top:2px}

/* ---------- empty / notice ---------- */
.mi-blank{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;
  padding:56px 24px;text-align:center;color:var(--mi-fg2)}
.mi-blank-mark{width:64px;height:64px;border-radius:50%;display:flex;align-items:center;justify-content:center;
  background:rgba(128,128,128,.1);color:var(--mi-fg2)}
.mi-blank-t{font-size:14px;font-weight:600;color:var(--mi-fg)}
.mi-blank-s{font-size:12px;line-height:1.7;max-width:320px}
.mi-notice{margin:0 18px 10px;padding:9px 12px;border-radius:9px;font-size:12px;line-height:1.6;
  background:rgba(217,48,37,.08);color:var(--mi-err);display:flex;align-items:center;gap:8px}
.mi-notice button{font:inherit;font-size:12px;color:var(--mi-err);background:transparent;border:1px solid rgba(217,48,37,.4);
  border-radius:6px;padding:2px 8px;cursor:pointer;white-space:nowrap}
.mi-dot{width:6px;height:6px;border-radius:50%;background:var(--mi-err);flex:0 0 auto}

/* ---------- toast ---------- */
.mi-pager{display:flex;align-items:center;justify-content:center;gap:10px;padding:14px 0 4px;color:var(--mi-fg2);
  font-size:11.5px;font-variant-numeric:tabular-nums}
.mi-pager button{width:26px;height:26px;border-radius:8px;border:1px solid var(--mi-line);background:transparent;
  color:var(--mi-fg2);cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.mi-pager button:hover:not(:disabled){border-color:rgba(128,128,128,.45);color:var(--mi-fg)}
.mi-pager button:disabled{opacity:.35;cursor:default}

.mi-player{position:absolute;left:12px;right:12px;bottom:12px;z-index:15;display:flex;align-items:center;gap:10px;
  padding:8px 10px;border-radius:13px;background:rgba(28,28,30,.86);backdrop-filter:blur(20px);color:#fff;
  box-shadow:0 12px 32px rgba(0,0,0,.3);animation:mi-up .2s cubic-bezier(.2,.8,.3,1)}
@keyframes mi-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.mi-player .mi-art{width:36px;height:36px;border-radius:7px;box-shadow:none}
.mi-player-txt{min-width:0;flex:1 1 auto}
.mi-player-title{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mi-player-sub{font-size:11px;color:rgba(255,255,255,.6);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mi-player button{width:30px;height:30px;border-radius:8px;border:0;background:transparent;color:#fff;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}
.mi-player button:hover{background:rgba(255,255,255,.14)}
.mi-track{position:absolute;left:46px;right:10px;bottom:3px;height:2px;border-radius:2px;background:rgba(255,255,255,.22);
  cursor:pointer}
.mi-track i{display:block;height:100%;border-radius:2px;background:currentColor;color:#fff}

.mi-toast{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);max-width:86%;
  padding:8px 14px;border-radius:999px;font-size:12px;color:#fff;background:rgba(28,28,30,.9);
  backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,.25);z-index:20;animation:mi-in .18s ease}
@keyframes mi-in{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translate(-50%,0)}}

/* ---------- download sheet ---------- */
.mi-scrim{position:absolute;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:16px;
  background:rgba(0,0,0,.32);backdrop-filter:blur(6px);animation:mi-fade .15s ease}
@keyframes mi-fade{from{opacity:0}to{opacity:1}}
.mi-sheet{width:min(540px,96%);max-height:min(88%,720px);display:flex;flex-direction:column;overflow:hidden;
  border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--mi-fg);
  border:1px solid var(--mi-line);box-shadow:0 24px 64px rgba(0,0,0,.3);animation:mi-pop .18s cubic-bezier(.2,.8,.3,1)}
@keyframes mi-pop{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
.mi-sheet-head{display:flex;gap:12px;align-items:center;padding:16px 16px 12px;border-bottom:1px solid var(--mi-line-soft)}
.mi-sheet-body{flex:1 1 auto;min-height:0;overflow:auto;padding:6px 16px 4px}
.mi-sheet-foot{flex:0 0 auto;padding:12px 16px 16px;border-top:1px solid var(--mi-line-soft);
  display:flex;align-items:center;gap:10px;background:var(--dsw-alias-bg-layer-1,#fff)}
.mi-spacer{flex:1 1 auto}
.mi-x{width:30px;height:30px;border-radius:8px;border:0;background:transparent;color:var(--mi-fg2);cursor:pointer;
  display:flex;align-items:center;justify-content:center}
.mi-x:hover{background:rgba(128,128,128,.14);color:var(--mi-fg)}
.mi-cand{display:flex;gap:11px;align-items:center;padding:9px 8px;border-radius:10px;cursor:pointer;
  transition:background .13s}
.mi-cand:hover{background:rgba(128,128,128,.08)}
.mi-cand[data-on="1"]{background:rgba(63,111,216,.09)}
.mi-radio{width:16px;height:16px;border-radius:50%;border:1.5px solid var(--mi-line);flex:0 0 auto;
  display:flex;align-items:center;justify-content:center;color:#fff}
.mi-cand[data-on="1"] .mi-radio{border-color:var(--mi-accent);background:var(--mi-accent)}
.mi-cand-art{width:42px;height:42px;border-radius:6px;background:rgba(128,128,128,.14) center/cover;flex:0 0 auto}
.mi-cand-txt{min-width:0;flex:1 1 auto}
.mi-cand-name{font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mi-cand-sub{font-size:11.5px;color:var(--mi-fg2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mi-q{display:inline-flex;gap:4px;flex:0 0 auto}
.mi-q button{font:inherit;font-size:11px;padding:3px 8px;border-radius:6px;cursor:pointer;
  border:1px solid var(--mi-line);color:var(--mi-fg2);background:transparent;white-space:nowrap}
.mi-q button[data-on="1"]{border-color:var(--mi-accent);color:var(--mi-accent);background:rgba(63,111,216,.1)}
.mi-q button:disabled{opacity:.45;cursor:default}
.mi-field{display:flex;align-items:center;gap:8px;margin:8px 0 6px}
.mi-input{flex:1 1 auto;min-width:0;font:inherit;font-size:12px;color:var(--mi-fg);background:transparent;
  border:1px solid var(--mi-line);border-radius:8px;padding:7px 10px}
.mi-input:focus{outline:none;border-color:var(--mi-accent)}
.mi-hint{font-size:11.5px;color:var(--mi-fg2);line-height:1.6}
.mi-primary{font:inherit;font-size:12.5px;font-weight:600;padding:8px 16px;border-radius:8px;cursor:pointer;
  border:0;color:#fff;background:var(--mi-accent)}
.mi-primary:disabled{opacity:.5;cursor:default}
.mi-ghost{font:inherit;font-size:12.5px;padding:8px 14px;border-radius:8px;cursor:pointer;background:transparent;
  border:1px solid var(--mi-line);color:var(--mi-fg)}
.mi-ghost:hover{border-color:rgba(128,128,128,.45)}
.mi-ok{color:var(--mi-ok);font-size:12px;display:flex;align-items:center;gap:5px}
`;

    // ---------------------------------------------------------------- icons
    function icon(paths, size = 16) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        paths.map((d, index) => h('path', { key: index, d })),
      );
    }

    const ICONS = {
      note: (size) => icon(['M9 18V6l10-2v11', 'M9 18a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0', 'M19 15a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0'], size),
      mic: (size) => icon(['M12 3a3.2 3.2 0 0 1 3.2 3.2v5.6a3.2 3.2 0 1 1-6.4 0V6.2A3.2 3.2 0 0 1 12 3Z', 'M5.4 11.4a6.6 6.6 0 0 0 13.2 0', 'M12 18v3'], size),
      download: (size) => icon(['M12 4v10', 'M7.6 10.2 12 14.6l4.4-4.4', 'M5 19h14'], size),
      trash: (size) => icon(['M4 7h16', 'M9.5 7V4.8h5V7', 'M6.6 7l.9 12.2h9l.9-12.2'], size),
      folder: (size) => icon(['M3.2 7.2a2 2 0 0 1 2-2h4l2 2h7.6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.2a2 2 0 0 1-2-2Z'], size),
      close: (size) => icon(['M6 6l12 12', 'M18 6 6 18'], size),
      play: (size) => icon(['M8.5 5.6v12.8L19 12 8.5 5.6Z'], size),
      pause: (size) => icon(['M9 5.5v13', 'M15 5.5v13'], size),
      next: (size) => icon(['M9 6l6 6-6 6'], size),
      prev: (size) => icon(['M15 6l-6 6 6 6'], size),
      check: (size) => icon(['M5 12.5 9.5 17 19 7.5'], size),
      settings: (size) => icon(['M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z', 'M4 12h1.6M18.4 12H20M12 4v1.6M12 18.4V20M6.3 6.3l1.1 1.1M16.6 16.6l1.1 1.1M17.7 6.3l-1.1 1.1M7.4 16.6l-1.1 1.1'], size),
    };

    // ------------------------------------------------------------- utilities
    async function api(path, body, method) {
      const response = await fetch(API + path, {
        method: method || (body ? 'POST' : 'GET'),
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
      return payload;
    }

    /**
     * Older host builds nested the payload under `state`; newer ones return it
     * flat. Accept both so a stale host never blanks the list.
     */
    function pickState(result) {
      if (!result || typeof result !== 'object') return null;
      if (Array.isArray(result.history)) return result;
      if (result.state && Array.isArray(result.state.history)) return result.state;
      return null;
    }

    function pad(value) {
      return String(value).padStart(2, '0');
    }

    /** Music.app style date: 2026/11/2 */
    function fmtDate(iso) {
      const date = new Date(iso || Date.now());
      if (Number.isNaN(date.getTime())) return '';
      return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
    }

    function qualityLabel(entry) {
      const format = String(entry.format || '').toLowerCase();
      if (format === 'flac') return `FLAC ${entry.bitrate ? Number(entry.bitrate) / 1000 + 'k' : '无损'}`;
      return `MP3 ${entry.bitrate || '?'}k`;
    }

    function defaultFileName(title, artist, format) {
      const clean = (text) => String(text || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
      const base = [clean(title), clean(artist)].filter(Boolean).join(' - ') || '未命名';
      return `${base}.${format === 'mp3' ? 'mp3' : 'flac'}`;
    }

    // ------------------------------------------------------------- download
    function DownloadSheet({ song, defaultDirectory, onClose }) {
      const [matches, setMatches] = useState([]);
      const [keyword, setKeyword] = useState('');
      const [picked, setPicked] = useState(0);
      const [quality, setQuality] = useState('');
      const [path, setPath] = useState('');
      const [phase, setPhase] = useState('searching'); // searching | list | downloading | done | error
      const [error, setError] = useState('');
      const [saved, setSaved] = useState(null);
      const pathEdited = useRef(false);

      const current = matches[picked];
      const formats = (current && current.formats) || [];
      const chosen = formats.find((entry) => qualityLabel(entry) === quality) || formats[0];
      const format = chosen && chosen.format === 'mp3' ? 'mp3' : 'flac';

      useEffect(() => {
        let alive = true;
        api('/search', { title: song.title, artist: song.artist })
          .then((result) => {
            if (!alive) return;
            if (!result.ok) throw new Error(result.error || '检索失败');
            const list = Array.isArray(result.matches) ? result.matches : [];
            if (!list.length) throw new Error('站内没有检索到这首曲子');
            setMatches(list);
            setKeyword(result.keyword || '');
            setPicked(0);
            const first = (list[0].formats || [])[0];
            setQuality(first ? qualityLabel(first) : '');
            setPath(`${defaultDirectory}/${defaultFileName(list[0].title, list[0].artist, first && first.format === 'mp3' ? 'mp3' : 'flac')}`);
            setPhase('list');
          })
          .catch((reason) => {
            if (!alive) return;
            setError(String(reason && reason.message ? reason.message : reason));
            setPhase('error');
          });
        return () => {
          alive = false;
        };
      }, [song.title, song.artist, defaultDirectory]);

      // Keep the file name in sync with the chosen quality until the user edits it.
      useEffect(() => {
        if (!current || !chosen || phase !== 'list' || pathEdited.current) return;
        setPath((previous) => {
          const next = `${defaultDirectory}/${defaultFileName(current.title, current.artist, format)}`;
          return next === previous ? previous : next;
        });
      }, [current, chosen, format, phase, defaultDirectory]);

      const choose = useCallback(async () => {
        try {
          const result = await api('/save-path', {
            title: current ? current.title : song.title,
            artist: current ? current.artist : song.artist,
            format,
            directory: defaultDirectory,
            path,
          });
          if (result.ok && result.path) {
            pathEdited.current = true;
            setPath(result.path);
          }
        } catch (reason) {
          setError(String(reason && reason.message ? reason.message : reason));
        }
      }, [current, song.title, song.artist, format, defaultDirectory, path]);

      const download = useCallback(async () => {
        if (!current || !chosen) return;
        setPhase('downloading');
        setError('');
        try {
          const result = await api('/download', {
            match: current,
            title: current.title,
            artist: current.artist,
            format,
            bitrate: chosen.bitrate,
            path,
          });
          if (!result.ok) throw new Error(result.error || '下载失败');
          setSaved(result);
          setPhase('done');
        } catch (reason) {
          setError(String(reason && reason.message ? reason.message : reason));
          setPhase('list');
        }
      }, [current, chosen, format, path]);

      const reveal = useCallback(() => {
        api('/reveal', { path: saved ? saved.path : path }).catch(() => {});
      }, [saved, path]);

      const body = [];

      if (phase === 'searching') {
        body.push(
          h(
            'div',
            { className: 'mi-blank', style: { padding: '36px 20px' } },
            h('div', { className: 'mi-blank-mark' }, ICONS.download(22)),
            h('div', { className: 'mi-blank-t' }, '正在检索…'),
            h('div', { className: 'mi-blank-s' }, 'flac.music.hi.cn'),
          ),
        );
      } else if (phase === 'error') {
        body.push(
          h(
            'div',
            { className: 'mi-blank', style: { padding: '32px 20px' } },
            h('div', { className: 'mi-blank-t' }, '没有找到可下载的版本'),
            h('div', { className: 'mi-blank-s' }, error),
          ),
        );
      } else {
        const best = matches[0];
        if (best && Number(best.score || 0) < 100) {
          body.push(
            h('div', { className: 'mi-hint', style: { padding: '10px 6px 2px' } },
              '没有完全一致的曲目，下面是最接近的结果，请自己确认。'),
          );
        }
        matches.forEach((match, index) => {
          const entries = match.formats || [];
          body.push(
            h(
              'div',
              {
                key: `${match.platform}-${match.id}-${index}`,
                className: 'mi-cand',
                'data-on': index === picked ? '1' : '0',
                onClick: () => setPicked(index),
              },
              h('span', { className: 'mi-radio' }, index === picked ? ICONS.check(11) : null),
              h('span', { className: 'mi-cand-art', style: match.cover ? { backgroundImage: `url("${match.cover}")` } : undefined },
                match.cover ? null : ICONS.note(16)),
              h(
                'span',
                { className: 'mi-cand-txt' },
                h('div', { className: 'mi-cand-name' }, match.title),
                h('div', { className: 'mi-cand-sub' }, [match.artist, match.album, match.duration].filter(Boolean).join(' · ')),
              ),
              h(
                'span',
                { className: 'mi-q' },
                entries.length
                  ? entries.map((entry) =>
                      h(
                        'button',
                        {
                          key: entry.bitrate + entry.format,
                          type: 'button',
                          'data-on': qualityLabel(entry) === quality ? '1' : '0',
                          onClick: (event) => {
                            event.stopPropagation();
                            setPicked(index);
                            setQuality(qualityLabel(entry));
                          },
                        },
                        qualityLabel(entry),
                      ),
                    )
                  : h('span', { className: 'mi-hint' }, '无可用音质'),
              ),
            ),
          );
        });
      }

      return h(
        'div',
        { className: 'mi-scrim', onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); } },
        h(
          'div',
          { className: 'mi-sheet', onMouseDown: (event) => event.stopPropagation() },
          h(
            'div',
            { className: 'mi-sheet-head' },
            h('span', {
              className: 'mi-art',
              style: song.artwork_url ? { backgroundImage: `url("${song.artwork_url}")` } : undefined,
            }, song.artwork_url ? null : ICONS.note(20)),
            h(
              'div',
              { className: 'mi-txt' },
              h('div', { className: 'mi-song', title: song.title }, song.title),
              h('div', { className: 'mi-artist' }, [song.artist, keyword ? `检索：${keyword}` : ''].filter(Boolean).join('  ·  ')),
            ),
            h('button', { className: 'mi-x', type: 'button', onClick: onClose, title: '关闭' }, ICONS.close(15)),
          ),
          h('div', { className: 'mi-sheet-body' }, body),
          h(
            'div',
            { className: 'mi-sheet-foot' },
            phase === 'done'
              ? h(
                  React.Fragment,
                  null,
                  h('span', { className: 'mi-ok' }, ICONS.check(14), '已保存'),
                  h('div', { className: 'mi-spacer' }),
                  h('button', { className: 'mi-ghost', type: 'button', onClick: reveal }, '打开所在文件夹'),
                  h('button', { className: 'mi-primary', type: 'button', onClick: onClose }, '完成'),
                )
              : h(
                  React.Fragment,
                  null,
                  h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { className: 'mi-field' },
                      h('input', {
                        className: 'mi-input',
                        value: path,
                        spellCheck: false,
                        onChange: (event) => {
                          pathEdited.current = true;
                          setPath(event.target.value);
                        },
                      }),
                      h('button', { className: 'mi-ghost', type: 'button', onClick: choose }, '选择…'),
                    ),
                    error
                      ? h('div', { className: 'mi-hint', style: { color: 'var(--mi-err)' } }, error)
                      : h('div', { className: 'mi-hint' }, '保存到上面的路径，下载完成后可直接在文件夹里查看。'),
                  ),
                  h('button', {
                    className: 'mi-primary',
                    type: 'button',
                    disabled: phase !== 'list' || !current || !chosen,
                    onClick: download,
                  }, phase === 'downloading' ? '下载中…' : '下载'),
                ),
          ),
        ),
      );
    }

    // ------------------------------------------------------------------ row
    function SongRow({ id, at, song, silent, onDownload, onForget, onPlay, playing }) {
      const source = song ? (song.source === 'netease' ? '网易云' : 'Shazam') : '';
      const votes = song && song.votes ? String(song.votes) : '';
      const title = silent ? '没有听到清晰的音乐' : song ? song.title : '没有识别到结果';
      const artist = silent
        ? '采集时系统没有声音'
        : song
          ? [song.artist, source, song.confidence === 'low' && votes ? `${votes}/4 票` : ''].filter(Boolean).join(' · ')
          : '换个时间段再试一次';

      return h(
        'div',
        { className: 'mi-row' },
        h('div', {
          className: 'mi-art',
          style: song && song.artwork_url ? { backgroundImage: `url("${song.artwork_url}")` } : undefined,
        }, song && song.artwork_url ? null : ICONS.note(18)),
        h(
          'div',
          { className: 'mi-txt' },
          h('div', { className: 'mi-song', title }, title),
          h('div', { className: 'mi-artist' }, artist),
        ),
        h(
          'div',
          { className: 'mi-side' },
          h('span', { className: 'mi-date' }, fmtDate(at)),
          h(
            'span',
            { className: 'mi-acts' },
            song
              ? h('button', {
                  className: 'mi-ico',
                  type: 'button',
                  title: playing ? '暂停试听' : '试听',
                  onClick: () => onPlay(song),
                }, playing ? ICONS.pause(15) : ICONS.play(15))
              : null,
            song
              ? h('button', {
                  className: 'mi-ico',
                  type: 'button',
                  title: '下载这首歌',
                  'data-tone': 'ok',
                  onClick: () => onDownload(song),
                }, ICONS.download(16))
              : null,
            h('button', {
              className: 'mi-ico',
              type: 'button',
              title: '从列表移除',
              'data-tone': 'err',
              onClick: () => onForget(id),
            }, ICONS.trash(15)),
          ),
        ),
      );
    }

    // ---------------------------------------------------------------- panel
    function Panel() {
      const [state, setState] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState('');
      const [toast, setToast] = useState('');
      const [download, setDownload] = useState(null);
      const [page, setPage] = useState(0);
      const [player, setPlayer] = useState(null);
      const [playing, setPlaying] = useState(false);
      const [progress, setProgress] = useState(0);
      const audioRef = useRef(null);
      const toastTimer = useRef(null);
      const busyRef = useRef(false);

      const flash = useCallback((text) => {
        setToast(text);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 2600);
      }, []);

      const refresh = useCallback(async () => {
        try {
          const result = await api('/state');
          const next = pickState(result);
          if (next) setState(next);
          else if (result.error) setNotice(result.error);
        } catch (reason) {
          setNotice(String(reason && reason.message ? reason.message : reason));
        }
      }, []);

      useEffect(() => {
        if (typeof Audio === 'undefined') return undefined;
        const audio = new Audio();
        audio.preload = 'none';
        audioRef.current = audio;
        const onTime = () => setProgress(audio.duration ? audio.currentTime / audio.duration : 0);
        const onEnd = () => {
          setPlaying(false);
          setProgress(0);
        };
        audio.addEventListener('timeupdate', onTime);
        audio.addEventListener('ended', onEnd);
        return () => {
          audio.pause();
          audio.removeEventListener('timeupdate', onTime);
          audio.removeEventListener('ended', onEnd);
          audioRef.current = null;
        };
      }, []);

      useEffect(() => {
        refresh();
        const tick = () => {
          if (busyRef.current) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          refresh();
        };
        const timer = setInterval(tick, 15000);
        return () => {
          clearInterval(timer);
          if (toastTimer.current) clearTimeout(toastTimer.current);
        };
      }, [refresh]);

      const listen = useCallback(async () => {
        busyRef.current = true;
        setBusy(true);
        setNotice('');
        try {
          const result = await api('/listen', { seconds: 15 });
          const next = pickState(result);
          if (next) setState(next);
          if (result.ok === false) throw new Error(result.error || '识别失败');
          const entry = result.entry;
          if (!entry || entry.silent || !entry.songs || !entry.songs.length) {
            flash('没有识别到音乐，确认系统正在播放后重试');
          } else {
            flash(`识别到：${entry.songs[0].title} — ${entry.songs[0].artist || '未知歌手'}`);
          }
          setPage(0);
          // Re-sync once so the list reflects what the host actually stored.
          refresh();
        } catch (reason) {
          const message = String(reason && reason.message ? reason.message : reason);
          if (/权限|permission|屏幕录制/.test(message)) {
            setNotice(message);
          } else {
            flash(message);
          }
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      }, [flash, refresh]);

      const clearAll = useCallback(async () => {
        try {
          const result = await api('/clear', {});
          const next = pickState(result);
          if (next) setState(next);
          flash('已清空识别记录');
        } catch (reason) {
          flash(String(reason && reason.message ? reason.message : reason));
        }
      }, [flash]);

      const forget = useCallback(async (id) => {
        try {
          const result = await api('/forget', { id });
          const next = pickState(result);
          if (next) setState(next);
        } catch (reason) {
          flash(String(reason && reason.message ? reason.message : reason));
        }
      }, [flash]);

      const playSong = useCallback(async (song) => {
        const audio = audioRef.current;
        if (!audio || !song || !song.title) return;
        const same = player && player.title === song.title && player.artist === song.artist && Boolean(player.url);
        if (same) {
          if (playing) {
            audio.pause();
            setPlaying(false);
          } else {
            try {
              await audio.play();
              setPlaying(true);
            } catch {
              flash('试听失败：链接可能已过期，再点一次试试');
            }
          }
          return;
        }
        setPlayer({ title: song.title, artist: song.artist, cover: song.artwork_url, url: '', loading: true });
        setPlaying(false);
        setProgress(0);
        try {
          const result = await api('/preview', { title: song.title, artist: song.artist });
          if (!result.ok) {
            const reason = result.error || '暂无版权或暂无资源';
            throw new Error(result.detail ? `${reason}（${result.detail}）` : reason);
          }
          setPlayer({
            title: result.title || song.title,
            artist: result.artist || song.artist,
            cover: result.cover || song.artwork_url,
            url: result.url,
            loading: false,
            mismatch: Boolean(result.mismatch),
            note: result.note || '',
          });
          audio.src = result.url;
          await audio.play();
          setPlaying(true);
        } catch (reason) {
          setPlayer(null);
          flash(String(reason && reason.message ? reason.message : reason));
        }
      }, [player, playing, flash]);

      const stopPlayer = useCallback(() => {
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
          audio.removeAttribute('src');
        }
        setPlayer(null);
        setPlaying(false);
        setProgress(0);
      }, []);

      const seek = useCallback((event) => {
        const audio = audioRef.current;
        if (!audio || !Number.isFinite(audio.duration) || !audio.duration) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        audio.currentTime = ratio * audio.duration;
        setProgress(ratio);
      }, []);

      const history = (state && state.history) || [];
      const rows = [];
      history.forEach((entry) => {
        const songs = entry.songs || [];
        if (songs.length === 0) {
          rows.push({ key: entry.id, id: entry.id, at: entry.at, silent: Boolean(entry.silent), song: null });
        } else {
          songs.forEach((song, index) => {
            rows.push({ key: `${entry.id}:${index}`, id: entry.id, at: entry.at, silent: false, song });
          });
        }
      });
      const total = rows.filter((row) => row.song).length;
      const latest = history.find((entry) => entry.songs && entry.songs.length);
      const cover = latest && latest.songs[0] && latest.songs[0].artwork_url;
      const listening = Boolean(state && state.listening) || busy;
      const PAGE_SIZE = 20;
      const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
      const currentPage = Math.min(page, pageCount - 1);
      const visible = rows.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);
      const rowPlaying = (row) =>
        Boolean(row.song && player && player.title === row.song.title && player.artist === row.song.artist && playing);

      return h(
        'div',
        { className: 'mi-root' },
        h(
          'div',
          { className: 'mi-head' },
          cover ? h('div', { className: 'mi-ambient', style: { backgroundImage: `url("${cover}")` } }) : null,
          h(
            'div',
            { className: 'mi-head-in' },
            h('div', { className: 'mi-mark' }, ICONS.mic(26)),
            h(
              'div',
              { className: 'mi-head-text' },
              h('h1', { className: 'mi-h1' }, '识别音乐'),
              h('div', { className: 'mi-count' }, total ? `${total} 首歌曲 · 最近 ${fmtDate(history[0] && history[0].at)}` : '听一听系统正在播放什么'),
            ),
            h(
              'button',
              { className: 'mi-rec', type: 'button', 'data-busy': listening ? '1' : '0', disabled: listening, onClick: listen, title: '采集 15 秒系统声音并识别' },
              listening
                ? [h('span', { className: 'mi-bars', key: 'bars' }, [0, 1, 2, 3].map((i) => h('i', { key: i }))), '正在听…']
                : [h('span', { key: 'mic', style: { display: 'inline-flex' } }, ICONS.mic(14)), '开始识别'],
            ),
          ),
          listening ? h('div', { className: 'mi-shimmer', style: { marginTop: 12, borderRadius: 2 } }) : null,
        ),
        notice
          ? h(
              'div',
              { className: 'mi-notice' },
              h('span', { className: 'mi-dot' }),
              h('span', { style: { flex: '1 1 auto' } }, notice),
              h('button', { type: 'button', onClick: () => api('/permissions', {}).catch(() => {}) }, '去授权'),
            )
          : null,
        h(
          'div',
          { className: 'mi-list' },
          history.length === 0
            ? h(
                'div',
                { className: 'mi-blank' },
                h('div', { className: 'mi-blank-mark' }, ICONS.note(28)),
                h('div', { className: 'mi-blank-t' }, '还没有识别记录'),
                h('div', { className: 'mi-blank-s' }, '在任意 App 里放点音乐，然后点右上角「开始识别」。结果会留在这里，可以随时下载。'),
              )
            : [
                history.length > 1
                  ? h('div', { className: 'mi-group', key: 'g' },
                      h('span', null, '识别记录'),
                      h('button', { type: 'button', onClick: clearAll, title: '清空全部识别记录' }, '清空'),
                    )
                  : null,
                ...visible.map((row) =>
                  h(SongRow, {
                    key: row.key,
                    id: row.id,
                    at: row.at,
                    song: row.song,
                    silent: row.silent,
                    playing: rowPlaying(row),
                    onPlay: (song) => playSong(song),
                    onDownload: (song) => setDownload(song),
                    onForget: forget,
                  }),
                ),
                pageCount > 1
                  ? h('div', { className: 'mi-pager', key: 'pager' },
                      h('button', {
                        type: 'button',
                        disabled: currentPage === 0,
                        onClick: () => setPage(Math.max(0, currentPage - 1)),
                        title: '上一页',
                      }, ICONS.prev(14)),
                      h('span', null, `第 ${currentPage + 1} / ${pageCount} 页 · 共 ${rows.length} 首`),
                      h('button', {
                        type: 'button',
                        disabled: currentPage >= pageCount - 1,
                        onClick: () => setPage(Math.min(pageCount - 1, currentPage + 1)),
                        title: '下一页',
                      }, ICONS.next(14)),
                    )
                  : null,
              ],
        ),
        toast ? h('div', { className: 'mi-toast', style: player ? { bottom: 74 } : undefined }, toast) : null,
        player
          ? h(
              'div',
              { className: 'mi-player' },
              h('span', {
                className: 'mi-art',
                style: player.cover ? { backgroundImage: `url("${player.cover}")` } : undefined,
              }, player.cover ? null : ICONS.note(16)),
              h(
                'div',
                { className: 'mi-player-txt' },
                h('div', { className: 'mi-player-title', title: player.title }, player.title),
                h(
                  'div',
                  { className: 'mi-player-sub', title: player.note || '' },
                  player.loading
                    ? '正在获取音源…'
                    : [player.artist, player.mismatch ? '试听版本可能不同' : ''].filter(Boolean).join(' · '),
                ),
              ),
              h('button', {
                type: 'button',
                title: playing ? '暂停' : '播放',
                onClick: () => playSong(player),
                disabled: player.loading,
              }, playing ? ICONS.pause(16) : ICONS.play(16)),
              h('button', { type: 'button', title: '关闭试听', onClick: stopPlayer }, ICONS.close(14)),
              h('div', { className: 'mi-track', onClick: seek }, h('i', { style: { width: `${Math.round(progress * 100)}%` } })),
            )
          : null,
        download
          ? h(DownloadSheet, {
              song: download,
              defaultDirectory: (state && state.defaultDirectory) || '',
              onClose: () => setDownload(null),
            })
          : null,
      );
    }

    // ------------------------------------------------------------- bootstrap
    function installStyles() {
      if (typeof document === 'undefined') return () => {};
      const style = document.createElement('style');
      style.setAttribute('data-dsh-music-id', '');
      style.textContent = STYLES;
      document.head.appendChild(style);
      return () => {
        style.remove();
      };
    }

    const Icon = (props) => icon(['M9 18V6l10-2v11', 'M9 18a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0', 'M19 15a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0'], props && props.size ? props.size : 16);

    exports.name = 'dsh-music-id';
    exports.inject = ['slots'];
    exports.apply = (ctx) => {
      ctx.effect(() => installStyles(), 'music-id: styles');
      ctx.slots.inject('sidebar.panellist', () => {
        return ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 26, label: '听歌识曲' },
          (props) => h(Icon, props),
        );
      }, 'music-id: sidebar entry');
      ctx.slots.inject('main', () => {
        return ctx.slots.register({ name: 'main', key: PANEL_ID }, () => h(Panel));
      }, 'music-id: main panel');
    };

    return module.exports;
  },
});
