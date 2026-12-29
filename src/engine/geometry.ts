import type { Point } from '../types/embroidery';

export function dist(a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.hypot(dx, dy);
}

export function polylineLength(pts: Point[], closed = false): number {
  if (pts.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += dist(pts[i - 1], pts[i]);
  }
  if (closed && pts.length > 2) {
    total += dist(pts[pts.length - 1], pts[0]);
  }
  return total;
}

export function polygonSignedArea(pts: Point[]): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

export function polygonArea(pts: Point[]): number {
  return Math.abs(polygonSignedArea(pts));
}

export function ensureCCW(pts: Point[]): Point[] {
  // In screen/embroidery coords (Y down), positive signed area is clockwise, negative is CCW.
  // Normalize outer rings to positive signed area (consistent winding)
  if (polygonSignedArea(pts) < 0) {
    return [...pts].reverse();
  }
  return pts;
}

export function polygonCentroid(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / pts.length, y: y / pts.length };
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export function getBBox(pts: Point[]): BBox {
  if (pts.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function bboxesOverlap(a: BBox, b: BBox, margin = 0): boolean {
  return (
    a.minX - margin <= b.maxX &&
    a.maxX + margin >= b.minX &&
    a.minY - margin <= b.maxY &&
    a.maxY + margin >= b.minY
  );
}

export function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInShape(p: Point, outer: Point[], holes: Point[][] = []): boolean {
  if (!pointInPolygon(p, outer)) return false;
  for (const hole of holes) {
    if (pointInPolygon(p, hole)) return false;
  }
  return true;
}

export function rotatePoint(p: Point, angleRad: number): Point {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: p.x * c - p.y * s,
    y: p.x * s + p.y * c,
    width: p.width,
  };
}

export function rotatePoints(pts: Point[], angleRad: number): Point[] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return pts.map((p) => ({
    x: p.x * c - p.y * s,
    y: p.x * s + p.y * c,
    width: p.width,
  }));
}

// Ramer-Douglas-Peucker simplification
export function simplifyPolyline(pts: Point[], epsilon: number, closed = false): Point[] {
  if (pts.length <= 2) return pts;
  const working = closed ? [...pts, pts[0]] : pts;

  const perpDist = (p: Point, a: Point, b: Point): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-12) return dist(p, a);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };

  const rdp = (arr: Point[], start: number, end: number): Point[] => {
    let maxD = 0;
    let index = start;
    for (let i = start + 1; i < end; i++) {
      const d = perpDist(arr[i], arr[start], arr[end]);
      if (d > maxD) {
        maxD = d;
        index = i;
      }
    }
    if (maxD > epsilon) {
      const left = rdp(arr, start, index);
      const right = rdp(arr, index, end);
      return [...left.slice(0, -1), ...right];
    }
    return [arr[start], arr[end]];
  };

  const result = rdp(working, 0, working.length - 1);
  if (closed && result.length > 1) {
    result.pop();
  }
  return result;
}

