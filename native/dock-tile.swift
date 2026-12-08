// dock-tile — AuditID 的 Dock 图标（六态 logo 动效）
//
// 为什么是独立小程序而不是改主程序：
//   AuditID 主进程只有编译产物（源码不在构建树里），而 NSDockTile 只能由
//   应用自己在自己的 tile 上画。所以这里做一个只负责「Dock 图标」的小 App：
//   .regular 激活策略让它出现在 Dock，自绘 contentView 画五柱 logo，
//   状态全部通过本地 HTTP 从 AuditID 后端（desktop-server.json 的 port/token）拉。
//
// 六态：idle / listening / loading / matched / done / failed
// 调试：MUSICID_DOCK_FORCE=listening 直接锁死某一态（截图/验收用）

import Cocoa
import Foundation

// MARK: - 后端握手

struct Handshake: Decodable { let pid: Int; let port: Int; let token: String }

final class Backend {
    static let shared = Backend()
    private var port = 0
    private var token = ""
    private let lock = NSLock()

    private var handshakeURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".dsh/music-id/desktop-server.json")
    }

    var appPath: String { "/Applications/AuditID.app" }

    private func reload() -> Bool {
        guard let data = try? Data(contentsOf: handshakeURL),
              let hs = try? JSONDecoder().decode(Handshake.self, from: data) else { return false }
        lock.lock(); port = hs.port; token = hs.token; lock.unlock()
        return true
    }

    /// 同步 GET /api/state；连不上返回 nil（后端没起来 = 应用没在跑）
    func state() -> [String: Any]? {
        return request(path: "/api/state", method: "GET", body: nil)
    }

    func post(_ path: String, _ json: String) {
        _ = request(path: path, method: "POST", body: json.data(using: .utf8))
    }

    /// 后端重启会换端口，握手文件也会被删掉重建：请求失败时强制重读一次再试。
    private func request(path: String, method: String, body: Data?) -> [String: Any]? {
        if let out = once(path: path, method: method, body: body, forceReload: false) { return out }
        return once(path: path, method: method, body: body, forceReload: true)
    }

    private func once(path: String, method: String, body: Data?, forceReload: Bool) -> [String: Any]? {
        lock.lock()
        let cached = port
        lock.unlock()
        if (cached == 0 || forceReload) && !reload() { return nil }
        lock.lock()
        let portNow = port, tokenNow = token
        lock.unlock()
        guard let url = URL(string: "http://127.0.0.1:\(portNow)\(path)") else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = 0.35
        req.httpMethod = method
        req.setValue(tokenNow, forHTTPHeaderField: "x-token")
        if body != nil { req.setValue("application/json", forHTTPHeaderField: "content-type") }
        req.httpBody = body

        let sem = DispatchSemaphore(value: 0)
        var out: [String: Any]?
        URLSession.shared.dataTask(with: req) { data, _, _ in
            if let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                out = obj
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 0.6)
        return out
    }
}

// MARK: - 六态

enum TileState: String {
    case idle, listening, loading, matched, done, failed

    var label: String {
        switch self {
        case .idle: return "待机"
        case .listening: return "正在听"
        case .loading: return "识别中"
        case .matched: return "识别到歌曲"
        case .done: return "已完成"
        case .failed: return "没有结果"
        }
    }

    var animated: Bool { self != .idle && self != .done && self != .failed }
}

// MARK: - Dock tile 画布

final class TileView: NSView {
    var state: TileState = .idle { didSet { stateAt = CACurrentMediaTime() } }
    /// 后端没连上：整块压暗，提示「AuditID 没在跑」
    var offline = false
    private var stateAt = CACurrentMediaTime()
    private let ratio: [CGFloat] = [0.3975, 0.6894, 1, 0.6894, 0.3975]

