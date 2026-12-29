import type {
  EmbroideryObject,
  LockStitchMode,
  Point,
  StitchPoint,
  UnderlayType,
} from '../types/embroidery';
import {
  applyDirectionalPullCompensation,
  buildSatinRails,
  dist,
  ensureCCW,
  estimateShapeThickness,
  getBBox,
  offsetPolygon,
  pointInShape,
  polygonArea,
  resamplePolyline,
  rotatePoint,
  rotatePoints,
  scanlineSpans,
} from './geometry';

interface GeneratedSegment {
  points: Point[];
  isUnderlay: boolean;
  threadOverride?: number;
  forceStopBefore?: boolean;
}

/**
 * Generates tie-in lock stitches at the start of a stitch run so thread won't unravel.
 */
function addTieIn(pts: Point[], mode: LockStitchMode): Point[] {
  if (mode === 'none' || pts.length < 2) return pts;
  const p0 = pts[0];
  const p1 = pts[1];
  const d = dist(p0, p1);
  if (d < 0.05) return pts;
  const ux = (p1.x - p0.x) / d;
  const uy = (p1.y - p0.y) / d;
  const step = mode === 'firm' ? 0.55 : 0.4;
  const t1 = { x: p0.x + ux * Math.min(step, d * 0.5), y: p0.y + uy * Math.min(step, d * 0.5) };
  if (mode === 'firm') {
    const t2 = { x: p0.x + ux * Math.min(step * 1.8, d * 0.8), y: p0.y + uy * Math.min(step * 1.8, d * 0.8) };
    return [p0, t1, p0, t2, t1, ...pts.slice(1)];
  }
  return [p0, t1, p0, ...pts.slice(1)];
}

/**
 * Generates tie-off lock stitches at the end of a stitch run.
 */
function addTieOff(pts: Point[], mode: LockStitchMode): Point[] {
  if (mode === 'none' || pts.length < 2) return pts;
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  const d = dist(prev, last);
  if (d < 0.05) return pts;
  const ux = (prev.x - last.x) / d;
  const uy = (prev.y - last.y) / d;
  const step = mode === 'firm' ? 0.55 : 0.4;
  const b1 = { x: last.x + ux * Math.min(step, d * 0.5), y: last.y + uy * Math.min(step, d * 0.5) };
  if (mode === 'firm') {
    return [...pts, b1, last, b1, last];
  }
  return [...pts, b1, last];
}

/**
 * Subdivides a single horizontal scanline span [x1, x2] at rowY into brick-staggered tatami stitches.
 */
function subdivideTatamiSpan(
  x1: number,
  x2: number,
  rowY: number,
  rowIndex: number,
  stitchLength: number,
  stagger: number,
  reverse: boolean
): Point[] {
  const len = x2 - x1;
  if (len <= 0.1) return [];
  const targetLen = Math.max(1.2, Math.min(8.0, stitchLength));

  if (len <= targetLen * 1.15) {
    return reverse
      ? [
          { x: x2, y: rowY },
          { x: x1, y: rowY },
        ]
      : [
          { x: x1, y: rowY },
          { x: x2, y: rowY },
        ];
  }

  // Brick stagger pattern (3-row or 4-row cycle prevents visible vertical grooves)
  const cycle = stagger <= 0.26 ? 4 : stagger <= 0.35 ? 3 : 2;
  const offset = ((rowIndex % cycle) * stagger * targetLen) % targetLen;
  const xs: number[] = [x1];

  let cur = Math.floor((x1 - offset) / targetLen) * targetLen + offset;
  while (cur <= x1 + 0.55) cur += targetLen;
  while (cur < x2 - 0.55) {
    xs.push(cur);
    cur += targetLen;
  }
  xs.push(x2);

  if (reverse) xs.reverse();
  return xs.map((x) => ({ x, y: rowY }));
}

interface ScanRow {
  rowIndex: number;
  y: number;
  spans: Array<{ x1: number; x2: number; used: boolean }>;
}

