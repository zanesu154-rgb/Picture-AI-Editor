## name: mcbe-guidebook-localization
description: Localize Minecraft Bedrock Edition (MCBE) guidebook and UI texture PNGs into Simplified Chinese with pixel-accurate typography, colors, spacing, UV alignment, and icon preservation. Use whenever the user asks to translate, localize, redraw, or fix MCBE guidebook textures, in-game manual PNGs, pixel-font UI images, or addon documentation spritesheets.

# MCBE Guidebook Texture Localization

Localize Minecraft Bedrock Edition guidebook and UI texture spritesheets into crisp Simplified Chinese while preserving every icon, stat number, and JSON UI UV crop boundary.

## When to Use

* Localizing or redrawing MCBE guidebook PNG sheets (lists, categories, common headers, spells, wands, structures, mobs, items, main/crafting UI).

* Fixing pixel alignment, shadow direction, highlight colors, line spacing, UV clipping, or icon remnants in localized pixel-art UI textures.

## Core Pixel & Font Rules

1. **1-Bit Crisp Rendering**: Always use PIL `draw.fontmode = "1"` with zero anti-aliasing.

2. **Font Selection**:

   * **Body & Stat Labels**: 10px proportional pixel font (`fusion-pixel-10px-proportional-zh_hans.ttf`).

   * **Titles & Section Headers**: 12px monospaced pixel font (`fusion-pixel-12px-monospaced-zh_hans.ttf`).

3. **8px English to 10px Chinese Vertical Alignment**:

   * Original 8px English + shadow is 8px tall; 10px Chinese + shadow is 10px tall, so it must extend 1px above and 1px below the 8px English bounds.

   * Because `fusion-pixel-10px` has a 2px top bearing, draw at `cy = actual_y0 - 3` (glyph top at `actual_y0 - 1`, bottom shadow at `actual_y0 + 8`).

   * Align 12px titles directly to the original 12px title top `ty = orig_ty`.

4. **Text Shadow (Strictly Match Original — NEVER Invent Shadows)**:

   * **Always inspect the original English text pixels first!** Many guidebooks (e.g., parchment/paper pages, dark-ink books, clean UI sheets) have **NO text shadow at all**.

   * **If the original English text has NO shadow**, you **MUST** render flat text with `shadow=None` (`draw_bl(..., shadow=None)` / `draw_wrapped(..., shadow=None)`). NEVER add a drop shadow when the original text is shadowless.

   * **Only when the original English text visibly has a shadow**, replicate its exact shadow color and pixel offset (e.g., AdventureCraft-style sheets use bottom-left `(-1, +1)` with `#000000` on list pages or `#3C1E2F` on content pages; other packs may use bottom-right `(+1, +1)` or another dark tint).

## Color System

Always sample and match the exact foreground text, highlight, and (if present) shadow colors directly from the original image (`orig_arr`). The palette below is a reference for AdventureCraft-style dark-UI guidebooks; for parchment or custom-themed packs, use the actual colors sampled from `orig_arr` instead of hardcoding these values.

### Body Text (Solid Colors, No Gradient)

Match highlights strictly 1-to-1 to the original English words. Never highlight unhighlighted prose (such as mob names at the start of sentences when the English is orange).

* **Default Prose**: `#E37840` (`227, 120, 64`)

* **Standard Highlights** (items, mobs, biomes, numbers, `是`/`否`, `低`/`差`/`良`/`优`/`极佳`, `/ 片`, repair materials): `#FFEB9F` (`255, 235, 159`)

* **Action Prompts** (`使用`, `交互`, `攻击`, `潜行 + 交互`, `跳跃条`, `冰块`): `#639BFF` (`99, 155, 255`)

* **Arcane Terms** (`奥术锚点`, `奥术罗盘`): `#FF67E8` (`255, 103, 232`)

* **Retention Catalysts** (`滞留催化剂`): `#B192FF` (`177, 146, 255`)

* **Poison / Nature / URLs** (`致命剧毒`, `效果时长`, emails/links): `#5DA83A` (`93, 168, 58`)