    override var isFlipped: Bool { false }

    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    /// 这一帧是否还有肉眼可见的变化。静止态用低帧率重绘就够了，
    /// 常驻 30fps 在 Dock 里白烧 CPU（实测 ~4%）。
    var needsFastFrames: Bool {
        guard !reduceMotion else { return false }
        if state == .listening || state == .loading { return true }
        // matched 全程要快帧（逐根弹起 55ms 错峰 + 白闪）
        if state == .matched { return CACurrentMediaTime() - stateAt < 2.2 }
        // done / failed 的角标淡入 + 柱子回弹大约 1.8 秒收干净，之后可以降速
        return CACurrentMediaTime() - stateAt < 1.8
    }

    private func spring(_ t: Double, _ freq: Double, _ zeta: Double) -> Double {
        if t <= 0 { return 0 }
        let w = freq * .pi * 2
        let wd = w * (1 - zeta * zeta).squareRoot()
        return 1 - exp(-zeta * w * t) * (cos(wd * t) + (zeta * w / wd) * sin(wd * t))
    }

    private func heightOf(_ i: Int, _ t: Double) -> CGFloat {
        if reduceMotion { return 1 }
        switch state {
        case .idle:
            return 1 + CGFloat(sin(t * 0.85 + Double(i) * 0.55)) * 0.055
        case .listening:
            let v = sin(t * 6.1 + Double(i) * 1.9) * 0.5 + sin(t * 3.3 + Double(i) * 3.1) * 0.5
            return 0.55 + 0.62 * CGFloat(abs(v))
        case .loading:
            // 充能：每根柱子错相位地顶起来，读作「在算」
            let p = fmod(t * 1.5 - Double(i) * 0.13 + 4, 1.0)
            return 0.42 + 0.58 * CGFloat(p < 0.5 ? p * 2 : (1 - p) * 2)
        case .matched:
            let d = Double(i) * 0.055
            let st = t - d
            if st <= 0 { return 0.52 }
            return 0.52 + 0.48 * CGFloat(spring(st, 2.15, 0.30))
        case .done:
            return 1 + 0.10 * CGFloat(max(0, min(1, spring(t, 2.8, 0.4))))
        case .failed:
            let shake = sin(t * 62) * exp(-t * 6) * 0.10
            return 1 + CGFloat(shake) * (i % 2 == 0 ? 1 : -1)
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let S = min(bounds.width, bounds.height)
        let ox = (bounds.width - S) / 2
        let oy = (bounds.height - S) / 2
        let t = reduceMotion ? 0 : CACurrentMediaTime() - stateAt

        let rect = CGRect(x: ox, y: oy, width: S, height: S)
        let rad = S * (13.0 / 44.0)
        let plate = CGPath(roundedRect: rect, cornerWidth: rad, cornerHeight: rad, transform: nil)

        // 底板渐变（和 Web 端 .mi-mark 同一组色）
        ctx.saveGState()
        ctx.addPath(plate); ctx.clip()
        let colors = [
            NSColor(srgbRed: 0x5E/255.0, green: 0x5C/255.0, blue: 0xE6/255.0, alpha: 1).cgColor,
            NSColor(srgbRed: 0x0A/255.0, green: 0x84/255.0, blue: 0xFF/255.0, alpha: 1).cgColor,
            NSColor(srgbRed: 0x32/255.0, green: 0xAD/255.0, blue: 0xE6/255.0, alpha: 1).cgColor,
        ]
        if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 0.55, 1]) {
            ctx.drawLinearGradient(grad,
                                   start: CGPoint(x: rect.minX + S * 0.1, y: rect.maxY),
                                   end: CGPoint(x: rect.minX + S * 0.9, y: rect.minY),
                                   options: [])
        }
        ctx.restoreGState()

        let BW = S * 0.126 * 0.62
        let PITCH = S * 0.2185 * 0.88
        let MAXH = S * 0.644 * 0.72
        let barColor: NSColor = state == .failed
            ? NSColor(srgbRed: 1.0, green: 0.70, blue: 0.67, alpha: 1)
            : .white
        ctx.setFillColor(barColor.cgColor)
        for i in 0..<5 {
            let cx = ox + S / 2 + (CGFloat(i) - 2) * PITCH
            let h = max(BW * 1.5, MAXH * ratio[i] * heightOf(i, t))
            let bar = CGRect(x: cx - BW / 2, y: oy + S / 2 - h / 2, width: BW, height: h)
            ctx.addPath(CGPath(roundedRect: bar, cornerWidth: BW / 2, cornerHeight: BW / 2, transform: nil))
            ctx.fillPath()
        }