/**
 * Builds tatami or micro-satin fill paths over a polygon with holes using region-chaining
 * to minimize unnecessary jumps and trims across holes/islands.
 */
function generateFillRows(
  outer: Point[],
  holes: Point[][],
  angleDeg: number,
  spacing: number,
  stitchLength: number,
  stagger: number,
  isSatinFill: boolean,
  autoSplitLength: number
): Point[][] {
  if (outer.length < 3) return [];
  const rad = (-angleDeg * Math.PI) / 180; // rotate shape so stitch lines become horizontal
  const invRad = -rad;

  const rotOuter = rotatePoints(outer, rad);
  const rotHoles = holes.map((h) => rotatePoints(h, rad));
  const bbox = getBBox(rotOuter);
  const rowStep = Math.max(0.22, spacing);

  const rows: ScanRow[] = [];
  let rowIndex = 0;
  for (let y = bbox.minY + rowStep * 0.5; y <= bbox.maxY - rowStep * 0.25; y += rowStep) {
    const spans = scanlineSpans(rotOuter, rotHoles, y).map(([x1, x2]) => ({
      x1,
      x2,
      used: false,
    }));
    if (spans.length > 0) {
      rows.push({ rowIndex, y, spans });
    }
    rowIndex++;
  }

  if (rows.length === 0) return [];

  const chains: Point[][] = [];

  // Region-chaining traversal: follow contiguous spans vertically without jumping over holes
  while (true) {
    // Find first unused span
    let startRowIdx = -1;
    let startSpanIdx = -1;
    for (let r = 0; r < rows.length; r++) {
      for (let s = 0; s < rows[r].spans.length; s++) {
        if (!rows[r].spans[s].used) {
          startRowIdx = r;
          startSpanIdx = s;
          break;
        }
      }
      if (startRowIdx !== -1) break;
    }
    if (startRowIdx === -1) break;

    const chainRot: Point[] = [];
    let r = startRowIdx;
    let curSpan = rows[r].spans[startSpanIdx];
    curSpan.used = true;
    let reverse = false;

    const appendSpan = (span: { x1: number; x2: number }, rowObj: ScanRow, rev: boolean) => {
      if (isSatinFill) {
        // Micro-satin / satin fill: crisp edge-to-edge swings with optional auto-split if wide
        const w = span.x2 - span.x1;
        if (w > autoSplitLength && autoSplitLength >= 3.0) {
          const splitPts = subdivideTatamiSpan(
            span.x1,
            span.x2,
            rowObj.y,
            rowObj.rowIndex,
            autoSplitLength * 0.65,
            0.33,
            rev
          );
          chainRot.push(...splitPts);
        } else {
          if (rev) {
            chainRot.push({ x: span.x2, y: rowObj.y }, { x: span.x1, y: rowObj.y });
          } else {
            chainRot.push({ x: span.x1, y: rowObj.y }, { x: span.x2, y: rowObj.y });
          }
        }
      } else {
        const pts = subdivideTatamiSpan(
          span.x1,
          span.x2,
          rowObj.y,
          rowObj.rowIndex,
          stitchLength,
          stagger,
          rev
        );
        chainRot.push(...pts);
      }
    };

    appendSpan(curSpan, rows[r], reverse);
    let curEndX = reverse ? curSpan.x1 : curSpan.x2;

    // Advance downward while an overlapping unused span exists on the immediate next row
    while (r + 1 < rows.length) {
      const nextRow = rows[r + 1];
      if (nextRow.y - rows[r].y > rowStep * 1.7) break;

      let bestIdx = -1;
      let bestScore = Infinity;
      let bestReverse: boolean = !reverse;

      for (let s = 0; s < nextRow.spans.length; s++) {
        const cand = nextRow.spans[s];
        if (cand.used) continue;
        const overlap = Math.min(curSpan.x2, cand.x2) - Math.max(curSpan.x1, cand.x1);
        if (overlap <= -rowStep * 0.4) continue;

        // Pick whichever endpoint of cand is closest to curEndX to avoid diagonal jumps across holes
        const dToLeft = Math.abs(cand.x1 - curEndX);
        const dToRight = Math.abs(cand.x2 - curEndX);
        const minJump = Math.min(dToLeft, dToRight);
        // Break chain if transitioning would cross a huge gap (> 3.2mm) around an eye/hole
        if (minJump > 3.2) continue;

        if (minJump < bestScore) {
          bestScore = minJump;
          bestIdx = s;
          bestReverse = dToRight < dToLeft;
        }
      }
      if (bestIdx === -1) break;

      r++;
      curSpan = nextRow.spans[bestIdx];
      curSpan.used = true;
      reverse = bestReverse;
      appendSpan(curSpan, nextRow, reverse);
      curEndX = reverse ? curSpan.x1 : curSpan.x2;
    }

    if (chainRot.length >= 2) {
      chains.push(rotatePoints(chainRot, invRad));
    }
  }

  return chains;
}

