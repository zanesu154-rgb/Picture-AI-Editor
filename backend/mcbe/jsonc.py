"""Tolerant JSONC parser ported from easy-see-jsonUI/src/core.js.

Handles UTF-8 BOM, // line comments, /* */ block comments, and trailing commas
while preserving string literals and accurate line/column error locations.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

_COMMENT_OR_STRING_RE = re.compile(
    r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/'
)
_TRAILING_COMMA_OR_STRING_RE = re.compile(
    r'"(?:\\.|[^"\\])*"|,(\s*[}\]])'
)


@dataclass
class JsoncResult:
    data: Any = None
    error: str | None = None


def strip_jsonc(text: str) -> str:
    """Strip BOM, comments, and trailing commas while preserving line offsets."""
    if text.startswith("\ufeff"):
        text = " " + text[1:]

    def _replace_comment(match: re.Match[str]) -> str:
        s = match.group(0)
        if s.startswith("/"):
            return re.sub(r"[^\r\n]", " ", s)
        return s

    cleaned = _COMMENT_OR_STRING_RE.sub(_replace_comment, text)

    def _replace_trailing_comma(match: re.Match[str]) -> str:
        end = match.group(1)
        if end is not None:
            return " " + end
        return match.group(0)

    cleaned = _TRAILING_COMMA_OR_STRING_RE.sub(_replace_trailing_comma, cleaned)
    return cleaned


def parse_jsonc(text: str) -> JsoncResult:
    """Parse JSONC text into Python data or return a formatted line/col error."""
    cleaned = strip_jsonc(text)
    try:
        return JsoncResult(data=json.loads(cleaned))
    except json.JSONDecodeError as exc:
        return JsoncResult(
            data=None,
            error=f"第 {exc.lineno} 行，第 {exc.colno} 列：{exc.msg}",
        )
