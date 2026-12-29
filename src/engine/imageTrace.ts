import {
  deltaE,
  findNearestBrotherThread,
  rgbToLab,
} from '../data/brotherThreads';
import { createDefaultStitchSettings } from '../data/presets';
import type {
  EmbroideryObject,
  FabricPreset,
  Point,
} from '../types/embroidery';
import {
  ensureCCW,
  estimateShapeThickness,
  pointInPolygon,
  polygonArea,
  polygonSignedArea,
  simplifyPolyline,
  smoothPolygon,
} from './geometry';
import { autoOptimizeLayerOrder } from './stitchOptimizer';

export interface ImageTraceOptions {
  targetWidthMm: number; // max dimension (width or height) when autoCrop is enabled, or width
  maxColors: number; // 2..16
  removeOuterBackground: boolean; // flood-fill from image border so white eye highlights stay intact!
  autoCrop: boolean; // crop away transparent/background margins before sizing to mm
  removeSoftShadow: boolean; // remove pale neutral gray drop-shadows touching outer background
  flatten3D: boolean; // iterated edge-preserving bilateral flattening for 3D CG / shaded art
  bgTolerance: number; // 0..60 RGB distance
  defringeStrength: number; // 0..3 passes of anti-aliasing edge snapping
  minRegionMm2: number; // speckle removal threshold in mm^2
  protectDetails: boolean; // keep high-contrast small regions (eyes, pupils, highlights)
  smoothness: number; // 0..3
  snapToBrotherThreads: boolean;
  addAutoOutlines: boolean; // optionally add crisp outline around main color shapes
  outlineWidthMm: number;
  mode: 'illustration' | 'line_art' | 'cross_stitch';
  crossSizeMm: number;
}

export interface TracedPaletteItem {
  label: number;
  r: number;
  g: number;
  b: number;
  threadIndex: number;
  pixelCount: number;
  enabled: boolean;
}

export interface ImageTraceResult {
  objects: EmbroideryObject[];
  palette: TracedPaletteItem[];
  quantizedImageData: ImageData;
  widthMm: number;
  heightMm: number;
  cropBox: { x: number; y: number; w: number; h: number; origW: number; origH: number };
}

/**
 * Embroidery-aware perceptual color distance:
 * Weights hue/chroma (a*, b*) stronger than luminance (L*) so 3D lighting/shading
 * on the same object merges cleanly, while distinct hues (green vest, red ribbon,
 * blue skirt, black eyes, white highlights) stay cleanly separated!
 */
function embroideryColorDist(
  lab1: [number, number, number],
  lab2: [number, number, number],
  chromaWeight = 1.65
): number {
  const dL = (lab1[0] - lab2[0]) * 0.72;
  // Extra weight on a* (green-red axis) so yellow faces and green clothes NEVER merge!
  const da = (lab1[1] - lab2[1]) * (chromaWeight * 1.38);
  const db = (lab1[2] - lab2[2]) * chromaWeight;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * Iterated edge-preserving bilateral filter.
 * Turns 3D CG gradients and soft shading into clean flat illustration planes
 * while keeping eyes, mouths, and clothing edges razor sharp!
 */
function bilateralFlatten(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  passes: number,
  colorSigma: number
): Uint8ClampedArray {
  let src = new Uint8ClampedArray(rgba);
  const inv2SigmaSq = 1 / (2 * colorSigma * colorSigma);
  const radius = passes >= 3 ? 2 : 1;

  for (let pass = 0; pass < passes; pass++) {
    const dst = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (src[idx + 3] < 128) {
          dst[idx + 3] = 0;
          continue;
        }
        const r0 = src[idx];
        const g0 = src[idx + 1];
        const b0 = src[idx + 2];

        let wr = 0;
        let wg = 0;
        let wb = 0;
        let wSum = 0;

        for (let dy = -radius; dy <= radius; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -radius; dx <= radius; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = (ny * w + nx) * 4;
            if (src[nIdx + 3] < 128) continue;
            const dr = src[nIdx] - r0;
            const dg = src[nIdx + 1] - g0;
            const db = src[nIdx + 2] - b0;
            const distSq = dr * dr + dg * dg + db * db;
            const spatial = dx === 0 && dy === 0 ? 1.4 : 1 / (1 + 0.35 * (dx * dx + dy * dy));
            const weight = spatial * Math.exp(-distSq * inv2SigmaSq);
            wr += src[nIdx] * weight;
            wg += src[nIdx + 1] * weight;
            wb += src[nIdx + 2] * weight;
            wSum += weight;
          }
        }
        dst[idx] = Math.round(wr / wSum);
        dst[idx + 1] = Math.round(wg / wSum);
        dst[idx + 2] = Math.round(wb / wSum);
        dst[idx + 3] = 255;
      }
    }
    src = dst;
  }
  return src;
}

