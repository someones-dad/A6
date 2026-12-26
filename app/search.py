"""フォルダ内検索のために、条件に合うテキストファイルを順に読み出す。

一致箇所を探すのは画面側（static/search-core.js）。ファイル内検索と結果をそろえ、
終わらない正規表現でもアプリごと固まらないようにするため。ここでは、普通の文字列の
検索のときに、その文字列をまったく含まないファイルを先に除くところまで行う。
"""
from __future__ import annotations

import fnmatch
import os
import re
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional

from .files import _is_hidden, _reason
from .textfile import MAX_TEXT_BYTES, NotText, decode

PROGRESS_INTERVAL = 0.2
# 中身がクラウドにあり、読むとダウンロードが始まるファイルの印（iCloud / OneDrive）
_MAC_DATALESS = 0x40000000
_WINDOWS_RECALL = 0x400000 | 0x1000


class Filters:
    """Notepad++ のフィルター。空白か ; で区切る。

    *.py *.txt   対象にするファイル（*.* は拡張子のないものも含むすべて）
    !*.log       除くファイル
    !\\build      除くフォルダ（検索するフォルダの直下だけ）
    !+\\build     除くフォルダ（すべての階層）
    """

    def __init__(self, raw: str) -> None:
        self.include: List[Callable[[str], bool]] = []
        self.exclude: List[Callable[[str], bool]] = []
        self.top_folders: List[Callable[[str], bool]] = []
        self.folders: List[Callable[[str], bool]] = []
        for word in re.findall(r'(?:"[^"]*"|[^\s;"])+', raw):
            word = word.replace('"', "")
            folder = re.match(r"!(\+?)[\\/](.+)", word)
            if folder:
                (self.folders if folder[1] else self.top_folders).append(_matcher(folder[2].rstrip("\\/")))
            elif word.startswith("!"):
                self.exclude.append(_matcher(word[1:]))
            elif word:
                self.include.append(_matcher(word))

    def file(self, name: str) -> bool:
        wanted = not self.include or any(m(name) for m in self.include)
        return wanted and not any(m(name) for m in self.exclude)

    def folder(self, name: str, top: bool) -> bool:
        return not any(m(name) for m in self.folders + (self.top_folders if top else []))


def _matcher(pattern: str) -> Callable[[str], bool]:
    pattern = pattern.casefold()
    if pattern == "*.*":
        return lambda name: True
    if re.fullmatch(r"\.[^*?]+", pattern):  # 「.py」とだけ書いても *.py とみなす
        return lambda name: name.casefold().endswith(pattern)
    regex = re.compile(fnmatch.translate(pattern.replace("[", "[[]")))
    return lambda name: bool(regex.match(name.casefold()))


def _in_cloud(stat: os.stat_result) -> bool:
    return bool(
        getattr(stat, "st_flags", 0) & _MAC_DATALESS or getattr(stat, "st_file_attributes", 0) & _WINDOWS_RECALL
    )


def _read(path: str) -> str:
    with open(path, "rb") as f:
        data = f.read(8192)
        if b"\x00" in data and not data.startswith((b"\xff\xfe", b"\xfe\xff")):
            raise NotText  # 大きなバイナリを最後まで読まない
        data += f.read()
    return decode(data)[0].replace("\r\n", "\n").replace("\r", "\n")


def find_files(
    folder: str,
    filters: str = "",
    subfolders: bool = True,
    hidden: bool = False,
    literal: Optional[str] = None,
    match_case: bool = False,
    always: Iterable[str] = (),
) -> Iterator[Dict[str, Any]]:
    """{"path", "text"} を順に返し、合間に {"progress": 調べた数}、最後に {"done": 集計} を返す。

    literal: 含まれるはずの文字列（改行は \\n）。正規表現の検索では None。
    always: literal を含まなくても返すファイル。画面で編集中のもの。
    """
    root = os.path.abspath(os.path.expanduser(folder.strip()))
    if not folder.strip() or not (os.path.isabs(folder.strip()) or folder.strip().startswith("~")):
        yield {"error": "検索するフォルダを絶対パスで指定してください"}
        return
    if not os.path.isdir(root):
        yield {"error": f"フォルダが見つかりません: {root}"}
        return
    rules = Filters(filters)
    keep = set(always)
    if literal is None:
        contains = lambda text: True  # noqa: E731
    elif match_case:
        contains = lambda text: literal in text  # noqa: E731
    else:
        contains = re.compile(re.escape(literal), re.IGNORECASE).search

    stats = {"files": 0, "large": 0, "binary": 0, "denied": 0, "cloud": 0}
    pending = [root]
    last = time.monotonic()
    while pending:
        current = pending.pop()
        found, folders = [], []
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    try:
                        if entry.is_dir():
                            # リンク先のフォルダは、同じ場所を回り続けないよう調べない
                            if subfolders and not entry.is_symlink() and (hidden or not _is_hidden(entry)):
                                if rules.folder(entry.name, current == root):
                                    folders.append(entry.path)
                        elif entry.is_file() and rules.file(entry.name):  # 名前付きパイプなどは除く
                            found.append(entry)
                    except OSError:
                        stats["denied"] += 1
        except OSError as e:
            if current == root:
                yield {"error": f"{root}: {_reason(e)}"}
                return
            stats["denied"] += 1
        pending += sorted(folders, key=str.casefold, reverse=True)

        for entry in sorted(found, key=lambda e: e.name.casefold()):
            if time.monotonic() - last > PROGRESS_INTERVAL:
                # 途中で中止されたとき、ここで受け渡しに失敗して止まる
                yield {"progress": stats["files"]}
                last = time.monotonic()
            try:
                info = os.stat(entry.path)
                if _in_cloud(info):
                    stats["cloud"] += 1
                    continue
                if info.st_size > MAX_TEXT_BYTES:
                    stats["large"] += 1
                    continue
                text = _read(entry.path)
            except NotText:
                stats["binary"] += 1
                continue
            except OSError:
                stats["denied"] += 1
                continue
            stats["files"] += 1
            if contains(text) or entry.path in keep:
                yield {"path": entry.path, "text": text}
                last = time.monotonic()
        if time.monotonic() - last > PROGRESS_INTERVAL:
            yield {"progress": stats["files"]}
            last = time.monotonic()
    yield {"done": stats}
