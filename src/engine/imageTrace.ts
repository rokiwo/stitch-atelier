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
  targetWidthMm: number;
  maxColors: number; // 2..16
  removeOuterBackground: boolean; // flood-fill from image border so white eye highlights stay intact!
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
}

/**
 * Edge-preserving smoothing (fast 3x3 bilateral-like filter) to remove JPEG noise
 * while keeping crisp cartoon/illustration outlines sharp.
 */
function edgePreservingSmooth(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  colorSigma = 28
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const inv2SigmaSq = 1 / (2 * colorSigma * colorSigma);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const a0 = rgba[idx + 3];
      if (a0 < 128) {
        out[idx + 3] = 0;
        continue;
      }
      const r0 = rgba[idx];
      const g0 = rgba[idx + 1];
      const b0 = rgba[idx + 2];

      let wr = 0;
      let wg = 0;
      let wb = 0;
      let wSum = 0;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = (ny * w + nx) * 4;
          if (rgba[nIdx + 3] < 128) continue;
          const dr = rgba[nIdx] - r0;
          const dg = rgba[nIdx + 1] - g0;
          const db = rgba[nIdx + 2] - b0;
          const distSq = dr * dr + dg * dg + db * db;
          const spatial = dx === 0 && dy === 0 ? 1.5 : dx === 0 || dy === 0 ? 1.0 : 0.7;
          const weight = spatial * Math.exp(-distSq * inv2SigmaSq);
          wr += rgba[nIdx] * weight;
          wg += rgba[nIdx + 1] * weight;
          wb += rgba[nIdx + 2] * weight;
          wSum += weight;
        }
      }
      out[idx] = Math.round(wr / wSum);
      out[idx + 1] = Math.round(wg / wSum);
      out[idx + 2] = Math.round(wb / wSum);
      out[idx + 3] = 255;
    }
  }
  return out;
}

/**
 * Flood-fills background ONLY from the 4 outer image borders so enclosed white regions
 * (like white eyes and catchlights!) are never mistakenly erased.
 */
