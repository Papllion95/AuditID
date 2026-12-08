#!/bin/bash
# 从 src/AuditID.app 构建一个可以与本机 AuditID 并存对照的 AuralID.app。
#
# 为什么要改名而不是只换版本号：菜单栏 App 的数据目录、bundle id、
# LaunchAgent 名、App 路径全写死在二进制里（launcher 没有源码）。
# 两个 App 共用 ~/.dsh/music-id 就会抢同一个握手文件和 token，
# 菜单栏图标连到别人的后端上 —— 对照测试直接失效。
# 这些字符串长度刚好相等，所以可以原地按字节替换，不动任何偏移。
#
# 用法：./make-auralid.sh                  沉浸歌词版（主推）
#      ./make-auralid.sh --lyrics=card     卡片歌词版（装成 AudioID.app）
#      ./make-auralid.sh --lyrics=focus    焦点歌词版（装成 SonicID.app）
#      ./make-auralid.sh --no-ui           不覆盖 ui/（只重编后端时用）
set -euo pipefail
cd "$(dirname "$0")"

# 变体决定装成哪个名字、用哪套歌词形态。两个 App 名字不同、数据目录不同，
# 可以同时装在一台机器上直接对比，卸载任意一个不影响另一个。
VARIANT=immersive
for arg in "$@"; do
  case "$arg" in
    --lyrics=card) VARIANT=card ;;
    --lyrics=focus) VARIANT=focus ;;
    --lyrics=immersive) VARIANT=immersive ;;
  esac
done

SRC=src/AuditID.app
NAME_FROM=AuditID
# 2.2.0 起改回原名：这一版是"官方"版本，不再做成 AuralID/AudioID 那种并存副本
# （用户明确说过「不用打包 3 份 就打包 1 份 改回原来的名字就 OK 了」）。
# 替换对全部退化成 no-op，脚本其余流程照跑，等价于"原样重打包 + 换版本号"。
NAME_TO=AuditID
BID_FROM=com.papllion95.musicid
BID_TO=com.papllion95.musicid
DIR_FROM=music-id
DIR_TO=music-id
VER=2.2.1
BUILD=46

# 名字长度必须与 AuditID 完全一致（7 个字符）：二进制里的路径是原地等长替换的，
# 长一个字节就会把 __TEXT 里的字符串表挤歪，App 直接起不来。
# 所以变体名只能在 7 字符里挑：AuralID / AudioID 都刚好 7。
if [ "$VARIANT" = focus ]; then
  NAME_TO=SonicID          # 7 字符
  BID_TO=com.papllion95.sonicid   # 22 字符，与 com.papllion95.musicid 等长
  DIR_TO=sonic-id          # 8 字符，与 music-id 等长
  VER=2.1.2
  BUILD=44
elif [ "$VARIANT" = card ]; then
  NAME_TO=AudioID          # 7 字符
  BID_TO=com.papllion95.audioid   # 22 字符，与 com.papllion95.musicid 等长
  DIR_TO=audio-id          # 8 字符，与 music-id 等长
  # 版本号也分开：两个 App 能同时在「关于」里报出各自的版本，
  # 对比测试时不会记混是哪一个。
  VER=2.1.1
  BUILD=43
fi
OUT="build/$NAME_TO.app"

echo "==> 复制 bundle"
rm -rf "$OUT"
mkdir -p build
cp -R "$SRC" "$OUT"
# 同名时 mv 自己到自己会报 "are the same file"，跳过
if [ "$NAME_FROM" != "$NAME_TO" ]; then
  mv "$OUT/Contents/MacOS/$NAME_FROM" "$OUT/Contents/MacOS/$NAME_TO"
fi

NO_UI=0
for arg in "$@"; do
  case "$arg" in
    --no-ui) NO_UI=1 ;;
  esac
done

if [ "$NO_UI" = 0 ]; then
  echo "==> 同步前端（ui/）"
  rm -rf "$OUT/Contents/Resources/runtime/desktop/ui"
  cp -R ui "$OUT/Contents/Resources/runtime/desktop/ui"
  rm -rf "$OUT/Contents/Resources/runtime/desktop/ui/_legacy" \
         "$OUT/Contents/Resources/runtime/desktop/ui"/_probe*.html \
         "$OUT/Contents/Resources/runtime/desktop/ui"/_dev*.html