        // 正在听：外扩细边（一圈一圈往外走）
        if state == .listening && !reduceMotion {
            let ph = CGFloat(fmod(t / 1.5, 1.0))
            ctx.saveGState()
            ctx.setAlpha((1 - ph) * 0.5)
            ctx.setStrokeColor(NSColor(srgbRed: 0x0A/255.0, green: 0x84/255.0, blue: 0xFF/255.0, alpha: 1).cgColor)
            ctx.setLineWidth(1.6 * S / 44)
            let grow = S * 0.24 * ph
            let r = CGRect(x: ox - grow, y: oy - grow, width: S + grow * 2, height: S + grow * 2)
            ctx.addPath(CGPath(roundedRect: r, cornerWidth: rad + grow * 0.5, cornerHeight: rad + grow * 0.5, transform: nil))
            ctx.strokePath()
            ctx.restoreGState()
        }

        // 命中：整块白闪（0.17 → 240ms 退到 0，和柱子弹跳同拍）
        if state == .matched && !reduceMotion && t < 0.32 {
            let fp = max(0, min(1, t / 0.26))
            ctx.saveGState()
            ctx.setAlpha(0.17 * (1 - (1 - pow(1 - fp, 3))))
            ctx.setFillColor(NSColor.white.cgColor)
            ctx.addPath(plate); ctx.fillPath()
            ctx.restoreGState()
        }

        if state == .done {
            badge(ctx, S: S, ox: ox, oy: oy, color: NSColor(srgbRed: 0x2F/255.0, green: 0x9E/255.0, blue: 0x44/255.0, alpha: 1), check: true, t: t)
        }
        if state == .failed {
            badge(ctx, S: S, ox: ox, oy: oy, color: NSColor(srgbRed: 0xE0/255.0, green: 0x31/255.0, blue: 0x31/255.0, alpha: 1), check: false, t: t)
        }

