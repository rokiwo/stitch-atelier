import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  Eye,
  Flame,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Move,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getThreadByIndex } from '../data/brotherThreads';
import { createDefaultStitchSettings } from '../data/presets';
import {
  dist,
  getBBox,
  pointInPolygon,
  polygonCentroid,
  simplifyPolyline,
  smoothPolygon,
} from '../engine/geometry';
import type {
  BackdropImage,
  CompiledPattern,
  EmbroideryObject,
  FabricPreset,
  HoopPreset,
  Point,
  ToolMode,
  ViewSettings,
} from '../types/embroidery';

interface CanvasViewportProps {
  objects: EmbroideryObject[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChangeObjects: (
    updater: (prev: EmbroideryObject[]) => EmbroideryObject[],
    recordHistory?: boolean
  ) => void;
  onAddObjects: (newObjs: EmbroideryObject[], selectFirst?: boolean) => void;
  pattern: CompiledPattern;
  hoop: HoopPreset;
  fabric: FabricPreset;
  tool: ToolMode;
  activeThreadIndex: number;
  view: ViewSettings;
  onToggleView: (key: keyof ViewSettings) => void;
  backdrop: BackdropImage | null;
  playbackIndex: number | null; // null = show full pattern, number = show stitches up to index
  onOpenTextModal: (at: Point) => void;
}

interface Camera {
  cx: number; // world mm at center of canvas
  cy: number;
  pxPerMm: number;
}

function makeShapePoints(tool: ToolMode, x1: number, y1: number, x2: number, y2: number): Point[] {
  const cx = (x1 + x2) * 0.5;
  const cy = (y1 + y2) * 0.5;
  const rx = Math.max(1.5, Math.abs(x2 - x1) * 0.5);
  const ry = Math.max(1.5, Math.abs(y2 - y1) * 0.5);

  if (tool === 'shape_rect') {
    return [
      { x: cx - rx, y: cy - ry },
      { x: cx + rx, y: cy - ry },
      { x: cx + rx, y: cy + ry },
      { x: cx - rx, y: cy + ry },
    ];
  }
  if (tool === 'shape_circle') {
    const pts: Point[] = [];
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
    return pts;
  }
  if (tool === 'shape_star') {
    const pts: Point[] = [];
    const rOuter = Math.max(rx, ry);
    const rInner = rOuter * 0.44;
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? rOuter : rInner;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return pts;
  }
  if (tool === 'shape_heart') {
    const pts: Point[] = [];
    const scale = Math.max(rx, ry) / 16;
    for (let i = 0; i < 40; i++) {
      const t = (i / 40) * Math.PI * 2;
      const hx = 16 * Math.pow(Math.sin(t), 3);
      const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      pts.push({ x: cx + hx * scale, y: cy + hy * scale });
    }
    return pts;
  }
  return [];
}

function adjustColor(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((n & 255) * factor)));
  return `rgb(${r},${g},${b})`;
}