// Corner-preserving Chaikin smoothing so sharp corners stay crisp while jagged edges smooth out
export function smoothPolygon(
  pts: Point[],
  iterations = 1,
  closed = true,
  cornerAngleDeg = 65
): Point[] {
  if (pts.length < 3 || iterations <= 0) return pts;
  let current = pts;
  const cosThreshold = Math.cos(((180 - cornerAngleDeg) * Math.PI) / 180);

  for (let iter = 0; iter < iterations; iter++) {
    const next: Point[] = [];
    const n = current.length;

    const isSharpCorner = (idx: number): boolean => {
      if (!closed && (idx === 0 || idx === n - 1)) return true;
      const prev = current[(idx - 1 + n) % n];
      const curr = current[idx];
      const nxt = current[(idx + 1) % n];
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = nxt.x - curr.x;
      const v2y = nxt.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) return false;
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      return dot < cosThreshold;
    };

    if (closed) {
      for (let i = 0; i < n; i++) {
        const a = current[i];
        const b = current[(i + 1) % n];
        if (isSharpCorner(i)) {
          next.push(a);
          next.push({
            x: a.x * 0.25 + b.x * 0.75,
            y: a.y * 0.25 + b.y * 0.75,
            width: a.width !== undefined && b.width !== undefined ? a.width * 0.25 + b.width * 0.75 : a.width,
          });
        } else {
          next.push({
            x: a.x * 0.75 + b.x * 0.25,
            y: a.y * 0.75 + b.y * 0.25,
            width: a.width !== undefined && b.width !== undefined ? a.width * 0.75 + b.width * 0.25 : a.width,
          });
          next.push({
            x: a.x * 0.25 + b.x * 0.75,
            y: a.y * 0.25 + b.y * 0.75,
            width: a.width !== undefined && b.width !== undefined ? a.width * 0.25 + b.width * 0.75 : b.width,
          });
        }
      }
    } else {
      next.push(current[0]);
      for (let i = 0; i < n - 1; i++) {
        const a = current[i];
        const b = current[i + 1];
        if (i > 0) {
          next.push({
            x: a.x * 0.75 + b.x * 0.25,
            y: a.y * 0.75 + b.y * 0.25,
            width: a.width !== undefined && b.width !== undefined ? a.width * 0.75 + b.width * 0.25 : a.width,
          });
        }
        if (i < n - 2) {
          next.push({
            x: a.x * 0.25 + b.x * 0.75,
            y: a.y * 0.25 + b.y * 0.75,
            width: a.width !== undefined && b.width !== undefined ? a.width * 0.25 + b.width * 0.75 : b.width,
          });
        }
      }
      next.push(current[n - 1]);
    }
    current = next;
  }
  return current;
}

/**
 * Polygon offset (positive = expand outward, negative = inset inward).
 * Used for underlay insetting and overlap margin trimming.
 * Includes miter clamping so sharp corners don't spike.
 */
export function offsetPolygon(pts: Point[], delta: number): Point[] {
  if (pts.length < 3 || Math.abs(delta) < 1e-4) return pts;
  const poly = ensureCCW(pts);
  const n = poly.length;
  const result: Point[] = [];
  const maxMiter = Math.abs(delta) * 2.2;

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const l1 = Math.hypot(e1x, e1y);
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l2 = Math.hypot(e2x, e2y);

    if (l1 < 1e-6 || l2 < 1e-6) {
      result.push({ x: curr.x, y: curr.y });
      continue;
    }

    // With positive signed area in Y-down coordinates, outward normal for edge (dx, dy) is (dy, -dx)
    const n1x = e1y / l1;
    const n1y = -e1x / l1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;

    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-5) {
      result.push({ x: curr.x + n1x * delta, y: curr.y + n1y * delta });
      continue;
    }
    bx /= bl;
    by /= bl;
    const denom = bx * n1x + by * n1y;
    let scale = Math.abs(denom) > 0.45 ? delta / denom : delta * 1.4;
    if (Math.abs(scale) > maxMiter) {
      scale = Math.sign(scale) * maxMiter;
    }
    const cand = { x: curr.x + bx * scale, y: curr.y + by * scale };
    // For inward insets (underlay / cutout), never allow a vertex to spike outside the original polygon!
    if (delta < 0 && !pointInPolygon(cand, poly)) {
      const safe = { x: curr.x + bx * (delta * 0.45), y: curr.y + by * (delta * 0.45) };
      result.push(pointInPolygon(safe, poly) ? safe : { x: curr.x, y: curr.y });
    } else {
      result.push(cand);
    }
  }

  // If inset collapsed the polygon (inverted winding or tiny area), return empty
  if (delta < 0 && polygonSignedArea(result) <= 0.1) {
    return [];
  }
  return result;
}

/**
 * Directional pull compensation: expands polygon primarily along the stitch direction
 * (where fabric pulls inward under thread tension), preventing white gaps between fill and outline!
 */
