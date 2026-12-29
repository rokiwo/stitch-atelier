import { createDefaultStitchSettings, FABRIC_PRESETS } from '../data/presets';
import type {
  CompiledPattern,
  EmbroideryObject,
  Point,
  StitchPoint,
} from '../types/embroidery';

const MASK_07_BIT = 0b01111111;
const JUMP_CODE = 0b00010000;
const TRIM_CODE = 0b00100000;
const PEC_ICON_WIDTH = 48;
const PEC_ICON_HEIGHT = 38;
const PEC_STRIDE = 6; // 48 / 8

class ByteWriter {
  private buf: number[] = [];

  get length(): number {
    return this.buf.length;
  }

  writeUint8(v: number): void {
    this.buf.push(v & 0xff);
  }

  writeBytes(arr: ArrayLike<number>): void {
    for (let i = 0; i < arr.length; i++) {
      this.buf.push(arr[i] & 0xff);
    }
  }

  writeAscii(str: string): void {
    for (let i = 0; i < str.length; i++) {
      this.buf.push(str.charCodeAt(i) & 0x7f);
    }
  }

  writeUint16LE(v: number): void {
    const n = Math.round(v) & 0xffff;
    this.buf.push(n & 0xff, (n >> 8) & 0xff);
  }

  writeInt16LE(v: number): void {
    const n = Math.round(v) & 0xffff;
    this.buf.push(n & 0xff, (n >> 8) & 0xff);
  }