/**
 * Flood-fills background ONLY from the 4 outer image borders so enclosed white regions
 * (like white eyes, catchlights, teeth, and shirt collars!) are preserved.
 * Optionally trims neutral gray drop-shadows, faint corner watermarks, and 1px outer fringe halos.
 */
function buildForegroundMask(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  removeOuterBg: boolean,
  bgTolerance: number,
  removeSoftShadow: boolean
): Uint8Array {
  const mask = new Uint8Array(w * h); // 1 = foreground, 0 = background
  for (let i = 0; i < w * h; i++) {
    mask[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
  }
  if (!removeOuterBg) return mask;

  // Estimate border background color from corners + border samples
  const borderSamples: Array<[number, number, number]> = [];
  const stepX = Math.max(1, Math.floor(w / 28));
  const stepY = Math.max(1, Math.floor(h / 28));
  for (let x = 0; x < w; x += stepX) {
    for (const y of [0, h - 1]) {
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] >= 128) borderSamples.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
    }
  }
  for (let y = 0; y < h; y += stepY) {
    for (const x of [0, w - 1]) {
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] >= 128) borderSamples.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
    }
  }
  if (borderSamples.length === 0) return mask;

  const bg = borderSamples[0];
  let closeCount = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (const s of borderSamples) {
    const d = Math.hypot(s[0] - bg[0], s[1] - bg[1], s[2] - bg[2]);
    if (d < 40) {
      sr += s[0];
      sg += s[1];
      sb += s[2];
      closeCount++;
    }
  }
  if (closeCount < borderSamples.length * 0.35) {
    return mask;
  }
  const bgR = sr / closeCount;
  const bgG = sg / closeCount;
  const bgB = sb / closeCount;
  const bgIsBrightNeutral =
    bgR > 225 && bgG > 225 && bgB > 225 && Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB) < 20;

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const tolSq = bgTolerance * bgTolerance * 3;

  const isBgPixel = (idx: number, y: number): boolean => {
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const dr = r - bgR;
    const dg = g - bgG;
    const db = b - bgB;
    if (dr * dr + dg * dg + db * db <= tolSq) return true;

    // Neutral gray drop-shadow (including darker studio floor shadow under feet)
    if (removeSoftShadow && bgIsBrightNeutral) {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC - minC;
      const lum = (r + g + b) / 3;
      // Upper/mid body: only remove pale gray shadow >= 178 so white shirts/sleeves remain safe
      // Bottom 22% of image: allow deeper neutral floor drop-shadow (lum >= 105, sat <= 14)
      const isFloorZone = y > h * 0.78;
      if (sat <= 14 && lum >= (isFloorZone ? 102 : 178)) return true;
    }
    return false;
  };

  const trySeed = (x: number, y: number) => {
    const p = y * w + x;
    if (visited[p] || mask[p] === 0) return;
    if (isBgPixel(p * 4, y)) {
      visited[p] = 1;
      mask[p] = 0;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    trySeed(x, 0);
    trySeed(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    trySeed(0, y);
    trySeed(w - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) trySeed(x - 1, y);
    if (x + 1 < w) trySeed(x + 1, y);
    if (y > 0) trySeed(x, y - 1);
    if (y + 1 < h) trySeed(x, y + 1);
  }

  // Trim 1px outer anti-aliasing halo pixels that blend toward the bright background
  if (bgIsBrightNeutral) {
    const haloTrim: number[] = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (!mask[p]) continue;
        const touchesBg = !mask[p - 1] || !mask[p + 1] || !mask[p - w] || !mask[p + w];
        if (!touchesBg) continue;
        const idx = p * 4;
        const lum = (rgba[idx] + rgba[idx + 1] + rgba[idx + 2]) / 3;
        const sat = Math.max(rgba[idx], rgba[idx + 1], rgba[idx + 2]) - Math.min(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
        if (lum > 205 && sat < 45) haloTrim.push(p);
      }
    }
    for (const p of haloTrim) mask[p] = 0;
  }

  // Remove isolated tiny pale watermarks detached from the main subject (e.g. corner logos)
  if (removeSoftShadow && bgIsBrightNeutral) {
    const compVisited = new Uint8Array(w * h);
    const q = new Int32Array(w * h);
    const fgComps: Array<{ pixels: number[]; avgSat: number; avgLum: number }> = [];
    for (let i = 0; i < w * h; i++) {
      if (mask[i] === 0 || compVisited[i]) continue;
      let hIdx = 0;
      let tIdx = 0;
      q[tIdx++] = i;
      compVisited[i] = 1;
      const pixels: number[] = [];
      let sumSat = 0;
      let sumLum = 0;
      while (hIdx < tIdx) {
        const p = q[hIdx++];
        pixels.push(p);
        const idx = p * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];
        sumSat += Math.max(r, g, b) - Math.min(r, g, b);
        sumLum += (r + g + b) / 3;
        const x = p % w;
        const y = (p - x) / w;
        if (x > 0 && mask[p - 1] && !compVisited[p - 1]) { compVisited[p - 1] = 1; q[tIdx++] = p - 1; }
        if (x + 1 < w && mask[p + 1] && !compVisited[p + 1]) { compVisited[p + 1] = 1; q[tIdx++] = p + 1; }
        if (y > 0 && mask[p - w] && !compVisited[p - w]) { compVisited[p - w] = 1; q[tIdx++] = p - w; }
        if (y + 1 < h && mask[p + w] && !compVisited[p + w]) { compVisited[p + w] = 1; q[tIdx++] = p + w; }
      }
      fgComps.push({ pixels, avgSat: sumSat / pixels.length, avgLum: sumLum / pixels.length });
    }
    if (fgComps.length > 1) {
      const largest = Math.max(...fgComps.map((c) => c.pixels.length));
      for (const c of fgComps) {
        // Pale neutral gray watermark much smaller than the main subject
        if (c.pixels.length < largest * 0.08 && c.avgSat < 14 && c.avgLum > 175) {
          for (const p of c.pixels) mask[p] = 0;
        }
      }
    }
  }

  return mask;
}

