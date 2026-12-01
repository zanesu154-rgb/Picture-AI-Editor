# SKILL: mcbe-sliced-ui-regions (Specialized)

## Activation Check
Apply this SKILL ONLY if at least one is true (otherwise ignore it entirely):
* The request lists `uv_sliced` or `nineslice` under detected texture traits.
* The UV slice constraint JSON in the request is non-empty, or any slice has `nineslice_size`.

## A. UV Crop Slices (`uv` + `uv_size`)
The game only shows the pixels inside each slice rectangle; anything outside is cut off or appears in a different panel.
1. Build a list of slice rects `(x, y, x + w, y + h)` at the top of the script and map every English block to the slice that contains it.
2. Every Chinese block must lie fully inside its slice rect with ≥ 1px padding (keep the original padding if larger). Never cross into a neighboring slice, even if it looks empty.
3. Size the max line width and max line count from the slice rect, not from the visual whitespace.
4. Wiping and background restoration must also stay inside the slice rect.
5. Slices may overlap or be reused by several controls: if a rect is shared, its text must still fit the smallest usage.

## B. Nine-Slice (`nineslice_size`)
`nineslice_size = [left, top, right, bottom]` (or one int for all sides). Corners are drawn 1:1; edges and the center are STRETCHED or tiled in game.
1. Compute the safe zones: the four corners keep their pixels; the center `(left, top, W - right, H - bottom)` and edges are stretched.
2. Text in a stretched region will be distorted in game. Keep Chinese only in the same region type as the original text, and never move text across a nine-slice boundary line.
3. If the original text sits inside the stretched center (rare, usually a mistake in the pack), translate in place without changing its extent and print `WARN: text in stretched nineslice region`.
4. Never alter border/corner pixels; restore them verbatim from `orig_arr` after rendering.

## Self-Check
Print, per slice: slice rect, Chinese bbox, and `OK` / `WARN: overflow by Npx`. Any WARN means shorten the translation or step down the font size before finishing.
