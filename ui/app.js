(() => {
  const params = new URLSearchParams(location.search);
  const TOKEN = params.get('token') || '';
  const DEMO = window.__DEMO__ === true || params.get('demo') === '1';
  // AuditID 2.1：播放器/歌词按同一套尺寸表重做过，不再需要 v6 那层皮肤开关。
  const PAGE_SIZE = 20;
  // 一次识别最多听 15 秒：4.2 秒先抢一次，没听出来就一直听到 15 秒，
  // 仍然没有结果才报错。成功时早于 15 秒返回。
  const LISTEN_SECONDS = 15;
  // 歌词面板形态：'immersive' 沉浸全屏（主推） / 'card' 下方卡片。
  // 由构建脚本按变体改写这一行，两个 App 可以装在同一台机器上直接对比。
  const LYRIC_STYLE = 'immersive';
// 聆听态那一行字。带上秒数就写在下面（#mi-secs 在右上角按钮里），
// 这句只说明「在听什么」——1.9.21 起的内部/外部声源切换已按 2.0 需求撤掉，
// 采集永远走系统播放（ScreenCaptureKit）。
const LISTEN_TIP = '正在识别声源';
  // 后端采满 4.2 秒就先切快照识别一次，之后每 3 秒再判一次，命中就直接返回。
  // 界面不需要知道这个节奏：进度条按整段 LISTEN_SECONDS 走。
  const ICON = {
    note: (s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="16" r="2.2"/></svg>`,
    play: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M8.5 5.6v12.8L19 12 8.5 5.6Z"/></svg>`,
    pause: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M9 5.5v13M15 5.5v13"/></svg>`,
    download: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><path d="M12 8v6M9.2 11.4 12 14l2.8-2.6"/></svg>`,
    trash: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5h15M9.5 6.5V4.8h5v1.7M7 6.5l.8 12.2h8.4L17 6.5"/></svg>`,
    mic: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="10" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>`,
    prev: (s = 13) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>`,
    next: (s = 13) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>`,
    // 播放器的实体跳转键（Apple Music 那套：竖条 + 实心三角），和上面那两个
    // 只做「翻页/展开」的细箭头分开 —— 同一个面板里两种字形混用会显得很业余。
    skipPrev: (s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M18.5 5.2a.9.9 0 0 0-1.4-.76L8.6 11.2a.9.9 0 0 0 0 1.6l8.5 6.76a.9.9 0 0 0 1.4-.76Z"/><rect x="5" y="5" width="2.4" height="14" rx="1.2"/></svg>`,
    skipNext: (s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="currentColor"><path d="M5.5 5.2a.9.9 0 0 1 1.4-.76l8.5 6.76a.9.9 0 0 1 0 1.6L6.9 19.56a.9.9 0 0 1-1.4-.76Z"/><rect x="16.6" y="5" width="2.4" height="14" rx="1.2"/></svg>`,
    // 15 秒快退/快进：环形箭头 + 数字，Apple Podcasts 的写法。
    // 15 秒跳转：纯圆弧箭头读起来像"刷新"，必须把 15 写在圈里（Apple Music 的做法）。
    // 圆弧留 78° 缺口给箭头，数字用 7px 等宽无衬线，重心压在 12.2 才不会偏。
    back15: (s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.2"/><path d="M4.3 4.6v4.3h4.3"/><text x="12.1" y="14.9" text-anchor="middle" font-size="6.6" font-weight="700" fill="currentColor" stroke="none" font-family="SF Pro Text, -apple-system, system-ui">15</text></svg>`,
    fwd15: (s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M19.4 12a7.4 7.4 0 1 1-2.2-5.2"/><path d="M19.7 4.6v4.3h-4.3"/><text x="11.9" y="14.9" text-anchor="middle" font-size="6.6" font-weight="700" fill="currentColor" stroke="none" font-family="SF Pro Text, -apple-system, system-ui">15</text></svg>`,
    repeat: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 7.5h9.2a3 3 0 0 1 3 3v1.2"/><path d="M17.5 16.5H8.3a3 3 0 0 1-3-3v-1.2"/><path d="M13.8 4.8 16.5 7.5 13.8 10.2"/><path d="M10.2 13.8 7.5 16.5 10.2 19.2"/></svg>`,
    repeatOne: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 7.5h9.2a3 3 0 0 1 3 3v1.2"/><path d="M17.5 16.5H8.3a3 3 0 0 1-3-3v-1.2"/><path d="M13.8 4.8 16.5 7.5 13.8 10.2"/><path d="M10.2 13.8 7.5 16.5 10.2 19.2"/><path d="M11.4 10.6l1.2-.8v4.4" stroke-width="1.7"/></svg>`,
    check: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6.5 9.4 17.1 4 11.7"/></svg>`,
    chev: (s = 9) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9.5l6 6 6-6"/></svg>`,
    folder: (s = 11) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.2A2.2 2.2 0 0 1 5.7 5h3.1l1.9 2.2h7.6A2.2 2.2 0 0 1 20.5 9.4v7.4a2.2 2.2 0 0 1-2.2 2.2H5.7a2.2 2.2 0 0 1-2.2-2.2Z"/></svg>`,
    close: (s = 13) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
    speaker: (s = 13) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9.5h3l4.2-3.4v11.8L8 14.5H5z"/><path d="M16 9.2a4 4 0 0 1 0 5.6M18.4 6.8a7.5 7.5 0 0 1 0 10.4"/></svg>`,
    lyrics: (s = 15) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 4.6h9.2L20 9.2v10.2H6.2z"/><path d="M15.2 4.6v4.6h4.6M9.3 12.6h7.4M9.3 16h4.8"/></svg>`,
    search: (s = 13) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.6" cy="10.6" r="6.1"/><path d="M15.2 15.4 20 20.2"/></svg>`,
    volume: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 9.6h3.2L12 6.4v11.2l-4.2-3.2H4.6z"/><path d="M15.6 9.4a3.6 3.6 0 0 1 0 5.2M18 7a7.2 7.2 0 0 1 0 10"/></svg>`,
    mute: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 9.6h3.2L12 6.4v11.2l-4.2-3.2H4.6z"/><path d="M16 9.6l5 4.8M21 9.6l-5 4.8"/></svg>`,
    cloud: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7.4 18.2h9.3a3.6 3.6 0 0 0 .5-7.2 5.1 5.1 0 0 0-9.7-1.4 3.9 3.9 0 0 0-.1 8.6Z"/></svg>`,
    // 刷新/换一张：二维码过期后唯一的补救动作，箭头要闭合才读得出「重来」。
    refresh: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19.6 12a7.6 7.6 0 1 1-2.3-5.4"/><path d="M19.9 4.6v4.4h-4.4"/></svg>`,
    // 复制：两张纸叠在一起，是剪贴板这套里最通用的一版。
    copy: (s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8.6" y="8.6" width="11" height="11" rx="2.2"/><path d="M15.4 5.4H6.6a2.2 2.2 0 0 0-2.2 2.2v8.8"/></svg>`,
    // 扫码框：四角 + 中间一条扫描线，比一个完整方框更明确是「扫码」而不是「裁剪」。
    scan: (s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 9V6.6a2.1 2.1 0 0 1 2.1-2.1H9M15 4.5h2.4a2.1 2.1 0 0 1 2.1 2.1V9M19.5 15v2.4a2.1 2.1 0 0 1-2.1 2.1H15M9 19.5H6.6a2.1 2.1 0 0 1-2.1-2.1V15M4.5 12h15"/></svg>`,
  };

  const root = document.getElementById('root');
  const audio = new Audio();
  audio.preload = 'none';

  // ---------- layers -------------------------------------------------------
  // 列表和浮层分开两层：下载页/播放条/提示浮在内容之上，进出场时下面的列表
  // 不会被整块重建，所以弹簧可以从中途被打断而不用重画（apple-design 规则 3）。
  const base = document.createElement('div');
  base.id = 'mi-base';
  const overlay = document.createElement('div');
  overlay.id = 'mi-overlay';
  root.append(base, overlay);

  // ---------- 读屏播报（2.0.2 新增）--------------------------------------
  // 面板里很多状态变化（识别到 / 已保存 / 已选版本 / 清空）只发生在视觉上，
  // 读屏用户完全听不到。挂一个离屏 live region，任何结果都写一句进来。
  const announcer = document.createElement('div');
  announcer.className = 'mi-sr';
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  announcer.setAttribute('aria-atomic', 'true');
  root.appendChild(announcer);
  let announceSeq = 0;
  function announce(text) {
    if (!announcer || !text) return;
    // 同一句文案连着说两遍，aria-live 认为「没变化」就不念了
    // （连点两次同一行的试听失败，读屏只响一次）。补一个零宽序号逼它重读。
    announcer.textContent = '';
    announceSeq = (announceSeq + 1) % 4;
    const pad = '\u200b'.repeat(announceSeq);
    window.requestAnimationFrame(() => {
      announcer.textContent = String(text) + pad;
    });
  }

  // ---------- motion -------------------------------------------------------
  const MM = window.MiMotion || {
    spring: (o) => { o.onUpdate(o.to); if (o.onComplete) o.onComplete(); return { stop() {} }; },
    project: (v) => v * 0.5,
    rubberband: (x) => x,
    tracker: () => ({ reset() {}, push() {}, velocity: () => ({ vx: 0, vy: 0 }) }),
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    reduced: () => false,
  };
  const px = (value) => value + 'px';

  function varOf(el, name, fallback) {
    const value = parseFloat(getComputedStyle(el).getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  }

  /** 把一个 CSS 变量当作弹簧目标来驱动；重定向同一变量时先停掉上一条轨。 */
  function animateVar(el, name, from, to, opts) {
    if (!el) return null;
    const options = opts || {};
    el.__anim = el.__anim || {};
    if (el.__anim[name]) el.__anim[name].stop();
    const format = options.format || String;
    if (MM.reduced()) {
      el.style.setProperty(name, format(to));
      if (options.onComplete) options.onComplete();
      return null;
    }
    const handle = MM.spring({
      from,
      to,
      velocity: options.velocity || 0,
      response: options.response || 0.36,
      dampingRatio: options.dampingRatio == null ? 1 : options.dampingRatio,
      onUpdate: (value) => el.style.setProperty(name, format(value)),
      onComplete: () => {
        delete el.__anim[name];
        if (options.onComplete) options.onComplete();
      },
    });
    el.__anim[name] = handle;
    return handle;
  }

  /* ---------- 删除一行的收拢动画（2.0.1 重做） ----------
   * 上一版是「淡出上飘 8px + 缩到 0.95，260ms 后才开始收高度」。实测三个问题：
   *   1. 上飘和收高两个方向相反的位移叠在一起，看着像整行被拎走再塞回去；
   *   2. 只收 .mi-row 的高度，一天里最后一行被删后，.mi-group 分组头孤零零
   *      留在那儿 0.3 秒，然后被 render() 一次性抹掉 —— 这是「很怪」的主因；
   *   3. 0.42 之后才开始收高，前面 260ms 完全没反馈，像点了没反应。
   * 现在改成：立刻往下压一点（2px）+ 纯淡出 → 90ms 起同时收高与内边距，
   * 同一组的行删空了就连分组头一起收，收完再让 render() 重建。
   * 位移只留 -2px：删东西是「塌下去」，不该往上飞。 */
  function collapseNode(el, opts) {
    if (!el) return Promise.resolve();
    const o = opts || {};
    const height = el.getBoundingClientRect().height;
    if (MM.reduced() || !height) {
      el.style.height = '0px';
      el.style.opacity = '0';
      return new Promise((done) => setTimeout(done, 30));
    }
    return new Promise((resolve) => {
      el.style.height = height + 'px';
      el.style.overflow = 'hidden';
      el.style.willChange = 'height, opacity, padding';
      // motion.css 给 .mi-row / .mi-group 挂了 transition，逐帧写会被拖出拖影
      el.style.transition = 'none';
      el.style.pointerEvents = 'none';
      const start = performance.now();
      const DUR = 460;
      const padY = o.padY == null ? 7 : o.padY;
      const tick = (now) => {
        const t = Math.min(1, (now - start) / DUR);
        // 内容：前 35% 就淡完，让「消失」先于「收高」发生
        const f = clamp01(t / 0.35);
        el.style.opacity = String(1 - f * f);
        el.style.transform = 'translateY(' + (2 * f) + 'px) scale(' + (1 - 0.02 * f) + ')';
        // 高度：90ms 起才开始收，用 easeOut 收完（不回弹 —— 回弹在删除里读作「弹回来」）
        const g = clamp01((t - 0.20) / 0.80);
        const p = 1 - Math.pow(1 - g, 3);
        el.style.height = Math.max(0, height * (1 - p)) + 'px';
        el.style.paddingTop = padY * (1 - p) + 'px';
        el.style.paddingBottom = padY * (1 - p) + 'px';
        if (t < 1) { requestAnimationFrame(tick); return; }
        resolve();
      };
      requestAnimationFrame(tick);
    });
  }

  /** 删一行：连同「这一组只剩它了」的分组头一起收掉。 */
  function collapseRow(rowEl) {
    if (!rowEl) return Promise.resolve();
    // 同名分组头：紧邻的上一个兄弟是 .mi-group，且这一行后面不是同一组的行
    const prev = rowEl.previousElementSibling;
    const next = rowEl.nextElementSibling;
    const groupHead = prev && prev.classList && prev.classList.contains('mi-group') ? prev : null;
    const lastOfGroup = groupHead && !(next && next.classList && next.classList.contains('mi-row'));
    if (!groupHead || !lastOfGroup) return collapseNode(rowEl, { padY: 7 });
    // 头和行一起收：行先淡出、头稍晚一点，最后一起收高
    const headH = groupHead.getBoundingClientRect().height;
    groupHead.style.height = headH + 'px';
    groupHead.style.overflow = 'hidden';
    groupHead.style.transition = 'none';
    groupHead.style.pointerEvents = 'none';
    return collapseNode(rowEl, { padY: 7 }).then(() => {
      groupHead.style.height = '0px';
      groupHead.style.opacity = '0';
      groupHead.style.paddingTop = '0px';
      groupHead.style.paddingBottom = '0px';
      groupHead.style.transform = 'translateY(2px)';
      return new Promise((done) => setTimeout(done, 90));
    });
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  /** 材质出现：模糊、缩放、位移一起长出来，而不是“啪”地出现。 */
  function materialize(el, opts) {
    const options = opts || {};
    const from = varOf(el, '--mt', 0);
    if (options.dy) el.style.setProperty('--dy', px(options.dy));
    animateVar(el, '--mt', from, 1, {
      response: options.response || 0.4,
      dampingRatio: options.dampingRatio == null ? 1 : options.dampingRatio,
      velocity: options.velocity || 0,
      onComplete: options.onComplete,
    });
  }

  /** 材质消失：从“此刻屏幕上的值”反向弹回，速度可交接给弹簧。 */
  function dematerialize(el, done, opts) {
    const options = opts || {};
    const from = varOf(el, '--mt', 1);
    animateVar(el, '--mt', from, 0, {
      response: options.response || 0.28,
      dampingRatio: 1,
      velocity: options.velocity || 0,
      onComplete: done,
    });
  }

  // ---------- 动效 / 音效（ui/motion/） -------------------------------------
  // 这三个模块是既有的画布/合成音补丁，挂在 window 上；缺任何一个都只是降级，
  // 面板照常可用 —— 所以每次调用前都要判空，不能直接解引用。

  // null = 这一轮还没见过任何结果；首次识别也要播 matched，
  // 之前用 '' 做哨兵，第一次识别成功时 lastResultAt 还是空串，动画被整个跳过。
  let lastResultAt = null;
  let stateLoaded = false;
  const markFlash = { kind: '', until: 0 };

  /** 让 logo 短暂切到某个状态（matched / done / failed），到点自动回落到常态。 */
  function markEvent(kind, ms) {
    markFlash.kind = kind;
    markFlash.until = Date.now() + (ms || 1600);
    window.clearTimeout(markEvent.timer);
    markEvent.timer = window.setTimeout(syncMark, (ms || 1600) + 60);
  }

  function markStateFor(listening) {
    if (markFlash.kind && Date.now() < markFlash.until) return markFlash.kind;
    markFlash.kind = '';
    if (listening) return 'listening';
    if (view.download && view.download.busy) return 'loading';
    return 'idle';
  }

  /** base 被重画后把 canvas 搬进新的 .mi-mark 宿主（节点搬家不重置画布）。 */
  function syncMark() {
    const motion = window.AuditIDMotion;
    if (!motion) return;
    const host = base.querySelector('.mi-mark');
    if (!host) return;
    motion.mount(host);
    motion.setState(markStateFor(Boolean(view.listening)));
  }

  function syncCloud() {
    const cloud = window.AuditIDCloud;
    if (!cloud) return;
    const host = base.querySelector('.mi-cloud');
    if (!host) { cloud.setActive(false); return; }
    cloud.mount(host);
    cloud.setActive(true);
    if (!host.classList.contains('is-on')) {
      // 留一帧让 height:0 先落盘，否则展开动画会被同一次样式计算吞掉
      window.setTimeout(() => host.classList.add('is-on'), 32);
    }
  }

  /** 音效开关的真相在后端（settings.json 的 sound）：菜单栏右键菜单是唯一的入口，
   *  面板里那个小喇叭已经在 1.9.9 撤掉了。这里只负责把后端状态灌进本地播放器，
   *  免得菜单里关了、面板这边还在响。 */
  function syncSoundLocal() {
    const fx = window.AuditIDSfx;
    if (!fx) return;
    const st = view.state;
    const want = st && typeof st.sound === 'boolean' ? st.sound : fx.enabled !== false;
    if ((fx.enabled !== false) !== want) fx.setEnabled(want);
  }

  /** 预热封面图：让 <img> 先把 URL 解出来，动画第一帧就能 drawImage。 */
  const artPreload = new Map();
  function preloadArt(songs) {
    (songs || []).forEach((song) => {
      const url = song && song.artwork_url;
      if (!url || artPreload.has(url)) return;
      const img = new Image();
      img.src = url;
      artPreload.set(url, img);
    });
  }

  /** base 重画后统一收尾：新结果的 logo 反馈、点云挂载、重画保护。 */
  function afterRender() {
    const state = view.state;
    const at = state && state.history && state.history[0] && state.history[0].at;
    // 首屏把已有历史当基线（不给旧记录补播动画）；之后任何新结果都要播，
    // 包括 App 刚启动后的第一次识别 —— 老代码在这里用空串当哨兵，首次必被跳过。
    if (!stateLoaded) {
      if (state) {
        stateLoaded = true;
        lastResultAt = at || null;
      }
    } else if (at && at !== lastResultAt) {
      markEvent('matched', 1800);
      // 结封面：点云塌成一团尘 → 两团亮核飞向最新两条的封面位 → 落定弹出。
      // 只有「真的识别出歌」才播：没听到声音那种不该有这个收束感。
      // 音效不在这里放 —— 识别成功/没结果的两声由菜单栏那层（MenuIcon.dylib）
      // 统一发声，它按 /api/state 的 sound 字段走。面板再放一次就是双响。
      const top = state.history[0];
      const firstSong = top && top.songs && top.songs[0];
      if (firstSong) announce('识别到 ' + (firstSong.title || '') + (firstSong.artist ? '，' + firstSong.artist : ''));
      else announce('这一轮没有识别到结果');
      // 一条就只飞一团。上限 2 —— 一次识别最多给两条结果，
      // 以前写死 2，单条结果时第二团会落到"下一条历史记录"的封面上，
      // 看起来像同时识别出了两首歌（用户实际报的就是这个）。
      const fresh = top && Array.isArray(top.songs) ? Math.min(2, top.songs.length) : 0;
      // 把「这次结果落在哪几行」告诉 cover.js。它以前只按顺序取列表最前面
      // 的封面，结果落在第 3 行时亮核就飞到别人的封面上 —— 看起来像同时
      // 识别出了好几首。行 key 的格式在 rows() 里是 entryId:index。
      const keys = fresh && top.songs ? top.songs.slice(0, fresh).map((_, index) => top.id + ':' + index) : [];
      // 2.0.1：先把封面图预热一遍再起动画。cover.js 的 drawPop 现在画的是
      // 真封面，冷启动时第一帧图还没解出来，会退回渐变块 —— 也就是用户说的
      // 「先弹一个空框、再弹封面」。预加载 + 最多等 140ms，第一帧就是封面。
      if (fresh && top.songs) preloadArt(top.songs.slice(0, fresh));
      const go = () => {
        if (fresh && window.AuditIDCover) window.AuditIDCover.play(fresh, keys);
        // 识别成功 → 摊开这首歌的歌词并定位到播放位置。
        // 等结封面的收束动画走完（0.9s）再开，两个东西同帧出现会互相抢注意力。
        const row = fresh ? findRow(top.id + ':0') : null;
        if (row && row.song && !view.lyrics) {
          // 句柄要存下来：用户在这 1 秒里按 Esc 关歌词、或者点开了下载页，
          // 这个定时器到点还会把歌词又弹回来，压住他正在看的界面。
          window.clearTimeout(view.autoLyricsTimer);
          view.autoLyricsTimer = window.setTimeout(() => {
            view.autoLyricsTimer = 0;
            // 用户已经打断过（关歌词 / 开下载页 / 换歌）就不再弹。
            if (view.lyrics || view.download || !view.state) return;
            // 自动摊开要连声音一起起：以前这里传 autoplay:false，理由是
            // 「房间里本来就在放，再叠一层试听就是两首歌一起响」。但实际用起来
            // 用户看到的是「识别成功了、面板也弹了，就是没声音」，以为软件坏了。
            // 现在的取舍是：识别到就放。上一首还在响的话，openLyrics → playSong
            // 会走同一条播放通道（audio 是单例），旧的那首自然被换掉，不会叠音。
            openLyrics(row);
          }, 1000);
        }
      };
      if (fresh && top.songs) {
        // 图已在缓存里就同步起；否则等 onload，最多 140ms。
        let fired = false;
        const once = () => { if (!fired) { fired = true; go(); } };
        const urls = top.songs.slice(0, fresh).map((s) => s && s.artwork_url).filter(Boolean);
        if (!urls.length) once();
        else {
          let left = urls.length;
          urls.forEach((url) => {
            const img = new Image();
            img.onload = img.onerror = () => { left -= 1; if (left <= 0) once(); };
            img.src = url;
          });
          window.setTimeout(once, 140);
        }
      }
    }
    if (at) lastResultAt = at;
    const toast = view.toast || '';
    if (toast) {
      if (/已下载|已保存/.test(toast)) markEvent('done', 2000);
      else if (/失败|错误|没有识别到|没有听到|不能/.test(toast)) markEvent('failed', 1600);
    }
    syncMark();
    syncCloud();
    // 音效开关的真相在后端：菜单栏右键菜单也能改它，面板这边必须每帧对齐，
    // 否则菜单里关掉之后、下一次 state 回填之前，合成器还按老值出声。
    syncSoundLocal();
  }


  const view = {
    state: null,
    listening: false,
    listenStart: 0,
    listenTimer: 0,
    page: 0,
    player: null,
    playing: false,
    progress: 0,
    // 起播位置恒为 0。
    // 以前这里记着「识别到的那一处」，metadata 一到就 seek 过去，理由是
    // 「歌放到一半才认出来，从头放就丢了上下文」。两个问题：
    //   ① 识别接口给的 startTime 单位是毫秒（26440 = 26.4 秒），原样当秒
    //      塞进 audio.currentTime，被浏览器夹到 duration-0.25 —— 用户看到
    //      的就是「一点播放，进度条直接到底」；
    //   ② 就算单位对了，用户要的也是从头听。
    // 所以整套 seek 机制删掉：任何一次起播都从 0 开始。
    // 播放请求的「代数」。每次点播放/试听都 +1，异步结果回来时对不上就整包丢弃。
    // 以前没有这个：连点两行，先发的请求后返回，界面歌名和声音就对不上了。
    playSeq: 0,
    // 静音。面板只有 380 宽，塞不下音量滑块 —— 只给一个键（按下去切静音）。
    muted: false,
    // 识别成功后 1 秒自动摊开歌词的那个定时器。以前句柄没保存，
    // 用户在这 1 秒内按 Esc 关掉歌词，它会自己又弹回来。
    autoLyricsTimer: 0,
    // 解析中把文案升级成「还在加载…」的定时器；换歌/换源就作废。
    loadHintTimer: 0,
    // 音源链接失效后自动顺延下一条的计数：{ key: '歌名|艺人', n }。
    // 按歌归零，同一首最多顺延 versionCount 次，避免整张清单都失效时打转。
    errSkip: null,
    downloadSeq: 0,
    listenSeq: 0,
    toast: '',
    toastTimer: 0,
    download: null,
    // 歌词浮层状态；null = 没打开。{ song, key, lines, loading, active }
    lyrics: null,
    // 下载页里正在试听的候选序号；和 view.player 共用同一个 <audio>，
    // 关掉面板后底部播放条会接着放，不打断。
    candPlaying: -1,
    // 网易云扫码登录浮层的状态；null = 没打开。
    // { key, url, qr, status, error } —— key 是这一张码在网易云那边的 id，
    // 轮询结果对不上就整包丢弃（用户中途点了「换个二维码」）。
    ncmLogin: null,
    // 列表检索：记录攒到一两百条之后，找一首刚才听到的歌只能靠眼睛扫。
    search: '',
    // 后端说「在听」时用的短周期看门狗计时器 id（0 = 没在跑）。
    listenWatch: 0,
    // 屏幕录制权限的真实结论：null = 还没问过系统（别猜、别显示「去授权」），
    // true/false = 上一次 /api/permission 的实测答案。
    permission: null,
    demo: DEMO,
    // 「清空记录」现在是两步：第一次只把按钮点成「确定清空？」，
    // 3 秒内没有第二次就自己退回。以前一下点中就清空全部历史，手滑就没了。
    confirmClear: false,
    confirmFold: false,
    foldTimer: 0,
    clearTimer: 0,
    // 「没听到声音」这类失败记录默认折叠成一行。真实历史里失败和成功基本
    // 1:1（26 条里 13 条是失败），不折叠的话第一页 20 行只有 8 首真歌，
    // 用户要找的东西被挤到第二页去。数据一条不删，只是折起来。
    showFailures: false,
  };

  const demoHistory = [
    ['Multiple Choice', '古冰心', 'netease', 0],
    ["C'est Magnifique", 'Peggy Lee', 'audd', 0],
    ["I'll Be There for You (Theme from Friends)", 'The Rembrandts', 'audd', 1],
    ['两个恰恰好', '旺福', 'netease', 1],
    ['Laissez-Moi Rêver', 'Miel De Montagne', 'acrcloud', 3],
    ['No One But You (Instrumental)', 'Ironik', 'netease', 6],
    ['冬热', '浪漫机率 / 汪川', 'netease', 6],
    ['Monica', '钟楚曦', 'netease', 9],
    ['Be with you', '…', 'audd', 12],
    ['Multiple Choice', '古冰心', 'netease', 16],
    ['两个恰恰好', '旺福', 'netease', 20],
    ['Monica', '钟楚曦', 'netease', 25],
  ].map(([title, artist, source, days], index) => ({
    id: `demo-${index}`,
    at: new Date(Date.now() - days * 86400000 - index * 3600000).toISOString(),
    songs: [{ title, artist, source, votes: index % 3 ? 3 : 1, confidence: index % 3 ? 'high' : 'low', artwork_url: '' }],
  }));
  window.miAutoListen = () => {
    if (!view.download && !view.listening) listen();
    return true;
  };

  if (DEMO) {
    view.state = { history: demoHistory, listening: false, captureReady: true, pythonReady: true, defaultDirectory: '/Users/papllion95/Downloads' };
  }

  // 后端卡住时 fetch 会一直挂着：以前下载页骨架屏能转一辈子，只能刷新逃生。
  // 现在每个请求都有硬超时，超时后按普通失败走同一条复位路径。
  const DEFAULT_TIMEOUT = 15000;
  async function api(path, body) {
    if (DEMO) return { ok: false, error: '演示模式' };
    // 下载/登录这类长任务后端自己会跑几十秒到五分钟，不能按普通请求掐。
    let timeout = DEFAULT_TIMEOUT;
    // 服务端下载有 10 分钟硬上限（大 FLAC + 慢网），客户端 3 分钟就先放弃的话，
    // 用户看到的是"下载超时"，而服务端其实还在写 —— 两边必须对齐。
    if (path === '/api/download') timeout = 600000;
    else if (path.indexOf('/api/netease/login') === 0) timeout = 320000;
  // 扫码走的是 WKWebView 桥接进程：803 之后它还要等账号态落库才回话，
  // 按 15 秒默认值掐会正好卡在「已经扫成功」的那一刻。
  else if (path === '/api/netease/qr/poll') timeout = 50000;
  else if (path === '/api/netease/qr/start') timeout = 30000;
    else if (path === '/api/preview' || path === '/api/lyrics' || path === '/api/search') timeout = 25000;
    // 识别本身就要跑满 LISTEN_SECONDS（15 秒，服务端还允许钳到 20 秒）。
    // 用 15 秒的默认超时去等一个必然 15 秒的活，稍慢一点本地就先放弃了：
    // 界面上报「本地服务没有响应」，后端其实还在识别，结果过一会儿自己
    // 并进历史 —— 用户下次刷新会莫名其妙多出一条记录。
    else if (path === '/api/listen') timeout = LISTEN_SECONDS * 1000 + 15000;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeout) : 0;
    let response;
    try {
      response = await fetch(path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-token': TOKEN, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined,
      });
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('本地服务没有响应（超时）');
      throw new Error('连不上本地服务');
    } finally {
      if (timer) clearTimeout(timer);
    }
    const payload = await response.json().catch(() => null);
    if (!payload) throw new Error('本地服务没有响应');
    return payload;
  }

  function pickState(payload) {
    if (!payload) return null;
    if (Array.isArray(payload.history)) return payload;
    if (payload.state && Array.isArray(payload.state.history)) return payload.state;
    return null;
  }

  function dayStart(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  function dayKey(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return String(dayStart(date));
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const diff = Math.round((dayStart(now) - dayStart(date)) / 86400000);
    if (diff <= 0) return `今天 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    if (diff === 1) return '昨天';
    if (diff < 7) return `${diff} 天前`;
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }

  function dayLabel(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '更早';
    const diff = Math.round((dayStart(new Date()) - dayStart(date)) / 86400000);
    if (diff <= 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff < 7) return `${diff} 天前`;
    if (date.getFullYear() === new Date().getFullYear()) return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** 当前检索词命中的行（按歌名/艺人/来源/日期都不区分大小写）。 */
  // rows() 每次渲染都会重算，把「总共几条 / 命中几条」留在这里给空态用。
  let lastSearchStat = { total: 0, hit: 0, query: '' };

  function matchesSearch(row) {
    const q = String(view.search || '').trim().toLowerCase();
    if (!q) return true;
    // 失败记录也要能搜到。以前这里对 !row.song 直接返回 false，于是搜
    // 「没有听到」或「网络」会被告知「没有匹配」—— 而这类记录明明占了一半。
    // 空态文案写的是「标题、艺人、专辑和来源都试过了」，那就得让它们真的能搜。
    if (!row.song) {
      const diag = row.diagnostics || {};
      const hay = [
        '没有听到声音', '采集时系统没有声音', '没有识别到结果',
        // 折叠行上真正显示给用户的那句「连续 N 次都没有采集到声音」也要能搜到。
        // 注意这里拿不到 failureCount —— 过滤发生在折叠之前，那一刻还没有
        // 「连续几次」这个概念。所以按词组匹配，而不是按最终文案匹配。
        '连续 次 都没有 采集 到声音',
        '失败 记录 无声',
        diag.protocolErrors ? '接口有变化' : '',
        diag.netErrors ? '连不上识别服务' : '',
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    }
    const hay = [row.song.title, row.song.artist, row.song.album, SOURCE_LABEL[row.song.source] || row.song.source]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  }

  function rows() {
    const history = (view.state && view.state.history) || [];
    const out = [];
    history.forEach((entry) => {
      // 1.9.0 之前的记录只存了 external_url，没有单独的 netease_id；这里补回来，
      // 老记录也能直接走网易云下载，不用重识别一遍。
      const songs = (entry.songs || []).map((song) => {
        if (!song || song.netease_id || !song.external_url) return song;
        const found = /[?&]id=(\d+)/.exec(String(song.external_url));
        return found ? { ...song, netease_id: found[1] } : song;
      });
      const meta = {
        tier: entry.tier, diagnostics: entry.diagnostics, day: dayKey(entry.at),
        // 后端会把窗口内同一首歌合并成一条并累加次数，列表要把这个次数显示出来，
        // 否则「识别了几次」这个信息就只存在于 json 里。
        repeat: entry.repeat || 1,
      };
      if (!songs.length) out.push({ key: entry.id, id: entry.id, at: entry.at, silent: Boolean(entry.silent), song: null, ...meta });
      else songs.forEach((song, index) => out.push({ key: `${entry.id}:${index}`, id: entry.id, at: entry.at, silent: false, song, ...meta }));
    });
    // 搜索命中数要单独记下来：列表为空有两种完全不同的原因 ——
    // 「一条记录都没有」和「有 26 条但都不匹配」，空态文案必须分开写。
    const all = out;
    const hit = all.filter(matchesSearch);
    lastSearchStat = { total: all.length, hit: hit.length, query: String(view.search || '').trim() };
    if (view.showFailures) return markDuplicates(hit);
    // 连续的「没听到声音」折成一行。真实历史里失败和成功基本 1:1
    // （26 条里 13 条失败），不折的话第一页 20 行只有 8 首真歌，
    // 想找的那首被挤到第二页去。一条数据都没删 —— 折起来的那行点一下
    // 就全部展开，时间线上的位置也还在。
    const folded = [];
    let run = null;
    for (const row of hit) {
      if (!row.song) {
        // 只在「同一天」内合并。跨天合并会把 5 个不同日期的失败记录压进
        // 一条，而这一行挂在第一个记录的日期分组下 —— 分组标题就会写成
        // 「今天 13 条」，而那 13 次里只有 1 次是今天的。
        if (run && run.day === row.day) {
          run.failureCount += 1;
          run.lastAt = row.at;
          run.dayCount = (run.dayCount || 1) + 1;
        } else {
          run = { ...row, failureCount: 1 };
          folded.push(run);
        }
      } else {
        run = null;
        folded.push(row);
      }
    }
    return markDuplicates(folded);
  }

  /**
   * 同一首歌常有好几个版本（原版 / A Capella / Live），标题和艺人一模一样，
   * 差别只在专辑名和 netease_id 里。真实历史里 8 条 Angel 就是这么并排躺着，
   * 用户看到两行完全相同的字，不知道该点哪一条。这里把「同标题同艺人出现
   * 不止一次」的行标出来，多显示一行专辑名做区分。
   */
  function markDuplicates(list) {
    const seen = new Map();
    for (const row of list) {
      if (!row.song) continue;
      const k = row.song.title + '|' + row.song.artist;
      seen.set(k, (seen.get(k) || 0) + 1);
    }
    for (const row of list) {
      if (!row.song) continue;
      const k = row.song.title + '|' + row.song.artist;
      const artist = String(row.song.artist || '').trim();
      const album = String(row.song.album || '').trim();
      const title = String(row.song.title || '').trim();
      if (!(seen.get(k) > 1) || !album) continue;
      // 专辑名常常就是「艺人名 + 后缀」（真实数据里是同名专辑的豪华版：
      // `Cathartic Fall | the Features`）。整串挂上去，截断后只剩和艺人名
      // 一模一样的前缀，两行还是分不出来。所以把和艺人重复的前缀剥掉，
      // 只留真正能区分的部分。
      let tag = album;
      if (artist && album.startsWith(artist)) {
        tag = album.slice(artist.length).replace(/^[\s|\-–—:/·]+/, '').trim();
      }
      // 三种情况下这个标签都是废话：等于艺人名（把艺人写两遍）、
      // 等于歌曲标题（「Angel · Angel」）、删完前缀之后什么都不剩。
      if (!tag || tag === artist || tag === title) continue;
      row.dupAlbum = tag;
    }
    return list;
  }

  // Window count per recognition tier — the vote denominator depends on how many windows
  // actually ran, so it can no longer be hardcoded to 4.
  // quick = 只跑了一个 4 秒窗口就命中（后端 recognize.mjs --quick），分母是 1。
  const TIERS = { quick: 1, a: 4, b: 7, c: 9, probe: 10 };
  const SOURCE_LABEL = { netease: '网易云', audd: 'AudD', acrcloud: 'ACRCloud' };
  const PLATFORM_LABEL = { netease: '网易云', kuwo: '酷我', wyy: '网易云' };

  function isSameSong(a, b) {
    return Boolean(a && b && a.title === b.title && a.artist === b.artist);
  }

  /** 元素相对 root 的盒子（cover.js 的坐标系统一用 root 原点）。 */
  function boxOf(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const b = root.getBoundingClientRect();
    return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
  }

  function rowHtml(row, index) {
    const song = row.song;
    const source = song ? (SOURCE_LABEL[song.source] || song.source || '网易云') : '';
    const total = TIERS[row.tier] || 4;
    const votes = song && song.votes ? `${song.votes}/${total}` : '';
    const title = row.silent ? '没有听到声音' : song ? song.title : '没有识别到结果';
    // 折叠行：连续 N 次都没听到声音，只占一行。点它展开全部（数据一条没删）。
    const foldedCount = !song && row.failureCount > 1 ? row.failureCount : 0;
    const detail = foldedCount
      ? '连续 ' + foldedCount + ' 次都没有采集到声音'
      : row.silent
        ? '采集时系统没有声音'
        : song
          ? (song.artist || '未知艺人')
          : row.diagnostics && row.diagnostics.protocolErrors
            ? '识别服务接口有变化，请稍后重试'
            : row.diagnostics && row.diagnostics.netErrors
              ? '连不上识别服务，检查网络后重试'
              : '换个时间段再试一次';
    const weak = Boolean(song && song.confidence === 'low' && votes);
    const cover = song && song.artwork_url ? ` style="background-image:url(&quot;${esc(song.artwork_url)}&quot;)"` : '';
    const playingThis = Boolean(song) && isSameSong(view.player, song) && view.playing;
    // 折叠行本身就是个按钮：点开就把这批失败记录全展开（再点一次折回去）。
    const act = song ? ` data-act="play" data-id="${esc(row.key)}"` : foldedCount ? ' data-act="unfold"' : '';
    // 同名同艺人的多个版本（原版 / A Capella / Live）在列表里长得一模一样，
    // 光看标题分不出该点哪一条 —— 补一行专辑名把它们区分开。
    const dupTag = row.dupAlbum ? `<span class="mi-sep">·</span><span class="mi-dup">${esc(row.dupAlbum)}</span>` : '';
    const badge = song && source ? `<span class="mi-sep">·</span><span class="mi-badge" data-src="${esc(song.source || '')}">${esc(source)}</span>` : '';
    const weakTag = weak ? `<span class="mi-sep">·</span><span class="mi-weak">${esc(votes)} 票</span>` : '';
    // 连着识别同一首歌会被后端合并成一条（见 service.js mergeIntoTop），
    // 次数就是「这首歌又被听到了一次」，比多堆 19 行同名记录有用得多。
    // 无声记录说「听到」不通，换「试了」。
    // 折叠行已经是「连续 N 次」了，再挂一个「试了 N 次」就是同一件事说两遍。
    const repeatTag = row.repeat > 1 && !foldedCount
      ? `<span class="mi-sep">·</span><span class="mi-rep">${song ? '听到' : '试了'} ${row.repeat} 次</span>`
      : '';
    // --i 给 motion.css 的入场错峰用；同一次重画里越靠下的行起跳越晚。
    // 入场动画挂在 .mi-row--in 上而不是 .mi-row：只有「列表里出现了新的行」
    // 才该播。以前挂在 .mi-row 上，于是删记录、开始识别、切页这类重画
    // 都会让剩下所有行从 opacity:0 重播一遍 —— 用户看到的就是整页跳一下。
    const order = Math.min(index || 0, 12);
    const enter = rowEnterSet && rowEnterSet.has(row.key) ? ' mi-row--in' : '';
    // 入场的同时给「这一轮真正新识别出来的那一条」加一道扫光。
    // 只给第一条：一次识别最多两条结果，两条都扫就成了整块闪白。
    const freshHit = enter && rowEnterSet && rowEnterSet.freshKey === row.key ? ' is-fresh' : '';
    // 有歌的行本身就是「试听这一版」按钮，键盘要能落上去、读屏要念得出是哪首。
    const a11y = song
      ? ' tabindex="0" role="button" aria-label="试听 ' + esc(title) + '，' + esc(detail) + '"'
      : foldedCount
        ? ' tabindex="0" role="button" aria-label="展开 ' + foldedCount + ' 条没有听到声音的记录"'
        : '';
    // 折叠行右侧给一个小箭头，暗示「这行能点开」。
    const foldHint = foldedCount
      ? `<span class="mi-ico mi-unfold" title="展开 ${foldedCount} 条记录">${ICON.chev(10)}</span>`
      : '';
    return `<div class="mi-row${song ? ' is-song' : ''}${foldedCount ? ' is-fold' : ''}${enter}${freshHit}" data-row="${esc(row.key)}"${act}${a11y} style="--i:${order}">
      <div class="mi-art${cover ? ' has-cover' : ''}${playingThis ? ' is-playing' : ''}"${cover}>${ICON.note(17)}<span class="mi-eq"><i></i><i></i><i></i></span></div>
      <div class="mi-txt"><div class="mi-song" title="${esc(title)}">${esc(title)}</div><div class="mi-artist"><span>${esc(detail)}</span>${dupTag}${badge}${weakTag}${repeatTag}</div></div>
      <div class="mi-side">
        <span class="mi-date">${esc(fmtDate(row.at))}</span>
        ${foldHint}
        <span class="mi-acts">
          ${song && hasLyrics(song) ? `<button class="mi-ico" data-act="lyrics" data-id="${esc(row.key)}" title="看歌词" aria-label="看 ${esc(title)} 的歌词">${ICON.lyrics(15)}</button>` : ''}
          ${song ? `<button class="mi-ico" data-act="download" data-id="${esc(row.key)}" title="下载这首歌" aria-label="下载 ${esc(title)}" data-tone="ok">${ICON.download(15)}</button>` : ''}
          ${foldedCount ? '' : `<button class="mi-ico" data-act="forget" data-id="${esc(row.id)}" data-key="${esc(row.key)}" title="从列表移除" aria-label="把 ${esc(title)} 从列表移除" data-tone="err">${ICON.trash(15)}</button>`}
        </span>
      </div>
    </div>`;
  }

  function footHtml(dl) {
    // The fuzzy-match hint lives in the sheet body only; repeating it in the footer
    // pushed the 下载 button onto a second row in the narrow 380px panel.
    return dl.done
      ? `<div class="mi-done">
           <span class="mi-done-txt" title="${esc(dl.done.path)}">${ICON.check(13)}<span>已保存 ${esc(baseName(dl.done.path))}</span></span>
           <button class="mi-ico" data-act="reveal" title="打开所在文件夹">${ICON.folder(16)}</button>
           <button class="mi-ico" data-act="close-sheet" title="完成">${ICON.check(16)}</button>
         </div>`
      : `<div class="mi-foot-wrap">
           ${formatSeg(dl)}
           <div class="mi-foot-main">
             <div class="mi-field">
               <input class="mi-input" id="mi-name" value="${esc(dl.name || '')}" spellcheck="false" title="${esc(targetPath(dl))}">
               <button class="mi-dir" data-act="pick-path" title="选择保存文件夹：${esc(dl.dir || '')}">${ICON.folder(12)}<em>${esc(dl.dir ? shortDir(dl.dir) : '选择文件夹')}</em>${ICON.chev(9)}</button>
             </div>
             <button class="mi-primary" data-act="do-download" ${dl.busy ? 'disabled' : ''}>${dl.busy ? '下载中…' : '下载'}</button>
           </div>
         </div>`;
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return '';
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(n / 1024))} KB`;
  }

  /** 下载页顶部那条「网易云」状态：解析中 / 就绪 / 失败 / 未登录。 */
  function ncmNotice(dl) {
    const nc = dl.netease;
    if (!nc) return '';
    if (nc.state === 'probing') {
      return `<div class="mi-ncm"><span class="mi-ncm-dot"></span><span class="mi-ncm-t">网易云 · 正在解析无损直链…</span></div>`;
    }
    if (nc.state === 'ready') {
      // matched = 不是识别接口给的 id，而是按歌名+艺人回查找到的版本。
      // 必须说出来：用户可能听出「这不是我放的那一版」。
      const tag = nc.matched ? ' · 按歌名匹配' : '';
      return `<div class="mi-ncm" data-tone="ok">${ICON.cloud(12)}<span class="mi-ncm-t">网易云 · ${nc.type === 'flac' ? '无损音源已就绪' : '320k 音源已就绪'}${nc.size ? ' · ' + esc(fmtSize(nc.size)) : ''}${tag}</span></div>`;
    }
    if (nc.state === 'fail') {
      return `<div class="mi-ncm" data-tone="warn">${ICON.cloud(12)}<span class="mi-ncm-t" title="${esc(nc.note || '')}">网易云：${esc(nc.note || '解析失败')}</span></div>`;
    }
    // 只有「确实缺登录态」才给登录按钮。这首歌本来就没有网易云音源时
    // 甩一个「登录」按钮出去，用户点完发现还是下不了。
    const login = nc.loginable === false ? '' : '<button data-act="ncm-login">登录</button>';
    return `<div class="mi-ncm" data-tone="off">${ICON.cloud(12)}<span class="mi-ncm-t">${esc(nc.note || '这首歌没有网易云音源')}</span>${login}</div>`;
  }

  /** 秒 → 4:48；拿不到时长就留空，不要显示 0:00。 */
  function fmtDur(seconds) {
    const total = Math.round(Number(seconds) || 0);
    if (!total) return '';
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  /** 把 bps（网易云 851602）和 kbps（聚合站 1411）统一成 kbps。 */
  function asKbps(bitrate) {
    const raw = Math.round(Number(bitrate) || 0);
    return raw > 10000 ? Math.round(raw / 1000) : raw;
  }

  /**
   * 格式选择放在底部：格式是「你选中那个版本」的属性，不是每个候选各自的属性，
   * 所以只出现一次、出现在下载按钮旁边。每行挂 chip 会被 380px 挤成省略号。
   */
  function formatSeg(dl) {
    const match = (dl.matches || [])[dl.index];
    const all = (match && match.formats) || [];
    const flac = all.find((entry) => entry.format === 'flac');
    const mp3 = all.filter((entry) => entry.format === 'mp3').sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
    const options = [flac, mp3].filter(Boolean);
    // 只有一个可选格式时没有「选」这回事，不占那一行高度。
    if (options.length < 2) return '';
    const chips = options.map((entry) => {
      const kbps = asKbps(entry.bitrate);
      const size = fmtSize(entry.size);
      const on = entry.format === dl.format ? 1 : 0;
      const label = entry.format === 'flac' ? 'FLAC' : 'MP3';
      return `<button data-act="quality" data-format="${esc(entry.format)}" data-bitrate="${esc(entry.bitrate)}" data-on="${on}">${label} ${kbps}k${size ? `<b>${esc(size)}</b>` : ''}</button>`;
    }).join('');
    // 选中态是一块真的会滑动的 thumb，位置由 syncSeg() 用 spring 驱动
    return `<div class="mi-seg"><span class="mi-seg-thumb"></span>${chips}</div>`;
  }

  function candRow(match, index, dl) {
    const cover = match.cover ? ` style="background-image:url(&quot;${esc(match.cover)}&quot;)"` : '';
    const isNcm = match.kind === 'netease';
    const sub = isNcm
      ? [match.artist, '网易云原曲'].filter(Boolean).join(' · ')
      : [match.artist, match.album, PLATFORM_LABEL[match.platform] || '第三方'].filter(Boolean).join(' · ');
    const playingThis = view.candPlaying === index && view.playing;
    return `<div class="mi-cand" data-on="${index === dl.index ? 1 : 0}" data-act="cand" data-index="${index}" tabindex="0" role="option" aria-selected="${index === dl.index ? 'true' : 'false'}">
      <span class="mi-radio" aria-hidden="true">${index === dl.index ? '✓' : ''}</span>
      <span class="mi-cand-art${isNcm ? ' is-ncm' : ''}"${cover}></span>
      <span class="mi-cand-txt"><div class="mi-cand-name">${esc(match.title)}${isNcm ? '<span class="mi-tag">官方</span>' : ''}</div><div class="mi-cand-sub">${esc(sub)}</div></span>
      <span class="mi-cand-dur">${esc(fmtDur(match.duration))}</span>
      <button class="mi-pb${playingThis ? ' is-on' : ''}" data-act="cand-play" data-index="${index}" title="${playingThis ? '暂停试听' : '试听这一版'}" aria-label="${playingThis ? '暂停试听' : '试听这一版'} ${esc(match.title)}">${playingThis ? ICON.pause(11) : ICON.play(11)}</button>
    </div>`;
  }

  /** 本次重画里「应该播放入场动画」的行 key 集合（null = 一行都不播）。
   *  只有真正新出现的行才播 —— 删除、开始/结束识别、切页这类重画不该让
   *  已经在屏幕上的行从 opacity:0 重来一遍。 */
  let rowEnterSet = null;

  /** 上一次重画时列表里有哪些行（key 的有序集合）。只有不在里面的行才播入场。 */
  let prevRowKeys = null;

  // ---------- 下载页（浮层）----------------------------------------------
  // 面板只构建一次，之后只更新内容：进出场、拖拽中途被反向，都不需要重画 DOM。
  let sheetScrim = null;
  let sheetEl = null;
  let sheetSig = '';
  let sheetClosing = false;
  // 扫码登录浮层：节点、状态指纹（避免每次 render 都重建二维码）、轮询句柄。
  let ncmQrEl = null;
  let ncmQrCodeSig = '';
  let ncmQrTimer = 0;

  function buildSheet() {
    const scrim = document.createElement('div');
    scrim.className = 'mi-scrim';
    scrim.dataset.act = 'scrim';
    const sheet = document.createElement('div');
    sheet.className = 'mi-sheet';
    sheet.dataset.sheet = '';
    sheet.innerHTML =
      '<div class="mi-sheet-head" data-grab>' +
        // 2.0.1：把手（.mi-grab）去掉，关闭改成右上角 X —— 和歌词浮层一致。
        // head 仍然带 data-grab，所以往下拖一样能甩关；X 才是能看见的出口。
        '<div class="mi-art" data-art>' + ICON.note(16) + '</div>' +
        '<div class="mi-txt"><div class="mi-song" data-song></div><div class="mi-artist"><span data-sub></span></div></div>' +
        '<button class="mi-ico mi-sheet-x" data-act="close-sheet" title="关闭">' + ICON.close(13) + '</button>' +
      '</div>' +
      '<div class="mi-ncm-slot" data-slot></div>' +
      '<div class="mi-sheet-body" data-body></div>' +
      '<div class="mi-sheet-foot" data-foot></div>';
    scrim.appendChild(sheet);
    return scrim;
  }

  function sheetBodyHtml(dl) {
    // 以前这里只有一句「正在检索音源…」，等聚合站应答的那几秒整块是空的。
    // 骨架屏先占住结构，用户能看出「这里马上会出一列候选」。
    if (dl.loading) {
      let rows = '';
      for (let i = 0; i < 4; i += 1) {
        rows += '<div class="mi-skel-row"><span class="mi-skel-art"></span><span class="mi-skel-lines">' +
          '<span class="mi-skel-l"></span><span class="mi-skel-l is-short"></span></span></div>';
      }
      return '<div class="mi-skel" aria-hidden="true">' + rows + '</div>' +
        '<div class="mi-skel-note">正在检索音源…</div>';
    }
    if (dl.failed) {
      // 下载失败以前只 flash 一句 2 秒就消失的 toast，浮层里什么都不留 ——
      // 网断了再回来只能重新走一遍「下载」入口。这里给一条能直接重试的路。
      return '<div class="mi-blank"><div class="mi-blank-t">' + esc(dl.failed) + '</div>' +
        '<button class="mi-retry" data-act="do-download">重试一次</button></div>';
    }
    if (dl.error) return '<div class="mi-blank"><div class="mi-blank-t">' + esc(dl.error) + '</div></div>';
    const list = dl.matches || [];
    const body = list.slice(0, 9).map((match, index) => candRow(match, index, dl)).join('');
    const fuzzy = list[0] && list[0].kind !== 'netease' && list[0].score < 100
      ? '<div class="mi-hint">没有完全一致的曲目，下面是最接近的结果，请自己确认。</div>' : '';
    // role=listbox 让读屏把这一列念成「可选版本」，并配上 aria-selected。
    return '<div class="mi-sheet-list" role="listbox" aria-label="可下载的版本">' +
      '<div class="mi-sechead">找到 ' + (body ? list.length : 0) + ' 个版本</div>' + body + fuzzy + '</div>';
  }

  /** 决定「哪些内容变了要重画」的签名。
   *  试听/播放态刻意不算进来：它们只影响候选行右侧那颗小圆钮，就地改就够了。
   *  以前把 view.candPlaying / view.playing 也算进签名，于是每点一次试听
   *  整个 sheet body 重建、所有 .mi-cand 的入场动画重播 —— 整页弹一下。 */
  function sheetSigOf(dl) {
    return [
      dl.loading ? 1 : 0,
      dl.error || '',
      dl.failed || '',
      (dl.matches || []).length,
      dl.index,
      dl.format,
      dl.busy ? 1 : 0,
      dl.done ? 1 : 0,
    ].join('|');
  }

  /** 只同步候选行右侧那颗试听钮，不动 DOM 结构（不重播入场动画）。 */
  function patchCandPlay() {
    if (!sheetEl) return;
    sheetEl.querySelectorAll('.mi-cand').forEach((el) => {
      const on = Number(el.dataset.index) === view.candPlaying && view.playing;
      const btn = el.querySelector('.mi-pb');
      if (!btn) return;
      btn.classList.toggle('is-on', on);
      btn.title = on ? '暂停试听' : '试听这一版';
      btn.innerHTML = on ? ICON.pause(11) : ICON.play(11);
    });
  }

  function fillSheet(dl) {
    if (!sheetEl) return;
    const art = sheetEl.querySelector('[data-art]');
    if (art) {
      const cover = (dl.song && dl.song.artwork_url) || '';
      art.classList.toggle('has-cover', Boolean(cover));
      art.style.backgroundImage = cover ? 'url("' + cover + '")' : '';
      art.innerHTML = cover ? '' : ICON.note(16);
    }
    const song = sheetEl.querySelector('[data-song]');
    if (song) song.textContent = (dl.song && dl.song.title) || '';
    const sub = sheetEl.querySelector('[data-sub]');
    if (sub) sub.textContent = [(dl.song && dl.song.artist) || '', '下载'].filter(Boolean).join(' · ');

    const slot = sheetEl.querySelector('[data-slot]');
    if (slot) slot.innerHTML = ncmNotice(dl);

    const sig = sheetSigOf(dl);
    if (sig !== sheetSig) {
      sheetSig = sig;
      const body = sheetEl.querySelector('[data-body]');
      if (body) body.innerHTML = sheetBodyHtml(dl);
      const foot = sheetEl.querySelector('[data-foot]');
      if (foot) foot.innerHTML = footHtml(dl);
    }
    patchCandPlay();
    // 输入框是用户正在打字的控件：只有不在焦点时才回写，否则光标会跳。
    const input = sheetEl.querySelector('#mi-name');
    if (input) {
      if (document.activeElement !== input && input.value !== (dl.name || '')) input.value = dl.name || '';
      input.title = targetPath(dl);
    }
    syncSegThumb();
  }

  function syncSegThumb() {
    if (!sheetEl) return;
    const seg = sheetEl.querySelector('.mi-seg');
    const thumb = seg && seg.querySelector('.mi-seg-thumb');
    if (!seg || !thumb) return;
    const on = seg.querySelector('button[data-on="1"]');
    if (!on) return;
    const x = on.offsetLeft - seg.clientLeft;
    thumb.style.setProperty('--sw', px(on.offsetWidth));
    if (!thumb.dataset.ready) {
      // 第一次对齐不做动画：面板才刚长出来，滑动 thumb 会显得很跳。
      thumb.dataset.ready = '1';
      thumb.style.setProperty('--sx', px(x));
      return;
    }
    animateVar(thumb, '--sx', varOf(thumb, '--sx', 0), x, { response: 0.3, dampingRatio: 0.9, format: px });
  }

  function renderSheet(entering) {
    const dl = view.download;
    if (!dl) {
      if (sheetScrim && !sheetClosing) {
        const scrim = sheetScrim;
        const velocity = scrim.__v || 0;
        sheetScrim = null;
        sheetEl = null;
        sheetSig = '';
        sheetClosing = true;
        scrim.dataset.closing = '1';
        scrim.style.pointerEvents = 'none';
        // 甩出去的速度交接给弹簧：甩得越快，收得越干净
        dematerialize(scrim, () => {
          scrim.remove();
          sheetClosing = false;
        }, { velocity, response: 0.26 });
      }
      return;
    }
    if (!sheetScrim) {
      sheetClosing = false;
      sheetScrim = buildSheet();
      sheetEl = sheetScrim.querySelector('.mi-sheet');
      sheetSig = '';
      overlay.appendChild(sheetScrim);
      fillSheet(dl);
      materialize(sheetScrim, { response: 0.42, dampingRatio: 0.94 });
      wireSheetDrag();
      return;
    }
    fillSheet(dl);
  }

  /** 关闭下载页；velocity < 0 表示用户向下甩。 */
  function closeSheet(velocity) {
    if (!view.download) return;
    // 关页也要吃掉下载令牌：/api/download 可能还要跑几分钟，它回来时
    // 会写 view.download = {...} 把结果塞回去 —— 那样用户关掉的下载页
    // 会自己重新弹出来。让那次续体知道「这一页已经不在了」。
    view.downloadSeq += 1;
    // 下载页里的「试听这一版」是独立于播放条的预览：面板一关就该停，
    // 否则关掉面板后歌声还在，界面上却找不到任何能停它的控件。
    if (view.candPlaying >= 0) {
      view.candPlaying = -1;
      if (view.playing) stopPlayer();
    }
    if (sheetScrim && velocity) sheetScrim.__v = velocity;
    view.download = null;
    view.candPlaying = -1;
    renderSheet();
  }

  /** 下拉关闭：1:1 跟手 + 松手后按投影落点决定回弹还是关掉。 */
  function wireSheetDrag() {
    if (!sheetScrim) return;
    const head = sheetScrim.querySelector('[data-grab]');
    if (!head) return;
    let dragging = false;
    let startY = 0;
    let startX = 0;
    let sideways = false;
    let offset = 0;
    const track = MM.tracker();
    const limit = 160;

    const settle = (dy, velocity, done) => {
      animateVar(sheetScrim.querySelector('.mi-sheet'), '--dy', dy, 0, {
        velocity,
        response: 0.32,
        dampingRatio: 0.86,
        format: px,
        onComplete: done,
      });
    };

    head.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || view.download == null || view.download.busy) return;
      // 按钮区不进入拖拽：setPointerCapture 会把随后的 click 重定向到 head，
      // 关闭按钮 / 抓取把手上的按钮就再也收不到自己的点击了。
      // 只有 head 内部的按钮才算数 —— 外层 .mi-scrim 也带 data-act="scrim"，
      // 用 closest 不加范围会把整个标题栏都算成按钮，下拉关闭直接失效。
      const hit = event.target.closest('button, [data-act]');
      if (hit && head.contains(hit)) return;
      dragging = true;
      startY = event.clientY;
      startX = event.clientX;
      offset = 0;
      sideways = false;
      track.reset();
      track.push(event.clientX, event.clientY);
      try { head.setPointerCapture(event.pointerId); } catch {}
      sheetEl.classList.add('is-dragging');
      event.preventDefault();
    });

    head.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      // 横向拖不是这个手势：以前不管往哪儿拖都只认纵向位移，左右划一下
      // 面板纹丝不动，手感像卡死。横向明显大于纵向时直接放弃接管。
      if (!sideways && Math.abs(event.clientX - startX) > 12 && Math.abs(event.clientX - startX) > Math.abs(event.clientY - startY) * 1.6) {
        sideways = true;
        dragging = false;
        sheetEl.classList.remove('is-dragging');
        return;
      }
      const raw = event.clientY - startY;
      track.push(event.clientX, event.clientY);
      // 只允许往下拖；往上给橡皮筋阻力，绝不死住
      offset = raw < 0 ? MM.rubberband(raw, limit, 0.4) : raw;
      sheetScrim.querySelector('.mi-sheet').style.setProperty('--dy', px(offset));
    });

    const end = (event) => {
      if (!dragging) return;
      dragging = false;
      sheetEl.classList.remove('is-dragging');
      const v = track.velocity().vy;
      // 2.0.1：把手没了，head 上的轻点不再等于关闭（关闭只有右上角 X）。
      // 剩下的规则只有一条：往下甩得够狠就关，否则回弹。
      // 投影落点超过阈值才关闭，否则回弹；两者都从当前偏移起算
      const projected = offset + MM.project(v, 0.998);
      if (projected > 86 || v > 620) {
        closeSheet(Math.min(v, 1600));
        return;
      }
      settle(offset, v);
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  }

  // ---------- 底部播放条 ---------------------------------------------------
  let playerEl = null;

  /* v7 播放条。三段式（Apple Music 的 mini player 结构）：
       ① .mi-p-top    封面 / 歌名·艺人 / 下载·关闭
       ② .mi-p-seek   当前时间 · 轨道 · 总时长   ← 时间是「进度条的读数」，贴在轨道两端
       ③ .mi-p-trans  循环 / 上一首 / 播放 / 下一首 / ±15 秒（只在摊开歌词时出现）
     为什么把时间从右下角挪到轨道两端：原来只有一个右上角的时间戳，用户根本不知道
     总时长；而且时间在轨道下方单独一行，读起来像「另一块 UI」。贴在轨道两端之后，
     时间和轨道是一个整体，视觉上也更像正经播放器而不是浏览器默认控件。 */
  function buildPlayer() {
    const el = document.createElement('div');
    el.className = 'mi-player';
    // 迷你条只放「现在在听什么 + 最常用的三个动作」，其余（循环、快进快退、下载）
    // 都在摊开后的歌词面板里。2.0.1 把下载和关闭挤在同一行、进度条吊在最下沿，
    // 观感就是「浏览器自带 audio 控件」—— 这次按 Apple Music 迷你条重排成两行。
    el.innerHTML =
      '<div class="mi-p-top">' +
        // 封面与歌名是「打开歌词」的入口：正在放哪首，就摊开哪首的词。
        '<div class="mi-art" data-art data-act="lyrics-open" title="看歌词">' + ICON.note(15) + '</div>' +
        '<div class="mi-player-txt" data-act="lyrics-open" title="看歌词"><div class="mi-player-title" data-title></div><div class="mi-player-sub" data-sub></div></div>' +
        '<div class="mi-p-acts">' +
          // 上一首/下一首 = 换「这首歌的另一个音源」（不是换歌，也不是换版本号）：
          // 0 号是网易云原曲，后面依次是聚合站上的其它录音。用户听到不对按一下，
          // 换的是"从哪儿放的"，不是"跳到列表里另一首"。
          '<button class="mi-p-side" data-act="prev-song" title="上一个音源" aria-label="上一个音源">' + ICON.skipPrev(15) + '</button>' +
          '<button class="mi-p-play" data-act="toggle-play" data-toggle title="播放" aria-label="播放">' + ICON.play(18) + '</button>' +
          '<button class="mi-p-side" data-act="next-song" title="下一个音源" aria-label="下一个音源">' + ICON.skipNext(15) + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="mi-p-seek">' +
        '<span class="mi-p-time" data-cur>0:00</span>' +
        // 进度条当 slider：键盘方向键可拖，读屏能念出当前时间。
        '<div class="mi-track" data-act="seek" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i><span class="mi-knob"></span></div>' +
        '<span class="mi-p-time" data-dur>--:--</span>' +
      '</div>';
    return el;
  }

  /** 音源的名字。副标题里要回答「现在是从哪儿放的」——
   *  用户按上一首/下一首换的就是这个东西，不写出来等于按了没反馈。 */
  function sourceLabel(src) {
    if (src === 'netease') return '网易云原曲';
    if (src === 'kuwo') return '酷我音源';
    if (src === 'wyy') return '网易云第三方';
    return '';
  }

  function fillPlayer(p) {
    if (!playerEl) return;
    const art = playerEl.querySelector('[data-art]');
    if (art) {
      art.classList.toggle('has-cover', Boolean(p.cover));
      art.style.backgroundImage = p.cover ? 'url("' + p.cover + '")' : '';
      art.innerHTML = p.cover ? '' : ICON.note(15);
    }
    const title = playerEl.querySelector('[data-title]');
    if (title) title.textContent = p.title || '';
    const sub = playerEl.querySelector('[data-sub]');
    if (sub) {
      // 副标题要回答「现在听的是哪一条音源」。换源时它必须跟着变，
      // 否则用户按了下一首、听到的是别人翻唱，却看不出发生了什么。
      const total = Number(p.versionCount) || 0;
      const idx = Number(p.versionIndex) || 0;
      // 「音源 1/2」比「第 1/2 个音源」短 4 个字：这一行还要塞下艺人和来源，
      // 以前拼满就截断，用户最后看到的是「试听版本…」，最该读的那半句反而没了。
      const ver = total > 1 ? '音源 ' + (idx + 1) + '/' + total : '';
      const srcName = sourceLabel(p.source);
      // 这一行只有 ~190px（380 面板减封面、三个键、内边距），大约 18 个汉字。
      // 以前是「艺人 · 第 X/Y 个音源 · 来源 · 提示」四段拼满，一截断最先没的
      // 恰恰是「来源」—— 而用户按上一个/下一个音源时唯一想知道的就是它。
      // 现在：知道来源就只写「来源 · 音源 X/Y（· 提示）」，艺人退到 title 里
      // 悬停可见；不知道来源（还没解析出来）才回到「艺人 · 音源 X/Y」。
      // 「系统拦了自动播放」也要写在这一行里：toast 三秒就没了，用户回头看
      // 播放条只见到一个三角键，不知道自己该做什么。
      const blocked = !p.loading && p.blocked && !view.playing;
      // 序号放在最前面：「音源 2/5 · 酷我音源」。上一首/下一首换的就是这个
      // 序号，它必须是这一行里第一个被读到的东西 —— 排在来源后面时，
      // 长一点的来源名一截断，用户就只剩一个「酷我…」看不出换到第几条。
      // 「网易云没有这首」只在已登录时才说：没登录的人每条都会看到这四个字，
      // 会以为每首歌都没正版，其实是自己没登号。
      const ncmIn = Boolean(view.state && view.state.netease && view.state.netease.loggedIn);
      const hint = blocked ? '点播放开始'
        : (p.mismatch ? '试听版不同' : (p.noSource && ncmIn ? '网易云无此曲' : ''));
      const parts = p.loading
        ? [p.loadHint || '正在获取音源…']
        : [ver, srcName || p.artist, hint].filter(Boolean);
      sub.textContent = parts.join(' · ');
      sub.title = [p.artist, p.note].filter(Boolean).join(' · ');
    }
    // 解析中的三种可见反馈：扫光（歌名占位）、转圈（播放键）、逐字文案。
    // 光有一行灰字的话，用户面对 2 秒的静音只会以为软件卡死了。
    playerEl.classList.toggle('is-loading', Boolean(p.loading));
    const toggle = playerEl.querySelector('[data-toggle]');
    if (toggle) {
      if (p.loading) {
        toggle.innerHTML = '<span class="mi-p-spin"></span>';
        toggle.title = '正在获取音源';
        toggle.setAttribute('aria-label', '正在获取音源');
      } else {
        toggle.innerHTML = view.playing ? ICON.pause(18) : ICON.play(18);
        toggle.title = view.playing ? '暂停' : '播放';
        toggle.setAttribute('aria-label', view.playing ? '暂停' : '播放');
      }
    }
    // 上一首/下一首 = 换音源，禁用条件也跟着改成「只有 1 条音源」。
    // 还不知道总数（首次解析中）时不禁用：那正是用户最想点的时候。
    const totalNow = Number(p.versionCount) || 0;
    const dead = !p.loading && totalNow === 1;
    const prevBtn = playerEl.querySelector('[data-act="prev-song"]');
    const nextBtn = playerEl.querySelector('[data-act="next-song"]');
    if (prevBtn) prevBtn.disabled = dead;
    if (nextBtn) nextBtn.disabled = dead;
    // 把播放条真实高度交给 CSS —— 歌词浮层靠它贴住播放条上缘
    root.style.setProperty('--player-h', (playerEl.offsetHeight + 10) + 'px');
    const cur = playerEl.querySelector('[data-cur]');
    if (cur) cur.textContent = mmss(audio.currentTime || 0);
    paintProgress(view.progress);
  }

  function renderPlayer() {
    const p = view.player;
    if (!p) {
      if (playerEl) {
        const el = playerEl;
        playerEl = null;
        el.style.pointerEvents = 'none';
        // velocity 的单位是「--mt 每秒」，不是像素。--mt 只有 0..1，
        // 传 -900 等于要求它在一毫秒内走完 9 倍行程 —— 弹簧当场冲到 -8，
        // 后面全靠回弹把元素拽回来，所以关闭动画前半段看起来是"先弹出去再收回"。
        dematerialize(el, () => el.remove(), { velocity: -2.4, response: 0.3 });
      }
      return;
    }
    if (!playerEl) {
      playerEl = buildPlayer();
      overlay.appendChild(playerEl);
      fillPlayer(p);
      materialize(playerEl, { response: 0.46, dampingRatio: 0.84 });
      return;
    }
    fillPlayer(p);
  }

  // ---------- 歌词面板（半屏浮层，2.0 B 版设计稿） --------------------------
  // 只对能拿到网易云 id 的歌开放：识别结果本来就带 netease_id，
  // 老记录从 external_url 反解，实在没有就让后端按歌名+艺人回查一次。
  // 拿不到歌词就把这首歌记进 noLyrics，入口直接从行里消失 —— 不给用户
  // 一个点了没反应的按钮。
  let lyrEl = null;
  let lyrBody = null;
  let lyrLines = null;
  let lyrSig = '';
  /* 手动滚动状态。
     userOffset = 用户在自动位置上额外拖开了多少像素（往下拖是正）。
     followTimer = 松手后多久回到跟随；拖动中每次 move 都重置它。
     为什么不用滚动容器：词区靠 transform 平移、由 audio clock 驱动，
     一旦换成 overflow:scroll，浏览器自己的滚动锚定会和每句一次的 transform
     打架（这就是 2.0.1「歌词一跳一跳」的真正来源）。所以手动滚动也只是
     "在自动位移上叠一个偏移量"，两条逻辑不抢同一个坐标。 */
  const lyrDrag = { active: false, armed: false, pointerId: -1, startY: 0, base: 0, offset: 0, timer: 0, moved: false, runner: null };
  // 自动居中算出来的位移。手动偏移是叠在它上面的，两者互不覆盖。
  let lyrAutoY = 0;
  const lyrCache = new Map();
  const noLyrics = new Set();
  // 前几行是「作词/作曲/编曲」这类署名，不是歌词正文，渲染时剔掉。
  const LYR_META = /^\s*(作词|作曲|作詞|編曲|编曲|混音|制作|制作人|發行|发行|出品|录音|錄音|母带|母帶|监制|監製|吉他|钢琴|鋼琴|弦乐|弦樂|和声|和聲|OP|SP|词|詞|曲)\s*[:：]/;

  function songKey(song) {
    return song ? ((song.netease_id || '') + '|' + (song.title || '') + '|' + (song.artist || '')) : '';
  }

  /** 歌词入口对所有歌都开（纯音乐、拿不到词的也开）。
   *
   *  以前拿不到词就把这首歌记进 noLyrics、入口直接从行里消失 —— 用户看到的
   *  是「这首歌没有歌词按钮」，而不是「这首歌没有歌词」。纯音乐、冷门曲、
   *  歌词服务临时抽风，在界面上长得一模一样。现在入口常驻：点开、面板里
   *  老实写「这首歌没有歌词」，并且带一个「重试」，网络好了一下就能拿到。 */
  function hasLyrics(song) {
    return Boolean(song);
  }

  function mmss(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  function buildLyrics() {
    const el = document.createElement('div');
    el.className = 'mi-lyr-scrim';
    el.dataset.act = 'lyrics-scrim';
    el.innerHTML =
      '<div class="mi-lyr">' +
        // 大面积取色背景：把当前封面糊成一片，给整块面板定色调。
        // 不做 backdrop-filter —— 那会和 .mi-lyr 自己那层叠成双层采样、发灰。
        '<div class="mi-lyr-bg" data-lyr-bg></div>' +
        // 2.0.1：去掉顶部把手，关闭只靠右上角 X（和下载页一致）。
        '<div class="mi-lyr-hd">' +
          '<div class="mi-art" data-art>' + ICON.note(15) + '</div>' +
          '<div class="mi-lyr-tx"><div class="mi-lyr-n" data-name></div><div class="mi-lyr-s" data-sub></div></div>' +
          '<button class="mi-ico mi-p-mode is-off" data-act="mute" title="静音" aria-label="静音">' + ICON.volume(14) + '</button>' +
          '<button class="mi-ico" data-act="dl-lyrics" title="下载这一版" aria-label="下载这一版">' + ICON.download(15) + '</button>' +
          '<button class="mi-ico" data-act="lyrics-close" title="关闭歌词" aria-label="关闭歌词">' + ICON.close(13) + '</button>' +
        '</div>' +
        // 歌词区不再是滚动容器：整个行容器用 transform 平移，由 audio clock 驱动。
        // 好处是首行/末行也能真正停在正中（滚动容器会被 scrollTop 的 0 与上限夹住）。
        '<div class="mi-lyr-body" data-lyr-body><div class="mi-lyr-lines" data-lyr-lines></div></div>' +
        '<div class="mi-lyr-foot">' +
          '<div class="mi-p-seek">' +
            '<span class="mi-p-time" data-cur>0:00</span>' +
            '<div class="mi-track" data-act="seek" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i><span class="mi-knob"></span></div>' +
            '<span class="mi-p-time" data-dur>--:--</span>' +
          '</div>' +
          '<div class="mi-p-trans">' +
            '<button class="mi-p-side" data-act="back15" title="后退 15 秒" aria-label="后退 15 秒">' + ICON.back15(17) + '</button>' +
            '<button class="mi-p-side" data-act="prev-song" title="上一个音源" aria-label="上一个音源">' + ICON.skipPrev(16) + '</button>' +
            '<button class="mi-p-play" data-act="toggle-play" data-toggle title="播放" aria-label="播放">' + ICON.play(20) + '</button>' +
            '<button class="mi-p-side" data-act="next-song" title="下一个音源" aria-label="下一个音源">' + ICON.skipNext(16) + '</button>' +
            '<button class="mi-p-side" data-act="fwd15" title="快进 15 秒" aria-label="快进 15 秒">' + ICON.fwd15(17) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    return el;
  }

  /** 循环键的三态外观：关（灰）/ 列表（亮）/ 单曲（亮 + 角标 1）。 */
  /** 静音键：图标与 aria 一起换。audio.muted 是唯一真相，不另存音量值。 */
  function syncMuteBtn() {
    if (!lyrEl) return;
    const btn = lyrEl.querySelector('[data-act="mute"]');
    if (!btn) return;
    const on = Boolean(view.muted);
    btn.innerHTML = on ? ICON.mute(14) : ICON.volume(14);
    const label = on ? '取消静音' : '静音';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.classList.toggle('is-off', !on);
    btn.classList.toggle('is-on', on);
  }

  function fillLyrics() {
    if (!lyrEl || !view.lyrics) return;
    // 有播放条时浮层要升到它上面；刚识别完自动摊开、还没试听时贴底。
    const ly = view.lyrics;
    // 版本指示要跟着 view.player 走：换版本时歌词内容没变（key/行数/匹配都一样），
    // 但副标题里的「第 X/Y 版」和 prev/next 禁用态必须刷新。把版本号一并
    // 塞进指纹，否则 fillLyrics 的早期返回会跳过版本那几行更新。
    const pp = view.player;
    const sig = [ly.key, ly.loading ? 1 : 0, (ly.lines || []).length, ly.error || '', ly.reason || '', ly.matched ? ly.matched.title : '', (pp ? pp.versionIndex + '/' + pp.versionCount : ''), (pp && pp.loading) ? 1 : 0].join('~');
    const art = lyrEl.querySelector('[data-art]');
    if (art) {
      art.classList.toggle('has-cover', Boolean(ly.cover));
      art.style.backgroundImage = ly.cover ? 'url("' + ly.cover + '")' : '';
      art.innerHTML = ly.cover ? '' : ICON.note(15);
    }
    const name = lyrEl.querySelector('[data-name]');
    if (name) name.textContent = ly.title || '';
    const sub = lyrEl.querySelector('[data-sub]');
    if (sub) {
      // 副标题要说实话。三种来源的可信度完全不同：
      //  · 原唱曲目（via=artist）—— 按艺人曲库点名的，就是这首歌本身；
      //  · 同名同人（via=search，非 cover）—— 搜索里的同名条目，基本可信；
      //  · 翻唱声明（cover=true）—— 挂的是别人的翻唱条目，词通常对，但也可能
      //    是改编版；以前这里一律写「网易云歌词」，用户看到歌名对得上就信了。
      let via = '网易云歌词';
      const m = ly.matched;
      if (m) {
        const who = [m.title, m.artist].filter(Boolean).join(' / ');
        if (m.cover) via = '网易云歌词 · 翻唱条目（' + who + '）';
        else if (m.via === 'artist') via = '网易云歌词 · 原唱';
        else via = '网易云歌词 · 按 ' + who + ' 匹配';
      }
      // 音源指示：歌词面板里的上一个/下一个音源就是换源，不写「第 X/Y 个」
      // 用户按了半天不知道切到哪一条了。播放条（fillPlayer）已经写，这里
      // 同步一份，并把只有 1 条音源时的 prev/next 禁掉。
      const totalNow = Number(pp && pp.versionCount) || 0;
      const idxNow = Number(pp && pp.versionIndex) || 0;
      const ver = totalNow > 1 ? '音源 ' + (idxNow + 1) + '/' + totalNow : '';
      const srcName = pp && !pp.loading ? sourceLabel(pp.source) : '';
      const prevBtn = lyrEl.querySelector('[data-act="prev-song"]');
      const nextBtn = lyrEl.querySelector('[data-act="next-song"]');
      const dead = !(pp && pp.loading) && totalNow === 1;
      if (prevBtn) prevBtn.disabled = dead;
      if (nextBtn) nextBtn.disabled = dead;
      // 还在解析音源时副标题要说出来 —— 歌词已经有了、声音还没来，
      // 不写一句「正在获取音源」用户会以为播放键坏了。
      const busy = pp && pp.loading ? (pp.loadHint || '正在获取音源…') : '';
      // 被系统拦下自动播放时，这里和播放条说同一句话 —— 歌词面板是用户
      // 第一次看到「识别成功」的地方，静音不解释就等于没识别成功。
      const blocked = pp && pp.blocked && !view.playing ? '点播放开始' : '';
      // 解析中不写「网易云歌词 · …」那半句：这时候歌词还是骨架，说来源等于
      // 先给一个还没兑现的承诺，而且它排在最后，一截断就只剩一个「…」。
      // 这一行现在的全部任务是把「在等什么」说清楚。
      sub.textContent = [ly.artist || '未知艺人', busy || blocked, ver, srcName, busy ? '' : via].filter(Boolean).join(' · ');
      // 顺序是「艺人 · 在等什么 · 音源 X/Y · 来源 · 歌词来源」：换源时用户
      // 眼睛先落到序号上，和播放条那一行保持同一个读法。
      sub.classList.toggle('is-cover', Boolean(ly.matched && ly.matched.cover));
      sub.classList.toggle('is-loading', Boolean(busy));
    }
    // 歌词面板的播放键同样要有加载态：这里通常是用户第一次看到「识别成功」
    // 的地方，点了没反应最伤人。
    lyrEl.classList.toggle('is-loading', Boolean(pp && pp.loading));
    const toggle = lyrEl.querySelector('[data-toggle]');
    if (toggle) {
      if (pp && pp.loading) {
        toggle.innerHTML = '<span class="mi-p-spin"></span>';
        toggle.title = '正在获取音源';
        toggle.setAttribute('aria-label', '正在获取音源');
      } else {
        toggle.innerHTML = view.playing ? ICON.pause(20) : ICON.play(20);
        toggle.title = view.playing ? '暂停' : '播放';
        toggle.setAttribute('aria-label', view.playing ? '暂停' : '播放');
      }
    }
    const bg = lyrEl.querySelector('[data-lyr-bg]');
    if (bg) {
      const cover = ly.cover || (view.player && view.player.cover) || '';
      bg.style.backgroundImage = cover ? 'url("' + cover + '")' : '';
      bg.classList.toggle('is-on', Boolean(cover));
    }
    syncMuteBtn();
    if (sig === lyrSig) { syncLyricsTime(true); return; }
    lyrSig = sig;
    const lines = lyrEl.querySelector('[data-lyr-lines]');
    if (!lines) return;
    if (ly.loading) {
      // 骨架行：一行"正在载入歌词…"配 6 条宽度不等的跳动占位。
      // 空白面板 + 一行灰字会让人以为歌词坏了；骨架能说明"正在来"，
      // 而且行高与真歌词一致，词一到位不会整页跳一下。
      const widths = [72, 54, 84, 63, 47, 78];
      lines.innerHTML =
        '<div class="mi-lyr-skel">' +
          '<div class="mi-lyr-skel-hint">正在载入歌词…</div>' +
          widths.map((w, i) => '<span class="mi-lyr-skel-l" style="width:' + w + '%;animation-delay:' + (i * 90) + 'ms"></span>').join('') +
        '</div>';
      const t0 = lyrEl.querySelector('[data-lyr-lines]');
      if (t0) { t0.style.transition = 'none'; t0.style.transform = 'translate3d(0,0,0)'; }
      return;
    }
    if (!ly.lines || !ly.lines.length) {
      // 没有词也要有内容：一句说明 + 重试。纯音乐、翻唱-only、断网都走这里，
      // 但这三种对用户意味着完全不同的下一步，文案不能混成一锅：
      //  · instrumental：这首歌本来就没词，没必要重试（重试也还是没有）；
      //  · cover-only：网易云有同名但都是别人的版本，词会错，所以没有采用 ——
      //    这是**我们主动拒绝**，要说清，否则用户会以为是我们坏了；
      //  · 其它（断网 / 接口 500）：说重试，因为重试通常就好了。
      const why = ly.error || '这首歌没有歌词';
      const reason = ly.reason || '';
      const isInstrumental = reason === 'instrumental'
        || /纯音乐|純音樂|instrumental|只有纯音乐/i.test(why);
      const isCoverOnly = !isInstrumental
        && (reason === 'cover-only' || /翻唱|二次创作/.test(why));
      let titleText;
      let bodyText;
      if (isInstrumental) {
        titleText = '这首歌没有歌词';
        bodyText = '纯音乐或纯器乐作品一般没有词。可以先听听看。';
      } else if (isCoverOnly) {
        titleText = '没有采用翻唱版本的歌词';
        bodyText = '网易云上的同名条目都是翻唱或二次创作，词与这首歌对不上，所以没有显示。';
      } else {
        titleText = '没取到歌词';
        bodyText = why;
      }
      lines.innerHTML =
        '<div class="mi-lyr-empty">' +
          '<div class="mi-lyr-empty-mark">' + ICON.note(22) + '</div>' +
          '<div class="mi-lyr-empty-t">' + esc(titleText) + '</div>' +
          '<div class="mi-lyr-empty-s">' + esc(bodyText) + '</div>' +
          // 纯音乐重试没有意义，按钮留着只是让人多点一次、再失望一次。
          (isInstrumental ? '' : '<button class="mi-lyr-retry" data-act="lyrics-retry">重新获取</button>') +
        '</div>';
      // 空态下把整块复位，否则上一首的位移还留着
      const t0 = lyrEl.querySelector('[data-lyr-lines]');
      if (t0) { t0.style.transition = 'none'; t0.style.transform = 'translate3d(0,0,0)'; }
      return;
    }
    // 译文不再被丢掉：2.0.1 算了 hasTranslation 却从没渲染过，
    // 有中文译文的日文/英文歌永远只显示原文。
    lines.innerHTML = ly.lines.map((line, i) => {
      const tr = line.tr ? '<span class="tr">' + esc(line.tr) + '</span>' : '';
      const t = Number(line.t) || 0;
      return '<div class="mi-l" data-t="' + t + '" data-i="' + i + '" data-act="lyr-seek" tabindex="0" role="button">' +
        '<span class="tx">' + esc(line.text || '') + '</span>' + tr + '</div>';
    }).join('');
    // 从头开始：把位移归零，否则沿用上一首的 translateY 会先闪一下。
    const track = lyrEl.querySelector('[data-lyr-lines]');
    if (track) { track.style.transition = 'none'; track.style.transform = 'translate3d(0,0,0)'; }
    view.lyrics.active = -2;
    syncLyricsTime(true);
  }

  /**
   * 这首歌有多长。优先问 audio（真实播放器），问不到就退回识别结果里的
   * duration_ms —— 自动摊开歌词时音频还没开始解析，audio.duration 是 NaN，
   * 底栏就一直挂着 `--:--`，明明后端早就把 325480ms 摆在结果里了。
   */
  function knownDuration() {
    const fromAudio = Number(audio.duration) || 0;
    if (fromAudio > 0) return fromAudio;
    const song = (view.lyrics && view.lyrics.song) || view.player || null;
    const ms = Number(song && song.duration_ms) || 0;
    return ms > 0 ? ms / 1000 : 0;
  }

  /** 当前行高亮 + 居中滚动 + 底部时间。重复调用是安全的。 */
  function syncLyricsTime(force) {
    if (!lyrEl || !view.lyrics) return;
    const toggle = lyrEl.querySelector('[data-toggle]');
    if (toggle) toggle.innerHTML = view.playing ? ICON.pause(20) : ICON.play(20);
    const t = Number(audio.currentTime) || 0;
    const dur = knownDuration();
    const cur = lyrEl.querySelector('[data-cur]');
    if (cur) cur.textContent = mmss(t);
    const total = lyrEl.querySelector('[data-dur]');
    if (total) total.textContent = dur ? mmss(dur) : '--:--';
    const track = lyrEl.querySelector('.mi-track');
    if (track && dur) {
      const pct = Math.min(1, Math.max(0, t / dur)) * 100;
      const fill = track.querySelector('i');
      if (fill) fill.style.width = pct + '%';
      if (!track.classList.contains('is-drag')) track.style.setProperty('--knob', pct + '%');
    }
    const lines = view.lyrics.lines;
    if (!lines || !lines.length) return;
    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if ((Number(lines[i].t) || 0) <= t + 0.15) index = i;
      else break;
    }
    // 还没到第一句（前奏）时也要亮第一行。
    // 以前这里写了 `&& t < 1`，于是前奏一起就开始的整段（实测 12.7 秒的第一句）
    // 一直是「没有任何一行是高亮」的状态：整页灰字、也不滚动，看着像歌词没加载完。
    // 第一句之前亮第一行是 Apple Music / Spotify 的共同做法。
    if (index < 0 && lines.length) index = 0;
    if (!force && index === view.lyrics.active) return;
    view.lyrics.active = index;
    const nodes = lyrEl.querySelectorAll('.mi-l');
    nodes.forEach((node, i) => {
      node.classList.toggle('is-on', i === index);
      // 相邻行微亮、远处行更暗：Apple Music 那种"焦点只有一行"的层次，
      // 以前所有非当前行都是同一个灰，看不清在读哪。
      const d = index < 0 ? 9 : Math.abs(i - index);
      node.classList.toggle('is-near', d === 1);
      node.classList.toggle('is-far', d >= 2);
      node.classList.toggle('is-past', index >= 0 && i < index);
    });
    // 滚动改成 transform 位移（由 audio clock 驱动），不再逐行 scrollTo + smooth：
    // 后者每行的 offsetTop 会随换行变化抖动，且 smooth 滚动遇到连续切行会抢动画，
    // 这就是用户说的"歌词一跳一跳、跟不上"。
    const node = nodes[index];
    const trackEl = lyrEl.querySelector('[data-lyr-lines]');
    // 用户正按着词区拖动 / 松手后还在 2 秒的观察期里：位置不归我们管，
    // 但 lyrAutoY 要继续算下去 —— 否则回弹那一刻会先跳到旧位置再滑过来。
    // 注意「松手观察期」只在开始拖过之后才算（lyrDrag.armed）：
    // 单纯点一句词 seek 也会进 pointerdown/up，不能用 active 之外的状态误判。
    const holding = lyrDrag.active || (lyrDrag.armed && lyrDrag.offset !== 0);
    if (node && trackEl && lyrBody) {
      const center = node.offsetTop + node.offsetHeight / 2;
      // 默认把当前行压到词区中线。但中线不是无条件的：歌词刚开始那几句
      // 上面根本没有词，死守中线会在顶上留出近半个面板的空白，看着像
      // "没加载完"。所以加一条：词区第一行的上沿不许钻进上缘渐隐带
      // （16% 处才是完全不透明的位置）。两个条件取更靠上的那个 ——
      // 开头几行贴着渐隐带下沿走，唱过几句之后自然过渡到居中。
      const firstNode = nodes[0];
      const firstTop = firstNode ? firstNode.offsetTop : 0;
      const y = Math.min(
        lyrBody.clientHeight / 2 - center,
        lyrBody.clientHeight * 0.16 - firstTop,
      );
      lyrAutoY = y;
      if (!holding) {
        trackEl.style.transition = MM.reduced() ? 'none' : 'transform 380ms cubic-bezier(.32,.72,0,1)';
        trackEl.style.transform = 'translate3d(0,' + Math.round(y) + 'px,0)';
      }
    }
  }

  /* ---------- 词区手动滚动 ----------
     词区不是滚动容器（见 syncLyricsTime 里的说明），所以这里自己实现：
       拖动/滚轮 → 改 lyrDrag.offset → 在自动位移上叠加
       松手后 2 秒没再动 → offset 弹簧回 0，自动跟随恢复
     拖动时自动居中暂停（syncLyricsTime 里判 lyrDrag.active），否则手指按着
     歌词还在自己跑，比不能拖更难受。 */
  const LYR_FOLLOW_DELAY = 2000;

  /** 把当前偏移写进 DOM。拖动中关掉 transition 免得跟手变慢。 */
  function paintLyricOffset(immediate) {
    if (!lyrLines) return;
    if (immediate) {
      lyrLines.style.transition = 'none';
      lyrLines.style.transform = 'translate3d(0,' + Math.round(lyrAutoY + lyrDrag.offset) + 'px,0)';
      return;
    }
    lyrLines.style.transition = MM.reduced() ? 'none' : 'transform 220ms cubic-bezier(.32,.72,0,1)';
    lyrLines.style.transform = 'translate3d(0,' + Math.round(lyrAutoY + lyrDrag.offset) + 'px,0)';
  }

  /** 松手后起一个 2 秒的计时器：到点把偏移弹回 0，歌词重新跟着唱。 */
  function scheduleLyricFollow() {
    window.clearTimeout(lyrDrag.timer);
    lyrDrag.timer = window.setTimeout(() => {
      if (lyrDrag.active) return;          // 用户还按着，别抢
      if (!lyrDrag.offset) return;
      // 回弹用弹簧，不是线性过渡 —— 归位这件事要让用户"看见它回去了"，
      // 硬跳回去会以为歌词自己跳了一句。
      const from = lyrDrag.offset;
      const settle = () => {
        lyrDrag.offset = 0;
        lyrDrag.armed = false;
        paintLyricOffset(true);
        syncLyricsTime(true);
      };
      if (typeof MM.reduced === 'function' && MM.reduced()) { settle(); return; }
      if (typeof MM.spring !== 'function') {
        lyrDrag.offset = 0;
        lyrDrag.armed = false;
        paintLyricOffset(false);
        syncLyricsTime(true);
        return;
      }
      const runner = MM.spring({
        from,
        to: 0,
        velocity: 0,
        response: 0.42,
        dampingRatio: 0.9,
        onUpdate: (v) => { lyrDrag.offset = v; paintLyricOffset(true); },
        onComplete: settle,
      });
      if (runner && typeof runner.cancel === 'function') lyrDrag.runner = runner;
    }, LYR_FOLLOW_DELAY);
  }

  // buildLyrics() 返回的根节点就是 .mi-lyr-scrim，卡片形态要同时标在
  // 遮罩和里面的面板上（遮罩变浅、面板缩到底部 62%）。
  function applyLyricStyle(scrim) {
    if (!scrim) return;
    const card = LYRIC_STYLE === 'card';
    const focus = LYRIC_STYLE === 'focus';
    scrim.classList.toggle('is-card', card);
    scrim.classList.toggle('is-focus', focus);
    const panel = scrim.querySelector('.mi-lyr');
    if (!panel) return;
    panel.classList.toggle('is-card', card);
    panel.classList.toggle('is-focus', focus);
  }

  function renderLyrics() {
    const ly = view.lyrics;
    if (!ly) {
      if (lyrEl) {
        const el = lyrEl;
        lyrEl = null;
        lyrBody = null;
        lyrLines = null;
        lyrSig = '';
        lyrDrag.offset = 0;
        lyrDrag.active = false;
        window.clearTimeout(lyrDrag.timer);
        el.style.pointerEvents = 'none';
        dematerialize(el, () => el.remove(), { velocity: -2.2, response: 0.28 });
      }
      return;
    }
    if (!lyrEl) {
      lyrEl = buildLyrics();
      lyrBody = lyrEl.querySelector('[data-lyr-body]');
      lyrLines = lyrEl.querySelector('[data-lyr-lines]');
      overlay.appendChild(lyrEl);
      applyLyricStyle(lyrEl);
      fillLyrics();
      materialize(lyrEl, { response: 0.44, dampingRatio: 0.9 });
      return;
    }
    fillLyrics();
  }

  const demoLyrics = [
    { t: 0, text: '夜色把窗台压得很低', tr: '' },
    { t: 4.2, text: '暖气停在指尖', tr: '' },
    { t: 9.1, text: '你说今年的冬天有点热', tr: 'You said this winter runs a little warm' },
    { t: 14.6, text: '我把它折成一封信', tr: '' },
    { t: 19.8, text: '寄给还没到来的春天', tr: 'Mailed to a spring that has not come' },
    { t: 25.4, text: '雪落在你的肩上', tr: '' },
    { t: 30.2, text: '我听见心跳在回声里', tr: '' },
  ];

  async function openLyrics(row, opts) {
    if (!row || !row.song) return;
    const o = opts || {};
    // 下载页（z-index 30）和歌词浮层（34）是两个独立浮层。openDownload 里
    // 会把歌词收掉，反过来却没有 —— 下载页开着时点某行的歌词键，歌词会
    // 叠在下载页上面，两个浮层同时挂着，Esc 一次只关一个，用户会以为卡住。
    if (view.download) closeSheet(-900);
    const song = row.song;
    const key = songKey(song);
    // 已经在放同一首（且真的有 url）就不重播，否则起播。
    // 自动摊开（识别刚出结果）现在也走这一条：识别到就出声，不再等用户点。
    // 旧逻辑是自动摊开时 autoplay:false、完全不出声，用户看到歌词弹出来却没声音，
    // 只会以为播放坏了 —— 那个顾虑（两首歌一起响）不成立，audio 是单例。
    const needPlay = o.autoplay === false ? false : !(isSameSong(view.player, song) && view.player.url);
    view.lyrics = {
      song,
      key,
      title: song.title || '',
      artist: song.artist || '',
      cover: song.artwork_url || '',
      lines: null,
      hasTranslation: false,
      // 歌词是怎么来的：直接拿识别结果的 id，还是按歌名+艺人回查到的。
      // 后者可能对上一首同名的别的版本，副标题得说实话。
      matched: null,
      loading: true,
      error: '',
      // 空态分类：instrumental / cover-only / empty / not-found / failed。
      // 空态文案按它分三档，别再拿 error 文案去做正则猜（一改文案就失效）。
      reason: '',
      active: -2,
    };
    if (needPlay) playSong(song);
    render();
    const cached = lyrCache.get(key);
    if (cached) {
      view.lyrics.lines = cached.lines;
      view.lyrics.hasTranslation = cached.hasTranslation;
      view.lyrics.matched = cached.matched || null;
      view.lyrics.reason = '';
      view.lyrics.loading = false;
      render();
      return;
    }
    try {
      let payload = null;
      if (DEMO) {
        payload = { ok: true, lines: demoLyrics, hasTranslation: true };
      } else {
        payload = await api('/api/lyrics', { id: song.netease_id || '', title: song.title || '', artist: song.artist || '' });
      }
      if (!view.lyrics || view.lyrics.key !== key) return;
      const raw = payload && payload.ok && Array.isArray(payload.lines) ? payload.lines : null;
      const lines = raw
        ? raw.map((line) => ({ t: Number(line.t) || 0, text: String(line.text || '').trim(), tr: String(line.tr || '').trim() }))
          .filter((line) => line.text && !LYR_META.test(line.text))
        : [];
      if (!lines.length) {
        // 用 reason 而不是只用文案来判断空态类型：文案随时会改，reason 是
        // 后端契约的一部分（instrumental / cover-only / not-found / empty）。
        // 这里不抛异常，直接把状态写进 view —— 抛出去会把 reason 丢掉，
        // 只剩一句「这首歌没有歌词」，翻唱被拒和纯音乐就混成一种了。
        if (view.lyrics && view.lyrics.key === key) {
          view.lyrics.loading = false;
          view.lyrics.lines = [];
          view.lyrics.error = (payload && payload.error) || '这首歌没有歌词';
          view.lyrics.reason = (payload && payload.reason) || '';
        }
        // 空词也要 render：上面只改了状态，不重画的话会永远停在「正在载入歌词…」
        // 的骨架。成功分支和 catch 分支最后都落到 render()，唯独空词分支漏了。
        render();
        return;
      }
      const matched = payload && payload.matched ? payload.matched : null;
      lyrCache.set(key, { lines, hasTranslation: Boolean(payload.hasTranslation), matched });
      view.lyrics.lines = lines;
      view.lyrics.hasTranslation = Boolean(payload.hasTranslation);
      view.lyrics.matched = matched;
      view.lyrics.loading = false;
    } catch (error) {
      const message = error && error.message ? error.message : '歌词加载失败';
      // 拿不到词不再把面板关掉。用户点的是「看歌词」，点完面板一闪就消失
      // 是最糟的反馈 —— 纯音乐本来就没词，但那不是"出错"，应该说清楚。
      // 面板留着、把原因写在词区里，并给一个「重试」：断网/歌词服务抽风
      // 这种情况重试一次就好了，不该逼用户关掉再点一遍。
      if (view.lyrics && view.lyrics.key === key) {
        view.lyrics.loading = false;
        view.lyrics.error = message;
        // 网络/接口异常，不是「这首歌没词」——reason 留空，空态按「没取到」处理。
        view.lyrics.reason = 'failed';
        view.lyrics.lines = [];
      }
    }
    render();
  }

  function closeLyrics() {
    // 用户主动关了歌词，就别让 afterRender 那个 1 秒延时再把它弹回来。
    window.clearTimeout(view.autoLyricsTimer);
    view.autoLyricsTimer = 0;
    // 手动滚动状态跟着面板一起清：不然后面再打开别的歌，偏移还停在上一首的位置。
    window.clearTimeout(lyrDrag.timer);
    if (lyrDrag.runner && lyrDrag.runner.cancel) lyrDrag.runner.cancel();
    lyrDrag.runner = null;
    lyrDrag.active = false;
    lyrDrag.offset = 0;
    lyrDrag.moved = false;
    if (!view.lyrics) return;
    view.lyrics = null;
    render();
  }

  // ---------- toast --------------------------------------------------------
  let toastEl = null;

  function renderToast() {
    if (view.toast) {
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.className = 'mi-toast';
        // 文案已由 .mi-sr 播报过，浮层再念一遍就是双响。
        toastEl.setAttribute('aria-hidden', 'true');
        overlay.appendChild(toastEl);
      }
      toastEl.textContent = view.toast;
      materialize(toastEl, { response: 0.34, dampingRatio: 0.86 });
      return;
    }
    if (toastEl) {
      const el = toastEl;
      toastEl = null;
      el.style.pointerEvents = 'none';
      dematerialize(el, () => el.remove(), { response: 0.24 });
    }
  }

  function demoDownloadState() {
    const matches = [
      { title: '冬热', artist: '浪漫机率', album: '冬热', duration: 288, platform: 'kuwo', score: 170,
        formats: [{ format: 'flac', bitrate: '1411', size: '48.6Mb' }, { format: 'mp3', bitrate: '320', size: '11.2Mb' }] },
      { title: '冬热', artist: '浪漫机率 & 汪川 & 黄鲲', album: '冬热', duration: 288, platform: 'kuwo', score: 140,
        formats: [{ format: 'flac', bitrate: '1411', size: '48.6Mb' }, { format: 'mp3', bitrate: '320', size: '11.2Mb' }] },
      { title: '冬热巧克力暖洋洋', artist: 'PEWJ梅秀', album: '冬热', duration: 201, platform: 'kuwo', score: 100,
        formats: [{ format: 'flac', bitrate: '1411', size: '32.1Mb' }] },
      { title: '第34期01【睡前故事与酒】品晚…', artist: '王晰', album: '日木斤深夜小酒馆', duration: 1286, platform: 'wyy', score: 45,
        formats: [{ format: 'mp3', bitrate: '128', size: '20.1Mb' }] },
    ];
    matches.unshift({ kind: 'netease', cover: '', title: '冬热', artist: '浪漫机率 / 汪川',
      formats: [{ format: 'flac', bitrate: '851602', size: '21867399' }, { format: 'mp3', bitrate: '320000', size: '11545121' }] });
    return {
      song: { title: '冬热', artist: '浪漫机率', netease_id: '1417870478' },
      keyword: '冬热 浪漫机率',
      loading: false,
      error: '',
      netease: { state: 'ready', type: 'flac', size: 21867399 },
      matches,
      index: 0,
      format: 'flac',
      bitrate: '851602',
      dir: '/Users/papllion95/Downloads',
      name: '冬热 - 浪漫机率.flac',
      done: null,
      busy: false,
    };
  }

  function listHtml(visible, page, pageCount, list) {
    let html = '';
    let lastDay = '';
    visible.forEach((row, index) => {
      const label = dayLabel(row.at);
      if (label !== lastDay) {
        lastDay = label;
        // 折叠行代表 N 条记录，分组计数要把它们算进去，否则标题写「9 条」
        // 而实际那一批有 20 多条，用户会觉得数字对不上。
        const count = visible.filter((item) => dayLabel(item.at) === label)
          .reduce((sum, item) => sum + (item.failureCount > 1 ? item.failureCount : 1), 0);
        const isFirst = index === 0 && page === 0;
        html += `<div class="mi-group"><span>${esc(label)}<span class="mi-gcount">${count} 条</span></span>${
          isFirst ? `<button data-act="clear" data-armed="${view.confirmClear ? '1' : '0'}">${view.confirmClear ? '确定清空？' : '清空记录'}</button>` : ''
        }</div>`;
      }
      html += rowHtml(row, index);
    });
    if (pageCount > 1) {
      html += `<div class="mi-pager">
        <button data-act="prev" ${page === 0 ? 'disabled' : ''}>${ICON.prev()}</button>
        <span>第 ${page + 1} / ${pageCount} 页</span>
        <button data-act="next" ${page >= pageCount - 1 ? 'disabled' : ''}>${ICON.next()}</button>
      </div>`;
    }
    if (list.length) {
      html += `<div class="mi-tail">点任意一行试听 · 悬停可下载或移除</div>`;
    }
    return html;
  }

  /**
   * 只重画底层内容（头部 / 列表 / 权限提示）。下载页、播放条、toast 是独立浮层，
   * 由 renderSheet / renderPlayer / renderToast 增量维护 —— 否则一次列表刷新就会
   * 掐断正在进行的进出场弹簧（apple-design 规则 3：动效必须可被打断）。
   */
  // ---------- 浮层焦点管理 -----------------------------------------------
  // 下载页/歌词页盖住列表时，Tab 仍然能一路走到下面那一堆看不见的行按钮上，
  // 读屏也会把被遮住的列表念出来。打开浮层时把底层设为 inert，关掉再放开；
  // 焦点先送到浮层里第一个能操作的控件，关闭时还给触发它的那个元素。
  let focusReturn = null;
  function syncOverlayA11y() {
    const open = Boolean(view.download || view.lyrics || view.ncmLogin);
    if (base) {
      if (open) {
        if (!base.hasAttribute('inert')) base.setAttribute('inert', '');
        base.setAttribute('aria-hidden', 'true');
      } else if (base.hasAttribute('inert')) {
        base.removeAttribute('inert');
        base.removeAttribute('aria-hidden');
      }
    }
    const topmost = view.ncmLogin ? ncmQrEl : (view.download ? sheetScrim : lyrEl);
    [sheetScrim, lyrEl, ncmQrEl].forEach((el) => {
      if (!el) return;
      if (open && el === topmost) el.setAttribute('aria-modal', 'true');
      else el.removeAttribute('aria-modal');
    });
    if (open && !focusReturn) {
      focusReturn = document.activeElement;
      const host = topmost;
      const first = host && host.querySelector('button:not(:disabled), [tabindex="0"]');
      if (first) {
        // 打开面板时把焦点送进浮层是为了读屏能读到、Esc/Tab 能接上，
        // 但这属于"程序移动焦点"，人并没有用键盘操作 —— WebKit 仍然会把
        // :focus-visible 判成 true，于是在静音键外面画一圈蓝框，看着像
        // 那个键被选中了。先挂一个临时类把描边压掉，等下一次真正按键再恢复。
        document.documentElement.classList.add('is-soft-focus');
        try { first.focus({ preventScroll: true }); } catch { first.focus(); }
      }
    } else if (!open && focusReturn) {
      const back = focusReturn;
      focusReturn = null;
      if (back && back.isConnected && typeof back.focus === 'function') {
        try { back.focus({ preventScroll: true }); } catch { /* 元素已经不在就放弃 */ }
      }
    }
  }

  function render() {
    const state = view.state || { history: [] };
    const list = rows();
    const total = list.filter((row) => row.song).length;
    const latest = (state.history || []).find((entry) => entry.songs && entry.songs.length);
    const cover = latest && latest.songs[0] && latest.songs[0].artwork_url;
    const pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    const page = Math.min(view.page, pageCount - 1);
    const visible = list.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
    const listening = view.listening || Boolean(state.listening);
    // 文案跟真实权限走：permission === false 才提示要授权；
    // === true 时把之前留下的那句权限提示也清掉（用户可能刚刚才拨了开关）。
    // captureReady 只代表采集组件那个文件在不在，恒为 true，拿它判权限必然误报。
    // 只有真采过一次、后端明确说没权限（view.permission === false）才提示。
    const noPerm = view.permission === false;
    // 探测本身失败（后端没应答）既不能报「没权限」，也不能装作没事：
    // 单独一句提示 + 一个重试键，让人知道下一步该做什么。
    const notice = view.notice || (noPerm ? '没有录制系统声音的权限，识别会失败。' : (view.probeFailed ? '无法确认屏幕录制权限：' + view.probeFailed : ''));

    // 只有「这一屏里新出现的行」才播入场动画。首屏（prevRowKeys === null）
    // 全部播；之后删记录、开始/结束识别、播放态变化这些重画，剩下的行
    // 保持静止 —— 否则整列从 opacity:0 重来一遍，看起来就是整页跳一下。
    const enter = new Set();
    if (prevRowKeys === null) {
      visible.forEach((row) => enter.add(row.key));
    } else {
      visible.forEach((row) => { if (!prevRowKeys.has(row.key)) enter.add(row.key); });
    }
    prevRowKeys = new Set(visible.map((row) => row.key));
    rowEnterSet = enter;
    // 记住「哪一行是这次新识别出来的第一条」——rowHtml 靠它上扫光。
    // top.id 是这一轮的 entryId，rows() 里的 key 是 entryId:index。
    // afterRender() 在这之后才把 lastResultAt 推到新值，所以这里比较的正是
    // 「这一轮结果有没有比上次新」。同一条结果被后续重画时不会再扫一次。
    const topEntry = state && state.history && state.history[0];
    rowEnterSet.freshKey = topEntry && (window.__MI_FRESH_DEMO__ || topEntry.at !== lastResultAt) ? topEntry.id + ':0' : '';

    const html = headHtml({ state, list, total, cover, listening }) +
      (listening ? liveHtml() : '') +
      (notice ? noticeHtml(notice) : '') +
      listWrapHtml(list, visible, page, pageCount) +
      ncmAccountHtml();

    // 结构指纹：只有「有哪些行、各自是什么歌、第几页、是否在听」变了才重建 DOM。
    // 播放态、悬停态这类纯外观变化走 patchRowStates() 就地改 class ——
    // 否则每按一次播放都会把整列行的入场动画重放一遍，手感和滚动位置全丢。
    // confirmClear 必须进指纹：它只改按钮文案（「清空记录」→「确定清空？」），
    // 行数据一个字都没变。不进指纹的话 sig 相同 → 只走 patchRowStates 就地改 class，
    // 头部的按钮根本不会重画，两步确认第一步等于没反应。
    // 网易云的登录态也要进指纹：登录成功后底部那行账号条要消失、退出登录后
    // 要回来，而这中间行数据一个字都没变。漏掉它的话，扫码成功那一刻
    // 「登录网易云」的红条会一直挂在那里，和浮层里刚显示的「已登录」自相矛盾。
    const ncmNow = (view.state && view.state.netease) || null;
    const sig = [
      page, pageCount, listening ? 1 : 0, notice, view.ncmLogin ? 1 : 0, view.search,
      ncmNow ? (ncmNow.loggedIn ? 'in:' + (ncmNow.nickname || '') : 'out') : 'none',
      view.confirmClear ? 1 : 0,
      view.confirmFold ? 1 : 0,
      visible.map((row) => row.key + '|' + (row.song ? row.song.title + '/' + row.song.artist : '-')).join(','),
      total,
    ].join('~');

    if (sig !== base.__sig) {
      const scroller = base.querySelector('.mi-list');
      const keepTop = scroller ? scroller.scrollTop : 0;
      // FLIP：重建前先记住每个已有行在屏幕上的位置。重建之后把它们按位移
      // 差反向平移一次再放开 transition —— 已有行就是「滑」到新位置，而不是
      // 跟着整块 innerHTML 一起瞬移。没有这一步，新结果插到顶部时整列会
      // 突然下跳一格，观感就是「整个页面弹了一下」（用户报的就是这个）。
      const beforeTops = new Map();
      const canFlip = !(window.MiMotion && window.MiMotion.reduced());
      if (canFlip) {
        base.querySelectorAll('.mi-row').forEach((el) => {
          beforeTops.set(el.getAttribute('data-row'), el.getBoundingClientRect().top);
        });
      }
      base.__sig = sig;
      // 结封面动效进行中：整块重建会打断尘土塌缩，此时让 cover 自己接管
      // （is-converging 已把 .mi-row 的动画关掉）。
      if (window.AuditIDCover && !view.listening) {
        const cloud = base.querySelector('.mi-cloud');
        if (cloud) window.AuditIDCover.setCloud(boxOf(cloud));
        else window.AuditIDCover.stop();
      }
      base.innerHTML = html;
      const next = base.querySelector('.mi-list');
      if (next && keepTop) next.scrollTop = keepTop;
      // FLIP 第二半：把还在屏幕上的老行按位移差反向推回去，下一帧再放开。
      // 它们因此是「滑」过去的，入场动画只留给真正新增的那几行。
      if (canFlip && beforeTops.size) {
        const moved = [];
        base.querySelectorAll('.mi-row').forEach((el) => {
          const key = el.getAttribute('data-row');
          const prev = beforeTops.get(key);
          if (prev == null || (rowEnterSet && rowEnterSet.has(key))) return;
          const dy = prev - el.getBoundingClientRect().top;
          if (!dy) return;
          el.style.transition = 'none';
          el.style.transform = 'translateY(' + Math.round(dy) + 'px)';
          moved.push(el);
        });
        if (moved.length) {
          // 强制一次样式计算，让上面的反向位移先落地，否则两帧会被合并。
          void base.offsetHeight;
          moved.forEach((el) => {
            el.style.transition = '';
            el.style.transform = '';
          });
        }
      }
    } else {
      patchRowStates(visible);
    }

    paintLive();
    // 面板自己没在听、但后端状态说在听（比如识别是菜单栏或外部 API 触发的）：
    // 这条活体区域没有本地计时器，文案就停在初始那句。补一句就行。
    if (listening && !view.listening) {
      const tip = root.querySelector('.mi-live-t');
      if (tip && !tip.textContent) tip.textContent = LISTEN_TIP;
    }
    // 后端在听就必须盯紧一点：30 秒的兜底轮询太慢，等它回来时那条活体区域
    // 早就该收起了，面板会一直卡在「取消 4s」的样子。
    if (listening && !view.listenWatch) {
      view.listenWatch = window.setTimeout(() => {
        view.listenWatch = 0;
        if (view.listening) return;
        refresh();
      }, 1200);
    }
    // 播放条浮在列表底部：出现时列表要多留 68px，否则最后一行被压住。
    root.classList.toggle('has-player', Boolean(view.player));
    // 歌词摊开时 toast 不能压到控制条上，抬高一条控制行的高度。
    root.classList.toggle('has-lyr', Boolean(view.lyrics));
    // 卡片形态下歌词只占下面 62%，toast 要跑到卡片上面去。
    root.classList.toggle('has-lyr-card', Boolean(view.lyrics) && LYRIC_STYLE === 'card');
    renderSheet();
    renderPlayer();
    renderLyrics();
    renderNcmLogin();
    // 歌词摊开时迷你播放条整体退场：两套播放控件同屏最显廉价
    if (playerEl) {
      playerEl.classList.toggle('is-lyr-open', Boolean(view.lyrics));
      playerEl.classList.toggle('is-playing', Boolean(view.playing));
    }
    if (lyrEl) lyrEl.classList.toggle('is-playing', Boolean(view.playing));
    renderToast();
    syncOverlayA11y();
    afterRender();
  }

  /** 只翻转「正在播」这类外观态，不动 DOM 结构 —— 入场动画与滚动位置都保住。 */
  function patchRowStates(visible) {
    const nodes = base.querySelectorAll('.mi-row');
    visible.forEach((row, i) => {
      const el = nodes[i];
      if (!el) return;
      const art = el.querySelector('.mi-art');
      if (!art) return;
      const on = Boolean(row.song) && isSameSong(view.player, row.song) && view.playing;
      art.classList.toggle('is-playing', on);
    });
  }

  function headHtml({ state, list, total, cover, listening }) {
    const count = total
      ? total + ' 首歌曲' + (state.history && state.history[0] ? ' · 最近 ' + fmtDate(state.history[0].at) : '')
      : '听一听系统正在播放什么';
    return '<div class="mi-head">' +
        (cover ? '<div class="mi-ambient" style="background-image:url(&quot;' + esc(cover) + '&quot;)"></div>' : '') +
        '<div class="mi-head-in">' +
          '<div class="mi-mark' + (listening ? ' is-live' : '') + '">' + ICON.mic(23) + '</div>' +
          '<div class="mi-head-text"><h1 class="mi-h1">识别音乐</h1>' +
            '<div class="mi-count">' + esc(count) + '</div></div>' +
          // 音效开关已挪到菜单栏右键菜单（/api/sfx），面板头部只留「开始识别」。
          (listening
            ? '<button class="mi-rec is-busy" data-act="cancel" title="正在识别，点这里取消"><span class="mi-bars"><i></i><i></i><i></i><i></i></span>取消<span class="mi-secs" id="mi-secs">' + LISTEN_SECONDS + 's</span></button>'
            : '<button class="mi-rec" data-act="listen">' + ICON.speaker(13) + '开始识别</button>') +
        '</div>' +
        // 记录多了以后「刚才那首」只能靠眼睛扫。检索框常驻在头部下面一行，
        // 有内容时右侧给一个一键清除（X），空的时候它自己收成一条细线。
        // 只有「记录多到需要找」的时候才占这一行：两三条记录时多一个输入框只是噪声。
        '<div class="mi-search' + (list.length >= 6 || view.search ? ' is-open' : '') + '">' +
          ICON.search(13) +
          '<input id="mi-search" type="search" autocomplete="off" spellcheck="false" placeholder="搜歌名、艺人或来源" value="' + esc(view.search) + '"' +
            ' aria-label="搜索识别记录">' +
          (view.search ? '<button class="mi-search-x" data-act="search-clear" title="清除搜索" aria-label="清除搜索">' + ICON.close(11) + '</button>' : '') +
        '</div>' +
        '</div>';
  }

  function liveHtml() {
    let waves = '';
    for (let i = 0; i < 18; i += 1) waves += '<i style="--i:' + i + '"></i>';
    // 声波点云画在进度条下面：声音被「看见」，而不是只有一根进度条在跑
    return '<div class="mi-live"><div class="mi-live-row"><span class="mi-live-w">' + waves + '</span>' +
      '<span class="mi-live-t">' + LISTEN_TIP + '</span></div>' +
      '<div class="mi-live-p"><i id="mi-live-bar"></i></div>' +
      '<div class="mi-cloud" data-cloud></div></div>';
  }

  // 「去授权」只在真的没有权限时才出现。
  // 以前这个按钮写死在这里，于是权限明明开着，用户还是被指去系统设置里
  // 翻一个早就打开的开关 —— 面板打开时先问后端要一次真实结论（view.permission），
  // 只有 permission === false 才给按钮；null（还没探过）先不给，别猜。
  function noticeHtml(text) {
    const withButton = view.permission === false;
    // 探测失败给的是「重试探测」，不是「去授权」：权限到底有没有还不知道，
    // 把人指去系统设置只会白跑一趟。
    const retry = !withButton && Boolean(view.probeFailed);
    return '<div class="mi-notice"><span class="mi-dot"></span><span style="flex:1 1 auto">' + esc(text) + '</span>' +
      (withButton ? '<button data-act="permissions">去授权</button>' : '') +
      (retry ? '<button data-act="reprobe">重试</button>' : '') + '</div>';
  }

  function listWrapHtml(list, visible, page, pageCount) {
    // 空列表要分两种情况：真的没有记录，和「有记录但搜不到」。
    // 以前两种都写「还没有识别记录」—— 用户明明有 26 条，一搜不到就被
    // 告知「还没有识别记录」，然后连清空搜索框的入口都没有，只能手动删字。
    const searching = list.length === 0 && lastSearchStat.total > 0 && lastSearchStat.query;
    const body = searching
      ? '<div class="mi-blank"><div class="mi-blank-mark">' + ICON.note(26) + '</div>' +
        '<div class="mi-blank-t">没有匹配「' + esc(lastSearchStat.query) + '」的记录</div>' +
        '<div class="mi-blank-s">共 ' + lastSearchStat.total + ' 条记录，歌名、艺人、专辑、来源，以及「没有听到声音」这类失败记录都试过了。换个关键词，或者清掉搜索看全部。</div>' +
        '<button class="mi-blank-btn" data-act="search-clear">清空搜索</button></div>'
      : list.length === 0
        ? '<div class="mi-blank"><div class="mi-blank-mark">' + ICON.note(26) + '</div>' +
          '<div class="mi-blank-t">还没有识别记录</div>' +
          '<div class="mi-blank-s">在任意 App 里放点音乐，然后点右上角 <b>开始识别</b>。结果会留在这里，可以随时试听或下载。</div></div>'
        : listHtml(visible, page, pageCount, list);
    // 展开是一次性的单向动作，展开之后没有任何入口能再折回去 —— 而代码里
    // 前后好几处注释都写着「再点一下折回去」。给一条窄带，明确告知当前是
    // 「全部展开」状态，并且能一键恢复。
    // 展开态还顺手给一个「把这批删掉」：失败记录单条是没法删的（折叠行不渲染
    // 垃圾桶），展开后一条条点十几下也没人愿意。整批删是这里唯一合理的手感。
    const foldBar = view.showFailures && list.some((row) => !row.song)
      ? '<div class="mi-foldbar">' +
        '<button class="mi-foldbar-main" data-act="fold">' +
        ICON.chev(10) + '<span>正在显示全部失败记录</span><em>收起</em>' +
        '</button>' +
        '<button class="mi-foldbar-del" data-act="fold-clear" title="删除这些失败记录" ' +
        'aria-label="删除全部没有听到声音的记录">' + ICON.trash(13) + '</button>' +
        '</div>'
      : '';
    return '<div class="mi-list">' + foldBar + body + '</div>';
  }
  // 进度条按「第一轮预算」跑（4.2 秒）：后端听够 4.2 秒就先识别一次，命中就
  // 直接把结果给你。所以跑到 100% 的意思是「够一耳朵了，正在出结果」，而不是
  // 还要再等 6 秒。跑满之后仍然在听（说明第一轮没听出来），这时候继续补听到
  // 10 秒再整体识别一次 —— 那时条子保持满格，文案换成「再听一会儿」。
  function paintLive() {
    if (!view.listening) return;
    const elapsed = (Date.now() - view.listenStart) / 1000;
    // 进度条按整段 15 秒走完。以前按 4.2 秒算，4.2 秒后条就一直顶在 100%，
    // 后面十几秒看着像卡死了。
    const ratio = Math.min(1, elapsed / LISTEN_SECONDS);
    const bar = root.querySelector('#mi-live-bar');
    if (bar) bar.style.width = `${Math.round(ratio * 100)}%`;
    // 秒数从 15 往下数，数到 0 就该出结果或者报错了（后端会兜住）。
    const secs = root.querySelector('#mi-secs');
    if (secs) {
      const left = Math.max(0, Math.ceil(LISTEN_SECONDS - elapsed));
      secs.textContent = left > 0 ? left + 's' : '识别中';
    }
    const tip = root.querySelector('.mi-live-t');
    if (tip && tip.textContent !== LISTEN_TIP) tip.textContent = LISTEN_TIP;
  }

  function startListenClock() {
    view.listenStart = Date.now();
    window.clearInterval(view.listenTimer);
    view.listenTimer = window.setInterval(paintLive, 100);
  }

  function stopListenClock() {
    window.clearInterval(view.listenTimer);
    view.listenTimer = 0;
  }

  function flash(text) {
    announce(text);
    view.toast = text;
    window.clearTimeout(view.toastTimer);
    view.toastTimer = window.setTimeout(() => { view.toast = ''; render(); }, 2800);
    render();
  }

  async function refresh() {
    // The panel used to swallow the first failures while the local server was
    // still booting, which left view.state null — and a null netease object
    // renders exactly like "未登录网易云". Retry a few times instead.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const result = await api('/api/state');
        const next = pickState(result);
        if (next) { view.state = next; render(); }
        return next;
      } catch {
        if (attempt === 3) return null;
        await new Promise((resolve) => window.setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    return null;
  }

  function notifyError(message) {
    const text = String(message || '');
    if (text.includes('取消')) return;
    try {
      window.webkit?.messageHandlers?.miError?.postMessage(text);
    } catch {}
  }

  function notifyNative(listeningNow) {
    try {
      window.webkit?.messageHandlers?.miListening?.postMessage(Boolean(listeningNow));
    } catch {
      // Running in a plain browser without the native bridge.
    }
  }

  function cancelListen() {
    if (!view.listening) return false;
    // 以前这里只发一条 /api/cancel 就完事：后端万一卡在 recognize 的子进程上
    // 迟迟不回，前端就永远停在「取消 15s」，而 listen() 开头又有
    // `if (view.listening) return`，于是「开始识别」变成死键，只能重启。
    // 取消是用户明确的意图，前端状态必须立刻复位；后端清场是它自己的事。
    view.listening = false;
    view.listenStart = 0;
    stopListenClock();
    markEvent('idle', 0);
    render();
    api('/api/cancel', {}).catch(() => {});
    notifyNative(false);
    announce('已取消识别');
    return true;
  }
  /**
   * 真问一次后端：屏幕录制权限到底授了没有。
   * 后端会实采 1.5 秒，所以这里不能挡住首屏渲染 —— 先画、再异步回填。
   * 拿到 false 才显示「去授权」；拿到 true 顺手把残留的权限提示清掉。
   */
  async function probePermission() {
    try {
      const result = await api('/api/permission');
      view.probeFailed = '';
      if (result && typeof result.permission === 'boolean') {
        view.permission = result.permission;
        const next = pickState(result);
        // 权限探测回来的 state 只是「顺便带一份」，它未必和 /api/state 一样全：
        // 直接整体替换会把 netease 登录态冲成 undefined，底部「登录网易云」那行
        // 跟着消失 —— 用户打开面板两秒后登录入口就没了，只能重启找回来。
        if (next) view.state = Object.assign({ netease: view.state && view.state.netease }, next);
        if (result.permission) view.notice = '';
      }
    } catch (error) {
      // 探测本身失败时不能悄悄咽掉：面板会既不报错也不给「去授权」，
      // 用户看到的就是「点了识别没反应，也不知道为什么」。
      // 保留 null（别乱猜权限），但把原因说清楚，并给一条重新探测的路。
      view.permission = null;
      view.probeFailed = (error && error.message) || '无法确认屏幕录制权限';
    } finally {
      render();
    }
  }
  window.miProbePermission = probePermission;

  /**
   * 开机验一次网易云凭据。
   *
   * readCred 只看 expiresAt，写的是「签发起 180 天」，可 cookie 会被服务端
   * 提前作废（换设备、异地登录、改密码都会）。于是磁盘上留着一张看着有效、
   * 实际已经死了的票：面板照旧显示「已登录：xxx」，用户点一首会员曲却
   * 一直 -110 拿不到直链，界面上没有任何线索说明是登录过期了。
   *
   * 这个探测只做一件事：把死票清掉，让底部那行回到「登录网易云」。
   * 后端 /api/netease/session 已经会在 verifyCred 失败时 clearCred + 清缓存，
   * 这里只负责在开机时真调它一次 —— 这条路由以前存在，但前端一次都没调过。
   */
  async function probeNetease() {
    try {
      const res = await api('/api/netease/session', {});
      if (res && res.netease) view.state = Object.assign({}, view.state || {}, { netease: res.netease });
      if (res && res.expired) flash('网易云登录已过期，重新扫码就能继续用会员曲');
    } catch {
      // 探测失败（断网、后端刚起）不该影响任何东西：保留原样，下次开机再验。
    } finally {
      render();
    }
  }
  window.miProbeNetease = probeNetease;

  window.miCancelListen = cancelListen;

  async function listen() {
    if (view.listening) return;
    // 一次识别要跑满 15 秒。这期间用户可能取消、又立刻重新开始 ——
    // 被取消那次的请求迟到返回时，会把新一轮的状态（按钮文字、计时器）
    // 一起清掉，看起来像「刚点就被弹回去了」。
    const token = (view.listenSeq += 1);
    view.listening = true;
    notifyNative(true);
    startListenClock();
    render();
    try {
      const result = await api('/api/listen', { seconds: LISTEN_SECONDS });
      const next = pickState(result);
      if (next) view.state = next;
      view.page = 0;
      // 听满 15 秒还是没有任何结果就是失败，要说出来 —— 只在列表里留一条
      // 「没有识别到结果」用户根本不会注意到。
      if (result.ok && result.entry && !(result.entry.songs || []).length) {
        const message = result.entry.silent
          ? '这 ' + LISTEN_SECONDS + ' 秒里没有听到声音：确认系统正在播放音频'
          : '听了 ' + LISTEN_SECONDS + ' 秒没有识别到结果：可能不是音乐，或者音量太小';
        flash(message);
        notifyError(message);
      }
      // 同一首歌在 15 分钟内被重复识别，后端会并进上一条而不是新开一行。
      // 不说一句的话，用户看到的是「识别完了但列表没动」，像是没反应。
      if (result.ok && result.merged && result.entry) {
        flash('还是这首，已经并进上一条记录');
      }
      if (!result.ok) {
        const message = result.error || '识别失败';
        // 只有后端确实判定「没权限」才留提示 + 给「去授权」按钮。
        // 后端已经改成会实采一次再下结论，所以走到这条分支时权限是真没有。
        const noPerm = message.includes('屏幕录制权限');
        view.notice = noPerm ? message : '';
        // 不在这里写死 view.permission = false：以前一写就再没有复位点
        // （refresh 只覆盖 view.state），一次采集抖动就会让橙色提示常驻。
        // 改成让后端当场重新判定一次，false 只有它说了才算。
        if (noPerm) { view.permission = null; probePermission(); }
        flash(message);
        notifyError(message);
      }
    } catch (error) {
      const message = error && error.message ? error.message : '识别失败';
      flash(message);
      notifyError(message);
    } finally {
      // 过期的那一轮不许动状态：它已经是被取消的那次了。
      if (token !== view.listenSeq) return;
      view.listening = false;
      stopListenClock();
      notifyNative(false);
      await refresh();
    }
  }

  function findRow(key) {
    return rows().find((row) => row.key === key);
  }

  /** 可以播的行（有歌的那些）。上一首/下一首、循环都用它算顺序。 */
  function playableRows() {
    return rows().filter((row) => row.song);
  }

  /** 上一首/下一首 = 当前这首歌的「上一个音源 / 下一个音源」，不换歌。
   *
   *  用户对着一首识别结果按下一首，想要的是「这条音源不对/放不出来，换一条」，
   *  不是「跳到列表里的下一首」。所以这里不沿列表挪行，而是把同一个歌名
   *  重新解析、并把音源序号 ±1 传给后端：后端按 [title, artist, duration]
   *  去重后给出第 N 条候选，每次只试那一条。0 号位是网易云正版（查到才有），
   *  后面依次是聚合站的翻唱/伴奏，按下一个音源就是往后翻一条。
   *
   *  音源总数由后端在每次响应里带回来（versionCount），前端不自己数；
   *  只有从未播放过（还没有 versionCount）时才退化成「按列表换歌」的旧行为。 */
  async function stepVersion(delta) {
    let p = view.player;
    // 识别刚出结果、歌词面板自动摊开时（openLyrics 的 autoplay:false 分支）
    // 根本没建 view.player —— 之前这里 `if (!p) return;`，上一版/下一版
    // 在歌词面板里点了完全没反应。同 toggle-play 的兜底：退回歌词面板正在
    // 展示的那首歌去解析，这样第一次弹出就能直接切版本。
    if (!p && view.lyrics && view.lyrics.song) {
      const s = view.lyrics.song;
      p = {
        title: s.title || '',
        artist: s.artist || '',
        cover: s.artwork_url || view.lyrics.cover || '',
        url: '',
        loading: false,
        versionIndex: 0,
        versionCount: 0,
        // 正版那一路靠 netease_id 直认；兜底不带的话，按一下「下一个音源」
        // 就会退化成按歌名回查，容易被挑到翻唱。
        netease_id: s.netease_id || '',
        duration_ms: Number(s.duration_ms) || 0,
        query: { title: s.title || '', artist: s.artist || '' },
      };
    }
    if (!p) return;
    // 正在解析音源时按上一首/下一首：这一次按下没有意义（清单还没回来），
    // 但不该毫无反应 —— 明说一句，用户就不会以为按键坏了。
    if (p.loading) {
      flash('正在获取音源，稍等一下');
      return;
    }
    const total = Number(p.versionCount) || 0;
    const at = Number(p.versionIndex) || 0;
    // 还不知道有几个音源：这一次当作「1 号音源」去试，后端会顺手告诉我们总数。
    // 检索词用 query 里钉死的那一份，不用 p.title（见 playVersion 里的说明）。
    const q = p.query || { title: p.title, artist: p.artist };
    const song = {
      title: q.title,
      artist: q.artist,
      artwork_url: p.cover,
      netease_id: p.netease_id || (view.lyrics && view.lyrics.song && view.lyrics.song.netease_id) || '',
      duration_ms: Number(p.duration_ms) || Number(view.lyrics && view.lyrics.song && view.lyrics.song.duration_ms) || 0,
    };
    if (!total) { await playVersion(song, delta > 0 ? 1 : 0); return; }
    if (total < 2) {
      // 只有一个源时说明白是哪一条：用户按了没反应，至少知道现在放的是什么。
      flash('这首歌只有 1 个音源' + (p.source ? '（' + sourceLabel(p.source) + '）' : ''));
      return;
    }
    // 首尾相接：最后一个音源按下一个音源回到 0 号（网易云正版），
    // 用户的直觉是「转一圈总能找到对的那条」。
    const next = ((at + delta) % total + total) % total;
    await playVersion(song, next);
    // 换完说一句「现在是第几条、从哪来的」：只靠副标题变一下，用户在听
    // 声音、眼睛不在那一行上，按了会以为没反应。
    const np = view.player;
    if (np && np.url && !np.loading) {
      const now = (Number(np.versionIndex) || 0) + 1;
      const totalNow = Number(np.versionCount) || total;
      flash('音源 ' + now + '/' + totalNow + (np.source ? ' · ' + sourceLabel(np.source) : ''));
    }
  }

  /** 播放失败的原生错误全是英文（NotAllowedError / NotSupportedError），
   *  直接甩给用户等于没解释。这里只翻译用户能自己动手的那几种。 */
  function playErrorText(error) {
    const raw = (error && error.message) || '';
    if (/NotAllowedError|user didn't interact|gesture/i.test(raw)) return '系统拦了自动播放，点一下播放键';
    if (/NotSupportedError|no supported source/i.test(raw)) return '这一版的音源格式放不了，换一首或下载原曲';
    if (/NotReadableError|decode/i.test(raw)) return '音源解码失败，链接可能已过期';
    if (/AbortError/i.test(raw)) return '播放被中断了';
    if (!raw) return '试听失败';
    return raw.length > 60 ? raw.slice(0, 58) + '…' : raw;
  }

  async function playSong(song, index) {
    if (!song) return;
    // 换歌就收起歌词浮层：它显示的永远是「正在放的那首」的词。
    if (view.lyrics && !isSameSong(view.lyrics.song, song)) view.lyrics = null;
    // 指定了版本序号就是「换一版」的请求，不能走下面的暂停/继续分支 ——
    // 同一首歌的同一版再点一次才是暂停。
    const wantVersion = Number.isInteger(index) && index >= 0;
    const same = !wantVersion && isSameSong(view.player, song) && view.player.url;
    if (same) {
      // 暂停/继续也要吃掉代数令牌。否则：用户点了 A（解析中）→ 又点回
      // 正在播的 B（走这个分支、没自增）→ A 的解析结果回来时令牌还是新的，
      // 于是把 audio.src 换成 A，而播放条上写的是 B。串台。
      view.playSeq += 1;
      // 已经在放 = 暂停；暂停着、或者已经放到尾巴上了 = 从头再来一遍。
      // 以前「暂停着」也直接 play()，位置留着上次停的地方 —— 一首听完
      // 再点一下，声音从最后一秒接上，看起来就像「一点就播到结尾」。
      const dur = Number(audio.duration) || 0;
      const atEnd = dur > 0 && (Number(audio.currentTime) || 0) >= dur - 0.6;
      if (view.playing) { audio.pause(); view.playing = false; }
      else {
        if (atEnd) {
          try { audio.currentTime = 0; } catch { /* 还没 metadata，忽略 */ }
          view.progress = 0;
          paintProgress(0);
        }
        try { await audio.play(); view.playing = true; }
        catch (error) { flash(playErrorText(error)); }
      }
      render();
      return;
    }
    await playVersion(song, wantVersion ? index : 0);
  }

  /** 解析并播放「这首歌的第 index 版」。playSong / stepVersion / 播放键共用。
   *
   *  index 传给后端 /api/preview，后端按去重后的候选表定位；返回里带
   *  versionIndex / versionCount，播放条据此显示「第 2 / 8 版」。
   *  tries 是「连续跳过不可播版本」的计数 —— 同名歌曲里常有一两版没有音源
   *  （只有试听片段/已下架），用户按「下一版」正好撞上它时不该整条播放条
   *  消失还要再按一次播放，直接顺延到下一个能播的更接近用户的意图。 */
  async function playVersion(song, index, tries) {
    const at = Number.isInteger(index) && index >= 0 ? index : 0;
    const attempt = Number.isInteger(tries) && tries >= 0 ? tries : 0;
    // 永远从头放（理由见 view 里 startAt 那段）。换音源也不继承播放位置：
    // 两条源的剪辑点不一样，接着上一处听只会更乱。
    const prev = view.player;
    const token = (view.playSeq += 1);
    // 换版本时把上一版的信息留着（封面/歌名不变），只把 url 清空，
    // 这样播放条不会在解析的 1-2 秒里闪一下「没有封面」。
    // 同一首歌的判定要认 query：换到第 2 版之后 view.player.title 已经变成
    // 「晴天 (深情版)」，拿它跟原歌名严格比是不相等的，versionCount 会在
    // 下一次解析期间被清成 0，用户连按两下「下一版」就跳回第 1 版。
    const keepQuery = prev && prev.query;
    const keep = prev && (
      isSameSong(prev, song)
      || (keepQuery && keepQuery.title === song.title && (keepQuery.artist || '') === (song.artist || ''))
    ) ? prev : null;
    view.player = {
      title: song.title,
      artist: song.artist,
      cover: song.artwork_url || (keep && keep.cover) || '',
      url: '',
      loading: true,
      // 解析音源要 0.3-2.6 秒（网易云快、聚合站慢）。这段时间播放条上如果只是
      // 一个静止的播放键，用户会以为软件卡死了 —— 所以带上文案和 source 占位，
      // fillPlayer/fillLyrics 会据此切成转圈 + 扫光的加载形态。
      loadHint: '正在获取音源…',
      source: '',
      // 正版那一路要 netease_id 才能直认；这里存一份，换源时不用回头翻歌单。
      netease_id: song.netease_id || '',
      duration_ms: Number(song.duration_ms) || 0,
      versionIndex: at,
      versionCount: keep ? keep.versionCount : 0,
      // 换版本的检索词必须钉死成「最初点开的那首歌」，不能用回传的 title：
      // 第 2 版叫「晴天 (深情版)」，拿它去搜会搜出另一批结果，
      // 版本总数和序号跟着变，按两下就跳到不相干的歌上了。
      query: (keep && keep.query) || { title: song.title, artist: song.artist },
    };
    view.playing = false;
    view.progress = 0;
    render();
    // 加载得比预期久时把文案换掉：让「还在转圈」这件事本身有解释，
    // 而不是让用户对着一个不动的圆点猜。定时器跟着令牌走，换歌就作废。
    window.clearTimeout(view.loadHintTimer);
    view.loadHintTimer = window.setTimeout(() => {
      if (token !== view.playSeq || !view.player || !view.player.loading) return;
      view.player.loadHint = '还在加载音源，网速有点慢…';
      render();
    }, 4000);
    try {
      // neteaseId / cover / duration 一定要带上：识别结果本来就带这三样，
      // 后端拿它直接认「就是这一条正版」，不用再按歌名+艺人回查一次
      // （回查会挑到翻唱，正是「识别出周杰伦、放出来是女声翻唱」的来源）。
      const result = await api('/api/preview', {
        title: song.title,
        artist: song.artist,
        index: at,
        neteaseId: song.netease_id || '',
        cover: song.artwork_url || '',
        duration: Number(song.duration_ms) || 0,
      });
      if (token !== view.playSeq) return;
      // 这一版没有音源 / 已经到末尾：顺延。总数是后端给的，转完一圈就停，
      // 不会无限重试（attempt 上限 = 版本数，至少 1）。
      const total = Number(result.versionCount) || 0;
      const retryable = !result.ok && (result.reason === 'unavailable' || result.reason === 'out-of-range');
      const ceiling = Math.max(1, total);
      if (retryable && total > 1 && attempt < ceiling) {
        if (token !== view.playSeq) return;
        view.playSeq -= 1;             // 让内层那次自增令牌，外层不重复占用
        await playVersion(song, (at + 1) % total, attempt + 1);
        return;
      }
      if (!result.ok) {
        window.clearTimeout(view.loadHintTimer);
        view.player = null;
        throw new Error(result.detail ? `${result.error || '暂无版权或暂无资源'}（${result.detail}）` : (result.error || '暂无版权或暂无资源'));
      }
      window.clearTimeout(view.loadHintTimer);
      view.player = {
        title: result.title || song.title,
        artist: result.artist || song.artist,
        cover: result.cover || song.artwork_url,
        url: result.url,
        // 这一条到底是从哪放的：netease（网易云正版）/ kuwo / wyy。
        // 播放条和歌词面板的副标题都靠它，用户按「下一个音源」时才知道换到了哪。
        source: result.source || '',
        netease_id: song.netease_id || (keep && keep.netease_id) || '',
        duration_ms: Number(song.duration_ms) || Number(keep && keep.duration_ms) || 0,
        mismatch: Boolean(result.mismatch),
        note: result.note || '',
        versionIndex: Number(result.versionIndex) || at,
        versionCount: Number(result.versionCount) || 1,
        // 这张清单里一条网易云正版都没有（后端查不到或没会员）。副标题据此
        // 说一句，免得用户以为「再按几下就能按到正版」。
        noSource: Boolean(result.noSource),
        query: (keep && keep.query) || { title: song.title, artist: song.artist },
      };
      // 令牌要在挂 src 之前查：晚查一步的话，过期请求已经把音源挂上并
      // 开播了，紧接着 return 又没人停它 —— 声音在放，播放条却是另一首。
      if (token !== view.playSeq) return;
      // 版本切换成功后，歌词面板的标题也要跟着换（openLyrics 只在首次打开时
      // 设一次 view.lyrics.title/artist，之后切版本不会自动同步，导致播放条
      // 换成新版本、歌词面板还停在旧歌名）。只在这次请求确实生效后才同步，
      // 避免过期请求把标题改成用户后来点的另一首。
      if (view.lyrics && (
        isSameSong(view.lyrics.song, view.player)
        || (view.lyrics.song && view.player.query
          && view.player.query.title === view.lyrics.song.title
          && (view.player.query.artist || '') === (view.lyrics.song.artist || ''))
      )) {
        view.lyrics.title = result.title || song.title;
        view.lyrics.artist = result.artist || song.artist;
      }
      audio.src = result.url;
      // 换 src 就是换了一条流，位置从 0 起。这里不写 audio.currentTime：
      // metadata 还没到，赋值会被忽略甚至抛 InvalidStateError ——
      // 真正的归零放在 loadedmetadata 监听里兜一次。
      // 起播可能被系统拦下：识别成功后自动摊开的那一次没有用户手势，
      // WKWebView 虽然放行了自动播放，但系统级「静音/低电量/被别的 App
      // 抢走音频焦点」时 play() 仍会抛 NotAllowedError。以前这一步直接落进
      // 下面的 catch，把刚解析好的音源连同整条播放条一起清掉 —— 用户看到的
      // 是「识别成功、面板闪一下没了」，比不播还糟。
      // 现在只当「没开声」处理：音源、封面、进度条全留着，等用户按一下。
      try {
        await audio.play();
        view.playing = true;
      } catch (error) {
        const raw = (error && error.message) || '';
        if (!/NotAllowedError|user didn't interact|gesture/i.test(raw)) throw error;
        view.playing = false;
        // 标记写进 player 里，fillPlayer 的副标题据此常驻「点播放开始」——
        // toast 只活 3 秒，用户回头看播放条得能自己找到下一步。
        if (view.player) view.player.blocked = true;
        flash('点一下播放键开始播放');
      }
      if (token !== view.playSeq) { audio.pause(); return; }
    } catch (error) {
      // 过期的那次失败不该把「用户后来点的那首」一起打死 —— 这是以前最明显的串台来源。
      window.clearTimeout(view.loadHintTimer);
      if (token !== view.playSeq) return;
      view.player = null;
      view.playing = false;
      flash(playErrorText(error));
    }
    render();
  }

  /** 下载页里按行试听：只换音源，不弹底部播放条（A 版设计）。 */
  async function candPlay(index) {
    const dl = view.download;
    if (!dl) return;
    const match = (dl.matches || [])[index];
    if (!match) return;
    // 再点一次同一个候选 = 暂停
    if (view.candPlaying === index && view.player && view.player.url) {
      if (view.playing) { audio.pause(); view.playing = false; }
      else { try { await audio.play(); view.playing = true; } catch { flash('试听失败：链接可能已过期'); } }
      render();
      return;
    }
    const token = (view.playSeq += 1);
    view.candPlaying = index;
    view.player = { title: match.title, artist: match.artist, cover: match.cover, url: '', loading: true };
    view.playing = false;
    view.progress = 0;
    render();
    try {
      // 用这一行自己的歌名/艺人去解析，不再按识别结果去搜。
      const result = await api('/api/preview', { title: match.title, artist: match.artist });
      if (token !== view.playSeq) return; // 解析期间用户换了另一行
      if (!result.ok) throw new Error(result.detail ? `${result.error || '暂无版权或暂无资源'}（${result.detail}）` : (result.error || '暂无版权或暂无资源'));
      view.player = {
        title: result.title || match.title,
        artist: result.artist || match.artist,
        cover: result.cover || match.cover,
        url: result.url,
        mismatch: Boolean(result.mismatch),
        note: result.note || '',
      };
      // 令牌要在挂 src 之前查：晚查一步的话，过期请求已经把音源挂上并
      // 开播了，紧接着 return 又没人停它 —— 声音在放，播放条却是另一首。
      if (token !== view.playSeq) return;
      audio.src = result.url;
      await audio.play();
      if (token !== view.playSeq) { audio.pause(); return; }
      view.playing = true;
    } catch (error) {
      if (token !== view.playSeq) return;
      view.player = null;
      view.playing = false;
      flash(error && error.message ? error.message : '试听失败');
    }
    render();
  }

  function stopPlayer() {
    view.playSeq += 1;
    audio.pause();
    audio.removeAttribute('src');
    view.player = null;
    view.playing = false;
    view.progress = 0;
    // 候选行的试听高亮也归零，否则下载页里会留着一行「正在试听」的假状态。
    view.candPlaying = -1;
    render();
  }

  /** 一首放完之后沿列表顺播下一首（不再有循环模式，播完最后一首就停）。
   *  跳过与当前同歌名同艺人的行 —— 列表里同一首常有多条，直接挪一行会撞上
   *  自己，playSong 判定「还是它」就变成暂停，看起来像"自动播放没反应"。 */
  async function playNextInList() {
    const list = playableRows();
    if (list.length < 2) return false;
    const at = list.findIndex((row) => isSameSong(row.song, view.player));
    for (let k = 1; k <= list.length; k += 1) {
      const idx = (at < 0 ? -1 : at) + k;
      if (idx >= list.length) return false;
      const cand = list[idx];
      if (!cand || isSameSong(cand.song, view.player)) continue;
      await playSong(cand.song);
      return true;
    }
    return false;
  }

  audio.addEventListener('ended', () => {
    // 不用 async/await 包整个回调：顺播失败时界面要立刻回到「放完了」，
    // 不能卡在「正在播放」的假状态里。
    playNextInList().then((moved) => {
      if (moved) return;
      view.playing = false;
      view.progress = 0;
      render();
    });
  });

  // 音源直链会过期（网易云 302 到 CDN，几小时后 403）。没有这条监听时，
  // 界面永远停在「在播」，点播放键也没反应 —— 用户只能关掉再点一次。
  audio.addEventListener('loadedmetadata', () => {
    // 一条新流进来说明位置应该是 0。绝大多数情况下它本来就是 0，但 WebKit
    // 在「同一个 URL 又挂了一次 src」时会保留上一次的 currentTime ——
    // 那正是「再放一遍这首歌，一点就到底」的另一条路。这里显式归零。
    if (Number(audio.currentTime) > 0.5) {
      try { audio.currentTime = 0; } catch { /* metadata 竞态，忽略 */ }
    }
    view.progress = 0;
    paintProgress(0);
  });

  audio.addEventListener('error', () => {
    if (!view.player || !view.player.url) return;
    const dead = view.player;
    view.playing = false;
    // 把失效的直链丢掉。留着它的话，用户按提示「重试一次」时点播放键，
    // playSong 会命中「同一首歌 + 有 url」的分支，原样重播那个 403 的
    // 地址 —— 提示里承诺的重试根本不会发生。清掉 url 后下次点击会重新
    // 走 /api/preview 换一条新链接。
    view.player = { ...dead, url: '', note: '音源已失效，点播放重新获取' };
    // 正版那条也会死：网易云直链是带 expi 的签名，20 分钟就过期；CDN 边缘
    // 节点偶尔还会对 authSecret 残留回 403。这时候让用户对着一整条播放条
    // 反复点播放，和「识别成功却放不出声」是同一件事。
    // 还有别的音源就自动顺延一条（会走正常的 loading 形态），整张清单都
    // 试过了才把错误摆到脸上。计数按「歌名+艺人」归零，换歌重新开始，
    // 同一首最多自动跳 versionCount 次，不会打转。
    const total = Number(dead.versionCount) || 0;
    const at = Number(dead.versionIndex) || 0;
    const q = dead.query || { title: dead.title, artist: dead.artist };
    const key = (q.title || '') + '|' + (q.artist || '');
    const tried = view.errSkip && view.errSkip.key === key ? view.errSkip.n : 0;
    if (total > 1 && tried < total - 1) {
      view.errSkip = { key, n: tried + 1 };
      flash('这条音源放不出来，换下一条');
      render();
      playVersion({
        title: q.title,
        artist: q.artist,
        artwork_url: dead.cover,
        netease_id: dead.netease_id || '',
        duration_ms: Number(dead.duration_ms) || 0,
      }, (at + 1) % total);
      return;
    }
    flash('音源加载失败：链接可能已过期，点播放重新获取');
    render();
  });
  // Only one save panel may be up at a time: window.__miPickResult is a single
  // global slot, so a second postMessage overwrote the first callback and left the
  // first promise pending forever (which froze every later button).
  let picking = false;
  // Always go through runtime/bin/SavePanel.app. The in-app sheet is hosted by
  // the shared "Open and Save Panel Service" process, which drops the panel the
  // moment you switch folders in the Where popup — the sheet vanishes and the
  // click looks ignored. The standalone helper has no such state, and being a
  // real bundle it also renders AppKit's own strings in Chinese.
  let preferServer = window.__miPreferServer !== false;

  /**
   * Resolves { path, defaultDirectory } when the user picks, null when they
   * cancel, and undefined when a panel is already open (caller should ignore).
   */
  // Backend fallback: the host app spawns runtime/bin/save-panel, a standalone
  // NSSavePanel helper, and answers with the chosen path. Slower to appear but it
  // works even when the in-app sheet declines to open.
  function pickViaServer({ defaultName, directory }) {
    return api('/api/save-path', { defaultName, directory })
      .then((result) => {
        if (!result || !result.ok || result.cancelled || !result.path) return null;
        return { path: String(result.path), defaultDirectory: result.defaultDirectory || dirOf(result.path) };
      })
      .catch(() => null);
  }

  function pickSavePath({ defaultName, directory }) {
    if (picking) return Promise.resolve(undefined);
    picking = true;
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        picking = false;
        if (timer) { window.clearTimeout(timer); timer = 0; }
        window.__miPickResult = null;
        resolve(value);
      };
      const armTimer = () => {
        if (timer) window.clearTimeout(timer);
        // If the web view is gone the native side never injects the callback, so
        // release the lock on a timer instead of hanging.
        timer = window.setTimeout(() => finish(null), 180000);
      };
      // The in-app sheet is attached to the popover window. Once the native side has
      // run its sheet once, its panelShown flag can stay stuck and later clicks are
      // answered with a silent nil (or nothing at all) -- the button looks dead until
      // the app restarts. runtime/bin/save-panel is a standalone NSSavePanel process
      // with no such state, so after the first in-app failure we stay on it for the
      // rest of the session. Set __miPreferServer = true to skip the sheet outright.
      const bridge = window.__miPreferServer !== true && !preferServer
        && window.webkit && window.webkit.messageHandlers
        && window.webkit.messageHandlers.miSavePath;
      if (!bridge) { pickViaServer({ defaultName, directory }).then(finish); return; }
      const openedAt = Date.now();
      window.__miPickResult = (value) => {
        if (value) {
          finish({ path: String(value), defaultDirectory: dirOf(value) });
          return;
        }
        // The native sheet answers nil *without showing anything* once its host
        // panel is no longer on screen — that is every click after the first one,
        // and it looks like "the button stopped working". Nobody dismisses a save
        // panel in under 400 ms, so a blitz-nil means no sheet ever appeared:
        // retry through the backend helper instead of reporting a cancel.
        if (Date.now() - openedAt < 400) {
          window.__miPickResult = null;
          preferServer = true;
          pickViaServer({ defaultName, directory }).then(finish);
          return;
        }
        finish(null);
      };
      armTimer();
      try {
        bridge.postMessage({ defaultName: defaultName || '', directory: directory || '' });
      } catch {
        pickViaServer({ defaultName, directory }).then(finish);
      }
    });
  }

  audio.addEventListener('timeupdate', () => {
    if (!audio.duration) return;
    view.progress = audio.currentTime / audio.duration;
    paintProgress(view.progress);
    // 歌词面板自己的进度条/时间由 syncLyricsTime 一并更新，这里不再重复写一份
    syncLyricsTime(false);
  });

  function paintProgress(ratio) {
    const track = playerEl && playerEl.querySelector('.mi-track');
    if (!track) return;
    const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
    const fill = track.querySelector('i');
    if (fill) fill.style.width = pct + '%';
    // 拖动中不要覆盖手指位置：wireSeek 会在 pointermove 里自己写 --knob
    if (!track.classList.contains('is-drag')) track.style.setProperty('--knob', pct + '%');
    const cur = Number(audio.currentTime) || 0;
    const dur = Number(audio.duration) || 0;
    track.setAttribute('aria-valuenow', String(Math.round(pct)));
    track.setAttribute('aria-valuetext', dur ? mmss(cur) + ' / ' + mmss(dur) : Math.round(pct) + '%');
    // 时间是轨道的读数，和轨道同一处更新，绝不各走一套计时
    const curEl = playerEl.querySelector('.mi-p-time[data-cur]');
    if (curEl) curEl.textContent = mmss(cur);
    const durEl = playerEl.querySelector('.mi-p-time[data-dur]');
    if (durEl) durEl.textContent = dur ? mmss(dur) : '--:--';
  }

  /** 面板底部那行网易云账号状态。 */
  function ncmAccountHtml() {
    const nc = (view.state && view.state.netease) || null;
    // 扫码这条链路全程走本地后端的 HTTP 接口，不再依赖那个原生 helper，
    // 所以这里没有「缺少登录组件」的灰键了 —— 那个禁用态在 helper 缺了
    // 的时候，会把整台机器上唯一能登录的入口一起抹掉。
    // 等待扫码期间这一行仍然在：浮层被收起来时，这里是回去继续等的地方。
    if (view.ncmLogin) {
      return '<div class="mi-account is-waiting"><button data-act="ncm-login">' + ICON.cloud(12) + '<span>正在等待扫码，点这里继续</span></button></div>';
    }
    // 已登录也要留一行。以前登录成功就整行消失，结果最常见的那个场景被堵死了：
    // 机器上留着的是个没会员的号（vipType 不是有效会员，会员曲一律 -110），
    // 用户想换自己的黑胶号，却连入口都看不到，只能删凭据文件。
    // 所以改成一条安静的状态行 —— 不再是红色告警，但点得开、能换号。
    if (nc && nc.loggedIn) {
      const who = nc.nickname || '已登录';
      return '<div class="mi-account is-on"><button data-act="ncm-login">' + ICON.cloud(12) + '<span>已登录：' + esc(who) + ' · 换账号</span></button></div>';
    }
    if (!nc) return '';
    return '<div class="mi-account"><button data-act="ncm-login">' + ICON.cloud(12) + '<span>登录网易云，可下载原曲与无损</span></button></div>';
  }

  /* ---------- 网易云扫码登录（面板内浮层） ----------
     以前登录是后端 spawn 一个原生 WKWebView 小窗（bin/ncm-login）去扫码：
     窗口在 App 外面，用户扫完不知道成没成，失败时连原因都带不回来，而且
     那个 helper 缺了就没有任何登录入口。现在整条链路搬进面板：

       后端建 key + 把登录 URL 编成二维码矩阵
         → 这里画成 SVG
         → 每 2 秒问一次「扫了没」
         → 803 时后端直接写凭据并热更新内存（不用重启 App 就能放会员曲）

     二维码有寿命（一分多钟就过期），过期不是错误而是常态：自动换一张并在
     状态行里说明。用户举着一张死码反复对，只会以为软件坏了。 */
  const NCM_STATE_TEXT = {
    loading: '正在生成二维码…',
    wait: '用网易云音乐 App 扫一扫',
    scanned: '已扫码，请在手机上点「确认登录」',
    risk: '没拿到登录凭据，正在换新码…',
    expired: '二维码过期了，已自动换一张',
    done: '登录成功',
    error: '连不上网易云，点「换一张」重试',
  };

  /** 模块矩阵 → 一个 <path>。每个深色模块一条 M/h/v/h/z，
   *  比 size² 个 <rect> 轻得多；2 格静区是必须的，四边不留白最常见的结果
   *  就是「明明画得很清楚，手机就是不认」。 */
  function qrSvg(qr) {
    const quiet = 2;
    const span = qr.size + quiet * 2;
    let d = '';
    for (let y = 0; y < qr.size; y += 1) {
      const row = qr.rows[y];
      let x = 0;
      while (x < qr.size) {
        if (row[x] !== '1') { x += 1; continue; }
        const start = x;
        while (x < qr.size && row[x] === '1') x += 1;
        d += 'M' + (start + quiet) + ' ' + (y + quiet) + 'h' + (x - start) + 'v1h-' + (x - start) + 'z';
      }
    }
    return '<svg viewBox="0 0 ' + span + ' ' + span + '" shape-rendering="crispEdges" aria-hidden="true">' +
      '<rect width="' + span + '" height="' + span + '" fill="#ffffff"/>' +
      '<path d="' + d + '" fill="#121216"/>' +
    '</svg>';
  }

  function buildNcmQr() {
    const el = document.createElement('div');
    el.className = 'mi-qr-scrim';
    el.dataset.act = 'qr-scrim';
    el.innerHTML =
      '<div class="mi-qr">' +
        '<div class="mi-qr-hd">' +
          '<div class="mi-qr-ic">' + ICON.scan(15) + '</div>' +
          '<div class="mi-qr-tx"><div class="mi-qr-n">登录网易云音乐</div><div class="mi-qr-s" data-sub></div></div>' +
          '<button class="mi-ico" data-act="ncm-close" title="关闭" aria-label="关闭">' + ICON.close(13) + '</button>' +
        '</div>' +
        '<div class="mi-qr-body">' +
          '<div class="mi-qr-code" data-code><div class="mi-qr-wait"><span class="mi-p-spin"></span></div></div>' +
          '<div class="mi-qr-state" data-state data-tone="">正在生成二维码…</div>' +
          '<div class="mi-qr-hint">登录后会员曲与无损音源立刻可用；密码不会经过这台软件，只保存登录票据。</div>' +
        '</div>' +
        '<div class="mi-qr-foot">' +
          '<button class="mi-qr-btn" data-act="ncm-refresh">' + ICON.refresh(12) + '<span>换一张</span></button>' +
          '<button class="mi-qr-btn" data-act="ncm-copy">' + ICON.copy(12) + '<span>复制链接</span></button>' +
          // 已登录时才有：这台机器上留着的可能是个没会员的号，换号必须点得动，
          // 否则用户只能去删 ~/.dsh/music-id/netease.json。
          '<button class="mi-qr-btn mi-qr-out" data-act="ncm-logout" hidden>退出当前账号</button>' +
        '</div>' +
      '</div>';
    return el;
  }

  function fillNcmQr() {
    const st = view.ncmLogin;
    if (!ncmQrEl || !st) return;
    const nc = (view.state && view.state.netease) || null;
    const sub = ncmQrEl.querySelector('[data-sub]');
    const code = ncmQrEl.querySelector('[data-code]');
    const state = ncmQrEl.querySelector('[data-state]');
    if (sub) {
      sub.textContent = st.status === 'done'
        ? (nc && nc.nickname ? '已登录：' + nc.nickname : '已登录')
        : '扫完在手机上确认，这里会自动继续';
    }
    // 二维码只在 key 变了才重建：每 2 秒重画一次 SVG，整块图会在高分屏上
    // 重新栅格化，看起来像在闪。
    const codeSig = st.qr ? st.key + ':' + st.qr.size : '';
    if (code && codeSig !== ncmQrCodeSig) {
      ncmQrCodeSig = codeSig;
      if (st.qr) code.innerHTML = qrSvg(st.qr);
      else code.innerHTML = '<div class="mi-qr-wait"><span class="mi-p-spin"></span></div>';
    }
    if (state) {
      state.textContent = st.note || st.error || NCM_STATE_TEXT[st.status] || NCM_STATE_TEXT.wait;
      state.dataset.tone = st.status === 'done' ? 'ok'
        : (st.status === 'error' || st.status === 'risk') ? 'warn'
          : st.status === 'scanned' ? 'live' : '';
    }
    // is-done / is-idle 挂在卡片上而不是 scrim 上：CSS 里这两条规则的作用域
    // 是 .mi-qr（卡片），挂到外层 scrim 上永远匹配不到，样式等于没写。
    const out = ncmQrEl.querySelector('[data-act="ncm-logout"]');
    if (out) {
      out.hidden = !(nc && nc.loggedIn);
      out.disabled = Boolean(st.busy);
    }
    const card = ncmQrEl.querySelector('.mi-qr');
    if (card) {
      card.classList.toggle('is-done', st.status === 'done');
      // 等待扫码的几十秒里码面必须还在动：静止的图会被当成「卡住了」，
      // 而这个呼吸只动 box-shadow，不碰浮层材质的 opacity。
      card.classList.toggle('is-idle', st.status !== 'done' && st.status !== 'scanned');
    }
  }

  /** 问后端「扫了没」。串行：上一次回来才发下一次，绝不叠请求。 */
  function ncmQrTick(delay) {
    window.clearTimeout(ncmQrTimer);
    ncmQrTimer = 0;
    if (!view.ncmLogin) return;
    ncmQrTimer = window.setTimeout(async () => {
      const st = view.ncmLogin;
      if (!st || !st.key || st.status === 'done') return;
      try {
        const res = await api('/api/netease/qr/poll', { key: st.key });
        // 换码或关窗之后，这一次的答案已经过时，整包丢弃。
        if (view.ncmLogin !== st) return;
        if (!res || !res.ok) throw new Error((res && res.error) || '轮询失败');
        if (res.netease) view.state = Object.assign({}, view.state || {}, { netease: res.netease });
        if (res.status === 'ok') {
          st.status = 'done';
          st.note = '';
          st.error = '';
          render();
          finishNcmLogin();
          return;
        }
        if (res.status === 'expired' || res.status === 'risk') {
          // 过期是常态（一张码一分多钟）；risk 是「扫了也确认了，但没拿到票」，
          // 极少见。两种都自动换新码，说法分开 —— 用户得知道不是自己扫错了。
          if (res.status === 'risk') console.warn('[netease] 扫码成功但没拿到凭据', res.detail || {});
          await ncmQrRestart(res.status === 'risk'
            ? '没拿到登录凭据，已换新码再试'
            : '上一张过期了，已换新码');
          return;
        }
        st.status = res.status === 'scanned' ? 'scanned' : 'wait';
        st.note = '';
        st.error = '';
        render();
        ncmQrTick(res.status === 'scanned' ? 1400 : 2200);
      } catch (error) {
        if (view.ncmLogin !== st) return;
        // 一次网络抖动不该把二维码判死：退到慢速重试，文案说清在重试。
        st.error = '网络抖了一下，正在重试…';
        render();
        ncmQrTick(4000);
      }
    }, delay);
  }

  async function ncmQrRestart(note) {
    const st = view.ncmLogin;
    if (!st) return;
    window.clearTimeout(ncmQrTimer);
    ncmQrTimer = 0;
    st.status = 'loading';
    st.qr = null;
    st.note = note || '';
    st.error = '';
    render();
    try {
      const res = await api('/api/netease/qr/start', {});
      if (view.ncmLogin !== st) return;
      if (!res || !res.ok) throw new Error((res && res.error) || '拿不到二维码');
      // 后端先问了一句「这个壳里是不是已经登录了」——登过的人不该再扫一次。
      if (res.loggedIn) {
        if (res.netease) view.state = Object.assign({}, view.state, { netease: res.netease });
        st.status = 'done';
        st.qr = null;
        st.note = '';
        st.error = '';
        render();
        finishNcmLogin();
        return;
      }
      st.key = res.key;
      st.url = res.url;
      st.qr = res.qr;
      st.status = 'wait';
      st.note = note || '';
      render();
      // 换新码的提示留 2.6 秒就够了：一直挂着会让人以为码还是旧的。
      window.setTimeout(() => {
        if (view.ncmLogin !== st || !st.note) return;
        st.note = '';
        render();
      }, 2600);
      ncmQrTick(2000);
    } catch (error) {
      if (view.ncmLogin !== st) return;
      st.status = 'error';
      st.error = (error && error.message) || '拿不到二维码';
      render();
    }
  }

  async function finishNcmLogin() {
    flash('已登录网易云，会员曲与无损可用');
    announce('已登录网易云');
    await refresh();
    // 成功页留一下再收：直接闪退会让人怀疑到底成没成。
    window.setTimeout(() => {
      if (view.ncmLogin && view.ncmLogin.status === 'done') closeNcmLogin();
    }, 1400);
    // 下载页正开着就重新解析一次，让无损候选立刻出现在顶部。
    const dl = view.download;
    if (dl && dl.song) openDownload(dl.song).catch(() => {});
  }

  function closeNcmLogin() {
    if (!view.ncmLogin) return;
    window.clearTimeout(ncmQrTimer);
    ncmQrTimer = 0;
    view.ncmLogin = null;
    render();
  }

  async function ncmCopyUrl() {
    const st = view.ncmLogin;
    if (!st || !st.url) { flash('二维码还没生成好'); return; }
    try {
      await navigator.clipboard.writeText(st.url);
      flash('登录链接已复制');
    } catch {
      flash('复制失败，请手动选择');
    }
  }

  /** 退出当前网易云账号。凭据是后端清的（clearCred + credCache = null），
   *  清完立刻 render，底部那行就从「已登录」回到「登录网易云」。
   *
   *  不要求浮层开着：右键菜单里直接退出登录时 view.ncmLogin 是 null，
   *  以前这里第一行就 return，菜单点了没反应。 */
  async function ncmLogout(opts) {
    const st = view.ncmLogin;
    if (st && st.busy) return;
    if (st) { st.busy = true; render(); }
    try {
      const res = await api('/api/netease/logout', {});
      if (res && res.netease) view.state = Object.assign({}, view.state || {}, { netease: res.netease });
      flash('已退出网易云，换号请重新扫码');
      announce('已退出网易云');
    } catch (error) {
      flash((error && error.message) || '退出失败');
    }
    if (st && view.ncmLogin === st) {
      st.busy = false;
      // 菜单里的「切换账号」紧接着就要开一张新码，这一步交给它自己，
      // 免得先闪一张码再换一张。
      if (!(opts && opts.noRestart)) {
        // 退出之后这张码就没意义了，重开一张新的给下一个人扫。
        await ncmQrRestart('');
        return;
      }
    }
    render();
  }

  function ncmLogin() {
    // 已经在等就别再建一张：两张码同时轮询，先扫到的那张会被后一张覆盖。
    if (view.ncmLogin) return;
    view.ncmLogin = { key: '', url: '', qr: null, status: 'loading', error: '', note: '', busy: false };
    render();
    ncmQrRestart('');
  }

  /** 换号 = 先退干净再开新码。
   *  直接开新码是不行的：后端的 /qr/start 会先探一句「这个壳里是不是已经
   *  登录过」，登过就直接返回 loggedIn，浮层里显示「登录成功」，用户根本
   *  看不到二维码，以为点了没反应。 */
  async function ncmSwitch() {
    if (view.ncmLogin) { flash('先扫完手上这张码'); return; }
    const nc = (view.state && view.state.netease) || null;
    if (nc && nc.loggedIn) await ncmLogout({ noRestart: true });
    ncmLogin();
  }

  /** 右键菜单里的网易云账号段。登录入口就藏在这里：面板底部那一行只负责
   *  「提示」，账号管理（换号 / 退出）不该常驻占一行。 */
  function ncmMenuHtml(withSep) {
    const nc = (view.state && view.state.netease) || null;
    // 后端没给登录态（老版本、或者接口挂了）时什么都不加：点出来也只会报错。
    if (!nc) return '';
    const sep = withSep ? '<div class="mi-menu-sep" role="separator"></div>' : '';
    if (view.ncmLogin) {
      return sep + '<button data-act="ncm-login" role="menuitem">继续等待扫码…</button>';
    }
    if (nc.loggedIn) {
      const who = nc.nickname ? '（' + nc.nickname + '）' : '';
      return sep +
        '<button data-act="ncm-switch" role="menuitem">切换网易云账号' + esc(who) + '</button>' +
        '<button data-act="ncm-logout" role="menuitem" data-tone="err">退出网易云登录</button>';
    }
    return sep + '<button data-act="ncm-login" role="menuitem">登录网易云…</button>';
  }

  function renderNcmLogin() {
    const st = view.ncmLogin;
    if (!st) {
      if (ncmQrEl) {
        const el = ncmQrEl;
        ncmQrEl = null;
        ncmQrCodeSig = '';
        window.clearTimeout(ncmQrTimer);
        ncmQrTimer = 0;
        el.style.pointerEvents = 'none';
        dematerialize(el, () => el.remove(), { velocity: -2.2, response: 0.28 });
      }
      return;
    }
    if (!ncmQrEl) {
      ncmQrEl = buildNcmQr();
      overlay.appendChild(ncmQrEl);
      fillNcmQr();
      materialize(ncmQrEl, { response: 0.44, dampingRatio: 0.9 });
      return;
    }
    fillNcmQr();
  }

  /** 把网易云解析结果拼成一条候选，格式与聚合站候选同构，UI 只靠 kind 分流。 */
  function neteaseMatch(info) {
    const bitrate = Number(info.bitrate) || 0;
    const formats = info.lossless
      ? [{ format: 'flac', bitrate: String(bitrate || 851602), size: String(info.size || '') },
         { format: 'mp3', bitrate: '320000', size: '' }]
      : [{ format: 'mp3', bitrate: String(bitrate || 320000), size: String(info.size || '') }];
    return {
      kind: 'netease',
      title: (view.download && view.download.song && view.download.song.title) || '',
      artist: (view.download && view.download.song && view.download.song.artist) || '',
      cover: (view.download && view.download.song && view.download.song.artwork_url) || '',
      formats,
    };
  }

  async function openDownload(song) {
    // 开下载页就取消「新结果自动摊开歌词」的延时，不然 1 秒后歌词会盖在下载页上。
    window.clearTimeout(view.autoLyricsTimer);
    view.autoLyricsTimer = 0;
    // 歌词浮层 z-index 34、下载页 30 —— 从歌词面板点「下载这一版」时，
    // 下载页会老老实实打开，但被歌词盖在底下，用户看到的是「点了没反应」。
    // 这里先收掉歌词（它开着时本来也没有别的入口能点到下载）。
    if (view.lyrics) { view.lyrics = null; render(); }
    // 下载页直接读一版最新会话：轮询是 30s 一次，用户刚登录完就点下载时
    // view.state 往往还是旧的，会误报「未登录网易云」。
    let ncState = (view.state && view.state.netease) || null;
    if (!ncState || !ncState.loggedIn) {
      await refresh();
      ncState = (view.state && view.state.netease) || ncState;
    }
    const hasId = Boolean(song && song.netease_id);
    const loggedIn = Boolean(ncState && ncState.loggedIn);
    // 1.9.18 起不再拿「有没有 netease_id」当判据。识别结果没带 id（AudD /
    // ACRCloud 那两条路），或者那个 id 对应的版本下架了，都可以按歌名+艺人
    // 回查一次 —— 用户在网易云 App 里搜得到，面板却说没有音源，就是这里漏的。
    // 只有「没登录」才真的没法碰网易云。
    const canNcm = loggedIn;
    const pending = canNcm
      ? { state: 'probing' }
      : { state: 'off', loginable: true, note: ncState && ncState.available ? '未登录网易云，只能下第三方音源' : '缺少登录组件，只能下第三方音源' };
    // 只停「上一页留下的候选试听」，不停主播放条 —— 用户开下载页是为了
    // 存歌，把正在听的音乐掐掉是另一回事。candPlaying 归零是为了不让
    // 上一轮的试听高亮留在这一页上。
    if (view.candPlaying >= 0 && view.playing) stopPlayer();
    view.candPlaying = -1;
    view.download = {
      song,
      keyword: [song.title, song.artist].filter(Boolean).join(' '),
      loading: true,
      matches: [],
      index: 0,
      format: 'flac',
      bitrate: '',
      dir: (view.state && view.state.defaultDirectory) || '',
      name: '',
      done: null,
      busy: false,
      error: '',
      netease: pending,
    };
    render();

    // 两条线并行：网易云解析通常比聚合站检索快，但任何一条先回来都不该等另一条。
    // 有 id 走 resolve（识别接口给的 id 天生精确）；没 id 直接走 match。
    // resolve 失败（下架 / 只剩翻唱）再补一次 match —— 这一步以前完全没有，
    // 所以「网易云 App 里明明搜得到」的歌会被判成没有音源。
    const matchBody = () => ({
      title: song.title,
      artist: song.artist,
      duration: Math.max(0, Math.round((Number(song.duration_ms) || 0) / 1000)),
    });
    const safe = (job) => job.catch((error) => ({ ok: false, error: error && error.message ? error.message : '请求失败' }));
    const jobs = [safe(api('/api/search', { title: song.title, artist: song.artist }))];
    if (canNcm) jobs.push(hasId ? safe(api('/api/netease/resolve', { id: song.netease_id })) : safe(api('/api/netease/match', matchBody())));
    const [searchResult, firstNcm] = await Promise.all(jobs);

    if (!view.download || view.download.song !== song) return; // 用户在等待期间关掉了面板

    let ncm = firstNcm;
    let ncmJob = canNcm ? (hasId ? 'resolve' : 'match') : 'none';
    if (canNcm && hasId && !(ncm && ncm.ok)) {
      const retry = await safe(api('/api/netease/match', matchBody()));
      if (!view.download || view.download.song !== song) return;
      if (retry && retry.ok) { ncm = retry; ncmJob = 'match'; }
    }

    const matches = [];
    let netease = pending;
    if (canNcm && ncm && ncm.ok) {
      // 回查拿到的 id 要回填到歌上：点下载、拿歌词、列表里二次打开都靠它，
      // 否则每次都要重新搜一遍，而且每次都可能挑到另一个版本。
      if (ncm.id && ncm.id !== song.netease_id) song = { ...song, netease_id: String(ncm.id) };
      matches.push(neteaseMatch(ncm));
      netease = { state: 'ready', type: ncm.type, size: ncm.size || 0, bitrate: ncm.bitrate, matched: ncmJob === 'match' };
    } else if (canNcm) {
      const code = ncm && ncm.code;
      // 「缺登录态」不是失败，是还没开始：要给一颗登录按钮，否则用户看着
      // 「原唱这条需要登录网易云才能拿到音频」却没有任何可点的东西。
      // 以前这里对所有 fail 都给 loginable，只有 no-login 例外 —— 恰好反过来。
      if (code === 'no-login') {
        netease = { state: 'off', loginable: true, note: (ncm && ncm.error) || '登录网易云后可以下载原唱' };
      } else {
        netease = {
          state: 'fail',
          loginable: false,
          note: (ncm && ncm.error) || '解析失败',
        };
      }
    }

    const aggregator = (searchResult && searchResult.ok ? (searchResult.matches || []) : []);
    aggregator.forEach((entry) => matches.push(entry));

    if (!matches.length) {
      const why = (searchResult && searchResult.error) || '没有找到可下载的音源';
      view.download = { ...view.download, loading: false, matches: [], error: why, netease };
      render();
      return;
    }

    const first = matches[0];
    const format = first.kind === 'netease'
      ? (first.formats[0] ? first.formats[0].format : 'flac')
      : ((first.formats || []).some((entry) => entry.format === 'flac') ? 'flac' : 'mp3');
    const picked = (first.formats || []).find((entry) => entry.format === format);
    view.download = {
      ...view.download,
      // 回查拿到的 netease_id 要跟着换进面板里的这首 —— doDownload 读的是
      // dl.song.netease_id，不换的话下次还要服务端再搜一遍。
      song,
      loading: false,
      matches,
      index: 0,
      format,
      bitrate: picked ? String(picked.bitrate) : '',
      name: fileName(song.title, song.artist, format),
      keyword: (searchResult && searchResult.keyword) || view.download.keyword,
      netease,
    };
    render();
  }

  function fileName(title, artist, format) {
    const clean = (value) => String(value || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
    return `${clean(title)} - ${clean(artist)}.${format}`.replace(/^\s*-\s*/, '').trim();
  }

  function baseName(target) {
    return String(target || '').split('/').pop() || '';
  }

  function shortDir(dir) {
    const raw = String(dir || '');
    const value = raw.replace(/\/+$/, '');
    // "/" trims down to an empty string; keep the root visible instead of blank.
    if (!value) return raw.startsWith('/') ? '/' : '';
    const parts = value.split('/').filter(Boolean);
    if (parts.length === 0) return '/';
    return parts[parts.length - 1] || '/';
  }

  function targetPath(dl) {
    if (!dl) return '';
    const name = String(dl.name || '').trim();
    if (!name) return '';
    if (name.startsWith('/')) return name;
    const raw = String(dl.dir || '');
    // Stripping trailing slashes turns the root directory into an empty string,
    // which silently produced a relative path and made the server reject it.
    const trimmed = raw.replace(/\/+$/, '');
    const dir = trimmed || (raw.startsWith('/') ? '/' : '');
    if (!dir) return name;
    return dir === '/' ? `/${name}` : `${dir}/${name}`;
  }

  function dirOf(target) {
    const value = String(target || '');
    const index = value.lastIndexOf('/');
    if (index < 0) return '';
    if (index === 0) return '/';
    return value.slice(0, index);
  }

  // 下载进度轮询：/api/download 是一次性 await，但文件是分块写进 <name>.part 的，
  // 后端把那个文件的大小报回来就是真实进度。轮询期间按钮上直接显示百分比，
  // 用户才分得清"在下"还是"卡死"——大 FLAC 要走十几秒以上。
  function startDownloadProgress(button) {
    const label = button ? button.textContent : '下载中…';
    let stop = false;
    (async () => {
      const started = Date.now();
      let lastBytes = 0;
      let lastTick = Date.now();
      while (!stop) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (stop) break;
        let info = null;
        try {
          info = await api('/api/download-progress');
        } catch (error) {
          continue;
        }
        if (!info || !info.active) {
          // 后端已经收工，但下载请求本身还没回来（写盘收尾）——保持文字不动。
          if (Date.now() - started > 4000) break;
          continue;
        }
        const bytes = Number(info.bytes) || 0;
        const expected = Number(info.expected) || 0;
        const now = Date.now();
        const speed = ((bytes - lastBytes) / Math.max(0.001, (now - lastTick) / 1000));
        lastBytes = bytes; lastTick = now;
        if (!button || !button.isConnected) continue;
        if (expected > 0) {
          const pct = Math.min(100, Math.max(0, Math.round((bytes / expected) * 100)));
          button.textContent = '下载中 ' + pct + '%';
        } else if (bytes > 0) {
          button.textContent = '下载中 ' + fmtSize(bytes);
        } else {
          button.textContent = label;
        }
        if (speed > 0 && expected > 0) button.title = fmtSize(bytes) + ' / ' + fmtSize(expected) + ' · ' + fmtSize(speed) + '/s';
      }
    })();
    return () => { stop = true; };
  }

  async function doDownload() {
    const dl = view.download;
    if (!dl || dl.busy) return;
    // 这一页的「生命周期编号」。用户中途关页会把它 +1，下面的续体就不写回了。
    const token = view.downloadSeq;
    const match = dl.matches[dl.index];
    // 以前这里直接 return —— 用户在「音源还在检索」或「一个都没搜到」时点下载，
    // 点了完全没有反应，看起来就像坏了。现在给一句明确的提示。
    // 没 id 也能下：服务端会按歌名+艺人回查网易云。只有「没登录且聚合站也没搜到」
    // 才是真的没路可走。
    const ncmReady = Boolean(dl.netease && dl.netease.state === 'ready');
    if (!match && !dl.song.netease_id && !ncmReady) {
      if (dl.loading) flash('音源还在检索，稍等一下再点');
      else flash(dl.error || '没有可用的音源，换一首歌试试');
      return;
    }
    dl.busy = true;
    const dlButton = root.querySelector('[data-act="do-download"]');
    if (dlButton) { dlButton.disabled = true; dlButton.textContent = '下载中…'; }
    // 真进度：文件是分块落到 <name>.part 的，后端把那个文件的大小报回来就是
    // 真实百分比。没有它的话这几十秒里界面上只有一个不动的「下载中…」，
    // 大 FLAC 用户根本分不清是在下还是卡死了。
    const progress = startDownloadProgress(dlButton);
    try {
      const result = await api('/api/download', {
        title: dl.song.title,
        artist: dl.song.artist,
        // 服务端在 id 失效时会按歌名+艺人回查一次，时长用来挑对版本（秒）。
        duration: Math.max(0, Math.round((Number(dl.song.duration_ms) || 0) / 1000)),
        match,
        format: dl.format,
        bitrate: dl.bitrate,
        path: targetPath(dl),
        // 只要这首有网易云 id 就带上；服务端会自己判断凭据是否还在、版本还能不能下发，
        // 失败再按歌名回查，最后才回落聚合站。
        neteaseId: dl.song.netease_id || '',
      });
      if (typeof progress === 'function') progress();
      // 页面已经被用户关掉了就别再把结果写回去 —— 先判再写，判晚了
      // view.download 已经被赋上新对象，关掉的下载页自己就弹回来了。
      if (token !== view.downloadSeq) return;
      if (!result.ok) throw new Error(result.error || '下载失败');
      // 不要拿闭包里的旧 dl 整块回写：下载那几十秒里用户可能已经换了版本/音质，
      // 回写旧快照会把他的选择一起撤销（界面看起来像「自己弹回上一版」）。
      const base = view.download || dl;
      view.download = { ...base, busy: false, error: '', done: { path: result.path || targetPath(dl), bytes: result.bytes, source: result.source || '', format: result.format || '' } };
      // logo 先打一个绿勾，下载完的反馈在面板顶部也能看见，不只是一行小字
      markEvent('done', 2000);
      announce('已保存 ' + baseName((view.download && view.download.done && view.download.done.path) || ''));
      syncMark();
      if (window.AuditIDSfx) window.AuditIDSfx.saved();
      const foot = root.querySelector('.mi-sheet-foot');
      if (foot) foot.innerHTML = footHtml(view.download);
      fillSheet(view.download);
    } catch (error) {
      if (typeof progress === 'function') progress();
      if (token !== view.downloadSeq) return;
      const base = view.download || dl;
      view.download = { ...base, busy: false, done: null, error: '', failed: (error && error.message) || '下载失败' };
      markEvent('failed', 1700);
      syncMark();
      // 下载失败以前完全没声音，只剩一行 2 秒就消失的 toast。
      if (window.AuditIDSfx) window.AuditIDSfx.failed();
      if (dlButton) { dlButton.disabled = false; dlButton.textContent = '下载'; }
      flash(error && error.message ? error.message : '下载失败');
      fillSheet(view.download);
    }
  }

  function selectCandidate(index) {
    const dl = view.download;
    if (!dl) return;
    // 正在下载时锁住版本：否则下载完回写的是另一版，用户以为「下错了」。
    if (dl.busy) { flash('正在下载，等这一版完成再换'); return; }
    const match = (dl.matches || [])[index];
    if (!match) return;
    const all = match.formats || [];
    const flac = all.find((entry) => entry.format === 'flac');
    const mp3 = all.filter((entry) => entry.format === 'mp3').sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
    const formats = [flac, mp3].filter(Boolean);
    const pick = formats.find((entry) => entry.format === dl.format) || formats[0] || null;
    const format = pick ? pick.format : dl.format;
    const next = { ...dl, index, format, bitrate: pick ? String(pick.bitrate) : '', done: null, failed: '' };
    if (!dl.edited) next.name = fileName(match.title, match.artist, format);
    view.download = next;
    announce('已选 ' + (match.title || '') + (format ? '，' + String(format).toUpperCase() : ''));
    root.querySelectorAll('.mi-cand').forEach((el) => {
      const on = Number(el.dataset.index) === index;
      el.dataset.on = on ? '1' : '0';
      el.setAttribute('aria-selected', on ? 'true' : 'false');
      const radio = el.querySelector('.mi-radio');
      if (radio) radio.textContent = on ? '✓' : '';
      el.querySelectorAll('.mi-pb').forEach((btn) => {
        btn.classList.toggle('is-on', Number(btn.dataset.index) === view.candPlaying && view.playing);
        btn.title = Number(btn.dataset.index) === view.candPlaying && view.playing ? '暂停试听' : '试听这一版';
        btn.innerHTML = Number(btn.dataset.index) === view.candPlaying && view.playing ? ICON.pause(11) : ICON.play(11);
      });
    });
    const input = root.querySelector('#mi-name');
    if (input) { input.value = next.name; input.title = targetPath(next); }
    // 底部那一行是「选中版本的属性」，切版本必须整块重画。
    const foot = root.querySelector('.mi-sheet-foot');
    if (foot) foot.innerHTML = footHtml(next);
  }

  // 双击一行 = 直接播这一版。单击是「选中/展开」，双击是「现在就听」——
  // 鼠标用户的本能，之前完全没实现。
  root.addEventListener('dblclick', async (event) => {
    const row = event.target.closest('.mi-row.is-song');
    if (!row || event.target.closest('[data-act]')) return;
    const item = findRow(row.getAttribute('data-row'));
    if (item && item.song) {
      event.preventDefault();
      await playSong(item.song);
    }
  });

  // 右键一行 = 小菜单（试听 / 看歌词 / 下载 / 在 Finder 里显示 / 复制「歌名 - 艺人」）。
  // 这些动作原来都只能靠悬停才出现的三个小图标，触控板和读屏都够不着。
  function closeRowMenu() {
    const open = overlay.querySelector('.mi-menu');
    if (open) open.remove();
  }
  root.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.mi-row');
    if (!row || !row.classList.contains('is-song')) return;
    event.preventDefault();
    closeRowMenu();
    const item = findRow(row.getAttribute('data-row'));
    if (!item || !item.song) return;
    const menu = document.createElement('div');
    menu.className = 'mi-menu';
    menu.setAttribute('role', 'menu');
    const rect = root.getBoundingClientRect();
    const x = Math.min(event.clientX - rect.left, rect.width - 176);
    menu.style.left = Math.max(6, x) + 'px';
    menu.dataset.key = item.key;
    menu.innerHTML =
      '<button data-act="play" data-id="' + esc(item.key) + '" role="menuitem">试听这一版</button>' +
      '<button data-act="lyrics" data-id="' + esc(item.key) + '" role="menuitem">看歌词</button>' +
      '<button data-act="download" data-id="' + esc(item.key) + '" role="menuitem">下载…</button>' +
      '<button data-act="copy-song" data-id="' + esc(item.key) + '" role="menuitem">复制歌名与艺人</button>' +
      '<button data-act="forget" data-id="' + esc(item.id) + '" data-key="' + esc(item.key) + '" role="menuitem" data-tone="err">从列表移除</button>' +
      ncmMenuHtml(true);
    overlay.appendChild(menu);
    // 高度按实测来：菜单项数量随登录态变（多出换号 / 退出两项），
    // 以前写死 200px，多出来的那两项会被窗口底边切掉。
    const y = Math.min(event.clientY - rect.top, rect.height - menu.offsetHeight - 12);
    menu.style.top = Math.max(6, y) + 'px';
    const first = menu.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  });
  root.addEventListener('pointerdown', (event) => {
    const menu = overlay.querySelector('.mi-menu');
    if (menu && !menu.contains(event.target)) menu.remove();
  }, true);

  root.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-act]');
    if (!target) {
      // 点面板空白处关掉播放条（用户要求去掉播放条上的关闭键）。
      // 只认"真空处"：列表滚动区、分组标题这种容器点了不算，否则
      // 想点列表里两条之间的缝就把音乐关了。
      const quiet = !event.target.closest(
        '.mi-player, .mi-row, .mi-cand, .mi-group, .mi-head, .mi-pager, button, input, .mi-sheet, .mi-lyr, .mi-qr, .mi-toast'
      );
      if (view.player && quiet && (event.target === base || event.target === root || event.target.classList.contains('mi-list'))) {
        stopPlayer();
      }
      return;
    }
    const act = target.dataset.act;
    // 除了右键菜单自己的按钮，任何点击都先把菜单收起（菜单项执行完再收）。
    if (act !== 'copy-song') closeRowMenu();
    if (act === 'scrim' && event.target !== target) return;
    // 1.9.11 起不再给每个动作配音，只有「结果」有声音（识别到 / 没结果 / 下载成 / 下载败）。
    switch (act) {
      case 'listen': await listen(); break;
      case 'cancel': cancelListen(); break;
      case 'clear': {
        // 两步确认：第一次只把按钮点成告警态，3 秒内点第二次才真的清。
        if (!view.confirmClear) {
          view.confirmClear = true;
          window.clearTimeout(view.clearTimer);
          view.clearTimer = window.setTimeout(() => { view.confirmClear = false; render(); }, 3000);
          render();
          announce('再点一次确认清空全部记录');
          break;
        }
        view.confirmClear = false;
        window.clearTimeout(view.clearTimer);
        const result = await api('/api/clear', {});
        const next = pickState(result);
        // 清单都清空了，「展开失败记录」这个视图状态必须一起复位，
        // 否则下次识别出东西时会直接以「全部展开」的姿态出现。
        view.showFailures = false;
        if (next) { view.state = next; view.page = 0; }
        render();
        announce('记录已清空');
        break;
      }
      case 'forget': {
        // 先让这一行塌掉再重画：剩下的行原地不动，只把空缺收上来。
        // 直接 render() 会整块重建（连行的入场动画都会重播），看起来像整页跳。
        const rowEl = target.closest('.mi-row');
        // data-id 是整条 entry 的 id，data-key 才是「这条里的第几首」。
        // 一次识别出多个候选版本时，一行只代表一首歌，必须按 key 删，
        // 否则点一个垃圾桶会把同一次识别的其它版本一起带走。
        const id = target.dataset.key || target.dataset.id;
        target.disabled = true;
        if (rowEl) await collapseRow(rowEl);
        const result = await api('/api/forget', { id });
        const next = pickState(result);
        if (next) view.state = next;
        // 删掉的那首正好在播放，就把播放条一起收掉，别留一首已经不存在的歌。
        if (view.player && !rows().some((row) => isSameSong(row.song, view.player))) stopPlayer();
        render();
        break;
      }
      case 'copy-song': {
        const item = findRow(target.dataset.id);
        closeRowMenu();
        if (!item || !item.song) break;
        const text = (item.song.title || '') + (item.song.artist ? ' - ' + item.song.artist : '');
        try {
          await navigator.clipboard.writeText(text);
          flash('已复制：' + text);
        } catch {
          flash('复制失败，请手动选择');
        }
        announce('已复制 ' + text);
        break;
      }
      case 'unfold': {
        // 展开之后这行就变成正常的失败行，不再折。数据本来就在，
        // 所以不需要重新请求，只是让 rows() 换个折法。
        view.showFailures = true;
        announce('已展开没有听到声音的记录');
        render();
        break;
      }
      case 'fold': {
        view.showFailures = false;
        announce('已收起失败记录');
        render();
        break;
      }
      case 'fold-clear': {
        // 整批删掉所有失败记录。单条删不了（折叠行没有垃圾桶），一条条展开
        // 再点十几下也没人愿意，所以这里给的是唯一合理的手感。
        const doomed = rows().filter((row) => !row.song).map((row) => row.id);
        if (!doomed.length) break;
        if (!view.confirmFold) {
          view.confirmFold = true;
          window.clearTimeout(view.foldTimer);
          view.foldTimer = window.setTimeout(() => {
            if (view.confirmFold) { view.confirmFold = false; render(); }
          }, 3000);
          flash('再点一次，删掉这 ' + doomed.length + ' 条失败记录');
          announce('再点一次删除 ' + doomed.length + ' 条失败记录');
          render();
          break;
        }
        view.confirmFold = false;
        window.clearTimeout(view.foldTimer);
        target.disabled = true;
        for (const id of doomed) {
          try { await api('/api/forget', { id }); } catch { /* 单条失败不影响其余 */ }
        }
        view.showFailures = false;
        const st = await api('/api/state', null);
        const next = pickState(st);
        if (next) view.state = next;
        flash('已删除 ' + doomed.length + ' 条失败记录');
        announce('已删除 ' + doomed.length + ' 条失败记录');
        render();
        break;
      }
      case 'play': {
        const row = findRow(target.dataset.id);
        if (row && row.song) await playSong(row.song);
        break;
      }
      case 'lyrics': {
        const row = findRow(target.dataset.id);
        if (row && row.song) await openLyrics(row);
        break;
      }
      case 'lyrics-open': {
        // 从播放条打开：先在列表里找同一首（这样歌词页能带上网易云 id 与封面），
        // 找不到就拿播放条自己的标题临时造一条 —— 老记录也可能没有对应行。
        const p = view.player;
        if (!p || !p.title) break;
        const hit = rows().find((row) => row.song && row.song.title === p.title && (row.song.artist || '') === (p.artist || ''));
        const song = hit ? hit.song : { title: p.title, artist: p.artist || '', artwork_url: p.cover || '', netease_id: '' };
        await openLyrics({ song, id: hit ? hit.id : '', key: hit ? hit.key : '', at: hit ? hit.at : '' });
        break;
      }
      // 词没取到时的「重新获取」：清掉这次的空结果，按同一首歌重开一次。
      // 断网/歌词服务抽风是最常见的两种情况，重试一次通常就好了 ——
      // 不用让用户关掉面板再回列表点一遍。
      case 'lyrics-retry': {
        const ly = view.lyrics;
        if (!ly) break;
        const row = rows().find((r) => r.song && songKey(r.song) === ly.key);
        lyrCache.delete(ly.key);
        await openLyrics(row || { song: ly.song }, { autoplay: false });
        break;
      }
      case 'lyrics-close': closeLyrics(); break;
      // 点歌词行 = 跳到那一句（Apple Music / Spotify 都是这个行为）。
      // 以前歌词只能看不能点，想听某一句只能自己拖进度条。
      case 'lyr-seek': {
        // 拖着词区找句子的时候，松手不能顺手跳到手指停下的那一句 ——
        // 那只是"我在滚"，不是"我要听这句"。真拖过就不响应点击。
        if (lyrDrag.moved) { lyrDrag.moved = false; break; }
        const t = Number(target.dataset.t);
        if (!Number.isFinite(t)) break;
        // 点词就是"我要回到这一句"：手动偏移立即归零，不然屏幕停在别处、
        // 声音却跳过去了，看着像点错了。
        lyrDrag.offset = 0;
        window.clearTimeout(lyrDrag.timer);
        if (!audio.duration) { flash('还在获取音源…'); break; }
        audio.currentTime = Math.min(Math.max(0, t), Math.max(0, audio.duration - 0.2));
        syncLyricsTime(true);
        // 没在播就顺手播起来 —— 点某句的意图一定是「我要听这里」。
        if (!view.playing) {
          try { await audio.play(); view.playing = true; } catch { /* 自动播放被拦就只跳时间 */ }
          render();
        }
        break;
      }
      case 'lyrics-scrim':
        // 点浮层外面关掉；点浮层内部（冒泡上来的）不关。
        if (event.target === target) closeLyrics();
        break;
      case 'download': {
        const row = findRow(target.dataset.id);
        if (row && row.song) await openDownload(row.song);
        break;
      }
      case 'toggle-play': {
        // 播放条上按播放键，而这首歌还没解析出音源（自动摊开歌词时就是这种
        // 状态：面板开着、词有，但没有声音）—— 用户按下去就是要开始听，
        // 不该毫无反应。这里直接拿这条播放记录去解析第 0 版。
        //
        // 识别刚出结果、歌词面板自动摊开时（openLyrics 的 autoplay:false 分支）
        // 根本没建 view.player —— 之前这里是 `if (!view.player) return;`，
        // 用户点播放键毫无反应，非得先回列表点一下那行（走 case 'lyrics'）
        // 建出播放条，再点播放键才响。现在没有播放记录就退回歌词面板
        // 正在展示的那首歌去解析第 0 版，第一次弹出就能直接点播放。
        let p = view.player;
        if (!p && view.lyrics && view.lyrics.song) {
          const s = view.lyrics.song;
          p = {
            title: s.title || '',
            artist: s.artist || '',
            cover: s.artwork_url || view.lyrics.cover || '',
            url: '',
            loading: false,
            versionIndex: 0,
            versionCount: 0,
            netease_id: s.netease_id || '',
            duration_ms: Number(s.duration_ms) || 0,
            query: { title: s.title || '', artist: s.artist || '' },
          };
        }
        if (!p) return;
        if (!p.url) {
          // 正在解析时按播放键：明说一句「在加载」，不要静默 break ——
          // 按了没反应，用户只会以为按键坏了（这正是最早那条反馈）。
          if (p.loading) { flash('正在获取音源，稍等一下'); break; }
          // 同样用钉死的检索词；否则「晴天 (深情版)」这一版按播放会去搜
          // 它自己的名字，回来的版本表和上一轮不是同一个。
          const q = p.query || { title: p.title, artist: p.artist };
          await playVersion({
            title: q.title,
            artist: q.artist,
            artwork_url: p.cover,
            netease_id: p.netease_id || '',
            duration_ms: Number(p.duration_ms) || 0,
          }, p.versionIndex || 0);
          break;
        }
        if (view.playing) { audio.pause(); view.playing = false; }
        else {
          // 已经放到尾巴上（列表只有一首、或者顺手拖到了结尾）时，按播放
          // 要从头开始，而不是在最后一秒再播一遍然后立刻结束。
          const durNow = Number(audio.duration) || 0;
          const atEnd = durNow > 0 && (Number(audio.currentTime) || 0) >= durNow - 0.6;
          if (atEnd) {
            try { audio.currentTime = 0; } catch { /* 还没 metadata，忽略 */ }
            view.progress = 0;
            paintProgress(0);
          }
          try {
            await audio.play();
            view.playing = true;
            // 之前那次是被系统拦下的，现在真出声了 —— 把「把点播放开始」擦掉，
            // 否则副标题会一直挂着一句已经过时的提示。
            if (view.player) view.player.blocked = false;
          } catch (error) { flash(playErrorText(error)); }
        }
        render();
        break;
      }
      // 播放条上已经没有关闭键（用户要求去掉），点面板空白处才是关。
      // 播放条上已经没有关闭键了（点空白处即收起），保留这个分支兼容旧缓存页。
      case 'stop-play': stopPlayer(); break;
      case 'seek': break;
      case 'mute': {
        view.muted = !view.muted;
        audio.muted = view.muted;
        flash(view.muted ? '已静音' : '已取消静音');
        render();
        break;
      }
      // 歌词面板右上角的下载键：直接打开这一版（当前在播的这首）的版本选择页
      case 'dl-lyrics': {
        const p = view.player;
        if (!p) break;
        const list = rows();
        const hit = list.find((r) => r.song && isSameSong(p, r.song));
        const song = hit ? hit.song : { title: p.title, artist: p.artist, artwork_url: p.cover, netease_id: '' };
        openDownload(song);
        break;
      }
      case 'prev-song': await stepVersion(-1); break;
      case 'next-song': await stepVersion(1); break;
      case 'back15':
      case 'fwd15': {
        if (!audio.duration) break;
        const delta = act === 'back15' ? -15 : 15;
        const next = Math.min(Math.max(0, audio.currentTime + delta), Math.max(0, audio.duration - 0.15));
        audio.currentTime = next;
        view.progress = next / audio.duration;
        paintProgress(view.progress);
        syncLyricsTime(true);
        break;
      }
      case 'prev': {
        const count = Math.max(1, Math.ceil(rows().length / PAGE_SIZE));
        view.page = Math.max(0, Math.min(count - 1, view.page - 1));
        render();
        break;
      }
      case 'next': {
        // 以前这里是裸的 += 1：末页连点会把 view.page 推到 4，界面不动，
        // 之后按上一页要连点 4 次才生效 —— 用户以为按钮坏了。
        const count = Math.max(1, Math.ceil(rows().length / PAGE_SIZE));
        view.page = Math.max(0, Math.min(count - 1, view.page + 1));
        render();
        break;
      }
      case 'search-clear': {
        view.search = '';
        view.page = 0;
        // 清搜索就回到默认的折叠视图。否则「搜索时展开过失败记录」这个状态
        // 会一直留着，而收起条只在有失败记录时才有 —— 列表已经折回去了，
        // 收起条却消失得莫名其妙，或者反过来：全部展开却没有入口收回。
        view.showFailures = false;
        render();
        const box = root.querySelector('#mi-search');
        if (box) box.focus({ preventScroll: true });
        break;
      }
      case 'reprobe': {
        view.probeFailed = '';
        view.permission = null;
        render();
        announce('正在重新确认权限');
        await probePermission();
        break;
      }
      case 'permissions': {
        // 跳到系统设置后，这次探测结论立刻作废：后端 openPermissionSettings
        // 也会把它的缓存清掉，下次 focus 回来重新问。
        view.permission = null;
        await api('/api/permissions', {});
        break;
      }
      case 'ncm-login': ncmLogin(); break;
      case 'ncm-close': closeNcmLogin(); break;
      case 'ncm-refresh': ncmQrRestart('已换新码'); break;
      case 'ncm-copy': await ncmCopyUrl(); break;
      case 'ncm-logout': await ncmLogout(); break;
      case 'ncm-switch': await ncmSwitch(); break;
      case 'qr-scrim': if (event.target === target) closeNcmLogin(); break;
      // 关下载页必须走 closeSheet()：它带退场弹簧，也是唯一会顺手掐掉
      // 候选试听的地方。以前这里直接抹掉 view.download，歌还在响、播放条已经没了。
      case 'scrim':
      case 'close-sheet': closeSheet(-900); break;
      case 'cand': selectCandidate(Number(target.dataset.index)); break;
      case 'cand-play': await candPlay(Number(target.dataset.index)); break;
      case 'quality': {
        const dl = view.download;
        if (!dl) break;
        if (dl.busy) { flash('正在下载，等这一版完成再换'); break; }
        const format = target.dataset.format;
        const name = String(dl.name || '').replace(/\.(flac|mp3)$/i, `.${format}`);
        view.download = { ...dl, format, bitrate: target.dataset.bitrate, name, failed: '' };
        root.querySelectorAll('.mi-seg [data-act="quality"]').forEach((chip) => {
          chip.dataset.on = chip.dataset.format === format ? '1' : '0';
        });
        const input = root.querySelector('#mi-name');
        if (input && input.value !== name) input.value = name;
        const hint = root.querySelector('.mi-field .mi-input');
        if (hint) hint.title = targetPath(view.download);
        // The thumb only moves when someone drives it: render() rebuilds the whole
        // head (which steals focus from the name field), and syncSegThumb is the
        // cheap path. Without this call the chip text flips but the pill stays put.
        syncSegThumb();
        break;
      }
      case 'pick-path': {
        const dl = view.download;
        if (!dl) break;
        // Snapshot by value: view.download is mutated in place by the name field,
        // so comparing object fields after the await tells us nothing.
        const nameAtOpen = String(dl.name || '');
        const picked = await pickSavePath({ defaultName: dl.name, directory: dl.dir });
        // undefined = a panel was already open; null = user cancelled.
        if (picked === undefined) break;
        if (!picked) { flash('已取消选择'); break; }
        const live = view.download || dl;
        const dir = dirOf(picked.path) || live.dir;
        // The panel was seeded with nameAtOpen. A different basename back means the
        // user renamed inside the native panel — that wins. Same basename back means
        // the panel kept the seeded name, so a name typed in the web field survives.
        const pickedName = baseName(picked.path);
        const renamedInPanel = pickedName && pickedName !== nameAtOpen;
        let name = (renamedInPanel ? pickedName : live.name || pickedName) || live.name;
        // The extension has to follow the format we are actually about to write:
        // a panel seeded while MP3 was selected can come back as "song.mp3" after
        // the user switched to FLAC, and the server would then save FLAC bytes
        // under a .mp3 name.
        if (name && live.format && !new RegExp('\\.' + live.format + '$', 'i').test(name)) {
          name = name.replace(/\.[a-z0-9]{2,5}$/i, '') + '.' + live.format;
        }
        view.download = { ...live, dir, name, edited: true };
        if (picked.defaultDirectory) {
          view.state = { ...(view.state || {}), defaultDirectory: picked.defaultDirectory };
        }
        // The native panel bypasses the server, so tell the backend about the
        // folder as well — otherwise the next sheet falls back to ~/Downloads.
        if (dir) api('/api/save-dir', { directory: dir }).catch(() => {});
        render();
        // Picking a folder *is* the download command: the panel already asked for
        // a filename and a destination, so making the user then press 下载 is a
        // second confirmation for a decision they just made.
        if (view.download && !view.download.busy) await doDownload();
        break;
      }
      case 'do-download': await doDownload(); break;
      case 'reveal': {
        // 下载页可能已经被 Esc / ✕ 关掉了（关页只把 view.download 置空），
        // 这时候再点「打开所在文件夹」会直接读 null.done 抛 TypeError。
        if (!view.download || !view.download.done) break;
        await api('/api/reveal', { path: view.download.done.path });
        break;
      }
      default: break;
    }
  });

  /**
   * 进度条拖动：1:1 跟手、越界给橡皮筋阻力、抬手把速度交给弹簧。
   * 拖拽期间播放位置实时跟随（真 scrub，不是松手才生效），
   * 条本身同时从 2.5px 长到 6px —— 尺寸变化也是弹簧，不是瞬时切换。
   */
  (function wireSeek() {
    let dragging = false;
    let active = null;
    const track = MM.tracker();

    const apply = (el, clientX) => {
      if (!audio.duration) return null;
      const rect = el.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const raw = (clientX - rect.left) / width;
      // 越界不是死墙：先按橡皮筋压缩位移，回弹交给弹簧
      let ratio = Math.min(1, Math.max(0, raw));
      if (raw < 0 || raw > 1) {
        const over = raw < 0 ? raw * width : (raw - 1) * width;
        const eased = MM.rubberband(over, width, 0.42);
        ratio = raw < 0 ? Math.min(0, eased / width) : Math.max(1, 1 + eased / width);
      }
      const shown = Math.min(1, Math.max(0, ratio));
      audio.currentTime = shown * audio.duration;
      view.progress = shown;
      const fill = el.querySelector('i');
      if (fill) fill.style.width = (shown * 100) + '%';
      el.style.setProperty('--knob', (ratio * 100) + '%');
      return ratio;
    };

    const grow = (el, to, velocity) => animateVar(el, '--trk', varOf(el, '--trk', 2.5), to, {
      velocity: velocity || 0, response: 0.3, dampingRatio: 0.86, format: px,
    });

    root.addEventListener('pointerdown', (event) => {
      const el = event.target.closest ? event.target.closest('.mi-track') : null;
      if (!el || !audio.duration) return;
      dragging = true;
      active = el;
      track.reset();
      track.push(event.clientX, event.clientY);
      try { el.setPointerCapture(event.pointerId); } catch { /* older engines */ }
      el.classList.add('is-drag');
      grow(el, 6);
      apply(el, event.clientX);
      event.preventDefault();
    });

    root.addEventListener('pointermove', (event) => {
      if (!dragging || !active) return;
      track.push(event.clientX, event.clientY);
      apply(active, event.clientX);
    });

    const stop = () => {
      if (!dragging) return;
      dragging = false;
      const el = active;
      active = null;
      if (!el) return;
      el.classList.remove('is-drag');
      grow(el, 2.5, -120);
      // 若停在越界处，把显示的手柄弹回合法的百分比
      const knob = parseFloat(el.style.getPropertyValue('--knob'));
      if (Number.isFinite(knob) && (knob < 0 || knob > 100)) {
        animateVar(el, '--knob', knob, Math.min(100, Math.max(0, knob)), {
          velocity: track.velocity().vx * 0.2, response: 0.34, dampingRatio: 0.82,
          format: (v) => v + '%',
        });
      }
    };
    root.addEventListener('pointerup', stop);
    root.addEventListener('pointercancel', stop);
  })();

  /* ---------- 词区手动滚动：拖拽 + 滚轮 ----------
     挂在 root 上而不是 lyrBody 上，因为面板会被重建；也顺手解决"拖到面板外面
     还继续跟手"这件事（setPointerCapture 在重建后是指望不上的）。 */
  (function wireLyricScroll() {
    root.addEventListener('pointerdown', (event) => {
      if (!lyrEl || !lyrBody || !lyrLines) return;
      if (!lyrBody.contains(event.target)) return;
      // 点某句词是 seek，不是拖动 —— 起手就记下位置，只有真的移动了才算拖。
      if (event.target.closest('[data-act="lyr-seek"]') && event.button !== 0) return;
      if (event.button !== undefined && event.button !== 0) return;
      lyrDrag.active = true;
      lyrDrag.pointerId = event.pointerId;
      lyrDrag.startY = event.clientY;
      lyrDrag.base = lyrDrag.offset;
      lyrDrag.moved = false;
      if (lyrDrag.runner && lyrDrag.runner.cancel) { lyrDrag.runner.cancel(); lyrDrag.runner = null; }
      window.clearTimeout(lyrDrag.timer);
    }, true);

    root.addEventListener('pointermove', (event) => {
      if (!lyrDrag.active || event.pointerId !== lyrDrag.pointerId) return;
      const dy = event.clientY - lyrDrag.startY;
      if (!lyrDrag.moved && Math.abs(dy) < 4) return;   // 4px 以内当点击
      if (!lyrDrag.moved) {
        lyrDrag.moved = true;
        lyrDrag.armed = true;
        // startY 不能在这里重置。以前重置成当前手指位置，于是跨过 4px 阈值
        // 的那一下位移被整段吃掉（只有一次 move 事件时偏移恒为 0），
        // 手感上就是「先空走几像素才开始跟手」。base 保留起手时的偏移，
        // 位移从按下的那一点算起。
        lyrDrag.base = lyrDrag.offset;
        lyrEl.classList.add('is-scrolling');
      }
      // 越界加阻尼：拖到第一句以上、最后一句以下还能动，但明显变沉，
      // 手感上"到边了"，松手会弹回来。
      let next = lyrDrag.base + (event.clientY - lyrDrag.startY);
      const soft = 90;
      if (next > soft) next = soft + (next - soft) * 0.35;
      if (next < -lobound()) next = -lobound() + (next + lobound()) * 0.35;
      lyrDrag.offset = next;
      paintLyricOffset(true);
      event.preventDefault();
    }, true);

    const end = (event) => {
      if (!lyrDrag.active) return;
      if (event && event.pointerId !== undefined && event.pointerId !== lyrDrag.pointerId) return;
      lyrDrag.active = false;
      lyrDrag.pointerId = -1;
      if (lyrEl) lyrEl.classList.remove('is-scrolling');
      if (!lyrDrag.moved) {
        lyrDrag.offset = lyrDrag.base;
        lyrDrag.armed = false;
        return;
      }
      scheduleLyricFollow();
    };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);

    // 滚轮：每次滚一格挪 46px（约一行），不做惯性 —— 词区只有几百像素，
    // 惯性会让人很难停在想看的句子上。
    root.addEventListener('wheel', (event) => {
      if (!lyrEl || !lyrBody) return;
      if (!lyrBody.contains(event.target)) return;
      // 横向滚轮/触控板左右滑是要翻句，不是滚词
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      if (!event.deltaY) return;
      event.preventDefault();
      const step = event.deltaMode === 1 ? event.deltaY * 46 : event.deltaY;
      let next = lyrDrag.offset - step;
      const lim = lobound();
      if (next > 90) next = 90 + (next - 90) * 0.35;
      if (next < -lim) next = -lim + (next + lim) * 0.35;
      lyrDrag.offset = next;
      paintLyricOffset(true);
      scheduleLyricFollow();
    }, { passive: false });

    /** 往下最多能拉多少：最后一句压到词区中线就够了，再多就是一片空白。 */
    function lobound() {
      if (!lyrBody || !lyrLines) return 120;
      return Math.max(60, lyrBody.clientHeight * 0.5);
    }
  })();

  root.addEventListener('input', (event) => {
    if (event.target && event.target.id === 'mi-search') {
      // 中文输入法组字期间（拼音还没上屏）不能重画：render() 会把整个
      // input 节点换掉，输入法候选框直接消失，打一个字断一次。
      // Safari/WebKit 在组字过程中也会发 input，靠 isComposing 过滤。
      if (event.isComposing || event.keyCode === 229) return;
      // 只在文字真的变了才重画。重画会换掉 input 节点，光标和输入法都跟着丢，
      // 所以这里手动把焦点和光标位置还原到新节点上。
      const value = event.target.value;
      if (value === view.search) return;
      view.search = value;
      view.page = 0;
      render();
      const next = root.querySelector('#mi-search');
      if (next) {
        next.focus({ preventScroll: true });
        try { next.setSelectionRange(value.length, value.length); } catch { /* 某些浏览器不支持 */ }
      }
      return;
    }
    if (event.target && event.target.id === 'mi-name' && view.download) {
      view.download.name = event.target.value;
      view.download.edited = true;
    }
  });

  // Esc closes the download sheet, matching the rest of the app's panel behaviour.
  window.addEventListener('keydown', async (event) => {
    document.documentElement.classList.remove('is-soft-focus');
    if (event.key === 'Escape') {
      // 歌词浮层压在下载页上面，先关最上面那层。
      // 必须走 closeLyrics 而不是直接置空：它还要清掉 afterRender 那个
      // 1 秒后自动摊开歌词的定时器。直接置空的话，用户刚按 Esc 关掉的
      // 歌词会被那个定时器在一秒后原样弹回来 —— 看起来像 Esc 失灵。
      if (view.ncmLogin) { closeNcmLogin(); return; }
      if (view.lyrics) { closeLyrics(); return; }
      // 走 closeSheet 而不是直接把状态置空：这样有条真正的退场弹簧，
      // 以前 Esc 是整块瞬间消失，和点 X 的手感不一致。
      if (view.download) closeSheet(-900);
      return;
    }

    // 搜索框回车 = 去聚合站/网易云搜这首歌，弹资源选择页（试听 + 下载）。
    // 输入法组字中的回车（选候选词）不算提交。
    if (event.key === 'Enter' && event.target && event.target.id === 'mi-search' && !event.isComposing && event.keyCode !== 229) {
      const q = String(event.target.value || '').trim();
      if (q) {
        event.preventDefault();
        await openDownload({ title: q, artist: '', artwork_url: '', netease_id: '' });
      }
      return;
    }

    // 进度条键盘操作。以前只有指针能拖，键盘和读屏用户完全动不了播放位置。
    const track = event.target && event.target.closest ? event.target.closest('.mi-track') : null;
    if (track && audio.duration) {
      const dur = audio.duration;
      let next = null;
      if (event.key === 'ArrowLeft') next = audio.currentTime - 1;
      else if (event.key === 'ArrowRight') next = audio.currentTime + 1;
      else if (event.key === 'PageDown') next = audio.currentTime - 10;
      else if (event.key === 'PageUp') next = audio.currentTime + 10;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = dur - 0.25;
      if (next !== null) {
        event.preventDefault();
        audio.currentTime = Math.min(Math.max(0, next), Math.max(0, dur - 0.05));
        view.progress = audio.currentTime / dur;
        paintProgress(view.progress);
        syncLyricsTime(false);
        return;
      }
    }

    // 行 / 候选只在「焦点就在它身上」时响应，避免把子按钮的点击吃掉。
    // 注意这里不能无条件 return：焦点不在行上时空格要落到下面的「播放/暂停」，
    // 否则空格键永远只对焦点在行上的人有效。
    if (event.key === 'Enter' || event.key === ' ') {
      const t2 = event.target;
      const hit = t2 && t2.closest ? t2.closest('.mi-row.is-song[data-act], .mi-cand[data-act]') : null;
      if (hit && hit === t2) {
        event.preventDefault();
        hit.click();
        return;
      }
    }

    // 空格 = 播放/暂停。面板是个 380 宽的浮窗，用户不会每次都去瞄那个 32px 的
    // 圆键；系统播放器里空格就是暂停，这里不跟就总像少一只手。
    // 前提：焦点不在输入框/按钮/行上（那是它们自己的空格），也没有弹层压着。
    if (event.key === ' ' || event.code === 'Space') {
      const el = event.target;
      const tag = el && el.tagName ? el.tagName.toUpperCase() : '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || (el && el.isContentEditable);
      if (typing || view.download) return;
      if (!view.player || !view.player.url) return;
      event.preventDefault();
      if (view.playing) { audio.pause(); view.playing = false; }
      else {
        audio.play().then(() => { view.playing = true; render(); })
          .catch((error) => { flash(playErrorText(error)); });
      }
      render();
      return;
    }

    // 「/」聚焦搜索框：列表长了以后翻着找很烦，这是列表类界面的通用键位。
    if (event.key === '/' && !event.metaKey && !event.ctrlKey) {
      const el = event.target;
      const tag = el && el.tagName ? el.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (el && el.isContentEditable)) return;
      const box = root.querySelector('#mi-search');
      if (!box) return;
      event.preventDefault();
      box.focus();
      try { box.select(); } catch { /* 不支持就算了 */ }
    }
  });

  window.miAutoListen = () => {
    if (!view.download && !view.listening) listen();
    return true;
  };

  if (DEMO) {
    // 演示页专用调试出口：只为了能在 headless 里验证「就地插入」与结封面定位。
    // 真实运行时下面两行不存在，面板拿不到内部 view。
    window.__miDemoRender = render;
    window.__miDemoView = view;
    document.body.classList.add('mi-demo');
    if (window.__DEMO_SHEET__) view.download = demoDownloadState();
    if (window.__DEMO_PLAYER__) {
      view.player = { title: '冬热', artist: '浪漫机率', url: 'about:blank', cover: '', mismatch: true, note: '第三方音源', versionIndex: 0, versionCount: 2 };
      view.playing = true;
      view.progress = 0.42;
    }
    if (window.__DEMO_LISTEN__) { view.listening = true; startListenClock(); }
    // 下面两个开关是本轮新增状态的验证入口：清空的第二步、检索中的骨架屏。
    if (window.__DEMO_ARMED__) view.confirmClear = true;
    // 新结果扫光演示：把第一条标成「刚识别出来的那一条」
    if (window.__DEMO_FRESH__) window.__MI_FRESH_DEMO__ = true;
    // 空列表：第一次装的人看到的第一屏就是这个。演示页必须能截到它，
    // 否则「第一次打开是什么样」永远没法验收。
    if (window.__DEMO_EMPTY__) view.state = { history: [], listening: false, captureReady: true, pythonReady: true, defaultDirectory: '/Users/papllion95/Downloads' };
    if (window.__DEMO_SKEL__) {
      view.download = demoDownloadState();
      view.download.loading = true;
      view.download.matches = [];
    }
    // 纯音乐/无词的空态：面板留着、说清楚、给重试。
    if (window.__DEMO_LYR_EMPTY__) {
      const song = { title: 'No One But You', artist: 'Cathartic Fall', source: 'netease', netease_id: '1', artwork_url: '', duration_ms: 214000 };
      view.lyrics = {
        song, key: songKey(song), title: song.title, artist: song.artist, cover: '',
        lines: [], loading: false, error: '这首歌没有歌词', active: -2,
      };
      view.player = { title: song.title, artist: song.artist, url: 'about:blank', cover: '' };
      view.playing = true;
      view.progress = 0.3;
    }
    if (window.__DEMO_LYR_LOADING__) {
      const song = { title: '冬热', artist: '浪漫机率', source: 'netease', netease_id: '1417870478', artwork_url: '' };
      view.lyrics = {
        song, key: songKey(song), title: song.title, artist: song.artist, cover: '',
        lines: null, loading: true, error: '', active: -2,
      };
      view.player = { title: song.title, artist: song.artist, url: 'about:blank', cover: '' };
    }
    if (window.__DEMO_LYRICS__) {
      // 演示页专用：直接摆出歌词浮层（含 playing 态的时间轴）。
      const song = { title: '冬热', artist: '浪漫机率 / 汪川', source: 'netease', netease_id: '1417870478', artwork_url: '' };
      view.lyrics = { song, key: songKey(song), title: song.title, artist: song.artist, cover: '', lines: null, loading: false, error: '', active: 2 };
      view.lyrics.lines = demoLyrics;
      view.player = { title: song.title, artist: song.artist, url: 'about:blank', cover: '' };
      view.playing = true;
      view.progress = 0.42;
    }
    render();
  } else {
    window.miRefresh = refresh;
    refresh();
    // 首屏先画（历史立刻可见），权限结论异步回填 —— 探一次要实采 1.5 秒，
    // 挡在首屏前面会让面板开得慢一拍。
    probePermission();
    probeNetease();
    // 面板每次被拉到前台都对齐一次后端状态。菜单栏右键菜单能改音效开关、
    // 能触发识别，面板这边必须重新读一遍，否则会一直用旧值。
    // 以前这里靠 window.__miVisible 判可见性 —— 但那个变量全仓没有任何
    // 写入点，取反后恒为真，30s 轮询其实一次都没跑过。
    window.addEventListener('focus', () => {
      if (view.listening) return;
      // 用户可能刚去系统设置把开关拨了再回来 —— 权限结论必须重问，
      // 否则「去授权」还挂在那里，看着像没生效。
      probePermission();
      refresh();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || view.listening) return;
      probePermission();
      refresh();
    });
    // 兜底低频轮询：面板一直开着、又没人碰菜单栏时，历史仍可能在别处变。
    window.setInterval(() => {
      if (document.hidden) return;
      if (view.listening) return;
      refresh();
    }, 30000);
  }
})();
