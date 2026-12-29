import { findNearestBrotherThread, hexToRgb } from '../data/brotherThreads';
import { createDefaultStitchSettings } from '../data/presets';
import type { EmbroideryObject, FabricPreset, Point } from '../types/embroidery';
import {
  estimateShapeThickness,
  getBBox,
  polygonArea,
  simplifyPolyline,
} from './geometry';
import { autoOptimizeLayerOrder } from './stitchOptimizer';

function parseColorToThread(colorStr: string | null): number | null {
  if (!colorStr) return null;
  const c = colorStr.trim().toLowerCase();
  if (c === 'none' || c === 'transparent') return null;
  if (c.startsWith('#')) {
    const [r, g, b] = hexToRgb(c);
    return findNearestBrotherThread(r, g, b).pecIndex;
  }
  const rgbMatch = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgbMatch) {
    return findNearestBrotherThread(
      Number(rgbMatch[1]),
      Number(rgbMatch[2]),
      Number(rgbMatch[3])
    ).pecIndex;
  }
  const named: Record<string, [number, number, number]> = {
    black: [0, 0, 0],
    white: [240, 240, 240],
    red: [237, 23, 31],
    blue: [10, 85, 163],
    green: [0, 135, 119],
    yellow: [255, 255, 0],
    orange: [254, 158, 50],
    pink: [249, 147, 188],
    purple: [119, 1, 118],
    brown: [125, 65, 20],
    gray: [135, 135, 135],
    grey: [135, 135, 135],
  };
  if (named[c]) {
    return findNearestBrotherThread(...named[c]).pecIndex;
  }
  return 20;
}

function cubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, steps = 12): Point[] {
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return pts;
}

function quadBezier(p0: Point, p1: Point, p2: Point, steps = 10): Point[] {
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
  return pts;
}

/**
 * Full SVG path `d` attribute parser supporting M/L/H/V/C/S/Q/T/A/Z (relative and absolute).
 */