fi

if [ "$VARIANT" != immersive ]; then
  echo "==> 歌词形态：$VARIANT"
  python3 - "$OUT" "$VARIANT" <<'PYEOF'
import sys, re
out, variant = sys.argv[1:3]
path = out + "/Contents/Resources/runtime/desktop/ui/app.js"
text = open(path, encoding="utf-8").read()
text, n = re.subn(r"const LYRIC_STYLE = '[^']*';", "const LYRIC_STYLE = '" + variant + "';", text, count=1)
assert n == 1, "app.js 里找不到 LYRIC_STYLE"
open(path, "w", encoding="utf-8").write(text)
print("    LYRIC_STYLE =", variant)
PYEOF
fi

echo "==> 改二进制里的固定路径 / 标识"
python3 - "$OUT" "$NAME_FROM" "$NAME_TO" "$BID_FROM" "$BID_TO" "$DIR_FROM" "$DIR_TO" <<'PY'
import sys, os
out, nfrom, nto, bfrom, bto, dfrom, dto = sys.argv[1:8]

# 顺序要紧：长串必须先替换，否则短串替换完会把长串拆碎再也匹配不上。
# com.papllion95.musicid 是 LaunchAgent plist 名和 App 路径的一部分。
pairs = [
    (b"/Applications/%s.app/Contents/MacOS/%s" % (nfrom.encode(), nfrom.encode()),
     b"/Applications/%s.app/Contents/MacOS/%s" % (nto.encode(), nto.encode())),
    (b"Library/LaunchAgents/%s.plist" % bfrom.encode(),
     b"Library/LaunchAgents/%s.plist" % bto.encode()),
    (b"/Applications/%s.app" % nfrom.encode(), b"/Applications/%s.app" % nto.encode()),
    (b"/Contents/Resources/runtime", b"/Contents/Resources/runtime"),  # 占位，保持长度表直观
    ((".dsh/%s/desktop-server.json" % dfrom).encode(), (".dsh/%s/desktop-server.json" % dto).encode()),
    ((".dsh/%s/dock-tile.pid" % dfrom).encode(), (".dsh/%s/dock-tile.pid" % dto).encode()),
    ((".dsh/%s/providers.json" % dfrom).encode(), (".dsh/%s/providers.json" % dto).encode()),
    (("~/.dsh/%s" % dfrom).encode(), ("~/.dsh/%s" % dto).encode()),
    ((".dsh', '%s'" % dfrom).encode(), (".dsh', '%s'" % dto).encode()),
    ((".dsh/%s-" % dfrom).encode(), (".dsh/%s-" % dto).encode()),
    (bfrom.encode(), bto.encode()),
    # Swift 里的模块名 / 可执行文件名 / URL scheme
    (nfrom.encode("utf-16-le"), nto.encode("utf-16-le")),
    (nfrom.encode(), nto.encode()),
    (nfrom.lower().encode(), nto.lower().encode()),
]

targets = []
for root, _dirs, files in os.walk(out):
    for name in files:
        path = os.path.join(root, name)
        if path.endswith((".png", ".icns", ".jpg", ".wav", ".dylib")) and "MenuIcon" not in path:
            continue
        targets.append(path)

changed = []
for path in targets:
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        continue
    if b"\x00" not in data[:4096] and path.endswith((".md", ".json")):
        continue
    blob = data
    hits = 0
    for old, new in pairs:
        if old == new or not old:
            continue
        if old in blob:
            hits += blob.count(old)
            blob = blob.replace(old, new)
    if blob != data:
        with open(path, "wb") as fh:
            fh.write(blob)
        changed.append((os.path.relpath(path, out), hits))

for rel, hits in changed:
    print(f"    patched {rel} ({hits} hits)")
PY

echo "==> 重写 Info.plist"
python3 - "$OUT" "$NAME_TO" "$VER" "$BUILD" "$BID_TO" <<'PY'
import plistlib, sys, os
out, name, ver, build, bid = sys.argv[1:6]

