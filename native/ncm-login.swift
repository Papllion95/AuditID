
/**
 * ncm-login —— 网易云扫码登录 helper（AuditID 专用）
 *
 * 与 runtime/bin/save-panel 同构：独立的 GUI 进程，弹一个窗口，
 * 把结果以 JSON 的形式打到 stdout，然后退出。
 *
 *   ncm-login                 扫码登录，成功后 stdout 输出一行 JSON
 *   ncm-login --check         只检查已有会话，不弹二维码
 *   ncm-login --out <path>    同时把 JSON 写进文件
 *
 * 退出码：0 成功 / 2 用户取消 / 1 失败
 *
 * 关键点：整个登录流程都在 WKWebView 的页面里 fetch 完成，请求天然带
 * 浏览器指纹与完整 cookie 链，不会触发 8821 安全环境风控；登录成功后
 * 用 httpCookieStore.getAllCookies 取回 httpOnly 的 MUSIC_U。
 */
import Cocoa
import WebKit
import CoreImage

// ---------------------------------------------------------------- args

var outPath: String? = nil
var checkOnly = false
var bridgeMode = false
do {
  var i = 1
  let args = CommandLine.arguments
  while i < args.count {
    switch args[i] {
    case "--check": checkOnly = true
    case "--qr": bridgeMode = true
    case "--out":
      if i + 1 < args.count { outPath = args[i + 1]; i += 1 }
    default: break
    }
    i += 1
  }
}

let TIMEOUT_SECONDS: Double = bridgeMode ? 900 : (checkOnly ? 12 : 300)

// ---------------------------------------------------------------- output

func emit(_ payload: [String: Any], _ code: Int32) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: payload, options: [])) ?? Data("{}".utf8)
  if let path = outPath { try? data.write(to: URL(fileURLWithPath: path)) }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(code)
}

func fail(_ message: String, _ reason: String, _ code: Int32 = 1) -> Never {
  emit(["ok": false, "reason": reason, "error": message], code)
}

