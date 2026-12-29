import type {
  EmbroideryObject,
  FabricId,
  FabricPreset,
  HoopPreset,
  Point,
  StitchSettings,
} from '../types/embroidery';

export const FABRIC_PRESETS: FabricPreset[] = [
  {
    id: 'cotton',
    name: '綿・シーチング（標準）',
    description: 'ハンカチ・ポーチ・シャツなど標準的な布帛。バランス重視。',
    canvasBg: '#F6F3EC',
    textureType: 'cotton',
    defaults: {
      tatamiSpacing: 0.42,
      satinSpacing: 0.38,
      pullCompensation: 0.2,
      underlay: 'auto',
      stitchLength: 3.6,
      minStitchLength: 0.45,
      shortStitchRatio: 0.72,
    },
  },
  {
    id: 'twill',
    name: 'ツイル・キャンバス',
    description: 'トートバッグやワッペン向け。しっかりした厚地。',
    canvasBg: '#EFEAE0',
    textureType: 'twill',
    defaults: {
      tatamiSpacing: 0.44,
      satinSpacing: 0.4,
      pullCompensation: 0.15,
      underlay: 'edge_run',
      stitchLength: 4.0,
      minStitchLength: 0.45,
      shortStitchRatio: 0.72,
    },
  },
  {
    id: 'knit_tshirt',
    name: 'Tシャツ・ニット（伸縮）',
    description: '縮みやすい伸縮生地。強めのプル補正と格子下縫いで輪郭ズレを防止。',
    canvasBg: '#F4F4F2',
    textureType: 'linen',
    defaults: {
      tatamiSpacing: 0.46,
      satinSpacing: 0.4,
      pullCompensation: 0.35,
      underlay: 'edge_and_tatami',
      stitchLength: 3.4,
      minStitchLength: 0.5,
      shortStitchRatio: 0.7,
    },
  },
  {
    id: 'felt',
    name: 'フェルト',
    description: 'ズレにくく縫いやすい。ブローチやアップリケに最適。',
    canvasBg: '#F5EFE6',
    textureType: 'felt',
    defaults: {
      tatamiSpacing: 0.42,
      satinSpacing: 0.38,
      pullCompensation: 0.12,
      underlay: 'edge_run',
      stitchLength: 3.8,
      minStitchLength: 0.4,
      shortStitchRatio: 0.75,
    },
  },
  {
    id: 'towel',
    name: 'タオル・パイル地',
    description: '毛足の沈み込みを防ぐ高密度＋しっかり下縫い（水溶性シート推奨）。',
    canvasBg: '#F8F6F0',
    textureType: 'towel',
    defaults: {
      tatamiSpacing: 0.38,
      satinSpacing: 0.35,
      pullCompensation: 0.35,
      underlay: 'edge_and_tatami',
      stitchLength: 3.8,
      minStitchLength: 0.5,
      shortStitchRatio: 0.7,
    },
  },
  {
    id: 'denim',
    name: 'デニム',
    description: '硬い織地。針折れ防止のため極小ステッチを避け余裕のある密度。',
    canvasBg: '#DCE3EC',
    textureType: 'denim',
    defaults: {
      tatamiSpacing: 0.45,
      satinSpacing: 0.42,
      pullCompensation: 0.15,
      underlay: 'edge_run',
      stitchLength: 4.2,
      minStitchLength: 0.55,
      shortStitchRatio: 0.72,
    },
  },
  {
    id: 'organza',
    name: '薄地・オーガンジー',
    description: '引きつれ（パッカリング）を防ぐ軽めの密度と最小下縫い。',
    canvasBg: '#FAF8F5',
    textureType: 'linen',
    defaults: {
      tatamiSpacing: 0.52,
      satinSpacing: 0.45,
      pullCompensation: 0.1,
      underlay: 'center_run',
      stitchLength: 3.2,
      minStitchLength: 0.45,
      shortStitchRatio: 0.75,
    },
  },
  {
    id: 'cap',
    name: 'キャップ・帽子',
    description: '曲面でのズレを最小化するため強めのプル補正＋下縫い固定。',
    canvasBg: '#EAE6DD',
    textureType: 'twill',
    defaults: {
      tatamiSpacing: 0.42,
      satinSpacing: 0.38,
      pullCompensation: 0.38,
      underlay: 'edge_and_tatami',
      stitchLength: 3.6,
      minStitchLength: 0.5,
      shortStitchRatio: 0.7,
    },
  },
];

