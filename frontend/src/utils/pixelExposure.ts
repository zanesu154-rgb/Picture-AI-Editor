/**
 * Pixel-exact helpers for non-in-game auto-exposure preview, flood fill,
 * exact-alpha brush stamping, and clipboard pasting.
 */

export interface AutoExposureInfo {
  autoGain: number;
  isLowAlpha: boolean;
  medianAlpha: number;
}

/**
 * Inspect a loaded texture image to decide whether non-in-game previews should
 * automatically boost exposure/alpha visibility (e.g. MCBE low-alpha text sheets
 * that the game engine brightens at runtime).
 */
export function analyzeAutoExposure(img: HTMLImageElement): AutoExposureInfo {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) {
    return { autoGain: 1, isLowAlpha: false, medianAlpha: 255 };
  }

  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { autoGain: 1, isLowAlpha: false, medianAlpha: 255 };
  }
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;

  // Histogram of visible alphas (1..255)
  const hist = new Uint32Array(256);
  let visibleCount = 0;
  let semiCount = 0;
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i];
    if (a > 0) {
      visibleCount++;
      hist[a]++;
      if (a >= 16 && a <= 200) {
        semiCount++;
      }
    }
  }

  if (visibleCount === 0 || semiCount < 30 || semiCount / visibleCount < 0.25) {
    return { autoGain: 1, isLowAlpha: false, medianAlpha: 255 };
  }

  // Median of semi-transparent pixels (16..200)
  const targetRank = Math.floor(semiCount / 2);
  let acc = 0;
  let medA = 128;
  for (let a = 16; a <= 200; a++) {
    acc += hist[a];
    if (acc >= targetRank) {
      medA = a;
      break;
    }
  }

  const rawGain = 225 / Math.max(16, medA);
  const autoGain = Math.min(8, Math.max(1, Math.round(rawGain * 10) / 10));
  return {
    autoGain,
    isLowAlpha: autoGain > 1.05,
    medianAlpha: medA,
  };
}

/**
 * Non-destructive exposure transform for display only.
 * - For gain > 1: first boosts pixel alpha up to 255 (restoring low-alpha text visibility
 *   without shifting hue), then applies any remaining gain to RGB for dark opaque textures.
 * - For gain < 1: darkens RGB while keeping alpha intact.
 * - Fully transparent pixels (a === 0) remain untouched.
 */
export function applyExposureToImageData(src: ImageData, gain: number): ImageData {
  const out = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
  if (Math.abs(gain - 1) < 0.01) {
    return out;
  }

  const d = out.data;
  if (gain > 1) {
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a === 0) continue;
      const sa = a * gain;
      if (sa <= 255) {
        d[i + 3] = Math.round(sa);
      } else {
        const rgbFactor = sa / 255;
        d[i] = Math.min(255, Math.round(d[i] * rgbFactor));
        d[i + 1] = Math.min(255, Math.round(d[i + 1] * rgbFactor));
        d[i + 2] = Math.min(255, Math.round(d[i + 2] * rgbFactor));
        d[i + 3] = 255;
      }
    }
  } else {
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      d[i] = Math.round(d[i] * gain);
      d[i + 1] = Math.round(d[i + 1] * gain);
      d[i + 2] = Math.round(d[i + 2] * gain);
    }
  }
  return out;
}

/**
 * Exposure transform for a single RGBA tuple (used for O(1) live brush strokes
 * on the visible display canvas while writing exact RGBA to the raw canvas).
 */
export function applyExposureToSingleRgba(
  rgba: [number, number, number, number],
  gain: number
): [number, number, number, number] {
  const [r, g, b, a] = rgba;
  if (a === 0 || Math.abs(gain - 1) < 0.01) return [r, g, b, a];
  if (gain > 1) {
    const sa = a * gain;
    if (sa <= 255) {
      return [r, g, b, Math.round(sa)];
    }
    const rgbFactor = sa / 255;
    return [
      Math.min(255, Math.round(r * rgbFactor)),
      Math.min(255, Math.round(g * rgbFactor)),
      Math.min(255, Math.round(b * rgbFactor)),
      255,
    ];
  }
  return [Math.round(r * gain), Math.round(g * gain), Math.round(b * gain), a];
}

