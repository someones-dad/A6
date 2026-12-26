from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import List

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import renderer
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
mimetypes.add_type("font/woff2", ".woff2")

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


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


def create_app(storage: Storage = None) -> FastAPI:
    store = storage or Storage()
    app = FastAPI(title="Markdown Editor")
    pygments_css = renderer.pygments_css()

    def _guard(name: str):
        try:
            return store.exists(name)
        except InvalidName:
            raise HTTPException(400, "ファイル名は「xxx.md」の形式にしてください（\\ / : * ? \" < > | は使えません）")

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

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
    async def upload_image(request: Request) -> ImageOut:
        """リクエスト本文に画像のバイト列をそのまま載せて送る。"""
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "画像は 10MB までです")
        try:
            path = store.save_image(await request.body())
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

    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    return app


app = create_app()