/**
 * Generates underlay segments for filled regions (edge run + orthogonal coarse tatami).
 */
function generateFillUnderlay(
  outer: Point[],
  holes: Point[][],
  angleDeg: number,
  underlay: UnderlayType,
  isSmallDetail: boolean
): GeneratedSegment[] {
  if (underlay === 'none' || outer.length < 3) return [];

  const area = polygonArea(outer);
  let effective: UnderlayType = underlay;
  if (effective === 'auto') {
    if (isSmallDetail || area < 18) {
      effective = area < 6 ? 'none' : 'center_run';
    } else if (area < 90) {
      effective = 'edge_run';
    } else {
      effective = 'edge_and_tatami';
    }
  }

  const segments: GeneratedSegment[] = [];

  if (effective === 'center_run') {
    // Single stabilizing centerline along the shape's major axis — only if shape is convex/solid along midline!
    const rad = (-angleDeg * Math.PI) / 180;
    const rot = rotatePoints(outer, rad);
    const bbox = getBBox(rot);
    const midX = (bbox.minX + bbox.maxX) * 0.5;
    const margin = Math.min(0.6, bbox.height * 0.18);
    if (bbox.height > margin * 2.2) {
      const pStart = rotatePoint({ x: midX, y: bbox.minY + margin }, -rad);
      const pEnd = rotatePoint({ x: midX, y: bbox.maxY - margin }, -rad);
      const pts = resamplePolyline([pStart, pEnd], 2.0, false);
      const allInside = pts.every((p) => pointInShape(p, outer, holes));
      if (pts.length >= 2 && allInside) {
        segments.push({ points: pts, isUnderlay: true });
      }
    }
    return segments;
  }

  if (effective === 'edge_run' || effective === 'edge_and_tatami') {
    const inset = offsetPolygon(outer, -0.45);
    if (inset.length >= 3 && polygonArea(inset) > 2) {
      const edgePts = resamplePolyline(inset, 2.5, true, 0.8);
      if (edgePts.length >= 3) {
        segments.push({ points: edgePts, isUnderlay: true });
      }
    }
  }

  if (effective === 'tatami_cross' || effective === 'edge_and_tatami') {
    const inset = offsetPolygon(outer, -0.55);
    if (inset.length >= 3 && polygonArea(inset) > 10) {
      const insetHoles = holes
        .map((h) => offsetPolygon(h, 0.45))
        .filter((h) => h.length >= 3);
      const crossChains = generateFillRows(
        inset,
        insetHoles,
        (angleDeg + 90) % 180,
        2.2,
        4.2,
        0.5,
        false,
        8.0
      );
      for (const ch of crossChains) {
        segments.push({ points: ch, isUnderlay: true });
      }
    }
  }

  return segments;
}

/**
 * Generates a professional Satin Column along a centerline path with:
 * - Automatic underlay (center_run / edge_run / zigzag) based on width
 * - Short stitches on tight inner curves to prevent needle bunching
 * - Auto-split on wide sections (> autoSplitLength)
 * - Pull compensation expanding width outward
 */