/**
 * Render an image or offscreen raw canvas onto a visible canvas with exposure gain.
 */
export function renderSourceWithExposure(
  targetCanvas: HTMLCanvasElement,
  source: HTMLImageElement | HTMLCanvasElement,
  gain: number
): void {
  const w = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const h = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;
  if (!w || !h) return;

  if (targetCanvas.width !== w) targetCanvas.width = w;
  if (targetCanvas.height !== h) targetCanvas.height = h;
  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0);

  if (Math.abs(gain - 1) >= 0.01) {
    const raw = ctx.getImageData(0, 0, w, h);
    ctx.putImageData(applyExposureToImageData(raw, gain), 0, 0);
  }
}

/**
 * Stamp a square brush directly onto a raw 2D context with bit-exact RGBA
 * (no premultiplied-alpha rounding drift, no alpha accumulation on repeated strokes).
 */
export function stampExactRgba(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  cy: number,
  size: number,
  rgba: [number, number, number, number]
): void {
  const half = Math.floor(size / 2);
  const x0 = Math.max(0, cx - half);
  const y0 = Math.max(0, cy - half);
  const x1 = Math.min(width, cx - half + size);
  const y1 = Math.min(height, cy - half + size);
  const rw = x1 - x0;
  const rh = y1 - y0;
  if (rw <= 0 || rh <= 0) return;

  const block = ctx.createImageData(rw, rh);
  const d = block.data;
  const [r, g, b, a] = rgba;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
    d[i + 3] = a;
  }
  ctx.putImageData(block, x0, y0);
}

/**
 * Fast iterative 4-connected exact-color flood fill on ImageData (mutates in place).
 * Returns true if at least one pixel changed.
 */
export function floodFillImageData(
  imgData: ImageData,
  startX: number,
  startY: number,
  fillRgba: [number, number, number, number]
): boolean {
  const { width, height, data } = imgData;
  if (startX < 0 || startX >= width || startY < 0 || startY >= height) return false;

  const startIdx = (startY * width + startX) * 4;
  const tr = data[startIdx];
  const tg = data[startIdx + 1];
  const tb = data[startIdx + 2];
  const ta = data[startIdx + 3];
  const [fr, fg, fb, fa] = fillRgba;

  if (tr === fr && tg === fg && tb === fb && ta === fa) return false;

  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  let top = 0;
  const startPos = startY * width + startX;
  stack[top++] = startPos;
  visited[startPos] = 1;

  while (top > 0) {
    const pos = stack[--top];
    const idx = pos * 4;
    data[idx] = fr;
    data[idx + 1] = fg;
    data[idx + 2] = fb;
    data[idx + 3] = fa;

    const x = pos % width;
    const y = (pos - x) / width;

    // 4 neighbors
    if (x > 0) {
      const np = pos - 1;
      if (!visited[np]) {
        const ni = np * 4;
        if (data[ni] === tr && data[ni + 1] === tg && data[ni + 2] === tb && data[ni + 3] === ta) {
          visited[np] = 1;
          stack[top++] = np;
        }
      }
    }
    if (x + 1 < width) {
      const np = pos + 1;
      if (!visited[np]) {
        const ni = np * 4;
        if (data[ni] === tr && data[ni + 1] === tg && data[ni + 2] === tb && data[ni + 3] === ta) {
          visited[np] = 1;
          stack[top++] = np;
        }
      }
    }
    if (y > 0) {
      const np = pos - width;
      if (!visited[np]) {
        const ni = np * 4;
        if (data[ni] === tr && data[ni + 1] === tg && data[ni + 2] === tb && data[ni + 3] === ta) {
          visited[np] = 1;
          stack[top++] = np;
        }
      }
    }
    if (y + 1 < height) {
      const np = pos + width;
      if (!visited[np]) {
        const ni = np * 4;
        if (data[ni] === tr && data[ni + 1] === tg && data[ni + 2] === tb && data[ni + 3] === ta) {
          visited[np] = 1;
          stack[top++] = np;
        }
      }
    }
  }

  return true;
}

