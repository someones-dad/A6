#!/bin/bash
# Finder でダブルクリックすると、サーバを起動してブラウザでエディタを開く。
# このウィンドウを閉じるか Ctrl+C を押すと終了する。

cd "$(dirname "$0")" || exit 1
PY=.venv/bin/python

fail() {
  echo
  echo "エラー: $1"
  read -n 1 -s -r -p "何かキーを押すと終了します"
  echo
  exit 1
}

is_editor() {  # そのポートで動いているのがこのエディタか
  curl -s -m 2 "http://127.0.0.1:$1/openapi.json" | grep -q '"title":"Markdown Editor"'
}
in_use() { nc -z 127.0.0.1 "$1" >/dev/null 2>&1; }

# 初回、または環境が壊れているときだけ準備する
if ! "$PY" -c 'import fastapi, uvicorn, markdown_it, mdit_py_plugins, nh3, pygments' >/dev/null 2>&1; then
  echo "必要なパッケージを準備しています（初回のみ。数分かかることがあります）…"
  command -v python3 >/dev/null || fail "python3 が見つかりません。Python をインストールしてください。"
  python3 -m venv --clear .venv || fail "仮想環境を作れませんでした。"
  "$PY" -m pip install -q --disable-pip-version-check -r requirements.txt \
    || fail "パッケージを入れられませんでした。ネット接続を確認してください。"
fi

# 起動済みならブラウザを開くだけ。別のアプリが使っているポートは避ける
PORT=
for p in 8000 8001 8002 8003 8004 8005; do
  if ! in_use "$p"; then
    PORT=${PORT:-$p}
  elif is_editor "$p"; then
    echo "すでに起動しています。ブラウザで開きます: http://127.0.0.1:$p"
    open "http://127.0.0.1:$p"
    exit 0
  fi
done
[ -n "$PORT" ] || fail "ポート 8000〜8005 がすべて使用中です。"
URL="http://127.0.0.1:$PORT"

# サーバが応答するようになってからブラウザを開く
(
  for _ in $(seq 60); do
    if is_editor "$PORT"; then open "$URL"; exit; fi
    sleep 0.5
  done
) &
WAITER=$!

echo "Markdown Editor を起動します: $URL"
echo "終了するには、このウィンドウを閉じるか Ctrl+C を押してください。"
"$PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT" --log-level warning
STATUS=$?
kill "$WAITER" 2>/dev/null
# 129 / 130 / 143 はウィンドウを閉じる・Ctrl+C などによる通常の終了
case $STATUS in 0|129|130|143) ;; *) fail "サーバが終了しました（コード $STATUS）。" ;; esac
