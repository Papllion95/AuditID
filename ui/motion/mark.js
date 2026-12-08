/* AuditID · 五柱 logo 动效（画布组件）
 *
 * 经典 script（不是 module），所以直接挂到 window.AuditIDMotion。
 *
 *   AuditIDMotion.mount(document.querySelector('.mi-mark'));
 *   AuditIDMotion.setState('listening');   // idle | listening | matched | loading | done | failed
 *
 * 为什么是单例而不是每次 new 一个：
 * 这个 App 的 render() 每次都 root.innerHTML = ... 整块重画，
 * 如果每次新建 canvas，动画就会从头开始抖一下。
 * 这里只造一个 canvas，render 完把它「搬」进新的宿主节点——
 * 同一个 DOM 节点换爹不会丢画布位图和 rAF 循环，动画是连续的。
 */
(function (global) {
  'use strict';

  var RATIO = [0.3975, 0.6894, 1, 0.6894, 0.3975];
  var STEP = Math.PI * 2;

  var reduce = false;
  try { reduce = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  /* 二阶弹簧阶跃 0→1 */
  function spring(t, freq, zeta) {
    if (t <= 0) return 0;
    freq = freq || 2.6; zeta = zeta || 0.6;
    var w = freq * STEP;
    var wd = w * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + (zeta * w / wd) * Math.sin(wd * t));
  }

  function rr(ctx, x, y, w, h, r) {
    var k = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, k); return; }
    ctx.moveTo(x + k, y);
    ctx.arcTo(x + w, y, x + w, y + h, k);
    ctx.arcTo(x + w, y + h, x, y + h, k);
    ctx.arcTo(x, y + h, x, y, k);
    ctx.arcTo(x, y, x + w, y, k);
    ctx.closePath();
  }

  /* 右上角状态徽标：圆心落在圆角方形内部，不会被画布边缘切掉 */
  function badge(ctx, S, color, kind, t, delay, dur) {
    var cx = S * 0.775, cy = S * 0.225, r = S * 0.165;
    var a = clamp01((t - delay) / dur);
    if (a <= 0.001) return;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, STEP); ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(1.4, S * 0.034);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (kind === 'check') {
      ctx.moveTo(cx - r * 0.42, cy + r * 0.02);
      ctx.lineTo(cx - r * 0.10, cy + r * 0.36);
      ctx.lineTo(cx + r * 0.44, cy - r * 0.34);
    } else {
      var d = r * 0.38;
      ctx.moveTo(cx - d, cy - d); ctx.lineTo(cx + d, cy + d);
      ctx.moveTo(cx + d, cy - d); ctx.lineTo(cx - d, cy + d);
    }
    ctx.stroke();
    ctx.restore();
  }

  // ---- 单例状态 ----------------------------------------------------------
  // 2.0.1：logo 从 44 放大到 52（app.css 的 .mi-mark 同步改），
  // 两者必须一起动，否则 canvas 会和底板错位。
  var LOGO = 52;
  var canvas = null, ctx = null, dpr = 1, S = LOGO;
  var BW = 0, PITCH = 0, MAXH = 0, RAD = 0;
  var state = 'idle', stateAt = 0, raf = 0, running = false;

  function ensure() {
    if (canvas) return;
    dpr = Math.min(3, global.devicePixelRatio || 1);
    S = LOGO;
    canvas = document.createElement('canvas');
    canvas.className = 'mi-mark-canvas';
    canvas.width = Math.round(S * dpr);
    canvas.height = Math.round(S * dpr);
    canvas.style.width = S + 'px';
    canvas.style.height = S + 'px';
    canvas.setAttribute('aria-hidden', 'true');
    ctx = canvas.getContext('2d');

    // 几何全部照 App 图标 haloA3 的 1024 设计稿换算（圆角方形实际占 824 见方）：
    //   柱宽 64.68 / 间距 163.15 / 最高柱 429.14 / 圆角 184.33 → 除以 824
    // 原来用的是 v3.mp4 那套（柱 7 / 间距 19 / 最高 50 / 圆角 13），
    // 柱子偏细、圆角偏大，44px 下和真实图标不是同一个东西。
    BW = S * 0.0785;
    PITCH = S * 0.1980;
    MAXH = S * 0.5208;
    RAD = S * 0.2237;

    stateAt = performance.now();
  }

  function setState(next) {
    if (!next) return;
    // matched 允许打断重放：连续两次识别成功，第二次也要看到弹跳，
    // 否则 1.8s 内的第二首会被当成「同一个状态」直接吞掉。
    if (next === state && next !== 'matched') return;
    state = next;
    stateAt = performance.now();
    if (reduce) draw(performance.now());
    paint();
    // 状态变了，帧率档位也可能变（idle 的慢循环要切成满帧），
    // 已挂着的 rAF 不管档位，所以重新排一次。
    if (running) schedule();
  }

  function heightOf(i, t) {
    if (reduce) return 1;
    if (state === 'idle') {
      return 1 + Math.sin(t * 0.85 + i * 0.55) * 0.055;
    }
    if (state === 'listening') {
      var v = Math.sin(t * 6.1 + i * 1.9) * 0.5 + Math.sin(t * 3.3 + i * 3.1) * 0.5;
      return 0.58 + 0.62 * Math.abs(v);
    }
    if (state === 'matched') {
      // 阶梯回弹：从 0.52 压低起跳，逐根错开 55ms，过冲到约 1.16 再落回 1。
      // 之前只有 +10% 的柔推进，肉眼等于没动，识别完成像「什么都没发生」。
      var d = i * 0.055;
      var st = t - d;
      if (st <= 0) return 0.52;
      return 0.52 + 0.48 * spring(st, 2.15, 0.30);
    }
    if (state === 'loading' || state === 'done') {
      return 1 + 0.10 * clamp01(spring(t, 2.8, 0.4));
    }
    if (state === 'failed') {
      var shake = Math.sin(t * 62) * Math.exp(-t * 6) * 0.10;
      return 1 + shake * (i % 2 ? 1 : -1);
    }
    return 1;
  }

  function draw(now) {
    if (!ctx) return;
    var t = (now - stateAt) / 1000;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);

    // 底板：参数直接照 App 图标 haloA3（1024 设计稿）等比缩到 44px。
    //   linearGradient 从 (0,0) 指向 (0.92S,S)：#8B8FF0 → 46% #6C6BE8 → #2676F5
    var g = ctx.createLinearGradient(0, 0, S * 0.92, S);
    g.addColorStop(0, '#8B8FF0');
    g.addColorStop(0.46, '#6C6BE8');
    g.addColorStop(1, '#2676F5');
    rr(ctx, 0, 0, S, S, RAD);
    ctx.fillStyle = g; ctx.fill();

    // 图标里那两层光：中心光晕（haCore）+ 竖向椭圆光束（haBeam）。
    // SVG 里光束带 stdDeviation=18 的高斯模糊，换算到 44px 只有 0.77px，
    // 径向渐变自带的软边就够，不挂 ctx.filter（Safari 那边支持不稳）。
    ctx.save();
    rr(ctx, 0, 0, S, S, RAD);
    ctx.clip();

    var beam = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.2779);
    beam.addColorStop(0, 'rgba(230,227,255,0.30)');
    beam.addColorStop(0.45, 'rgba(230,227,255,0.13)');
    beam.addColorStop(1, 'rgba(230,227,255,0)');
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.scale(1, 283.23 / 142.30);           // ry / rx
    ctx.translate(-S / 2, -S / 2);
    ctx.fillStyle = beam;
    ctx.fillRect(S / 2 - S * 0.2779, S / 2 - S * 0.2779, S * 0.5558, S * 0.5558);
    ctx.restore();

    var core = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.3032);
    core.addColorStop(0, 'rgba(255,255,255,0.72)');
    core.addColorStop(0.30, 'rgba(226,222,255,0.32)');
    core.addColorStop(0.66, 'rgba(210,206,255,0.09)');
    core.addColorStop(1, 'rgba(207,203,255,0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, S, S);

    // 顶部光泽：白 18% → 0，只盖上半
    var hi = ctx.createLinearGradient(0, 0, 0, S * 0.5);
    hi.addColorStop(0, 'rgba(255,255,255,0.18)');
    hi.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hi; ctx.fillRect(0, 0, S, S);
    ctx.restore();

    // 五根药丸柱：外侧两根降到 64%，第二/四根 90%，中间纯白 —— 和图标一模一样。
    // 原来五根全白，44px 下看起来是「五条等重的横杠」，没有中间那根的主次。
    var BAR_COLOR = ['#EFEDFF', '#F7F5FF', '#FFFFFF', '#F7F5FF', '#EFEDFF'];
    var BAR_ALPHA = [0.64, 0.90, 1, 0.90, 0.64];
    for (var i = 0; i < 5; i++) {
      var x = S / 2 + (i - 2) * PITCH;
      var h = Math.max(BW * 1.6, MAXH * RATIO[i] * heightOf(i, t));
      ctx.save();
      if (state === 'failed') {
        ctx.fillStyle = '#FFB3AA';
      } else {
        ctx.fillStyle = BAR_COLOR[i];
        ctx.globalAlpha = BAR_ALPHA[i];
      }
      rr(ctx, x - BW / 2, S / 2 - h / 2, BW, h, BW / 2);
      ctx.fill();
      ctx.restore();
    }

    // 听取中：一圈往外扩的细边
    if (state === 'listening' && !reduce) {
      var ph = (t / 1.5) % 1;
      ctx.save();
      ctx.globalAlpha = (1 - ph) * 0.5;
      ctx.strokeStyle = '#0A84FF';
      ctx.lineWidth = 1.6;
      rr(ctx, -ph * S * 0.24, -ph * S * 0.24, S * (1 + ph * 0.48), S * (1 + ph * 0.48), RAD + ph * S * 0.12);
      ctx.stroke();
      ctx.restore();
    }

    // 命中：整块图标先亮一下再退回去。
    // 外扩光环试过 —— 画布只有 44×44，环一出边界就被裁成锯齿白边，很难看。
    // 改成画布内的白闪：起手 0.5 → 240ms 退到 0，和柱子弹跳同一个节拍。
    if (state === 'matched' && !reduce && t < 0.32) {
      var fp = clamp01(t / 0.26);
      ctx.save();
      ctx.globalAlpha = 0.17 * (1 - easeOutCubic(fp));
      ctx.fillStyle = '#FFFFFF';
      rr(ctx, 0, 0, S, S, RAD);
      ctx.fill();
      ctx.restore();
    }

    if (state === 'done') badge(ctx, S, '#2F9E44', 'check', t, 0.05, 0.28);
    if (state === 'failed') badge(ctx, S, '#E03131', 'cross', t, 0.02, 0.26);
  }

  function paint() {
    if (!canvas) return;
    draw(performance.now());
  }

  // 每帧都要 clearRect + 建两条 LinearGradient + 画六个圆角矩形。
  // 60fps 常驻下来，面板开着就是 6% CPU —— 对一个只是在缓慢呼吸的图标来说太贵。
  // 所以按状态给目标帧率：安静的状态降到 10fps，动起来的状态才跑满。
  // 这不是「少画点」，呼吸是 sin(t*0.85)，10fps 采样完全够，肉眼分不出来。
  var lastDraw = 0;

  function frameGap() {
    if (state === 'idle' || state === 'done') return 100;   // 100ms = 10fps
    return 0;                                              // 其余跑满
  }

  var slowTimer = 0;

  function loop(now) {
    draw(now);
    // 跑到一半状态可能变了（listening 结束回 idle），这时要交还给慢循环，
    // 不能继续挂 rAF —— 那正是 CPU 一直下不来的原因。
    if (frameGap() > 0) { raf = 0; schedule(); return; }
    raf = requestAnimationFrame(loop);
  }

  // 关键：只在需要满帧时才挂 rAF。rAF 一旦挂上，WebKit 就保持 60Hz 的
  // 图层树提交，即使回调里什么都不画也照样吃 CPU（实测面板开着 idle 时
  // 主线程全在 RemoteLayerTreeDrawingAreaProxy / CA::Transaction::commit）。
  // 所以安静状态改用 setTimeout(100)，整个渲染循环真正降到 10Hz。
  function schedule() {
    if (reduce) return;
    var gap = frameGap();
    if (gap > 0) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }   // 别让 rAF 和慢定时器同时跑
      window.clearTimeout(slowTimer);
      slowTimer = window.setTimeout(function () {
        slowTimer = 0;
        if (!running) return;
        var now = performance.now();
        lastDraw = now;
        draw(now);
        schedule();
      }, gap);
      return;
    }
    if (raf) return;                    // 已经在满帧循环里，别重复挂
    window.clearTimeout(slowTimer);
    slowTimer = 0;
    raf = requestAnimationFrame(loop);
  }

  function start() {
    if (running || reduce) { paint(); return; }
    running = true;
    lastDraw = 0;
    schedule();
  }


  function mount(host) {
    ensure();
    if (host && canvas.parentNode !== host) {
      // 把同一个 canvas 搬进新宿主：位图、context、rAF 全都不重置
      host.appendChild(canvas);
      host.classList.add('has-motion');
    }
    start();
    return canvas;
  }

  global.AuditIDMotion = {
    mount: mount,
    setState: setState,
    paint: paint,
    get state() { return state; },
    get canvas() { return canvas; }
  };
})(window);
