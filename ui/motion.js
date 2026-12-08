/* MiMotion — Apple-style spring primitives (WWDC "Designing Fluid Interfaces").
   Springs are the only animation driver here: they start from the value that is
   on screen right now, accept a velocity, and can be re-targeted mid-flight, so
   every transition stays grabbable and reversible. */
(() => {
  const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  // __MI_NOANIM__ 是截图/自动化用的硬开关：跳掉所有弹簧，直接落到终值。
  const reduced = () => Boolean(window.__MI_NOANIM__ || (reduceQuery && reduceQuery.matches));

  /**
   * Critically-damped-by-default spring.
   * @param {object} o from, to, velocity (units/s), response (s), dampingRatio,
   *                   onUpdate(value), onComplete()
   */
  function spring(o) {
    const from = Number(o.from) || 0;
    const to = Number(o.to) || 0;
    let velocity = Number(o.velocity) || 0;
    const response = Math.max(0.05, Number(o.response) || 0.4);
    const zeta = Math.max(0.05, Number(o.dampingRatio == null ? 1 : o.dampingRatio));
    const onUpdate = o.onUpdate || (() => {});
    const onComplete = o.onComplete || (() => {});

    if (reduced() || Math.abs(to - from) < 0.0001 && Math.abs(velocity) < 0.01) {
      onUpdate(to);
      onComplete();
      return { stop() {}, done: true };
    }

    const omega = (2 * Math.PI) / response;
    const span = Math.abs(to - from);
    // 按行程比例给阈值，但封顶在 0.35 —— 小行程（0→1 的进度值）必须按比例收，
    // 大行程（460px 面板）用绝对 0.35px 就够，超过也没意义。
    const eps = Math.min(0.35, Math.max(0.0004, span * 0.002));
    const veps = Math.min(12, Math.max(0.8, span * 3));
    let x = from;
    let v = velocity;
    let raf = 0;
    let stopped = false;
    let last = performance.now();

    onUpdate(x);

    const step = (now) => {
      if (stopped) return;
      let dt = (now - last) / 1000;
      last = now;
      // A stall must not launch the value into orbit; clamp and sub-step.
      if (!(dt > 0)) dt = 1 / 120;
      if (dt > 0.064) dt = 0.064;
      const steps = Math.max(1, Math.ceil(dt / 0.008));
      const h = dt / steps;
      for (let i = 0; i < steps; i += 1) {
        const accel = -omega * omega * (x - to) - 2 * zeta * omega * v;
        v += accel * h;
        x += v * h;
      }
      // 收尾阈值必须按行程比例给，不能写绝对值。
      // 原来固定 0.35：对 0→1 的进度值等于最后一帧直接跳 35% ——
      // 面板滑入时是 460px * 0.35 = 161px 的突跳，肉眼就是"啪"地贴上去。
      // 同理 6 units/s 的速度阈值对 px 行程又慢得离谱。
      if (Math.abs(x - to) < eps && Math.abs(v) < veps) {
        onUpdate(to);
        onComplete();
        return;
      }
      onUpdate(x);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return {
      stop() { stopped = true; cancelAnimationFrame(raf); },
      setTarget(next) { /* one-shot springs are re-created instead */ },
      get done() { return stopped; },
    };
  }

  /** Apple's momentum projection (exponential decay, decelerationRate 0.998). */
  function project(velocity, decelerationRate) {
    const d = decelerationRate == null ? 0.998 : decelerationRate;
    return ((Number(velocity) || 0) / 1000) * (d / (1 - d));
  }

  /** Progressive resistance past a boundary — never a hard stop. */
  function rubberband(overshoot, dimension, constant) {
    const k = constant == null ? 0.55 : constant;
    const d = Math.max(1, dimension);
    return (overshoot * d * k) / (d + k * Math.abs(overshoot));
  }

  /** Small velocity tracker fed by pointermove samples. */
  function tracker() {
    let samples = [];
    return {
      reset() { samples = []; },
      push(x, y) {
        const now = performance.now();
        samples.push({ x, y, t: now });
        while (samples.length > 2 && now - samples[0].t > 110) samples.shift();
      },
      velocity() {
        if (samples.length < 2) return { vx: 0, vy: 0 };
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = Math.max(1, last.t - first.t) / 1000;
        return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
      },
    };
  }

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  window.MiMotion = { spring, project, rubberband, tracker, clamp, reduced };
})();
