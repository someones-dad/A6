"""docs/ フォルダ内の .md ファイルと、docs/images/ の画像を読み書きする。

ファイル名は docs/ 直下の「xxx.md」だけを許可し、`../` などによる
フォルダ外へのアクセス（パストラバーサル）を防ぐ。
画像の名前はサーバ側でハッシュから決めるので、利用者が名前を指定することはない。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional


def default_docs_dir() -> Path:
    """文書の保存先。

    - 環境変数 MITSUBA_DOCS があればそこ
    - 配布用アプリ: 「書類（ドキュメント）/Mitsuba」。アプリを更新・削除しても残る。
      改名前の「Markdown Editor」フォルダだけがあれば、文書を動かさずそのまま使う
    - 開発時（ソースから起動）: プロジェクト内の docs/
    """
    override = os.environ.get("MITSUBA_DOCS")
    if override:
        return Path(override)
    if getattr(sys, "frozen", False):
        documents = _documents_folder()
        current, former = documents / "Mitsuba", documents / "Markdown Editor"
        return former if former.is_dir() and not current.exists() else current
    return Path(__file__).resolve().parent.parent / "docs"


def _documents_folder() -> Path:
    if sys.platform == "win32":
        # OneDrive などで「ドキュメント」の場所が変わっていることがあるので OS に聞く
        import ctypes

        buf = ctypes.create_unicode_buffer(260)
        CSIDL_PERSONAL = 5
        if ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_PERSONAL, None, 0, buf) == 0:
            return Path(buf.value)
    return Path.home() / "Documents"


MAX_NAME_LENGTH = 100
# Windows で使えない文字と予約名。Mac で作った文書も Windows で開けるよう、常に禁止する
_FORBIDDEN_CHARS = re.compile(r'[/\\<>:"|?*\x00-\x1f]')
_RESERVED_NAMES = re.compile(r"(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?", re.IGNORECASE)


class InvalidName(ValueError):
    pass


class Storage:
    def __init__(self, root: Optional[Path] = None) -> None:
        self.root = (root or default_docs_dir()).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, name: str) -> Path:
        if (
            not name
            or len(name) > MAX_NAME_LENGTH
            or not name.endswith(".md")
            or name.startswith(".")
            or _FORBIDDEN_CHARS.search(name)
            or _RESERVED_NAMES.fullmatch(name)
        ):
            raise InvalidName(name)
        path = (self.root / name).resolve()
        if path.parent != self.root:
            raise InvalidName(name)
        return path

    def list(self) -> List[str]:
        return sorted(p.name for p in self.root.glob("*.md") if p.is_file())

    def read(self, name: str) -> str:
        return self._path(name).read_text(encoding="utf-8")

    def write(self, name: str, content: str) -> None:
        # Windows でも改行を LF のまま保存する
        with self._path(name).open("w", encoding="utf-8", newline="\n") as f:
            f.write(content)

    def delete(self, name: str) -> None:
        self._path(name).unlink()

    def exists(self, name: str) -> bool:
        return self._path(name).is_file()

    # ---------- 表示設定 ----------
    # アプリ版は起動ごとに URL が変わり、ブラウザの保存領域を引き継げないのでファイルに置く
    @property
    def _settings_path(self) -> Path:
        return self.root / ".settings.json"

    def load_settings(self) -> Dict[str, Any]:
        return _load_json(self._settings_path)

    def save_settings(self, settings: Dict[str, Any]) -> None:
        self._settings_path.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding="utf-8")

    # ウィンドウの大きさ。画面側が書く設定と書き込みがぶつからないよう、別のファイルにする
    @property
    def _window_path(self) -> Path:
        return self.root / ".window.json"

    def load_window(self) -> Dict[str, Any]:
        return _load_json(self._window_path)

    def save_window(self, window: Dict[str, Any]) -> None:
        self._window_path.write_text(json.dumps(window), encoding="utf-8")

    # ---------- 画像 (docs/images/) ----------
    @property
    def images_dir(self) -> Path:
        return self.root / IMAGES_SUBDIR

    def save_image(self, data: bytes) -> str:
        """画像を保存し、Markdown から参照する相対パス（images/xxx.png）を返す。

        形式はクライアントの申告ではなくファイル先頭のバイト列で判定する。
        同じ画像はハッシュが同じなので、何度貼っても 1 ファイルにまとまる。
        """
        if len(data) > MAX_IMAGE_BYTES:
            raise ImageTooLarge(len(data))
        ext = detect_image_type(data)
        if ext is None:
            raise UnsupportedImage()
        name = f"{hashlib.sha256(data).hexdigest()[:16]}.{ext}"
        self.images_dir.mkdir(exist_ok=True)
        path = self.images_dir / name
        if not path.exists():
            path.write_bytes(data)
        return f"{IMAGES_SUBDIR}/{name}"

    def image_path(self, name: str) -> Path:
        if not _IMAGE_NAME.fullmatch(name):
            raise InvalidName(name)
        return self.images_dir / name


def _load_json(path: Path) -> Dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


IMAGES_SUBDIR = "images"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
_IMAGE_NAME = re.compile(r"[0-9a-f]{16}\.(png|jpg|gif|webp)")
# SVG はスクリプトを埋め込めるため対象外
_SIGNATURES = (
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpg"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
)


class ImageTooLarge(ValueError):
    pass


class UnsupportedImage(ValueError):
    pass


def detect_image_type(data: bytes) -> Optional[str]:
    for signature, ext in _SIGNATURES:
        if data.startswith(signature):
            return ext
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None
