from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.preview import add_helper
from app.storage import Storage


@pytest.fixture
def app(tmp_path):
    return create_app(Storage(tmp_path / "docs"))


@pytest.fixture
def client(app):
    return TestClient(app, base_url="http://127.0.0.1:8000", headers={"X-Editor-Token": app.state.token})


@pytest.fixture
def site(tmp_path):
    site = tmp_path / "site" / "pages"
    site.mkdir(parents=True)
    (site / "local.css").write_text("a{}")
    (site / "data.json").write_text("{}")
    (site / ".secret.json").write_text("{}")
    (site.parent / "shared.css").write_text("b{background:url('bg.png')}")
    (site.parent / "bg.png").write_bytes(b"png")
    (site.parent / "outside.json").write_text("{}")
    (site.parent / "unused.css").write_text("c{}")
    return site


def start(client, site, html, **extra):
    res = client.post("/api/preview", json={"path": str(site / "index.html"), "html": html, **extra}).json()
    assert res["origin"] == "http://localhost:8000"
    return res["url"]


def test_serves_edited_text_and_neighbours(client, site):
    html = "<!doctype html><html><head></head><body>編集中</body></html>"
    url = start(client, site, html, files={str(site / "local.css"): "edited{}"})
    page = client.get(url)
    assert page.headers["content-type"] == "text/html; charset=utf-8"
    assert "編集中" in page.text and "md-editor-preview" in page.text
    base = url.rsplit("/", 1)[0]
    assert client.get(f"{base}/local.css").text == "edited{}"
    assert client.get(f"{base}/data.json").status_code == 200


def test_files_outside_the_folder_need_a_reference(client, site):
    html = '<link href="../shared.css"><a href="../outside.json">x</a>'
    base = start(client, site, html).rsplit("/", 2)[0]
    assert client.get(f"{base}/shared.css").status_code == 200
    assert client.get(f"{base}/bg.png").status_code == 200  # CSS から参照されている
    assert client.get(f"{base}/unused.css").status_code == 404
    assert client.get(f"{base}/outside.json").status_code == 404  # データは参照されていても見せない
    assert client.get(f"{base}/pages/.secret.json").status_code == 404


def test_untitled_page_reads_no_files(client, site):
    url = client.post("/api/preview", json={"html": "<p>x</p>"}).json()["url"]
    assert "<p>x</p>" in client.get(url).text
    session = "/".join(url.split("/")[:5])
    assert client.get(f"{session}{(site / 'local.css').as_posix()}").status_code == 404


def test_preview_origin_cannot_reach_the_app(client, app, site):
    url = start(client, site, "x")
    preview = TestClient(app, base_url="http://localhost:8000", follow_redirects=False)
    for path in ("/api/fs/roots", "/static/app.js", "/images/x.png", "/openapi.json"):
        assert preview.get(path, headers={"X-Editor-Token": app.state.token}).status_code == 404
    home = preview.get("/")
    assert home.status_code == 307 and home.headers["location"] == "http://127.0.0.1:8000/"
    assert client.get(urlsplit(url).path).status_code == 403  # 本体側ではプレビューを配信しない


def test_api_needs_token_and_known_host(app):
    anyone = TestClient(app, base_url="http://127.0.0.1:8000")
    assert anyone.get("/api/fs/roots").status_code == 403
    assert anyone.get("/api/files").status_code == 403
    assert TestClient(app, base_url="http://evil.example").get("/").status_code == 403


def test_launch_key(client, app):
    assert app.state.token in client.get("/").text
    app.state.launch_key = "secret"
    assert client.get("/").status_code == 403
    assert client.get("/?k=secret").status_code == 200


def test_settings_roundtrip(client):
    assert client.put("/api/settings", json={"theme": "se\"<pia"}).status_code == 204
    assert "se\\&quot;&lt;pia" in client.get("/").text
    assert client.get("/api/files").json() == []


def test_image_saved_beside_document(client, site):
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
    path = client.post("/api/images", params={"beside": str(site / "a.md")}, content=png).json()["path"]
    assert (site / path).read_bytes() == png


@pytest.mark.parametrize(
    "html,start",
    [
        ("<!DOCTYPE html><html><head lang=a><title>", "<!DOCTYPE html><html><head lang=a><script>"),
        ("<!DOCTYPE html>\n<p>", "<!DOCTYPE html><script>"),
        ("<header>a</header>", "<script>"),
    ],
)
def test_helper_position(html, start):
    result = add_helper(html)
    assert result.startswith(start)
    assert result.count("\n") == html.count("\n")  # 行番号がずれない


def test_helper_is_one_line_without_comments():
    from app.preview import _HELPER

    assert "\n" not in _HELPER and " // " not in _HELPER
