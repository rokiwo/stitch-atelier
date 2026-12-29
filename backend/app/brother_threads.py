from __future__ import annotations

import math
from typing import List, Tuple
from pyembroidery.EmbThreadPec import get_thread_set

from .models import ThreadInfo

_JA_NAMES: List[str] = [
    "",  # 0 unused
    "プルシアンブルー", "ブルー", "ティールグリーン", "コーンフラワーブルー", "レッド",
    "レディッシュブラウン", "マゼンタ", "ライトライラック", "ライラック", "ミントグリーン",
    "ディープゴールド", "オレンジ", "イエロー", "ライムグリーン", "ブラス",
    "シルバー", "ラセットブラウン", "クリームブラウン", "ピューター", "ブラック",
    "ウルトラマリン", "ロイヤルパープル", "ダークグレー", "ダークブラウン", "ディープローズ",
    "ライトブラウン", "サーモンピンク", "バーミリオン", "ホワイト", "バイオレット",
    "シークレスト", "スカイブルー", "パンプキン", "クリームイエロー", "カーキ",
    "クレイブラウン", "リーフグリーン", "ピーコックブルー", "グレー", "ウォームグレー",
    "ダークオリーブ", "フレッシュピンク", "ピンク", "ディープグリーン", "ラベンダー",
    "ウィステリアバイオレット", "ベージュ", "カーマイン", "アンバーレッド", "オリーブグリーン",
    "ダークフクシア", "タンジェリン", "ライトブルー", "エメラルドグリーン", "パープル",
    "モスグリーン", "ペールピンク", "ハーベストゴールド", "エレクトリックブルー", "レモンイエロー",
    "フレッシュグリーン", "ブライトオレンジ", "ライトイエロー", "アップリケ",
]


def rgb_to_lab(r: int, g: int, b: int) -> Tuple[float, float, float]:
    sr, sg, sb = r / 255.0, g / 255.0, b / 255.0
    sr = ((sr + 0.055) / 1.055) ** 2.4 if sr > 0.04045 else sr / 12.92
    sg = ((sg + 0.055) / 1.055) ** 2.4 if sg > 0.04045 else sg / 12.92
    sb = ((sb + 0.055) / 1.055) ** 2.4 if sb > 0.04045 else sb / 12.92

    x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047
    y = (sr * 0.2126729 + sg * 0.7151522 + sb * 0.0721750) / 1.0
    z = (sr * 0.0193339 + sg * 0.1191920 + sb * 0.9503041) / 1.08883

    def f(t: float) -> float:
        return t ** (1.0 / 3.0) if t > 0.008856 else 7.787 * t + 16.0 / 116.0

    fx, fy, fz = f(x), f(y), f(z)
    return (116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))


def _build_threads() -> List[ThreadInfo]:
    pec_set = get_thread_set()
    threads: List[ThreadInfo] = []
    for idx in range(1, min(len(pec_set), 65)):
        t = pec_set[idx]
        if t is None:
            continue
        r, g, b = t.get_red(), t.get_green(), t.get_blue()
        threads.append(
            ThreadInfo(
                pec_index=idx,
                code=f"{idx:02d}",
                name_ja=_JA_NAMES[idx] if idx < len(_JA_NAMES) else t.description,
                name_en=t.description,
                hex=f"#{r:02X}{g:02X}{b:02X}",
                r=r,
                g=g,
                b=b,
            )
        )
    return threads


BROTHER_THREADS: List[ThreadInfo] = _build_threads()
_THREAD_LABS: List[Tuple[float, float, float]] = [
    rgb_to_lab(t.r, t.g, t.b) for t in BROTHER_THREADS
]


def get_thread(pec_index: int) -> ThreadInfo:
    clamped = max(1, min(len(BROTHER_THREADS), int(pec_index)))
    return BROTHER_THREADS[clamped - 1]


def find_nearest_brother_thread(r: int, g: int, b: int) -> ThreadInfo:
    lab = rgb_to_lab(r, g, b)
    best_i = 0
    best_d = float("inf")
    # Exclude index 64 (Applique placeholder) from auto matching
    for i in range(len(BROTHER_THREADS) - 1):
        tlab = _THREAD_LABS[i]
        d = math.sqrt(
            (lab[0] - tlab[0]) ** 2
            + (lab[1] - tlab[1]) ** 2
            + (lab[2] - tlab[2]) ** 2
        )
        if d < best_d:
            best_d = d
            best_i = i
    return BROTHER_THREADS[best_i]