/**
 * Crops RGBA and foreground mask tightly around foreground pixels (+2px padding)
 * so character artwork fills the full target embroidery mm size and resolution!
 */
function cropToForeground(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number
): {
  rgba: Uint8ClampedArray;
  mask: Uint8Array;
  w: number;
  h: number;
  cropBox: { x: number; y: number; w: number; h: number; origW: number; origH: number };
} {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      rgba,
      mask,
      w,
      h,
      cropBox: { x: 0, y: 0, w, h, origW: w, origH: h },
    };
  }

  const pad = 2;
  const cx = Math.max(0, minX - pad);
  const cy = Math.max(0, minY - pad);
  const cw = Math.min(w - cx, maxX - minX + 1 + pad * 2);
  const ch = Math.min(h - cy, maxY - minY + 1 + pad * 2);

  const outRgba = new Uint8ClampedArray(cw * ch * 4);
  const outMask = new Uint8Array(cw * ch);

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const srcP = (cy + y) * w + (cx + x);
      const dstP = y * cw + x;
      outMask[dstP] = mask[srcP];
      outRgba[dstP * 4] = rgba[srcP * 4];
      outRgba[dstP * 4 + 1] = rgba[srcP * 4 + 1];
      outRgba[dstP * 4 + 2] = rgba[srcP * 4 + 2];
      outRgba[dstP * 4 + 3] = rgba[srcP * 4 + 3];
    }
  }

  return {
    rgba: outRgba,
    mask: outMask,
    w: cw,
    h: ch,
    cropBox: { x: cx, y: cy, w: cw, h: ch, origW: w, origH: h },
  };
}

/**
 * Chroma-weighted CIELAB k-means++ color quantization.
 * Preserves vivid hues (green vest, red ribbon, blue skirt) AND dark/white facial features
 * instead of wasting slots on 3D lighting shades of the same color!
 */
