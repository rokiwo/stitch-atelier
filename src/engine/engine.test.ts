import { describe, expect, it } from 'vitest';
import { createSampleDesigns, FABRIC_PRESETS, HOOP_PRESETS } from '../data/presets';
import { traceImageDataToEmbroidery } from './imageTrace';
import { decodePesOrPec, encodeDST, encodePEC, encodePES } from './pesFormat';
import { compilePattern } from './stitchOptimizer';
import { parseSvgPathD } from './svgParser';

describe('StitchAtelier Core Embroidery Engine & Brother PES/PEC Codec', () => {
  it('compiles cat sample with clean eyes, highlights, outline, and safe density', () => {
    const samples = createSampleDesigns();
    const cat = samples[0];
    const hoop = HOOP_PRESETS[0]; // 100x100
    const compiled = compilePattern(cat.objects, hoop);

    expect(compiled.stats.totalStitches).toBeGreaterThan(1500);
    expect(compiled.colorBlocks.length).toBeGreaterThanOrEqual(5);
    expect(compiled.bounds.width).toBeGreaterThan(45);
    expect(compiled.bounds.width).toBeLessThan(80);
    expect(compiled.issues.some((i) => i.severity === 'error')).toBe(false);
  });

  it('encodes and decodes Brother PES v1 and PEC cleanly with matching stitch count and threads', () => {
    const samples = createSampleDesigns();
    const cat = samples[0];
    const hoop = HOOP_PRESETS[0];
    const compiled = compilePattern(cat.objects, hoop);

    const pesBytes = encodePES(compiled, 'CatTest');
    expect(String.fromCharCode(...pesBytes.slice(0, 8))).toBe('#PES0001');

    const pecBytes = encodePEC(compiled, 'CatTest');
    expect(String.fromCharCode(...pecBytes.slice(0, 8))).toBe('#PEC0001');

    const dstBytes = encodeDST(compiled, 'CatTest');
    expect(dstBytes.length).toBeGreaterThan(512);

    const decodedPes = decodePesOrPec(new Uint8Array(pesBytes).buffer, 'CatTest');
    const decodedStitchCount = decodedPes.stitches.filter((s) => s.command === 'stitch').length;
    expect(decodedStitchCount).toBeGreaterThan(compiled.stats.totalStitches * 0.95);
    expect(decodedPes.objects.length).toBeGreaterThan(3);

    const decodedPec = decodePesOrPec(new Uint8Array(pecBytes).buffer, 'CatTest');
    const decodedPecStitchCount = decodedPec.stitches.filter((s) => s.command === 'stitch').length;
    expect(decodedPecStitchCount).toBe(decodedStitchCount);
  });

  it('traces synthetic face image preserving white eye catchlights inside dark eyes', () => {
    // 100x100 synthetic image: white background, beige circle face, black eye, tiny white catchlight inside eye
    const w = 100;
    const h = 100;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const dx = x - 50;
        const dy = y - 50;
        const dFace = Math.hypot(dx, dy);
        const dEye = Math.hypot(x - 40, y - 46);
        const dCatch = Math.hypot(x - 38.5, y - 44.5);

        if (dCatch <= 2.2) {
          // White eye catchlight! Must NOT be erased by background removal!
          data[idx] = 250; data[idx + 1] = 250; data[idx + 2] = 250; data[idx + 3] = 255;
        } else if (dEye <= 7.5) {
          // Black eye!
          data[idx] = 15; data[idx + 1] = 15; data[idx + 2] = 15; data[idx + 3] = 255;
        } else if (dFace <= 36) {
          // Beige face
          data[idx] = 238; data[idx + 1] = 215; data[idx + 2] = 180; data[idx + 3] = 255;
        } else {
          // Outer white background (should be removed by border flood-fill)
          data[idx] = 255; data[idx + 1] = 255; data[idx + 2] = 255; data[idx + 3] = 255;
        }
      }
    }

    const imgData = { width: w, height: h, data } as unknown as ImageData;
    // Polyfill ImageData in Node test env
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as Record<string, unknown>).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(d: Uint8ClampedArray, width: number, height: number) {
          this.data = d;
          this.width = width;
          this.height = height;
        }
      };
    }

    const result = traceImageDataToEmbroidery(
      imgData,
      {
        targetWidthMm: 80,
        maxColors: 4,
        removeOuterBackground: true,
        autoCrop: true,
        removeSoftShadow: false,
        flatten3D: false,
        bgTolerance: 22,
        defringeStrength: 1,
        minRegionMm2: 1.5,
        protectDetails: true,
        smoothness: 1,
        snapToBrotherThreads: true,
        addAutoOutlines: false,
        outlineWidthMm: 1.8,
        mode: 'illustration',
        crossSizeMm: 2.5,
      },
      FABRIC_PRESETS[0]
    );

    // Should produce: 1 beige face (tatami), 1 black eye (satin_fill), 1 white catchlight (satin_fill detail)
    expect(result.objects.length).toBeGreaterThanOrEqual(3);
    const hasTatamiFace = result.objects.some((o) => o.stitch.type === 'tatami');
    const hasDetailSatin = result.objects.some((o) => o.stitch.type === 'satin_fill' && o.stitch.isDetailPart);
    const hasWhiteHighlight = result.objects.some((o) => o.threadIndex === 29); // Brother White
    expect(hasTatamiFace).toBe(true);
    expect(hasDetailSatin).toBe(true);
    expect(hasWhiteHighlight).toBe(true);
  });

  it('parses SVG path commands accurately', () => {
    const subpaths = parseSvgPathD('M 0 0 L 20 0 C 30 0 30 20 20 20 Z');
    expect(subpaths.length).toBe(1);
    expect(subpaths[0].closed).toBe(true);
    expect(subpaths[0].points.length).toBeGreaterThan(8);
  });
});
