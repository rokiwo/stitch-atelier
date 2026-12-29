import type {
  ColorBlockSummary,
  CompiledPattern,
  DensityCell,
  DiagnosticIssue,
  EmbroideryObject,
  HoopPreset,
  Point,
  StitchPoint,
} from '../types/embroidery';
import {
  bboxesOverlap,
  dist,
  getBBox,
  offsetPolygon,
  polygonArea,
} from './geometry';
import { generateStitchesForObject } from './stitchGenerator';

const OVERLAP_CUTOUT_MIN_AREA_MM2 = 22.0; // Small eyes/highlights (<= 22mm^2) stay on top without cutting base!
const OVERLAP_MARGIN_MM = 0.35; // Keep 0.35mm overlap under upper shape so fabric pull never causes white gaps
const MAX_SAFE_STITCH_MM = 9.5; // Brother machines accept up to 12.1mm, 9.5mm prevents snagging

/**
 * Filter dangerously short stitches (< minStitchMm) except intentional tie-in/tie-off lock stitches,
 * and automatically subdivide excessively long stitches (> MAX_SAFE_STITCH_MM).
 */
function sanitizeStitchStream(
  raw: StitchPoint[],
  minStitchMm = 0.35
): StitchPoint[] {
  const cleaned: StitchPoint[] = [];

  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (s.command !== 'stitch') {
      cleaned.push(s);
      continue;
    }

    const prev = cleaned.length > 0 ? cleaned[cleaned.length - 1] : null;
    if (!prev || prev.command !== 'stitch') {
      cleaned.push(s);
      continue;
    }

    const d = Math.hypot(s.x - prev.x, s.y - prev.y);

    // Filter ultra-tiny duplicates (< 0.12mm) always, and < minStitchMm when not near start/end of run
    const isNearRunBoundary =
      i < 4 ||
      i > raw.length - 5 ||
      raw[i - 1]?.command !== 'stitch' ||
      raw[i + 1]?.command !== 'stitch';

    if (d < 0.12) continue;
    if (!isNearRunBoundary && d < minStitchMm) continue;

    // Split overly long stitches into safe steps
    if (d > MAX_SAFE_STITCH_MM) {
      const steps = Math.ceil(d / 6.5);
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        cleaned.push({
          ...s,
          x: prev.x + (s.x - prev.x) * t,
          y: prev.y + (s.y - prev.y) * t,
        });
      }
      continue;
    }

    cleaned.push(s);
  }

  return cleaned;
}

/**
 * Reorders objects for real-machine sewing reliability:
 * 1. Large base fills first (largest area -> medium)
 * 2. Detail fills (eyes, cheeks, highlights) next
 * 3. Outlines (satin / running / triple) last so borders are crisp on top
 * Groups consecutive same-color objects within each priority tier to minimize color changes!
 */
export function autoOptimizeLayerOrder(objects: EmbroideryObject[]): EmbroideryObject[] {
  const tierOf = (o: EmbroideryObject): number => {
    if (o.stitch.type === 'applique') return 0;
    if (o.stitch.type === 'tatami' || o.stitch.type === 'cross_stitch') {
      return o.stitch.isDetailPart ? 2 : 1;
    }
    if (o.stitch.type === 'satin_fill') return 2;
    // Outlines (satin, running, triple) sew last so they frame the fills cleanly
    return 3;
  };

  const withMeta = objects.map((obj, idx) => ({
    obj,
    idx,
    tier: tierOf(obj),
    area: obj.closed ? polygonArea(obj.points) : 0,
  }));

  // Group by thread color within each tier (ordered by total area of that color descending)
  // so the Brother machine sews all fills of one thread color before asking for a thread change!
  const tierColorArea = new Map<string, number>();
  for (const m of withMeta) {
    const key = `${m.tier}:${m.obj.threadIndex}`;
    tierColorArea.set(key, (tierColorArea.get(key) ?? 0) + m.area);
  }

  withMeta.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.obj.threadIndex !== b.obj.threadIndex) {
      const ca = tierColorArea.get(`${a.tier}:${a.obj.threadIndex}`) ?? 0;
      const cb = tierColorArea.get(`${b.tier}:${b.obj.threadIndex}`) ?? 0;
      if (Math.abs(cb - ca) > 1) return cb - ca;
      return a.obj.threadIndex - b.obj.threadIndex;
    }
    return b.area - a.area;
  });

  return withMeta.map((m) => m.obj);
}

/**
 * Compiles all visible EmbroideryObjects into a complete machine-ready stitch pattern,
 * including automatic overlap cutout (while protecting small eyes/details), color change insertion,
 * density heatmap, and pre-flight quality diagnostics.
 */