function buildForegroundMask(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  removeOuterBg: boolean,
  bgTolerance: number
): Uint8Array {
  const mask = new Uint8Array(w * h); // 1 = foreground, 0 = background
  for (let i = 0; i < w * h; i++) {
    mask[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
  }
  if (!removeOuterBg) return mask;

  // Estimate border background color from corners + border sample
  const borderSamples: Array<[number, number, number]> = [];
  for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 24))) {
    for (const y of [0, h - 1]) {
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] >= 128) borderSamples.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
    }
  }
  for (let y = 0; y < h; y += Math.max(1, Math.floor(h / 24))) {
    for (const x of [0, w - 1]) {
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] >= 128) borderSamples.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
    }
  }
  if (borderSamples.length === 0) return mask;

  // Pick dominant border color (median-like via corner consensus)
  const bg = borderSamples[0];
  let closeCount = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (const s of borderSamples) {
    const d = Math.hypot(s[0] - bg[0], s[1] - bg[1], s[2] - bg[2]);
    if (d < 45) {
      sr += s[0];
      sg += s[1];
      sb += s[2];
      closeCount++;
    }
  }
  if (closeCount < borderSamples.length * 0.35) {
    // Border is multicolored (likely full-bleed artwork), skip auto background removal
    return mask;
  }
  const bgR = sr / closeCount;
  const bgG = sg / closeCount;
  const bgB = sb / closeCount;

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const tolSq = bgTolerance * bgTolerance * 3;

  const trySeed = (x: number, y: number) => {
    const p = y * w + x;
    if (visited[p] || mask[p] === 0) return;
    const idx = p * 4;
    const dr = rgba[idx] - bgR;
    const dg = rgba[idx + 1] - bgG;
    const db = rgba[idx + 2] - bgB;
    if (dr * dr + dg * dg + db * db <= tolSq) {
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

  return mask;
}

/**
 * Perceptual CIELAB k-means++ color quantization so important dark eyes / outlines
 * and bright highlights each get distinct palette centers instead of being washed out!
 */
function quantizeLabKMeans(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  k: number
): { labels: Int16Array; centersRgb: Array<[number, number, number]>; centersLab: Array<[number, number, number]> } {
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

  // Deterministic subsample up to 6000 pixels for fast & repeatable k-means++
  const step = Math.max(1, Math.floor(fgPixels.length / 6000));
  const samplesLab: Array<[number, number, number]> = [];
  const samplesRgb: Array<[number, number, number]> = [];
  for (let i = 0; i < fgPixels.length; i += step) {
    const idx = fgPixels[i] * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    samplesRgb.push([r, g, b]);
    samplesLab.push(rgbToLab(r, g, b));
  }

  const actualK = Math.min(k, samplesLab.length);
  const centersLab: Array<[number, number, number]> = [];
  // Seed 0: pick sample closest to average or darkest/most prominent
  centersLab.push([...samplesLab[0]]);

  // Farthest-point (deterministic k-means++ max-distance) seeding guarantees distinct accents like eyes & outlines!
  const minDists = new Float64Array(samplesLab.length);
  minDists.fill(Infinity);
  for (let c = 1; c < actualK; c++) {
    const last = centersLab[c - 1];
    let bestIdx = 0;
    let bestD = -1;
    for (let i = 0; i < samplesLab.length; i++) {
      const d = deltaE(samplesLab[i], last);
      if (d < minDists[i]) minDists[i] = d;
      if (minDists[i] > bestD) {
        bestD = minDists[i];
        bestIdx = i;
      }
    }
    if (bestD < 4.0) break; // No more perceptually distinct colors
    centersLab.push([...samplesLab[bestIdx]]);
  }

  const K = centersLab.length;
  const assign = new Int16Array(samplesLab.length);

  for (let iter = 0; iter < 12; iter++) {
    let changed = false;
    for (let i = 0; i < samplesLab.length; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < K; c++) {
        const d = deltaE(samplesLab[i], centersLab[c]);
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

  // Assign every foreground pixel and compute true average RGB per cluster
  const rgbSums = Array.from({ length: K }, () => [0, 0, 0, 0]);
  for (const p of fgPixels) {
    const idx = p * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const lab = rgbToLab(r, g, b);
    let bestC = 0;
    let bestD = Infinity;
    for (let c = 0; c < K; c++) {
      const d = deltaE(lab, centersLab[c]);
      if (d < bestD) {
        bestD = d;
        bestC = c;
      }
    }
    labels[p] = bestC;
    rgbSums[bestC][0] += r;
    rgbSums[bestC][1] += g;
    rgbSums[bestC][2] += b;
    rgbSums[bestC][3] += 1;
  }

  const centersRgb: Array<[number, number, number]> = rgbSums.map((s) =>
    s[3] > 0
      ? [Math.round(s[0] / s[3]), Math.round(s[1] / s[3]), Math.round(s[2] / s[3])]
      : [0, 0, 0]
  );

  return { labels, centersRgb, centersLab };
}

/**
 * Anti-aliasing defringe pass: removes 1px intermediate transition fringes along color edges
 * by snapping isolated/thin fringe pixels to their dominant neighbor label.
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

        // Count 8-neighbors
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
        // Only snap if pixel has <= 2 same-label neighbors (fringe/speckle), preserving real 2px+ lines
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
  centersLab: Array<[number, number, number]>,
  w: number,
  h: number,
  mmPerPx: number,
  minAreaMm2: number,
  protectDetails: boolean
): ConnectedComponent[] {
  const n = w * h;
  const pxAreaMm2 = mmPerPx * mmPerPx;
  const detailMinArea = Math.max(0.55, minAreaMm2 * 0.25);

  // Pass 1: absorb tiny speckles into surrounding majority neighbor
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
      // Check contrast against dominant surrounding neighbor (eyes/highlights have high ΔL or ΔE!)
      let dominantNeighbor = -1;
      let maxNb = 0;
      for (const [nl, c] of neighborCounts) {
        if (c > maxNb) {
          maxNb = c;
          dominantNeighbor = nl;
        }
      }
      let isHighContrast = false;
      if (protectDetails && dominantNeighbor >= 0 && centersLab[targetLabel] && centersLab[dominantNeighbor]) {
        const dL = Math.abs(centersLab[targetLabel][0] - centersLab[dominantNeighbor][0]);
        const dE = deltaE(centersLab[targetLabel], centersLab[dominantNeighbor]);
        isHighContrast = dL > 32 || dE > 42;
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

  // Absorb noise speckles into dominant neighbor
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
        labels[p] = bestNb; // -1 if isolated in transparent bg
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
 * Extracts both outer boundary loop AND inner hole loops with guaranteed clean topology!
 */
function traceComponentLoops(
  pixels: number[],
  w: number,
  h: number,
  mmPerPx: number
): { outer: Point[]; holes: Point[][] } | null {
  if (pixels.length === 0) return null;

  // Tight local bounding box for speed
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

  // Directed boundary edges on integer grid vertices:
  // Pixel (x, y) covers [x, x+1] x [y, y+1]. Keep interior on the RIGHT (clockwise in Y-down):
  // Top edge: (x, y) -> (x+1, y) if !has(x, y-1)
  // Right edge: (x+1, y) -> (x+1, y+1) if !has(x+1, y)
  // Bottom edge: (x+1, y+1) -> (x, y+1) if !has(x, y+1)
  // Left edge: (x, y+1) -> (x, y) if !has(x-1, y)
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
  const halfImgW = (w * mmPerPx) * 0.5;
  const halfImgH = (h * mmPerPx) * 0.5;

  const popNextEdge = (from: number, prevX: number, prevY: number): number | undefined => {
    const list = outgoing.get(from);
    if (!list || list.length === 0) return undefined;
    if (list.length === 1) {
      const next = list.pop()!;
      outgoing.delete(from);
      return next;
    }
    // Disambiguate saddle vertex by turning right (keeping interior tight)
    const fx = from % stride;
    const fy = (from - fx) / stride;
    const inDx = fx - prevX;
    const inDy = fy - prevY;
    // Prefer right turn: (inDx, inDy) rotated 90° CW in Y-down is (-inDy, inDx)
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
      // Remove collinear points immediately before converting to mm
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

  // Largest absolute area loop is outer contour; negative-signed interior loops are holes
  loops.sort((a, b) => polygonArea(b) - polygonArea(a));
  const outer = ensureCCW(loops[0]);
  const holes: Point[][] = [];
  for (let i = 1; i < loops.length; i++) {
    const hLoop = loops[i];
    if (polygonArea(hLoop) >= 0.4 && pointInPolygon(hLoop[0], outer)) {
      // Normalize hole winding opposite to outer
      holes.push(polygonSignedArea(hLoop) > 0 ? [...hLoop].reverse() : hLoop);
    }
  }

  return { outer, holes };
}

/**
 * Full Smart Image-to-Embroidery Trace Pipeline.
 * Designed specifically to solve common tracing failures:
 * - No muddy anti-aliasing fringe blobs
 * - Preserves white eyes & catchlights via border-only flood fill
 * - Automatically assigns micro-satin to small eyes/thin bands, tatami to wide fills, triple to thin lines
 */
export function traceImageDataToEmbroidery(
  sourceImageData: ImageData,
  options: ImageTraceOptions,
  fabric: FabricPreset,
  disabledLabels: Set<number> = new Set(),
  threadOverrides: Map<number, number> = new Map()
): ImageTraceResult {
  const { width: w, height: h, data } = sourceImageData;
  const mmPerPx = options.targetWidthMm / Math.max(1, w);
  const widthMm = options.targetWidthMm;
  const heightMm = h * mmPerPx;

  // 1. Edge-preserving smooth to clean JPEG noise without blurring outlines
  const smoothed = edgePreservingSmooth(data, w, h, 26);

  // 2. Border flood-fill background removal (keeps enclosed white eyes intact!)
  const mask = buildForegroundMask(
    smoothed,
    w,
    h,
    options.removeOuterBackground,
    options.bgTolerance
  );

  // 3. Perceptual CIELAB k-means++ color quantization
  const targetColors = options.mode === 'line_art' ? Math.min(3, options.maxColors) : options.maxColors;
  const { labels: rawLabels, centersRgb, centersLab } = quantizeLabKMeans(
    smoothed,
    mask,
    w,
    h,
    targetColors
  );

  // 4. Anti-aliasing defringe passes
  const labels = defringeLabels(rawLabels, w, h, options.defringeStrength);

  // Build quantized preview ImageData & palette info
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

  // In line_art mode, automatically disable light-colored clusters unless user overrides
  if (options.mode === 'line_art') {
    for (let i = 0; i < palette.length; i++) {
      if (centersLab[i] && centersLab[i][0] > 72 && !disabledLabels.has(i)) {
        palette[i].enabled = false;
      }
    }
  }

  const previewPixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (l >= 0 && palette[l]?.enabled) {
      const [r, g, b] = centersRgb[l];
      previewPixels[i * 4] = r;
      previewPixels[i * 4 + 1] = g;
      previewPixels[i * 4 + 2] = b;
      previewPixels[i * 4 + 3] = 255;
    } else {
      previewPixels[i * 4 + 3] = 0;
    }
  }
  const quantizedImageData = new ImageData(previewPixels, w, h);

  // 5. Extract connected components & clean speckles while protecting high-contrast details (eyes!)
  const workingLabels = new Int16Array(labels);
  for (let i = 0; i < workingLabels.length; i++) {
    const l = workingLabels[i];
    if (l >= 0 && !palette[l]?.enabled) workingLabels[i] = -1;
  }

  const comps = extractAndCleanComponents(
    workingLabels,
    centersLab,
    w,
    h,
    mmPerPx,
    options.minRegionMm2,
    options.protectDetails
  );

  // 6. Trace exact boundary loops, smooth, simplify, and assign smart stitch types
  const objects: EmbroideryObject[] = [];
  const simplifyEps = Math.max(0.18, mmPerPx * (0.65 + options.smoothness * 0.25));
  const smoothIters = Math.max(0, Math.min(3, Math.round(options.smoothness)));

  // Rotate tatami angles slightly per color cluster so adjacent fills catch light distinctly
  const angleCycle = [35, 125, 15, 75, 155, 55, 105, 170];

  for (let cIdx = 0; cIdx < comps.length; cIdx++) {
    const comp = comps[cIdx];
    const palItem = palette[comp.label];
    if (!palItem || !palItem.enabled) continue;

    const traced = traceComponentLoops(comp.pixels, w, h, mmPerPx);
    if (!traced) continue;

    const smoothOuter = simplifyPolyline(
      smoothPolygon(traced.outer, smoothIters, true, 68),
      simplifyEps,
      true
    );
    if (smoothOuter.length < 3) continue;

    const smoothHoles = traced.holes
      .map((hl) => simplifyPolyline(smoothPolygon(hl, Math.min(1, smoothIters), true, 68), simplifyEps, true))
      .filter((hl) => hl.length >= 3 && polygonArea(hl) > 0.5);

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
        threadIndex: palItem.threadIndex,
        closed: true,
        points: smoothOuter,
        holes: smoothHoles,
        stitch,
      });
      continue;
    }

    // Smart stitch type classification based on physical dimensions (mm)
    let stitchType: 'tatami' | 'satin_fill' | 'triple' = 'tatami';
    let isDetail = comp.isHighContrastDetail;

    if (metrics.avgWidth < 1.15 && metrics.area < 15) {
      // Ultra-thin line or tiny eyelash/whisker -> triple stitch
      stitchType = 'triple';
      isDetail = true;
    } else if (metrics.avgWidth <= 6.2 || metrics.area <= 26 || comp.isHighContrastDetail) {
      // Eyes, pupils, highlights, thin bands, cartoon outlines -> micro-satin fill!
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
      stitch.angleDeg = angleCycle[comp.label % angleCycle.length];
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
      threadIndex: palItem.threadIndex,
      closed: true,
      points: smoothOuter,
      holes: smoothHoles,
      stitch,
    });

    // Optional crisp outline around large main shapes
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
        threadIndex: 20, // Black outline
        closed: true,
        points: smoothOuter,
        holes: [],
        stitch: outlineStitch,
      });
    }
  }

  // Order layers automatically: large fills -> details (eyes/highlights) -> outlines
  const optimized = autoOptimizeLayerOrder(objects);

  return {
    objects: optimized,
    palette,
    quantizedImageData,
    widthMm,
    heightMm,
  };
}
