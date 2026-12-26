import pytest

from app.files import list_dir, read_file, write_file
from app.textfile import NotText, read_text, write_text


@pytest.mark.parametrize(
    "encoding,bom", [("utf-8", b""), ("utf-8-sig", b"\xef\xbb\xbf"), ("cp932", b""), ("utf-16", b"\xff\xfe")]
)
def test_roundtrip_keeps_bytes(tmp_path, encoding, bom):
    path = tmp_path / "a.py"
    original = "# 日本語\r\nx = 1\r\n".encode(encoding)
    path.write_bytes(original)
    text, detected = read_text(path)
    assert (text, detected) == ("# 日本語\r\nx = 1\r\n", encoding)
    write_text(path, text, detected)
    assert path.read_bytes() == original
    assert original.startswith(bom)


@pytest.mark.parametrize("data", [b"\x89PNG\r\n\x1a\n\x00\x00", b"\xff\xff\xff\x80"])
def test_rejects_binary(tmp_path, data):
    path = tmp_path / "a.bin"
    path.write_bytes(data)
    with pytest.raises(NotText):
        read_text(path)


# ---------- 任意のファイルの読み書き ----------
def save(doc, text, **options):
    args = {"encoding": doc["encoding"], "mtime": doc["mtime"], "force": False, **options}
    return write_file(doc["path"], text, **args)


@pytest.fixture
def path(tmp_path):
    path = tmp_path / "a.txt"
    path.write_bytes("日本語".encode("cp932"))
    return path


def test_open_edit_save(path):
    doc = read_file(str(path))
    assert (doc["name"], doc["text"], doc["encoding"]) == ("a.txt", "日本語", "cp932")
    doc = save(doc, "一")
    doc = save(doc, "二")  # 保存後の更新時刻で続けて保存できる
    assert path.read_bytes() == "二".encode("cp932")


def test_detects_outside_change(path):
    import os

    doc = read_file(str(path))
    path.write_bytes(b"other app")
    os.utime(path, ns=(1, 1))
    assert save(doc, "mine") == {"conflict": True}
    assert path.read_bytes() == b"other app"
    save(doc, "mine", force=True)
    assert path.read_bytes() == b"mine"


def test_new_file_does_not_overwrite_silently(path):
    assert write_file(str(path), "x", "utf-8", None, False) == {"exists": True}
    new = path.with_name("b.py")
    assert write_file(str(new), "x", "utf-8", None, False)["name"] == "b.py"


def test_unencodable_text_leaves_file_untouched(path):
    before = path.read_bytes()
    assert save(read_file(str(path)), "日本語😀") == {"unencodable": "😀"}
    assert path.read_bytes() == before


def test_errors(tmp_path):
    assert read_file(str(tmp_path / "none.txt"))["missing"]
    assert "error" in read_file("relative.txt")
    assert "error" in write_file(str(tmp_path / "none" / "a.txt"), "x", "utf-8", None, False)
    assert "error" in list_dir(str(tmp_path / "none"), False)


def test_list_dir_sorts_and_hides(tmp_path):
    for name in ("b.txt", "A.txt", ".hidden"):
        (tmp_path / name).write_text("")
    (tmp_path / "z").mkdir()
    names = lambda hidden: [e["name"] for e in list_dir(str(tmp_path), hidden)["entries"]]
    assert names(False) == ["z", "A.txt", "b.txt"]
    assert ".hidden" in names(True)
