import type { BrotherThread } from '../types/embroidery';

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

// Complete Brother PEC 64-color palette matching pyembroidery EmbThreadPec.py (indices 1..64)
const RAW_THREADS: Array<[number, number, number, string, string]> = [
  [14, 31, 124, 'プルシアンブルー', 'Prussian Blue'], // 1
  [10, 85, 163, 'ブルー', 'Blue'], // 2
  [0, 135, 119, 'ティールグリーン', 'Teal Green'], // 3
  [75, 107, 175, 'コーンフラワーブルー', 'Cornflower Blue'], // 4
  [237, 23, 31, 'レッド', 'Red'], // 5
  [209, 92, 0, 'レディッシュブラウン', 'Reddish Brown'], // 6
  [145, 54, 151, 'マゼンタ', 'Magenta'], // 7
  [228, 154, 203, 'ライトライラック', 'Light Lilac'], // 8
  [145, 95, 172, 'ライラック', 'Lilac'], // 9
  [158, 214, 125, 'ミントグリーン', 'Mint Green'], // 10
  [232, 169, 0, 'ディープゴールド', 'Deep Gold'], // 11
  [254, 186, 53, 'オレンジ', 'Orange'], // 12
  [255, 255, 0, 'イエロー', 'Yellow'], // 13
  [112, 188, 31, 'ライムグリーン', 'Lime Green'], // 14
  [186, 152, 0, 'ブラス', 'Brass'], // 15
  [168, 168, 168, 'シルバー', 'Silver'], // 16
  [125, 111, 0, 'ラセットブラウン', 'Russet Brown'], // 17
  [255, 255, 179, 'クリームブラウン', 'Cream Brown'], // 18
  [79, 85, 86, 'ピューター', 'Pewter'], // 19
  [0, 0, 0, 'ブラック', 'Black'], // 20
  [11, 61, 145, 'ウルトラマリン', 'Ultramarine'], // 21
  [119, 1, 118, 'ロイヤルパープル', 'Royal Purple'], // 22
  [41, 49, 51, 'ダークグレー', 'Dark Gray'], // 23
  [42, 19, 1, 'ダークブラウン', 'Dark Brown'], // 24
  [246, 74, 138, 'ディープローズ', 'Deep Rose'], // 25
  [178, 118, 36, 'ライトブラウン', 'Light Brown'], // 26
  [252, 187, 197, 'サーモンピンク', 'Salmon Pink'], // 27
  [254, 55, 15, 'バーミリオン', 'Vermilion'], // 28
  [240, 240, 240, 'ホワイト', 'White'], // 29
  [106, 28, 138, 'バイオレット', 'Violet'], // 30
  [168, 221, 196, 'シークレスト', 'Seacrest'], // 31
  [37, 132, 187, 'スカイブルー', 'Sky Blue'], // 32
  [254, 179, 67, 'パンプキン', 'Pumpkin'], // 33
  [255, 243, 107, 'クリームイエロー', 'Cream Yellow'], // 34
  [208, 166, 96, 'カーキ', 'Khaki'], // 35
  [209, 84, 0, 'クレイブラウン', 'Clay Brown'], // 36
  [102, 186, 73, 'リーフグリーン', 'Leaf Green'], // 37
  [19, 74, 70, 'ピーコックブルー', 'Peacock Blue'], // 38
  [135, 135, 135, 'グレー', 'Gray'], // 39
  [216, 204, 198, 'ウォームグレー', 'Warm Gray'], // 40
  [67, 86, 7, 'ダークオリーブ', 'Dark Olive'], // 41
  [253, 217, 222, 'フレッシュピンク', 'Flesh Pink'], // 42
  [249, 147, 188, 'ピンク', 'Pink'], // 43
  [0, 56, 34, 'ディープグリーン', 'Deep Green'], // 44
  [178, 175, 212, 'ラベンダー', 'Lavender'], // 45
  [104, 106, 176, 'ウィステリアバイオレット', 'Wisteria Violet'], // 46
  [239, 227, 185, 'ベージュ', 'Beige'], // 47
  [247, 56, 102, 'カーマイン', 'Carmine'], // 48
  [181, 75, 100, 'アンバーレッド', 'Amber Red'], // 49
  [19, 43, 26, 'オリーブグリーン', 'Olive Green'], // 50
  [199, 1, 86, 'ダークフクシア', 'Dark Fuchsia'], // 51
  [254, 158, 50, 'タンジェリン', 'Tangerine'], // 52
  [168, 222, 235, 'ライトブルー', 'Light Blue'], // 53
  [0, 103, 62, 'エメラルドグリーン', 'Emerald Green'], // 54
  [78, 41, 144, 'パープル', 'Purple'], // 55
  [47, 126, 32, 'モスグリーン', 'Moss Green'], // 56
  [255, 204, 204, 'ペールピンク', 'Pale Pink'], // 57
  [255, 217, 17, 'ハーベストゴールド', 'Harvest Gold'], // 58
  [9, 91, 166, 'エレクトリックブルー', 'Electric Blue'], // 59
  [240, 249, 112, 'レモンイエロー', 'Lemon Yellow'], // 60
  [227, 243, 91, 'フレッシュグリーン', 'Fresh Green'], // 61
  [255, 153, 0, 'ブライトオレンジ', 'Bright Orange'], // 62
  [255, 240, 141, 'ライトイエロー', 'Light Yellow'], // 63
  [255, 200, 200, 'アップリケ', 'Applique'], // 64
];

export const BROTHER_THREADS: BrotherThread[] = RAW_THREADS.map(
  ([r, g, b, nameJa, nameEn], i) => ({
    pecIndex: i + 1,
    code: String(i + 1).padStart(2, '0'),
    nameJa,
    nameEn,
    hex: toHex(r, g, b),
    r,
    g,
    b,
  })
);

export function getThreadByIndex(pecIndex: number): BrotherThread {
  const clamped = Math.max(1, Math.min(BROTHER_THREADS.length, Math.round(pecIndex)));
  return BROTHER_THREADS[clamped - 1];
}

// Perceptual CIELAB conversion for accurate thread color matching
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  let sr = r / 255;
  let sg = g / 255;
  let sb = b / 255;

  sr = sr > 0.04045 ? Math.pow((sr + 0.055) / 1.055, 2.4) : sr / 12.92;
  sg = sg > 0.04045 ? Math.pow((sg + 0.055) / 1.055, 2.4) : sg / 12.92;
  sb = sb > 0.04045 ? Math.pow((sb + 0.055) / 1.055, 2.4) : sb / 12.92;

  const x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047;
  const y = (sr * 0.2126729 + sg * 0.7151522 + sb * 0.072175) / 1.0;
  const z = (sr * 0.0193339 + sg * 0.119192 + sb * 0.9503041) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const THREAD_LABS: Array<[number, number, number]> = BROTHER_THREADS.map((t) =>
  rgbToLab(t.r, t.g, t.b)
);

export function deltaE(
  lab1: [number, number, number],
  lab2: [number, number, number]
): number {
  const dL = lab1[0] - lab2[0];
  const da = lab1[1] - lab2[1];
  const db = lab1[2] - lab2[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function findNearestBrotherThread(r: number, g: number, b: number): BrotherThread {
  const targetLab = rgbToLab(r, g, b);
  let bestIdx = 0;
  let bestDist = Infinity;
  // Exclude index 64 (Applique marker) from automatic color matching
  for (let i = 0; i < BROTHER_THREADS.length - 1; i++) {
    const d = deltaE(targetLab, THREAD_LABS[i]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return BROTHER_THREADS[bestIdx];
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
