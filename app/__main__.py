"""`python -m app` で起動する。ローカル専用にするため 127.0.0.1 にバインドする。"""
import uvicorn

if __name__ == "__main__":
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, reload=True)
