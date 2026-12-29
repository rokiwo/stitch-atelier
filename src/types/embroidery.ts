export interface Point {
  x: number; // mm, centered around hoop (0, 0)
  y: number; // mm, positive down
  width?: number; // optional variable width for pressure-sensitive satin brush (mm)
}

export type StitchType =
  | 'tatami'
  | 'satin'
  | 'satin_fill' // micro-satin for small shapes like eyes/highlights
  | 'running'
  | 'triple'
  | 'cross_stitch'
  | 'applique';

export type UnderlayType =
  | 'auto'
  | 'none'
  | 'center_run'
  | 'edge_run'
  | 'zigzag'
  | 'tatami_cross'
  | 'edge_and_tatami';

export type LockStitchMode = 'fine' | 'firm' | 'none';

export type FabricId =
  | 'cotton'
  | 'twill'
  | 'knit_tshirt'
  | 'felt'
  | 'towel'
  | 'denim'
  | 'organza'
  | 'cap';

export interface FabricPreset {
  id: FabricId;
  name: string;
  description: string;
  canvasBg: string;
  textureType: 'linen' | 'cotton' | 'twill' | 'felt' | 'denim' | 'towel';
  defaults: {
    tatamiSpacing: number; // mm between rows (e.g. 0.40mm)
    satinSpacing: number; // mm between satin swings (e.g. 0.38mm)
    pullCompensation: number; // mm expansion along stitch direction
    underlay: UnderlayType;
    stitchLength: number; // mm
    minStitchLength: number; // mm
    shortStitchRatio: number; // 0..1 for satin inner curves
  };
}

export interface HoopPreset {
  id: string;
  name: string;
  brand: string;
  widthMm: number;
  heightMm: number;
}

export interface BrotherThread {
  pecIndex: number; // 1..64
  code: string;
  nameJa: string;
  nameEn: string;
  hex: string;
  r: number;
  g: number;
  b: number;
}

export interface StitchSettings {
  type: StitchType;
  spacing: number; // row spacing (mm), smaller = denser
  stitchLength: number; // target stitch length (mm)
  angleDeg: number; // fill stitch angle in degrees (0..180)
  stagger: number; // tatami brick stagger (0.25, 0.33, 0.5)
  satinWidth: number; // width for stroked satin column (mm)
  pullCompensation: number; // mm added along stitch direction
  underlay: UnderlayType;
  lockStitch: LockStitchMode;
  autoSplitLength: number; // max satin swing before auto-splitting (mm)
  shortStitches: boolean; // prevent needle bunching on tight satin curves
  minStitchLength: number; // filter out dangerously short stitches (mm)
  crossSize: number; // grid size for cross stitch (mm)
  removeOverlap: boolean; // whether this layer cuts out larger layers beneath it
  isDetailPart?: boolean; // eyes / highlights: preserved on top, micro-satin optimized
}

export interface EmbroideryObject {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  threadIndex: number; // Brother PEC index 1..64
  closed: boolean; // true for filled shapes, false for open paths/strokes
  points: Point[]; // outer contour or stroke centerline (in mm)
  holes: Point[][]; // inner hole polygons (in mm), for closed shapes
  stitch: StitchSettings;
  groupTag?: string;
}

export interface BackdropImage {
  dataUrl: string;
  name: string;
  x: number; // center x in mm
  y: number; // center y in mm
  widthMm: number;
  heightMm: number;
  opacity: number;
  visible: boolean;
}

export type StitchCommand = 'stitch' | 'jump' | 'trim' | 'color_change' | 'stop' | 'end';

export interface StitchPoint {
  x: number; // mm
  y: number; // mm
  command: StitchCommand;
  threadIndex: number; // 1..64
  objectId?: string;
  isUnderlay?: boolean;
}

export interface ColorBlockSummary {
  blockIndex: number;
  threadIndex: number;
  stitchCount: number;
  startIndex: number;
  endIndex: number;
  objectNames: string[];
}

export interface DiagnosticIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  title: string;
  detail: string;
  x?: number;
  y?: number;
  objectId?: string;
  fixAction?: 'auto_optimize' | 'fit_hoop' | 'remove_short_stitches' | 'add_pull_comp';
}

export interface DensityCell {
  x: number; // mm center
  y: number; // mm center
  count: number; // needle penetrations in cell
}

export interface CompiledPattern {
  stitches: StitchPoint[];
  colorBlocks: ColorBlockSummary[];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  stats: {
    totalStitches: number;
    jumpCount: number;
    trimCount: number;
    colorChanges: number;
    threadLengthMeters: number;
    estimatedMinutes: number;
    maxDensityPerMm2: number;
  };
  densityGrid: DensityCell[];
  issues: DiagnosticIssue[];
}

export type ToolMode =
  | 'select'
  | 'node'
  | 'freehand'
  | 'satin_brush'
  | 'bezier'
  | 'shape_circle'
  | 'shape_rect'
  | 'shape_star'
  | 'shape_heart'
  | 'eye_stamp'
  | 'text';

export interface ViewSettings {
  realisticThread: boolean;
  showNeedlePoints: boolean;
  showJumps: boolean;
  showUnderlay: boolean;
  showDensityHeatmap: boolean;
  showVectors: boolean;
  showGrid: boolean;
  showBackdrop: boolean;
}
