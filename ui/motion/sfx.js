/* AuditID · 界面音效（播放 runtime/sfx 里的 wav，不再实时合成）
 *
 *   AuditIDSfx.found();    // 识别到一首歌
 *   AuditIDSfx.empty();    // 这一轮什么都没听出来
 *   AuditIDSfx.saved();    // 下载完成
 *   AuditIDSfx.failed();   // 下载失败
 *
 *   AuditIDSfx.enabled = false;   // 全局静音（真相在后端 settings.json，这里只是本地镜像）
 *   AuditIDSfx.volume = 0.8;      // 0..1
 *
 * 1.9.11：原来的 click / tick / pop / success 四个实时合成音全部删掉。
 * 声音只留给「结果」——识别到、没结果、下载完成、下载失败。
 * 每个动作都配一声的做法听起来像键盘在响，不是这个产品该有的语感。
 */
(function (global) {
  'use strict';

  var STORE_KEY = 'auditid.sound';
  var enabled = true;
  try { if (global.localStorage.getItem(STORE_KEY) === '0') enabled = false; } catch (e) {}

  var DIR = 'sfx/';
  var FILES = { found: 'found.wav', empty: 'empty.wav', saved: 'saved.wav', failed: 'failed.wav' };
  // 四个音在生成时已经归一化到各自的峰值，这里只做相对配平：
  // 「没结果 / 失败」是下行音，天生比上行音显得更响，压一点。
  var LEVEL = { found: 0.92, empty: 0.72, saved: 0.92, failed: 0.72 };

  var els = {};
  var preloaded = false;

  function setEnabled(on) {
    enabled = Boolean(on);
    try { global.localStorage.setItem(STORE_KEY, enabled ? '1' : '0'); } catch (e) {}
    return enabled;
  }

  function make(name) {
    var el = new global.Audio();
    el.preload = 'auto';
    el.src = DIR + FILES[name];
    el.volume = LEVEL[name] * (api.volume / 0.85);
    return el;
  }

  /** 首次用户手势时把四个 wav 都拉下来，省得第一次响之前有半拍延迟。 */
  function prepare() {
    if (preloaded) return;
    preloaded = true;
    for (var name in FILES) {
      if (!els[name]) els[name] = make(name);
      try { els[name].load(); } catch (e) {}
    }
  }

  function play(name, level) {
    if (!enabled) return;
    var el = els[name];
    if (!el) { el = els[name] = make(name); }
    try {
      el.volume = Math.min(1, LEVEL[name] * (api.volume / 0.85) * (level === undefined ? 1 : level));
      el.currentTime = 0;       // 连续触发时从头再播，而不是接着播中间那截
      var p = el.play();
      // 某些时候浏览器还没拿到足够数据，play() 会被拒（NotAllowedError / AbortError），
      // 这时吞掉即可 —— 音效失败不该影响任何业务路径。
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }

  var api = {
    volume: 0.85,
    setEnabled: setEnabled,
    prepare: prepare,
    play: play,
    found: function () { play('found'); },
    empty: function () { play('empty'); },
    saved: function () { play('saved'); },
    failed: function () { play('failed'); }
  };

  Object.defineProperty(api, 'enabled', {
    get: function () { return enabled; },
    set: function (v) { setEnabled(v); },
    enumerable: true,
    configurable: false
  });

  global.AuditIDSfx = api;

  ['pointerdown', 'keydown'].forEach(function (ev) {
    global.addEventListener(ev, function once() {
      try { prepare(); } catch (e) {}
      global.removeEventListener(ev, once, true);
    }, true);
  });
})(window);
