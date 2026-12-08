# AuditID · 菜单栏听歌识曲（作者：papllion95）

AuditID 是一个只在本地运行的 macOS 菜单栏 App：抓取系统正在播放的声音，用
Shazam + 网易云双引擎识别歌曲，并可按歌名到聚合站检索、试听、下载。

本 Skill 让 AI agent 通过 App 自带的本地 HTTP 服务和 `auditid.sh` CLI 操作它，
不需要读屏、不需要模拟鼠标。

## 何时使用

- 用户说“识别一下现在放的什么歌”“帮我看看这段音乐是哪首”
- 用户给出歌名/歌手，要“下载无损 / 试听 / 查有没有这个版本”
- 需要读取或整理用户的识别历史

不要用于：识别本地音频文件（用 `auditid.sh listen` 只抓系统正在播放的声音；
文件识别请让用户用 ShotPal 或 ffmpeg 另行处理）、版权判断、批量爬歌。

## 前置条件

1. `/Applications/AuditID.app` 已安装并在运行（菜单栏有波形图标）。
2. 首次使用已授予「屏幕录制」权限（系统设置 → 隐私与安全性 → 屏幕录制）。
3. 服务状态文件存在：`~/.dsh/music-id/desktop-server.json`，内容 `{pid, port, token}`。
   App 空闲 5 分钟后会自动停掉后台服务；此时文件可能过期，点一下菜单栏图标即可重启服务。

## CLI（推荐）

```bash
./auditid.sh status                 # 运行状态 / 采集时长 / 最近历史
./auditid.sh listen [秒]            # 抓 10 秒系统声音识别（默认 10，范围 6–20）
./auditid.sh cancel                 # 取消识别中
./auditid.sh search 冬热 浪漫机率    # 站内检索，列出候选与音质
./auditid.sh preview 冬热 浪漫机率   # 拿一个可播放的直链
./auditid.sh download 冬热 浪漫机率 --flac --out ~/Downloads/x.flac
./auditid.sh reveal ~/Downloads     # 在 Finder 里显示
./auditid.sh quit                   # 退出 App
./auditid.sh context                # 打印 port/token/base（脚本调试用）
```

## HTTP API（等价，端口和 token 从状态文件读取）

所有请求都要带 `x-token: <token>`。

| 方法 | 路径 | body | 说明 |
| --- | --- | --- | --- |
| GET | `/api/state` | — | `{ok,version,listening,seconds,history,captureReady,defaultDirectory}` |
| POST | `/api/listen` | `{seconds?:9}` | 阻塞到识别完成，返回 `{ok,entry:{songs:[...]}}` |
| POST | `/api/cancel` | `{}` | 取消进行中的识别 |
| POST | `/api/search` | `{title,artist}` | 返回 `{ok,keyword,matches:[...],best}` |
| POST | `/api/preview` | `{title,artist}` | 返回 `{ok,url,format,mismatch}` |
| POST | `/api/download` | `{match,format,bitrate,path}` | 下载到绝对路径 |
| POST | `/api/reveal` | `{path}` | Finder 显示 |
| POST | `/api/permissions` | `{}` | 打开屏幕录制设置 |
| POST | `/api/quit` | `{}` | 退出 App |

`songs[]` 字段：`title / artist / source(shazam|netease) / votes / confidence(high|low) /
artwork_url / external_url / album`。同一首歌的多引擎结果已合并，不会重复。

## 使用要点

- 识别需要系统里**真的在播放声音**；安静环境会返回 `没有听到声音`。
- 识别约 10 秒采集 + 3–8 秒分析；首轮没结果会自动再跑一轮 6 秒窗口（更长、更容易命中翻唱/混音）。
  `/api/listen` 是阻塞接口，agent 侧请设 40 秒超时。
- 可选引擎：在 `~/.dsh/music-id/providers.json` 里配置 AudD（`audd.token`）或
  ACRCloud（`acrcloud.host/access_key/access_secret`），识别时会和 Shazam / 网易云一起投票。
- 下载源是第三方聚合站，音质以 `search` 返回的 `formats` 为准；mismatch=true 表示
  站内只有近似版本，回复用户时要说明。
- 历史文件：`~/.dsh/music-id/history.json`（重装不丢）。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `服务还没启动` | 让用户点一下菜单栏图标；或 `open -a AuditID` |
| `连不上识别服务` | 检查网络；网易云接口不稳定时重试一次 |
| `没有屏幕录制权限` | 右键菜单栏图标 →「申请屏幕录制权限…」 |
| 下载得到的是试听片段 | 换一个候选/音质；App 已按声明大小校验 |

## 数据与合规

音频不上传第三方；仅把 3–5 秒窗口的指纹/片段交给 Shazam 与网易云识别。
下载内容仅供个人检索试听，请遵守当地版权法规。
