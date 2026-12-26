"""編集中の HTML をプレビュー枠に配信する。

保存していない HTML / CSS / JavaScript はメモリ上の内容を、それ以外の画像などは
HTML と同じフォルダのファイルを返す。プレビューでは利用者の JavaScript が動くため、

- アプリ本体（127.0.0.1）とは別のオリジン（localhost）で配信する（main.py で振り分け）
- 読めるファイルを、HTML のあるフォルダと、そこから参照されている部品だけに絞る
"""
from __future__ import annotations

import mimetypes
import re
import secrets
import sys
from collections import OrderedDict
from pathlib import Path
from typing import Dict, Optional, Set, Union
from urllib.parse import quote, unquote

MAX_SESSIONS = 20
_PARTS = {  # 見た目と動作の部品。フォルダの外でも、参照されていれば読める
    ".css", ".js", ".mjs", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".ico",
    ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".webm", ".ogg", ".wav", ".m4a", ".mov",
}
_SERVABLE = _PARTS | {".html", ".htm", ".json", ".txt", ".csv", ".xml", ".wasm", ".map", ".webmanifest", ".md"}
_REFERENCES = re.compile(
    r"""(?:src|href|poster)\s*=\s*["']([^"']+)["']"""
    r"""|url\(\s*["']?([^"')]+)["']?\s*\)"""
    r"""|(?:@import|from|import)\s*\(?\s*["']([^"']+)["']""",
    re.IGNORECASE,
)

# 枠の中で動かす補助。スクロール位置を更新後も保ち、エラーを画面に知らせる。
# 利用者のコードの行番号がずれないよう、改行を入れずに差し込む
_HELPER = (
    "<script>(()=>{const k='md-editor-scroll:'+location.pathname,"
    "send=(type,text)=>parent.postMessage({source:'md-editor-preview',type,text:String(text)},'*');"
    "addEventListener('error',e=>send('error',e.message?e.message+(e.lineno?'（'+e.lineno+' 行目）':''):"
    "'読み込めません: '+(e.target.src||e.target.href||'')),true);"
    "addEventListener('unhandledrejection',e=>send('error',e.reason));"
    "const ce=console.error;console.error=(...a)=>{send('error',a.join(' '));ce.apply(console,a)};"
    "addEventListener('scroll',()=>{try{sessionStorage.setItem(k,scrollX+','+scrollY)}catch{}},{passive:true});"
    "addEventListener('load',()=>{try{const p=(sessionStorage.getItem(k)||'').split(',');"
    "if(p.length===2)scrollTo({left:+p[0],top:+p[1],behavior:'instant'})}catch{}send('load',document.title)});"
    "document.currentScript.remove()})()</script>"
)


def _key(path: Path) -> str:
    """URL に載せる形のパス。Mac: Users/a/b.html、Windows: C:/a/b.html"""
    return path.as_posix().lstrip("/")


def _from_key(key: str) -> Path:
    return Path(key if sys.platform == "win32" else f"/{key}")


def add_helper(html: str) -> str:
    # <head> の直後に入れる。先頭に置くと DOCTYPE が無効になり、表示が変わってしまう
    for pattern in (r"<head\b[^>]*>", r"<html\b[^>]*>", r"<!doctype[^>]*>"):
        found = re.search(pattern, html, re.IGNORECASE)
        if found:
            return html[: found.end()] + _HELPER + html[found.end() :]
    return _HELPER + html


class Session:
    def __init__(self) -> None:
        self.texts: Dict[str, str] = {}
        self.page: Optional[str] = None
        self.root: Optional[Path] = None
        self.parts: Set[Path] = set()

    def update(self, path: Optional[str], html: str, files: Dict[str, str], page: bool) -> str:
        main = Path(path) if path else _from_key("untitled/index.html")
        self.root = main.parent.resolve() if path else None
        self.parts = set()
        self.page = _key(main) if page else None
        self.texts = {_key(Path(p)): text for p, text in files.items()}
        if page:
            self.texts[_key(main)] = html
        if path:
            self._allow_references(main.parent, html)
            for p, text in files.items():
                self._allow_references(Path(p).parent, text)
        return _key(main)

    def _allow_references(self, base: Path, text: str) -> None:
        for match in _REFERENCES.finditer(text):
            ref = unquote(re.split(r"[?#]", next(g for g in match.groups() if g))[0]).strip()
            if not ref or re.match(r"[a-z][a-z0-9+.-]*:|/", ref, re.IGNORECASE):
                continue
            try:
                target = (base / ref).resolve()
            except (OSError, ValueError):
                continue
            if target.suffix.lower() in _PARTS:
                self.parts.add(target)

    def find(self, key: str) -> Union[str, Path, None]:
        """編集中の内容（str）、ディスク上のファイル（Path）、または None（見せない・ない）。"""
        if key in self.texts:
            text = self.texts[key]
            return add_helper(text) if key == self.page else text
        if self.root is None:
            return None
        try:
            path = _from_key(key).resolve()
            if path.suffix.lower() not in _SERVABLE or not path.is_file():
                return None
        except (OSError, ValueError):
            return None
        if path in self.parts:
            if path.suffix.lower() in {".css", ".js", ".mjs"} and path.stat().st_size < 5_000_000:
                self._allow_references(path.parent, path.read_text(encoding="utf-8", errors="replace"))
            return path
        try:
            inside = path.relative_to(self.root)
        except ValueError:
            return None
        return None if any(part.startswith(".") for part in inside.parts) else path


class Previews:
    def __init__(self) -> None:
        self._sessions: "OrderedDict[str, Session]" = OrderedDict()

    def update(self, session_id: Optional[str], path: Optional[str], html: str, files: Dict[str, str], page: bool):
        """(ID, URL のパス部分) を返す。"""
        if session_id not in self._sessions:
            session_id = secrets.token_urlsafe(18)  # 推測できないので、他人には読まれない
            self._sessions[session_id] = Session()
        self._sessions.move_to_end(session_id)
        while len(self._sessions) > MAX_SESSIONS:
            self._sessions.popitem(last=False)
        key = self._sessions[session_id].update(path, html, files, page)
        return session_id, f"/preview/{session_id}/{quote(key, safe='/:')}"

    def find(self, session_id: str, key: str):
        session = self._sessions.get(session_id)
        return session.find(key) if session else None


def media_type(key: str) -> str:
    guessed = mimetypes.guess_type(key)[0] or "application/octet-stream"
    return f"{guessed}; charset=utf-8" if guessed.startswith("text/") else guessed
