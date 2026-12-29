from __future__ import annotations

import base64
import io
from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps

from .brother_threads import find_nearest_brother_thread, get_thread, rgb_to_lab
from .models import (
    ColorLayerSummary,
    FM2000D_DEFAULT_MAX_MM,
    PreprocessParams,
    ResolvedStitchMode,
    ThreadInfo,
)

# Working resolution: 4.0 px/mm => 94mm = 376px (crisp eyes/outlines, 1.0mm^2 = 16px)
PX_PER_MM = 4.0


@dataclass
class PreprocessedState:
    session_id: str
    width_mm: float
    height_mm: float
    px_per_mm: float
    orig_rgba: np.ndarray  # (H, W, 4) uint8 cropped & resized original
    label_map: np.ndarray  # (H, W) int32, -1 = background/excluded, 0..K-1 = color_id
    palette_rgb: List[Tuple[int, int, int]]
    palette_threads: List[ThreadInfo]
    layers: List[ColorLayerSummary]
    removed_speckle_count: int
    remaining_tiny_regions: int
    params: PreprocessParams


def _rgba_to_b64_png(rgba: np.ndarray) -> str:
    img = Image.fromarray(rgba, mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _detect_outer_background_mask(
    rgba: np.ndarray,
    remove_background: bool,
    remove_soft_shadow: bool,
) -> np.ndarray:
    """
    Returns boolean mask (H, W) where True = foreground, False = background.
    Uses border-only flood fill so enclosed white regions (eye highlights, teeth, collars)
    are NEVER erased!
    """
    h, w = rgba.shape[:2]
    fg = rgba[:, :, 3] >= 128
    if not remove_background:
        return fg

    # Sample border pixels to estimate uniform outer background color
    border_pts = np.concatenate(
        [
            rgba[0, :, :3],
            rgba[h - 1, :, :3],
            rgba[:, 0, :3],
            rgba[:, w - 1, :3],
        ],
        axis=0,
    )
    border_alpha = np.concatenate(
        [
            rgba[0, :, 3],
            rgba[h - 1, :, 3],
            rgba[:, 0, 3],
            rgba[:, w - 1, 3],
        ],
        axis=0,
    )
    opaque_border = border_pts[border_alpha >= 128]
    if len(opaque_border) < max(8, int(0.15 * len(border_pts))):
        # Already transparent PNG background!
        return fg

    bg_median = np.median(opaque_border, axis=0)
    diffs = np.linalg.norm(opaque_border.astype(np.float32) - bg_median, axis=1)
    if np.mean(diffs < 38.0) < 0.45:
        # Multicolored full-bleed background -> do not flood-erase
        return fg

    rgb = rgba[:, :, :3].astype(np.float32)
    dist_to_bg = np.linalg.norm(rgb - bg_median[None, None, :], axis=2)
    bg_is_bright_neutral = (
        float(np.min(bg_median)) > 220.0
        and float(np.max(bg_median) - np.min(bg_median)) < 22.0
    )

    candidate_bg = (dist_to_bg <= 32.0) & fg

    if remove_soft_shadow and bg_is_bright_neutral:
        max_c = np.max(rgb, axis=2)
        min_c = np.min(rgb, axis=2)
        sat = max_c - min_c
        lum = np.mean(rgb, axis=2)
        # Upper/mid body: pale gray shadows only; bottom 22%: allow studio floor drop-shadow
        floor_rows = np.zeros((h, w), dtype=bool)
        floor_rows[int(h * 0.78) :, :] = True
        shadow_cand = (sat <= 15.0) & (
            (floor_rows & (lum >= 102.0)) | (~floor_rows & (lum >= 182.0))
        )
        candidate_bg = candidate_bg | (shadow_cand & fg)

    # Flood fill only from pixels connected to the 4 outer image borders
    cand_u8 = candidate_bg.astype(np.uint8)
    num_labels, cc = cv2.connectedComponents(cand_u8, connectivity=4)
    border_labels: Set[int] = set()
    border_labels.update(cc[0, :].tolist())
    border_labels.update(cc[h - 1, :].tolist())
    border_labels.update(cc[:, 0].tolist())
    border_labels.update(cc[:, w - 1].tolist())
    border_labels.discard(0)

    if border_labels:
        bg_connected = np.isin(cc, list(border_labels))
        fg = fg & (~bg_connected)

    # Clean detached faint corner watermarks (e.g. pale gray text in bottom-right)
    if remove_soft_shadow and bg_is_bright_neutral:
        num_fg, fg_cc, stats, _ = cv2.connectedComponentsWithStats(
            fg.astype(np.uint8), connectivity=8
        )
        if num_fg > 2:
            areas = stats[1:, cv2.CC_STAT_AREA]
            max_area = int(np.max(areas))
            max_c = np.max(rgb, axis=2)
            min_c = np.min(rgb, axis=2)
            sat = max_c - min_c
            lum = np.mean(rgb, axis=2)
            for lbl in range(1, num_fg):
                area = int(stats[lbl, cv2.CC_STAT_AREA])
                if area < max_area * 0.08:
                    comp_mask = fg_cc == lbl
                    if float(np.mean(sat[comp_mask])) < 16.0 and float(np.mean(lum[comp_mask])) > 170.0:
                        fg[comp_mask] = False

    # Trim 1px outer anti-aliasing halo blending into white background
    if bg_is_bright_neutral:
        eroded = cv2.erode(fg.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1) > 0
        outer_ring = fg & (~eroded)
        max_c = np.max(rgb, axis=2)
        min_c = np.min(rgb, axis=2)
        sat = max_c - min_c
        lum = np.mean(rgb, axis=2)
        halo = outer_ring & (lum > 206.0) & (sat < 42.0)
        fg[halo] = False

    return fg


def _crop_and_scale(
    rgba: np.ndarray,
    fg_mask: np.ndarray,
    max_size_mm: float,
    auto_crop: bool,
) -> Tuple[np.ndarray, np.ndarray, float, float]:
    h, w = rgba.shape[:2]
    if auto_crop and np.any(fg_mask):
        ys, xs = np.where(fg_mask)
        pad = 2
        y0 = max(0, int(ys.min()) - pad)
        y1 = min(h, int(ys.max()) + 1 + pad)
        x0 = max(0, int(xs.min()) - pad)
        x1 = min(w, int(xs.max()) + 1 + pad)
        rgba = rgba[y0:y1, x0:x1]
        fg_mask = fg_mask[y0:y1, x0:x1]
        h, w = rgba.shape[:2]

    # Normalize max dimension to <= max_size_mm (default 94mm for FM2000D 100x100mm hoop)
    safe_max_mm = min(98.0, max(20.0, float(max_size_mm)))
    if w >= h:
        width_mm = safe_max_mm
        height_mm = safe_max_mm * (h / max(1, w))
    else:
        height_mm = safe_max_mm
        width_mm = safe_max_mm * (w / max(1, h))

    target_w = max(24, int(round(width_mm * PX_PER_MM)))
    target_h = max(24, int(round(height_mm * PX_PER_MM)))

    interp = cv2.INTER_AREA if target_w < w else cv2.INTER_LANCZOS4
    resized_rgba = cv2.resize(rgba, (target_w, target_h), interpolation=interp)
    resized_fg = (
        cv2.resize(fg_mask.astype(np.uint8), (target_w, target_h), interpolation=cv2.INTER_NEAREST)
        > 0
    )
    # Zero alpha outside fg_mask so preview clearly shows transparent background
    resized_rgba = resized_rgba.copy()
    resized_rgba[~resized_fg, 3] = 0
    resized_rgba[resized_fg, 3] = 255
    return resized_rgba, resized_fg, width_mm, height_mm


def _kmeans_quantize_embroidery(
    rgb: np.ndarray,
    fg_mask: np.ndarray,
    k: int,
    bilateral_strength: int,
) -> Tuple[np.ndarray, List[Tuple[int, int, int]]]:
    """
    Edge-preserving bilateral smoothing + chroma-weighted CIELAB K-means quantization.
    Produces clean flat embroidery zones while preserving vivid hues and dark outlines/eyes.
    """
    h, w = rgb.shape[:2]
    smoothed = rgb.copy()
    for _ in range(max(0, bilateral_strength)):
        smoothed = cv2.bilateralFilter(smoothed, d=7, sigmaColor=42, sigmaSpace=14)

    fg_indices = np.where(fg_mask)
    if len(fg_indices[0]) == 0:
        return np.full((h, w), -1, dtype=np.int32), []

    # Convert to CIELAB float space with stronger a*/b* weights so 3D shading merges cleanly
    # while distinct hues (green vest, red ribbon, black eyes, white highlights) stay separate!
    lab_img = cv2.cvtColor(smoothed, cv2.COLOR_RGB2LAB).astype(np.float32)
    fg_lab = lab_img[fg_mask]
    features = np.empty_like(fg_lab)
    features[:, 0] = fg_lab[:, 0] * 0.72  # L* (scaled down slightly vs hue)
    features[:, 1] = (fg_lab[:, 1] - 128.0) * 2.15  # a* (green-red axis!)
    features[:, 2] = (fg_lab[:, 2] - 128.0) * 1.65  # b* (blue-yellow axis)

    actual_k = max(1, min(int(k), len(features)))
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 25, 0.5)
    # Fixed RNG seed for deterministic reproducible quantization across runs & tests
    cv2.setRNGSeed(42)
    _, compact_labels, _ = cv2.kmeans(
        features,
        actual_k,
        None,
        criteria,
        attempts=3,
        flags=cv2.KMEANS_PP_CENTERS,
    )

    label_map = np.full((h, w), -1, dtype=np.int32)
    flat_labels = compact_labels.ravel()
    label_map[fg_mask] = flat_labels

    # Anti-aliasing defringe: 3x3 majority cleanup on single-pixel fringe transitions
    label_map = _defringe_label_map(label_map, passes=1)

    # Compute vibrant representative RGB per cluster from original (unblurred) pixels
    palette_rgb: List[Tuple[int, int, int]] = []
    for cid in range(actual_k):
        cmask = label_map == cid
        if not np.any(cmask):
            palette_rgb.append((0, 0, 0))
            continue
        pix = rgb[cmask]
        med = np.median(pix, axis=0)
        palette_rgb.append((int(round(med[0])), int(round(med[1])), int(round(med[2]))))

    return label_map, palette_rgb


