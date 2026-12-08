#!/bin/bash
# 下载两个无法进仓库的大二进制：Node 24 与 ffmpeg 8。
#
# 为什么不进 git：node 226MB、ffmpeg 63MB，加起来快 300MB。
# 一个是 GitHub 单文件 100MB 硬限制，另一个是 5GB 仓库配额撑不住。
# 所以仓库里只放源码，这两个在构建前拉一次即可。
#
# 用法：./scripts/fetch-deps.sh          # 缺什么拉什么
#      ./scripts/fetch-deps.sh --force  # 全量重下
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

BIN="$ROOT/src/AuditID.app/Contents/Resources/runtime/bin"
NODE_VER=24.13.0
FFMPEG_VER=8.0.1
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

mkdir -p "$BIN"

# ---------------------------------------------------------------- Node
# 优先 npmmirror（国内直连快），失败退回 nodejs.org。
fetch_node() {
  local tar="$1" url="$2"
  echo "    下载 $url"
  curl -fSL --retry 3 --connect-timeout 15 --max-time 900 -o "$tar" "$url"
  rm -rf "$ROOT/.tmp-node"
  mkdir -p "$ROOT/.tmp-node"
  tar -xzf "$tar" -C "$ROOT/.tmp-node" --strip-components=1
  cp "$ROOT/.tmp-node/bin/node" "$BIN/node"
  chmod +x "$BIN/node"
  rm -rf "$ROOT/.tmp-node" "$tar"
}

if [ "$FORCE" = 1 ] || [ ! -x "$BIN/node" ]; then
  echo "==> Node $NODE_VER"
  TAR="$ROOT/.node-$NODE_VER.tar.gz"
  fetch_node "$TAR" "https://registry.npmmirror.com/-/binary/node/v$NODE_VER/node-v$NODE_VER-darwin-arm64.tar.gz" \
    || fetch_node "$TAR" "https://nodejs.org/dist/v$NODE_VER/node-v$NODE_VER-darwin-arm64.tar.gz"
  echo "    $("$BIN/node" --version)  $(du -h "$BIN/node" | cut -f1)"
else
  echo "==> Node 已在：$("$BIN/node" --version 2>/dev/null || echo '?')"
fi

# ---------------------------------------------------------------- ffmpeg
# evermeet.cx 提供 macOS 静态构建；它同时给 arm64 与 x86_64，
# 这里拿 arm64 的即可（原生 M 系列机器）。Intel 机器请自行换 URL。
# 注意：这份是单架构，不是 universal。随包分发的 universal 版
# 是我们自己 lipo 合并的，本地跑测试单架构足够。
fetch_ffmpeg() {
  local zip="$1" url="$2"
  echo "    下载 $url"
  curl -fSL --retry 3 --connect-timeout 15 --max-time 900 -o "$zip" "$url"
  rm -rf "$ROOT/.tmp-ff"
  mkdir -p "$ROOT/.tmp-ff"
  unzip -o -q "$zip" -d "$ROOT/.tmp-ff"
  cp "$ROOT/.tmp-ff/ffmpeg" "$BIN/ffmpeg"
  chmod +x "$BIN/ffmpeg"
  rm -rf "$ROOT/.tmp-ff" "$zip"
}

if [ "$FORCE" = 1 ] || [ ! -x "$BIN/ffmpeg" ]; then
  echo "==> ffmpeg $FFMPEG_VER"
  fetch_ffmpeg "$ROOT/.ffmpeg.zip" "https://evermeet.cx/ffmpeg/ffmpeg-$FFMPEG_VER.zip"
  echo "    $("$BIN/ffmpeg" -version 2>/dev/null | head -1)"
else
  echo "==> ffmpeg 已在：$("$BIN/ffmpeg" -version 2>/dev/null | head -1)"
fi

echo
echo "==> 依赖就绪"
ls -la "$BIN"
