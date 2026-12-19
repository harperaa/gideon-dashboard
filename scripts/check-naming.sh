#!/bin/sh
# Naming check: the previous project name may appear in tracked text files only
# as the single credit line near the top of each README. Fails when it appears
# anywhere else, or when a README's credit line is missing or duplicated.
#
# The name is assembled at runtime so this script does not match itself.
# Usage: sh scripts/check-naming.sh   (from anywhere inside the repository)
set -eu
cd "$(git rev-parse --show-toplevel)"

name="beelze""bub"
owner="haradakashiwa"
repo="$name-dashboard"
url="https://github.com/$owner/$repo"
credit_en="Based on [$repo]($url) by $owner."
credit_zh="基于 $owner 的 [$repo]($url)。"

status=0

# Every hit must be exactly one of the two credit lines, in its own README.
hits=$(git grep -i -F -e "$name" -- . ':!*.png' ':!*.jpg' || true)
other=$(printf '%s\n' "$hits" | grep -v -x -F -e "README.md:$credit_en" -e "README.zh-CN.md:$credit_zh" | grep -v '^$' || true)
if [ -n "$other" ]; then
  echo "naming check: the previous project name appears outside the README credit lines:" >&2
  printf '%s\n' "$other" >&2
  status=1
fi

# Each README must keep exactly one credit line.
check_credit() {
  count=$(grep -c -x -F -e "$2" "$1" || true)
  if [ "$count" != 1 ]; then
    echo "naming check: $1 must contain the credit line exactly once (found $count):" >&2
    echo "  $2" >&2
    status=1
  fi
}
check_credit README.md "$credit_en"
check_credit README.zh-CN.md "$credit_zh"

[ "$status" = 0 ] && echo "naming check OK"
exit "$status"