def _defringe_label_map(label_map: np.ndarray, passes: int = 1) -> np.ndarray:
    """Removes 1px anti-aliasing transition fringes without erasing 2px+ lines or eyes."""
    curr = label_map.copy()
    h, w = curr.shape
    for _ in range(passes):
        # Fast vectorized check: find pixels that have <= 2 identical 8-neighbors
        padded = np.pad(curr, 1, mode="constant", constant_values=-1)
        neighbors = np.stack(
            [
                padded[0:h, 0:w],
                padded[0:h, 1 : w + 1],
                padded[0:h, 2 : w + 2],
                padded[1 : h + 1, 0:w],
                padded[1 : h + 1, 2 : w + 2],
                padded[2 : h + 2, 0:w],
                padded[2 : h + 2, 1 : w + 1],
                padded[2 : h + 2, 2 : w + 2],
            ],
            axis=0,
        )
        same_count = np.sum(neighbors == curr[None, :, :], axis=0)
        fringe_ys, fringe_xs = np.where((curr >= 0) & (same_count <= 2))
        next_map = curr.copy()
        for y, x in zip(fringe_ys.tolist(), fringe_xs.tolist()):
            nbs = neighbors[:, y, x]
            valid = nbs[nbs >= 0]
            if len(valid) == 0:
                continue
            vals, counts = np.unique(valid, return_counts=True)
            best_idx = int(np.argmax(counts))
            if int(counts[best_idx]) >= 4:
                next_map[y, x] = int(vals[best_idx])
        curr = next_map
    return curr