def rewrite(path, patch):
    with open(path, "rb") as fh:
        data = plistlib.load(fh)
    patch(data)
    with open(path, "wb") as fh:
        plistlib.dump(data, fh)

main = os.path.join(out, "Contents", "Info.plist")
def patch_main(d):
    d["CFBundleDisplayName"] = name
    d["CFBundleName"] = name
    d["CFBundleExecutable"] = name
    d["CFBundleIdentifier"] = bid
    d["CFBundleShortVersionString"] = ver
    d["CFBundleVersion"] = build
    d["CFBundleURLTypes"] = [{
        "CFBundleURLName": bid,
        "CFBundleURLSchemes": [name.lower()],
    }]
rewrite(main, patch_main)

for sub in ("DockTile.app", "SavePanel.app"):
    path = os.path.join(out, "Contents", "Resources", "runtime", "bin", sub, "Contents", "Info.plist")
    if not os.path.exists(path):
        continue
    def patch_sub(d):
        d["CFBundleDisplayName"] = name + sub.split(".")[0].replace("DockTile", " DockTile").replace("SavePanel", " SavePanel").replace("  ", " ")
        d["CFBundleName"] = d["CFBundleDisplayName"]
        old_id = d.get("CFBundleIdentifier", "")
        if old_id.endswith(".musicid") or old_id.startswith("com.papllion95.musicid"):
            d["CFBundleIdentifier"] = bid
        d["CFBundleShortVersionString"] = ver
        d["CFBundleVersion"] = build
    rewrite(path, patch_sub)

print("    Info.plist 已更新")
PY

# 版本号也写在后端常量里（/api/state 会回给前端）
python3 - "$OUT" "$VER" <<'PY'
import sys
out, ver = sys.argv[1:3]
path = f"{out}/Contents/Resources/runtime/desktop/server.mjs"
text = open(path, encoding="utf-8").read()
import re
text = re.sub(r'const VERSION = "[^"]*";', f'const VERSION = "{ver}";', text, count=1)
open(path, "w", encoding="utf-8").write(text)
print("    server.mjs VERSION =", ver)
PY

echo "==> 语法检查后端"
NODE="$OUT/Contents/Resources/runtime/bin/node"
for f in "$OUT/Contents/Resources/runtime/lib/service.js" \
         "$OUT/Contents/Resources/runtime/lib/netease.js" \
         "$OUT/Contents/Resources/runtime/desktop/server.mjs" \
         "$OUT/Contents/Resources/runtime/desktop/recognize.mjs" \
         "$OUT/Contents/Resources/runtime/desktop/ui/app.js"; do
  "$NODE" --check "$f" || { echo "语法错误：$f"; exit 1; }
done
echo "    ok"

echo "==> 移除隔离属性并重新签名（adhoc）"
xattr -cr "$OUT"
# 签名必须先里后外。`codesign --deep` 只做「把 bundle 整体再签一遍」，
# 它不会重新签 runtime/bin 里的可执行文件 —— 而那几个文件刚刚被我们改过字节，
# 内嵌签名早就失效了。留着失效的内层签名，App 一旦被 launchd/`open` 从
# /Applications 拉起，dyld 注入 dylib 时内核就按「Code Signature Invalid」
# 直接 SIGKILL（我们踩过：直接跑二进制没问题，`open` 打不开且没有任何输出）。
# 所以这里逐层重签，顺序不能反。
for inner in \
  "$OUT/Contents/Resources/runtime/bin/DockTile.app" \
  "$OUT/Contents/Resources/runtime/bin/SavePanel.app" \
  "$OUT/Contents/Resources/runtime/bin/MenuIcon.dylib" \
  "$OUT/Contents/Resources/runtime/bin/audio-capture" \
  "$OUT/Contents/Resources/runtime/bin/ncm-login" \
  "$OUT/Contents/Resources/runtime/bin/save-panel"; do
  [ -e "$inner" ] && codesign --force -s - "$inner" >/dev/null 2>&1 || true
done
codesign --force -s - "$OUT"

echo "==> 完成：$OUT"
codesign -dv "$OUT" 2>&1 | grep -E "Identifier|Signature|Format"
du -sh "$OUT"
