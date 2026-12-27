import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.renderer import pygments_css, render
from app.storage import Storage


@pytest.fixture
def client(tmp_path):
    app = create_app(Storage(tmp_path))
    return TestClient(app, base_url="http://127.0.0.1:8000", headers={"X-Editor-Token": app.state.token})


# ---------- renderer ----------
def test_render_basic_and_line_numbers():
    html = render("# Title\n\nbody\n")
    assert '<h1 data-line="0">Title</h1>' in html
    assert '<p data-line="2">body</p>' in html


def test_render_gfm_extensions():
    html = render("|a|b|\n|-|-|\n|1|2|\n\n- [x] done\n\n~~del~~\n\nx[^1]\n\n[^1]: note\n")
    assert "<table" in html
    assert 'type="checkbox"' in html and "checked" in html
    assert "<s>del</s>" in html
    assert 'class="footnotes"' in html


def test_render_highlights_code():
    html = render("```python\nprint(1)\n```\n")
    assert 'class="language-python"' in html
    assert '<span class="nb">print</span>' in html


def test_render_inline_math_is_escaped():
    html = render("a $x<y$ b")
    assert '<span class="math inline">x&lt;y</span>' in html


def test_render_block_math_has_line_number():
    html = render("text\n\n$$\n\\frac{1}{2}\n$$\n")
    assert '<div class="math block" data-line="2">' in html
    assert "\\frac{1}{2}" in html


def test_render_inline_double_dollar_stays_in_paragraph():
    html = render("文中 $$x^2$$ です")
    assert html.strip() == '<p data-line="0">文中 <span class="math display">x^2</span> です</p>'


@pytest.mark.parametrize("source", ["価格は $5 と $10 です", "$ 1 + 2 $"])
def test_render_dollar_signs_not_math(source):
    assert "math" not in render(source)


def test_render_mermaid_block():
    html = render("```mermaid\ngraph TD\n  A-->B\n```\n")
    assert '<div class="mermaid" data-line="0">graph TD\n  A--&gt;B\n</div>' in html


def test_render_mermaid_cannot_inject_html():
    html = render("```mermaid\n<img src=x onerror=alert(1)>\n```\n")
    assert "<img" not in html
    assert "&lt;img" in html


@pytest.mark.parametrize(
    "source",
    [
        "<script>alert(1)</script>",
        '<img src="x" onerror="alert(1)">',
        "[x](javascript:alert(1))",
        '<a href="javascript:alert(1)">x</a>',
    ],
)
def test_render_sanitizes(source):
    html = render(source)
    assert "<script" not in html
    assert "onerror" not in html
    assert 'href="javascript' not in html


def test_pygments_css_has_no_background_override():
    css = pygments_css()
    assert ".markdown-body pre code .k" in css
    assert ':root[data-scheme="dark"] .markdown-body pre code .k' in css


# ---------- API ----------
def test_render_endpoint(client):
    res = client.post("/api/render", json={"markdown": "**hi**"})
    assert res.status_code == 200
    assert "<strong>hi</strong>" in res.json()["html"]


def test_file_crud(client):
    assert client.get("/api/files").json() == []
    assert client.put("/api/files/メモ.md", json={"content": "# a"}).status_code == 204
    assert client.get("/api/files").json() == ["メモ.md"]
    assert client.get("/api/files/メモ.md").json() == {"name": "メモ.md", "content": "# a"}
    assert client.delete("/api/files/メモ.md").status_code == 204
    assert client.get("/api/files/メモ.md").status_code == 404


@pytest.mark.parametrize("name", ["..%2Fsecret.md", "a.txt", ".hidden.md", "..%5Cx.md", "a%3Ab.md", "a%3F.md", "CON.md", "nul.x.md"])
def test_rejects_bad_names(client, name):
    assert client.put(f"/api/files/{name}", json={"content": "x"}).status_code in (400, 404)


# ---------- 画像 ----------
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 32
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 16