function quantizeLabKMeans(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  k: number,
  useChromaWeight: boolean
): {
  labels: Int16Array;
  centersRgb: Array<[number, number, number]>;
  centersLab: Array<[number, number, number]>;
} {
  const n = w * h;
  const fgPixels: number[] = [];
  for (let i = 0; i < n; i++) {
    if (mask[i]) fgPixels.push(i);
  }

  const labels = new Int16Array(n);
  labels.fill(-1);
  if (fgPixels.length === 0) {
    return { labels, centersRgb: [], centersLab: [] };
  }

  const step = Math.max(1, Math.floor(fgPixels.length / 8000));
  const samplesLab: Array<[number, number, number]> = [];
  for (let i = 0; i < fgPixels.length; i += step) {
    const idx = fgPixels[i] * 4;
    samplesLab.push(rgbToLab(rgba[idx], rgba[idx + 1], rgba[idx + 2]));
  }

  const chromaW = useChromaWeight ? 1.65 : 1.0;
  const distFn = (a: [number, number, number], b: [number, number, number]) =>
    embroideryColorDist(a, b, chromaW);

  const actualK = Math.min(k, samplesLab.length);
  const centersLab: Array<[number, number, number]> = [];

  // Seed 0: pick darkest pixel if a meaningful dark accent (eyes/outline) exists, else median sample
  let seed0 = 0;
  let minL = 100;
  for (let i = 0; i < samplesLab.length; i++) {
    if (samplesLab[i][0] < minL) {
      minL = samplesLab[i][0];
      seed0 = i;
    }
  }
  centersLab.push([...samplesLab[seed0]]);

  // Farthest-point seeding using embroidery-aware chroma distance
  const minDists = new Float64Array(samplesLab.length);
  minDists.fill(Infinity);
  for (let c = 1; c < actualK; c++) {
    const last = centersLab[c - 1];
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < samplesLab.length; i++) {
      const d = distFn(samplesLab[i], last);
      if (d < minDists[i]) minDists[i] = d;
      // Slight bonus for saturated hues or very bright white highlights so they never get drowned out
      const chroma = Math.hypot(samplesLab[i][1], samplesLab[i][2]);
      const accentBoost = chroma > 24 || samplesLab[i][0] > 92 ? 1.18 : 1.0;
      const score = minDists[i] * accentBoost;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestScore < 6.0) break;
    centersLab.push([...samplesLab[bestIdx]]);
  }

  const K = centersLab.length;
  const assign = new Int16Array(samplesLab.length);

  for (let iter = 0; iter < 14; iter++) {
    let changed = false;
    for (let i = 0; i < samplesLab.length; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < K; c++) {
        const d = distFn(samplesLab[i], centersLab[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assign[i] !== bestC) {
        assign[i] = bestC;
        changed = true;
      }
    }
    if (!changed && iter > 2) break;

    const sums = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < samplesLab.length; i++) {
      const c = assign[i];
      sums[c][0] += samplesLab[i][0];
      sums[c][1] += samplesLab[i][1];
      sums[c][2] += samplesLab[i][2];
      sums[c][3] += 1;
    }
    for (let c = 0; c < K; c++) {
      if (sums[c][3] > 0) {
        centersLab[c] = [
          sums[c][0] / sums[c][3],
          sums[c][1] / sums[c][3],
          sums[c][2] / sums[c][3],
        ];
      }
    }
  }

  // Assign every foreground pixel & compute vibrant representative RGB (avoiding muddy shadow pull)
  const rgbBuckets: Array<Array<[number, number, number]>> = Array.from({ length: K }, () => []);
  for (const p of fgPixels) {
    const idx = p * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const lab = rgbToLab(r, g, b);
    let bestC = 0;
    let bestD = Infinity;
    for (let c = 0; c < K; c++) {
      const d = distFn(lab, centersLab[c]);
      if (d < bestD) {
        bestD = d;
        bestC = c;
      }
    }
    labels[p] = bestC;
    if (rgbBuckets[bestC].length < 400 || p % 5 === 0) {
      rgbBuckets[bestC].push([r, g, b]);
    }
  }

  const centersRgb: Array<[number, number, number]> = rgbBuckets.map((bucket, c) => {
    if (bucket.length === 0) return [0, 0, 0];
    // For chromatic clusters (not dark/white), bias slightly toward vivid lit pixels so 3D shadows don't turn green into khaki
    const lab = centersLab[c];
    const isDark = lab[0] < 32;
    const isBright = lab[0] > 86;
    if (isDark || isBright) {
      let sr = 0, sg = 0, sb = 0;
      for (const [r, g, b] of bucket) { sr += r; sg += g; sb += b; }
      return [Math.round(sr / bucket.length), Math.round(sg / bucket.length), Math.round(sb / bucket.length)];
    }
    // Sort by saturation + slight brightness and average top 55% vivid pixels
    bucket.sort((a, b) => {
      const scoreA = (Math.max(...a) - Math.min(...a)) * 1.4 + (a[0] + a[1] + a[2]) * 0.25;
      const scoreB = (Math.max(...b) - Math.min(...b)) * 1.4 + (b[0] + b[1] + b[2]) * 0.25;
      return scoreB - scoreA;
    });
    const take = Math.max(1, Math.ceil(bucket.length * 0.55));
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < take; i++) {
      sr += bucket[i][0];
      sg += bucket[i][1];
      sb += bucket[i][2];
    }
    return [Math.round(sr / take), Math.round(sg / take), Math.round(sb / take)];
  });

  return { labels, centersRgb, centersLab };
}

/**
 * Anti-aliasing defringe pass: removes 1px intermediate transition fringes along color edges.
 */
