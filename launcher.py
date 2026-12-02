#!/usr/bin/env python3
"""Standalone desktop/PyInstaller entry point for Picture-AI-Editor.

Supports two modes:
1. Normal server mode: starts FastAPI + built frontend on 0.0.0.0:8765 (accessible from
   both localhost and phones on the same Wi-Fi LAN) and auto-opens the browser.
2. Hidden worker mode (`--exec-script <script.py>`): executes AI-generated 1-bit Pillow/NumPy
   localization scripts inside the bundled Python runtime when packaged as an .exe.
"""
from __future__ import annotations

import argparse
import os
import runpy
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path


def _run_bundled_script(script_path: str) -> None:
    """Execute a generated localization script with bundled backend/pixel_toolkit on sys.path."""
    is_frozen = bool(getattr(sys, "frozen", False))
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent)).resolve() if is_frozen else Path(__file__).resolve().parent
    for p in (str(root / "backend"), str(root)):
        if p not in sys.path:
            sys.path.insert(0, p)
    # Pre-import common libraries so PyInstaller always bundles them cleanly
    import numpy  # noqa: F401
    import PIL.Image  # noqa: F401
    import PIL.ImageDraw  # noqa: F401
    import PIL.ImageFont  # noqa: F401
    import pixel_toolkit  # noqa: F401

    sys.argv = [script_path]
    runpy.run_path(script_path, run_name="__main__")


def _is_port_in_use(port: int) -> bool:
    """Check whether another process is already listening on 127.0.0.1:<port>."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.2)
        if s.connect_ex(("127.0.0.1", port)) == 0:
            return True
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", port))
    except OSError:
        return True
    return False


def _pick_free_port(preferred: int) -> int:
    for p in range(preferred, preferred + 50):
        if not _is_port_in_use(p):
            return p
    return preferred


def _detect_lan_ip() -> str | None:
    """Find the best LAN IPv4 address for mobile access, preferring 192.168.x.x / 10.x.x.x over WSL/Docker 172.x."""
    candidates: list[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                if ip not in candidates:
                    candidates.append(ip)
    except Exception:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127.") and ip not in candidates:
                candidates.append(ip)
    except Exception:
        pass
    if not candidates:
        return None
    # Prefer home/office Wi-Fi ranges over virtual 172.16-31.x.x (WSL / Docker / Hyper-V)
    for prefix in ("192.168.", "10."):
        for ip in candidates:
            if ip.startswith(prefix):
                return ip
    return candidates[0]


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--exec-script":
        _run_bundled_script(sys.argv[2])
        return

    parser = argparse.ArgumentParser(description="Picture-AI-Editor Standalone Server")
    parser.add_argument("--host", default="0.0.0.0", help="Bind host (default: 0.0.0.0 for PC + LAN mobile)")
    parser.add_argument("--port", type=int, default=8765, help="Server port (default: 8765)")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open the web browser")
    args = parser.parse_args()

    os.environ.setdefault("PYTHONIOENCODING", "utf-8")

    # Ensure backend imports cleanly
    is_frozen = bool(getattr(sys, "frozen", False))
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent)).resolve() if is_frozen else Path(__file__).resolve().parent
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))

    import uvicorn
    from backend.main import app

    port = _pick_free_port(args.port)
    local_url = f"http://127.0.0.1:{port}"
    lan_ip = _detect_lan_ip() if args.host in ("0.0.0.0", "::") else None

    print("=" * 62)
    print("  Picture-AI-Editor — MCBE 图鉴与 UI 贴图 AI 汉化工作台")
    print("=" * 62)
    if port != args.port:
        print(f"  [提示] 端口 {args.port} 已被其他程序占用，已自动切换至端口 {port}")
    print(f"  本机访问：{local_url}")
    if lan_ip:
        print(f"  手机/局域网访问（同一 Wi-Fi）：http://{lan_ip}:{port}")
    print("  关闭此窗口即可停止服务。")
    print("=" * 62)

    if not args.no_browser:
        def _open():
            time.sleep(1.2)
            try:
                webbrowser.open(local_url)
            except Exception:
                pass

        threading.Thread(target=_open, daemon=True).start()

    uvicorn.run(app, host=args.host, port=port, log_level="info")


if __name__ == "__main__":
    main()
