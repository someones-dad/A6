"""ファイルツリーと、任意の場所にあるテキストファイルの読み書き。

結果は画面にそのまま渡せる辞書で返し、失敗は {"error": 説明} などで表す。
"""
from __future__ import annotations

import os
import string
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from .textfile import NotText, read_text, write_text

MAX_ENTRIES = 3000
Result = Dict[str, Any]


def _reason(e: OSError) -> str:
    if isinstance(e, PermissionError):
        return "アクセスが許可されていません"
    if isinstance(e, FileNotFoundError):
        return "見つかりません"
    return e.strerror or str(e)


def roots(library: Path) -> Result:
    """ツリーの最上位に並べる場所。"""
    home = Path.home()
    places = [("Markdown の文書", library), (f"ホーム（{home.name}）", home)]
    if sys.platform == "win32":
        places += [(f"{d}:", Path(f"{d}:\\")) for d in string.ascii_uppercase if os.path.exists(f"{d}:\\")]
    else:
        places.append(("コンピュータ", Path("/")))
    return {
        "library": str(library),
        "home": str(home),
        "roots": [{"name": name, "path": str(path), "dir": True} for name, path in places],
    }


def list_dir(path: str, hidden: bool) -> Result:
    entries: List[Dict[str, Any]] = []
    try:
        with os.scandir(path) as found:
            for entry in found:
                if not hidden and _is_hidden(entry):
                    continue
                try:
                    is_dir = entry.is_dir()
                except OSError:
                    is_dir = False
                entries.append({"name": entry.name, "path": entry.path, "dir": is_dir})
    except OSError as e:
        return {"error": _reason(e)}
    entries.sort(key=lambda e: (not e["dir"], e["name"].casefold()))
    return {"entries": entries[:MAX_ENTRIES], "truncated": len(entries) > MAX_ENTRIES}


def _is_hidden(entry: os.DirEntry) -> bool:
    if entry.name.startswith("."):
        return True
    if sys.platform == "win32":
        try:
            return bool(entry.stat(follow_symlinks=False).st_file_attributes & 0x2)
        except OSError:
            return True
    return False


def _describe(path: Path, encoding: str) -> Result:
    # 更新時刻はナノ秒の整数。JavaScript の数値では桁が落ちるので文字列で渡す
    return {"name": path.name, "path": str(path), "encoding": encoding, "mtime": str(path.stat().st_mtime_ns)}


def read_file(raw: str) -> Result:
    path = Path(raw)
    if not path.is_absolute():
        return {"error": "絶対パスで指定してください"}
    try:
        text, encoding = read_text(path)
        return {**_describe(path, encoding), "text": text}
    except NotText as e:
        return {"error": f"{path.name}: {e}"}
    except FileNotFoundError:
        return {"error": f"{path.name}: 見つかりません", "missing": True}
    except OSError as e:
        return {"error": f"{path.name}: {_reason(e)}"}


def write_file(raw: str, text: str, encoding: str, mtime: Optional[str], force: bool) -> Result:
    """mtime は開いた（保存した）ときの更新時刻。新しく作るときは None。"""
    path = Path(raw)
    if not path.is_absolute():
        return {"error": "絶対パスで指定してください"}
    try:
        if path.exists() and not force:
            if mtime is None:
                return {"exists": True}
            if str(path.stat().st_mtime_ns) != mtime:
                return {"conflict": True}
        write_text(path, text, encoding)
        return _describe(path, encoding)
    except UnicodeEncodeError as e:
        return {"unencodable": e.object[e.start : e.end]}
    except (OSError, ValueError) as e:
        reason = _reason(e) if isinstance(e, OSError) else str(e)
        return {"error": f"{path.name} を保存できませんでした（{reason}）"}
