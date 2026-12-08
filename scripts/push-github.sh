#!/bin/bash
# 把仓库推上 GitHub。
#
# 这台机器上 github.com 的 DNS 被污染（解析到 20.247.166.64，该 IP 拒绝连接），
# 但 20.27.177.113 / 140.82.112.3 这些真实边缘节点是通的。
# 所以这里显式指定 IP，绕过 DNS；验证过这样能正常 ls-remote / push。
#
# 用法：
#   ./scripts/push-github.sh                      # 推 main 到 origin
#   GITHUB_TOKEN=ghp_xxx ./scripts/push-github.sh # 首次建仓并推
#
# 首次使用前，请先在 github.com 上手动建一个空仓库（不要勾 README/gitignore），
# 或者提供一个有 repo 权限的 token 让下面的 API 调用帮你建。
set -euo pipefail
cd "$(dirname "$0")/.."

OWNER="${GITHUB_OWNER:-papllion95}"
REPO="${GITHUB_REPO:-AuditID}"
BRANCH="${GITHUB_BRANCH:-main}"

# 实测可用的 GitHub 边缘 IP，按延迟排序，第一个失败就换下一个
IPS=(20.27.177.113 140.82.112.3 140.82.113.3 140.82.114.3)

pick_ip() {
  for ip in "${IPS[@]}"; do
    if nc -z -G 3 "$ip" 443 2>/dev/null; then echo "$ip"; return 0; fi
  done
  return 1
}

IP="$(pick_ip)" || { echo "所有 GitHub IP 都连不上，检查网络。" >&2; exit 1; }
echo "==> 使用 $IP 连接 github.com（绕过 DNS 污染）"

git config http.curloptResolve "github.com:443:$IP"
git config user.name  "${GIT_AUTHOR_NAME:-papllion95}"
git config user.email "${GIT_AUTHOR_EMAIL:-papllion95@users.noreply.github.com}"

# 首次：token 存在就调 API 建仓（已存在时 GitHub 返回 422，忽略即可）
if [ -n "${GITHUB_TOKEN:-}" ]; then
  echo "==> 确保远端仓库存在：$OWNER/$REPO"
  code=$(curl -sS -o /tmp/.gh-create.json -w '%{http_code}' --max-time 30 \
    -X POST https://api.github.com/user/repos \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -d "{\"name\":\"$REPO\",\"private\":${GITHUB_PRIVATE:-false},\"description\":\"macOS 菜单栏听歌识曲\"}")
  case "$code" in
    201) echo "    已创建" ;;
    422) echo "    已存在，继续" ;;
    *)   echo "    创建失败（HTTP $code）："; head -5 /tmp/.gh-create.json; ;;
  esac
  REMOTE="https://x-access-token:$GITHUB_TOKEN@github.com/$OWNER/$REPO.git"
else
  REMOTE="https://github.com/$OWNER/$REPO.git"
fi

git remote remove origin 2>/dev/null || true
git remote add origin "$REMOTE"

echo "==> 推送 $BRANCH"
git push -u origin "HEAD:$BRANCH"

# 推完把 token 从 remote URL 里摘掉，避免明文留在 .git/config
if [ -n "${GITHUB_TOKEN:-}" ]; then
  git remote set-url origin "https://github.com/$OWNER/$REPO.git"
  echo "==> token 已从 remote URL 移除"
fi

echo
echo "完成：https://github.com/$OWNER/$REPO"