function generateSatinColumn(obj: EmbroideryObject): GeneratedSegment[] {
  const { stitch, closed } = obj;
  if (obj.points.length < 2) return [];

  const pullExtra = stitch.pullCompensation * 1.4; // pull narrows satin columns from both sides
  const effectiveWidth = Math.max(0.8, stitch.satinWidth + pullExtra);
  const spacing = Math.max(0.25, stitch.spacing);

  // Resample centerline at exact satin density spacing
  const denseCenter = resamplePolyline(
    obj.points.map((p) => ({
      ...p,
      width: p.width !== undefined ? p.width + pullExtra : effectiveWidth,
    })),
    spacing,
    closed,
    spacing * 0.75
  );

  if (denseCenter.length < 2) return [];

  const { left, right } = buildSatinRails(denseCenter, effectiveWidth, closed);
  const segments: GeneratedSegment[] = [];

  // 1. Underlay for satin column
  let underlayMode = stitch.underlay;
  if (underlayMode === 'auto') {
    if (effectiveWidth < 1.7) underlayMode = 'center_run';
    else if (effectiveWidth < 3.4) underlayMode = 'edge_run';
    else underlayMode = 'zigzag';
  }

  if (underlayMode === 'center_run') {
    const runPts = resamplePolyline(obj.points, 2.2, closed, 0.7);
    if (runPts.length >= 2) segments.push({ points: runPts, isUnderlay: true });
  } else if (underlayMode === 'edge_run') {
    const insetCenter = resamplePolyline(obj.points, 2.2, closed, 0.7);
    const { left: ul, right: ur } = buildSatinRails(insetCenter, Math.max(0.5, effectiveWidth * 0.55), closed);
    if (ul.length >= 2) segments.push({ points: ul, isUnderlay: true });
    if (ur.length >= 2) segments.push({ points: [...ur].reverse(), isUnderlay: true });
  } else if (underlayMode === 'zigzag' || underlayMode === 'edge_and_tatami') {
    const zzCenter = resamplePolyline(obj.points, 1.8, closed, 1.0);
    const { left: zl, right: zr } = buildSatinRails(zzCenter, Math.max(0.6, effectiveWidth * 0.65), closed);
    const zzPts: Point[] = [];
    for (let i = 0; i < zl.length; i++) {
      zzPts.push(i % 2 === 0 ? zl[i] : zr[i]);
    }
    if (zzPts.length >= 2) segments.push({ points: zzPts, isUnderlay: true });
  }

  // 2. Main satin cover stitches with Short Stitches & Auto-Split
  const coverPts: Point[] = [];
  let shortToggle = false;

  for (let i = 0; i < left.length; i++) {
    let L = left[i];
    let R = right[i];

    // Detect inner curve crowding for Short Stitches
    if (stitch.shortStitches && i > 0) {
      const dLeft = dist(left[i - 1], L);
      const dRight = dist(right[i - 1], R);
      const threshold = spacing * 0.52;
      if (dLeft < threshold && dRight > threshold * 1.1) {
        shortToggle = !shortToggle;
        if (shortToggle) {
          // Pull back 28% from the crowded left edge
          L = { x: L.x * 0.72 + R.x * 0.28, y: L.y * 0.72 + R.y * 0.28 };
        }
      } else if (dRight < threshold && dLeft > threshold * 1.1) {
        shortToggle = !shortToggle;
        if (shortToggle) {
          R = { x: R.x * 0.72 + L.x * 0.28, y: R.y * 0.72 + L.y * 0.28 };
        }
      } else {
        shortToggle = false;
      }
    }

    const spanW = dist(L, R);
    const splitMax = Math.max(3.5, stitch.autoSplitLength);

    if (spanW > splitMax) {
      // Auto-split wide satin swing with brick-staggered needle drop
      const splitRatio = i % 2 === 0 ? 0.42 : 0.58;
      const mid = {
        x: L.x + (R.x - L.x) * splitRatio,
        y: L.y + (R.y - L.y) * splitRatio,
      };
      coverPts.push(L, mid, R);
    } else {
      coverPts.push(L, R);
    }
  }

  if (coverPts.length >= 2) {
    segments.push({ points: coverPts, isUnderlay: false });
  }

  return segments;
}