/// 桥接模式（--qr）用：进程不退出，一行一个 JSON 事件往外写。
func emitLine(_ payload: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: payload, options: [])) ?? Data("{}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

// ---------------------------------------------------------------- qr

func makeQR(_ text: String, scale: CGFloat, border: CGFloat) -> Data? {
  guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
  filter.setValue(text.data(using: .utf8), forKey: "inputMessage")
  filter.setValue("M", forKey: "inputCorrectionLevel")
  guard let output = filter.outputImage else { return nil }
  let scaled = output.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
  let width = scaled.extent.width + border * 2
  let height = scaled.extent.height + border * 2
  guard let ctx = CGContext(
    data: nil, width: Int(width), height: Int(height),
    bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else { return nil }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
  ctx.interpolationQuality = .none
  if let cg = CIContext().createCGImage(scaled, from: scaled.extent) {
    ctx.draw(cg, in: CGRect(x: border, y: border, width: scaled.extent.width, height: scaled.extent.height))
  }
  guard let image = ctx.makeImage() else { return nil }
  return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
}

// ---------------------------------------------------------------- controller

final class Login: NSObject, WKNavigationDelegate, NSWindowDelegate {
  var window: NSWindow!
  var web: WKWebView!
  var timer: Timer?
  var deadline: Date!
  var tick = 0
  var key = ""
  var lastCode = -1
  var finished = false
  var qrShown = false

  func start() {
    if bridgeMode { startBridge(); return }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 460, height: 620), configuration: config)
    web.navigationDelegate = self
    web.customUserAgent =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 460, height: 620),
      styleMask: [.titled, .closable], backing: .buffered, defer: false
    )
    window.title = checkOnly ? "网易云 · 检查登录状态" : "登录网易云音乐"
    window.contentView = web
    window.delegate = self
    window.level = .floating
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    deadline = Date().addingTimeInterval(TIMEOUT_SECONDS)
    web.load(URLRequest(url: URL(string: "https://music.163.com/")!))
  }


  // ------------------------------------------------------------ bridge (--qr)

  /// --qr 模式：窗口隐藏，把登录流程做成一个长驻进程。
  /// stdin 一行一个命令：START / POLL <key> / STATUS / STOP / QUIT
  /// stdout 一行一个 JSON 事件：ready / key / scanned / ok / expired / risk / error
  ///
  /// 为什么不用 node 直接 fetch：803 那一包的 MUSIC_U 是 httpOnly cookie，
  /// 只有浏览器的 cookie store 收得到，node 侧读 Set-Cookie 头永远拿不到。
  var bridgeReady = false
  var bridgeKey = ""
  var bridgeWaiting = false

  func startBridge() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 460, height: 620), configuration: config)
    web.navigationDelegate = self
    web.customUserAgent =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 460, height: 620),
      styleMask: [.titled, .closable], backing: .buffered, defer: false
    )
    window.title = "AuditID · 网易云登录桥"
    window.contentView = web
    window.delegate = self
    // 不放前台：登录界面在 App 自己的面板里，这个窗口只是后台的浏览器壳。
    window.orderOut(nil)

    deadline = Date().addingTimeInterval(TIMEOUT_SECONDS)
    web.load(URLRequest(url: URL(string: "https://music.163.com/")!))
    readCommands()
  }

  /// 一行一个命令，读到 EOF 就退出（node 侧进程死了没人管这个壳）。
  func readCommands() {
    DispatchQueue.global(qos: .userInitiated).async {
      while let line = readLine(strippingNewline: true) {
        let parts = line.trimmingCharacters(in: .whitespaces).split(separator: " ", maxSplits: 1)
        guard let cmd = parts.first.map({ String($0).uppercased() }), !cmd.isEmpty else { continue }
        let arg = parts.count > 1 ? String(parts[1]).trimmingCharacters(in: .whitespaces) : ""
        DispatchQueue.main.async { self.handle(cmd, arg) }
      }
      DispatchQueue.main.async {
        self.finished = true
        exit(0)
      }
    }
  }

  func handle(_ cmd: String, _ arg: String) {
    guard !finished else { return }
    switch cmd {
    case "START":
      bridgeNewKey()
    case "POLL":
      if !arg.isEmpty { bridgeKey = arg }
      bridgePoll()
    case "PROFILE":
      bridgeProfile()
    case "CLEAR":
      bridgeClear()
    case "STATUS":
      emitLine(["ev": "status", "ready": bridgeReady, "key": bridgeKey])
    case "STOP", "QUIT":
      finished = true
      exit(0)
    default:
      emitLine(["ev": "error", "reason": "bad-command", "error": "未知命令 " + cmd])
    }
  }

  func bridgeNewKey() {
    if bridgeWaiting { return }
    bridgeWaiting = true
    js("""
      const r = await fetch('https://music.163.com/api/login/qrcode/unikey?type=1', {credentials:'include'});
      const j = await r.json();
      return { code: j.code, key: j.unikey || null };
    """) { value in
      self.bridgeWaiting = false
      guard let dict = value as? [String: Any], let fresh = dict["key"] as? String, !fresh.isEmpty else {
        emitLine(["ev": "error", "reason": "unikey-failed", "error": "拿不到登录二维码"])
        return
      }
      self.bridgeKey = fresh
      emitLine(["ev": "key", "key": fresh, "url": "https://music.163.com/login?codekey=\(fresh)"])
    }
  }

  func bridgePoll() {
    guard !bridgeKey.isEmpty, !bridgeWaiting else { return }
    bridgeWaiting = true
    let key = bridgeKey
    js("""
      const r = await fetch('https://music.163.com/api/login/qrcode/client/login?key=\(key)&type=1', {credentials:'include'});
      const t = await r.text();
      let j = null; try { j = JSON.parse(t) } catch (e) {}
      return { code: j ? j.code : -1 };
    """) { value in
      self.bridgeWaiting = false
      guard let dict = value as? [String: Any] else {
        emitLine(["ev": "error", "reason": "poll-failed", "error": "扫码状态查不到"])
        return
      }
      let code = (dict["code"] as? Int) ?? -1
      switch code {
      case 801:
        emitLine(["ev": "wait", "key": key])
      case 802:
        emitLine(["ev": "scanned", "key": key])
      case 803:
        // 一条 POLL 只回一个事件：等 dump 出结果再报，前端不用自己拼状态。
        self.bridgeDump(attempt: 0)
      case 800:
        emitLine(["ev": "expired", "key": key])
      case 8821:
        emitLine(["ev": "risk", "key": key])
      default:
        emitLine(["ev": "wait", "key": key, "code": code])
      }
    }
  }

  /// 退出登录时把浏览器壳里的 cookie 一起清掉 —— 不清的话换号扫码前
  /// PROFILE 还会报上一个账号，用户会以为没退成功。
  func bridgeClear() {
    let store = web.configuration.websiteDataStore
    store.httpCookieStore.getAllCookies { cookies in
      for cookie in cookies where cookie.domain.contains("163.com") {
        store.httpCookieStore.delete(cookie)
      }
      store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                       modifiedSince: Date(timeIntervalSince1970: 0)) {
        emitLine(["ev": "cleared"])
      }
    }
  }

  /// 问一次「现在这个浏览器壳里是不是已经登录了」。已经登录就直接把票交回去，
  /// 省掉一次多余的扫码；也用来给 node 侧验证 cookie store 这条路是通的。
  func bridgeProfile() {
    if bridgeWaiting { return }
    bridgeWaiting = true
    js("""
      const r = await fetch('https://music.163.com/api/nuser/account/get', {credentials:'include'});
      const j = await r.json();
      return { code: j.code, nick: (j.profile && j.profile.nickname) || null,
               vip: (j.profile && j.profile.vipType) || 0,
               uid: (j.profile && j.profile.userId) || 0 };
    """) { value in
      self.bridgeWaiting = false
      let dict = value as? [String: Any]
      let nick = (dict?["nick"] as? String) ?? ""
      if nick.isEmpty {
        emitLine(["ev": "nologin"])
        return
      }
      self.web.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
        guard let musicU = cookies.first(where: { $0.name == "MUSIC_U" && $0.domain.contains("163.com") }) else {
          emitLine(["ev": "nologin", "reason": "no-cookie"])
          return
        }
        let expires = musicU.expiresDate
        emitLine([
          "ev": "ok",
          "cookie": "MUSIC_U=" + musicU.value,
          "userId": (dict?["uid"] as? Int) ?? 0,
          "nickname": nick,
          "vipType": (dict?["vip"] as? Int) ?? 0,
          "expiresAt": expires.map { Int($0.timeIntervalSince1970 * 1000) } ?? 0,
          "cookieLength": musicU.value.count,
        ])
      }
    }
  }

  /// 803 之后账号态要一两百毫秒才落库，等一下再导出，否则拿不到 MUSIC_U。
  func bridgeDump(attempt: Int) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
      self.js("""
        const r = await fetch('https://music.163.com/api/nuser/account/get', {credentials:'include'});
        const j = await r.json();
        return { code: j.code, nick: (j.profile && j.profile.nickname) || null,
                 vip: (j.profile && j.profile.vipType) || 0,
                 uid: (j.profile && j.profile.userId) || 0 };
      """) { value in
        let dict = value as? [String: Any]
        let nick = (dict?["nick"] as? String) ?? ""
        self.web.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
          let musicU = cookies.first(where: { $0.name == "MUSIC_U" && $0.domain.contains("163.com") })
          if let musicU = musicU, !musicU.value.isEmpty {
            let expires = musicU.expiresDate
            emitLine([
              "ev": "ok",
              "key": self.bridgeKey,
              "cookie": "MUSIC_U=" + musicU.value,
              "userId": (dict?["uid"] as? Int) ?? 0,
              "nickname": nick,
              "vipType": (dict?["vip"] as? Int) ?? 0,
              "expiresAt": expires.map { Int($0.timeIntervalSince1970 * 1000) } ?? 0,
              "cookieLength": musicU.value.count,
            ])
            return
          }
          // 票还没落库就再等等；真拿不到才报错，别把「慢」当「失败」。
          // 15 次 × (0.4s 间隔 + 一次 fetch) ≈ 8 秒，仍远小于 node 侧 45 秒的 POLL 超时。
          if attempt >= 15 {
            // 报错时把 store 里实际有什么 cookie 一起带回去：下次再失败，
            // 一眼就能看出是「票根本没发」还是「票叫别的名字」。
            self.web.configuration.websiteDataStore.httpCookieStore.getAllCookies { all in
              let names = all.filter { $0.domain.contains("163.com") }.map { $0.name }.sorted().joined(separator: ",")
              emitLine([
                "ev": "error",
                "reason": "no-cookie",
                "error": "没拿到登录凭据，请重试",
                "nickname": nick,
                "cookieNames": names,
              ])
            }
          } else {
            self.bridgeDump(attempt: attempt + 1)
          }
        }
      }
    }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if !finished { finished = true; emit(["ok": false, "reason": "cancelled"], 2) }
    return true
  }

  func js(_ body: String, _ done: @escaping (Any?) -> Void) {
    web.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { result in
      switch result {
      case .success(let value): done(value)
      case .failure: done(nil)
      }
    }
  }

  func webView(_ w: WKWebView, didFinish navigation: WKNavigation!) {
    if bridgeMode {
      if !bridgeReady {
        bridgeReady = true
        emitLine(["ev": "ready", "page": w.url?.absoluteString ?? ""])
      }
      return
    }
    guard timer == nil else { return }
    if checkOnly {
      // Give the page a moment to restore the session before asking.
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { self.probeSession() }
      return
    }
    probeSession()
  }

  /// Already logged in? Dump the cookie straight away instead of showing a QR.
  func probeSession() {
    js("""
      const r = await fetch('https://music.163.com/api/nuser/account/get', {credentials:'include'});
      const j = await r.json();
      return { code: j.code, nick: (j.profile && j.profile.nickname) || null,
               vip: (j.profile && j.profile.vipType) || 0,
               uid: (j.profile && j.profile.userId) || 0 };
    """) { value in
      if let dict = value as? [String: Any], let nick = dict["nick"] as? String, !nick.isEmpty {
        self.dump(profile: dict)
        return
      }
      if checkOnly { emit(["ok": false, "reason": "not-logged-in"], 1) }
      self.requestKey()
    }
    if !checkOnly && timer == nil {
      timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { _ in self.poll() }
    }
  }

  func requestKey() {
    js("""
      const r = await fetch('https://music.163.com/api/login/qrcode/unikey?type=1', {credentials:'include'});
      const j = await r.json();
      return { code: j.code, key: j.unikey || null };
    """) { value in
      guard let dict = value as? [String: Any], let fresh = dict["key"] as? String, !fresh.isEmpty else {
        self.die("拿不到登录二维码", "unikey-failed")
      }
      self.key = fresh
      self.lastCode = -1
      self.showQR(fresh)
    }
  }

  func showQR(_ key: String) {
    guard let png = makeQR("https://music.163.com/login?codekey=\(key)", scale: 8, border: 32) else {
      self.die("二维码渲染失败", "qr-failed")
    }
    let b64 = png.base64EncodedString()
    js("""
      document.documentElement.innerHTML = ''
        + '<body style="margin:0;background:#f5f5f7;font:13px -apple-system,BlinkMacSystemFont,sans-serif;'
        + 'display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;user-select:none">'
        + '<img src="data:image/png;base64,\(b64)" style="width:260px;height:260px;border-radius:14px;'
        + 'background:#fff;padding:10px;box-shadow:0 2px 18px rgba(0,0,0,.10)">'
        + '<div style="margin-top:20px;color:#1d1d1f;font-size:14px;font-weight:500">用网易云音乐 App 扫码</div>'
        + '<div id="st" style="margin-top:8px;color:#86868b">等待扫码…</div></body>';
      return 'ok';
    """) { _ in }
    qrShown = true
  }

  func status(_ text: String) {
    let quoted = String(data: (try? JSONSerialization.data(withJSONObject: [text])) ?? Data("[]".utf8), encoding: .utf8)?
      .dropFirst().dropLast() ?? "\"\""
    js("const e=document.getElementById('st'); if(e) e.textContent=\(quoted); return 'ok';") { _ in }
  }

  func poll() {
    guard !finished else { return }
    tick += 1
    if Date() > deadline { die("登录超时", "timeout") }
    if key.isEmpty { return }
    js("""
      const r = await fetch('https://music.163.com/api/login/qrcode/client/login?key=\(key)&type=1', {credentials:'include'});
      const t = await r.text();
      let j = null; try { j = JSON.parse(t) } catch (e) {}
      return { code: j ? j.code : -1, nick: (j && j.nickname) || null };
    """) { value in
      guard let dict = value as? [String: Any] else { return }
      let code = (dict["code"] as? Int) ?? -1
      if code != self.lastCode {
        self.lastCode = code
        switch code {
        case 800: self.requestKey()
        case 802: self.status("已扫码，请在手机上确认")
        case 803: self.probeAfterLogin()
        case 8821: self.status("被风控拦截，正在重试…"); self.requestKey()
        default: break
        }
      }
      if self.tick % 30 == 0 && code == 801 { self.status("等待扫码…") }
    }
  }

  /// 803 之后账号态还要一两百毫秒才落库，等一下再导出，否则拿不到 MUSIC_U。
  func probeAfterLogin(attempt: Int = 0) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
      self.js("""
        const r = await fetch('https://music.163.com/api/nuser/account/get', {credentials:'include'});
        const j = await r.json();
        return { code: j.code, nick: (j.profile && j.profile.nickname) || null,
                 vip: (j.profile && j.profile.vipType) || 0,
                 uid: (j.profile && j.profile.userId) || 0 };
      """) { value in
        if let dict = value as? [String: Any], let nick = dict["nick"] as? String, !nick.isEmpty {
          self.dump(profile: dict)
          return
        }
        if attempt >= 6 { self.die("登录已确认但读不到账号，请重试", "profile-timeout") }
        self.probeAfterLogin(attempt: attempt + 1)
      }
    }
  }

  func dump(profile: [String: Any]) {
    guard !finished else { return }
    finished = true
    timer?.invalidate()
    web.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
      guard let musicU = cookies.first(where: { $0.name == "MUSIC_U" && $0.domain.contains("163.com") }) else {
        self.die("没有拿到 MUSIC_U，请重试", "no-cookie")
      }
      self.finished = true
      let expires = musicU.expiresDate
      emit([
        "ok": true,
        "cookie": "MUSIC_U=" + musicU.value,
        "userId": profile["uid"] as? Int ?? 0,
        "nickname": profile["nick"] as? String ?? "",
        "vipType": profile["vip"] as? Int ?? 0,
        "expiresAt": expires.map { Int($0.timeIntervalSince1970 * 1000) } ?? 0,
        "cookieLength": musicU.value.count
      ], 0)
    }
  }

  func die(_ message: String, _ reason: String) -> Never {
    if !finished {
      finished = true
      timer?.invalidate()
    }
    emit(["ok": false, "reason": reason, "error": message], 1)
  }
}

// ---------------------------------------------------------------- run

let app = NSApplication.shared
// 桥接模式藏在后台跑，不抢 Dock 图标也不抢焦点。
app.setActivationPolicy(bridgeMode ? .accessory : .regular)
let controller = Login()
controller.start()
if !bridgeMode {
  DispatchQueue.main.asyncAfter(deadline: .now() + TIMEOUT_SECONDS + 2) {
    if !controller.finished { fail("登录超时", "timeout") }
  }
}
app.run()