export function parseSvgPathD(d: string): Array<{ points: Point[]; closed: boolean }> {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const subpaths: Array<{ points: Point[]; closed: boolean }> = [];
  let current: Point[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let lastCmd = '';
  let i = 0;

  const isCmd = (t: string) => /^[a-zA-Z]$/.test(t);
  const num = () => Number(tokens[i++]);

  let cmd = '';
  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++];
    }

    switch (cmd) {
      case 'M':
      case 'm': {
        if (current.length >= 2) subpaths.push({ points: current, closed: false });
        const x = num();
        const y = num();
        cx = cmd === 'm' ? cx + x : x;
        cy = cmd === 'm' ? cy + y : y;
        sx = cx;
        sy = cy;
        current = [{ x: cx, y: cy }];
        cmd = cmd === 'm' ? 'l' : 'L';
        lastCmd = 'M';
        break;
      }
      case 'L':
      case 'l': {
        const x = num();
        const y = num();
        cx = cmd === 'l' ? cx + x : x;
        cy = cmd === 'l' ? cy + y : y;
        current.push({ x: cx, y: cy });
        lastCmd = 'L';
        break;
      }
      case 'H':
      case 'h': {
        const x = num();
        cx = cmd === 'h' ? cx + x : x;
        current.push({ x: cx, y: cy });
        lastCmd = 'H';
        break;
      }
      case 'V':
      case 'v': {
        const y = num();
        cy = cmd === 'v' ? cy + y : y;
        current.push({ x: cx, y: cy });
        lastCmd = 'V';
        break;
      }
      case 'C':
      case 'c': {
        const rel = cmd === 'c';
        const x1 = num() + (rel ? cx : 0);
        const y1 = num() + (rel ? cy : 0);
        const x2 = num() + (rel ? cx : 0);
        const y2 = num() + (rel ? cy : 0);
        const x = num() + (rel ? cx : 0);
        const y = num() + (rel ? cy : 0);
        current.push(...cubicBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }, 10));
        lastCtrlX = x2;
        lastCtrlY = y2;
        cx = x;
        cy = y;
        lastCmd = 'C';
        break;
      }
      case 'S':
      case 's': {
        const rel = cmd === 's';
        const x1 = lastCmd === 'C' || lastCmd === 'S' ? 2 * cx - lastCtrlX : cx;
        const y1 = lastCmd === 'C' || lastCmd === 'S' ? 2 * cy - lastCtrlY : cy;
        const x2 = num() + (rel ? cx : 0);
        const y2 = num() + (rel ? cy : 0);
        const x = num() + (rel ? cx : 0);
        const y = num() + (rel ? cy : 0);
        current.push(...cubicBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }, 10));
        lastCtrlX = x2;
        lastCtrlY = y2;
        cx = x;
        cy = y;
        lastCmd = 'S';
        break;
      }
      case 'Q':
      case 'q': {
        const rel = cmd === 'q';
        const x1 = num() + (rel ? cx : 0);
        const y1 = num() + (rel ? cy : 0);
        const x = num() + (rel ? cx : 0);
        const y = num() + (rel ? cy : 0);
        current.push(...quadBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x, y }, 8));
        lastCtrlX = x1;
        lastCtrlY = y1;
        cx = x;
        cy = y;
        lastCmd = 'Q';
        break;
      }
      case 'T':
      case 't': {
        const rel = cmd === 't';
        const x1 = lastCmd === 'Q' || lastCmd === 'T' ? 2 * cx - lastCtrlX : cx;
        const y1 = lastCmd === 'Q' || lastCmd === 'T' ? 2 * cy - lastCtrlY : cy;
        const x = num() + (rel ? cx : 0);
        const y = num() + (rel ? cy : 0);
        current.push(...quadBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x, y }, 8));
        lastCtrlX = x1;
        lastCtrlY = y1;
        cx = x;
        cy = y;
        lastCmd = 'T';
        break;
      }
      case 'A':
      case 'a': {
        const rel = cmd === 'a';
        const rxIn = Math.abs(num());
        const ryIn = Math.abs(num());
        const xRotDeg = num();
        const largeArc = num();
        const sweep = num();
        const x = num() + (rel ? cx : 0);
        const y = num() + (rel ? cy : 0);

        if (rxIn > 1e-4 && ryIn > 1e-4) {
          const phi = (xRotDeg * Math.PI) / 180;
          const cosP = Math.cos(phi);
          const sinP = Math.sin(phi);
          const dx2 = (cx - x) / 2;
          const dy2 = (cy - y) / 2;
          const x1p = cosP * dx2 + sinP * dy2;
          const y1p = -sinP * dx2 + cosP * dy2;
          let rx = rxIn;
          let ry = ryIn;
          const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
          if (lam > 1) {
            rx *= Math.sqrt(lam);
            ry *= Math.sqrt(lam);
          }
          const sign = largeArc === sweep ? -1 : 1;
          const numTerm = Math.max(
            0,
            rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
          );
          const denTerm = rx * rx * y1p * y1p + ry * ry * x1p * x1p || 1;
          const coef = sign * Math.sqrt(numTerm / denTerm);
          const cxp = (coef * rx * y1p) / ry;
          const cyp = (-coef * ry * x1p) / rx;
          const centerX = cosP * cxp - sinP * cyp + (cx + x) / 2;
          const centerY = sinP * cxp + cosP * cyp + (cy + y) / 2;

          const angleBetween = (ux: number, uy: number, vx: number, vy: number) => {
            const dot = ux * vx + uy * vy;
            const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
            const ang = Math.acos(Math.max(-1, Math.min(1, dot / len)));
            return ux * vy - uy * vx < 0 ? -ang : ang;
          };

          const theta1 = angleBetween(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
          let dTheta = angleBetween(
            (x1p - cxp) / rx,
            (y1p - cyp) / ry,
            (-x1p - cxp) / rx,
            (-y1p - cyp) / ry
          );
          if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
          if (sweep && dTheta < 0) dTheta += Math.PI * 2;

          const steps = Math.max(6, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * 28));
          for (let s = 1; s <= steps; s++) {
            const ang = theta1 + (dTheta * s) / steps;
            const px = rx * Math.cos(ang);
            const py = ry * Math.sin(ang);
            current.push({
              x: cosP * px - sinP * py + centerX,
              y: sinP * px + cosP * py + centerY,
            });
          }
        } else {
          current.push({ x, y });
        }
        cx = x;
        cy = y;
        lastCmd = 'A';
        break;
      }
      case 'Z':
      case 'z': {
        if (current.length >= 2) {
          subpaths.push({ points: current, closed: true });
        }
        current = [];
        cx = sx;
        cy = sy;
        lastCmd = 'Z';
        break;
      }
      default: {
        i++;
        break;
      }
    }
  }

  if (current.length >= 2) {
    subpaths.push({ points: current, closed: false });
  }
  return subpaths;
}

