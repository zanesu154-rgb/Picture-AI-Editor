"""MCBE .lang file parser with bilingual EN<->ZH pairing and category tagging."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

_FMT_CODE_RE = re.compile(r"§[0-9a-zA-Z]")


@dataclass
class LangEntry:
    key: str
    zh: str
    en: str = ""
    category: str = "other"

    def to_dict(self) -> dict[str, str]:
        return {
            "key": self.key,
            "zh": self.zh,
            "en": self.en,
            "category": self.category,
        }


def strip_mc_formatting(text: str) -> str:
    return _FMT_CODE_RE.sub("", text or "")


def classify_lang_key(key: str) -> str:
    low = key.lower()
    if low.startswith("entity."):
        return "entity"
    if low.startswith("item."):
        return "item"
    if low.startswith("tile.") or low.startswith("block."):
        return "block"
    if low.startswith("biome."):
        return "biome"
    if low.startswith("enchantment.") or low.startswith("effect.") or low.startswith("potion."):
        return "effect"
    if any(k in low for k in ("guide", "book", "wiki", "ui.", "menu", "screen", "title", "tip", "page")):
        return "ui"
    return "other"


def parse_lang_text(text: str) -> dict[str, str]:
    """Parse MCBE .lang text into key -> value mapping."""
    if text.startswith("\ufeff"):
        text = text[1:]
    entries: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("##") or line.startswith("#"):
            continue
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        # Strip inline ## comments used by MCBE .lang files
        if "##" in val:
            val = val.split("##", 1)[0]
        val = val.rstrip("\t ")
        if key:
            entries[key] = val
    return entries


def scan_lang_files(root_dir: Path) -> list[LangEntry]:
    """Scan texts/zh_CN.lang and texts/en_US.lang across all packs in root_dir."""
    zh_map: dict[str, str] = {}
    en_map: dict[str, str] = {}

    for lang_file in sorted(root_dir.rglob("*.lang")):
        name = lang_file.name.lower()
        try:
            content = lang_file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        parsed = parse_lang_text(content)
        if name in ("zh_cn.lang", "zh_tw.lang"):
            # zh_cn takes precedence over zh_tw
            if name == "zh_cn.lang":
                zh_map.update(parsed)
            else:
                for k, v in parsed.items():
                    zh_map.setdefault(k, v)
        elif name in ("en_us.lang", "en_gb.lang"):
            if name == "en_us.lang":
                en_map.update(parsed)
            else:
                for k, v in parsed.items():
                    en_map.setdefault(k, v)

    all_keys = list(zh_map.keys()) + [k for k in en_map.keys() if k not in zh_map]
    results: list[LangEntry] = []
    for k in all_keys:
        zh = zh_map.get(k, "")
        en = en_map.get(k, "")
        if not zh and not en:
            continue
        results.append(
            LangEntry(
                key=k,
                zh=zh,
                en=en,
                category=classify_lang_key(k),
            )
        )
    return results
