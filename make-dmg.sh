#!/bin/bash
# AuralID / AudioID 打包脚本 —— 生成可直接分发的 DMG。
#
#   ./make-dmg.sh              两个变体都打
#   ./make-dmg.sh AuralID      只打沉浸版
#   ./make-dmg.sh AudioID      只打卡片版
#
# 产物：dist/AuralID-2.1.0.dmg、dist/AudioID-2.1.1.dmg（含 SHA256）
#
# 前提：先跑 ./make-auralid.sh（或 ./make-auralid.sh --lyrics=card）把 .app 构建出来。
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
TEMPLATES="${ROOT}/templates"
DIST="${ROOT}/dist"
STAGE_ROOT="${ROOT}/build/dmg"
mkdir -p "${DIST}"

variant_meta() {
  case "$1" in
    AuditID) echo "AuditID|com.papllion95.musicid|music-id|2.2.7|52|沉浸全屏" ;;
    *) echo "" ;;
  esac
}

pack_one() {
  local NAME="$1"
  local META; META="$(variant_meta "${NAME}")"
  if [ -z "${META}" ]; then echo "未知变体：${NAME}" >&2; exit 1; fi
  IFS='|' read -r APP BUNDLE DATAID VERSION BUILD STYLE <<< "${META}"
  local APPUPPER; APPUPPER="$(echo "${APP}" | tr '[:lower:]' '[:upper:]')"

  local SRC="${ROOT}/build/${APP}.app"
  if [ ! -d "${SRC}" ]; then
    echo "找不到 ${SRC} —— 先跑 ./make-auralid.sh" >&2
    exit 1
  fi

  local VOL="${APP} ${VERSION}"
  local STAGE="$STAGE_ROOT/${APP}"
  rm -rf "${STAGE}" "${DIST}/${APP}-${VERSION}-papllion95.dmg"
  mkdir -p "${STAGE}"

  echo "==> ${APP} ${VERSION} (${STYLE})"
  # ditto 保签名、保扩展属性；-rsrc 会重打包资源分支，反而可能破签，这里不用
  ditto "${SRC}" "${STAGE}/${APP}.app"
  ln -s /Applications "${STAGE}/Applications"

  # --- Skill：CLI 入口，路径与数据目录都跟着变体走 ---
  mkdir -p "${STAGE}/Skill"
  sed -e "s#/Applications/AuditID.app#/Applications/${APP}.app#g" \
      -e "s#\$HOME/.dsh/music-id#\$HOME/.dsh/${DATAID}#g" \
      -e "s#\.dsh/music-id#.dsh/${DATAID}#g" \
      -e "s#~/.dsh/music-id#~/.dsh/${DATAID}#g" \
      -e "s#AuditID#${APP}#g" \
      -e "s#auditid\.sh#${APP}.sh#g" \
      -e "s#AUDITID_#${APPUPPER}_#g" \
      "${TEMPLATES}/auditid.sh" > "${STAGE}/Skill/${APP}.sh"
  chmod +x "${STAGE}/Skill/${APP}.sh"
  sed -e "s#/Applications/AuditID.app#/Applications/${APP}.app#g" \
      -e "s#\.dsh/music-id#.dsh/${DATAID}#g" \
      -e "s#AuditID#${APP}#g" \
      -e "s#auditid\.sh#${APP}.sh#g" \
      -e "s#AUDITID_#${APPUPPER}_#g" \
      "${TEMPLATES}/SKILL.md" > "${STAGE}/Skill/SKILL.md"

  # --- 解除隔离 ---
  cat > "${STAGE}/解除隔离.command" <<EOF
#!/bin/bash
set -e
cd "\$(dirname "\$0")"
APP="/Applications/${APP}.app"
if [ ! -d "\$APP" ]; then
  echo "请先把 ${APP} 拖进「应用程序」，再运行这个脚本。"
  read -r -p "按回车退出…" _
  exit 1
fi
xattr -dr com.apple.quarantine "\$APP" 2>/dev/null || true
chmod +x "\$APP/Contents/Resources/runtime/bin/"* 2>/dev/null || true
echo "已解除隔离限制，正在打开 ${APP}…"
open "\$APP"; sleep 1
EOF
  chmod +x "${STAGE}/解除隔离.command"

  # --- 安装说明 ---
  cat > "${STAGE}/安装说明.txt" <<EOF
${APP} ${VERSION}
作者：papllion95

有声音经过的时候，它替你留意。

视频里的人声、唱片店的背景乐、播客片头那段说不上名字的钢琴——
你只管听，它负责记住。识别、试听、下载、留档，都在这台机器上完成，
声音不离开你的电脑，出去的只是一段指纹。

运行组件全部内置（Node 24 / ffmpeg 8.0 / 采集器），
不需要 Homebrew，不需要 python，不需要联网装依赖。开箱即用。

安装
1. 把左边的 ${APP} 拖进 Applications，覆盖旧版即可。
2. 首次打开如提示"无法验证开发者"：右键 → 打开 → 再点"打开"。
   如提示"已损坏，无法打开"：双击「解除隔离.command」。
3. 允许「屏幕录制」权限。

注意：这一版沿用原来的 App 名与标识（AuditID / com.papllion95.musicid），
是替换安装，不能和旧版同时运行。历史记录、设置、下载偏好都沿用
~/.dsh/music-id/，升级后列表不会清空。

识别引擎
- 网易云音频指纹（内置、免费、中文强）。
- 一次最多听 15 秒：采满 4.2 秒就先判一次，命中立刻返回（正常歌曲 4~5 秒出结果）；
  没听出来就每 3 秒再判一次，一直听到 15 秒，仍然没有结果才报错。
- 同一首歌在 15 分钟内再识别一次，不会在列表里多出一条，而是把上一条的
  次数加一（显示"听到 N 次"），顺带记下新的候选版本。
- 指纹在本机算、在本机缓存 60 秒，音频不上传，只上传指纹特征。
- 可选：~/.dsh/music-id/providers.json 里填 AudD / ACRCloud 的 key，
  配好后 ./Skill/${APP}.sh providers 可查看状态。

2.2.7 改了什么

一句话：播放从这一首的第一个字开始，上一首/下一首换的是这首歌的【音源】。

播放不再"一点就到结尾"
- 根因是识别接口给的播放位置单位是毫秒，被当成秒用了：
  26440 被写成"第 26440 秒"，浏览器一夹就夹到最后一秒，于是进度条直接到底。
  这一版把这个换算改对，并且干脆不再从识别位置起播 —— 永远从头放。
- 暂停之后再按播放、或者一首已经放完再按一次，都从 0 开始，
  不会在最后一秒接上再立刻结束。

上一首 / 下一首 = 上一个音源 / 下一个音源
- 网易云查到正版时它排在第 1 条，后面依次是聚合站的录音版；
  左右一按就在这几条音源之间走，副标题写明"音源 2/5 · 酷我音源"。
- 清单里混进来的副歌剪辑、试听片段（只有一分多钟的那种）会被剔掉：
  用识别到的总时长当尺子，短于一半的不算一条音源。
- 一条都放不出来时自动顺延到下一条；整张清单都试过才报错。
- 已登录且这首歌确实没有网易云版时，副标题会写"网易云无此曲"，
  免得一直按下去以为正版还在后面。

账号管理挪进右键菜单
- 列表里右键任意一条 → 底部多出「切换网易云账号」「退出网易云登录」。
  面板底部那行提示照旧，只是不再负责换号/退出。
- 换号会先把旧账号退干净再出新码；不这么做的话，后端会认为
  "这个壳里已经登录过"，直接回登录成功，用户看不到二维码。

2.2.0 改了什么

一句话：把播放条从"按钮堆"改成"围绕这首歌的操作"。

版本，不是下一首
- 上一首 / 下一首 现在换的是【这首歌的不同版本】，不是换歌。（2.2.7 起统一叫"音源"，见上。）
  聚合站对同一首歌常有原版、A Capella、Live、翻唱、女声版好几条，
  以前要一条条点开下载页去试，现在播放条上左右一按就换一版。
- 播放条副标题会写清"第 2/8 版"，按下就知道自己换到了哪。
- 换版本会跳过没有音源的那些（后端返回 unavailable 时前端自动顺延到下一版）。
- 只保留歌名真正相同的版本：「冬热」不会再换到「冬热巧克力暖洋洋」
  这种名字像、其实是另一首歌的结果。
- 搜索不认艺人时自动退回只用歌名重搜（实测带艺人搜「晴天」是 0 条，
  只搜「晴天」有 8 条）。

播放键不再是死的
- 以前刚识别完、歌词面板自动摊开时，按播放键没有任何反应 ——
  那时还没有音源。现在按下去会当场解析并播放。

去掉的东西
- 循环播放整个删掉（单曲循环 / 列表循环）。这首歌放完就顺到列表下一首，
  到末尾就停 —— 识别工具不需要循环，误触反而会一直响。
- 播放条右侧的关闭键删掉。现在点列表空白处收起播放条，
  点某一行打开。
- 识别时左上角的横条提示删掉。菜单栏图标本身在转，横幅是多余的噪音。

歌词
- 纯音乐也能点"看歌词"：面板照常摊开，写"这首歌没有歌词"，
  并给一个"重新获取"。以前没词就把面板关掉，点了跟没点一样。
- 歌词可以拖着看、也能用滚轮/触控板滚，松手 2 秒后自动回到正在唱的那一句。
  拖动时那一句点下去不会误触 seek。
- 正在载入歌词时不再是空白 + 一行灰字，改成 6 行宽度不等的骨架占位，
  行高跟真歌词对齐，词到位时不会整页跳一下。
- 滚动机理沿用整列 transform 平移（由播放时间驱动），380ms
  cubic-bezier(.32,.72,0,1)，不和点击、拖动打架。
- 字号四档：当前行 18px/720，相邻行 84% 不透明，隔一行 26%，唱过 20%。

播放键与播放条
- 播放键改成蓝色玻璃：径向高光 + 渐变蓝 + 外扩柔光，形状和歌词页那颗
  44px 的大播放键一致。歌词页那颗放大到 44px 并加了柔光。
- 播放条去掉了用 opacity 淡入 —— 在 WKWebView 里那个 opacity 会让
  毛玻璃整块失效，进场瞬间是块灰塑料板。改成把透明度乘进背景 alpha，
  毛玻璃全程都在。

其它
- 修复歌词自动回弹的一个 bug：判断"是否减弱动效"写错成恒真，
  回弹一直是瞬间跳回而不是弹回去。
- 拖歌词不再把文字刷蓝。
- 列表检索框、右键菜单、双击播放、读屏播报、下载真实进度（"下载中 51%"）
  这些都在，和上一版一致。
- 菜单栏图标：待机是五根纯白柱子（跟着菜单栏深浅自动反色），识别中整体转成蓝色。
- 右键菜单：打开面板、立即识别、运行自检、申请屏幕录制权限、音效、
  登录时自动启动、关于 ${APP}、重新启动、退出。
- 长期驻留：打开面板才启动后台 Node，关闭 5 分钟自动退出。
- 数据：~/.dsh/music-id/history.json 与 settings.json。
- 脚本：./Skill/${APP}.sh status / listen / cancel / search / preview / download / reveal / quit
EOF

  # --- 打包 ---
  echo "    压缩中…"
  hdiutil create -volname "${VOL}" -srcfolder "${STAGE}" -ov -format UDZO \
    -fs HFS+ -quiet "${DIST}/${APP}-${VERSION}-papllion95.dmg"
  rm -rf "${STAGE}"

  local SIZE; SIZE=$(stat -f%z "${DIST}/${APP}-${VERSION}-papllion95.dmg")
  echo "    ${DIST}/${APP}-${VERSION}-papllion95.dmg  $((SIZE/1024/1024)) MB"
  # 每次重打都覆盖写：用 >> 的话单独重打一个版本会在同一个文件里叠出几行不同哈希。
  ( cd "${DIST}" && shasum -a 256 "${APP}-${VERSION}-papllion95.dmg" > "SHA256SUMS-${VERSION}.txt" )
}

if [ $# -gt 0 ]; then
  for v in "$@"; do pack_one "$v"; done
else
  pack_one AuditID
fi

echo
echo "完成。挂载检查：open dist/*.dmg"
ls -la "${DIST}"