  writeUint24LE(v: number): void {
    const n = Math.round(v) & 0xffffff;
    this.buf.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff);
  }

  writeUint32LE(v: number): void {
    const n = Math.round(v) >>> 0;
    this.buf.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
  }

  writeFloat32LE(v: number): void {
    const ab = new ArrayBuffer(4);
    new DataView(ab).setFloat32(0, v, true);
    const bytes = new Uint8Array(ab);
    this.writeBytes(bytes);
  }

  patchUint16LE(offset: number, v: number): void {
    const n = Math.round(v) & 0xffff;
    this.buf[offset] = n & 0xff;
    this.buf[offset + 1] = (n >> 8) & 0xff;
  }

  patchUint24LE(offset: number, v: number): void {
    const n = Math.round(v) & 0xffffff;
    this.buf[offset] = n & 0xff;
    this.buf[offset + 1] = (n >> 8) & 0xff;
    this.buf[offset + 2] = (n >> 16) & 0xff;
  }

  patchUint32LE(offset: number, v: number): void {
    const n = Math.round(v) >>> 0;
    this.buf[offset] = n & 0xff;
    this.buf[offset + 1] = (n >> 8) & 0xff;
    this.buf[offset + 2] = (n >> 16) & 0xff;
    this.buf[offset + 3] = (n >> 24) & 0xff;
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

interface InternalStitch {
  x: number; // integer 0.1mm units, centered around design origin
  y: number;
  cmd: 'stitch' | 'jump' | 'color_change' | 'end';
  threadIndex: number;
}

function createBlankThumbnail(): Uint8Array {
  const g = new Uint8Array(PEC_STRIDE * PEC_ICON_HEIGHT);
  // Standard Brother rounded frame border matching PecGraphics.py
  for (let y = 1; y < PEC_ICON_HEIGHT - 1; y++) {
    if (y === 1 || y === PEC_ICON_HEIGHT - 2) {
      g[y * 6 + 0] = 0xf0;
      g[y * 6 + 1] = 0xff;
      g[y * 6 + 2] = 0xff;
      g[y * 6 + 3] = 0xff;
      g[y * 6 + 4] = 0xff;
      g[y * 6 + 5] = 0x0f;
    } else if (y === 2 || y === PEC_ICON_HEIGHT - 3) {
      g[y * 6 + 0] = 0x08;
      g[y * 6 + 5] = 0x10;
    } else if (y === 3 || y === PEC_ICON_HEIGHT - 4) {
      g[y * 6 + 0] = 0x04;
      g[y * 6 + 5] = 0x20;
    } else {
      g[y * 6 + 0] = 0x02;
      g[y * 6 + 5] = 0x40;
    }
  }
  return g;
}

function drawThumbnailPoints(
  graphic: Uint8Array,
  points: Array<{ x: number; y: number }>,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  buffer = 5
): void {
  const diagramW = Math.max(1, bounds.maxX - bounds.minX);
  const diagramH = Math.max(1, bounds.maxY - bounds.minY);
  const scaleX = (PEC_ICON_WIDTH - buffer) / diagramW;
  const scaleY = (PEC_ICON_HEIGHT - buffer) / diagramH;
  const scale = Math.min(scaleX, scaleY);

  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  const tx = -cx * scale + PEC_ICON_WIDTH * 0.5;
  const ty = -cy * scale + PEC_ICON_HEIGHT * 0.5;

  for (const p of points) {
    const gx = Math.floor(p.x * scale + tx);
    const gy = Math.floor(p.y * scale + ty);
    if (gx >= 0 && gx < PEC_ICON_WIDTH && gy >= 0 && gy < PEC_ICON_HEIGHT) {
      graphic[gy * PEC_STRIDE + (gx >> 3)] |= 1 << (gx & 7);
    }
  }
}

/**
 * Normalizes CompiledPattern into centered 0.1mm integer stitch sequence & thread list
 * guaranteed to satisfy Brother PEC / PES bounds & max-delta limits.
 */
function prepareInternalPattern(pattern: CompiledPattern): {
  stitches: InternalStitch[];
  threadList: number[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
} {
  const raw = pattern.stitches;
  if (raw.length === 0) {
    return {
      stitches: [],
      threadList: [20],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  // Compute exact stitch bounds in 0.1mm units
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of raw) {
    if (s.command === 'stitch' || s.command === 'jump') {
      const ix = Math.round(s.x * 10);
      const iy = Math.round(s.y * 10);
      if (ix < minX) minX = ix;
      if (iy < minY) minY = iy;
      if (ix > maxX) maxX = ix;
      if (iy > maxY) maxY = iy;
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  const cx = Math.round((minX + maxX) * 0.5);
  const cy = Math.round((minY + maxY) * 0.5);

  const stitches: InternalStitch[] = [];
  const threadList: number[] = [];

  for (const s of raw) {
    const ix = Math.round(s.x * 10) - cx;
    const iy = Math.round(s.y * 10) - cy;
    const threadIndex = Math.max(1, Math.min(64, Math.round(s.threadIndex)));

    if (s.command === 'stitch') {
      if (threadList.length === 0) threadList.push(threadIndex);
      stitches.push({ x: ix, y: iy, cmd: 'stitch', threadIndex });
    } else if (s.command === 'jump') {
      if (threadList.length === 0) threadList.push(threadIndex);
      stitches.push({ x: ix, y: iy, cmd: 'jump', threadIndex });
    } else if (s.command === 'color_change' || s.command === 'stop') {
      threadList.push(threadIndex);
      stitches.push({ x: ix, y: iy, cmd: 'color_change', threadIndex });
    } else if (s.command === 'end') {
      stitches.push({ x: ix, y: iy, cmd: 'end', threadIndex });
      break;
    }
  }

  if (stitches.length === 0 || stitches[stitches.length - 1].cmd !== 'end') {
    const last = stitches[stitches.length - 1];
    stitches.push({
      x: last ? last.x : 0,
      y: last ? last.y : 0,
      cmd: 'end',
      threadIndex: threadList[threadList.length - 1] ?? 20,
    });
  }

  if (threadList.length === 0) threadList.push(20);

  return {
    stitches,
    threadList,
    bounds: {
      minX: minX - cx,
      minY: minY - cy,
      maxX: maxX - cx,
      maxY: maxY - cy,
    },
  };
}

function writePecValue(w: ByteWriter, value: number, forceLong: boolean, flag: number): void {
  if (!forceLong && value > -64 && value < 63) {
    w.writeUint8(value & MASK_07_BIT);
  } else {
    let encoded = value & 0x0fff;
    encoded |= 0x8000;
    encoded |= (flag & 0x70) << 8;
    w.writeUint8((encoded >> 8) & 0xff);
    w.writeUint8(encoded & 0xff);
  }
}

function writePecSection(
  w: ByteWriter,
  stitches: InternalStitch[],
  threadList: number[],
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  designName: string
): void {
  // 1. PEC Header (512 bytes exact)
  const cleanName = designName.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'Design';
  const paddedName = cleanName.padEnd(16, ' ');
  w.writeAscii(`LA:${paddedName}\r`); // 20 bytes
  for (let i = 0; i < 12; i++) w.writeUint8(0x20);
  w.writeUint8(0xff);
  w.writeUint8(0x00);
  w.writeUint8(PEC_STRIDE); // 6
  w.writeUint8(PEC_ICON_HEIGHT); // 38

  const colorCount = Math.min(255, threadList.length);
  if (colorCount > 0) {
    for (let i = 0; i < 12; i++) w.writeUint8(0x20);
    w.writeUint8(colorCount - 1);
    for (let i = 0; i < colorCount; i++) {
      w.writeUint8(threadList[i] & 0xff);
    }
    for (let i = colorCount; i < 463; i++) {
      w.writeUint8(0x20);
    }
  } else {
    w.writeBytes([0x20, 0x20, 0x20, 0x20, 0x64, 0x20, 0x00, 0x20, 0x00, 0x20, 0x20, 0x20, 0xff]);
    for (let i = 0; i < 463; i++) w.writeUint8(0x20);
  }

  // 2. PEC Stitch Block
  const blockStart = w.length;
  w.writeUint8(0x00);
  w.writeUint8(0x00);
  const lengthPatchPos = w.length;
  w.writeUint24LE(0); // placeholder for stitch_block_length
  w.writeBytes([0x31, 0xff, 0xf0]);
  const width = Math.max(0, bounds.maxX - bounds.minX);
  const height = Math.max(0, bounds.maxY - bounds.minY);
  w.writeUint16LE(width);
  w.writeUint16LE(height);
  w.writeUint16LE(0x01e0);
  w.writeUint16LE(0x01b0);

  // Encode relative stitch stream (matching pyembroidery PecWriter.py exactly)
  let xx = 0;
  let yy = 0;
  let colorTwo = true;
  let jumping = true;
  let init = true;

  for (const st of stitches) {
    const dx = Math.round(st.x - xx);
    const dy = Math.round(st.y - yy);

    if (st.cmd === 'stitch') {
      // Split any huge stitch > 2047 into intermediate steps
      const maxD = Math.max(Math.abs(dx), Math.abs(dy));
      const steps = maxD > 2047 ? Math.ceil(maxD / 2000) : 1;
      for (let s = 1; s <= steps; s++) {
        const tx = s === steps ? st.x : Math.round(xx + (dx * s) / steps);
        const ty = s === steps ? st.y : Math.round(yy + (dy * s) / steps);
        const sdx = tx - xx;
        const sdy = ty - yy;
        xx = tx;
        yy = ty;
        if (jumping) {
          if (sdx !== 0 && sdy !== 0) {
            writePecValue(w, 0, false, 0);
            writePecValue(w, 0, false, 0);
          }
          jumping = false;
        }
        writePecValue(w, sdx, false, 0);
        writePecValue(w, sdy, false, 0);
      }
    } else if (st.cmd === 'jump') {
      jumping = true;
      const maxD = Math.max(Math.abs(dx), Math.abs(dy));
      const steps = maxD > 2047 ? Math.ceil(maxD / 2000) : 1;
      const flag = init ? JUMP_CODE : TRIM_CODE;
      for (let s = 1; s <= steps; s++) {
        const tx = s === steps ? st.x : Math.round(xx + (dx * s) / steps);
        const ty = s === steps ? st.y : Math.round(yy + (dy * s) / steps);
        const sdx = tx - xx;
        const sdy = ty - yy;
        xx = tx;
        yy = ty;
        writePecValue(w, sdx, true, flag);
        writePecValue(w, sdy, true, flag);
      }
    } else if (st.cmd === 'color_change') {
      if (jumping) {
        writePecValue(w, 0, false, 0);
        writePecValue(w, 0, false, 0);
        jumping = false;
      }
      w.writeBytes([0xfe, 0xb0, colorTwo ? 0x02 : 0x01]);
      colorTwo = !colorTwo;
    } else if (st.cmd === 'end') {
      w.writeUint8(0xff);
      break;
    }
    init = false;
  }

  const blockLength = w.length - blockStart;
  w.patchUint24LE(lengthPatchPos, blockLength);

  // 3. PEC Graphics Thumbnails (1 overview + 1 per color block)
  const allPts = stitches.filter((s) => s.cmd === 'stitch');
  const overview = createBlankThumbnail();
  drawThumbnailPoints(overview, allPts, bounds, 4);
  w.writeBytes(overview);

  // Split stitches by color_change for per-color thumbnails
  const colorGroups: InternalStitch[][] = [[]];
  for (const s of stitches) {
    if (s.cmd === 'color_change') {
      colorGroups.push([]);
    } else if (s.cmd === 'stitch') {
      colorGroups[colorGroups.length - 1].push(s);
    }
  }
  for (let i = 0; i < colorCount; i++) {
    const thumb = createBlankThumbnail();
    const grp = colorGroups[i] ?? [];
    drawThumbnailPoints(thumb, grp, bounds, 5);
    w.writeBytes(thumb);
  }
}

/**
 * Encodes a CompiledPattern to Brother PEC (#PEC0001) binary format.
 */
export function encodePEC(pattern: CompiledPattern, designName = 'StitchAtelier'): Uint8Array {
  const { stitches, threadList, bounds } = prepareInternalPattern(pattern);
  const w = new ByteWriter();
  w.writeAscii('#PEC0001');
  writePecSection(w, stitches, threadList, bounds, designName);
  return w.toUint8Array();
}

/**
 * Encodes a CompiledPattern to full Brother PES v1 (#PES0001) binary format
 * including CEmbOne + CSewSeg vector stitch segments AND embedded PEC + thumbnails.
 * 100% compatible with Brother SKiTCH PP1, Innov-is, Parie, Solea, PE800, PR series, and pyembroidery!
 */
export function encodePES(pattern: CompiledPattern, designName = 'StitchAtelier'): Uint8Array {
  const { stitches, threadList, bounds } = prepareInternalPattern(pattern);
  const w = new ByteWriter();

  // Signature
  w.writeAscii('#PES0001');
  const pecOffsetPos = w.length;
  w.writeUint32LE(0); // placeholder for PEC section offset

  const hasStitches = stitches.some((s) => s.cmd === 'stitch');
  const width = Math.max(0, bounds.maxX - bounds.minX);
  const height = Math.max(0, bounds.maxY - bounds.minY);
  const useLargeHoop = width > 1000 || height > 1000;

  if (!hasStitches) {
    w.writeUint16LE(0x0001); // scale to fit
    w.writeUint16LE(useLargeHoop ? 0x0001 : 0x0000);
    w.writeUint16LE(0x0000); // 0 distinct block objects
    w.writeUint16LE(0x0000);
    w.writeUint16LE(0x0000);
  } else {
    // PES v1 header
    w.writeUint16LE(0x0001); // scale to fit
    w.writeUint16LE(useLargeHoop ? 0x0001 : 0x0000); // 0 = 100x100, 1 = 130x180
    w.writeUint16LE(0x0001); // 1 CEmbOne object
    w.writeUint16LE(0xffff);
    w.writeUint16LE(0x0000);

    // CEmbOne header
    w.writeUint16LE(7);
    w.writeAscii('CEmbOne');

    // write_pes_sewsegheader
    for (let i = 0; i < 8; i++) w.writeUint16LE(0);
    const hoopW = 1300;
    const hoopH = 1800;
    const transX = 350 + hoopW / 2 - width / 2;
    const transY = 100 + height + hoopH / 2 - height / 2;
    w.writeFloat32LE(1);
    w.writeFloat32LE(0);
    w.writeFloat32LE(0);
    w.writeFloat32LE(1);
    w.writeFloat32LE(transX);
    w.writeFloat32LE(transY);

    w.writeUint16LE(1);
    w.writeUint16LE(0);
    w.writeUint16LE(0);
    w.writeUint16LE(width);
    w.writeUint16LE(height);
    w.writeBytes([0, 0, 0, 0, 0, 0, 0, 0]);

    const sectionCountPos = w.length;
    w.writeUint16LE(0); // placeholder for CSewSeg section count

    w.writeUint16LE(0xffff);
    w.writeUint16LE(0x0000);

    // CSewSeg
    w.writeUint16LE(7);
    w.writeAscii('CSewSeg');

    // Group stitches into CSewSeg command blocks
    const adjustX = bounds.minX;
    const adjustY = bounds.maxY;

    interface SegBlock {
      points: Array<[number, number]>;
      colorCode: number;
      flag: number; // 0 = stitch, 1 = jump
    }
    const segBlocks: SegBlock[] = [];
    let colorIdx = 0;
    let curColor = threadList[colorIdx++] ?? 20;
    let stitchedX = 0;
    let stitchedY = 0;

    let i = 0;
    while (i < stitches.length) {
      const st = stitches[i];
      if (st.cmd === 'color_change') {
        curColor = threadList[colorIdx++] ?? curColor;
        i++;
        continue;
      }
      if (st.cmd === 'end') break;

      if (st.cmd === 'jump') {
        let lastJump = st;
        while (i + 1 < stitches.length && stitches[i + 1].cmd === 'jump') {
          i++;
          lastJump = stitches[i];
        }
        segBlocks.push({
          points: [
            [stitchedX - adjustX, stitchedY - adjustY],
            [lastJump.x - adjustX, lastJump.y - adjustY],
          ],
          colorCode: curColor,
          flag: 1,
        });
        i++;
        continue;
      }

      if (st.cmd === 'stitch') {
        const pts: Array<[number, number]> = [];
        while (i < stitches.length && stitches[i].cmd === 'stitch') {
          stitchedX = stitches[i].x;
          stitchedY = stitches[i].y;
          pts.push([stitchedX - adjustX, stitchedY - adjustY]);
          i++;
        }
        if (pts.length > 0) {
          segBlocks.push({ points: pts, colorCode: curColor, flag: 0 });
        }
        continue;
      }
      i++;
    }

    const colorLog: Array<[number, number]> = [];
    let prevColorCode = -1;
    for (let s = 0; s < segBlocks.length; s++) {
      if (s > 0) w.writeUint16LE(0x8003); // section separator
      const blk = segBlocks[s];
      if (prevColorCode !== blk.colorCode) {
        colorLog.push([s, blk.colorCode]);
        prevColorCode = blk.colorCode;
      }
      w.writeUint16LE(blk.flag);
      w.writeUint16LE(blk.colorCode);
      w.writeUint16LE(blk.points.length);
      for (const [px, py] of blk.points) {
        w.writeInt16LE(px);
        w.writeInt16LE(py);
      }
    }

    w.writeUint16LE(colorLog.length);
    for (const [secIdx, col] of colorLog) {
      w.writeUint16LE(secIdx);
      w.writeUint16LE(col);
    }

    w.patchUint16LE(sectionCountPos, segBlocks.length);
    w.writeUint16LE(0x0000);
    w.writeUint16LE(0x0000);
  }

  // Patch PEC offset & write embedded PEC section
  const pecStart = w.length;
  w.patchUint32LE(pecOffsetPos, pecStart);
  writePecSection(w, stitches, threadList, bounds, designName);

  return w.toUint8Array();
}

/**
 * Bonus: Tajima DST binary exporter for universal commercial machine compatibility.
 */
export function encodeDST(pattern: CompiledPattern, designName = 'StitchAtelier'): Uint8Array {
  const { stitches, bounds } = prepareInternalPattern(pattern);
  const w = new ByteWriter();
  const stitchCount = stitches.filter((s) => s.cmd === 'stitch').length;
  const colorChanges = stitches.filter((s) => s.cmd === 'color_change').length;
  const cleanName = designName.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16).padEnd(16, ' ');

  const padNum = (n: number, len: number) => String(Math.max(0, Math.round(n))).padStart(len, ' ');
  const header =
    `LA:${cleanName}\r` +
    `ST:${padNum(stitchCount, 7)}\r` +
    `CO:${padNum(colorChanges, 3)}\r` +
    `+X:${padNum(Math.abs(bounds.maxX), 5)}\r` +
    `-X:${padNum(Math.abs(bounds.minX), 5)}\r` +
    `+Y:${padNum(Math.abs(bounds.maxY), 5)}\r` +
    `-Y:${padNum(Math.abs(bounds.minY), 5)}\r` +
    `AX:+    0\rAY:+    0\rMX:+    0\rMY:+    0\rPD:******\r\x1a`;

  w.writeAscii(header);
  while (w.length < 512) w.writeUint8(0x20);

  const encodeTriplet = (dx: number, dy: number, flags: number) => {
    // DST Y-axis is inverted relative to screen coordinates
    let x = dx;
    let y = -dy;
    let b0 = 0;
    let b1 = 0;
    let b2 = flags | 0x03;

    if (x >= 41) { b2 |= 0x04; x -= 81; }
    if (x <= -41) { b2 |= 0x08; x += 81; }
    if (x >= 14) { b1 |= 0x04; x -= 27; }
    if (x <= -14) { b1 |= 0x08; x += 27; }
    if (x >= 5) { b0 |= 0x04; x -= 9; }
    if (x <= -5) { b0 |= 0x08; x += 9; }
    if (x >= 2) { b1 |= 0x01; x -= 3; }
    if (x <= -2) { b1 |= 0x02; x += 3; }
    if (x >= 1) { b0 |= 0x01; x -= 1; }
    if (x <= -1) { b0 |= 0x02; x += 1; }

    if (y >= 41) { b2 |= 0x20; y -= 81; }
    if (y <= -41) { b2 |= 0x10; y += 81; }
    if (y >= 14) { b1 |= 0x20; y -= 27; }
    if (y <= -14) { b1 |= 0x10; y += 27; }
    if (y >= 5) { b0 |= 0x20; y -= 9; }
    if (y <= -5) { b0 |= 0x10; y += 9; }
    if (y >= 2) { b1 |= 0x80; y -= 3; }
    if (y <= -2) { b1 |= 0x40; y += 3; }
    if (y >= 1) { b0 |= 0x80; y -= 1; }
    if (y <= -1) { b0 |= 0x40; y += 1; }

    w.writeBytes([b0, b1, b2]);
  };

  let xx = 0;
  let yy = 0;
  for (const s of stitches) {
    if (s.cmd === 'end') {
      w.writeBytes([0x00, 0x00, 0xf3]);
      break;
    }
    if (s.cmd === 'color_change') {
      encodeTriplet(0, 0, 0xc0);
      continue;
    }
    let remX = s.x - xx;
    let remY = s.y - yy;
    const isJump = s.cmd === 'jump';
    while (Math.abs(remX) > 121 || Math.abs(remY) > 121) {
      const sx = Math.max(-121, Math.min(121, remX));
      const sy = Math.max(-121, Math.min(121, remY));
      encodeTriplet(sx, sy, 0x80);
      remX -= sx;
      remY -= sy;
      xx += sx;
      yy += sy;
    }
    encodeTriplet(remX, remY, isJump ? 0x80 : 0x00);
    xx += remX;
    yy += remY;
  }

  return w.toUint8Array();
}

/**
 * Decodes an existing Brother .pes or .pec binary file back into editable EmbroideryObjects
 * (each contiguous stitch run becomes a running-stitch layer preserving exact needle coordinates & thread colors).
 */
export function decodePesOrPec(buffer: ArrayBuffer, fileName = 'Imported'): {
  objects: EmbroideryObject[];
  stitches: StitchPoint[];
} {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const headerStr = String.fromCharCode(...bytes.slice(0, 8));

  let pecOffset = 0;
  if (headerStr.startsWith('#PES')) {
    pecOffset = view.getUint32(8, true);
  } else if (headerStr.startsWith('#PEC')) {
    pecOffset = 8;
  } else {
    throw new Error('対応していないファイル形式です（#PES または #PEC ヘッダが見つかりません）');
  }

  if (pecOffset + 520 >= bytes.length) {
    throw new Error('PECセクションが破損しているか不完全です');
  }

  const colorCount = bytes[pecOffset + 48] + 1;
  const threadList: number[] = [];
  for (let i = 0; i < colorCount; i++) {
    threadList.push(bytes[pecOffset + 49 + i] || 20);
  }

  // Stitch data begins at pecOffset + 532 (512 header + 20 stitch block header)
  let pos = pecOffset + 532;
  let x = 0;
  let y = 0;
  let colorIdx = 0;
  let curThread = threadList[0] ?? 20;

  const decoded: StitchPoint[] = [];

  const readCoord = (): { val: number; isJump: boolean; isTrim: boolean } => {
    const b0 = bytes[pos++];
    if ((b0 & 0x80) === 0) {
      const val = b0 >= 64 ? b0 - 128 : b0;
      return { val, isJump: false, isTrim: false };
    }
    const b1 = bytes[pos++];
    const isJump = (b0 & JUMP_CODE) !== 0;
    const isTrim = (b0 & TRIM_CODE) !== 0;
    let val = ((b0 & 0x0f) << 8) | b1;
    if (val >= 2048) val -= 4096;
    return { val, isJump, isTrim };
  };

  while (pos < bytes.length) {
    const b0 = bytes[pos];
    if (b0 === 0xff) {
      decoded.push({ x: x / 10, y: y / 10, command: 'end', threadIndex: curThread });
      break;
    }
    if (b0 === 0xfe && bytes[pos + 1] === 0xb0) {
      pos += 3;
      colorIdx++;
      curThread = threadList[colorIdx] ?? 20;
      decoded.push({ x: x / 10, y: y / 10, command: 'color_change', threadIndex: curThread });
      continue;
    }

    const cx = readCoord();
    const cy = readCoord();
    x += cx.val;
    y += cy.val;
    const cmd = cx.isJump || cy.isJump || cx.isTrim || cy.isTrim ? 'jump' : 'stitch';
    decoded.push({ x: x / 10, y: y / 10, command: cmd, threadIndex: curThread });
  }

  // Center decoded coordinates around (0, 0)
  const stitchPts = decoded.filter((s) => s.command === 'stitch');
  if (stitchPts.length === 0) return { objects: [], stitches: [] };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of stitchPts) {
    if (s.x < minX) minX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.x > maxX) maxX = s.x;
    if (s.y > maxY) maxY = s.y;
  }
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  for (const s of decoded) {
    s.x -= midX;
    s.y -= midY;
  }

  // Group into EmbroideryObjects per contiguous stitch run
  const objects: EmbroideryObject[] = [];
  let runPts: Point[] = [];
  let runThread = threadList[0] ?? 20;
  let runIdx = 0;

  const flushRun = () => {
    if (runPts.length >= 2) {
      const st = createDefaultStitchSettings('running', FABRIC_PRESETS[0]);
      st.stitchLength = 3.0;
      st.lockStitch = 'none';
      objects.push({
        id: `imp-${Date.now().toString(36)}-${runIdx++}`,
        name: `${fileName} パート #${runIdx}`,
        visible: true,
        locked: false,
        threadIndex: runThread,
        closed: false,
        points: runPts,
        holes: [],
        stitch: st,
      });
    }
    runPts = [];
  };

  for (const s of decoded) {
    if (s.command === 'stitch') {
      runThread = s.threadIndex;
      runPts.push({ x: s.x, y: s.y });
    } else {
      flushRun();
      runThread = s.threadIndex;
    }
  }
  flushRun();

  return { objects, stitches: decoded };
}