@pytest.mark.parametrize("data,ext", [(PNG, "png"), (JPEG, "jpg"), (WEBP, "webp")])
def test_upload_and_fetch_image(client, data, ext):
    res = client.post("/api/images", content=data, headers={"Content-Type": "image/png"})
    assert res.status_code == 201
    path = res.json()["path"]
    assert path.startswith("images/") and path.endswith(f".{ext}")
    got = client.get(f"/{path}")
    assert got.status_code == 200
    assert got.content == data
    assert got.headers["x-content-type-options"] == "nosniff"


def test_same_image_is_deduplicated(client, tmp_path):
    first = client.post("/api/images", content=PNG).json()["path"]
    second = client.post("/api/images", content=PNG).json()["path"]
    assert first == second
    assert len(list((tmp_path / "images").iterdir())) == 1


@pytest.mark.parametrize(
    "data",
    [b"<svg onload=alert(1)></svg>", b"<html><script>alert(1)</script>", b""],
)
def test_rejects_non_image_regardless_of_content_type(client, data):
    res = client.post("/api/images", content=data, headers={"Content-Type": "image/png"})
    assert res.status_code == 415


def test_rejects_too_large_image(client, monkeypatch):
    import app.storage as storage_module

    monkeypatch.setattr(storage_module, "MAX_IMAGE_BYTES", 16)
    res = client.post("/api/images", content=PNG)
    assert res.status_code == 413


@pytest.mark.parametrize("name", ["..%2F..%2Fapp%2Fmain.py", "x.svg", "welcome.md", "ABCDEF0123456789.png"])
def test_image_route_rejects_other_files(client, name):
    assert client.get(f"/images/{name}").status_code == 404


def test_markdown_list_ignores_images(client):
    client.post("/api/images", content=PNG)
    assert client.get("/api/files").json() == []


def test_render_keeps_relative_image_src():
    html = render("![a](images/0123456789abcdef.png)")
    assert '<img src="images/0123456789abcdef.png" alt="a">' in html


def test_saves_with_lf(client, tmp_path):
    client.put("/api/files/a.md", json={"content": "1\n2\n"})
    assert (tmp_path / "a.md").read_bytes() == b"1\n2\n"


def test_docs_dir_selection(monkeypatch, tmp_path):
    import sys

    from app.storage import default_docs_dir

    monkeypatch.delenv("MITSUBA_DOCS", raising=False)
    assert default_docs_dir().name == "docs"
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr("app.storage._documents_folder", lambda: tmp_path)
    assert default_docs_dir() == tmp_path / "Mitsuba"
    # 改名前のフォルダだけがあれば使い続け、新しいフォルダができたらそちらを使う
    (tmp_path / "Markdown Editor").mkdir()
    assert default_docs_dir() == tmp_path / "Markdown Editor"
    (tmp_path / "Mitsuba").mkdir()
    assert default_docs_dir() == tmp_path / "Mitsuba"
    monkeypatch.setenv("MITSUBA_DOCS", str(tmp_path))
    assert default_docs_dir() == tmp_path


def test_frontend_is_self_contained(client):
    """画面の部品はすべて同梱し、外部の CDN に頼らない。"""
    import re

    from app.main import STATIC_DIR

    for name in ["index.html", "editor.js", "rich.js", "app.js", "scroll-sync.js", "modes.js", "code-editor.js", "api.js", "documents.js", "explorer.js", "html-mode.js", "settings.js", "text-mode.js", "opened-files.js", "find.js", "results.js", "search-client.js", "search-worker.js", "search-core.js", "about.js"]:
        text = (STATIC_DIR / name).read_text(encoding="utf-8")
        assert not re.search(r"(esm\.sh|jsdelivr|unpkg)", text), name
    res = client.get("/static/vendor/codemirror.js")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/javascript")


def test_about_shows_license(client):
    from app import __version__

    about = client.get("/api/about").json()
    assert about["version"] == __version__
    assert about["license"].startswith("MIT License")
    # 特別な条件のあるものも表示に含まれている
    for name in ("codemirror 6", "katex 0", "KaTeX fonts (OFL-1.1)", "mermaid 11", "dompurify"):
        assert name in about["notices"], name


def test_index_served(client):
    res = client.get("/")
    assert res.status_code == 200
    assert "<title>Mitsuba</title>" in res.text
