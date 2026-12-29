from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple

import cv2
import numpy as np
from shapely.geometry import MultiPolygon, Polygon

from .models import PartSummary, ResolvedStitchMode, StitchMode
from .preprocess import PreprocessedState

# Distributed fill angles so adjacent/different color fills catch light distinctly
ANGLE_ROTATION = [45.0, 135.0, 0.0, 90.0, 22.5, 112.5, 67.5, 157.5]


@dataclass
class AnalyzedPart:
    part_id: str
    color_id: int
    thread_pec_index: int
    polygon: Polygon  # Valid Shapely Polygon in centered mm coordinates (origin 0,0)
    area_mm2: float
    avg_width_mm: float
    max_width_mm: float
    recommended_mode: ResolvedStitchMode
    active_mode: ResolvedStitchMode
    angle_deg: float
    is_darkest_outline: bool
    centroid_mm: Tuple[float, float]


def _px_contour_to_mm(
    contour: np.ndarray,
    img_w: int,
    img_h: int,
    px_per_mm: float,
) -> List[Tuple[float, float]]:
    half_w = img_w * 0.5
    half_h = img_h * 0.5
    pts = contour.reshape(-1, 2)
    return [
        ((float(x) - half_w) / px_per_mm, (float(y) - half_h) / px_per_mm)
        for x, y in pts
    ]


def _dominant_perpendicular_angle(poly: Polygon) -> float:
    """Computes satin stitch angle perpendicular to the polygon's major PCA axis."""
    coords = np.asarray(poly.exterior.coords, dtype=np.float64)
    if len(coords) < 3:
        return 0.0
    centered = coords - np.mean(coords, axis=0)
    cov = np.cov(centered.T)
    if cov.shape != (2, 2):
        return 0.0
    eigvals, eigvecs = np.linalg.eigh(cov)
    major = eigvecs[:, int(np.argmax(eigvals))]
    major_angle = math.degrees(math.atan2(major[1], major[0]))
    perp = (major_angle + 90.0) % 180.0
    return round(perp, 1)


def _measure_mask_thickness_mm(mask_u8: np.ndarray, px_per_mm: float) -> Tuple[float, float]:
    """Uses Euclidean distance transform (skeleton half-width) to accurately measure part width."""
    if not np.any(mask_u8):
        return 0.0, 0.0
    dt = cv2.distanceTransform(mask_u8, cv2.DIST_L2, 5)
    nz = dt[dt > 0]
    if len(nz) == 0:
        return 0.0, 0.0
    max_w = float(np.max(nz) * 2.0 / px_per_mm)
    # 85th percentile approximates skeleton ridge diameter (robust to tapered tips)
    char_w = float(np.percentile(nz, 85) * 2.0 / px_per_mm)
    return char_w, max_w


def classify_width_mm(width_mm: float) -> ResolvedStitchMode:
    """
    Step 2 classification rule:
    - > 6.0 mm: Tatami Fill
    - 1.2 mm .. 6.0 mm: Satin (with automatic Split Satin if local width > 7.0 mm)
    - < 1.2 mm: Triple Run
    """
    if width_mm > 6.0:
        return "tatami"
    if width_mm >= 1.2:
        return "satin"
    return "triple"


