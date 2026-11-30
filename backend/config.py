"""Application configuration and local workspace paths."""
from __future__ import annotations

import os
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
BUILTIN_ASSETS_DIR = ROOT_DIR / "builtin_assets"
BUILTIN_SKILLS_DIR = BUILTIN_ASSETS_DIR / "skills"
BUILTIN_FONTS_MANIFEST = BUILTIN_ASSETS_DIR / "fonts" / "presets.json"

DATA_DIR = Path(os.environ.get("PAE_DATA_DIR", str(ROOT_DIR / "data"))).resolve()
FONTS_DIR = DATA_DIR / "fonts"
SKILLS_DIR = DATA_DIR / "skills"
PROJECTS_DIR = DATA_DIR / "projects"
DB_PATH = DATA_DIR / "workbench.db"


def ensure_dirs() -> None:
    """Create local data directories and seed builtin skills if empty."""
    for d in (DATA_DIR, FONTS_DIR, SKILLS_DIR, PROJECTS_DIR):
        d.mkdir(parents=True, exist_ok=True)

    # Seed builtin skills on first run, and auto-upgrade unmodified legacy builtin
    # copies that still contain the old forced-shadow rule.
    if BUILTIN_SKILLS_DIR.exists():
        for src in BUILTIN_SKILLS_DIR.glob("*.md"):
            dst = SKILLS_DIR / src.name
            if not dst.exists():
                dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
            else:
                existing = dst.read_text(encoding="utf-8", errors="replace")
                if "4. **Shadow Direction**: Always use **BOTTOM-LEFT" in existing:
                    dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