function defringeLabels(
  labels: Int16Array,
  w: number,
  h: number,
  passes: number
): Int16Array {
  let curr = labels;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Int16Array(curr);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        const my = curr[p];
        if (my < 0) continue;

        let sameCount = 0;
        const counts = new Map<number, number>();
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nl = curr[(y + dy) * w + (x + dx)];
            if (nl === my) sameCount++;
            else if (nl >= 0) counts.set(nl, (counts.get(nl) ?? 0) + 1);
          }
        }
        if (sameCount <= 2 && counts.size > 0) {
          let bestL = my;
          let bestC = 0;
          for (const [l, c] of counts) {
            if (c > bestC) {
              bestC = c;
              bestL = l;
            }
          }
          if (bestC >= 4) next[p] = bestL;
        }
      }
    }
    curr = next;
  }
  return curr;
}

interface ConnectedComponent {
  id: number;
  label: number;
  pixels: number[];
  areaMm2: number;
  isHighContrastDetail: boolean;
}

/**
 * Connected components extraction + smart speckle absorption that PROTECTS
 * high-contrast small details like eyes and catchlights!
 */
function extractAndCleanComponents(
  labels: Int16Array,
  threadLabs: Map<number, [number, number, number]>,
  w: number,
  h: number,
  mmPerPx: number,
  minAreaMm2: number,
  protectDetails: boolean
): ConnectedComponent[] {
  const n = w * h;
  const pxAreaMm2 = mmPerPx * mmPerPx;
  const detailMinArea = Math.max(0.45, minAreaMm2 * 0.25);

  const findComponents = (lbl: Int16Array): ConnectedComponent[] => {
    const visited = new Uint8Array(n);
    const comps: ConnectedComponent[] = [];
    const queue = new Int32Array(n);

    for (let start = 0; start < n; start++) {
      if (visited[start] || lbl[start] < 0) continue;
      const targetLabel = lbl[start];
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      const pixels: number[] = [];
      const neighborCounts = new Map<number, number>();

      while (head < tail) {
        const p = queue[head++];
        pixels.push(p);
        const x = p % w;
        const y = (p - x) / w;
        const nbs = [
          x > 0 ? p - 1 : -1,
          x + 1 < w ? p + 1 : -1,
          y > 0 ? p - w : -1,
          y + 1 < h ? p + w : -1,
        ];
        for (const np of nbs) {
          if (np < 0) continue;
          if (lbl[np] === targetLabel) {
            if (!visited[np]) {
              visited[np] = 1;
              queue[tail++] = np;
            }
          } else if (lbl[np] >= 0) {
            neighborCounts.set(lbl[np], (neighborCounts.get(lbl[np]) ?? 0) + 1);
          }
        }
      }

      const areaMm2 = pixels.length * pxAreaMm2;
      let dominantNeighbor = -1;
      let maxNb = 0;
      for (const [nl, c] of neighborCounts) {
        if (c > maxNb) {
          maxNb = c;
          dominantNeighbor = nl;
        }
      }
      let isHighContrast = false;
      const myLab = threadLabs.get(targetLabel);
      const nbLab = threadLabs.get(dominantNeighbor);
      if (protectDetails && myLab && nbLab) {
        const dL = Math.abs(myLab[0] - nbLab[0]);
        const dE = deltaE(myLab, nbLab);
        isHighContrast = dL > 28 || dE > 38;
      }

      comps.push({
        id: comps.length,
        label: targetLabel,
        pixels,
        areaMm2,
        isHighContrastDetail: isHighContrast && areaMm2 < 24,
      });
    }
    return comps;
  };

  let comps = findComponents(labels);

  let absorbedAny = false;
  for (const comp of comps) {
    const threshold = comp.isHighContrastDetail ? detailMinArea : minAreaMm2;
    if (comp.areaMm2 < threshold) {
      const nbCounts = new Map<number, number>();
      for (const p of comp.pixels) {
        const x = p % w;
        const y = (p - x) / w;
        const nbs = [
          x > 0 ? p - 1 : -1,
          x + 1 < w ? p + 1 : -1,
          y > 0 ? p - w : -1,
          y + 1 < h ? p + w : -1,
        ];
        for (const np of nbs) {
          if (np >= 0 && labels[np] !== comp.label && labels[np] >= 0) {
            nbCounts.set(labels[np], (nbCounts.get(labels[np]) ?? 0) + 1);
          }
        }
      }
      let bestNb = -1;
      let bestC = 0;
      for (const [nl, c] of nbCounts) {
        if (c > bestC) {
          bestC = c;
          bestNb = nl;
        }
      }
      for (const p of comp.pixels) {
        labels[p] = bestNb;
      }
      absorbedAny = true;
    }
  }

  if (absorbedAny) {
    comps = findComponents(labels);
  }
  return comps.filter((c) => c.areaMm2 >= (c.isHighContrastDetail ? detailMinArea : minAreaMm2));
}

/**
 * Exact grid-boundary contour tracing for a single connected component pixel mask.
 */
