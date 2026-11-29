#!/usr/bin/env python3
"""One-command launcher for Picture-AI-Editor (MCBE Guidebook & UI Localization Workbench).

Usage:
    python3 run.py            # Production single-port mode (builds frontend if needed, serves on :8765)
    python3 run.py --dev      # Dev mode (FastAPI :8765 + Vite HMR :5173)
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV_DIR = ROOT / ".venv"
FRONTEND_DIR = ROOT / "frontend"


def venv_python() -> Path:
    if os.name == "nt":
        return VENV_DIR / "Scripts" / "python.exe"
    return VENV_DIR / "bin" / "python"


def ensure_backend_env() -> Path:
    py = venv_python()
    if not py.exists():
        print("[setup] Creating Python virtual environment (.venv)...")
        subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=True)
        subprocess.run(
            [str(py), "-m", "pip", "install", "--upgrade", "pip"],
            check=True,
        )
        subprocess.run(
            [
                str(py),
                "-m",
                "pip",
                "install",
                "fastapi",
                "uvicorn[standard]",
                "pillow",
                "numpy",
                "httpx",
                "python-multipart",
                "pydantic",
            ],
            check=True,
        )
    return py


def _frontend_src_hash() -> str:
    import hashlib

    h = hashlib.sha256()
    src_dir = FRONTEND_DIR / "src"
    if src_dir.exists():
        for p in sorted(src_dir.rglob("*")):
            if p.is_file():
                h.update(p.relative_to(FRONTEND_DIR).as_posix().encode("utf-8"))
                h.update(p.read_bytes())
    return h.hexdigest()


def _frontend_needs_build() -> bool:
    dist_index = FRONTEND_DIR / "dist" / "index.html"
    hash_file = FRONTEND_DIR / "dist" / ".src_hash"
    if not dist_index.exists() or not hash_file.exists():
        return True
    return hash_file.read_text(encoding="utf-8").strip() != _frontend_src_hash()


def _pkg_json_hash() -> str:
    import hashlib

    pkg = FRONTEND_DIR / "package.json"
    return hashlib.sha256(pkg.read_bytes()).hexdigest() if pkg.exists() else ""


def ensure_frontend_built(npm_cmd: str, dev_mode: bool) -> None:
    nm = FRONTEND_DIR / "node_modules"
    pkg_hash_file = nm / ".pkg_hash"
    cur_pkg_hash = _pkg_json_hash()
    if not nm.exists() or not pkg_hash_file.exists() or pkg_hash_file.read_text(encoding="utf-8").strip() != cur_pkg_hash:
        print("[setup] Installing frontend dependencies (npm install)...")
        subprocess.run([npm_cmd, "install"], cwd=str(FRONTEND_DIR), check=True)
        nm.mkdir(parents=True, exist_ok=True)
        pkg_hash_file.write_text(cur_pkg_hash, encoding="utf-8")
    if not dev_mode and _frontend_needs_build():
        print("[setup] Building React frontend (npm run build)...")
        subprocess.run([npm_cmd, "run", "build"], cwd=str(FRONTEND_DIR), check=True)
        (FRONTEND_DIR / "dist" / ".src_hash").write_text(_frontend_src_hash(), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Start Picture-AI-Editor locally.")
    parser.add_argument("--dev", action="store_true", help="Run Vite dev server + FastAPI reload concurrently")
    parser.add_argument("--host", default="127.0.0.1", help="Backend bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Backend port (default: 8765)")
    args = parser.parse_args()

    py = ensure_backend_env()
    npm_cmd = shutil.which("npm")
    if npm_cmd:
        ensure_frontend_built(npm_cmd, args.dev)
    elif args.dev:
        raise RuntimeError("未检测到 npm，请先安装 Node.js 18+ 并将其加入 PATH。")

    if args.dev:
        print(f"[start] FastAPI backend -> http://{args.host}:{args.port}")
        print("[start] Vite frontend   -> http://127.0.0.1:5173")
        be = subprocess.Popen(
            [str(py), "-m", "uvicorn", "backend.main:app", "--host", args.host, "--port", str(args.port), "--reload"],
            cwd=str(ROOT),
        )
        fe = subprocess.Popen([npm_cmd, "run", "dev"], cwd=str(FRONTEND_DIR))
        try:
            be.wait()
        except KeyboardInterrupt:
            be.terminate()
            fe.terminate()
    else:
        print(f"[start] Picture-AI-Editor running at http://{args.host}:{args.port}")
        subprocess.run(
            [str(py), "-m", "uvicorn", "backend.main:app", "--host", args.host, "--port", str(args.port)],
            cwd=str(ROOT),
        )


if __name__ == "__main__":
    main()
