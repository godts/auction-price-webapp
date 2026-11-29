#!/bin/sh
# Cloudflare Pages 배포용 정적 산출물을 dist/에 모읍니다.
# 화면 파일은 손대지 않고 그대로 복사하며, functions/ 를 함께 넣어 Pages Functions로 배포되게 합니다.
# (.env·.git·api/ 같은 배포에 필요 없는 파일은 dist에 들어가지 않습니다.)
set -e
cd "$(dirname "$0")/.."

rm -rf dist
mkdir -p dist

for f in index.html manifest.json .nojekyll \
         favicon.ico favicon.png favicon-64.png apple-touch-icon.png \
         icon-192.png icon-512.png icon-maskable-512.png og-image.png; do
  if [ -e "$f" ]; then
    cp "$f" dist/
  else
    echo "missing: $f" >&2
  fi
done

if [ -d functions ]; then
  cp -R functions dist/functions
else
  echo "missing: functions/" >&2
  exit 1
fi

echo "staged in dist/:"
find dist -type f | sort
