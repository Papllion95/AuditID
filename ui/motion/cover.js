/* AuditID · 「结封面」动效（v2c 移植）
 *
 * 识别成功时，把正在聆听的点云塌缩成一个亮点，亮点飞进刚出现的那几条
 * 记录的封面槽，封面弹簧弹出。全部画在面板级 overlay canvas 上。
 *
 *   AuditIDCover.play(1);     // 播一次（重复调用会重放）；参数 = 本次新出几条
 *   AuditIDCover.stop();      // 中止并清场
 *   AuditIDCover.debug();     // { n, frames, playing, slots: 'measured'|'default' }
 *
 * 几何不让调用方传：play() 时从 DOM 量 .mi-art 和 .mi-cloud 的实际位置。
 * 量不到（比如首屏还没有行）才退回本文 §2.3 的常量表。
 */
(function (global) {
  'use strict';

  var DUR = 0.90;          // 总时长（秒）
  var N = 1200;            // 粒子数上限

  /* ---- 兜底几何（§2.3，CSS px，相对面板左上角） ----
   * 全部来自 app.css 的真实测量，不是估算：
   *   .mi-row padding 7px 8px + .mi-art 46 → 行高 60，行与行紧贴（.mi-list 没有 gap）
   *   .mi-list padding 0 8px → 行左 8，封面左 16，封面中心 x = 39
   *   无聆听条时列表从 y=42 开始 → 两个封面中心 y = 72 / 132
   */
  var FALLBACK_SLOT = [{ cx: 39, cy: 72 }, { cx: 39, cy: 132 }];
  var FALLBACK_CLOUD = { x: 26, y: 91.5, w: 320, h: 96 };
  var AS = 46;             // 封面边长
  var R_RR = 10;           // 封面圆角

  /* ---- 点云包络（与 cloud.js 同源，别另写一套） ---- */
  var RATIO = [0.3975, 0.6894, 1, 0.6894, 0.3975];
  var PITCH = 0.176, SIG = 0.058;

  function env(x) {
    var best = 0;
    for (var j = 0; j < 5; j++) {
      var d = (x - (0.5 + (j - 2) * PITCH)) / SIG;
      var h = RATIO[j] * Math.exp(-d * d * 0.5);
      if (h > best) best = h;
    }
    return Math.max(best, 0.05 * Math.exp(-Math.pow((x - 0.5) * 2.4, 2)));
  }

  function rnd(i, k) {
    var s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
    return s - Math.floor(s);
  }
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function easeInCubic(t) { return t * t * t; }
  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
  function spring(t, f, z) {            // 与 engine/engine.js 同式
    if (t <= 0) return 0;
    var w = 2 * Math.PI * f, wd = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + (z * w / wd) * Math.sin(wd * t));
  }
  function isDark() {
    // 与 cloud.js 同一判据：系统外观，不是面板自己的背景色
    try { return global.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return false; }
  }

  /* 深浅两套色板。
   * 踩过的坑：深色底用纯白"受热"很好看，但浅色面板上纯白尘 = 隐形，
   * 实测整段塌缩在白底上完全看不见（帧里只剩一团光晕）。
   * 浅色底一律走深蓝系：冷 = 中蓝，热 = 品牌蓝，靠明度对比而不是靠"变白"。
   */
  var PALETTE = {
    dark:  { hot: '#ffffff', cold: '#8FC8FF', core: [240, 252, 255], tail: [180, 225, 255] },
    light: { hot: '#0a5ce0', cold: '#2f6fd0', core: [8, 84, 220], tail: [40, 118, 225] }
  };

  /* ---- 粒子 ---- */
  var pts = null;
  function build() {
    pts = [];
    for (var i = 0; i < N; i++) {
      var x = rnd(i, 2);
      var peak = env(x);
      if (peak < 0.02) continue;
      if (rnd(i, 3) > 0.10 + peak * 0.92) continue;   // 山形外不撒点
      var u = rnd(i, 4);
      if (u < 1e-4) continue;
      // 指数分布：贴地极密、越往上越稀，与 cloud.js 的 FALL=0.42 一致
      var y = Math.min(1, 0.075 + Math.pow(-Math.log(u) * 0.42, 0.86));
      pts.push({ x: x, y: y, r: 0.40 + rnd(i, 7) * 0.62, d: rnd(i, 5) });
    }
  }

  /* ---- 运行时状态 ---- */
  var canvas = null, ctx = null, dpr = 1, W = 0, H = 0;
  var root = null, raf = 0, t0 = 0, playing = false, frames = 0;
  var slots = FALLBACK_SLOT, cloud = { x: 0, y: 0, w: 0, h: 0 }, CEN = { x: 75, y: 102 };
  var measured = false;
  /* 本次要飞几个封面。一次识别绝大多数时候只出一条记录，硬编码 2 会让
   * 第二团亮核落到「下一条历史记录」（甚至是另一个日期分组里的行）的封面上 ——
   * 看起来像同时识别出了两首歌。上限仍然是 2（一次识别最多给两条结果）。 */
  var want = 1;
  /* 本次要飞的是「哪几行」的封面。旧实现只按顺序取列表最前面 want 个
   * .mi-art，于是新结果落在第 3 行时亮核会飞到第 1、2 行 —— 看起来像
   * 同时识别出了别的歌。改成按行 key 精确定位，找不到才退回旧行为。 */
  var srcKeys = [];

  /* 每个槽要画的封面图。旧实现 drawPop 只画一块双色渐变 —— 于是识别成功
   * 的瞬间先闪一个「空框」，动画收尾、真封面解禁时才出现，观感是两个东西
   * 先后弹了一下（用户报的就是这个）。这里直接拿行里那张封面去 drawImage，
   * 图没就绪（首帧）才退回渐变。 */
  var slotArt = [];
  var imgCache = {};

  function artUrlOf(el) {
    if (!el) return '';
    var bg = el.style && el.style.backgroundImage;
    if (!bg) {
      try { bg = global.getComputedStyle(el).backgroundImage; } catch (e) { bg = ''; }
    }
    var m = /url\(["']?(.+?)["']?\)/.exec(bg || '');
    return m ? m[1] : '';
  }

  function coverImg(url) {
    if (!url) return null;
    var e = imgCache[url];
    if (!e) {
      e = { ok: false, img: new global.Image() };
      e.img.onload = function () { e.ok = true; };
      e.img.onerror = function () { e.ok = false; };
      e.img.src = url;
      imgCache[url] = e;
    }
    return e.ok ? e.img : null;
  }

  function rectIn(el, base) {
    var a = el.getBoundingClientRect(), b = base.getBoundingClientRect();
    return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
  }

  function rowOf(key) {
    if (!root || !key) return null;
    var rows = root.querySelectorAll('.mi-row');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute('data-row') === key) return rows[i];
    }
    return null;
  }

  /** 飞行期间只让「结果那几行」的封面让位给画布，别的行的封面不许消失。 */
  function markSrc(on) {
    if (!root) return;
    var rows = root.querySelectorAll('.mi-row.is-cover-src');
    for (var i = 0; i < rows.length; i++) rows[i].classList.remove('is-cover-src');
    if (!on) return;
    for (var k = 0; k < srcKeys.length; k++) {
      var row = rowOf(srcKeys[k]);
      if (row) row.classList.add('is-cover-src');
    }
  }

  /** 量真实位置：封面槽、点云区、塌缩中心。 */
  function measure() {
    measured = false;
    if (!root) return;
    var cnt = Math.min(Math.max(want, srcKeys.length || 0), FALLBACK_SLOT.length);
    var picked = [];
    for (var k = 0; k < srcKeys.length && picked.length < cnt; k++) {
      var row = rowOf(srcKeys[k]);
      var art = row && row.querySelector('.mi-art');
      if (art) picked.push(art);
    }
    // 没有 key（旧调用 / 行已被重建掉）：退回「列表最前面几个」的老行为。
    if (!picked.length) {
      var arts = root.querySelectorAll('.mi-art');
      for (var i = 0; i < arts.length && picked.length < cnt; i++) picked.push(arts[i]);
    }
    if (picked.length) {
      slots = [];
      slotArt = [];
      for (var j = 0; j < picked.length; j++) {
        var r = rectIn(picked[j], root);
        slots.push({ cx: r.x + r.w / 2, cy: r.y + r.h / 2 });
        slotArt.push(artUrlOf(picked[j]));
      }
      AS = Math.round((picked[0].getBoundingClientRect().width || 46) * 10) / 10;
      measured = true;
    } else {
      slots = FALLBACK_SLOT.slice(0, cnt);
      slotArt = [];
    }
    // 点云区在识别成功的同一帧就被 app.js 从 DOM 里拿掉了（render() 里
    // `(listening ? liveHtml() : '')`），所以这里几乎永远查不到。
    // 真正的来源是 setCloud() —— app.js 在重建 innerHTML 之前把它的 rect 递进来。
    var cl = root.querySelector('.mi-cloud');
    if (cl && cl.clientHeight > 8) {
      var r = rectIn(cl, root);
      cloud = { x: r.x, y: r.y, w: r.w, h: r.h };
    } else if (!cloud.w) {
      cloud = FALLBACK_CLOUD;
    }
    CEN = {
      x: slots[0].cx + 36,
      y: slots.length > 1 ? (slots[0].cy + slots[1].cy) / 2 : slots[0].cy,
    };
  }

  function ensure() {
    root = global.document.getElementById('root');
    if (!root) return false;
    if (!canvas) {
      canvas = global.document.createElement('canvas');
      canvas.className = 'mi-cover-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      ctx = canvas.getContext('2d');
      root.appendChild(canvas);
    }
    var r = root.getBoundingClientRect();
    var w = Math.round(r.width), h = Math.round(r.height);
    if (!w || !h) return false;
    dpr = Math.min(3, global.devicePixelRatio || 1);
    if (W !== w || H !== h) {
      W = w; H = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);   // 少了这句 @2x 屏只画左上四分之一
    return true;
  }

  /* ---- A 段：整团点云塌缩到 CEN ---- */
  function drawCollapse(u) {
    if (!pts || !pts.length) build();
    var dark = isDark();
    var pal = PALETTE[dark ? 'dark' : 'light'];
    var hot = pal.hot, cold = pal.cold;
    var A1 = 0.28;
    ctx.save();
    // 深色底用 lighter 叠出「光在堆」；浅色底必须 source-over ——
    // 加法混合下蓝加到白上还是白，浅色面板上一整段动效等于不存在（实测）。
    ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
    for (var n = 0; n < pts.length; n++) {
      var p = pts[n];
      // phi = 0 时停在点云原位（不是跳过）——
      // 否则 play() 的第一帧是空的，DOM 里的点云已经撤了，会闪一下白。
      var phi = (u - p.d * 0.10) / A1;
      if (phi < 0) phi = 0; else if (phi > 1) phi = 1;

      var ox = cloud.x + p.x * cloud.w;
      var oy = cloud.y + cloud.h - p.y * env(p.x) * (cloud.h - 9) * 0.94;

      // 朝 CEN 直线收拢，带一点自旋（让速率不平均，避免「整团一起缩」）
      var e = easeInCubic(clamp01(phi * 1.05));
      var rr0 = 1 - e;
      var dx = (ox - CEN.x) * rr0, dy = (oy - CEN.y) * rr0;
      var spin = 0.5 * e * (n % 2 ? 1 : -1);
      var x = CEN.x + dx * Math.cos(spin) - dy * Math.sin(spin);
      var y = CEN.y + dx * Math.sin(spin) + dy * Math.cos(spin);

      var fade = 1 - clamp01((phi - 0.80) / 0.20);
      if (fade <= 0.005) continue;
      var heat = clamp01(phi * 1.3);
      // 浅色底上粒子本来就比深色底暗（白底不吃加法混合），乘 1.0 而不是 0.82，
      // 否则整段塌缩在浅色面板上看着像没有动画。
      ctx.globalAlpha = fade * (0.42 + 0.58 * heat) * (dark ? 1 : 1.0);
      ctx.fillStyle = heat > 0.42 ? hot : cold;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.3, p.r * (1 - 0.45 * e)), 0, 6.2832);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ---- B 段：亮点飞向槽心（一条结果就只飞一团） ---- */
  /* 时间轴常量：封面弹出的时刻必须等于亮团落位的时刻，
   * 差 40ms 就能看出「封面先出现、亮点后到」—— 因果反了。 */
  var GLOW_FROM = 0.15;    // 塌缩点开始发亮（早于尘散尽，两段重叠，中间不留空帧）
  var FLY_FROM  = 0.21;    // 亮团起飞
  var FLY_END   = 0.34;    // 槽 0 落位
  var FLY_STAG  = 0.04;    // 槽 1 比槽 0 晚这么多落位

  function drawFlight(u) {
    var dark = isDark();
    var pal = PALETTE[dark ? 'dark' : 'light'];
    var core = pal.core, tail = pal.tail;
    var glowK = dark ? 3.2 : 2.05;      // 浅色底上光晕铺得太开就成了一盏蓝灯
    var coreA0 = dark ? 0.95 : 0.92;
    var comp = dark ? 'lighter' : 'source-over';
    for (var i = 0; i < slots.length; i++) {
      var end = FLY_END + i * FLY_STAG;
      var q = clamp01((u - FLY_FROM - i * 0.03) / (end - FLY_FROM));
      var e2 = easeInOutCubic(q);
      var x = CEN.x + (slots[i].cx - CEN.x) * e2;
      var y = CEN.y + (slots[i].cy - CEN.y) * e2;

      ctx.save();
      ctx.globalCompositeOperation = comp;

      var coreA = clamp01((u - GLOW_FROM) / 0.08) * (1 - clamp01((q - 0.86) / 0.14));
      if (coreA > 0.004) {
        var rad = (9 + (3.2 - 9) * e2) * (1 + 0.15 * Math.sin(q * Math.PI));
        var gg = ctx.createRadialGradient(x, y, 0, x, y, rad * glowK);
        gg.addColorStop(0, 'rgba(' + core.join(',') + ',' + (coreA0 * coreA) + ')');
        gg.addColorStop(0.35, 'rgba(' + core.join(',') + ',' + ((dark ? 0.55 : 0.34) * coreA) + ')');
        gg.addColorStop(1, 'rgba(' + core.join(',') + ',0)');
        ctx.fillStyle = gg;
        ctx.fillRect(x - rad * glowK, y - rad * glowK, rad * glowK * 2, rad * glowK * 2);
        ctx.fillStyle = 'rgba(' + core.join(',') + ',' + coreA + ')';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, rad * 0.34), 0, 6.2832);
        ctx.fill();
      }

      // 拖尾：5 段递减残影，读得出方向（少了它两团就是「瞬移」）
      for (var k = 1; k <= 5; k++) {
        var qk = clamp01(q - k * 0.038);
        if (qk <= 0) break;
        var qe = easeInOutCubic(qk);
        var tx = CEN.x + (slots[i].cx - CEN.x) * qe;
        var ty = CEN.y + (slots[i].cy - CEN.y) * qe;
        var a = coreA * (0.26 / k);
        if (a < 0.006) continue;
        ctx.fillStyle = 'rgba(' + tail.join(',') + ',' + a + ')';
        ctx.beginPath();
        ctx.arc(tx, ty, Math.max(0.5, 5.0 / (k + 1)), 0, 6.2832);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function roundRect(c, x, y, w, h, r) {
    if (c.roundRect) { c.beginPath(); c.roundRect(x, y, w, h, r); return; }
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  /* ---- C/D 段：封面弹簧弹出 + 落定斜扫 ---- */
  function drawPop(u) {
    // 与 drawFlight 的落位时刻严格对齐
    var GRAD = api.tint || [['#3E5391', '#1B2749'], ['#7A4356', '#3A2130']];

    for (var i = 0; i < slots.length; i++) {
      var tc = FLY_END + i * FLY_STAG;
      // 单条结果是常态，tint 只给一条色时不要越界
      var grad = GRAD[i] || GRAD[0];
      if (u < tc) continue;
      var cx = slots[i].cx, cy = slots[i].cy, h = AS / 2;

      var sp = clamp01(spring(u - tc, 3.4, 0.34));
      var sc = 0.16 + 0.84 * sp;
      var op = clamp01((u - tc) / 0.06);

      ctx.save();
      ctx.globalAlpha = op;
      ctx.translate(cx, cy);
      ctx.scale(sc, sc);
      var img = coverImg(slotArt[i]);
      roundRect(ctx, -h, -h, AS, AS, R_RR);
      if (img) {
        // 有真封面就直接画它 —— 渐变只在图没就绪的那一两帧兜底。
        ctx.save();
        ctx.clip();
        ctx.drawImage(img, -h, -h, AS, AS);
        ctx.restore();
      } else {
        var ag = ctx.createLinearGradient(-h, -h, h, h);
        ag.addColorStop(0, grad[0]);
        ag.addColorStop(1, grad[1]);
        ctx.fillStyle = ag;
        ctx.fill();
      }

      // 弹出瞬间的径向高光（0.20s 衰减到 0）
      var fl = clamp01(1 - (u - tc) / 0.20);
      if (fl > 0) {
        ctx.save();
        var darkPop = isDark();
        ctx.globalCompositeOperation = darkPop ? 'lighter' : 'source-over';
        ctx.globalAlpha = fl * 0.85;
        var gg = ctx.createRadialGradient(0, 0, 0, 0, 0, AS * 0.75);
        gg.addColorStop(0, darkPop ? 'rgba(232,248,255,0.95)' : 'rgba(255,255,255,0.72)');
        gg.addColorStop(1, darkPop ? 'rgba(232,248,255,0)' : 'rgba(255,255,255,0)');
        ctx.fillStyle = gg;
        ctx.fillRect(-AS, -AS, AS * 2, AS * 2);
        ctx.restore();
      }
      ctx.restore();

      // 落定后一道斜扫高光
      var sw = clamp01((u - (tc + 0.10)) / 0.36);
      if (sw > 0 && sw < 1) {
        ctx.save();
        roundRect(ctx, cx - h, cy - h, AS, AS, R_RR);
        ctx.clip();
        var sx = cx - h - AS * 0.7 + AS * 2.0 * easeInOutCubic(sw);
        var sg = ctx.createLinearGradient(sx - AS * 0.35, cy - h, sx + AS * 0.35, cy + h);
        var litA = 0.40 * Math.sin(Math.PI * sw);
        sg.addColorStop(0, 'rgba(255,255,255,0)');
        sg.addColorStop(0.5, 'rgba(255,255,255,' + (litA * (isDark() ? 1 : 0.62)) + ')');
        sg.addColorStop(1, 'rgba(255,255,255,0)');
        // 浅色底不能加法混合：白光加到浅色封面上会把封面洗成一片白
        ctx.globalCompositeOperation = isDark() ? 'lighter' : 'source-over';
        ctx.fillStyle = sg;
        ctx.fillRect(cx - h, cy - h, AS, AS);
        ctx.restore();
      }
    }
  }

  function frame(now) {
    var u = (now - t0) / 1000;
    if (u >= DUR) { stop(); return; }
    frames++;
    if (!ensure()) { raf = global.requestAnimationFrame(frame); return; }
    ctx.clearRect(0, 0, W, H);
    drawCollapse(u);      // 尘在底
    drawFlight(u);        // 亮点在中
    drawPop(u);           // 封面在最上
    raf = global.requestAnimationFrame(frame);
  }

  function setConverging(on) {
    var b = global.document.getElementById('mi-base');
    if (!b) return;
    if (on) b.classList.add('is-converging');
    else b.classList.remove('is-converging');
  }

  /* 收尾时不能直接把 is-converging 摘掉：
   * `.mi-row{animation:mi-row-in ...}` 一旦解禁就会从 opacity:0 重播一遍，
   * 正好在动效结束那一帧把整列文字闪暗一次。
   * 所以换成 is-converged 继续压住入场动画，等 app.js 真的换了内容
   * （base 的 innerHTML 变了）再摘掉，新内容才该有入场动画。 */
  var watcher = null;
  function holdConverged(on) {
    var b = global.document.getElementById('mi-base');
    if (!b) return;
    b.classList.toggle('is-converged', !!on);
    if (!on || watcher) return;
    var MO = global.MutationObserver;
    if (!MO) return;
    watcher = new MO(function () {
      b.classList.remove('is-converged');
      watcher.disconnect();
      watcher = null;
    });
    watcher.observe(b, { childList: true });
  }

  function stop() {
    if (raf) { global.cancelAnimationFrame(raf); raf = 0; }
    playing = false;
    if (ctx && W) ctx.clearRect(0, 0, W, H);
    markSrc(false);
    srcKeys = [];
    setConverging(false);
    holdConverged(true);
  }

  var api = {
    tint: null,
    /* app.js 在 base.innerHTML = html 之前调用：
     *   window.AuditIDCover.setCloud(rectOf('.mi-cloud'))
     * 传 null / 无效 rect 就退回兜底区。 */
    setCloud: function (r) {
      cloud = (r && r.w > 8 && r.h > 8)
        ? { x: r.x, y: r.y, w: r.w, h: r.h }
        : { x: FALLBACK_CLOUD.x, y: FALLBACK_CLOUD.y, w: FALLBACK_CLOUD.w, h: FALLBACK_CLOUD.h };
    },          // [[起色, 止色] × 2]，缺省品牌双色
    play: function (count, keys) {
      root = global.document.getElementById('root');
      if (!root) return false;
      want = count === 2 ? 2 : 1;
      /* keys：这次结果落在哪几行（data-row 的值）。不传就按旧行为飞列表最前面
       * count 个封面。 */
      // stop() 会清 srcKeys，所以先留在本地，等 stop 之后再装回去。
      var flyKeys = Array.isArray(keys) ? keys.filter(Boolean).slice(0, 2) : [];
      if (flyKeys.length) want = Math.min(2, flyKeys.length);

      var reduce = false;
      try { reduce = global.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
      if (reduce || global.document.hidden) {
        // 直接落终态：行出现，封面不飞。
        srcKeys = [];
        // 也不能在 20ms 后直接摘 is-converging —— 那会让 .mi-row 的入场动画
        // 从 opacity:0 重播一遍（§8.3），无障碍路径同样要闪。改用 is-converged 兜住。
        holdConverged(true);
        return false;
      }

      stop();
      srcKeys = flyKeys;
      holdConverged(false);
      if (!ensure()) { srcKeys = []; return false; }
      /* 顺序要紧：必须先压住 .mi-row 的入场动画，再量几何。
       * mi-row-in 的 from 是 translateY(9px) scale(0.985)，
       * 在动画跑到一半时量出来的槽心会偏 (2.2, 9)px、边长为 45.3 而不是 46 ——
       * 实测值是 (41.205, 81) 而不是 (39, 72)，正好等于
       * 186 - 147*0.985 / 72+9 / 46*0.985，可以逐项对上。 */
      setConverging(true);
      markSrc(true);
      measure();
      playing = true;
      frames = 0;
      t0 = global.performance.now();
      // 首帧不等 rAF：窗口被遮挡时浏览器会暂停 rAF，这里必须能自己画出来
      frame(t0);
      return true;
    },
    stop: stop,
    debug: function () {
      return {
        n: pts ? pts.length : 0,
        frames: frames,
        playing: playing,
        measured: measured,
        want: want,
        slots: slots,
        cloud: cloud,
        as: AS
      };
    }
  };

  global.AuditIDCover = api;
})(window);