export const HOOP_PRESETS: HoopPreset[] = [
  { id: 'brother-100x100', name: '100 × 100 mm（標準 / SKiTCH PP1 / Parie）', brand: 'Brother', widthMm: 100, heightMm: 100 },
  { id: 'brother-130x180', name: '130 × 180 mm（L枠 / Innov-is）', brand: 'Brother', widthMm: 130, heightMm: 180 },
  { id: 'brother-160x260', name: '160 × 260 mm（大型枠）', brand: 'Brother', widthMm: 160, heightMm: 260 },
  { id: 'brother-200x300', name: '200 × 300 mm（特大枠 / PR）', brand: 'Brother', widthMm: 200, heightMm: 300 },
  { id: 'brother-60x20', name: '60 × 20 mm（ワンポイント小物枠）', brand: 'Brother', widthMm: 60, heightMm: 20 },
];

export function getFabricPreset(id: FabricId): FabricPreset {
  return FABRIC_PRESETS.find((f) => f.id === id) ?? FABRIC_PRESETS[0];
}

export function createDefaultStitchSettings(
  type: StitchSettings['type'],
  fabric: FabricPreset = FABRIC_PRESETS[0]
): StitchSettings {
  return {
    type,
    spacing:
      type === 'satin' || type === 'satin_fill'
        ? fabric.defaults.satinSpacing
        : fabric.defaults.tatamiSpacing,
    stitchLength:
      type === 'running' || type === 'triple' ? 2.2 : fabric.defaults.stitchLength,
    angleDeg: 45,
    stagger: 0.33,
    satinWidth: type === 'satin' ? 2.4 : 2.0,
    pullCompensation: fabric.defaults.pullCompensation,
    underlay: fabric.defaults.underlay,
    lockStitch: 'fine',
    autoSplitLength: 7.2,
    shortStitches: true,
    minStitchLength: fabric.defaults.minStitchLength,
    crossSize: 2.5,
    removeOverlap: type === 'tatami',
    isDetailPart: type === 'satin_fill',
  };
}

// Geometry helpers for sample presets
function makeEllipse(cx: number, cy: number, rx: number, ry: number, steps = 36): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return pts;
}

function makeStar(cx: number, cy: number, outerR: number, innerR: number, spikes = 5): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = -Math.PI / 2 + (i * Math.PI) / spikes;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

function makePetal(cx: number, cy: number, angleRad: number, length: number, width: number): Point[] {
  const pts: Point[] = [];
  const steps = 24;
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const lx = Math.cos(t) * (length * 0.5) + length * 0.55;
    const ly = Math.sin(t) * (width * 0.5) * (0.75 + 0.25 * Math.cos(t));
    const rx = lx * Math.cos(angleRad) - ly * Math.sin(angleRad);
    const ry = lx * Math.sin(angleRad) + ly * Math.cos(angleRad);
    pts.push({ x: cx + rx, y: cy + ry });
  }
  return pts;
}

export interface SampleDesign {
  id: string;
  name: string;
  subtitle: string;
  objects: EmbroideryObject[];
}