export const CanvasViewport: React.FC<CanvasViewportProps> = ({
  objects,
  selectedId,
  onSelect,
  onChangeObjects,
  onAddObjects,
  pattern,
  hoop,
  fabric,
  tool,
  activeThreadIndex,
  view,
  onToggleView,
  backdrop,
  playbackIndex,
  onOpenTextModal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const backdropImgRef = useRef<HTMLImageElement | null>(null);

  const [camera, setCamera] = useState<Camera>({ cx: 0, cy: 0, pxPerMm: 5.0 });
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 800, h: 600 });
  const [cursorMm, setCursorMm] = useState<Point>({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);

  // Interactive draft states
  const [draftPoints, setDraftPoints] = useState<Point[]>([]);
  const [bezierPoints, setBezierPoints] = useState<Point[]>([]);
  const [shapeDrag, setShapeDrag] = useState<{ start: Point; end: Point } | null>(null);

  const dragRef = useRef<
    | null
    | { mode: 'pan'; startX: number; startY: number; origCx: number; origCy: number }
    | { mode: 'move_obj'; objId: string; startMm: Point; origPoints: Point[]; origHoles: Point[][] }
    | {
        mode: 'scale_obj';
        objId: string;
        anchor: Point;
        origBBox: ReturnType<typeof getBBox>;
        origPoints: Point[];
        origHoles: Point[][];
      }
    | { mode: 'move_node'; objId: string; nodeIdx: number }
    | { mode: 'drag_angle'; objId: string; center: Point }
    | { mode: 'draw_free' }
    | { mode: 'draw_shape'; start: Point }
  >(null);

  // Load backdrop image element when dataUrl changes
  useEffect(() => {
    if (!backdrop?.dataUrl) {
      backdropImgRef.current = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      backdropImgRef.current = img;
    };
    img.src = backdrop.dataUrl;
  }, [backdrop?.dataUrl]);

  // Resize observer
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize({ w: Math.max(100, rect.width), h: Math.max(100, rect.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit hoop to screen on first mount or hoop change
  const fitHoop = useCallback(() => {
    const pad = 64;
    const scaleX = (size.w - pad) / hoop.widthMm;
    const scaleY = (size.h - pad) / hoop.heightMm;
    setCamera({
      cx: 0,
      cy: 0,
      pxPerMm: Math.max(1.5, Math.min(18, Math.min(scaleX, scaleY))),
    });
  }, [hoop.widthMm, hoop.heightMm, size.w, size.h]);

  const initializedFitRef = useRef(false);
  useEffect(() => {
    if (!initializedFitRef.current && size.w > 200) {
      initializedFitRef.current = true;
      fitHoop();
    }
  }, [size.w, fitHoop]);

  // Keyboard shortcuts (Space for pan, Enter/Escape for Bezier path commit)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') setSpaceDown(true);
      if (e.key === 'Escape') {
        setBezierPoints([]);
        setDraftPoints([]);
        setShapeDrag(null);
      }
      if (e.key === 'Enter' && bezierPoints.length >= 2) {
        const closed = bezierPoints.length >= 3;
        const st = createDefaultStitchSettings(closed ? 'tatami' : 'satin', fabric);
        const obj: EmbroideryObject = {
          id: `bez-${Date.now().toString(36)}`,
          name: closed ? 'ベジェ塗りシェイプ' : 'ベジェサテン線',
          visible: true,
          locked: false,
          threadIndex: activeThreadIndex,
          closed,
          points: bezierPoints,
          holes: [],
          stitch: st,
        };
        onAddObjects([obj], true);
        setBezierPoints([]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [bezierPoints, fabric, activeThreadIndex, onAddObjects]);

  // Coordinate conversions
  const mmToScreen = useCallback(
    (p: Point): Point => ({
      x: size.w * 0.5 + (p.x - camera.cx) * camera.pxPerMm,
      y: size.h * 0.5 + (p.y - camera.cy) * camera.pxPerMm,
    }),
    [size, camera]
  );

  const screenToMm = useCallback(
    (sx: number, sy: number): Point => ({
      x: (sx - size.w * 0.5) / camera.pxPerMm + camera.cx,
      y: (sy - size.h * 0.5) / camera.pxPerMm + camera.cy,
    }),
    [size, camera]
  );

  // Main HiDPI Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Studio table background
    ctx.fillStyle = '#E9E5DC';
    ctx.fillRect(0, 0, size.w, size.h);

    // 2. Hoop fabric area
    const hoopTL = mmToScreen({ x: -hoop.widthMm / 2, y: -hoop.heightMm / 2 });
    const hoopW = hoop.widthMm * camera.pxPerMm;
    const hoopH = hoop.heightMm * camera.pxPerMm;

    // Soft hoop outer ring shadow
    ctx.save();
    ctx.shadowColor = 'rgba(31, 39, 51, 0.16)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = fabric.canvasBg;
    ctx.beginPath();
    ctx.roundRect(hoopTL.x, hoopTL.y, hoopW, hoopH, 12);
    ctx.fill();
    ctx.restore();

    // Clip to hoop interior for fabric texture + grid + backdrop
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(hoopTL.x, hoopTL.y, hoopW, hoopH, 12);
    ctx.clip();

    // Subtle fabric weave texture
    ctx.strokeStyle = 'rgba(110, 100, 82, 0.05)';
    ctx.lineWidth = 1;
    const weaveStep = Math.max(4, Math.min(10, camera.pxPerMm * 1.1));
    ctx.beginPath();
    for (let x = hoopTL.x; x < hoopTL.x + hoopW; x += weaveStep) {
      ctx.moveTo(x, hoopTL.y);
      ctx.lineTo(x, hoopTL.y + hoopH);
    }
    for (let y = hoopTL.y; y < hoopTL.y + hoopH; y += weaveStep) {
      ctx.moveTo(hoopTL.x, y);
      ctx.lineTo(hoopTL.x + hoopW, y);
    }
    ctx.stroke();

    // 10mm engineering grid & center crosshairs
    if (view.showGrid) {
      const halfW = hoop.widthMm / 2;
      const halfH = hoop.heightMm / 2;
      ctx.strokeStyle = 'rgba(43, 65, 98, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let gx = Math.ceil(-halfW / 10) * 10; gx <= halfW; gx += 10) {
        const sx = mmToScreen({ x: gx, y: 0 }).x;
        ctx.moveTo(sx, hoopTL.y);
        ctx.lineTo(sx, hoopTL.y + hoopH);
      }
      for (let gy = Math.ceil(-halfH / 10) * 10; gy <= halfH; gy += 10) {
        const sy = mmToScreen({ x: 0, y: gy }).y;
        ctx.moveTo(hoopTL.x, sy);
        ctx.lineTo(hoopTL.x + hoopW, sy);
      }
      ctx.stroke();

      // Center axes
      const origin = mmToScreen({ x: 0, y: 0 });
      ctx.strokeStyle = 'rgba(200, 85, 61, 0.35)';
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(origin.x, hoopTL.y);
      ctx.lineTo(origin.x, hoopTL.y + hoopH);
      ctx.moveTo(hoopTL.x, origin.y);
      ctx.lineTo(hoopTL.x + hoopW, origin.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Backdrop sketch / reference photo
    if (view.showBackdrop && backdrop && backdrop.visible && backdropImgRef.current) {
      const tl = mmToScreen({
        x: backdrop.x - backdrop.widthMm / 2,
        y: backdrop.y - backdrop.heightMm / 2,
      });
      ctx.save();
      ctx.globalAlpha = backdrop.opacity;
      ctx.drawImage(
        backdropImgRef.current,
        tl.x,
        tl.y,
        backdrop.widthMm * camera.pxPerMm,
        backdrop.heightMm * camera.pxPerMm
      );
      ctx.restore();
    }

    ctx.restore();

    // Hoop frame border (double-ring embroidery hoop feel)
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(hoopTL.x, hoopTL.y, hoopW, hoopH, 12);
    ctx.stroke();

    // Hoop label
    ctx.fillStyle = '#64748b';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillText(
      `HOOP ${hoop.widthMm} × ${hoop.heightMm} mm`,
      hoopTL.x + 8,
      hoopTL.y - 8
    );

    // 3. Render Compiled Embroidery Stitches (Realistic 3D Thread or Technical View)
    const maxIdx =
      playbackIndex === null
        ? pattern.stitches.length
        : Math.min(pattern.stitches.length, playbackIndex);

    const threadPx = Math.max(1.3, Math.min(5.8, camera.pxPerMm * 0.43));

    let prevPt: { x: number; y: number } | null = null;
    let lastNeedlePos: { x: number; y: number } | null = null;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < maxIdx; i++) {
      const st = pattern.stitches[i];
      const sp = mmToScreen(st);

      if (st.command === 'color_change' || st.command === 'end') {
        prevPt = null;
        continue;
      }

      if (st.command === 'jump') {
        if (view.showJumps && prevPt) {
          ctx.save();
          ctx.strokeStyle = 'rgba(200, 85, 61, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(prevPt.x, prevPt.y);
          ctx.lineTo(sp.x, sp.y);
          ctx.stroke();
          ctx.restore();
        }
        prevPt = sp;
        lastNeedlePos = sp;
        continue;
      }

      if (st.command === 'stitch') {
        if (st.isUnderlay && !view.showUnderlay && !view.realisticThread) {
          prevPt = sp;
          continue;
        }
        if (prevPt) {
          const th = getThreadByIndex(st.threadIndex);

          if (view.realisticThread) {
            // Subtle shadow under thread for tactile embroidery depth
            ctx.strokeStyle = 'rgba(20, 24, 34, 0.22)';
            ctx.lineWidth = threadPx * 1.18;
            ctx.beginPath();
            ctx.moveTo(prevPt.x + 0.4, prevPt.y + 0.65);
            ctx.lineTo(sp.x + 0.4, sp.y + 0.65);
            ctx.stroke();

            // Main dyed polyester thread body
            ctx.strokeStyle = st.isUnderlay ? adjustColor(th.hex, 0.85) : th.hex;
            ctx.lineWidth = st.isUnderlay ? threadPx * 0.72 : threadPx;
            ctx.beginPath();
            ctx.moveTo(prevPt.x, prevPt.y);
            ctx.lineTo(sp.x, sp.y);
            ctx.stroke();

            // Silk/polyester sheen highlight down center of stitch
            if (!st.isUnderlay && threadPx >= 1.6) {
              const mx = (prevPt.x + sp.x) * 0.5;
              const my = (prevPt.y + sp.y) * 0.5;
              ctx.strokeStyle =
                th.r + th.g + th.b < 90
                  ? 'rgba(255,255,255,0.22)'
                  : 'rgba(255,255,255,0.34)';
              ctx.lineWidth = threadPx * 0.34;
              ctx.beginPath();
              ctx.moveTo(prevPt.x * 0.7 + mx * 0.3, prevPt.y * 0.7 + my * 0.3);
              ctx.lineTo(sp.x * 0.7 + mx * 0.3, sp.y * 0.7 + my * 0.3);
              ctx.stroke();
            }
          } else {
            ctx.strokeStyle = st.isUnderlay ? 'rgba(99, 102, 241, 0.45)' : th.hex;
            ctx.lineWidth = st.isUnderlay ? 1 : Math.max(1.1, threadPx * 0.65);
            ctx.beginPath();
            ctx.moveTo(prevPt.x, prevPt.y);
            ctx.lineTo(sp.x, sp.y);
            ctx.stroke();
          }
        }

        if (view.showNeedlePoints) {
          ctx.fillStyle = '#0f172a';
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 1.35, 0, Math.PI * 2);
          ctx.fill();
        }

        prevPt = sp;
        lastNeedlePos = sp;
      }
    }

    // 4. Density Heatmap Overlay (detect thread buildup before sewing on real machine!)
    if (view.showDensityHeatmap && pattern.densityGrid.length > 0) {
      const cellPx = camera.pxPerMm;
      for (const cell of pattern.densityGrid) {
        const sp = mmToScreen({ x: cell.x - 0.5, y: cell.y - 0.5 });
        const color =
          cell.count >= 22
            ? 'rgba(220, 38, 38, 0.68)'
            : cell.count >= 15
            ? 'rgba(249, 115, 22, 0.52)'
            : 'rgba(234, 179, 8, 0.36)';
        ctx.fillStyle = color;
        ctx.fillRect(sp.x, sp.y, cellPx, cellPx);
      }
    }

    // 5. Vector Outlines & Selection / Node / Stitch-Angle Handles
    const selectedObj = objects.find((o) => o.id === selectedId) ?? null;

    if (view.showVectors) {
      for (const obj of objects) {
        if (!obj.visible || obj.points.length < 2) continue;
        const isSel = obj.id === selectedId;
        ctx.save();
        ctx.strokeStyle = isSel ? '#2B4162' : 'rgba(43, 65, 98, 0.32)';
        ctx.lineWidth = isSel ? 1.8 : 1;
        if (!isSel) ctx.setLineDash([3, 3]);
        ctx.beginPath();
        obj.points.forEach((p, idx) => {
          const sp = mmToScreen(p);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        if (obj.closed) ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
    }

    if (selectedObj && selectedObj.visible && selectedObj.points.length >= 2) {
      const bbox = getBBox(selectedObj.points);
      const tl = mmToScreen({ x: bbox.minX, y: bbox.minY });
      const br = mmToScreen({ x: bbox.maxX, y: bbox.maxY });

      if (tool === 'select') {
        ctx.save();
        ctx.strokeStyle = '#2B4162';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(tl.x - 4, tl.y - 4, br.x - tl.x + 8, br.y - tl.y + 8);
        ctx.setLineDash([]);

        // Corner scale handle (bottom-right)
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#2B4162';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(br.x - 2, br.y - 2, 12, 12, 3);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      if (tool === 'node') {
        // Draw editable vertices
        for (let i = 0; i < selectedObj.points.length; i++) {
          const sp = mmToScreen(selectedObj.points[i]);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#2B4162';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Stitch Direction Angle Handle (for Tatami & Micro-Satin fills)
      if (
        (tool === 'select' || tool === 'node') &&
        (selectedObj.stitch.type === 'tatami' || selectedObj.stitch.type === 'satin_fill')
      ) {
        const centerMm = polygonCentroid(selectedObj.points);
        const rad = (selectedObj.stitch.angleDeg * Math.PI) / 180;
        const armMm = Math.max(8, Math.min(20, Math.max(bbox.width, bbox.height) * 0.42));
        const pA = mmToScreen({
          x: centerMm.x - Math.cos(rad) * armMm,
          y: centerMm.y - Math.sin(rad) * armMm,
        });
        const pB = mmToScreen({
          x: centerMm.x + Math.cos(rad) * armMm,
          y: centerMm.y + Math.sin(rad) * armMm,
        });
        ctx.save();
        ctx.strokeStyle = '#C28D2C';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();

        // Draggable gold angle knob
        ctx.fillStyle = '#C28D2C';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pB.x, pB.y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // 6. Active Drawing Previews (Freehand / Satin Brush / Bezier / Shape)
    if (draftPoints.length >= 2) {
      const th = getThreadByIndex(activeThreadIndex);
      ctx.save();
      ctx.strokeStyle = th.hex;
      ctx.lineWidth = tool === 'satin_brush' ? Math.max(4, camera.pxPerMm * 2.2) : 2.5;
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      draftPoints.forEach((p, idx) => {
        const sp = mmToScreen(p);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (bezierPoints.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#C8553D';
      ctx.lineWidth = 2;
      ctx.beginPath();
      bezierPoints.forEach((p, idx) => {
        const sp = mmToScreen(p);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      const curSp = mmToScreen(cursorMm);
      ctx.lineTo(curSp.x, curSp.y);
      ctx.stroke();
      for (const p of bezierPoints) {
        const sp = mmToScreen(p);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#C8553D';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    if (shapeDrag) {
      const previewPts = makeShapePoints(
        tool,
        shapeDrag.start.x,
        shapeDrag.start.y,
        shapeDrag.end.x,
        shapeDrag.end.y
      );
      if (previewPts.length >= 3) {
        ctx.save();
        ctx.fillStyle = getThreadByIndex(activeThreadIndex).hex + '33';
        ctx.strokeStyle = getThreadByIndex(activeThreadIndex).hex;
        ctx.lineWidth = 2;
        ctx.beginPath();
        previewPts.forEach((p, idx) => {
          const sp = mmToScreen(p);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // 7. Live Stitch Simulator Needle Indicator
    if (playbackIndex !== null && lastNeedlePos) {
      ctx.save();
      ctx.strokeStyle = '#C8553D';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lastNeedlePos.x, lastNeedlePos.y, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#C8553D';
      ctx.beginPath();
      ctx.arc(lastNeedlePos.x, lastNeedlePos.y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }, [
    size,
    camera,
    hoop,
    fabric,
    view,
    backdrop,
    pattern,
    playbackIndex,
    objects,
    selectedId,
    tool,
    draftPoints,
    bezierPoints,
    shapeDrag,
    cursorMm,
    activeThreadIndex,
    mmToScreen,
  ]);

  // Hit-testing helper
  const findTopObjectAt = (ptMm: Point): EmbroideryObject | null => {
    for (let i = objects.length - 1; i >= 0; i--) {
      const obj = objects[i];
      if (!obj.visible || obj.locked || obj.points.length < 2) continue;
      if (obj.closed && pointInPolygon(ptMm, obj.points)) {
        return obj;
      }
      // Near polyline edge hit test
      const tol = Math.max(2.0, 8 / camera.pxPerMm);
      for (let k = 0; k < obj.points.length; k++) {
        if (dist(ptMm, obj.points[k]) <= tol) return obj;
      }
    }
    return null;
  };

  // Pointer Handlers (Mouse + Touch + Apple Pencil pressure!)
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const mm = screenToMm(sx, sy);
    setCursorMm(mm);

    e.currentTarget.setPointerCapture(e.pointerId);

    // Middle click or Space+click -> Pan
    if (e.button === 1 || spaceDown) {
      dragRef.current = {
        mode: 'pan',
        startX: sx,
        startY: sy,
        origCx: camera.cx,
        origCy: camera.cy,
      };
      return;
    }

    const selectedObj = objects.find((o) => o.id === selectedId) ?? null;

    // Check Angle Knob hit first when an object is selected
    if (
      selectedObj &&
      !selectedObj.locked &&
      (tool === 'select' || tool === 'node') &&
      (selectedObj.stitch.type === 'tatami' || selectedObj.stitch.type === 'satin_fill')
    ) {
      const centerMm = polygonCentroid(selectedObj.points);
      const bbox = getBBox(selectedObj.points);
      const rad = (selectedObj.stitch.angleDeg * Math.PI) / 180;
      const armMm = Math.max(8, Math.min(20, Math.max(bbox.width, bbox.height) * 0.42));
      const knobSp = mmToScreen({
        x: centerMm.x + Math.cos(rad) * armMm,
        y: centerMm.y + Math.sin(rad) * armMm,
      });
      if (Math.hypot(sx - knobSp.x, sy - knobSp.y) <= 13) {
        dragRef.current = { mode: 'drag_angle', objId: selectedObj.id, center: centerMm };
        return;
      }
    }

    if (tool === 'select') {
      // Check scale handle
      if (selectedObj && !selectedObj.locked) {
        const bbox = getBBox(selectedObj.points);
        const brSp = mmToScreen({ x: bbox.maxX, y: bbox.maxY });
        if (Math.hypot(sx - (brSp.x + 4), sy - (brSp.y + 4)) <= 14) {
          dragRef.current = {
            mode: 'scale_obj',
            objId: selectedObj.id,
            anchor: { x: bbox.minX, y: bbox.minY },
            origBBox: bbox,
            origPoints: selectedObj.points.map((p) => ({ ...p })),
            origHoles: selectedObj.holes.map((h) => h.map((p) => ({ ...p }))),
          };
          return;
        }
      }

      const hit = findTopObjectAt(mm);
      if (hit) {
        onSelect(hit.id);
        dragRef.current = {
          mode: 'move_obj',
          objId: hit.id,
          startMm: mm,
          origPoints: hit.points.map((p) => ({ ...p })),
          origHoles: hit.holes.map((h) => h.map((p) => ({ ...p }))),
        };
      } else {
        onSelect(null);
        // Drag empty canvas to pan naturally (just like StitchPencil / Procreate)
        dragRef.current = {
          mode: 'pan',
          startX: sx,
          startY: sy,
          origCx: camera.cx,
          origCy: camera.cy,
        };
      }
      return;
    }

    if (tool === 'node') {
      if (selectedObj && !selectedObj.locked) {
        for (let i = 0; i < selectedObj.points.length; i++) {
          const sp = mmToScreen(selectedObj.points[i]);
          if (Math.hypot(sx - sp.x, sy - sp.y) <= 11) {
            dragRef.current = { mode: 'move_node', objId: selectedObj.id, nodeIdx: i };
            return;
          }
        }
      }
      const hit = findTopObjectAt(mm);
      if (hit) onSelect(hit.id);
      return;
    }

    if (tool === 'freehand' || tool === 'satin_brush') {
      const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.55;
      const width = tool === 'satin_brush' ? 1.2 + pressure * 4.4 : undefined;
      setDraftPoints([{ x: mm.x, y: mm.y, width }]);
      dragRef.current = { mode: 'draw_free' };
      return;
    }

    if (tool === 'bezier') {
      // Close shape if clicking near starting point
      if (bezierPoints.length >= 3) {
        const firstSp = mmToScreen(bezierPoints[0]);
        if (Math.hypot(sx - firstSp.x, sy - firstSp.y) <= 13) {
          const st = createDefaultStitchSettings('tatami', fabric);
          const obj: EmbroideryObject = {
            id: `bez-${Date.now().toString(36)}`,
            name: 'ポリゴン塗りシェイプ',
            visible: true,
            locked: false,
            threadIndex: activeThreadIndex,
            closed: true,
            points: bezierPoints,
            holes: [],
            stitch: st,
          };
          onAddObjects([obj], true);
          setBezierPoints([]);
          return;
        }
      }
      setBezierPoints((prev) => [...prev, mm]);
      return;
    }

    if (
      tool === 'shape_circle' ||
      tool === 'shape_rect' ||
      tool === 'shape_star' ||
      tool === 'shape_heart'
    ) {
      setShapeDrag({ start: mm, end: mm });
      dragRef.current = { mode: 'draw_shape', start: mm };
      return;
    }

    if (tool === 'eye_stamp') {
      // One-tap professional Eye (micro-satin black iris + crisp white catchlight)
      const makeOval = (cx: number, cy: number, rx: number, ry: number, steps = 24): Point[] => {
        const pts: Point[] = [];
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
        }
        return pts;
      };
      const baseId = `eye-${Date.now().toString(36)}`;
      const eyeFill = createDefaultStitchSettings('satin_fill', fabric);
      eyeFill.spacing = 0.34;
      eyeFill.angleDeg = 0;
      eyeFill.underlay = 'center_run';
      eyeFill.isDetailPart = true;
      eyeFill.removeOverlap = false;

      const hlFill = createDefaultStitchSettings('satin_fill', fabric);
      hlFill.spacing = 0.32;
      hlFill.angleDeg = 45;
      hlFill.underlay = 'none';
      hlFill.isDetailPart = true;
      hlFill.removeOverlap = false;

      onAddObjects(
        [
          {
            id: `${baseId}-iris`,
            name: '目・瞳（マイクロサテン）',
            visible: true,
            locked: false,
            threadIndex: 20, // Black
            closed: true,
            points: makeOval(mm.x, mm.y, 3.2, 3.8, 24),
            holes: [],
            stitch: eyeFill,
          },
          {
            id: `${baseId}-hl`,
            name: '目・ハイライト（白）',
            visible: true,
            locked: false,
            threadIndex: 29, // White
            closed: true,
            points: makeOval(mm.x - 1.0, mm.y - 1.3, 1.15, 1.15, 16),
            holes: [],
            stitch: hlFill,
          },
        ],
        true
      );
      return;
    }

    if (tool === 'text') {
      onOpenTextModal(mm);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const mm = screenToMm(sx, sy);
    setCursorMm(mm);

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.mode === 'pan') {
      setCamera((c) => ({
        ...c,
        cx: drag.origCx - (sx - drag.startX) / c.pxPerMm,
        cy: drag.origCy - (sy - drag.startY) / c.pxPerMm,
      }));
      return;
    }

    if (drag.mode === 'move_obj') {
      const dx = mm.x - drag.startMm.x;
      const dy = mm.y - drag.startMm.y;
      onChangeObjects(
        (prev) =>
          prev.map((o) =>
            o.id === drag.objId
              ? {
                  ...o,
                  points: drag.origPoints.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
                  holes: drag.origHoles.map((h) =>
                    h.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }))
                  ),
                }
              : o
          ),
        false
      );
      return;
    }

    if (drag.mode === 'scale_obj') {
      const newW = Math.max(2, mm.x - drag.anchor.x);
      const newH = Math.max(2, mm.y - drag.anchor.y);
      const sxRatio = newW / Math.max(1, drag.origBBox.width);
      const syRatio = newH / Math.max(1, drag.origBBox.height);
      const scalePt = (p: Point): Point => ({
        ...p,
        x: drag.anchor.x + (p.x - drag.anchor.x) * sxRatio,
        y: drag.anchor.y + (p.y - drag.anchor.y) * syRatio,
      });
      onChangeObjects(
        (prev) =>
          prev.map((o) =>
            o.id === drag.objId
              ? {
                  ...o,
                  points: drag.origPoints.map(scalePt),
                  holes: drag.origHoles.map((h) => h.map(scalePt)),
                }
              : o
          ),
        false
      );
      return;
    }

    if (drag.mode === 'move_node') {
      onChangeObjects(
        (prev) =>
          prev.map((o) =>
            o.id === drag.objId
              ? {
                  ...o,
                  points: o.points.map((p, idx) =>
                    idx === drag.nodeIdx ? { ...p, x: mm.x, y: mm.y } : p
                  ),
                }
              : o
          ),
        false
      );
      return;
    }

    if (drag.mode === 'drag_angle') {
      let deg = Math.round((Math.atan2(mm.y - drag.center.y, mm.x - drag.center.x) * 180) / Math.PI);
      deg = ((deg % 180) + 180) % 180;
      onChangeObjects(
        (prev) =>
          prev.map((o) =>
            o.id === drag.objId ? { ...o, stitch: { ...o.stitch, angleDeg: deg } } : o
          ),
        false
      );
      return;
    }

    if (drag.mode === 'draw_free') {
      setDraftPoints((prev) => {
        const last = prev[prev.length - 1];
        if (last && dist(last, mm) < 0.7) return prev;
        const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.55;
        const width = tool === 'satin_brush' ? 1.2 + pressure * 4.4 : undefined;
        return [...prev, { x: mm.x, y: mm.y, width }];
      });
      return;
    }

    if (drag.mode === 'draw_shape') {
      setShapeDrag({ start: drag.start, end: mm });
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;

    if (
      drag.mode === 'move_obj' ||
      drag.mode === 'scale_obj' ||
      drag.mode === 'move_node' ||
      drag.mode === 'drag_angle'
    ) {
      // Commit snapshot to undo history
      onChangeObjects((prev) => [...prev], true);
      return;
    }

    if (drag.mode === 'draw_free' && draftPoints.length >= 2) {
      const cleaned = simplifyPolyline(smoothPolygon(draftPoints, 1, false), 0.35, false);
      if (cleaned.length >= 2) {
        if (tool === 'satin_brush') {
          const st = createDefaultStitchSettings('satin', fabric);
          st.satinWidth = 2.6;
          st.underlay = 'center_run';
          st.shortStitches = true;
          onAddObjects(
            [
              {
                id: `brush-${Date.now().toString(36)}`,
                name: 'サテンブラシ',
                visible: true,
                locked: false,
                threadIndex: activeThreadIndex,
                closed: false,
                points: cleaned,
                holes: [],
                stitch: st,
              },
            ],
            true
          );
        } else {
          // Freehand: if start and end are close (< 5mm) and >= 4 pts -> closed fill! Otherwise triple line!
          const isClosed =
            cleaned.length >= 4 && dist(cleaned[0], cleaned[cleaned.length - 1]) < 5.5;
          const bbox = getBBox(cleaned);
          const isSmall = Math.min(bbox.width, bbox.height) < 6.5;
          const stType = isClosed ? (isSmall ? 'satin_fill' : 'tatami') : 'triple';
          const st = createDefaultStitchSettings(stType, fabric);
          onAddObjects(
            [
              {
                id: `free-${Date.now().toString(36)}`,
                name: isClosed ? 'フリーハンド塗り' : 'フリーハンド線（三重縫い）',
                visible: true,
                locked: false,
                threadIndex: activeThreadIndex,
                closed: isClosed,
                points: cleaned,
                holes: [],
                stitch: st,
              },
            ],
            true
          );
        }
      }
      setDraftPoints([]);
      return;
    }

    if (drag.mode === 'draw_shape' && shapeDrag) {
      const pts = makeShapePoints(
        tool,
        shapeDrag.start.x,
        shapeDrag.start.y,
        shapeDrag.end.x,
        shapeDrag.end.y
      );
      if (pts.length >= 3) {
        const names: Record<string, string> = {
          shape_circle: '円シェイプ',
          shape_rect: '四角シェイプ',
          shape_star: '星シェイプ',
          shape_heart: 'ハートシェイプ',
        };
        const bbox = getBBox(pts);
        const stType = Math.min(bbox.width, bbox.height) < 6.5 ? 'satin_fill' : 'tatami';
        onAddObjects(
          [
            {
              id: `shp-${Date.now().toString(36)}`,
              name: names[tool] || '図形',
              visible: true,
              locked: false,
              threadIndex: activeThreadIndex,
              closed: true,
              points: pts,
              holes: [],
              stitch: createDefaultStitchSettings(stType, fabric),
            },
          ],
          true
        );
      }
      setShapeDrag(null);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    setCamera((c) => ({
      ...c,
      pxPerMm: Math.max(1.2, Math.min(28, c.pxPerMm * factor)),
    }));
  };

  const toolHint: Record<ToolMode, string> = {
    select: 'パーツを選択して移動・右下ハンドルで拡大縮小・金色ノブで縫い角度調整',
    node: '頂点をドラッグして輪郭を微調整・金色ノブで縫い方向を回転',
    freehand: '描いた線が即ステッチ化（始点に戻ると塗り・開くと三重縫い）',
    satin_brush: '筆圧サテンブラシ：Apple Pencilの筆圧で幅が変わるサテンを描画',
    bezier: 'クリックで点を打って精密輪郭を作成（始点クリック or Enterで確定 / Escで取消）',
    shape_circle: 'ドラッグして円・楕円ステッチを作成',
    shape_rect: 'ドラッグして長方形ステッチを作成',
    shape_star: 'ドラッグして星形ステッチを作成',
    shape_heart: 'ドラッグしてハート形ステッチを作成',
    eye_stamp: 'クリックした位置に「マイクロサテン瞳＋白ハイライト」を即配置',
    text: 'キャンバスをクリックして文字刺繍を作成（日本語・アーチ対応）',
  };

  return (
    <div ref={containerRef} className="canvas-stage">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        style={{
          cursor: spaceDown
            ? 'grab'
            : tool === 'select'
            ? 'default'
            : tool === 'node'
            ? 'pointer'
            : 'crosshair',
        }}
      />

      {/* Top View Mode HUD */}
      <div className="canvas-hud-top">
        <button
          type="button"
          className={`hud-toggle ${view.realisticThread ? 'active' : ''}`}
          onClick={() => onToggleView('realisticThread')}
          title="3Dリアル糸質感プレビュー"
        >
          <Sparkles size={13} /> リアル糸
        </button>
        <button
          type="button"
          className={`hud-toggle ${view.showNeedlePoints ? 'active' : ''}`}
          onClick={() => onToggleView('showNeedlePoints')}
          title="針落ち点を表示"
        >
          <Crosshair size={13} /> 針点
        </button>
        <button
          type="button"
          className={`hud-toggle ${view.showJumps ? 'active' : ''}`}
          onClick={() => onToggleView('showJumps')}
          title="ジャンプ糸・渡り糸を表示"
        >
          <Move size={13} /> ジャンプ
        </button>
        <button
          type="button"
          className={`hud-toggle ${view.showDensityHeatmap ? 'heat-active' : ''}`}
          onClick={() => onToggleView('showDensityHeatmap')}
          title="針の過密エリア（糸切れ・団子リスク）をヒートマップ表示"
        >
          <Flame size={13} /> 密度チェック
        </button>
        <button
          type="button"
          className={`hud-toggle ${view.showVectors ? 'active' : ''}`}
          onClick={() => onToggleView('showVectors')}
          title="ベクター輪郭線を表示"
        >
          <Layers size={13} /> 輪郭
        </button>
        <button
          type="button"
          className={`hud-toggle ${view.showGrid ? 'active' : ''}`}
          onClick={() => onToggleView('showGrid')}
          title="10mmグリッドを表示"
        >
          <Grid3X3 size={13} /> 10mm枠
        </button>
        {backdrop && (
          <button
            type="button"
            className={`hud-toggle ${view.showBackdrop ? 'active' : ''}`}
            onClick={() => onToggleView('showBackdrop')}
            title="下絵画像の表示切替"
          >
            <ImageIcon size={13} /> 下絵
          </button>
        )}
      </div>

      {/* Bottom-left Zoom & Coordinates */}
      <div className="canvas-hud-bottom-left">
        <button
          type="button"
          className="icon-mini-btn"
          onClick={() => setCamera((c) => ({ ...c, pxPerMm: Math.max(1.2, c.pxPerMm * 0.82) }))}
          title="縮小"
        >
          <ZoomOut size={14} />
        </button>
        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
          {Math.round((camera.pxPerMm / 5) * 100)}%
        </span>
        <button
          type="button"
          className="icon-mini-btn"
          onClick={() => setCamera((c) => ({ ...c, pxPerMm: Math.min(28, c.pxPerMm * 1.22) }))}
          title="拡大"
        >
          <ZoomIn size={14} />
        </button>
        <button type="button" className="icon-mini-btn" onClick={fitHoop} title="フープ全体を表示">
          <Maximize2 size={13} />
        </button>
        <span style={{ fontFamily: 'var(--font-mono)', marginLeft: 4 }}>
          {cursorMm.x.toFixed(1)}, {cursorMm.y.toFixed(1)} mm
        </span>
      </div>

      {/* Contextual Hint */}
      <div className="canvas-hint-banner">
        {tool === 'eye_stamp' && <Eye size={12} style={{ verticalAlign: -2, marginRight: 5 }} />}
        {toolHint[tool]}
      </div>
    </div>
  );
};