export function applyDirectionalPullCompensation(
  pts: Point[],
  pullMm: number,
  angleDeg: number
): Point[] {
  if (pts.length < 3 || Math.abs(pullMm) < 1e-4) return pts;
  const poly = ensureCCW(pts);
  const rad = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const n = poly.length;
  const out: Point[] = [];

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const l1 = Math.hypot(e1x, e1y) || 1;
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l2 = Math.hypot(e2x, e2y) || 1;

    const nx = (e1y / l1 + e2y / l2) * 0.5;
    const ny = (-e1x / l1 - e2x / l2) * 0.5;
    const nl = Math.hypot(nx, ny);
    if (nl < 1e-5) {
      out.push({ x: curr.x, y: curr.y });
      continue;
    }
    const unx = nx / nl;
    const uny = ny / nl;

    // Project outward normal onto stitch axis (ux, uy)
    const proj = unx * ux + uny * uy;
    // Pull happens primarily along stitch axis; apply slight perpendicular stability too
    const shiftX = ux * proj * pullMm + unx * pullMm * 0.12;
    const shiftY = uy * proj * pullMm + uny * pullMm * 0.12;
    out.push({ x: curr.x + shiftX, y: curr.y + shiftY });
  }
  return out;
}

/**
 * Resample polyline into evenly spaced points with adaptive detail preservation on curves
 */
export function resamplePolyline(
  pts: Point[],
  stepMm: number,
  closed = false,
  minCurveStepMm = 0.6
): Point[] {
  if (pts.length < 2) return pts;
  const src = closed ? [...pts, pts[0]] : pts;
  const out: Point[] = [src[0]];

  for (let i = 0; i < src.length - 1; i++) {
    const a = src[i];
    const b = src[i + 1];
    const segLen = dist(a, b);
    if (segLen < 1e-4) continue;

    // Detect sharp turn at vertex b to tighten stitch length near curves
    let effectiveStep = stepMm;
    if (i < src.length - 2) {
      const c = src[i + 2];
      const v1x = b.x - a.x;
      const v1y = b.y - a.y;
      const v2x = c.x - b.x;
      const v2y = c.y - b.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
        const turnAngle = Math.acos(dot); // radians
        if (turnAngle > 0.35) {
          effectiveStep = Math.max(minCurveStepMm, stepMm * (1 - Math.min(0.65, turnAngle / Math.PI)));
        }
      }
    }

    const steps = Math.max(1, Math.ceil(segLen / effectiveStep));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const w =
        a.width !== undefined && b.width !== undefined
          ? a.width + (b.width - a.width) * t
          : a.width ?? b.width;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        width: w,
      });
    }
  }
  return out;
}

/**
 * Scanline intersection with polygon + holes at horizontal line y = scanY.
 * Returns sorted pairs of [xStart, xEnd] representing solid interior spans.
 */
export function scanlineSpans(
  outer: Point[],
  holes: Point[][],
  scanY: number
): Array<[number, number]> {
  const crossings: number[] = [];
  const rings = [outer, ...holes];

  for (const ring of rings) {
    const n = ring.length;
    if (n < 3) continue;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = ring[j];
      const b = ring[i];
      if ((a.y <= scanY && b.y > scanY) || (b.y <= scanY && a.y > scanY)) {
        const t = (scanY - a.y) / (b.y - a.y);
        crossings.push(a.x + t * (b.x - a.x));
      }
    }
  }

  crossings.sort((a, b) => a - b);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i + 1 < crossings.length; i += 2) {
    const x1 = crossings[i];
    const x2 = crossings[i + 1];
    if (x2 - x1 > 0.08) {
      spans.push([x1, x2]);
    }
  }
  return spans;
}

/**
 * Estimate characteristic thickness (approximate maximum inscribed diameter) of a polygon.
 * Crucial for deciding whether a traced region is a thin line, satin column/eye, or tatami fill!
 */