function traceComponentLoops(
  pixels: number[],
  w: number,
  h: number,
  mmPerPx: number
): { outer: Point[]; holes: Point[][] } | null {
  if (pixels.length === 0) return null;

  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  for (const p of pixels) {
    const x = p % w;
    const y = (p - x) / w;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const grid = new Uint8Array(bw * bh);
  for (const p of pixels) {
    const x = (p % w) - minX;
    const y = (p - (p % w)) / w - minY;
    grid[y * bw + x] = 1;
  }

  const has = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= bw || y >= bh) return false;
    return grid[y * bw + x] === 1;
  };

  const stride = bw + 1;
  const outgoing = new Map<number, number[]>();
  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const from = y1 * stride + x1;
    const to = y2 * stride + x2;
    const list = outgoing.get(from);
    if (list) list.push(to);
    else outgoing.set(from, [to]);
  };

  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      if (!grid[y * bw + x]) continue;
      if (!has(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!has(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!has(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!has(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  const loops: Point[][] = [];
  const halfImgW = w * mmPerPx * 0.5;
  const halfImgH = h * mmPerPx * 0.5;

  const popNextEdge = (from: number, prevX: number, prevY: number): number | undefined => {
    const list = outgoing.get(from);
    if (!list || list.length === 0) return undefined;
    if (list.length === 1) {
      const next = list.pop()!;
      outgoing.delete(from);
      return next;
    }
    const fx = from % stride;
    const fy = (from - fx) / stride;
    const inDx = fx - prevX;
    const inDy = fy - prevY;
    let pickIdx = 0;
    for (let i = 0; i < list.length; i++) {
      const cand = list[i];
      const cx = cand % stride;
      const cy = (cand - cx) / stride;
      const outDx = cx - fx;
      const outDy = cy - fy;
      if (outDx === -inDy && outDy === inDx) {
        pickIdx = i;
        break;
      }
    }
    const chosen = list.splice(pickIdx, 1)[0];
    if (list.length === 0) outgoing.delete(from);
    return chosen;
  };

  while (outgoing.size > 0) {
    const firstEntry = outgoing.entries().next().value as [number, number[]];
    const startNode = firstEntry[0];
    const firstTo = firstEntry[1].pop()!;
    if (firstEntry[1].length === 0) outgoing.delete(startNode);

    const nodes: number[] = [startNode];
    let prev = startNode;
    let curr = firstTo;
    let guard = 0;
    const maxSteps = bw * bh * 4 + 16;

    while (curr !== startNode && guard++ < maxSteps) {
      nodes.push(curr);
      const px = prev % stride;
      const py = (prev - px) / stride;
      const next = popNextEdge(curr, px, py);
      if (next === undefined) break;
      prev = curr;
      curr = next;
    }

    if (nodes.length >= 4) {
      const pts: Point[] = [];
      for (let i = 0; i < nodes.length; i++) {
        const nPrev = nodes[(i - 1 + nodes.length) % nodes.length];
        const nCurr = nodes[i];
        const nNext = nodes[(i + 1) % nodes.length];
        const x0 = nPrev % stride;
        const y0 = (nPrev - x0) / stride;
        const x1 = nCurr % stride;
        const y1 = (nCurr - x1) / stride;
        const x2 = nNext % stride;
        const y2 = (nNext - x2) / stride;
        if ((x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1) === 0) continue;
        pts.push({
          x: (x1 + minX) * mmPerPx - halfImgW,
          y: (y1 + minY) * mmPerPx - halfImgH,
        });
      }
      if (pts.length >= 3) loops.push(pts);
    }
  }

  if (loops.length === 0) return null;

  loops.sort((a, b) => polygonArea(b) - polygonArea(a));
  const outer = ensureCCW(loops[0]);
  const holes: Point[][] = [];
  for (let i = 1; i < loops.length; i++) {
    const hLoop = loops[i];
    if (polygonArea(hLoop) >= 0.4 && pointInPolygon(hLoop[0], outer)) {
      holes.push(polygonSignedArea(hLoop) > 0 ? [...hLoop].reverse() : hLoop);
    }
  }

  return { outer, holes };
}

/**
 * Next-Gen Smart Image-to-Embroidery Trace Pipeline (v2):
 * - Auto-crops white/transparent margins so subject fills the full hoop target size!
 * - Iterated edge-preserving bilateral flattening turns 3D CG shading into clean flat embroidery zones!
 * - Chroma-weighted CIELAB quantization preserves vivid clothes (greens/reds/blues) & dark eyes/white highlights!
 * - Merges palette clusters mapped to the same Brother thread BEFORE contour extraction so there are zero seams!
 */
export function traceImageDataToEmbroidery(
  sourceImageData: ImageData,
  options: ImageTraceOptions,
  fabric: FabricPreset,
  disabledLabels: Set<number> = new Set(),
  threadOverrides: Map<number, number> = new Map()
): ImageTraceResult {
  const { width: origW, height: origH, data: origData } = sourceImageData;

  // 1. Border flood-fill background removal & soft drop-shadow cleanup BEFORE bilateral blur
  const rawMask = buildForegroundMask(
    origData,
    origW,
    origH,
    options.removeOuterBackground,
    options.bgTolerance,
    options.removeSoftShadow
  );

  // 2. Auto-crop tight around the subject so tall/narrow characters don't shrink to half size!
  const cropped = options.autoCrop
    ? cropToForeground(origData, rawMask, origW, origH)
    : {
        rgba: origData,
        mask: rawMask,
        w: origW,
        h: origH,
        cropBox: { x: 0, y: 0, w: origW, h: origH, origW, origH },
      };

  const w = cropped.w;
  const h = cropped.h;
  // Scale by max dimension (width or height) so tall characters fit cleanly inside the hoop!
  const maxPxDim = Math.max(1, options.autoCrop ? Math.max(w, h) : w);
  const mmPerPx = options.targetWidthMm / maxPxDim;
  const widthMm = w * mmPerPx;
  const heightMm = h * mmPerPx;

  // 3. Iterated edge-preserving bilateral flattening (1 pass for flat logos, 3 passes for 3D CG/shaded art)
  const flattened = bilateralFlatten(
    cropped.rgba,
    w,
    h,
    options.flatten3D ? 3 : 1,
    options.flatten3D ? 34 : 24
  );

  // 4. Chroma-weighted CIELAB k-means++ color quantization
  const targetColors = options.mode === 'line_art' ? Math.min(3, options.maxColors) : options.maxColors;
  const { labels: rawLabels, centersRgb, centersLab } = quantizeLabKMeans(
    flattened,
    cropped.mask,
    w,
    h,
    targetColors,
    options.flatten3D
  );

  // 5. Anti-aliasing defringe passes
  const labels = defringeLabels(rawLabels, w, h, options.defringeStrength);

  const pixelCounts = new Int32Array(centersRgb.length);
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] >= 0) pixelCounts[labels[i]]++;
  }

  const palette: TracedPaletteItem[] = centersRgb.map((rgb, i) => {
    const nearest = findNearestBrotherThread(rgb[0], rgb[1], rgb[2]);
    const threadIndex = threadOverrides.get(i) ?? nearest.pecIndex;
    return {
      label: i,
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      threadIndex,
      pixelCount: pixelCounts[i],
      enabled: !disabledLabels.has(i),
    };
  });

  if (options.mode === 'line_art') {
    for (let i = 0; i < palette.length; i++) {
      if (centersLab[i] && centersLab[i][0] > 72 && !disabledLabels.has(i)) {
        palette[i].enabled = false;
      }
    }
  }

  // Merge pixels that resolve to the SAME Brother threadIndex BEFORE tracing contours!
  // This eliminates ugly seams when two shading clusters snap to the same thread or user merges them!
  const mergedLabels = new Int16Array(w * h);
  mergedLabels.fill(-1);
  const threadLabs = new Map<number, [number, number, number]>();
  const threadPreviewRgb = new Map<number, [number, number, number]>();

  for (const item of palette) {
    if (!item.enabled) continue;
    const key = options.snapToBrotherThreads ? item.threadIndex : item.label;
    if (!threadLabs.has(key)) {
      threadLabs.set(key, rgbToLab(item.r, item.g, item.b));
      threadPreviewRgb.set(key, [item.r, item.g, item.b]);
    }
  }

  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (l >= 0 && palette[l]?.enabled) {
      mergedLabels[i] = options.snapToBrotherThreads ? palette[l].threadIndex : l;
    }
  }

  // Build preview ImageData showing the exact merged flat regions
  const previewPixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const ml = mergedLabels[i];
    if (ml >= 0) {
      const rgb = threadPreviewRgb.get(ml) ?? [0, 0, 0];
      previewPixels[i * 4] = rgb[0];
      previewPixels[i * 4 + 1] = rgb[1];
      previewPixels[i * 4 + 2] = rgb[2];
      previewPixels[i * 4 + 3] = 255;
    } else {
      previewPixels[i * 4 + 3] = 0;
    }
  }
  const quantizedImageData = new ImageData(previewPixels, w, h);

  // 6. Extract connected components & absorb speckles while protecting high-contrast eyes/details
  const comps = extractAndCleanComponents(
    mergedLabels,
    threadLabs,
    w,
    h,
    mmPerPx,
    options.minRegionMm2,
    options.protectDetails
  );

  // 7. Trace exact boundary loops, smooth, simplify, and assign smart stitch types
  const objects: EmbroideryObject[] = [];
  const simplifyEps = Math.max(0.16, mmPerPx * (0.65 + options.smoothness * 0.22));
  const smoothIters = Math.max(0, Math.min(3, Math.round(options.smoothness)));
  const angleCycle = [35, 125, 15, 75, 155, 55, 105, 170];

  for (let cIdx = 0; cIdx < comps.length; cIdx++) {
    const comp = comps[cIdx];
    const threadIndex = options.snapToBrotherThreads
      ? comp.label
      : palette[comp.label]?.threadIndex ?? 20;

    const traced = traceComponentLoops(comp.pixels, w, h, mmPerPx);
    if (!traced) continue;

    const smoothOuter = simplifyPolyline(
      smoothPolygon(traced.outer, smoothIters, true, 68),
      simplifyEps,
      true
    );
    if (smoothOuter.length < 3) continue;

    const smoothHoles = traced.holes
      .map((hl) =>
        simplifyPolyline(smoothPolygon(hl, Math.min(1, smoothIters), true, 68), simplifyEps, true)
      )
      .filter((hl) => hl.length >= 3 && polygonArea(hl) > 0.45);

    const metrics = estimateShapeThickness(smoothOuter, smoothHoles);
    const uid = `trace-${Date.now().toString(36)}-${cIdx}`;

    if (options.mode === 'cross_stitch') {
      const stitch = createDefaultStitchSettings('cross_stitch', fabric);
      stitch.crossSize = options.crossSizeMm;
      objects.push({
        id: uid,
        name: `クロス領域 #${cIdx + 1}`,
        visible: true,
        locked: false,
        threadIndex,
        closed: true,
        points: smoothOuter,
        holes: smoothHoles,
        stitch,
      });
      continue;
    }

    let stitchType: 'tatami' | 'satin_fill' | 'triple' = 'tatami';
    let isDetail = comp.isHighContrastDetail;

    if (metrics.avgWidth < 1.1 && metrics.area < 14) {
      stitchType = 'triple';
      isDetail = true;
    } else if (metrics.avgWidth <= 6.2 || metrics.area <= 28 || comp.isHighContrastDetail) {
      stitchType = 'satin_fill';
      isDetail = metrics.area <= 28 || comp.isHighContrastDetail;
    } else {
      stitchType = 'tatami';
    }

    const stitch = createDefaultStitchSettings(stitchType, fabric);
    if (stitchType === 'satin_fill') {
      stitch.angleDeg = metrics.dominantAngleDeg;
      stitch.spacing = Math.max(0.32, fabric.defaults.satinSpacing - 0.03);
      stitch.underlay = metrics.area < 7 ? 'none' : 'center_run';
      stitch.removeOverlap = metrics.area > 25;
      stitch.isDetailPart = isDetail;
    } else if (stitchType === 'tatami') {
      stitch.angleDeg = angleCycle[threadIndex % angleCycle.length];
      stitch.removeOverlap = true;
      stitch.isDetailPart = false;
    } else {
      stitch.stitchLength = 1.6;
      stitch.underlay = 'none';
      stitch.isDetailPart = true;
    }

    const labelTag =
      stitchType === 'satin_fill' && isDetail
        ? 'ディテール(サテン)'
        : stitchType === 'satin_fill'
        ? '細パーツ(サテン)'
        : stitchType === 'triple'
        ? '細線(三重縫い)'
        : '面塗り(タタミ)';

    objects.push({
      id: uid,
      name: `${labelTag} #${cIdx + 1}`,
      visible: true,
      locked: false,
      threadIndex,
      closed: true,
      points: smoothOuter,
      holes: smoothHoles,
      stitch,
    });

    if (options.addAutoOutlines && stitchType === 'tatami' && metrics.area > 35) {
      const outlineStitch = createDefaultStitchSettings('satin', fabric);
      outlineStitch.satinWidth = Math.max(1.2, options.outlineWidthMm);
      outlineStitch.underlay = 'center_run';
      outlineStitch.shortStitches = true;
      objects.push({
        id: `${uid}-outline`,
        name: `自動輪郭 #${cIdx + 1}`,
        visible: true,
        locked: false,
        threadIndex: 20,
        closed: true,
        points: smoothOuter,
        holes: [],
        stitch: outlineStitch,
      });
    }
  }

  const optimized = autoOptimizeLayerOrder(objects);

  return {
    objects: optimized,
    palette,
    quantizedImageData,
    widthMm,
    heightMm,
    cropBox: cropped.cropBox,
  };
}