/**
 * Parses an SVG string into scaled, centered EmbroideryObjects ready for Brother PES export.
 */
export function parseSvgToEmbroidery(
  svgText: string,
  targetSizeMm: number,
  fabric: FabricPreset
): EmbroideryObject[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');
  if (!svgEl) return [];

  interface RawElem {
    name: string;
    subpaths: Array<{ points: Point[]; closed: boolean }>;
    fillThread: number | null;
    strokeThread: number | null;
    strokeWidth: number;
  }

  const rawElems: RawElem[] = [];

  const getStyleProp = (el: Element, prop: string): string | null => {
    const style = el.getAttribute('style');
    if (style) {
      const m = style.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i'));
      if (m) return m[1].trim();
    }
    return el.getAttribute(prop);
  };

  const elements = svgEl.querySelectorAll('path, rect, circle, ellipse, polygon, polyline, line');
  elements.forEach((el, idx) => {
    const tag = el.tagName.toLowerCase();
    const fillAttr = getStyleProp(el, 'fill');
    const strokeAttr = getStyleProp(el, 'stroke');
    const strokeWAttr = getStyleProp(el, 'stroke-width');

    const fillThread = fillAttr === null ? (tag === 'line' || tag === 'polyline' ? null : 20) : parseColorToThread(fillAttr);
    const strokeThread = parseColorToThread(strokeAttr);
    const strokeWidth = strokeWAttr ? parseFloat(strokeWAttr) || 1.5 : 1.5;

    let subpaths: Array<{ points: Point[]; closed: boolean }> = [];

    if (tag === 'path') {
      const d = el.getAttribute('d') ?? '';
      subpaths = parseSvgPathD(d);
    } else if (tag === 'rect') {
      const x = parseFloat(el.getAttribute('x') ?? '0') || 0;
      const y = parseFloat(el.getAttribute('y') ?? '0') || 0;
      const w = parseFloat(el.getAttribute('width') ?? '0') || 0;
      const h = parseFloat(el.getAttribute('height') ?? '0') || 0;
      if (w > 0 && h > 0) {
        subpaths = [
          {
            closed: true,
            points: [
              { x, y },
              { x: x + w, y },
              { x: x + w, y: y + h },
              { x, y: y + h },
            ],
          },
        ];
      }
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = parseFloat(el.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(el.getAttribute('cy') ?? '0') || 0;
      const rx = parseFloat(el.getAttribute(tag === 'circle' ? 'r' : 'rx') ?? '0') || 0;
      const ry = parseFloat(el.getAttribute(tag === 'circle' ? 'r' : 'ry') ?? '0') || 0;
      if (rx > 0 && ry > 0) {
        const pts: Point[] = [];
        for (let s = 0; s < 32; s++) {
          const a = (s / 32) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
        }
        subpaths = [{ closed: true, points: pts }];
      }
    } else if (tag === 'polygon' || tag === 'polyline') {
      const raw = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number);
      const pts: Point[] = [];
      for (let k = 0; k + 1 < raw.length; k += 2) {
        if (!Number.isNaN(raw[k]) && !Number.isNaN(raw[k + 1])) {
          pts.push({ x: raw[k], y: raw[k + 1] });
        }
      }
      if (pts.length >= 2) subpaths = [{ closed: tag === 'polygon', points: pts }];
    } else if (tag === 'line') {
      const x1 = parseFloat(el.getAttribute('x1') ?? '0') || 0;
      const y1 = parseFloat(el.getAttribute('y1') ?? '0') || 0;
      const x2 = parseFloat(el.getAttribute('x2') ?? '0') || 0;
      const y2 = parseFloat(el.getAttribute('y2') ?? '0') || 0;
      subpaths = [{ closed: false, points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] }];
    }

    if (subpaths.length > 0) {
      rawElems.push({
        name: el.getAttribute('id') || `SVG ${tag} #${idx + 1}`,
        subpaths,
        fillThread,
        strokeThread,
        strokeWidth,
      });
    }
  });

  // Compute global bounds and scale cleanly into targetSizeMm centered at (0, 0)
  const allPts: Point[] = [];
  for (const r of rawElems) {
    for (const sp of r.subpaths) allPts.push(...sp.points);
  }
  if (allPts.length === 0) return [];
  const bbox = getBBox(allPts);
  const maxDim = Math.max(bbox.width, bbox.height, 1);
  const scale = targetSizeMm / maxDim;
  const cx = (bbox.minX + bbox.maxX) * 0.5;
  const cy = (bbox.minY + bbox.maxY) * 0.5;

  const transformPts = (pts: Point[]) =>
    simplifyPolyline(
      pts.map((p) => ({ x: (p.x - cx) * scale, y: (p.y - cy) * scale })),
      0.15,
      false
    );

  const objects: EmbroideryObject[] = [];
  let count = 0;

  for (const elem of rawElems) {
    // Separate fill outer + holes when subpath count > 1
    if (elem.fillThread !== null) {
      const closedLoops = elem.subpaths
        .filter((sp) => sp.points.length >= 3)
        .map((sp) => transformPts(sp.points))
        .filter((pts) => pts.length >= 3 && polygonArea(pts) > 0.35);

      if (closedLoops.length > 0) {
        closedLoops.sort((a, b) => polygonArea(b) - polygonArea(a));
        const outer = closedLoops[0];
        const holes = closedLoops.slice(1);
        const metrics = estimateShapeThickness(outer, holes);
        const isMicroSatin = metrics.avgWidth <= 6.0 || metrics.area <= 25;
        const stitch = createDefaultStitchSettings(isMicroSatin ? 'satin_fill' : 'tatami', fabric);
        if (isMicroSatin) {
          stitch.angleDeg = metrics.dominantAngleDeg;
          stitch.isDetailPart = metrics.area <= 25;
          stitch.removeOverlap = metrics.area > 25;
        }
        objects.push({
          id: `svg-${Date.now().toString(36)}-${count++}`,
          name: elem.name,
          visible: true,
          locked: false,
          threadIndex: elem.fillThread,
          closed: true,
          points: outer,
          holes,
          stitch,
        });
      }
    }

    if (elem.strokeThread !== null) {
      for (const sp of elem.subpaths) {
        const pts = transformPts(sp.points);
        if (pts.length < 2) continue;
        const mmW = elem.strokeWidth * scale;
        const type = mmW >= 1.1 ? 'satin' : 'triple';
        const stitch = createDefaultStitchSettings(type, fabric);
        if (type === 'satin') {
          stitch.satinWidth = Math.max(1.2, Math.min(7.0, mmW));
          stitch.underlay = 'center_run';
        }
        objects.push({
          id: `svg-stroke-${Date.now().toString(36)}-${count++}`,
          name: `${elem.name}（枠線）`,
          visible: true,
          locked: false,
          threadIndex: elem.strokeThread,
          closed: sp.closed,
          points: pts,
          holes: [],
          stitch,
        });
      }
    }
  }

  return autoOptimizeLayerOrder(objects);
}
