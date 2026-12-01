"""FastAPI entry point for Picture-AI-Editor."""
from __future__ import annotations

from contextlib import asynccontextmanager
import traceback
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.config import ROOT_DIR, ensure_dirs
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
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"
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
