import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import search
from app.main import create_app
from app.storage import Storage


@pytest.mark.skipif(not shutil.which("node"), reason="node がない")
def test_matching():
    script = Path(__file__).with_name("search-core.test.mjs")
    result = subprocess.run(["node", str(script)], capture_output=True, text=True, encoding="utf-8")
    assert result.returncode == 0, result.stderr


@pytest.fixture
def folder(tmp_path):
    for name, data in {
        "a.py": b"print('Needle')\r\nx = 1\r\n",
        "b.TXT": "日本語 needle".encode("cp932"),
        "README": b"needle",
        "c.log": b"needle",
        "none.txt": b"nothing",
        "image.png": b"\x89PNG\x00needle",
        "sub/d.py": "針 needle".encode("utf-16"),
        "sub/build/e.py": b"needle",
        "build/f.py": b"needle",
        ".git/g.py": b"needle",
        ".env": b"needle",
    }.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return tmp_path


def run(folder, **options):
    items = list(search.find_files(str(folder), **options))
    found = {Path(i["path"]).relative_to(folder).as_posix(): i["text"] for i in items if "path" in i}
    return found, items[-1]


def names(folder, **options):
    return set(run(folder, **options)[0])


EVERYTHING = {"a.py", "b.TXT", "README", "c.log", "sub/d.py", "sub/build/e.py", "build/f.py", ".env"}


def test_reads_matching_files(folder):
    found, last = run(folder, literal="needle")
    assert set(found) == EVERYTHING
    assert found["a.py"] == "print('Needle')\nx = 1\n"  # 改行をそろえる
    assert found["b.TXT"] == "日本語 needle"
    assert last["done"]["files"] == 9
    assert last["done"]["binary"] == 1


def test_literal_filter(folder):
    assert "a.py" not in names(folder, literal="needle", match_case=True)
    assert names(folder, literal="')\nx") == {"a.py"}
    assert "none.txt" in names(folder)  # 正規表現ではすべて渡す
    assert names(folder, literal="zzz", always=[str(folder / "none.txt")]) == {"none.txt"}


@pytest.mark.parametrize(
    "filters,expected",
    [
        ("*.*", EVERYTHING),
        ("*.py", {"a.py", "sub/d.py", "sub/build/e.py", "build/f.py"}),
        (".py; *.txt", {"a.py", "sub/d.py", "sub/build/e.py", "build/f.py", "b.TXT"}),
        ("!*.py !*.log", {"b.TXT", "README", ".env"}),
        ("*.py !\\build", {"a.py", "sub/d.py", "sub/build/e.py"}),
        ("*.py !+\\build", {"a.py", "sub/d.py"}),
        ("*.py !+/build", {"a.py", "sub/d.py"}),
        ("?.log", {"c.log"}),
        ("[a].py", set()),
    ],
)
def test_filters(folder, filters, expected):
    assert names(folder, filters=filters, literal="needle") == expected


def test_folder_options(folder):
    assert ".git/g.py" in names(folder, hidden=True, literal="needle")
    assert names(folder, subfolders=False, literal="needle") == {"a.py", "b.TXT", "README", "c.log", ".env"}


def test_skips_large_files_and_link_loops(folder, monkeypatch):
    monkeypatch.setattr(search, "MAX_TEXT_BYTES", 12)
    if sys.platform != "win32":
        os.symlink(folder, folder / "sub" / "loop")
        os.mkfifo(folder / "pipe")  # 読もうとすると止まってしまう
    found, last = run(folder)
    assert "a.py" not in found and "c.log" in found
    assert last["done"]["large"] >= 1


def test_bad_folder(folder):
    for bad in ["", "sub", str(folder / "ない"), str(folder / "a.py")]:
        assert "error" in list(search.find_files(bad))[0]


def test_api_streams_lines(folder, tmp_path_factory):
    app = create_app(Storage(tmp_path_factory.mktemp("docs")))
    client = TestClient(app, base_url="http://127.0.0.1")
    body = {"folder": str(folder), "filters": "*.txt", "literal": "needle"}
    assert client.post("/api/search", json=body).status_code == 403  # 合言葉がない
    response = client.post("/api/search", json=body, headers={"X-Editor-Token": app.state.token})
    items = [json.loads(line) for line in response.text.splitlines()]
    assert [i["text"] for i in items if "path" in i] == ["日本語 needle"]
    assert "done" in items[-1]
