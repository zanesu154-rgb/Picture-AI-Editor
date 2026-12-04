# SKILL: mcbe-guidebook-localization (Core, always on)

Generic core rules for localizing ANY MCBE guidebook / UI texture PNG into crisp 1-bit Simplified Chinese.
Specialized SKILLs (dense small text / low-alpha text / sliced UI regions) may add stricter rules; when they apply, they override this core.

## 1. Analyze Before Drawing (mandatory)

At the top of the script, analyze `orig_arr` using `sample_text_style(orig_arr, approx_box)` on every English text block and print a short report:
* `tight_box`: exact `(x0, y0, x1, y1)` snapped to actual English text pixels (`text_pixel_count` MUST be `> 0`; if `0`, your approximate coordinates missed the text — fix them!).
* `fg_rgba`: exact sampled foreground color & alpha (never guess black `#000000` when the original text is brown/terracotta/gold!).
* Measured glyph height (without shadow), line count, line pitch, and shadow color + offset **only if a shadow is actually present**.
* Background type of each block: `transparent` / `flat` / `textured` (parchment, gradient, pattern).

Never hardcode colors or coordinates from another pack. Sample everything from `orig_arr`.

## 2. Font Size Mapping

Pick the Chinese font by the measured English glyph height:

| English glyph height | Chinese font |
|---|---|
| 5–6 px | `8px` |
| 7–9 px | `10px` |
| 10–13 px | `12px` |
| 14+ px | `16` / `20` / `24` (closest) from `load_fusion_fonts()` |

Fusion pixel fonts have top bearing; locate the real glyph top with a test render (`font.getbbox`) and align the visible Chinese glyph top to the original `actual_y0` (`find_actual_y0` or `tight_box[1]`). Chinese may extend at most 1px above/below the original line box.

## 3. Style Fidelity

* 1-bit only (`fontmode = "1"`, no anti-aliasing).
* Use the exact `fg_rgba` sampled by `sample_text_style`; highlights map 1-to-1 to the originally highlighted words — never invent new highlights.
* Shadow: replicate color and offset exactly when present; `shadow=None` when absent. Never invent shadows.
* Gradient text only if the original uses a gradient (`draw_bl_gradient` with sampled top/bottom colors).
* Same alignment as original (left / center / right) using the original block's x0 / center / x1.

## 4. Background Restoration

Wipe only the English glyph area (`tight_box` + 1–2px margin):
* First verify from the attached **Coordinate Reference Grid** (note: `0,0` is the bright yellow frame corner, NOT the dark ruler margin!) and `sample_text_style(orig_arr, box)["text_pixel_count"] > 0` that every wipe box actually covers the target English text pixels.
* `transparent` → `restore_background(out_arr, orig_arr, wipe_box, mode="transparent")`.
* `flat` or `textured` (parchment / wood / paper) → **always prefer `restore_background(out_arr, orig_arr, wipe_box, mode="inpaint")`**, which automatically fills from the clean 2px border ring around `wipe_box`. Avoid guessing a distant `sample_box` with `mode="tile"`, which risks pasting sprites/icons onto the text!

## 5. Protection

* Before wiping, copy every non-text element (icons, item sprites, illustrations, bullets, dividers, frames, borders, recipe grids, numbers that stay numeric) and paste them back verbatim after rendering.
* Never use connected-component filtering to decide what is an icon; use explicit rectangles.
* Leave stylized artistic logos / title art untouched unless the user explicitly asks to redraw them.

## 6. Layout

* Never merge separate original blocks; each Chinese block stays inside its original block region (plus at most the free space up to the next element).
* Line height for wrapped Chinese: font size + 1 (8→9, 10→11, 12→13) unless the original pitch is larger.
* Overflow handling order: (1) shorter, natural translation; (2) wrap within the block; (3) step down one font size; never let text exceed the block or texture bounds or collide with a neighboring block.
* Translate using the provided glossary first for consistency. Keep numbers, units and proper nouns consistent with it.
* Never start a line with `，。、：；！？）》」】`; drop a trailing `。` if it causes an orphan line.

## 7. Self-Check (print at the end of the script)

* Output size == input size.
* Changed-pixel count per block (`> 0` for every translated block, otherwise WARN).
* Overflow WARN for any rendered line wider than its block width or extending past its block bottom.
* Overlap WARN if any two rendered Chinese block rects intersect.
* Text alpha of rendered Chinese vs. original (must match).