* **Hostility & Damage**: `敌对` `#C7625A` (`199, 98, 90`), `被动` `#58A178` (`88, 161, 120`), `中立` `#FFEB9F`, `TNT` / `伤害` `#FF5555`.

### 2-Tone Vertical Gradients (Only When Original Text Uses a Gradient)

* **12px Titles & Headers**: `#FFFACF` (top) to `#FFEB9F` (bottom).

* **Spell Units** (`秒`, `格`, `格击退距离`): `#E37840` (top) to `#CD5E46` (bottom).

* **Element Schools**: Fire (`#FFBDA8` to `#FE9D7D`), Ice (`#C6EFFF` to `#86DBFC`), Earth (`#F7C376` to `#DCA85B`), Nature (`#E9FFBE` to `#C9E19B`), Arcane (`#FDF1FF` to `#E1BFE6`), Curse (`#FFB4BC` to `#F9919C`).

## Layout, Spacing & UV Alignment

1. **Uniform Line Spacing**: Use `lh = 11` for all 10px wrapped Chinese lines.

2. **Strict UV Block Separation**: Never merge separate original English blocks (especially `Info & Usage` vs `How to obtain`, or paragraphs separated by 5px or more blank rows). Always snap every block's `y0` to `actual_y0` in the original image so text never falls outside the JSON UI UV crop window.

3. **Max Line Width**: Cap prose width at `195px` inside 224px guidebook columns (or `208px` on full-width UI pages) to prevent right-edge clipping by UI frames.

4. **Header & Title Alignment**:

   * Left-align `信息与用法` and `获取方式` at the original English `x0`.

   * Center content page titles to the original English content center (`x = 95` in 190px content width; `x = 55.5` and `x = 135.5` on navigation `background.png`).

5. **Punctuation & Context**:

   * Never start a line with punctuation (`，。、：；！？）》」】`). Omit trailing `。` at paragraph ends when it prevents orphan wrapping.

   * Use `交互` for interacting with blocks, entities, or menus, and `使用` for activating held items or tools.

## Icon, Sprite & Edge-Pixel Protection

1. **Never Rely on Connected-Component Filtering for Icon Columns**: It erases detached 1-4px sparkles and misses English letters touching adjacent columns.

2. **Column Wiping & Verbatim Restoration**:

   * Wipe text columns (`0:224`, `256:480`) cleanly, then copy icon columns (`224:256`, `480:512`) and any bottom/grid UI regions verbatim from `orig_arr`.

   * Remove isolated `#3C1E2F` shadow pixels at `x = 255` left by right-column English text where `x = 254` and `(x = 255, y - 1)` are transparent.

3. **Stat Rows (`HP/ATK`, `Durability`, `Food Quality`)**:

   * Restore `orig_arr[hy - 1 : hy + 9, x_keep:x_end]` only. Do not include `hy - 4 .. hy - 2`, which catches descender shadows (`p`, `y`, `g`, `f`) from English titles above.

   * Wipe only the exact English word cells (`Hostile`/`Neutral`/`Passive`, `Low`/`Poor`/`Good`/`Great`/`Excellent`, `/ Slice`, `Yes`/`No`, material names). Shift `敌对` and `被动` right by `1px`.

4. **Inline Icons & Bullet Dots**:

   * Extract inline `10x10` item sprites and `4x4` square bullet dots (`•`) from `orig_arr` before wiping.

   * Reserve `12px` width for inline sprites and composite them aligned vertically with the 10px text; align preserved `•` dots to `y0 + 2`.

5. **Spell Units**: Align the bottom of the unit shadow to the bottom of the number shadow, and clear any 1px vertical shadow column between the number and unit.

## Verification Checklist

* Run an automated check against `orig_arr` to verify zero `spec_y0 != actual_y0` shifts and zero merged paragraphs (gaps >= 5px).

* Visually inspect contact sheets before packaging, and use versioned ZIP filenames to avoid download caching.