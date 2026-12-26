"""テキストエディタ用のファイル入出力（デスクトップ版）。

元のファイルの文字コード・BOM・改行を変えずに保存することを目的とする。
改行の変換は画面側で行い、ここでは文字コードだけを扱う。
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Tuple

MAX_TEXT_BYTES = 10 * 1024 * 1024
# 画面から指定できる文字コード。cp932 は Windows の Shift_JIS
ENCODINGS = ("utf-8", "utf-8-sig", "cp932", "utf-16")
_CP932_UNDEFINED = re.compile("[\x80\xa0\uf8f0-\uf8f3]")


class NotText(ValueError):
    pass


def read_text(path: Path) -> Tuple[str, str]:
    """(本文, 文字コード) を返す。テキストとして読めなければ NotText。"""
    if path.stat().st_size > MAX_TEXT_BYTES:
        raise NotText("10MB を超えるファイルは開けません")
    return decode(path.read_bytes())


def decode(data: bytes) -> Tuple[str, str]:
    """(本文, 文字コード) を返す。テキストとして読めなければ NotText。"""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        candidates = ["utf-16"]
    elif b"\x00" in data:
        raise NotText("テキストファイルではないため開けません")
    elif data.startswith(b"\xef\xbb\xbf"):
        candidates = ["utf-8-sig"]
    else:
        candidates = ["utf-8", "cp932"]
    for encoding in candidates:
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        # Python の cp932 は未定義のバイトも制御文字や私用領域に変換してしまう
        if encoding == "cp932" and _CP932_UNDEFINED.search(text):
            continue
        return text, encoding
    raise NotText("文字コードを判別できないため開けません（UTF-8 と Shift_JIS に対応）")


def write_text(path: Path, text: str, encoding: str) -> None:
    """表せない文字があれば UnicodeEncodeError。そのとき元のファイルには触れない。"""
    if encoding not in ENCODINGS:
        raise ValueError(f"未対応の文字コード: {encoding}")
    data = text.encode(encoding)  # 先に変換を終えてから書き込む
    path.write_bytes(data)
