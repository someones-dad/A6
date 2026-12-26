"""デスクトップ版の入口。サーバを裏で動かし、専用ウィンドウに表示する。

ソースから試すとき: `python -m app.desktop`
"""
from __future__ import annotations

import json
import socket
import sys
import threading
import time
from pathlib import Path

import uvicorn
import webview

from app.main import app

TITLE = "Markdown Editor"
LOCALIZATION = {
    "global.quitConfirmation": "保存していない変更があります。破棄して終了しますか？",
    "global.ok": "OK",
    "global.quit": "終了",
    "global.cancel": "キャンセル",
}


class Api:
    """画面の JavaScript から呼べる関数。"""

    def __init__(self) -> None:
        self._window = None  # 先頭が _ の属性は JavaScript に公開されない

    def set_dirty(self, dirty: bool) -> None:
        # pywebview は閉じる直前にこの値を見て、確認ダイアログを出すか決める
        self._window.confirm_close = bool(dirty)


def start_server() -> str:
    """空いているポートでサーバを起動し、URL を返す。外部からは接続できない。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    # log_config=None: コンソールのない Windows アプリでは標準出力がなく、既定のログ設定が失敗する
    server = uvicorn.Server(
        uvicorn.Config(app, log_config=None, loop="asyncio", http="h11", ws="none", lifespan="off")
    )
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    deadline = time.monotonic() + 20
    while not server.started:
        if time.monotonic() > deadline:
            raise RuntimeError("サーバを起動できませんでした")
        time.sleep(0.05)
    return f"http://127.0.0.1:{sock.getsockname()[1]}/"


SMOKE_JS = """(() => ({
  editor: !!document.querySelector('.cm-editor'),
  heading: document.querySelector('#preview h1')?.textContent ?? '',
  katex: document.querySelectorAll('#preview .katex').length,
  mermaid: document.querySelectorAll('#preview .mermaid svg').length,
  bridge: !!window.pywebview?.api?.set_dirty,
  status: document.getElementById('status')?.textContent ?? '',
}))()"""
TYPE_JS = """(() => {
  const el = document.querySelector('.cm-content');
  el.focus();
  document.execCommand('insertText', false, 'smoke');
})()"""
SAVE_JS = "document.getElementById('save-btn').click()"


def smoke_test(window, report_path: str) -> None:
    """ビルドしたアプリの自己診断。結果を JSON で書き出して終了する。"""

    def wait_until(check, seconds=40) -> bool:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check():
                return True
            time.sleep(0.25)
        return False

    report = {"ok": False, "platform": sys.platform}

    def rendered() -> bool:
        report["page"] = window.evaluate_js(SMOKE_JS)
        p = report["page"] or {}
        return bool(p.get("editor") and p.get("heading") and p.get("katex") and p.get("mermaid") and p.get("bridge"))

    try:
        report["rendered"] = wait_until(rendered)
        window.evaluate_js(TYPE_JS)
        report["dirty_after_typing"] = wait_until(lambda: window.confirm_close, 5)
        window.evaluate_js(SAVE_JS)
        report["clean_after_save"] = wait_until(lambda: not window.confirm_close, 5)
        report["ok"] = all(report[k] for k in ("rendered", "dirty_after_typing", "clean_after_save"))
    except Exception as e:  # 診断なので、何が起きても結果を残す
        report["error"] = repr(e)
    finally:
        Path(report_path).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        window.confirm_close = False
        window.destroy()


def main() -> None:
    api = Api()
    window = webview.create_window(
        TITLE, start_server(), js_api=api, width=1280, height=820, min_size=(640, 420), text_select=True
    )
    api._window = window
    if len(sys.argv) == 3 and sys.argv[1] == "--smoke-test":
        webview.start(smoke_test, (window, sys.argv[2]), localization=LOCALIZATION)
    else:
        webview.start(localization=LOCALIZATION)


if __name__ == "__main__":
    main()