export function createSampleDesigns(): SampleDesign[] {
  const fabric = FABRIC_PRESETS[0];

  // Sample 1: Cute Cat Face — specifically demonstrates clean eyes, highlights, and crisp outlines!
  const catHead: Point[] = [
    { x: -24, y: -6 },
    { x: -27, y: -27 }, // left ear tip
    { x: -10, y: -17 },
    { x: 0, y: -19 },
    { x: 10, y: -17 },
    { x: 27, y: -27 }, // right ear tip
    { x: 24, y: -6 },
    { x: 28, y: 6 },
    { x: 24, y: 18 },
    { x: 13, y: 24 },
    { x: 0, y: 26 },
    { x: -13, y: 24 },
    { x: -24, y: 18 },
    { x: -28, y: 6 },
  ];

  const leftEarInner: Point[] = [
    { x: -22, y: -9 },
    { x: -23, y: -21 },
    { x: -13, y: -14 },
  ];
  const rightEarInner: Point[] = [
    { x: 22, y: -9 },
    { x: 23, y: -21 },
    { x: 13, y: -14 },
  ];

  const catSample: SampleDesign = {
    id: 'sample-cat',
    name: 'おすましネコ（目・輪郭お手本）',
    subtitle: 'タタミ顔＋マイクロサテン瞳＋ハイライト＋サテン輪郭で実機ズレ防止',
    objects: [
      {
        id: 'cat-head-fill',
        name: '顔のベース塗り（タタミ）',
        visible: true,
        locked: false,
        threadIndex: 47, // Beige
        closed: true,
        points: catHead,
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('tatami', fabric),
          angleDeg: 35,
          pullCompensation: 0.25,
          underlay: 'edge_and_tatami',
        },
      },
      {
        id: 'cat-ear-l',
        name: '左耳の内側（サテン塗り）',
        visible: true,
        locked: false,
        threadIndex: 27, // Salmon Pink
        closed: true,
        points: leftEarInner,
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          angleDeg: 135,
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-ear-r',
        name: '右耳の内側（サテン塗り）',
        visible: true,
        locked: false,
        threadIndex: 27,
        closed: true,
        points: rightEarInner,
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          angleDeg: 45,
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-cheek-l',
        name: '左ほっぺ',
        visible: true,
        locked: false,
        threadIndex: 43, // Pink
        closed: true,
        points: makeEllipse(-15, 7, 4.2, 2.6, 20),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          angleDeg: 90,
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-cheek-r',
        name: '右ほっぺ',
        visible: true,
        locked: false,
        threadIndex: 43,
        closed: true,
        points: makeEllipse(15, 7, 4.2, 2.6, 20),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          angleDeg: 90,
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-eye-l',
        name: '左目（マイクロサテン・くり抜きなし）',
        visible: true,
        locked: false,
        threadIndex: 20, // Black
        closed: true,
        points: makeEllipse(-10, -1, 3.2, 3.8, 24),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          spacing: 0.34,
          angleDeg: 0,
          pullCompensation: 0.15,
          underlay: 'center_run',
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-eye-r',
        name: '右目（マイクロサテン・くり抜きなし）',
        visible: true,
        locked: false,
        threadIndex: 20,
        closed: true,
        points: makeEllipse(10, -1, 3.2, 3.8, 24),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          spacing: 0.34,
          angleDeg: 0,
          pullCompensation: 0.15,
          underlay: 'center_run',
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-eye-hl-l',
        name: '左目ハイライト（精密サテン）',
        visible: true,
        locked: false,
        threadIndex: 29, // White
        closed: true,
        points: makeEllipse(-11, -2.3, 1.15, 1.15, 16),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          spacing: 0.32,
          angleDeg: 45,
          underlay: 'none',
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-eye-hl-r',
        name: '右目ハイライト（精密サテン）',
        visible: true,
        locked: false,
        threadIndex: 29,
        closed: true,
        points: makeEllipse(9, -2.3, 1.15, 1.15, 16),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          spacing: 0.32,
          angleDeg: 45,
          underlay: 'none',
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-nose',
        name: '鼻',
        visible: true,
        locked: false,
        threadIndex: 25, // Deep Rose
        closed: true,
        points: [
          { x: -2.4, y: 4.0 },
          { x: 2.4, y: 4.0 },
          { x: 0, y: 6.8 },
        ],
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin_fill', fabric),
          angleDeg: 0,
          underlay: 'none',
          isDetailPart: true,
          removeOverlap: false,
        },
      },
      {
        id: 'cat-mouth',
        name: '口（三重縫い）',
        visible: true,
        locked: false,
        threadIndex: 24, // Dark Brown
        closed: false,
        points: [
          { x: -6.5, y: 10.5 },
          { x: -3.5, y: 12.2 },
          { x: 0, y: 8.6 },
          { x: 3.5, y: 12.2 },
          { x: 6.5, y: 10.5 },
        ],
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('triple', fabric),
          stitchLength: 1.8,
          underlay: 'none',
        },
      },
      {
        id: 'cat-outline',
        name: '顔の輪郭線（サテン2.0mm）',
        visible: true,
        locked: false,
        threadIndex: 24, // Dark Brown
        closed: true,
        points: catHead,
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin', fabric),
          satinWidth: 2.0,
          spacing: 0.38,
          underlay: 'center_run',
          shortStitches: true,
        },
      },
    ],
  };

  // Sample 2: Botanical Flower
  const flowerObjects: EmbroideryObject[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3;
    flowerObjects.push({
      id: `flower-petal-${i}`,
      name: `花びら ${i + 1}`,
      visible: true,
      locked: false,
      threadIndex: i % 2 === 0 ? 48 : 25,
      closed: true,
      points: makePetal(0, 0, angle, 22, 13),
      holes: [],
      stitch: {
        ...createDefaultStitchSettings('tatami', fabric),
        angleDeg: Math.round(((angle * 180) / Math.PI + 90) % 180),
        pullCompensation: 0.22,
      },
    });
  }
  flowerObjects.push({
    id: 'flower-center',
    name: '花芯（タタミ）',
    visible: true,
    locked: false,
    threadIndex: 11, // Deep Gold
    closed: true,
    points: makeEllipse(0, 0, 8.5, 8.5, 30),
    holes: [],
    stitch: {
      ...createDefaultStitchSettings('tatami', fabric),
      angleDeg: 45,
      removeOverlap: true,
    },
  });
  flowerObjects.push({
    id: 'flower-center-ring',
    name: '花芯リング（サテン）',
    visible: true,
    locked: false,
    threadIndex: 6, // Reddish Brown
    closed: true,
    points: makeEllipse(0, 0, 8.5, 8.5, 30),
    holes: [],
    stitch: {
      ...createDefaultStitchSettings('satin', fabric),
      satinWidth: 1.8,
      underlay: 'center_run',
    },
  });

  const flowerSample: SampleDesign = {
    id: 'sample-flower',
    name: 'ボタニカルフラワー',
    subtitle: '花びらごとに縫い角度を放射状に設定し、糸の光沢を演出',
    objects: flowerObjects,
  };

  // Sample 3: Star Badge
  const starSample: SampleDesign = {
    id: 'sample-star',
    name: 'スターワッペン',
    subtitle: '二重枠サテン＋星型タタミ＋自動くり抜き確認用',
    objects: [
      {
        id: 'badge-bg',
        name: '円形ベース',
        visible: true,
        locked: false,
        threadIndex: 1, // Prussian Blue
        closed: true,
        points: makeEllipse(0, 0, 32, 32, 48),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('tatami', fabric),
          angleDeg: 20,
        },
      },
      {
        id: 'badge-star',
        name: '中央の星',
        visible: true,
        locked: false,
        threadIndex: 58, // Harvest Gold
        closed: true,
        points: makeStar(0, 0, 21, 9, 5),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('tatami', fabric),
          angleDeg: 110,
          removeOverlap: true,
        },
      },
      {
        id: 'badge-border',
        name: '外周サテン縁取り（3.2mm）',
        visible: true,
        locked: false,
        threadIndex: 11,
        closed: true,
        points: makeEllipse(0, 0, 32, 32, 48),
        holes: [],
        stitch: {
          ...createDefaultStitchSettings('satin', fabric),
          satinWidth: 3.2,
          underlay: 'zigzag',
        },
      },
    ],
  };

  return [catSample, flowerSample, starSample];
}
