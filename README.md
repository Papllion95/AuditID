# AuditID

有声音经过的时候，它替你留意。

视频里的人声、唱片店的背景乐、播客片头那段说不上名字的钢琴——你只管听，它负责记住。识别、试听、下载、留档，都在这台机器上完成，声音不离开你的电脑，出去的只是一段指纹。

macOS 菜单栏 App（`LSUIElement`，不占 Dock）。内置 Node 24 与 ffmpeg 8，不需要 Homebrew、不需要 python、不需要联网装依赖。

---

## 当前版本

| | |
|---|---|
| 版本 | **2.2.1** (build 46) |
| Bundle ID | `com.papllion95.musicid` |
| 最低系统 | macOS 14.0 |
| 架构 | universal (arm64 + x86_64) |

---

## 仓库结构

```
.
├── ui/                     # ★ 前端唯一真源（构建时整体拷进 .app）
│   ├── index.html
│   ├── app.js              # 主逻辑 ~3900 行
│   ├── app.css
│   ├── motion/             # 识别成功的动效（cloud / cover / mark）
│   ├── sfx/                # found / failed / saved / empty 四个音效
│   └── demo-*.html         # 各种状态的静态预览页（调 UI 时直接开浏览器看）
├── src/AuditID.app/        # bundle 骨架
│   └── Contents/Resources/runtime/
│       ├── desktop/
│       │   ├── server.mjs      # 本地 HTTP 后端（端口随机，token 鉴权）
│       │   └── recognize.mjs   # 识别引擎（网易云指纹 / AudD / ACRCloud）
│       ├── lib/                # netease / download / service / client
│       ├── scripts/recognize.py
│       ├── vendor/ncm-afp/     # 网易云音频指纹 wasm
│       └── bin/                # 原生可执行（小体积，随仓库走）
├── native/                 # 原生源码（Swift / ObjC）
│   ├── audio-capture.swift # ScreenCaptureKit + AVAudioEngine 采集
│   ├── menu-icon.m         # 菜单栏图标六态动效（DYLD 注入）
│   ├── dock-tile.swift     # Dock 图标（默认关闭）
│   ├── ncm-login.swift     # 网易云扫码登录
│   └── save-panel.swift    # 独立保存面板进程
├── templates/              # Skill 模板（CLI 入口 / SKILL.md）
├── scripts/fetch-deps.sh   # 拉 Node + ffmpeg（不入库）
├── make-auralid.sh         # 构建 .app
└── make-dmg.sh             # 打 DMG
```

### 关于 `ui/` 只有一份

早期 `src/.../desktop/ui` 和构建树里的 `v7/ui` 各存了一份，两份逐渐 drifted——改了一份不会生效。**现在仓库里只有根目录 `ui/` 这一份**，`make-auralid.sh` 会把它整体覆盖进 bundle。改前端就改 `ui/`。

---

## 构建

```bash
# 1. 拉两个大二进制（只有第一次，或 --force 重下）
./scripts/fetch-deps.sh

# 2. 构建 .app → build/AuditID.app
./make-auralid.sh

# 3. 打 DMG → dist/AuditID-2.2.1-papllion95.dmg
./make-dmg.sh
```

`node`（226MB）与 `ffmpeg`（63MB）不进 git：GitHub 单文件上限 100MB，仓库配额也撑不住。`scripts/fetch-deps.sh` 会从 npmmirror / nodejs.org / evermeet.cx 拉取。

### 只改后端、不动前端

```bash
./make-auralid.sh --no-ui
```

### 版本号

`make-auralid.sh` 顶部的 `VER` / `BUILD` 是唯一来源，脚本会同步改：

- `Contents/Info.plist`（`CFBundleShortVersionString` / `CFBundleVersion`）
- 后端 `server.mjs` 里的 `const VERSION`（`/api/state` 会回给前端）

---

## 改前端

前端是纯静态的，没有构建步骤、没有打包器。两种调试方式：

**静态预览**（不启后端，纯看界面）：直接用浏览器打开 `ui/demo-*.html`。`demo.html` 是索引，`demo-lyrics.html` 是歌词面板，`demo-player.html` 是播放条，`demo-skel*.html` 是骨架屏。