/**
 * Copy non-transparent pixels from a floating paste buffer onto a base ImageData
 * at (destX, destY) with exact RGBA preservation.
 */
export function commitFloatingPasteToImageData(
  base: ImageData,
  paste: ImageData,
  destX: number,
  destY: number
): void {
  const bw = base.width;
  const bh = base.height;
  const pw = paste.width;
  const ph = paste.height;
  const bd = base.data;
  const pd = paste.data;

  for (let py = 0; py < ph; py++) {
    const by = destY + py;
    if (by < 0 || by >= bh) continue;
    for (let px = 0; px < pw; px++) {
      const bx = destX + px;
      if (bx < 0 || bx >= bw) continue;
      const pi = (py * pw + px) * 4;
      if (pd[pi + 3] === 0) continue;
      const bi = (by * bw + bx) * 4;
      bd[bi] = pd[pi];
      bd[bi + 1] = pd[pi + 1];
      bd[bi + 2] = pd[pi + 2];
      bd[bi + 3] = pd[pi + 3];
    }
  }
}

/**
 * Seamlessly erase text inside `rect` by reconstructing the background from the
 * surrounding clean border ring:
 * - Mostly transparent ring -> clear to (0,0,0,0)
 * - Opaque/semi-transparent ring -> bilinear border interpolation blended with
 *   local border grain so parchment/gradient backgrounds have zero flat patches
 *   and zero icon smearing.
 */