/**
 * Generates running or triple (bean) stitch path.
 */
function generateRunningOrTriple(obj: EmbroideryObject, isTriple: boolean): GeneratedSegment[] {
  if (obj.points.length < 2) return [];
  const step = Math.max(0.8, obj.stitch.stitchLength);
  const resampled = resamplePolyline(obj.points, step, obj.closed, 0.6);
  if (resampled.length < 2) return [];

  if (!isTriple) {
    return [{ points: resampled, isUnderlay: false }];
  }

  // Triple (Bean) stitch: A -> B -> A -> B for crisp dark outlines, mouths, whiskers
  const bean: Point[] = [resampled[0]];
  for (let i = 1; i < resampled.length; i++) {
    const a = resampled[i - 1];
    const b = resampled[i];
    bean.push(b, a, b);
  }
  return [{ points: bean, isUnderlay: false }];
}

/**
 * Generates Cross-Stitch grid filling a closed polygon.
 */
function generateCrossStitch(obj: EmbroideryObject): GeneratedSegment[] {
  if (obj.points.length < 3) return [];
  const outer = ensureCCW(obj.points);
  const bbox = getBBox(outer);
  const cell = Math.max(1.4, obj.stitch.crossSize || 2.5);
  const pts: Point[] = [];

  const startX = Math.floor(bbox.minX / cell) * cell;
  const startY = Math.floor(bbox.minY / cell) * cell;

  let rowDir = 1;
  for (let y = startY; y < bbox.maxY; y += cell) {
    const rowCells: number[] = [];
    for (let x = startX; x < bbox.maxX; x += cell) {
      const cx = x + cell * 0.5;
      const cy = y + cell * 0.5;
      if (pointInShape({ x: cx, y: cy }, outer, obj.holes)) {
        rowCells.push(x);
      }
    }
    if (rowCells.length === 0) continue;
    if (rowDir < 0) rowCells.reverse();

    // First half-crosses across row, then return crosses for clean back
    for (const x of rowCells) {
      pts.push({ x, y }, { x: x + cell, y: y + cell }, { x, y: y + cell }, { x: x + cell, y });
    }
    rowDir *= -1;
  }

  return pts.length >= 2 ? [{ points: pts, isUnderlay: false }] : [];
}

/**
 * Generates 3-step Applique sequence:
 * 1. Placement line (running stitch)
 * 2. Tackdown line (running/zigzag) after a stop
 * 3. Satin cover border after a stop
 */
function generateApplique(obj: EmbroideryObject): GeneratedSegment[] {
  if (obj.points.length < 3) return [];
  const placement = resamplePolyline(obj.points, 2.5, true, 0.8);
  const tackdown = resamplePolyline(obj.points, 2.0, true, 0.8);
  const satinObj: EmbroideryObject = {
    ...obj,
    closed: true,
    stitch: {
      ...obj.stitch,
      type: 'satin',
      satinWidth: Math.max(2.6, obj.stitch.satinWidth || 3.2),
      underlay: 'edge_run',
    },
  };
  const satinCover = generateSatinColumn(satinObj);

  return [
    { points: placement, isUnderlay: true, threadOverride: 64 },
    { points: tackdown, isUnderlay: true, threadOverride: 64, forceStopBefore: true },
    ...satinCover.map((seg, idx) => ({
      ...seg,
      forceStopBefore: idx === 0,
    })),
  ];
}

/**
 * Main per-object stitch compiler. Accepts optional extraCutouts (from larger overlapping
 * layers above) to prevent thread buildup while preserving small detail layers like eyes.
 */
