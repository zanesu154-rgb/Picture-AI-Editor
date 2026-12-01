# SKILL: mcbe-low-alpha-text (Specialized)

## Activation Check
Apply this SKILL ONLY if at least one is true (otherwise ignore it entirely):
* The request lists `low_alpha_text` under detected texture traits.
* The original text pixels have alpha clearly below 255 (e.g. 40–200). Such textures look faint/dark in an image viewer because the game engine brightens or tints them at runtime (`color`, `alpha`, or material multiply in JSON UI).

## Rules
1. Do NOT "fix" the faintness. The in-game look depends on the original alpha; raising it to 255 makes the text glow/overexposed in game.
2. Measure first: collect alpha values of the original text pixels per block (exclude fully transparent background); print the histogram and pick the dominant value(s) `text_alpha` (and `shadow_alpha` if a shadow exists).
3. Render with the exact sampled RGBA: `fill=(r, g, b, text_alpha)`, `shadow=(sr, sg, sb, shadow_alpha)`. `ImageDraw.text` writes RGBA directly (no blending), so the output keeps that alpha. Never alpha-composite Chinese over the background with `Image.alpha_composite` (it would change alpha).
4. If the original text uses several alpha levels (e.g. 1px outline at lower alpha), reproduce the same levels in the same roles; never add new alpha levels.
5. Clear old glyphs to the true background: transparent background → RGBA `(0,0,0,0)`; semi-transparent backing plate → copy the plate's own RGBA (`mode="median"` / `"tile"` sampled from the plate), keeping its alpha untouched.
6. Never modify alpha outside the wiped text boxes.
7. Self-check: print `orig_text_alpha` vs `new_text_alpha` (dominant values) per block and WARN if they differ, or if any new text pixel has alpha 255 while the original had none.