def analyze_parts(
    state: PreprocessedState,
    excluded_color_ids: Optional[Set[int]] = None,
    color_mode_overrides: Optional[Dict[int, StitchMode]] = None,
    part_mode_overrides: Optional[Dict[str, StitchMode]] = None,
    thread_overrides: Optional[Dict[int, int]] = None,
) -> List[AnalyzedPart]:
    """
    Extracts clean Shapely polygons (with holes) from each active color mask,
    computes skeleton thickness via cv2.distanceTransform, classifies stitch types,
    and assigns dispersed fill angles per color.
    """
    excl = excluded_color_ids if excluded_color_ids is not None else set(state.params.excluded_color_ids)
    c_overrides = color_mode_overrides or {}
    p_overrides = part_mode_overrides or {}
    t_overrides = thread_overrides or {}

    h, w = state.label_map.shape
    px_per_mm = state.px_per_mm

    darkest_cids = {l.color_id for l in state.layers if l.is_darkest_outline}
    layer_order = [l for l in state.layers if l.color_id not in excl and c_overrides.get(l.color_id) != "skip"]

    parts: List[AnalyzedPart] = []

    for color_slot_idx, layer in enumerate(layer_order):
        cid = layer.color_id
        thread_idx = t_overrides.get(cid, layer.thread.pec_index)
        base_angle = ANGLE_ROTATION[color_slot_idx % len(ANGLE_ROTATION)]

        color_mask = (state.label_map == cid).astype(np.uint8)
        if not np.any(color_mask):
            continue

        # RETR_CCOMP gives 2-level hierarchy: outer contours + direct interior holes!
        contours, hierarchy = cv2.findContours(
            color_mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE
        )
        if hierarchy is None or len(contours) == 0:
            continue

        hier = hierarchy[0]
        local_idx = 0

        for idx, cnt in enumerate(contours):
            # Only process top-level outer contours (parent == -1)
            if hier[idx][3] != -1:
                continue
            if len(cnt) < 3:
                continue

            shell_pts = _px_contour_to_mm(cnt, w, h, px_per_mm)
            if len(shell_pts) < 3:
                continue

            # Collect direct children (holes)
            hole_rings: List[List[Tuple[float, float]]] = []
            child_idx = hier[idx][2]
            while child_idx != -1:
                h_cnt = contours[child_idx]
                if len(h_cnt) >= 3:
                    h_pts = _px_contour_to_mm(h_cnt, w, h, px_per_mm)
                    if len(h_pts) >= 3:
                        hole_rings.append(h_pts)
                child_idx = hier[child_idx][0]

            raw_poly = Polygon(shell_pts, hole_rings)
            if not raw_poly.is_valid:
                raw_poly = raw_poly.buffer(0)

            geom_list: List[Polygon] = []
            if isinstance(raw_poly, Polygon):
                geom_list = [raw_poly]
            elif isinstance(raw_poly, MultiPolygon):
                geom_list = list(raw_poly.geoms)

            # Build per-component mask for accurate skeleton width measurement
            comp_mask = np.zeros((h, w), dtype=np.uint8)
            cv2.drawContours(comp_mask, [cnt], -1, 1, thickness=cv2.FILLED)
            child_idx = hier[idx][2]
            while child_idx != -1:
                cv2.drawContours(comp_mask, [contours[child_idx]], -1, 0, thickness=cv2.FILLED)
                child_idx = hier[child_idx][0]
            char_w_mm, max_w_mm = _measure_mask_thickness_mm(comp_mask, px_per_mm)

            for g in geom_list:
                cleaned = g.simplify(0.16, preserve_topology=True)
                if not cleaned.is_valid:
                    cleaned = cleaned.buffer(0)
                if not isinstance(cleaned, Polygon) or cleaned.is_empty:
                    continue
                area = float(cleaned.area)
                if area < 0.6:
                    continue

                part_id = f"c{cid}_p{local_idx}"
                local_idx += 1

                rec_mode = classify_width_mm(char_w_mm)
                override = p_overrides.get(part_id, c_overrides.get(cid, "auto"))
                if override == "skip":
                    continue
                active_mode: ResolvedStitchMode = (
                    rec_mode if override == "auto" else override  # type: ignore[assignment]
                )

                if active_mode == "satin":
                    angle = _dominant_perpendicular_angle(cleaned)
                else:
                    # Disperse angles slightly across parts of different colors (0, 45, 90, 135...)
                    angle = base_angle

                c_pt = cleaned.centroid
                parts.append(
                    AnalyzedPart(
                        part_id=part_id,
                        color_id=cid,
                        thread_pec_index=thread_idx,
                        polygon=cleaned,
                        area_mm2=round(area, 2),
                        avg_width_mm=round(char_w_mm, 2),
                        max_width_mm=round(max_w_mm, 2),
                        recommended_mode=rec_mode,
                        active_mode=active_mode,
                        angle_deg=angle,
                        is_darkest_outline=cid in darkest_cids,
                        centroid_mm=(round(float(c_pt.x), 2), round(float(c_pt.y), 2)),
                    )
                )

    return parts


def to_part_summaries(
    parts: List[AnalyzedPart],
    color_mode_overrides: Optional[Dict[int, StitchMode]] = None,
    part_mode_overrides: Optional[Dict[str, StitchMode]] = None,
) -> List[PartSummary]:
    c_ov = color_mode_overrides or {}
    p_ov = part_mode_overrides or {}
    return [
        PartSummary(
            part_id=p.part_id,
            color_id=p.color_id,
            area_mm2=p.area_mm2,
            avg_width_mm=p.avg_width_mm,
            max_width_mm=p.max_width_mm,
            recommended_mode=p.recommended_mode,
            active_mode=p_ov.get(p.part_id, c_ov.get(p.color_id, p.active_mode)),
            angle_deg=p.angle_deg,
            centroid_mm=[p.centroid_mm[0], p.centroid_mm[1]],
        )
        for p in parts
    ]
