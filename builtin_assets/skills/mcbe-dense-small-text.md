# SKILL: mcbe-dense-small-text (Specialized)

## Activation Check
Apply this SKILL ONLY if at least one is true (otherwise ignore it entirely):
* The request lists `dense_small_text` under detected texture traits.
* English glyph height ≤ 6px, OR line pitch ≤ 9px, OR a block contains ≥ 4 tightly packed lines / table-like rows.

## Rules
1. Font: use the `8px` preset for body text (never upscale to 10px). Titles may use 10px only if the original title is ≥ 7px tall.
2. Line pitch: reuse the original pitch exactly when ≥ 9px; if the original pitch is 7–8px, use 9px and reduce line count instead of overlapping.
3. Chinese is wider per glyph — fit by meaning, not by character count:
   * Prefer concise terms (e.g. `攻击力` → `攻击`, `耐久度` → `耐久`, `冷却时间` → `冷却`) when space is tight; keep glossary terms for proper nouns.
   * Table/stat rows: translate only the label; keep values, numbers and units in their original pixel positions.
4. Per-line fit check: for every line compute `text_width(line, font)` and assert it is ≤ the original line's available width; if not, shorten the translation before considering wrapping.
5. Wiping must be per-line tight boxes (glyph bbox + shadow + 1px) — never wipe a whole dense region with one rectangle, so adjacent lines, icons and separators survive.
6. Keep ≥ 1px vertical gap between consecutive Chinese lines and between text and neighboring sprites; print a WARN if any gap is 0.
7. Readability: avoid characters that become unreadable blobs at 8px when a simpler synonym exists.
