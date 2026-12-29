import { createDefaultStitchSettings } from '../data/presets';
import type { EmbroideryObject, FabricPreset, Point } from '../types/embroidery';
import { traceImageDataToEmbroidery } from './imageTrace';

export interface TextDigitizeOptions {
  text: string;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  heightMm: number; // letter height in mm (e.g. 12..35mm)
  arcCurve: number; // -100..100 (0 = straight, positive = arch up, negative = arch down)
  threadIndex: number;
  stitchMode: 'satin_fill' | 'tatami';
}

/**
 * Digitizes any Japanese or Latin text into clean embroidery objects (with optional arch curvature)
 * by rendering high-resolution glyphs offscreen and extracting crisp micro-satin/tatami contours.
 */
export function digitizeTextToEmbroidery(
  options: TextDigitizeOptions,
  fabric: FabricPreset
): EmbroideryObject[] {
  const text = options.text.trim();
  if (!text) return [];

  const pxPerMm = 6;
  const fontPx = Math.max(36, Math.round(options.heightMm * pxPerMm));
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const fontSpec = `${options.fontWeight} ${fontPx}px ${options.fontFamily}`;
  ctx.font = fontSpec;
  const metrics = ctx.measureText(text);
  const textW = Math.max(fontPx, Math.ceil(metrics.width));
  const pad = Math.round(fontPx * 0.45);
  canvas.width = textW + pad * 2;
  canvas.height = Math.round(fontPx * 1.65) + pad * 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = fontSpec;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#000000';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const targetWidthMm = canvas.width / pxPerMm;

  const traced = traceImageDataToEmbroidery(
    imgData,
    {
      targetWidthMm,
      maxColors: 2,
      removeOuterBackground: false,
      autoCrop: false,
      removeSoftShadow: false,
      flatten3D: false,
      bgTolerance: 15,
      defringeStrength: 0,
      minRegionMm2: 0.45,
      protectDetails: true,
      smoothness: 1,
      snapToBrotherThreads: true,
      addAutoOutlines: false,
      outlineWidthMm: 1.5,
      mode: 'illustration',
      crossSizeMm: 2.5,
    },
    fabric
  );

  // Apply optional arc distortion and override thread/stitch settings cleanly
  const bend = options.arcCurve / 100; // -1..1
  const warpPoint = (p: Point): Point => {
    if (Math.abs(bend) < 0.02) return p;
    const radius = Math.max(20, (targetWidthMm * 0.85) / Math.abs(bend));
    const angle = p.x / radius;
    const dir = Math.sign(bend);
    const r = radius - dir * p.y;
    return {
      x: Math.sin(angle) * r,
      y: dir * (radius - Math.cos(angle) * r),
    };
  };

  return traced.objects.map((obj, idx) => {
    const st = createDefaultStitchSettings(options.stitchMode, fabric);
    st.spacing = options.stitchMode === 'satin_fill' ? 0.36 : fabric.defaults.tatamiSpacing;
    st.angleDeg = obj.stitch.angleDeg;
    st.underlay = 'center_run';
    st.pullCompensation = fabric.defaults.pullCompensation;
    return {
      ...obj,
      id: `text-${Date.now().toString(36)}-${idx}`,
      name: `文字「${text.slice(0, 8)}」#${idx + 1}`,
      threadIndex: options.threadIndex,
      points: obj.points.map(warpPoint),
      holes: obj.holes.map((h) => h.map(warpPoint)),
      stitch: st,
    };
  });
}