def _absorb_tiny_speckles(
    label_map: np.ndarray,
    min_region_mm2: float,
    px_per_mm: float,
) -> Tuple[np.ndarray, int, int]:
    """
    Merges any isolated connected component smaller than min_region_mm2 (default 1.0mm^2)
    into its dominant surrounding neighbor color so zero garbage stitches are generated!
    """
    min_px = max(1, int(np.ceil(min_region_mm2 * (px_per_mm ** 2))))
    out = label_map.copy()
    h, w = out.shape
    removed_total = 0

    for _pass in range(3):
        removed_this_pass = 0
        unique_labels = [int(v) for v in np.unique(out) if v >= 0]
        for cid in unique_labels:
            mask = (out == cid).astype(np.uint8)
            num_cc, cc, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
            for idx in range(1, num_cc):
                area_px = int(stats[idx, cv2.CC_STAT_AREA])
                if area_px >= min_px:
                    continue
                x0 = max(0, int(stats[idx, cv2.CC_STAT_LEFT]) - 1)
                y0 = max(0, int(stats[idx, cv2.CC_STAT_TOP]) - 1)
                x1 = min(w, int(stats[idx, cv2.CC_STAT_LEFT] + stats[idx, cv2.CC_STAT_WIDTH]) + 1)
                y1 = min(h, int(stats[idx, cv2.CC_STAT_TOP] + stats[idx, cv2.CC_STAT_HEIGHT]) + 1)

                sub_cc = cc[y0:y1, x0:x1] == idx
                dilated = cv2.dilate(sub_cc.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
                border_mask = dilated & (~sub_cc)
                sub_labels = out[y0:y1, x0:x1]
                nb_vals = sub_labels[border_mask]
                nb_valid = nb_vals[(nb_vals >= 0) & (nb_vals != cid)]

                if len(nb_valid) > 0:
                    vals, counts = np.unique(nb_valid, return_counts=True)
                    dominant = int(vals[int(np.argmax(counts))])
                    sub_labels[sub_cc] = dominant
                else:
                    # Completely isolated speck floating in background -> remove
                    sub_labels[sub_cc] = -1

                removed_this_pass += 1
                removed_total += 1
        if removed_this_pass == 0:
            break

    # Verify remaining tiny components count
    remaining_tiny = 0
    for cid in [int(v) for v in np.unique(out) if v >= 0]:
        num_cc, _, stats, _ = cv2.connectedComponentsWithStats(
            (out == cid).astype(np.uint8), connectivity=8
        )
        for idx in range(1, num_cc):
            if int(stats[idx, cv2.CC_STAT_AREA]) < min_px:
                remaining_tiny += 1

    return out, removed_total, remaining_tiny


def _estimate_layer_width_and_mode(
    mask_u8: np.ndarray,
    px_per_mm: float,
) -> Tuple[float, float, ResolvedStitchMode]:
    """
    Uses Euclidean Distance Transform (skeleton thickness) to classify:
    - width > 6.0 mm -> tatami
    - 1.2 mm <= width <= 6.0 mm -> satin
    - width < 1.2 mm -> triple
    """
    if not np.any(mask_u8):
        return 0.0, 0.0, "triple"
    dist = cv2.distanceTransform(mask_u8, cv2.DIST_L2, 5)
    nz = dist[dist > 0]
    if len(nz) == 0:
        return 0.0, 0.0, "triple"
    # Local diameter ≈ 2 * distance to nearest boundary; 85th percentile estimates characteristic ridge width
    max_width_mm = float(np.max(nz) * 2.0 / px_per_mm)
    char_width_mm = float(np.percentile(nz, 85) * 2.0 / px_per_mm)

    if char_width_mm > 6.0:
        mode: ResolvedStitchMode = "tatami"
    elif char_width_mm >= 1.2:
        mode = "satin"
    else:
        mode = "triple"
    return char_width_mm, max_width_mm, mode


def run_preprocess(
    image_bytes: bytes,
    params: PreprocessParams,
    session_id: str,
) -> PreprocessedState:
    pil_img = Image.open(io.BytesIO(image_bytes))
    pil_img = ImageOps.exif_transpose(pil_img).convert("RGBA")
    raw_rgba = np.array(pil_img, dtype=np.uint8)

    # 1. Detect background (preserving enclosed white highlights!)
    fg_mask = _detect_outer_background_mask(
        raw_rgba,
        remove_background=params.remove_background,
        remove_soft_shadow=params.remove_soft_shadow,
    )

    # 2. Auto-crop & resize to physical FM2000D mm dimensions (default <= 94mm)
    orig_rgba, fg_resized, width_mm, height_mm = _crop_and_scale(
        raw_rgba,
        fg_mask,
        max_size_mm=params.max_size_mm or FM2000D_DEFAULT_MAX_MM,
        auto_crop=params.auto_crop,
    )

    # 3. Bilateral smoothing + CIELAB K-means quantization (2..20 colors)
    label_map, palette_rgb = _kmeans_quantize_embroidery(
        orig_rgba[:, :, :3],
        fg_resized,
        k=params.num_colors,
        bilateral_strength=params.bilateral_strength,
    )

    # 4. Absorb < 1.0mm^2 tiny isolated speckles into dominant surrounding neighbor
    label_map, removed_speckles, remaining_tiny = _absorb_tiny_speckles(
        label_map,
        min_region_mm2=params.min_region_mm2,
        px_per_mm=PX_PER_MM,
    )

    # 5. Build color layer summaries (match Brother threads, detect darkest outline candidate)
    excluded_set = set(params.excluded_color_ids)
    palette_threads: List[ThreadInfo] = []
    layers: List[ColorLayerSummary] = []

    luminances: List[Tuple[int, float]] = []
    px_area_mm2 = 1.0 / (PX_PER_MM ** 2)
    h, w = label_map.shape

    for cid, (r, g, b) in enumerate(palette_rgb):
        if cid in params.thread_overrides:
            thread = get_thread(params.thread_overrides[cid])
        else:
            thread = find_nearest_brother_thread(r, g, b)
        palette_threads.append(thread)

        mask = label_map == cid
        px_count = int(np.sum(mask))
        if px_count == 0:
            continue

        mask_u8 = mask.astype(np.uint8)
        num_cc, _, _, _ = cv2.connectedComponentsWithStats(mask_u8, connectivity=8)
        region_count = max(0, num_cc - 1)
        area_mm2 = px_count * px_area_mm2
        avg_w, max_w, suggested = _estimate_layer_width_and_mode(mask_u8, PX_PER_MM)

        # Build compact 96px thumbnail for layer card preview
        thumb_rgba = np.zeros((h, w, 4), dtype=np.uint8)
        thumb_rgba[mask, 0] = thread.r
        thumb_rgba[mask, 1] = thread.g
        thumb_rgba[mask, 2] = thread.b
        thumb_rgba[mask, 3] = 255
        thumb_scale = min(1.0, 96.0 / max(w, h))
        tw = max(16, int(round(w * thumb_scale)))
        th = max(16, int(round(h * thumb_scale)))
        thumb_small = cv2.resize(thumb_rgba, (tw, th), interpolation=cv2.INTER_AREA)

        lab = rgb_to_lab(thread.r, thread.g, thread.b)
        luminances.append((cid, lab[0]))

        layers.append(
            ColorLayerSummary(
                color_id=cid,
                hex=f"#{r:02X}{g:02X}{b:02X}",
                r=r,
                g=g,
                b=b,
                thread=thread,
                pixel_count=px_count,
                area_mm2=round(area_mm2, 2),
                region_count=region_count,
                excluded=cid in excluded_set,
                is_darkest_outline=False,
                suggested_stitch=suggested,
                avg_width_mm=round(avg_w, 2),
                max_width_mm=round(max_w, 2),
                mask_preview_b64=_rgba_to_b64_png(thumb_small),
            )
        )

    # Mark the darkest non-excluded color (if L* < 38) as outline candidate (sews last!)
    active_lums = [(cid, L) for cid, L in luminances if cid not in excluded_set]
    if active_lums:
        darkest_cid, darkest_L = min(active_lums, key=lambda x: x[1])
        if darkest_L < 42.0:
            for layer in layers:
                if layer.color_id == darkest_cid:
                    layer.is_darkest_outline = True

    # Sort layer cards: largest base colors first, darkest outline at the bottom (matching stitch order!)
    layers.sort(key=lambda l: (1 if l.is_darkest_outline else 0, -l.area_mm2))

    return PreprocessedState(
        session_id=session_id,
        width_mm=round(width_mm, 2),
        height_mm=round(height_mm, 2),
        px_per_mm=PX_PER_MM,
        orig_rgba=orig_rgba,
        label_map=label_map,
        palette_rgb=palette_rgb,
        palette_threads=palette_threads,
        layers=layers,
        removed_speckle_count=removed_speckles,
        remaining_tiny_regions=remaining_tiny,
        params=params,
    )


def render_quantized_preview_b64(
    state: PreprocessedState,
    excluded_ids: Optional[Set[int]] = None,
    thread_overrides: Optional[Dict[int, int]] = None,
) -> str:
    h, w = state.label_map.shape
    out = np.zeros((h, w, 4), dtype=np.uint8)
    excl = excluded_ids if excluded_ids is not None else set(state.params.excluded_color_ids)
    overrides = thread_overrides or {}

    for cid in range(len(state.palette_threads)):
        if cid in excl:
            continue
        th = get_thread(overrides[cid]) if cid in overrides else state.palette_threads[cid]
        mask = state.label_map == cid
        out[mask, 0] = th.r
        out[mask, 1] = th.g
        out[mask, 2] = th.b
        out[mask, 3] = 255
    return _rgba_to_b64_png(out)


def render_original_preview_b64(state: PreprocessedState) -> str:
    return _rgba_to_b64_png(state.orig_rgba)


def pick_color_at_normalized(
    state: PreprocessedState,
    x_norm: float,
    y_norm: float,
) -> Optional[int]:
    h, w = state.label_map.shape
    px = max(0, min(w - 1, int(round(x_norm * (w - 1)))))
    py = max(0, min(h - 1, int(round(y_norm * (h - 1)))))
    cid = int(state.label_map[py, px])
    return None if cid < 0 else cid
