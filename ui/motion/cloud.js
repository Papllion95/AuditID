/* AuditID · 聆听时的声波点云（canvas，单例）
 *
 *   AuditIDCloud.mount(hostEl);      // 把画布搬进宿主（每次 render 后调用）
 *   AuditIDCloud.setActive(true);    // 开始/停止绘制
 *
 * 画的是「声音被看见」：一座由五个峰组成的山从底部升起，
 * 山峰的位置和高度就是 logo 的五根柱子 —— 声音是从 logo 里长出来的。
 *
 * 1.9.11：改成 F8-e「无脊线羽化」。原来的版本有两样东西是画上去的 ——
 * 底部一条基线和一条把包络描一遍的山脊亮线，它们把点云「框」住了。
 * 现在一根线都不画：山体是一块从上到下逐渐透明掉的实心渐变，
 * 顶缘是自己没入背景的，粒子只取高处那批，从带顶继续往上散开。
 */
(function (global) {
  'use strict';

  var RATIO = [0.3975, 0.6894, 1, 0.6894, 0.3975];
  var PITCH = 0.176;          // 五柱之间的归一化间距
  var SIG = 0.058;            // 每座峰的高斯宽度（0.052 时峰太瘦，五座山像五根针）
  var GLYPHS = 'W8421xYpMH88B%#&BcW%#BMnKM%N#BzHjw¶$*0ZΩ2()Q^OB8W&§#$#ΩB5&W*8W#B%%&§%$##$kKzZvjf/(?';
  var DOTS = 8600;            // 采样点数：2600 时山体太稀，深色背景下几乎看不见
  var FALL = 0.42;            // 粒子高度的指数分布系数：越小越贴地、越大越往上飘
  // 山体填充的高度比例。0.62 是「带顶」，所有粒子都从这里往上长；
  // 渐变在 0.62 处已经降到全透明，所以带顶没有边界，只有一个渐弱的方向。
  var BAND_K = 0.62;
  var SPARKS = 64;            // 峰顶逃逸的碎片数量
  // 峰心横向漂移（归一化宽度）。之前 0.042 + 周期 0.42rad/s 太温柔，
  // 两帧之间差不到 1px，看起来就是一座不动的山。改成 0.075 / 更快周期，
  // 五峰像被风吹着缓缓推移，同时仍在 0..1 宽度内不会跑出画布。
  var DRIFT = 0.075;
  var SWAY = 0.020;           // 点阵自身横向摆动幅度

  // 深浅色两套粒子色。浅色背景上白色粒子等于隐身（实拍浅色面板里山体上方的
  // 散点几乎看不见，只剩一块蓝带），所以浅色改用深一点的蓝，对比度反过来。
  var mqDark = null;
  try { mqDark = global.matchMedia ? global.matchMedia('(prefers-color-scheme: dark)') : null; } catch (e) { mqDark = null; }
  function isDark() { return mqDark ? mqDark.matches : true; }

  var canvas = null;
  var ctx = null;
  var host = null;
  var dpr = 1;
  var CLOUD_H = 96;                    // 点云展开后的高度（px）：78 时山体偏平，撑不起这块聆听区
  var W = 0;
  var H = 0;
  var raf = 0;
  var active = false;
  var t0 = 0;
  var pts = [];
  var glyphs = [];
  var sparks = [];
  var bandGrad = null;                 // 山体渐变：只跟 base/yTop 有关，尺寸不变就复用
  var bandGradY = -1;
  var bandDark = null;                 // 这组渐变是为深色还是浅色建的

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function rnd(i, salt) {
    var x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  /* 五座峰在 t 时刻的位置：整体极慢地左右摆动，每座峰自己再错开相位。
   * 这一步是「山会动」的全部来源 —— 峰心不动，再怎么抖点阵也还是死山。 */
  function peakX(j, t) {
    return 0.5 + (j - 2) * PITCH + DRIFT * Math.sin(t * 0.78 + j * 1.73);
  }

  function peakH(j, t) {
    // 峰高起伏：五座山轮流长高/矮下去，单看某一段就像山脊在呼吸。
    // 外面那层 0.93+0.07 是整体一起呼吸，叠在单峰起伏上，五座不会同相跳。
    return RATIO[j]
      * (1 + 0.26 * Math.sin(t * 1.80 - j * 0.95))
      * (0.93 + 0.07 * Math.sin(t * 0.72 + 0.4));
  }

  function env(x, t) {
    if (x < 0) x = 0; else if (x > 1) x = 1;
    var best = 0;
    for (var j = 0; j < 5; j++) {
      var d = (x - peakX(j, t)) / SIG;
      var h = peakH(j, t) * Math.exp(-d * d * 0.5);
      if (h > best) best = h;
    }
    // 一点点连续底座，让山脚不悬空
    return Math.max(best, 0.05 * Math.exp(-Math.pow((x - 0.5) * 2.4, 2)));
  }

  function build() {
    pts = [];
    for (var i = 0; i < DOTS; i++) {
      var x = rnd(i, 2);
      var peak = env(x, 0);
      if (peak < 0.02) continue;
      // 山形之外的地方不撒点：没有这条，平坦区会铺出一层灰雾
      if (rnd(i, 3) > 0.10 + peak * 0.92) continue;
      var u = rnd(i, 4);
      if (u < 1e-4) continue;
      // 指数分布：贴地极密、越往上越稀，顶缘自己化开。
      // 0.075 的底偏移是必须的 —— 从 0 起会让粒子全贴死在同一条基线上，
      // 连成一根线，正是这一版要去掉的东西。
      var y = Math.min(1, 0.075 + Math.pow(-Math.log(u) * FALL, 0.86));
      pts.push({
        x: x,
        y: y,
        sp: 0.32 + rnd(i, 5) * 1.35,
        ph: rnd(i, 6) * 6.283,
        r: 0.40 + rnd(i, 7) * 0.62,
        // 少量亮白粒子当星点，其余走蓝：整片同色会显得像一块布
        sol: rnd(i, 8),
        // 每个点自己的漂移相位：整片山体像被水推着走，而不是整体平移
        dp: rnd(i, 9) * 6.283,
        dv: 0.32 + rnd(i, 10) * 0.80
      });
    }
    glyphs = [];
    for (var k = 0; k < 14; k++) {
      glyphs.push({
        x: 0.08 + rnd(k, 11) * 0.84,
        y: rnd(k, 12),
        sp: 0.6 + rnd(k, 13) * 1.4,
        rate: 5 + Math.floor(rnd(k, 14) * 9),
        ch: 0,
        size: 8 + rnd(k, 15) * 5
      });
    }
    // 峰顶碎片：每块绑定一座峰，从峰顶起飞、上浮、淡出，然后从峰顶重新长出来
    sparks = [];
    for (var s = 0; s < SPARKS; s++) {
      sparks.push({
        peak: s % 5,
        off: (rnd(s, 21) - 0.5) * 0.05,
        ph: rnd(s, 22),
        sp: 0.45 + rnd(s, 23) * 0.75,
        r: 0.6 + rnd(s, 24) * 0.7,
        dx: (rnd(s, 25) - 0.5) * 0.09
      });
    }
  }

  function ensure(inHost) {
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'mi-cloud-canvas';
    }
    if (!pts.length) build();          // mount() 里已经建过 canvas，别再指望这里兜底
    if (inHost && canvas.parentNode !== inHost) inHost.appendChild(canvas);
    var w = inHost ? inHost.clientWidth : 0;
    var h = inHost ? inHost.clientHeight : 0;
    if (!w || !h) return false;
    dpr = global.devicePixelRatio || 1;
    if (W !== w || H !== h) {
      W = w;
      H = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx = canvas.getContext('2d');
      bandGrad = null;      // 尺寸变了，缓存的渐变坐标就作废了
    }
    // 所有绘制坐标都用 CSS 像素写，这里把 dpr 缩放一次性设进变换。
    // 少了这一句，@2x 屏上点云只画在左上角四分之一里（看起来像"没画"）。
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return Boolean(ctx);
  }

  function frame(now) {
    raf = global.requestAnimationFrame(frame);
    draw(now);
  }

  function draw(now) {
    if (!active) return;
    // 宿主高度是靠 transition 从 0 长开的，尺寸每帧都要复核一次
    if (!ensure(host)) return;
    var t = (now - t0) / 1000;
    var dark = isDark();          // 每帧读一次：系统切换外观时下一帧就跟上

    ctx.clearRect(0, 0, W, H);   // 变换在 ensure() 里按 dpr 设过了，这里不要再动

    var base = H - 3;
    var span = H - 9;
    // 进场：整体高度从 0 长到 1。没有这一步，切到聆听态的第一帧就是一整座满高的山，
    // 弹出来很生硬。
    var grow = Math.min(1, t * 1.8);

    /* ① 山体：一根一根竖条填出来的实心渐变，宽度 1px、每根的高度按包络算。
     * 渐变建在「单位空间」（0 → 1），每根竖条画之前把 transform 的纵向缩放到
     * 这根自己的高度，于是每根柱子都是「顶端全透明、底部不透明」——
     * 顶缘是自己化开的，不是被一条线切出来的。
     *
     * 为什么不能整块路径 + 一个绝对坐标的渐变：短峰的顶落在渐变上还在 0.6 alpha
     * 的位置，会留下一条清楚的圆弧边（第一版实拍就是左峰顶部有硬边）。 */
    // 渐变要记住自己是为哪套配色建的：系统切外观时不作废，
    // 浅色面板里就会一直用着深色那组 stop（实测发灰）。
    if (!bandGrad || bandDark !== dark) {
      bandDark = dark;
      bandGrad = ctx.createLinearGradient(0, 0, 0, 1);
      if (dark) {
        bandGrad.addColorStop(0, 'rgba(200, 230, 255, 0)');
        bandGrad.addColorStop(0.14, 'rgba(176, 216, 255, 0.24)');
        bandGrad.addColorStop(0.32, 'rgba(136, 192, 255, 0.62)');
        bandGrad.addColorStop(0.60, 'rgba(90, 152, 250, 0.90)');
        bandGrad.addColorStop(1, 'rgba(44, 100, 232, 0.96)');
      } else {
        // 浅色：顶端直接从「白底透明」起，靠蓝的浓度落差收边。
        // 深色那组 stop 放到浅底上最上面几档会发灰，像蒙了一层雾。
        bandGrad.addColorStop(0, 'rgba(120, 175, 255, 0)');
        bandGrad.addColorStop(0.14, 'rgba(96, 158, 252, 0.26)');
        bandGrad.addColorStop(0.32, 'rgba(52, 128, 246, 0.60)');
        bandGrad.addColorStop(0.60, 'rgba(28, 100, 236, 0.90)');
        bandGrad.addColorStop(1, 'rgba(10, 78, 214, 0.97)');
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = bandGrad;
    for (var bx = 0; bx <= W; bx += 1) {
      var bh = env(bx / W, t) * span * BAND_K * grow;
      if (bh < 1.5) continue;
      // 宽度必须正好 1：写到 1.4 让相邻竖条重叠，重叠处 alpha 叠加，
      // 整条带子上会浮出一排排更深的竖纹（实拍踩过）。
      // dpr=2 时 1 逻辑像素 = 2 设备像素，整数对齐，不会留缝。
      ctx.setTransform(dpr, 0, 0, dpr * bh, dpr * bx, dpr * (base - bh));
      ctx.fillRect(0, 0, 1, 1);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    /* ② 粒子：只取高处那批（p.y >= 0.26），高度 = 自身指数分布 × 该列包络。
     * 乘包络这一步是关键 —— 只把包络当「上限」的话，粒子会堆在固定高度上，
     * 山形不跟着起伏，看起来就是一层浮尘。
     * 亮度随 p.y 单调衰减，所以越往上越淡，没有一条水平分界线。 */
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (p.y < 0.26) continue;
      var px = p.x + SWAY * Math.sin(t * p.dv * 0.9 + p.dp) * p.y;
      var e = env(px, t);
      if (e < 0.02) continue;
      var wob = 0.94 + 0.06 * Math.sin(t * p.sp * 1.5 + p.ph);
      var yy = p.y * e * wob * grow;
      if (yy > 1.02) continue;
      var a = (0.08 + 0.72 * Math.pow(clamp01(1 - p.y), 0.60)) * clamp01((p.y - 0.26) / 0.34);
      if (a <= 0.012) continue;
      ctx.globalAlpha = a > 0.96 ? 0.96 : a;
      ctx.fillStyle = dark
        ? (p.sol > 0.75 ? 'rgba(236, 246, 255, 1)' : 'rgba(148, 202, 255, 1)')
        : (p.sol > 0.75 ? 'rgba(30, 90, 220, 1)' : 'rgba(72, 140, 245, 1)');
      ctx.beginPath();
      ctx.arc(px * W, base - span * yy, p.r * 0.80, 0, 6.2832);
      ctx.fill();
    }

    // 峰顶逃逸的碎片：生命的相位一路往上推，到顶就消失、从峰顶重生。
    // 这一层是「山在呼吸」最直观的证据 —— 只有它会离开山体。
    for (var s = 0; s < sparks.length; s++) {
      var sk = sparks[s];
      var age = (t * sk.sp * 0.42 + sk.ph) % 1;
      var sx = peakX(sk.peak, t) + sk.off + sk.dx * age;
      var hy = env(sx, t) * span * grow;
      var sy = base - hy - age * span * 0.72;
      ctx.globalAlpha = 0.55 * (1 - age) * Math.min(1, t);
      ctx.fillStyle = dark ? 'rgba(196, 226, 255, 0.95)' : 'rgba(46, 108, 232, 0.95)';
      ctx.beginPath();
      ctx.arc(sx * W, sy, sk.r * (1 - 0.35 * age), 0, 6.2832);
      ctx.fill();
    }

    // 这里原来有一整段「山脊线」（先 5px 粗描当辉光、再 1.1px 细描）和一层
    // 山脚椭圆辉光，1.9.11 全删了 —— 山脊那两笔是把包络「描」出来的轮廓，
    // 一画上去，一团声音就变成了折线图。现在靠上面那块渐变的透明度收边。

    // 还没解出来的字符
    ctx.font = '600 10px "SF Mono", "Menlo", monospace';
    for (var k = 0; k < glyphs.length; k++) {
      var g = glyphs[k];
      var gy = base - (H - 14) * ((g.y + t * 0.11 * g.sp) % 1);
      var ch = GLYPHS[Math.floor((t * g.rate + k * 7) % GLYPHS.length)];
      ctx.globalAlpha = 0.28 * Math.max(0, 1 - Math.abs((gy - (base - (H - 14) * 0.5)) / ((H - 14) * 0.55)));
      ctx.fillStyle = dark ? '#9FD4FF' : 'rgba(40, 104, 220, 0.90)';
      ctx.fillText(ch, g.x * W, gy);
    }

    ctx.globalAlpha = 1;
  }

  var api = {
    mount: function (el) {
      host = el || null;
      if (host) {
        // 高度直接由 JS 给，不依赖样式表里 .is-on 那条规则（少一个会失效的环节）
        host.style.overflow = 'hidden';
        host.style.height = active ? CLOUD_H + 'px' : (host.style.height || '0px');
      }
      if (!canvas) {
        canvas = global.document.createElement('canvas');
        canvas.className = 'mi-cloud-canvas';
        canvas.style.display = 'block';
        canvas.style.opacity = active ? '1' : '0';
        ctx = canvas.getContext('2d');
      }
      ensure(host);
      return !!(ctx && host);
    },
    setActive: function (on) {
      active = Boolean(on);
      if (host) host.style.height = active ? CLOUD_H + 'px' : '0px';
      // 透明度只走样式表（.mi-cloud.is-on .mi-cloud-canvas{opacity:1}）：
      // inline opacity 会和样式表的 0 打架，在截图里就是整块点云不可见。
      if (canvas) canvas.style.opacity = '';
      if (active) {
        t0 = performance.now();
        // 首帧不等 rAF：窗口被遮住时浏览器会暂停 rAF，这里必须能自己画出来
        draw(performance.now());
        [60, 200, 420].forEach(function (ms) {
          global.setTimeout(function () { draw(performance.now()); }, ms);
        });
        if (!raf) raf = global.requestAnimationFrame(frame);
      } else if (raf) {
        global.cancelAnimationFrame(raf);
        raf = 0;
        if (ctx) ctx.clearRect(0, 0, W, H);
      }
    },
    _debug: function () {
      var ymin = 1e9;
      for (var i = 0; i < pts.length; i++) {
        var y = (H - 22) * (1 - pts[i].y);
        if (y < ymin) ymin = y;
      }
      return { n: pts.length, W: W, H: H, t: (performance.now() - t0) / 1000, ymin: Math.round(ymin), sparks: sparks.length };
    },
    destroy: function () {
      if (raf) global.cancelAnimationFrame(raf);
      raf = 0;
      if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
      canvas = null;
      ctx = null;
    }
  };

  global.AuditIDCloud = api;
})(window);