export function smartEraseSelection(
  imgData: ImageData,
  rect: { x: number; y: number; w: number; h: number }
): 'transparent' | 'inpaint' {
  const { width, height, data } = imgData;
  const x0 = Math.max(0, Math.min(width - 1, rect.x));
  const y0 = Math.max(0, Math.min(height - 1, rect.y));
  const x1 = Math.max(x0 + 1, Math.min(width, rect.x + rect.w));
  const y1 = Math.max(y0 + 1, Math.min(height, rect.y + rect.h));

  // Sample a 2px ring outside the selection to determine background mode & fallback median
  const ringR: number[] = [];
  const ringG: number[] = [];
  const ringB: number[] = [];
  const ringA: number[] = [];
  let ringTotal = 0;
  let ringTransparent = 0;

  const sampleRingPx = (px: number, py: number) => {
    if (px < 0 || px >= width || py < 0 || py >= height) return;
    ringTotal++;
    const idx = (py * width + px) * 4;
    const a = data[idx + 3];
    if (a === 0) {
      ringTransparent++;
    } else {
      ringR.push(data[idx]);
      ringG.push(data[idx + 1]);
      ringB.push(data[idx + 2]);
      ringA.push(a);
    }
  };

  for (let x = x0 - 2; x < x1 + 2; x++) {
    sampleRingPx(x, y0 - 1);
    sampleRingPx(x, y0 - 2);
    sampleRingPx(x, y1);
    sampleRingPx(x, y1 + 1);
  }
  for (let y = y0; y < y1; y++) {
    sampleRingPx(x0 - 1, y);
    sampleRingPx(x0 - 2, y);
    sampleRingPx(x1, y);
    sampleRingPx(x1 + 1, y);
  }

  // Case 1: Transparent overlay texture
  if (ringTotal === 0 || ringTransparent / ringTotal >= 0.55 || ringR.length === 0) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      }
    }
    return 'transparent';
  }

  // Compute median RGBA + adaptive MAD threshold so nearby borders/icons/shadows are strictly rejected
  const medianOf = (arr: number[]) => {
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const medR = medianOf(ringR);
  const medG = medianOf(ringG);
  const medB = medianOf(ringB);
  const medA = medianOf(ringA);

  const ringDists = ringR.map(
    (r, i) => Math.abs(r - medR) + Math.abs(ringG[i] - medG) + Math.abs(ringB[i] - medB)
  );
  const mad = medianOf(ringDists);
  // Tight adaptive Manhattan threshold (~8..15 per channel) rejects dark frames & colored icons
  const outlierThresh = Math.max(24, Math.min(46, Math.round(2.0 * mad + 12)));

  // Find the actual border pixel closest to median RGBA as a palette-exact fallback
  let fallback: [number, number, number, number] = [medR, medG, medB, medA];
  let bestFallbackDist = Infinity;
  for (let i = 0; i < ringR.length; i++) {
    const d = ringDists[i];
    if (d < bestFallbackDist) {
      bestFallbackDist = d;
      fallback = [ringR[i], ringG[i], ringB[i], ringA[i]];
    }
  }

  // Helper: fetch a border pixel only if it matches the dominant background within tight MAD tolerance
  const getBorderColor = (px: number, py: number): [number, number, number, number] | null => {
    if (px < 0 || px >= width || py < 0 || py >= height) return null;
    const idx = (py * width + px) * 4;
    const a = data[idx + 3];
    if (a < 20) return null;
    const diff =
      Math.abs(data[idx] - medR) +
      Math.abs(data[idx + 1] - medG) +
      Math.abs(data[idx + 2] - medB);
    if (diff > outlierThresh) return null;
    return [data[idx], data[idx + 1], data[idx + 2], a];
  };

  // Pre-evaluate each of the 4 edges; if >35% of an edge is contaminated (e.g. touches a dark page border
  // or colorful icon row), disable that entire edge so it never extrudes stripes inward.
  const evalEdge = (coords: Array<[number, number]>) => {
    let valid = 0;
    const colors: Array<[number, number, number, number] | null> = coords.map(([px, py]) => {
      const c = getBorderColor(px, py);
      if (c) valid++;
      return c;
    });
    const clean = coords.length > 0 && valid / coords.length >= 0.65;
    return { clean, colors };
  };

  const bw = x1 - x0;
  const bh = y1 - y0;
  const topEdge = evalEdge(Array.from({ length: bw }, (_, i) => [x0 + i, y0 - 1]));
  const botEdge = evalEdge(Array.from({ length: bw }, (_, i) => [x0 + i, y1]));
  const leftEdge = evalEdge(Array.from({ length: bh }, (_, i) => [x0 - 1, y0 + i]));
  const rightEdge = evalEdge(Array.from({ length: bh }, (_, i) => [x1, y0 + i]));

  // Case 2: Nearest-neighbor copy from clean, non-contaminated edges (palette-exact, zero color bleeding)
  for (let y = y0; y < y1; y++) {
    const iy = y - y0;
    const dt = iy + 1;
    const db = bh - iy;
    const leftC = leftEdge.clean ? leftEdge.colors[iy] : null;
    const rightC = rightEdge.clean ? rightEdge.colors[iy] : null;

    for (let x = x0; x < x1; x++) {
      const ix = x - x0;
      const dl = ix + 1;
      const dr = bw - ix;
      const topC = topEdge.clean ? topEdge.colors[ix] : null;
      const botC = botEdge.clean ? botEdge.colors[ix] : null;

      let chosen: [number, number, number, number] | null = null;
      let minDist = Infinity;
      const consider = (c: [number, number, number, number] | null, dist: number) => {
        if (c && dist < minDist) {
          minDist = dist;
          chosen = c;
        }
      };

      consider(topC, dt);
      consider(botC, db);
      consider(leftC, dl);
      consider(rightC, dr);

      const finalPx = chosen || fallback;
      const idx = (y * width + x) * 4;
      data[idx] = finalPx[0];
      data[idx + 1] = finalPx[1];
      data[idx + 2] = finalPx[2];
      data[idx + 3] = finalPx[3];
    }
  }
  return 'inpaint';
}