**真机调试**：`make-auralid.sh` 之后打开 `build/AuditID.app`，右键菜单 → 打开面板，页面在 WKWebView 里。改完 `ui/` 重新跑一次 `make-auralid.sh` 覆盖即可。

### 注意 WKWebView 的两个坑

1. **`opacity` 会让毛玻璃整块失效**。播放条进场不能用 `opacity` 淡入，得把透明度乘进背景的 alpha 通道（`rgba()` 的 alpha 或 `backdrop-filter` 那层的底色）。
2. **`prefers-reduced-motion` 判断容易写反**。历史上踩过一次：判断恒真，导致回弹一直是瞬间跳回而不是弹回。

---

## 改原生部分

源码在 `native/`，仓库里同时带了编译好的二进制在 `src/.../runtime/bin/`（小体积，省得每次编译）。

重新编译：

```bash
cd native
swiftc -O -target arm64-apple-macos14.0 audio-capture.swift -o ../src/AuditID.app/Contents/Resources/runtime/bin/audio-capture
# menu-icon 是 ObjC，注意要链上 AppKit
clang -O -framework Cocoa -framework AppKit menu-icon.m -o /tmp/MenuIcon.dylib -dynamiclib
```

`menu-icon.m` 通过 `LSEnvironment.DYLD_INSERT_LIBRARIES` 注入主进程，所以 **bundle 里每个原生组件都必须重新 adhoc 签名，且必须先里后外**。`make-auralid.sh` 已经按正确顺序处理：

```
DockTile.app → SavePanel.app → MenuIcon.dylib → audio-capture → ncm-login → save-panel → 整包
```

顺序反了会出现「直接跑二进制没问题，`open` 打不开且无任何输出」——那是 launchd 拉起时 dyld 注入被内核按 Code Signature Invalid 直接 SIGKILL。

---

## 后端接口

本地 HTTP，端口随机写在 `~/.dsh/music-id/desktop-server.json`（`{pid, port, token}`），除 `/api/state` 外都要带 `x-token` 头。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state` | 全量状态（版本、历史、设置） |
| GET | `/api/permission` | 屏幕录制权限状态 |
| GET | `/api/download-progress` | 下载进度轮询 |
| POST | `/api/listen` | 开始识别（最多听 15 秒） |
| POST | `/api/cancel` | 取消识别 |
| POST | `/api/clear` | 清空历史 |
| POST | `/api/forget` | 删除单条历史 |
| POST | `/api/permissions` | 申请屏幕录制权限 |
| POST | `/api/lyrics` | 按歌名+艺人回查歌词 |
| POST | `/api/search` | 搜索音源（返回多版本候选） |
| POST | `/api/preview` | 解析播放地址 |
| POST | `/api/download` | 下载（慢请求，超时放宽） |
| POST | `/api/save-path` | 选择保存路径 |
| POST | `/api/save-dir` | 设置默认保存目录 |
| POST | `/api/reveal` | 在 Finder 中显示 |
| POST | `/api/hotkey` | 设置全局快捷键 |
| POST | `/api/sfx` | 开关音效 |
| POST | `/api/quit` | 退出 |
| POST | `/api/netease/search` | 网易云搜索 |
| POST | `/api/netease/resolve` | 解析网易云音源 |
| POST | `/api/netease/match` | 网易云匹配 |
| POST | `/api/netease/login` | 扫码登录（慢请求） |
| POST | `/api/netease/login/cancel` | 取消登录 |
| POST | `/api/netease/logout` | 登出 |
| POST | `/api/netease/session` | 会话状态 |

---

## 数据

全部在 `~/.dsh/music-id/`：

- `history.json` — 识别历史
- `settings.json` — 设置
- `providers.json` — 可选，填 AudD / ACRCloud 的 key
- `downloads/` — 下载的文件

---

## 授权

个人项目，仅供学习与自用。识别走网易云音频指纹，下载走网易云接口——请遵守对应服务的使用条款。
