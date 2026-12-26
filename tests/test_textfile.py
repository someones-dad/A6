import pytest

pytest.importorskip("webview")

from app.desktop import Api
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


@pytest.fixture
def api(tmp_path):
    api = Api()
    api.picked = tmp_path / "a.txt"
    api._ask = lambda *args: api.picked
    return api


def save(api, text, encoding="utf-8", save_as=False, force=False):
    return api.save_text(text, encoding, "a.txt", save_as, force)


def test_open_edit_save(api):
    api.picked.write_bytes(b"one")
    assert api.open_text()["text"] == "one"
    assert save(api, "two")["name"] == "a.txt"
    assert api.picked.read_bytes() == b"two"


def test_detects_outside_change(api):
    import os

    api.picked.write_bytes(b"one")
    api.open_text()
    api.picked.write_bytes(b"other app")
    os.utime(api.picked, ns=(1, 1))
    assert save(api, "mine") == {"conflict": True}
    assert api.picked.read_bytes() == b"other app"
    save(api, "mine", force=True)
    assert api.picked.read_bytes() == b"mine"


def test_unencodable_text_leaves_file_untouched(api):
    original = "日本語".encode("cp932")
    api.picked.write_bytes(original)
    api.open_text()
    assert save(api, "日本語😀", "cp932") == {"unencodable": "😀"}
    assert api.picked.read_bytes() == original
    assert save(api, "日本語😀", "utf-8", force=True)["encoding"] == "utf-8"


def test_new_document_asks_where_to_save(api):
    api.picked.write_bytes(b"one")
    api.open_text()
    api.new_text()
    api.picked = api.picked.with_name("b.py")
    assert save(api, "x")["name"] == "b.py"
    assert api.picked.with_name("a.txt").read_bytes() == b"one"


def test_cancel_and_error(api, tmp_path):
    api.picked = None
    assert api.open_text() == {"cancelled": True}
    assert save(api, "x") == {"cancelled": True}
    api.picked = tmp_path / "missing.txt"
    assert "error" in api.open_text()
