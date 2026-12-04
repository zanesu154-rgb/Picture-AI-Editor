"""Lightweight SQLite persistence for API profiles, skills metadata, projects, and texture versions."""
from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from typing import Any, Iterator

from backend.config import DB_PATH, ensure_dirs


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS api_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,           -- 'openai' | 'gemini'
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    model TEXT NOT NULL,
    temperature REAL NOT NULL DEFAULT 0.2,
    max_tokens INTEGER NOT NULL DEFAULT 8192,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_states (
    filename TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_type TEXT NOT NULL,        -- 'mcaddon' | 'mcpack' | 'zip' | 'directory'
    source_filename TEXT NOT NULL,
    root_dir TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS texture_items (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    rel_path TEXT NOT NULL,           -- path relative to project root_dir
    pack_rel_path TEXT NOT NULL,      -- path relative to resource pack root (e.g. textures/ui/...)
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    source_kind TEXT NOT NULL,        -- 'ui_json' | 'entity_model' | 'textures_ui' | 'other'
    triage_level TEXT NOT NULL,       -- 'must_localize' | 'review_needed' | 'skip_suggested'
    triage_score REAL NOT NULL DEFAULT 0.0,
    triage_reason TEXT NOT NULL DEFAULT '',
    user_decision TEXT NOT NULL DEFAULT 'auto',  -- 'auto' | 'include' | 'skip'
    uv_slices_json TEXT NOT NULL DEFAULT '[]',
    manual_uv_json TEXT NOT NULL DEFAULT '[]',
    backdrop_texture_id TEXT,
    active_version_id TEXT,
    updated_at REAL NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS texture_versions (
    id TEXT PRIMARY KEY,
    texture_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    version_num INTEGER NOT NULL,
    mode TEXT NOT NULL,               -- 'initial' | 'refine' | 'manual_script' | 'pixel_edit' | 'rollback'
    prompt_summary TEXT NOT NULL DEFAULT '',
    annotations_json TEXT NOT NULL DEFAULT '[]',
    script_path TEXT NOT NULL,
    output_png_path TEXT NOT NULL,
    diff_png_path TEXT NOT NULL DEFAULT '',
    stdout_log TEXT NOT NULL DEFAULT '',
    audit_issues_json TEXT NOT NULL DEFAULT '[]',
    created_at REAL NOT NULL,
    FOREIGN KEY (texture_id) REFERENCES texture_items(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS texture_chat_messages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    texture_id TEXT NOT NULL,
    role TEXT NOT NULL,               -- 'user' | 'assistant'
    mode TEXT NOT NULL,               -- 'generate' | 'refine'
    text TEXT NOT NULL DEFAULT '',
    annotations_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'done',
    elapsed_sec REAL,
    thinking TEXT NOT NULL DEFAULT '',
    stdout TEXT NOT NULL DEFAULT '',
    stderr TEXT NOT NULL DEFAULT '',
    retried INTEGER NOT NULL DEFAULT 0,
    version_num INTEGER,
    version_id TEXT,
    changed_pixels INTEGER,
    audit_issues_json TEXT NOT NULL DEFAULT '[]',
    created_at REAL NOT NULL,
    FOREIGN KEY (texture_id) REFERENCES texture_items(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_tex
    ON texture_chat_messages (project_id, texture_id, created_at);

CREATE TABLE IF NOT EXISTS community_skills (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '匿名作者',
    tags TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    owner_id TEXT NOT NULL DEFAULT '',
    downloads INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS community_skill_ratings (
    skill_id TEXT NOT NULL,
    rater_id TEXT NOT NULL,
    score INTEGER NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (skill_id, rater_id),
    FOREIGN KEY (skill_id) REFERENCES community_skills(id) ON DELETE CASCADE
);
"""


def init_db() -> None:
    ensure_dirs()
    with get_conn() as conn:
        conn.executescript(SCHEMA_SQL)
        # Lightweight migrations for existing databases
        tex_cols = {r["name"] for r in conn.execute("PRAGMA table_info(texture_items)").fetchall()}
        if "backdrop_texture_id" not in tex_cols:
            conn.execute("ALTER TABLE texture_items ADD COLUMN backdrop_texture_id TEXT")
        prof_cols = {r["name"] for r in conn.execute("PRAGMA table_info(api_profiles)").fetchall()}
        if "owner_id" not in prof_cols:
            conn.execute("ALTER TABLE api_profiles ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''")
        proj_cols = {r["name"] for r in conn.execute("PRAGMA table_info(projects)").fetchall()}
        if "owner_id" not in proj_cols:
            conn.execute("ALTER TABLE projects ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''")


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def now_ts() -> float:
    return time.time()


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return dict(row)


def parse_json_col(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default
