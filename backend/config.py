"""Application configuration and local workspace paths."""
from __future__ import annotations

from contextvars import ContextVar
import hashlib
import os
import re
import sys
from pathlib import Path

IS_FROZEN = bool(getattr(sys, "frozen", False))
PUBLIC_MODE = os.environ.get("PAE_PUBLIC_MODE", "").strip().lower() in ("1", "true", "yes")
ACCESS_PASSWORD = os.environ.get("PAE_ACCESS_PASSWORD", "").strip()

_OWNER_ID_VAR: ContextVar[str] = ContextVar("pae_owner_id", default="")
_SAFE_CLIENT_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{4,64}$")


def sanitize_client_id(raw: str | None) -> str:
    val = (raw or "").strip()
    return val if _SAFE_CLIENT_ID_RE.match(val) else "anon"


def current_owner_id() -> str:
    """Return active workspace owner_id (isolated per browser in PUBLIC_MODE, empty in local mode)."""
    return _OWNER_ID_VAR.get() if PUBLIC_MODE else ""


def set_owner_id(owner_id: str):
    return _OWNER_ID_VAR.set(owner_id)


def reset_owner_id(token) -> None:
    _OWNER_ID_VAR.reset(token)


ROOT_DIR = Path(__file__).resolve().parent.parent
BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", ROOT_DIR)).resolve() if IS_FROZEN else ROOT_DIR
EXE_DIR = Path(sys.executable).resolve().parent if IS_FROZEN else ROOT_DIR

BUILTIN_ASSETS_DIR = BUNDLE_DIR / "builtin_assets"
BUILTIN_SKILLS_DIR = BUILTIN_ASSETS_DIR / "skills"
BUILTIN_FONTS_MANIFEST = BUILTIN_ASSETS_DIR / "fonts" / "presets.json"
FRONTEND_DIST_DIR = BUNDLE_DIR / "frontend" / "dist"

DATA_DIR = Path(os.environ.get("PAE_DATA_DIR", str(EXE_DIR / "data"))).resolve()
FONTS_DIR = DATA_DIR / "fonts"
SKILLS_DIR = DATA_DIR / "skills"
PROJECTS_DIR = DATA_DIR / "projects"
DB_PATH = DATA_DIR / "workbench.db"


# sha256 (LF-normalized) of previously shipped builtin skill versions. A local copy
# matching one of these was never edited by the user and is safe to auto-upgrade.
_LEGACY_BUILTIN_SKILL_SHA256: dict[str, set[str]] = {
    "mcbe-guidebook-localization.md": {
        "45b42ffb9113b0d27e7fe2f915e2a869058988eed0fa7b1f758ab928a7479bce",  # 9bcef26
        "316d8a2ad144734c06a3a489b7a0271ae289e400873d9f33a680b545858d50c7",  # da63819
        "f83c0eb0b6e3e1f862721a3ecf39affcae68f500ac63c354ceec538340366a5f",  # 5ac3d43
        "4d46724a39382b0d9264f315cb4845287eed3601b518b48eee16dcd7970b10c6",  # 1211a9c
    },
}


def _norm_sha256(text: str) -> str:
    return hashlib.sha256(text.replace("\r\n", "\n").encode("utf-8")).hexdigest()


def ensure_dirs() -> None:
    """Create local data directories and seed builtin skills if empty."""
    for d in (DATA_DIR, FONTS_DIR, SKILLS_DIR, PROJECTS_DIR):
        d.mkdir(parents=True, exist_ok=True)

    # Seed builtin skills on first run, and auto-upgrade unmodified legacy builtin
    # copies (known previous versions, or ones still containing the old forced-shadow rule).
    if BUILTIN_SKILLS_DIR.exists():
        for src in BUILTIN_SKILLS_DIR.glob("*.md"):
            dst = SKILLS_DIR / src.name
            src_text = src.read_text(encoding="utf-8")
            if not dst.exists():
                dst.write_text(src_text, encoding="utf-8")
                continue
            existing = dst.read_text(encoding="utf-8", errors="replace")
            legacy = _LEGACY_BUILTIN_SKILL_SHA256.get(src.name, set())
            if (
                "4. **Shadow Direction**: Always use **BOTTOM-LEFT" in existing
                or _norm_sha256(existing) in legacy
            ):
                dst.write_text(src_text, encoding="utf-8")