export function estimateShapeThickness(outer: Point[], holes: Point[][] = []): {
  area: number;
  perimeter: number;
  avgWidth: number;
  minDim: number;
  maxDim: number;
  dominantAngleDeg: number;
} {
  const area = Math.max(0, polygonArea(outer) - holes.reduce((acc, h) => acc + polygonArea(h), 0));
  const perimeter = polylineLength(outer, true);
  const bbox = getBBox(outer);
  const minDim = Math.min(bbox.width, bbox.height);
  const maxDim = Math.max(bbox.width, bbox.height);
  // Hydraulic diameter approximation for ribbon/band width: 2 * Area / (Perimeter / 2) = 4*Area/Perimeter
  // For a long thin rectangle of length L and width W: 2*Area / (Perimeter/2) ≈ 2*W; so true width ≈ 2*Area / (Perimeter/2) * 0.5 = 2*Area/Perimeter
  const ribbonWidth = perimeter > 0.01 ? (2 * area) / perimeter : minDim;
  const avgWidth = Math.min(minDim, ribbonWidth * 1.35);

  // Principal axis via covariance of vertices (for optimal satin angle on elongated shapes / eyes)
  const c = polygonCentroid(outer);
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (const p of outer) {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }
  const majorAngleRad = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  // Satin stitches run PERPENDICULAR to the major axis
  let perpDeg = ((majorAngleRad * 180) / Math.PI + 90) % 180;
  if (perpDeg < 0) perpDeg += 180;

  return {
    area,
    perimeter,
    avgWidth,
    minDim,
    maxDim,
    dominantAngleDeg: Math.round(perpDeg),
  };
}

/**
 * Generate left and right rails for a stroked satin column from a centerline path.
 * Supports variable width (Apple Pencil pressure) and miter-clamped corners.
 */
export function buildSatinRails(
  centerline: Point[],
  defaultWidth: number,
  closed: boolean
): { left: Point[]; right: Point[] } {
  const n = centerline.length;
  if (n < 2) return { left: [], right: [] };

  const left: Point[] = [];
  const right: Point[] = [];

  for (let i = 0; i < n; i++) {
    const curr = centerline[i];
    const halfW = (curr.width ?? defaultWidth) * 0.5;

    let tx = 0;
    let ty = 0;

    if (closed) {
      const prev = centerline[(i - 1 + n) % n];
      const next = centerline[(i + 1) % n];
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const l1 = Math.hypot(v1x, v1y) || 1;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l2 = Math.hypot(v2x, v2y) || 1;
      tx = v1x / l1 + v2x / l2;
      ty = v1y / l1 + v2y / l2;
    } else if (i === 0) {
      tx = centerline[1].x - curr.x;
      ty = centerline[1].y - curr.y;
    } else if (i === n - 1) {
      tx = curr.x - centerline[n - 2].x;
      ty = curr.y - centerline[n - 2].y;
    } else {
      const prev = centerline[i - 1];
      const next = centerline[i + 1];
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const l1 = Math.hypot(v1x, v1y) || 1;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l2 = Math.hypot(v2x, v2y) || 1;
      tx = v1x / l1 + v2x / l2;
      ty = v1y / l1 + v2y / l2;
    }

    const tl = Math.hypot(tx, ty);
    if (tl < 1e-5) {
      const prev = centerline[(i - 1 + n) % n];
      tx = curr.x - prev.x || 1;
      ty = curr.y - prev.y || 0;
    }
    const len = Math.hypot(tx, ty) || 1;
    // Normal perpendicular to tangent
    const nx = -ty / len;
    const ny = tx / len;

    // Slight miter adjustment on corners, clamped to 1.45x halfWidth to avoid spikes
    let miterScale = 1.0;
    if (closed || (i > 0 && i < n - 1)) {
      const prev = centerline[(i - 1 + n) % n];
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const l1 = Math.hypot(v1x, v1y);
      if (l1 > 1e-5) {
        const n1x = -v1y / l1;
        const n1y = v1x / l1;
        const cosHalf = Math.abs(nx * n1x + ny * n1y);
        if (cosHalf > 0.35) {
          miterScale = Math.min(1.45, 1 / cosHalf);
        }
      }
    }

    const hw = halfW * miterScale;
    left.push({ x: curr.x + nx * hw, y: curr.y + ny * hw });
    right.push({ x: curr.x - nx * hw, y: curr.y - ny * hw });
  }

  return { left, right };
}