        // 离线：压暗整块（后端没起来，点图标就是启动 AuditID）
        if offline {
            ctx.saveGState()
            ctx.setAlpha(0.55)
            ctx.setFillColor(NSColor(srgbRed: 0.08, green: 0.09, blue: 0.11, alpha: 1).cgColor)
            ctx.addPath(plate); ctx.fillPath()
            ctx.restoreGState()
        }
    }

    private func badge(_ ctx: CGContext, S: CGFloat, ox: CGFloat, oy: CGFloat, color: NSColor, check: Bool, t: Double) {
        let a = reduceMotion ? 1.0 : max(0, min(1, (t - 0.02) / 0.26))
        if a <= 0.001 { return }
        let cx = ox + S * 0.775
        // 未翻转坐标系：0.225 从顶部量下来 = 0.775 从底部量上去
        let cy = oy + S * 0.775
        let r = S * 0.165
        ctx.saveGState()
        ctx.setAlpha(CGFloat(a))
        ctx.setFillColor(color.cgColor)
        ctx.fillEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
        ctx.setStrokeColor(NSColor.white.cgColor)
        ctx.setLineWidth(max(1.4, S * 0.034))
        ctx.setLineCap(.round); ctx.setLineJoin(.round)
        ctx.beginPath()
        if check {
            ctx.move(to: CGPoint(x: cx - r * 0.42, y: cy - r * 0.02))
            ctx.addLine(to: CGPoint(x: cx - r * 0.10, y: cy - r * 0.36))
            ctx.addLine(to: CGPoint(x: cx + r * 0.44, y: cy + r * 0.34))
        } else {
            let d = r * 0.38
            ctx.move(to: CGPoint(x: cx - d, y: cy - d)); ctx.addLine(to: CGPoint(x: cx + d, y: cy + d))
            ctx.move(to: CGPoint(x: cx + d, y: cy - d)); ctx.addLine(to: CGPoint(x: cx - d, y: cy + d))
        }
        ctx.strokePath()
        ctx.restoreGState()
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    /// 后端（server.mjs）靠这个文件判断图标是否已经在跑，避免每次开 App 都多出一个图标。
    private static var pidFile: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".dsh/music-id/dock-tile.pid")
    }
    private var view: TileView!
    private var frameTimer: Timer?
    private var pollTimer: Timer?
    private var lastEntryId = ""
    /// 首次连上后端时列表里已有的历史不该当成「刚识别到」播动效，
    /// 只记下来当基线（和面板里 stateLoaded 的做法一致）。
    private var seeded = false
    private var lastState: TileState = .idle
    private var holdUntil: CFTimeInterval = 0
    private var listenStartedAt: CFTimeInterval = 0
    private var menu: NSMenu!
    private var forced: TileState?

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.setActivationPolicy(.regular)
        try? FileManager.default.createDirectory(at: Self.pidFile.deletingLastPathComponent(),
                                                 withIntermediateDirectories: true)
        try? String(ProcessInfo.processInfo.processIdentifier).write(to: Self.pidFile, atomically: true, encoding: .utf8)
        for sig in [SIGTERM, SIGINT, SIGQUIT] {
            signal(sig, { _ in
                try? FileManager.default.removeItem(at: AppDelegate.pidFile)
                exit(0)
            })
        }

        if let raw = ProcessInfo.processInfo.environment["MUSICID_DOCK_FORCE"],
           let s = TileState(rawValue: raw) {
            forced = s
        }

        buildMainMenu()

        view = TileView(frame: CGRect(x: 0, y: 0, width: 128, height: 128))
        NSApp.dockTile.contentView = view
        NSApp.dockTile.display()

        menu = NSMenu()
        menu.delegate = self

        // Dock 菜单偶尔要求有 key window 才弹得出来，这里挂一个 1px 隐形窗口
        let w = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 1, height: 1),
                         styleMask: [.borderless], backing: .buffered, defer: false)
        w.alphaValue = 0
        w.isOpaque = false
        w.orderFrontRegardless()

        frameTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
            self?.tick()
        }
        RunLoop.main.add(frameTimer!, forMode: .common)

        pollTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: true) { [weak self] _ in
            DispatchQueue.global(qos: .utility).async { self?.poll() }
        }
        poll()
    }

    private func tick() {
        if let f = forced, view.state != f {
            lastState = f
            view.state = f
        }
        // 动效期间 30fps；静止态降到 ~7.5fps（待机呼吸幅度只有 ±5.5%，
        // 这个帧率肉眼分辨不出来），常驻 CPU 从 ~4% 降到 1% 出头。
        tickCount &+= 1
        if view.needsFastFrames || tickCount % 4 == 0 {
            NSApp.dockTile.display()
        }
    }

    private var tickCount = 0

    private func poll() {
        let snapshot = Backend.shared.state()
        DispatchQueue.main.async { self.apply(snapshot) }
    }

    private func apply(_ s: [String: Any]?) {
        if ProcessInfo.processInfo.environment["MUSICID_DOCK_DEBUG"] != nil {
            let n = (s?["history"] as? [[String: Any]])?.count ?? -1
            FileHandle.standardError.write("apply state=\(s == nil ? "nil" : "ok") hist=\(n) listening=\(String(describing: s?["listening"])) view=\(view.state.rawValue)\n".data(using: .utf8)!)
        }
        if forced != nil { return }
        guard let s else {
            view.offline = true
            holdUntil = 0
            setState(.idle)
            return
        }
        view.offline = false

        let listening = (s["listening"] as? Bool) ?? false
        let seconds = (s["seconds"] as? Double) ?? 9
        let history = (s["history"] as? [[String: Any]]) ?? []
        let top = history.first
        let topId = (top?["id"] as? String) ?? ""
        let songs = (top?["songs"] as? [[String: Any]]) ?? []
        let silent = (top?["silent"] as? Bool) ?? false

        if listening {
            if lastState != .listening { listenStartedAt = CACurrentMediaTime() }
            // 采集结束但还没出结果的那一段，读作「识别中」
            if CACurrentMediaTime() - listenStartedAt > seconds + 1.5 {
                setState(.loading)
            } else {
                setState(.listening)
            }
            return
        }

        if !seeded {
            seeded = true
            lastEntryId = topId
            setState(.idle)
            return
        }

        if !topId.isEmpty && topId != lastEntryId {
            lastEntryId = topId
            if silent || songs.isEmpty {
                flash(.failed, 5.0)
            } else {
                flash(.matched, 2.0)
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
                    guard let self, self.forced == nil else { return }
                    // 绿勾要停一会儿才算「看见结果了」，不能刚亮就被下一轮轮询按回待机
                    self.setState(.done)
                    self.holdUntil = CACurrentMediaTime() + 6.0
                }
            }
            return
        }

        if CACurrentMediaTime() < holdUntil { return }
        setState(.idle)
    }

    private func flash(_ s: TileState, _ seconds: Double) {
        setState(s)
        holdUntil = CACurrentMediaTime() + seconds
    }

    private func setState(_ next: TileState) {
        if next == lastState && next != .matched { return }
        lastState = next
        view.state = next
        if next == .idle { holdUntil = 0 }
    }

    // MARK: Dock 菜单

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        rebuildMenu()
        return menu
    }

    private func rebuildMenu() {
        menu.removeAllItems()
        let head = NSMenuItem(title: "AuditID · \(view.offline ? "未运行" : lastState.label)", action: nil, keyEquivalent: "")
        head.isEnabled = false
        menu.addItem(head)
        menu.addItem(.separator())
        menu.addItem(item("开始识别", #selector(listenNow)))
        menu.addItem(item("打开面板", #selector(openPanel)))
        menu.addItem(.separator())
        menu.addItem(item("退出 Dock 图标", #selector(quitTile)))
        for i in menu.items where i.action != nil { i.target = self }
    }

    private func item(_ title: String, _ action: Selector) -> NSMenuItem {
        NSMenuItem(title: title, action: action, keyEquivalent: "")
    }

    @objc private func listenNow() {
        // 后端没起来就先拉起 App，稍等一下再发识别
        if Backend.shared.state() == nil {
            openPanel()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.4) {
                Backend.shared.post("/api/listen", #"{"seconds":9}"#)
            }
            return
        }
        Backend.shared.post("/api/listen", #"{"seconds":9}"#)
    }

    @objc private func openPanel() {
        NSWorkspace.shared.open(URL(fileURLWithPath: Backend.shared.appPath))
    }

    @objc private func quitTile() {
        NSApp.terminate(nil)
    }

    func applicationWillTerminate(_ notification: Notification) {
        try? FileManager.default.removeItem(at: Self.pidFile)
    }

    // 点 Dock 图标 = 打开面板。
    // 这个 App 自己没有窗口，被激活后会占住菜单栏、把当前 App 挤到后台，
    // 所以点完立刻把焦点让回去（面板是 AuditID 主 App 弹的，不靠这里）。
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        openPanel()
        NSApp.hide(nil)
        return false
    }

    /// 万一它还是被切到前台（Cmd-Tab、Dock 长按），菜单栏至少不是空的。
    private func buildMainMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(NSMenuItem(title: "关于 AuditID", action: nil, keyEquivalent: ""))
        appMenu.addItem(.separator())
        let hide = NSMenuItem(title: "隐藏", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(hide)
        appMenu.addItem(NSMenuItem(title: "退出 Dock 图标", action: #selector(quitTile), keyEquivalent: "q"))
        for i in appMenu.items where i.action != nil { i.target = i.action == #selector(quitTile) ? self : nil }
        appItem.submenu = appMenu
        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
