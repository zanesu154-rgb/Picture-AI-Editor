"""FastAPI entry point for Picture-AI-Editor."""
from __future__ import annotations

import base64
from contextlib import asynccontextmanager
import secrets
import traceback
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from backend.config import (
    ACCESS_PASSWORD,
    FRONTEND_DIST_DIR,
    PUBLIC_MODE,
    ensure_dirs,
    reset_owner_id,
    sanitize_client_id,
    set_owner_id,
)
from backend.db import init_db
from backend.routers import fonts, projects, settings, skills, workbench


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_dirs()
    init_db()
    yield


app = FastAPI(
    title="Picture-AI-Editor — MCBE 图鉴与 UI 贴图 AI 汉化工作台",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _workspace_isolation_and_auth(request: Request, call_next):
    # Optional simple password gate (exempt /api/health for Railway/Docker healthchecks)
    if ACCESS_PASSWORD and request.url.path != "/api/health":
        auth = request.headers.get("authorization", "")
        ok = False
        if auth.lower().startswith("basic "):
            try:
                decoded = base64.b64decode(auth[6:].strip()).decode("utf-8", errors="ignore")
                _, _, pwd = decoded.partition(":")
                ok = secrets.compare_digest(pwd, ACCESS_PASSWORD)
            except Exception:
                ok = False
        if not ok:
            return Response(
                content="Authentication required",
                status_code=401,
                headers={"WWW-Authenticate": 'Basic realm="Picture-AI-Editor"'},
            )

    token = None
    if PUBLIC_MODE:
        cid = sanitize_client_id(
            request.headers.get("x-pae-client-id") or request.query_params.get("client_id")
        )
        token = set_owner_id(cid)
    try:
        return await call_next(request)
    finally:
        if token is not None:
            reset_owner_id(token)


@app.exception_handler(Exception)
async def _unhandled_exception_handler(_request: Request, exc: Exception):
    traceback.print_exc()
    return JSONResponse(
        status_code=500,
        content={"detail": f"服务器内部错误 ({type(exc).__name__}): {exc}"},
    )


app.include_router(settings.router)
app.include_router(skills.router)
app.include_router(fonts.router)
app.include_router(projects.router)
app.include_router(workbench.router)


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "picture-ai-editor"}


# Serve built React frontend in production / single-process mode
FRONTEND_DIST = FRONTEND_DIST_DIR
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(
            FRONTEND_DIST / "index.html",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