export function compilePattern(
  objects: EmbroideryObject[],
  hoop: HoopPreset
): CompiledPattern {
  const visibleObjects = objects.filter((o) => o.visible && o.points.length >= 2);
  const bboxes = visibleObjects.map((o) => getBBox(o.points));
  const areas = visibleObjects.map((o) => (o.closed ? polygonArea(o.points) : 0));

  const allStitches: StitchPoint[] = [];
  const colorBlocks: ColorBlockSummary[] = [];
  let currentThread: number | null = null;
  let currentBlockStart = 0;
  let currentBlockNames: string[] = [];

  const finalizeBlock = (endIdx: number) => {
    if (currentThread === null) return;
    let stitchCount = 0;
    for (let i = currentBlockStart; i < endIdx; i++) {
      if (allStitches[i].command === 'stitch') stitchCount++;
    }
    if (stitchCount > 0) {
      colorBlocks.push({
        blockIndex: colorBlocks.length,
        threadIndex: currentThread,
        stitchCount,
        startIndex: currentBlockStart,
        endIndex: endIdx,
        objectNames: [...new Set(currentBlockNames)],
      });
    }
  };

  for (let i = 0; i < visibleObjects.length; i++) {
    const obj = visibleObjects[i];

    // Collect cutouts from overlying large solid shapes (skip small eyes/details!)
    const extraCutouts: Point[][] = [];
    if (obj.closed && obj.stitch.type === 'tatami') {
      for (let j = i + 1; j < visibleObjects.length; j++) {
        const upper = visibleObjects[j];
        if (!upper.closed) continue;
        if (!upper.stitch.removeOverlap || upper.stitch.isDetailPart) continue;
        if (upper.stitch.type !== 'tatami' && upper.stitch.type !== 'satin_fill') continue;
        if (areas[j] < OVERLAP_CUTOUT_MIN_AREA_MM2) continue;
        if (!bboxesOverlap(bboxes[i], bboxes[j], -0.2)) continue;

        // Inset upper shape by OVERLAP_MARGIN_MM so base still slightly tucks under upper shape
        const cutout = offsetPolygon(upper.points, -OVERLAP_MARGIN_MM);
        if (cutout.length >= 3 && polygonArea(cutout) > 8) {
          extraCutouts.push(cutout);
        }
      }
    }

    const objStitchesRaw = generateStitchesForObject(obj, extraCutouts);
    const objStitches = sanitizeStitchStream(objStitchesRaw, obj.stitch.minStitchLength);
    if (objStitches.length === 0) continue;

    for (const st of objStitches) {
      if (st.command === 'color_change') {
        finalizeBlock(allStitches.length);
        allStitches.push(st);
        currentThread = st.threadIndex;
        currentBlockStart = allStitches.length;
        currentBlockNames = [obj.name];
        continue;
      }

      if (currentThread === null) {
        currentThread = st.threadIndex;
        currentBlockStart = allStitches.length;
        currentBlockNames = [obj.name];
      } else if (st.threadIndex !== currentThread) {
        const last = allStitches[allStitches.length - 1];
        finalizeBlock(allStitches.length);
        allStitches.push({
          x: last ? last.x : st.x,
          y: last ? last.y : st.y,
          command: 'color_change',
          threadIndex: st.threadIndex,
          objectId: obj.id,
        });
        currentThread = st.threadIndex;
        currentBlockStart = allStitches.length;
        currentBlockNames = [obj.name];
      } else if (!currentBlockNames.includes(obj.name)) {
        currentBlockNames.push(obj.name);
      }

      allStitches.push(st);
    }
  }

  finalizeBlock(allStitches.length);

  if (allStitches.length > 0) {
    const last = allStitches[allStitches.length - 1];
    allStitches.push({
      x: last.x,
      y: last.y,
      command: 'end',
      threadIndex: last.threadIndex,
    });
  }

  // Compute bounds, stats, density heatmap (1mm x 1mm grid), and pre-flight diagnostics
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let totalStitches = 0;
  let jumpCount = 0;
  let trimCount = 0;
  let colorChanges = 0;
  let threadLengthMm = 0;
  let shortClusterCount = 0;

  const densityMap = new Map<string, { gx: number; gy: number; count: number }>();
  let prevStitch: StitchPoint | null = null;

  for (const s of allStitches) {
    if (s.command === 'stitch') {
      totalStitches++;
      if (s.x < minX) minX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.x > maxX) maxX = s.x;
      if (s.y > maxY) maxY = s.y;

      const gx = Math.floor(s.x);
      const gy = Math.floor(s.y);
      const key = `${gx},${gy}`;
      const cell = densityMap.get(key);
      if (cell) cell.count++;
      else densityMap.set(key, { gx, gy, count: 1 });

      if (prevStitch && prevStitch.command === 'stitch') {
        const d = dist(prevStitch, s);
        threadLengthMm += d * 1.45; // includes bobbin + fabric thickness consumption factor
        if (d < 0.32) shortClusterCount++;
      }
      prevStitch = s;
    } else if (s.command === 'jump') {
      jumpCount++;
      if (prevStitch && dist(prevStitch, s) > 4.0) trimCount++;
      prevStitch = s;
    } else if (s.command === 'color_change') {
      colorChanges++;
      prevStitch = null;
    }
  }

  if (totalStitches === 0) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const densityGrid: DensityCell[] = [];
  let maxDensity = 0;
  let hottestCell: DensityCell | null = null;

  for (const entry of densityMap.values()) {
    if (entry.count >= 10) {
      const cell: DensityCell = {
        x: entry.gx + 0.5,
        y: entry.gy + 0.5,
        count: entry.count,
      };
      densityGrid.push(cell);
      if (entry.count > maxDensity) {
        maxDensity = entry.count;
        hottestCell = cell;
      }
    } else if (entry.count > maxDensity) {
      maxDensity = entry.count;
    }
  }

  // Build actionable Pre-Flight Diagnostics
  const issues: DiagnosticIssue[] = [];
  const halfW = hoop.widthMm * 0.5;
  const halfH = hoop.heightMm * 0.5;

  if (
    totalStitches > 0 &&
    (minX < -halfW + 0.5 || maxX > halfW - 0.5 || minY < -halfH + 0.5 || maxY > halfH - 0.5)
  ) {
    issues.push({
      id: 'hoop-overflow',
      severity: 'error',
      title: 'フープ枠からはみ出しています',
      detail: `現在のデザインサイズ (${width.toFixed(1)} × ${height.toFixed(1)} mm) または配置が選択フープ (${hoop.widthMm} × ${hoop.heightMm} mm) の外に出ています。Brother実機で読み込みエラーになります。`,
      fixAction: 'fit_hoop',
    });
  }

  if (maxDensity >= 22 && hottestCell) {
    issues.push({
      id: 'density-critical',
      severity: 'error',
      title: `針の過密エリア検出（最大 ${maxDensity}針/mm²）`,
      detail:
        '同じ場所に針が集中しすぎています（糸切れ・針折れ・団子の原因）。重なりくり抜きを有効にするか、間隔（Spacing）を 0.42mm 以上に広げてください。',
      x: hottestCell.x,
      y: hottestCell.y,
      fixAction: 'auto_optimize',
    });
  } else if (maxDensity >= 15 && hottestCell) {
    issues.push({
      id: 'density-warn',
      severity: 'warning',
      title: `やや高密度なエリア（最大 ${maxDensity}針/mm²）`,
      detail:
        'ヒートマップで赤く光る部分を確認してください。薄地やニットの場合は間隔を少し広げると綺麗に縫えます。',
      x: hottestCell.x,
      y: hottestCell.y,
    });
  }

  if (shortClusterCount > 25) {
    issues.push({
      id: 'short-stitches',
      severity: 'warning',
      title: `極小ステッチが ${shortClusterCount} 箇所あります`,
      detail: '0.32mm未満の短い針落ちが多いと糸だまりの原因になります。最小ステッチ長を 0.45mm に引き上げると安定します。',
      fixAction: 'remove_short_stitches',
    });
  }

  // Check if any tatami fill has 0 pull compensation while outlines exist
  const hasOutlines = visibleObjects.some((o) => o.stitch.type === 'satin' || o.stitch.type === 'triple');
  const zeroPullFills = visibleObjects.filter(
    (o) => o.stitch.type === 'tatami' && o.stitch.pullCompensation < 0.1
  );
  if (hasOutlines && zeroPullFills.length > 0) {
    issues.push({
      id: 'pull-comp-missing',
      severity: 'warning',
      title: '縮み補正（プル補正）が 0mm の塗りがあります',
      detail: '輪郭と塗りの間に白い隙間ができやすくなります。綿で 0.2mm、ニットで 0.35mm のプル補正を推奨します。',
      fixAction: 'add_pull_comp',
    });
  }

  if (issues.length === 0 && totalStitches > 0) {
    issues.push({
      id: 'all-clear',
      severity: 'info',
      title: '実機セーフティチェック合格！',
      detail: `針密度・フープサイズ・ステッチ長すべて Brother 実機の安全範囲内です（${totalStitches.toLocaleString()}針 / ${colorBlocks.length}色）。`,
    });
  }

  // Estimated sew time: ~580 stitches/min average including slows + 0.8 min per color change
  const estimatedMinutes =
    totalStitches > 0 ? totalStitches / 580 + Math.max(0, colorBlocks.length - 1) * 0.8 : 0;

  return {
    stitches: allStitches,
    colorBlocks,
    bounds: { minX, minY, maxX, maxY, width, height },
    stats: {
      totalStitches,
      jumpCount,
      trimCount,
      colorChanges,
      threadLengthMeters: threadLengthMm / 1000,
      estimatedMinutes,
      maxDensityPerMm2: maxDensity,
    },
    densityGrid,
    issues,
  };
}
