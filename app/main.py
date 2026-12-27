from __future__ import annotations

import json
import mimetypes
import secrets
from html import escape
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import (
    FileResponse,
    JSONResponse,
    PlainTextResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__, files, renderer, search
from .preview import Previews, media_type
from .storage import (
    MAX_IMAGE_BYTES,
    ImageTooLarge,
    InvalidName,
    Storage,
    UnsupportedImage,
)

# Windows ではレジストリの設定しだいで .js が text/plain になり、画面が動かなくなる
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/svg+xml", ".svg")

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"


class RenderRequest(BaseModel):
    markdown: str


class RenderResponse(BaseModel):
    html: str


class FileBody(BaseModel):
    content: str


class FileOut(BaseModel):
    name: str
    content: str


class ImageOut(BaseModel):
    path: str  # Markdown に書く相対パス（例: images/0123abcd.png）


class ListRequest(BaseModel):
    path: str
    hidden: bool = False


class ReadRequest(BaseModel):
    path: str


class WriteRequest(BaseModel):
    path: str
    text: str
    encoding: str = "utf-8"
    mtime: Optional[str] = None
    force: bool = False


class SearchRequest(BaseModel):
    folder: str
    filters: str = ""
    subfolders: bool = True
    hidden: bool = False
    literal: Optional[str] = None
    match_case: bool = False
    always: List[str] = []


class PreviewRequest(BaseModel):
    id: Optional[str] = None
    path: Optional[str] = None
    html: str
    files: Dict[str, str] = {}
    page: bool = True  # False: 画像などの配信だけに使う（Markdown のプレビュー）


def _guard_access(app: FastAPI) -> None:
    """アクセス元のホスト名と合言葉を確かめる。

    - 127.0.0.1: アプリ本体。/api/ には画面に埋め込んだ合言葉が要る
    - localhost: HTML プレビュー専用。ここで動く JavaScript からは、別オリジンになる
      アプリ本体の画面や合言葉を読めない
    - それ以外: 拒否（外部のサイトがこのサーバになりすますのを防ぐ）
    """

    @app.middleware("http")
    async def check(request: Request, call_next):
        host = request.headers.get("host", "").rsplit(":", 1)[0]
        path = request.url.path
        if host == "localhost":
            if path == "/":
                return RedirectResponse(f"http://127.0.0.1:{request.url.port or 80}/")
            if not path.startswith("/preview/"):
                return PlainTextResponse("Not Found", 404)
        elif host != "127.0.0.1" or path.startswith("/preview/"):
            return PlainTextResponse("Forbidden", 403)
        elif path.startswith("/api/"):
            token = request.headers.get("x-editor-token", "")
            if not secrets.compare_digest(token.encode(), app.state.token.encode()):
                return JSONResponse({"detail": "画面を再読み込みしてください"}, 403)
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        return response


def create_app(storage: Storage = None) -> FastAPI:
    store = storage or Storage()
    app = FastAPI(title="Mitsuba")
    app.state.store = store
    app.state.token = secrets.token_urlsafe(32)
    app.state.launch_key = None  # デスクトップ版が設定する。画面を開けるのを自分だけにする
    _guard_access(app)
    previews = Previews()
    pygments_css = renderer.pygments_css()

    def _guard(name: str):
        try:
            return store.exists(name)
        except InvalidName:
            raise HTTPException(400, "ファイル名は「xxx.md」の形式にしてください（\\ / : * ? \" < > | は使えません）")

    @app.get("/", include_in_schema=False)
    def index(k: str = "") -> Response:
        key = app.state.launch_key
        if key and not secrets.compare_digest(k.encode(), key.encode()):
            return PlainTextResponse("Forbidden", 403)
        page = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
        settings = json.dumps(store.load_settings(), ensure_ascii=False)
        page = page.replace("{{token}}", escape(app.state.token)).replace("{{settings}}", escape(settings))
        return Response(page, media_type="text/html", headers={"Cache-Control": "no-store"})

    @app.get("/pygments.css", include_in_schema=False)
    def code_css() -> Response:
        return Response(pygments_css, media_type="text/css")

    @app.post("/api/render", response_model=RenderResponse)
    def render(req: RenderRequest) -> RenderResponse:
        return RenderResponse(html=renderer.render(req.markdown))

    @app.get("/api/files", response_model=List[str])
    def list_files() -> List[str]:
        return store.list()

    @app.get("/api/files/{name}", response_model=FileOut)
    def read_file(name: str) -> FileOut:
        if not _guard(name):
            raise HTTPException(404, "ファイルが見つかりません")
        return FileOut(name=name, content=store.read(name))

    @app.put("/api/files/{name}", status_code=204)
    def write_file(name: str, body: FileBody) -> Response:
        _guard(name)
        store.write(name, body.content)
        return Response(status_code=204)

    @app.delete("/api/files/{name}", status_code=204)
    def delete_file(name: str) -> Response:
        if not _guard(name):
            raise HTTPException(404, "ファイルが見つかりません")
        store.delete(name)
        return Response(status_code=204)

    @app.post("/api/images", response_model=ImageOut, status_code=201)
    async def upload_image(request: Request, beside: Optional[str] = None) -> ImageOut:
        """リクエスト本文に画像のバイト列をそのまま載せて送る。

        beside: 画像を貼った Markdown ファイルのパス。その隣の images/ に保存する。
        省略すると文書フォルダの images/ に保存する。
        """
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "画像は 10MB までです")
        try:
            target = Storage(Path(beside).parent) if beside else store
            path = target.save_image(await request.body())
        except ImageTooLarge:
            raise HTTPException(413, "画像は 10MB までです")
        except UnsupportedImage:
            raise HTTPException(415, "PNG / JPEG / GIF / WebP の画像だけ貼り付けられます")
        return ImageOut(path=path)

    @app.get("/images/{name}", include_in_schema=False)
    def get_image(name: str) -> FileResponse:
        try:
            path = store.image_path(name)
        except InvalidName:
            raise HTTPException(404)
        if not path.is_file():
            raise HTTPException(404)
        # 名前はハッシュなので中身は変わらない → 長期キャッシュしてよい
        return FileResponse(
            path,
            headers={
                "Cache-Control": "public, max-age=31536000, immutable",
                "X-Content-Type-Options": "nosniff",
            },
        )

    # ---------- ファイルツリーと任意のファイル ----------
    @app.get("/api/fs/roots")
    def fs_roots() -> Dict[str, Any]:
        return files.roots(store.root)

    @app.post("/api/fs/list")
    def fs_list(req: ListRequest) -> Dict[str, Any]:
        return files.list_dir(req.path, req.hidden)

    @app.post("/api/fs/read")
    def fs_read(req: ReadRequest) -> Dict[str, Any]:
        return files.read_file(req.path)

    @app.post("/api/fs/write")
    def fs_write(req: WriteRequest) -> Dict[str, Any]:
        return files.write_file(req.path, req.text, req.encoding, req.mtime, req.force)

    @app.post("/api/search")
    def fs_search(req: SearchRequest) -> StreamingResponse:
        """フォルダ内検索の対象を 1 行に 1 件の JSON で流す。接続が切れたら読むのをやめる。"""
        found = search.find_files(**req.model_dump())
        lines = (json.dumps(item, ensure_ascii=False).encode("utf-8", "replace") + b"\n" for item in found)
        return StreamingResponse(lines, media_type="application/x-ndjson")

    # ---------- HTML プレビュー ----------
    @app.post("/api/preview")
    def update_preview(req: PreviewRequest, request: Request) -> Dict[str, str]:
        session_id, path = previews.update(req.id, req.path, req.html, req.files, req.page)
        origin = f"http://localhost:{request.url.port or 80}"
        return {"id": session_id, "origin": origin, "url": origin + path}

    @app.get("/preview/{session_id}/{key:path}", include_in_schema=False)
    def serve_preview(session_id: str, key: str) -> Response:
        found = previews.find(session_id, key)
        headers = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
        if found is None:
            return PlainTextResponse("Not Found", 404, headers=headers)
        if isinstance(found, str):
            return Response(found, media_type=media_type(key), headers=headers)
        return FileResponse(found, media_type=media_type(key), headers=headers)

    # ---------- このアプリについて ----------
    @app.get("/api/about")
    def about() -> Dict[str, str]:
        # 配布用アプリには、同梱した全ライブラリの一覧がある（packaging/notices.py が作る）。
        # ソースから起動したときは、リポジトリに含む JavaScript の分だけを見せる
        notices = ROOT / "THIRD_PARTY_LICENSES.txt"
        if not notices.is_file():
            notices = STATIC_DIR / "vendor" / "LICENSES.txt"
        return {
            "version": __version__,
            "license": (ROOT / "LICENSE").read_text(encoding="utf-8"),
            "notices": notices.read_text(encoding="utf-8"),
        }

    # ---------- 表示設定 ----------
    @app.put("/api/settings", status_code=204)
    def save_settings(settings: Dict[str, Any]) -> Response:
        if len(json.dumps(settings)) > 50_000:  # 検索の履歴も入る
            raise HTTPException(413, "設定が大きすぎます")
        store.save_settings(settings)
        return Response(status_code=204)

    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    return app


app = create_app()
