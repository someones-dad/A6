"""アプリに同梱した第三者ライブラリの著作権表示とライセンス文をまとめる。

app.spec から、実際に同梱するファイルの一覧を受け取って呼ばれる。そのため、OS や
ライブラリの版が変わっても、表示は配布物の中身と一致する。
配布の条件を満たせないもの（GPL など、ライセンス不明）が混ざったら、ビルドを止める。
"""
import json
import os
import re
import sys
import sysconfig
from importlib.metadata import distributions
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXTS = Path(__file__).resolve().parent / "licenses"
RULE = "=" * 78
# GPL の例外規定により、これで作ったアプリは自由なライセンスで配布できる
BUILD_TOOLS = {"pyinstaller", "pyinstaller-hooks-contrib"}
LICENSE_FILE = re.compile(r"(licen[cs]e|copying|notice|authors)", re.IGNORECASE)


def section(title, body):
    return f"{RULE}\n{title}\n{RULE}\n\n{body.strip()}\n"


def license_name(meta):
    names = [meta.get("License-Expression") or ""]
    names += [c.split("::")[-1].strip() for c in meta.get_all("Classifier", []) if c.startswith("License")]
    names.append((meta.get("License") or "").strip().split("\n")[0][:80])
    return next((n for n in names if n and n != "UNKNOWN"), "")


def license_texts(dist):
    texts = []
    for f in dist.files or []:
        path = Path(dist.locate_file(f))
        if LICENSE_FILE.search(path.name) and path.suffix not in (".py", ".pyc") and path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace").strip()
            if text and text not in texts:
                texts.append(text)
    return texts


def rust_parts(dist):
    """Rust 製ライブラリが内部に取り込んでいる部品（配布元が付けた部品表から）。"""
    lines = []
    for f in dist.files or []:
        if "/sboms/" in str(f).replace("\\", "/") and str(f).endswith(".json"):
            bom = json.loads(Path(dist.locate_file(f)).read_text(encoding="utf-8"))
            for part in bom.get("components", []):
                names = [
                    item.get("expression") or item.get("license", {}).get("id") or item.get("license", {}).get("name")
                    for item in part.get("licenses", [])
                ]
                url = f"https://crates.io/crates/{part['name']}/{part.get('version', '')}"
                lines.append(f"- {part['name']} {part.get('version', '')} ({', '.join(filter(None, names)) or '?'}) {url}")
    return sorted(set(lines))


def python_section(dist, mit_text):
    meta = dist.metadata
    name, license_ = meta["Name"], license_name(meta)
    texts = license_texts(dist)
    if not license_ and any("Permission is hereby granted, free of charge" in text for text in texts):
        license_ = "MIT"  # 名前の登録がなく、文面だけがあるもの（clr_loader など）
    if not license_:
        raise SystemExit(f"ライセンスが分からないため同梱できません: {name}")
    if "GPL" in license_ or "General Public" in license_:
        raise SystemExit(f"{license_} のため、確認するまで同梱できません: {name}")
    if not texts:
        if "MIT" not in license_:
            raise SystemExit(f"ライセンス文が見つかりません: {name} ({license_})")
        texts = [f"Copyright (c) {meta.get('Author') or name + ' contributors'}\n\n{mit_text}"]
    parts = rust_parts(dist)
    if parts:
        texts.append(
            "This package includes the following Rust crates, unmodified. Their source code is\n"
            "available at the URLs below. Common license texts are at the end of this document.\n\n" + "\n".join(parts)
        )
    url = meta.get("Home-page") or next((u.split(",", 1)[1].strip() for u in meta.get_all("Project-URL", [])), "")
    return section(f"{name} {dist.version} ({license_}) {url}".strip(), "\n\n".join(texts))


def python_license():
    folders = [Path(sysconfig.get_path("stdlib")), Path(sys.base_prefix), Path(os.__file__).resolve().parent]
    for folder in folders:
        for name in ("LICENSE.txt", "LICENSE"):
            if (folder / name).is_file():
                return (folder / name).read_text(encoding="utf-8", errors="replace")
    return "Python Software Foundation License Version 2\nhttps://docs.python.org/3/license.html"


def collect(entries):
    """entries: PyInstaller の (同梱先, 元のファイル, 種類) の並び。まとめた文章を返す。"""
    owners = {}
    for dist in distributions():
        for f in dist.files or []:
            owners[os.path.realpath(dist.locate_file(f))] = dist
    used = {}
    for _, source, *_ in entries:
        dist = owners.get(os.path.realpath(source)) if source else None
        if dist and dist.metadata["Name"].lower() not in BUILD_TOOLS:
            used[dist.metadata["Name"].lower()] = dist

    mit_text = (ROOT / "LICENSE").read_text(encoding="utf-8").split("\n\n", 2)[2]
    out = ["Mitsuba includes the following third-party software.\n"]
    out.append(section(f"Python {sys.version.split()[0]} (PSF-2.0) https://www.python.org/", python_license()))
    out.append(section(
        "Libraries distributed with Python",
        "OpenSSL 3 (Apache-2.0), libffi (MIT), Expat (MIT), zlib (Zlib), bzip2 (bzip2-1.0.6),\n"
        "XZ Utils liblzma (0BSD), libmpdec (BSD-2-Clause) and, on Windows, the Microsoft Visual C++\n"
        "and Universal C runtimes. See https://docs.python.org/3/license.html for their notices.",
    ))
    out.append(section(
        "PyInstaller bootloader (GPL-2.0-or-later with the bootloader exception) https://pyinstaller.org/",
        "The exception permits distributing applications built with PyInstaller under any license.",
    ))
    out += [python_section(used[name], mit_text) for name in sorted(used)]
    if any("WebView2" in str(entry[0]) for entry in entries):
        out.append(section("Microsoft Edge WebView2 SDK (BSD-3-Clause)", (TEXTS / "WebView2.txt").read_text(encoding="utf-8")))
    out.append((ROOT / "static" / "vendor" / "LICENSES.txt").read_text(encoding="utf-8"))
    for name in ("Apache-2.0", "MPL-2.0"):
        out.append(section(f"License text: {name}", (TEXTS / f"{name}.txt").read_text(encoding="utf-8")))
    return "\n".join(out)