export function generateStitchesForObject(
  obj: EmbroideryObject,
  extraCutouts: Point[][] = []
): StitchPoint[] {
  if (!obj.visible || obj.points.length < 2) return [];

  let segments: GeneratedSegment[] = [];
  const { stitch } = obj;

  if (stitch.type === 'tatami' || stitch.type === 'satin_fill') {
    const outerRaw = ensureCCW(obj.points);
    const isSatinFill = stitch.type === 'satin_fill';

    // Apply directional pull compensation so fill meets outline without white gaps
    const compensatedOuter = applyDirectionalPullCompensation(
      outerRaw,
      stitch.pullCompensation,
      stitch.angleDeg
    );

    // Combine explicit holes + automatic cutouts from large overlying layers
    const allHoles = [...obj.holes, ...extraCutouts];

    // If shape is small/narrow and user didn't explicitly pick tatami, guide angle cleanly
    let angle = stitch.angleDeg;
    if (isSatinFill && Number.isNaN(angle)) {
      angle = estimateShapeThickness(outerRaw, obj.holes).dominantAngleDeg;
    }

    // 1. Underlay
    segments.push(
      ...generateFillUnderlay(
        compensatedOuter,
        allHoles,
        angle,
        stitch.underlay,
        Boolean(stitch.isDetailPart || isSatinFill)
      )
    );

    // 2. Main fill chains
    const chains = generateFillRows(
      compensatedOuter,
      allHoles,
      angle,
      stitch.spacing,
      stitch.stitchLength,
      stitch.stagger,
      isSatinFill,
      stitch.autoSplitLength
    );
    for (const ch of chains) {
      segments.push({ points: ch, isUnderlay: false });
    }
  } else if (stitch.type === 'satin') {
    segments = generateSatinColumn(obj);
  } else if (stitch.type === 'running') {
    segments = generateRunningOrTriple(obj, false);
  } else if (stitch.type === 'triple') {
    segments = generateRunningOrTriple(obj, true);
  } else if (stitch.type === 'cross_stitch') {
    segments = generateCrossStitch(obj);
  } else if (stitch.type === 'applique') {
    segments = generateApplique(obj);
  }

  // Convert segments into StitchPoint stream with lock stitches & clean inter-segment transitions
  const out: StitchPoint[] = [];
  let prevEnd: Point | null = null;

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    if (seg.points.length < 2) continue;

    const threadIndex = seg.threadOverride ?? obj.threadIndex;

    if (seg.forceStopBefore && out.length > 0) {
      out.push({
        x: prevEnd ? prevEnd.x : seg.points[0].x,
        y: prevEnd ? prevEnd.y : seg.points[0].y,
        command: 'color_change',
        threadIndex,
        objectId: obj.id,
      });
    }

    let pts = seg.points;
    if (!seg.isUnderlay) {
      // Apply tie-in on first cover segment or after a jump
      const needJump = prevEnd !== null && dist(prevEnd, pts[0]) > 2.2;
      if (sIdx === 0 || needJump || seg.forceStopBefore) {
        pts = addTieIn(pts, stitch.lockStitch);
      }
      const nextSeg = segments[sIdx + 1];
      const nextNeedsJump = !nextSeg || nextSeg.forceStopBefore || dist(pts[pts.length - 1], nextSeg.points[0]) > 2.2;
      if (nextNeedsJump) {
        pts = addTieOff(pts, stitch.lockStitch);
      }
    }

    // Connect from previous segment in same object
    if (prevEnd !== null) {
      const gap = dist(prevEnd, pts[0]);
      if (gap > 2.2) {
        // Jump & trim for clean back
        out.push({
          x: pts[0].x,
          y: pts[0].y,
          command: 'jump',
          threadIndex,
          objectId: obj.id,
        });
      } else if (gap > 0.4) {
        // Short travel stitch hidden under subsequent stitches
        out.push({
          x: pts[0].x,
          y: pts[0].y,
          command: 'stitch',
          threadIndex,
          objectId: obj.id,
          isUnderlay: true,
        });
      }
    } else {
      out.push({
        x: pts[0].x,
        y: pts[0].y,
        command: 'jump',
        threadIndex,
        objectId: obj.id,
      });
    }

    for (const p of pts) {
      out.push({
        x: p.x,
        y: p.y,
        command: 'stitch',
        threadIndex,
        objectId: obj.id,
        isUnderlay: seg.isUnderlay,
      });
    }
    prevEnd = pts[pts.length - 1];
  }

  return out;
}
