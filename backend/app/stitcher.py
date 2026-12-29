from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import numpy as np
from shapely import affinity
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon

from .analyzer import AnalyzedPart
from .brother_threads import get_thread
from .models import (
    FM2000D_MAX_STITCH_MM,
    FM2000D_MIN_STITCH_MM,
    FM2000D_SAFE_LIMIT_MM,
    StitchColorBlock,
    UnderlayStyle,
)

# Command integers in compiled stitch stream
CMD_STITCH = 0
CMD_JUMP = 1
CMD_COLOR_CHANGE = 2


@dataclass
class StitchEvent:
    x: float  # mm, centered at (0, 0)
    y: float  # mm
    cmd: int  # 0=stitch, 1=jump, 2=color_change
    color_id: int
    thread_pec_index: int
    is_underlay: bool = False
    is_lock: bool = False


@dataclass
class CompiledEmbroidery:
    events: List[StitchEvent]
    color_blocks: List[StitchColorBlock]
    bounds_mm: Tuple[float, float, float, float]  # min_x, min_y, max_x, max_y
    width_mm: float
    height_mm: float
    total_stitches: int
    jump_count: int
    total_jump_distance_mm: float
    color_changes: int
    estimated_minutes: float
    within_fm2000d_bounds: bool


def _dist(a: Tuple[float, float], b: Tuple[float, float]) -> float:
    return math.hypot(b[0] - a[0], b[1] - a[1])


def _resample_ring(coords: List[Tuple[float, float]], step_mm: float) -> List[Tuple[float, float]]:
    if len(coords) < 2:
        return coords
    out = [coords[0]]
    for i in range(1, len(coords)):
        a = coords[i - 1]
        b = coords[i]
        d = _dist(a, b)
        if d < 1e-4:
            continue
        steps = max(1, int(math.ceil(d / max(0.5, step_mm))))
        for s in range(1, steps + 1):
            t = s / steps
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def _subdivide_span_staggered(
    x1: float,
    x2: float,
    y: float,
    row_idx: int,
    stitch_len: float,
    reverse: bool,
    stagger: float = 0.33,
) -> List[Tuple[float, float]]:
    length = x2 - x1
    if length <= 0.15:
        return []
    target = max(1.4, min(7.5, stitch_len))
    if length <= target * 1.15:
        return [(x2, y), (x1, y)] if reverse else [(x1, y), (x2, y)]

    cycle = 3
    offset = ((row_idx % cycle) * stagger * target) % target
    xs = [x1]
    cur = math.floor((x1 - offset) / target) * target + offset
    while cur <= x1 + 0.55:
        cur += target
    while cur < x2 - 0.55:
        xs.append(cur)
        cur += target
    xs.append(x2)
    if reverse:
        xs.reverse()
    return [(x, y) for x in xs]


def _extract_scanline_spans(rot_poly: Polygon, y: float) -> List[Tuple[float, float]]:
    minx, _, maxx, _ = rot_poly.bounds
    line = LineString([(minx - 1.0, y), (maxx + 1.0, y)])
    inter = rot_poly.intersection(line)
    spans: List[Tuple[float, float]] = []

    def _collect(geom) -> None:
        if geom.is_empty:
            return
        if isinstance(geom, LineString):
            c = list(geom.coords)
            if len(c) >= 2:
                x1, x2 = min(c[0][0], c[-1][0]), max(c[0][0], c[-1][0])
                if x2 - x1 > 0.12:
                    spans.append((x1, x2))
        elif isinstance(geom, MultiLineString):
            for g in geom.geoms:
                _collect(g)
        elif hasattr(geom, "geoms"):
            for g in geom.geoms:
                _collect(g)

    _collect(inter)
    spans.sort(key=lambda s: s[0])
    return spans


def _generate_scanline_chains(
    poly: Polygon,
    angle_deg: float,
    spacing_mm: float,
    stitch_len_mm: float,
    is_satin: bool,
    split_satin_max_mm: float,
) -> List[List[Tuple[float, float]]]:
    """
    Generates clean region-chained horizontal stitch paths over a Shapely polygon (with holes).
    Uses closest-endpoint chaining with jump-break around holes to avoid ugly cross-hole lines.
    """
    rot_poly = affinity.rotate(poly, -angle_deg, origin=(0.0, 0.0))
    if not rot_poly.is_valid:
        rot_poly = rot_poly.buffer(0)
    if rot_poly.is_empty:
        return []

    _, miny, _, maxy = rot_poly.bounds
    step = max(0.24, spacing_mm)

    rows: List[Tuple[int, float, List[List]]] = []
    y = miny + step * 0.5
    row_idx = 0
    while y <= maxy - step * 0.2:
        spans = _extract_scanline_spans(rot_poly, y)
        if spans:
            rows.append((row_idx, y, [[s[0], s[1], False] for s in spans]))
        y += step
        row_idx += 1

    if not rows:
        return []

    chains_rot: List[List[Tuple[float, float]]] = []

    while True:
        start_r = -1
        start_s = -1
        for r_i, (_, _, spans) in enumerate(rows):
            for s_i, sp in enumerate(spans):
                if not sp[2]:
                    start_r, start_s = r_i, s_i
                    break
            if start_r != -1:
                break
        if start_r == -1:
            break

        r = start_r
        cur_span = rows[r][2][start_s]
        cur_span[2] = True
        reverse = False
        pts: List[Tuple[float, float]] = []

        def _append(sp: List, r_idx: int, ry: float, rev: bool) -> None:
            x1, x2 = sp[0], sp[1]
            width = x2 - x1
            if is_satin:
                if width > split_satin_max_mm and split_satin_max_mm >= 3.5:
                    # Split Satin: automatically split swings > 7.0mm to prevent snagging!
                    pts.extend(
                        _subdivide_span_staggered(
                            x1, x2, ry, r_idx, split_satin_max_mm * 0.65, rev, stagger=0.33
                        )
                    )
                else:
                    if rev:
                        pts.extend([(x2, ry), (x1, ry)])
                    else:
                        pts.extend([(x1, ry), (x2, ry)])
            else:
                pts.extend(
                    _subdivide_span_staggered(x1, x2, ry, r_idx, stitch_len_mm, rev, stagger=0.33)
                )

        _append(cur_span, rows[r][0], rows[r][1], reverse)
        cur_end_x = cur_span[0] if reverse else cur_span[1]

        while r + 1 < len(rows):
            next_r_idx, next_y, next_spans = rows[r + 1]
            if next_y - rows[r][1] > step * 1.75:
                break
            best_s = -1
            best_jump = float("inf")
            best_rev = not reverse

            for s_i, cand in enumerate(next_spans):
                if cand[2]:
                    continue
                overlap = min(cur_span[1], cand[1]) - max(cur_span[0], cand[0])
                if overlap <= -step * 0.4:
                    continue
                d_left = abs(cand[0] - cur_end_x)
                d_right = abs(cand[1] - cur_end_x)
                min_d = min(d_left, d_right)
                # Break chain rather than dragging across a hole or wide ledge
                if min_d > 3.2:
                    continue
                if min_d < best_jump:
                    best_jump = min_d
                    best_s = s_i
                    best_rev = d_right < d_left

            if best_s == -1:
                break
            r += 1
            cur_span = next_spans[best_s]
            cur_span[2] = True
            reverse = best_rev
            _append(cur_span, next_r_idx, next_y, reverse)
            cur_end_x = cur_span[0] if reverse else cur_span[1]

        if len(pts) >= 2:
            chains_rot.append(pts)

    # Rotate chains back into original centered mm coordinate space
    rad = math.radians(angle_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    chains_out: List[List[Tuple[float, float]]] = []
    for ch in chains_rot:
        chains_out.append([(x * cos_a - y * sin_a, x * sin_a + y * cos_a) for x, y in ch])
    return chains_out


def _directional_pull_compensation(poly: Polygon, pull_mm: float, angle_deg: float) -> Polygon:
    """
    Expands polygon primarily along the stitch direction (+pull_mm, default +0.25mm)
    to compensate for fabric pull-in under thread tension, preventing white gaps!
    """
    if pull_mm <= 1e-4:
        return poly
    rot = affinity.rotate(poly, -angle_deg, origin=(0.0, 0.0))
    # Scale slightly more along X (stitch axis) than Y using anisotropic buffer approximation
    minx, miny, maxx, maxy = rot.bounds
    cx, cy = (minx + maxx) * 0.5, (miny + maxy) * 0.5
    w = max(0.5, maxx - minx)
    h = max(0.5, maxy - miny)
    # Add full pull_mm on each side along stitch axis X, 25% on perpendicular Y
    sx = (w + pull_mm * 2.0) / w
    sy = (h + pull_mm * 0.5) / h
    scaled = affinity.scale(rot, xfact=sx, yfact=sy, origin=(cx, cy))
    restored = affinity.rotate(scaled, angle_deg, origin=(0.0, 0.0))
    if not restored.is_valid:
        restored = restored.buffer(0)
    if isinstance(restored, Polygon) and not restored.is_empty:
        return restored
    # Fallback uniform small buffer
    buf = poly.buffer(pull_mm * 0.65, join_style=2)
    return buf if isinstance(buf, Polygon) else poly


def _generate_tatami_underlay(
    poly: Polygon,
    angle_deg: float,
    underlay_style: UnderlayStyle,
) -> List[List[Tuple[float, float]]]:
    """
    Generates Ink/Stitch-style stabilizing underlay BEFORE Tatami fill:
    1. Coarse Edge Run inset by -0.45mm using exact Shapely buffer (zero spikes!)
    2. Orthogonal Grid or Zigzag coarse underlay (+90 deg, 2.2mm spacing)
    """
    if underlay_style == "none" or poly.area < 4.0:
        return []

    inset = poly.buffer(-0.45, join_style=2)
    if inset.is_empty:
        return []
    inset_polys = (
        [inset]
        if isinstance(inset, Polygon)
        else list(inset.geoms)
        if isinstance(inset, MultiPolygon)
        else []
    )

    runs: List[List[Tuple[float, float]]] = []
    for ip in inset_polys:
        if ip.area < 1.5:
            continue
        # 1. Edge Run around inset perimeter
        ext_coords = list(ip.exterior.coords)
        edge_pts = _resample_ring(ext_coords, step_mm=2.5)
        if len(edge_pts) >= 3:
            runs.append(edge_pts)

        # 2. Orthogonal Grid or Zigzag fill underlay
        if underlay_style in ("grid", "zigzag") and ip.area >= 8.0:
            ortho_angle = (angle_deg + 90.0) % 180.0
            is_zz = underlay_style == "zigzag"
            u_chains = _generate_scanline_chains(
                ip,
                angle_deg=ortho_angle,
                spacing_mm=2.2 if not is_zz else 1.8,
                stitch_len_mm=4.2,
                is_satin=is_zz,
                split_satin_max_mm=8.0,
            )
            runs.extend(u_chains)

    return runs


def _generate_satin_underlay(poly: Polygon, angle_deg: float) -> List[List[Tuple[float, float]]]:
    """Lightweight edge/center stabilizing underlay for Satin parts."""
    if poly.area < 6.0:
        return []
    inset = poly.buffer(-0.35, join_style=2)
    if inset.is_empty:
        return []
    polys = (
        [inset]
        if isinstance(inset, Polygon)
        else list(inset.geoms)
        if isinstance(inset, MultiPolygon)
        else []
    )
    runs: List[List[Tuple[float, float]]] = []
    for ip in polys:
        if ip.area < 1.2:
            continue
        if ip.area >= 14.0:
            # Edge run for wider satin
            pts = _resample_ring(list(ip.exterior.coords), step_mm=2.2)
            if len(pts) >= 3:
                runs.append(pts)
        else:
            # Coarse center zigzag along perpendicular axis
            chains = _generate_scanline_chains(
                ip,
                angle_deg=(angle_deg + 90.0) % 180.0,
                spacing_mm=1.8,
                stitch_len_mm=3.0,
                is_satin=True,
                split_satin_max_mm=7.0,
            )
            runs.extend(chains[:1])
    return runs


def _generate_triple_run(poly: Polygon) -> List[List[Tuple[float, float]]]:
    """
    Triple Run (Bean Stitch: A -> B -> A -> B) for ultra-thin lines (< 1.2mm).
    Traces contour centerline/perimeter cleanly.
    """
    coords = list(poly.exterior.coords)
    base = _resample_ring(coords, step_mm=1.8)
    if len(base) < 2:
        return []
    bean: List[Tuple[float, float]] = [base[0]]
    for i in range(1, len(base)):
        a = base[i - 1]
        b = base[i]
        bean.extend([b, a, b])
    return [bean]


def _make_lock_tie_in(pts: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    """Mandatory tie-in lock stitch (3-4 short 0.45mm anchor stitches) at part start."""
    if len(pts) < 2:
        return pts
    p0, p1 = pts[0], pts[1]
    d = _dist(p0, p1)
    if d < 0.05:
        return [p0, (p0[0] + 0.45, p0[1]), p0, (p0[0] + 0.45, p0[1])] + pts[1:]
    ux, uy = (p1[0] - p0[0]) / d, (p1[1] - p0[1]) / d
    step = min(0.45, max(0.32, d * 0.45))
    t1 = (p0[0] + ux * step, p0[1] + uy * step)
    return [p0, t1, p0, t1] + pts[1:]


def _make_lock_tie_off(pts: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    """Mandatory tie-off lock stitch at part end so manual jump-thread trimming never unravels."""
    if len(pts) < 2:
        return pts
    last, prev = pts[-1], pts[-2]
    d = _dist(prev, last)
    if d < 0.05:
        return pts + [(last[0] - 0.45, last[1]), last, (last[0] - 0.45, last[1]), last]
    ux, uy = (prev[0] - last[0]) / d, (prev[1] - last[1]) / d
    step = min(0.45, max(0.32, d * 0.45))
    b1 = (last[0] + ux * step, last[1] + uy * step)
    return pts + [b1, last, b1, last]


def _order_parts_for_fm2000d(parts: List[AnalyzedPart]) -> List[AnalyzedPart]:
    """
    Step 3 Sewing Order Optimization for single-needle FM2000D:
    1. Group by color_id so each Brother thread is only threaded ONCE (zero duplicate color changes!).
    2. Order color groups: largest base fill colors first -> smaller detail colors -> darkest outline LAST!
    3. Within each color group, sew wide fills before narrow details using nearest-neighbor TSP to minimize jumps!
    """
    if not parts:
        return []

    by_color: Dict[int, List[AnalyzedPart]] = {}
    for p in parts:
        by_color.setdefault(p.color_id, []).append(p)

    def color_sort_key(cid: int) -> Tuple[int, float, int]:
        grp = by_color[cid]
        is_dark = any(p.is_darkest_outline for p in grp)
        has_tatami = any(p.active_mode == "tatami" for p in grp)
        total_area = sum(p.area_mm2 for p in grp)
        tier = 2 if is_dark else (0 if has_tatami else 1)
        return (tier, -total_area, cid)

    sorted_cids = sorted(by_color.keys(), key=color_sort_key)

    ordered: List[AnalyzedPart] = []
    cur_pos = (0.0, 0.0)

    for cid in sorted_cids:
        remaining = list(by_color[cid])
        # Nearest-neighbor TSP approximation inside the same color!
        while remaining:
            best_i = 0
            best_d = float("inf")
            for i, cand in enumerate(remaining):
                d = _dist(cur_pos, cand.centroid_mm)
                if d < best_d:
                    best_d = d
                    best_i = i
            chosen = remaining.pop(best_i)
            ordered.append(chosen)
            cur_pos = chosen.centroid_mm

    return ordered


def _apply_safety_filter_and_bounds(events: List[StitchEvent]) -> List[StitchEvent]:
    """
    FM2000D Needle Safety Filter + ±49.5mm Hoop Normalization:
    1. Filter consecutive micro-stitches < 0.30mm (preserving intentional lock stitches).
    2. Automatically subdivide any stitch > 12.0mm into safe <= 9.0mm segments.
    3. Re-center at (0, 0) and uniformly scale down ONLY if any point exceeds ±49.5mm.
    """
    if not events:
        return []

    filtered: List[StitchEvent] = []
    consec_short = 0

    for idx, ev in enumerate(events):
        if ev.cmd != CMD_STITCH:
            filtered.append(ev)
            consec_short = 0
            continue

        prev = filtered[-1] if filtered else None
        if prev is None or prev.cmd != CMD_STITCH:
            filtered.append(ev)
            consec_short = 0
            continue

        d = math.hypot(ev.x - prev.x, ev.y - prev.y)

        # Always drop exact zero-length duplicates
        if d < 0.08:
            continue

        # Filter consecutive micro-stitches < 0.3mm (needle breakage / bird-nest protection)
        if d < FM2000D_MIN_STITCH_MM:
            if ev.is_lock and consec_short < 2:
                filtered.append(ev)
                consec_short += 1
            else:
                # Skip consecutive ultra-short needle penetration
                continue
            continue

        consec_short = 0

        # Auto-split overly long stitches (> 12.0mm; safe target 8.5mm)
        if d > FM2000D_MAX_STITCH_MM - 0.5:
            steps = int(math.ceil(d / 8.5))
            for s in range(1, steps + 1):
                t = s / steps
                filtered.append(
                    StitchEvent(
                        x=prev.x + (ev.x - prev.x) * t,
                        y=prev.y + (ev.y - prev.y) * t,
                        cmd=CMD_STITCH,
                        color_id=ev.color_id,
                        thread_pec_index=ev.thread_pec_index,
                        is_underlay=ev.is_underlay,
                        is_lock=False,
                    )
                )
            continue

        filtered.append(ev)

    # Center coordinates strictly around (0, 0) and guarantee ±49.5mm FM2000D safe limit!
    stitch_xs = [e.x for e in filtered if e.cmd in (CMD_STITCH, CMD_JUMP)]
    stitch_ys = [e.y for e in filtered if e.cmd in (CMD_STITCH, CMD_JUMP)]
    if not stitch_xs:
        return filtered

    cx = (min(stitch_xs) + max(stitch_xs)) * 0.5
    cy = (min(stitch_ys) + max(stitch_ys)) * 0.5
    for e in filtered:
        e.x -= cx
        e.y -= cy

    max_abs = max(
        max(abs(e.x) for e in filtered if e.cmd in (CMD_STITCH, CMD_JUMP)),
        max(abs(e.y) for e in filtered if e.cmd in (CMD_STITCH, CMD_JUMP)),
    )
    if max_abs > FM2000D_SAFE_LIMIT_MM:
        scale = (FM2000D_SAFE_LIMIT_MM - 0.2) / max_abs
        for e in filtered:
            e.x *= scale
            e.y *= scale

    return filtered


def generate_embroidery(
    parts: List[AnalyzedPart],
    pull_compensation_mm: float = 0.25,
    tatami_spacing_mm: float = 0.40,
    tatami_stitch_length_mm: float = 3.5,
    satin_spacing_mm: float = 0.38,
    split_satin_max_mm: float = 7.0,
    underlay_style: UnderlayStyle = "grid",
) -> CompiledEmbroidery:
    """
    Step 3 Ink/Stitch-inspired compiler tailored for Brother FM2000D (EMM1801).
    """
    ordered_parts = _order_parts_for_fm2000d(parts)
    raw_events: List[StitchEvent] = []
    cur_thread: Optional[int] = None
    cur_pos: Optional[Tuple[float, float]] = None

    for part in ordered_parts:
        poly = part.polygon
        if poly.is_empty:
            continue

        part_segments: List[Tuple[List[Tuple[float, float]], bool]] = []

        if part.active_mode == "tatami":
            comp_poly = _directional_pull_compensation(poly, pull_compensation_mm, part.angle_deg)
            for u_run in _generate_tatami_underlay(comp_poly, part.angle_deg, underlay_style):
                part_segments.append((u_run, True))
            for ch in _generate_scanline_chains(
                comp_poly,
                angle_deg=part.angle_deg,
                spacing_mm=tatami_spacing_mm,
                stitch_len_mm=tatami_stitch_length_mm,
                is_satin=False,
                split_satin_max_mm=split_satin_max_mm,
            ):
                part_segments.append((ch, False))

        elif part.active_mode == "satin":
            comp_poly = _directional_pull_compensation(poly, pull_compensation_mm * 0.75, part.angle_deg)
            if underlay_style != "none":
                for u_run in _generate_satin_underlay(comp_poly, part.angle_deg):
                    part_segments.append((u_run, True))
            for ch in _generate_scanline_chains(
                comp_poly,
                angle_deg=part.angle_deg,
                spacing_mm=satin_spacing_mm,
                stitch_len_mm=tatami_stitch_length_mm,
                is_satin=True,
                split_satin_max_mm=split_satin_max_mm,
            ):
                part_segments.append((ch, False))

        elif part.active_mode == "triple":
            for tr in _generate_triple_run(poly):
                part_segments.append((tr, False))

        if not part_segments:
            continue

        # Order internal segments by closest entry from current needle position (minimizes jumps!)
        if cur_pos is not None and len(part_segments) > 1:
            first_pts = part_segments[0][0]
            if _dist(cur_pos, first_pts[-1]) < _dist(cur_pos, first_pts[0]):
                part_segments[0] = (list(reversed(first_pts)), part_segments[0][1])

        # Emit color change if thread changed
        if cur_thread is not None and part.thread_pec_index != cur_thread:
            px, py = cur_pos if cur_pos else part_segments[0][0][0]
            raw_events.append(
                StitchEvent(
                    x=px,
                    y=py,
                    cmd=CMD_COLOR_CHANGE,
                    color_id=part.color_id,
                    thread_pec_index=part.thread_pec_index,
                )
            )
            cur_pos = None
        cur_thread = part.thread_pec_index

        # Emit segments with MANDATORY Lock Stitch (tie-in on first seg, tie-off on last seg,
        # and before/after any true jump). Route intra-part underlay transitions as hidden travel!
        for seg_idx, (seg_pts, is_underlay) in enumerate(part_segments):
            if len(seg_pts) < 2:
                continue

            is_first_seg = seg_idx == 0
            is_last_seg = seg_idx == len(part_segments) - 1
            prev_was_underlay = seg_idx > 0 and part_segments[seg_idx - 1][1]

            if cur_pos is None:
                raw_events.append(
                    StitchEvent(
                        x=seg_pts[0][0],
                        y=seg_pts[0][1],
                        cmd=CMD_JUMP,
                        color_id=part.color_id,
                        thread_pec_index=part.thread_pec_index,
                    )
                )
                need_tie_in = True
            else:
                gap = _dist(cur_pos, seg_pts[0])
                # Hide travel stitch inside the same polygon when moving from underlay into cover
                if prev_was_underlay and gap <= 12.0:
                    travel = _resample_ring([cur_pos, seg_pts[0]], step_mm=3.0)
                    for tx, ty in travel[1:]:
                        raw_events.append(
                            StitchEvent(
                                x=tx,
                                y=ty,
                                cmd=CMD_STITCH,
                                color_id=part.color_id,
                                thread_pec_index=part.thread_pec_index,
                                is_underlay=True,
                                is_lock=False,
                            )
                        )
                    need_tie_in = False
                elif gap > 2.2:
                    raw_events.append(
                        StitchEvent(
                            x=seg_pts[0][0],
                            y=seg_pts[0][1],
                            cmd=CMD_JUMP,
                            color_id=part.color_id,
                            thread_pec_index=part.thread_pec_index,
                        )
                    )
                    need_tie_in = True
                else:
                    need_tie_in = is_first_seg

            next_gap = 0.0 if is_last_seg else _dist(seg_pts[-1], part_segments[seg_idx + 1][0][0])
            next_hidden = is_underlay and (not is_last_seg) and next_gap <= 12.0
            next_needs_jump = is_last_seg or (not next_hidden and next_gap > 2.2)

            pts_final = list(seg_pts)
            lock_start_count = 0
            lock_end_count = 0

            if need_tie_in:
                before_len = len(pts_final)
                pts_final = _make_lock_tie_in(pts_final)
                lock_start_count = len(pts_final) - before_len + 1
            if next_needs_jump:
                before_len = len(pts_final)
                pts_final = _make_lock_tie_off(pts_final)
                lock_end_count = len(pts_final) - before_len

            total_pts = len(pts_final)
            for p_i, (px, py) in enumerate(pts_final):
                is_lock = (p_i < lock_start_count) or (p_i >= total_pts - lock_end_count)
                raw_events.append(
                    StitchEvent(
                        x=px,
                        y=py,
                        cmd=CMD_STITCH,
                        color_id=part.color_id,
                        thread_pec_index=part.thread_pec_index,
                        is_underlay=is_underlay,
                        is_lock=is_lock,
                    )
                )
            cur_pos = pts_final[-1]

    # Run safety filter (drop consecutive <0.3mm, split >12.0mm, enforce ±49.5mm FM2000D bounds)
    events = _apply_safety_filter_and_bounds(raw_events)

    # Compute summary stats & color blocks
    color_blocks: List[StitchColorBlock] = []
    block_start = 0
    block_thread: Optional[int] = None
    block_cid = 0
    block_stitches = 0

    total_stitches = 0
    jump_count = 0
    total_jump_dist = 0.0
    color_changes = 0
    min_x, min_y = float("inf"), float("inf")
    max_x, max_y = float("-inf"), float("-inf")
    prev_xy: Optional[Tuple[float, float]] = None

    for idx, ev in enumerate(events):
        if ev.cmd == CMD_COLOR_CHANGE:
            if block_thread is not None and block_stitches > 0:
                color_blocks.append(
                    StitchColorBlock(
                        block_index=len(color_blocks),
                        color_id=block_cid,
                        thread=get_thread(block_thread),
                        stitch_count=block_stitches,
                        start_index=block_start,
                        end_index=idx,
                    )
                )
            color_changes += 1
            block_start = idx + 1
            block_thread = ev.thread_pec_index
            block_cid = ev.color_id
            block_stitches = 0
            prev_xy = None
        elif ev.cmd == CMD_JUMP:
            if prev_xy is not None:
                d = _dist(prev_xy, (ev.x, ev.y))
                if d > 0.5:
                    jump_count += 1
                    total_jump_dist += d
            prev_xy = (ev.x, ev.y)
        elif ev.cmd == CMD_STITCH:
            if block_thread is None:
                block_thread = ev.thread_pec_index
                block_cid = ev.color_id
                block_start = idx
            block_stitches += 1
            total_stitches += 1
            if ev.x < min_x:
                min_x = ev.x
            if ev.x > max_x:
                max_x = ev.x
            if ev.y < min_y:
                min_y = ev.y
            if ev.y > max_y:
                max_y = ev.y
            prev_xy = (ev.x, ev.y)

    if block_thread is not None and block_stitches > 0:
        color_blocks.append(
            StitchColorBlock(
                block_index=len(color_blocks),
                color_id=block_cid,
                thread=get_thread(block_thread),
                stitch_count=block_stitches,
                start_index=block_start,
                end_index=len(events),
            )
        )

    if total_stitches == 0:
        min_x = min_y = max_x = max_y = 0.0

    width_mm = round(max_x - min_x, 2)
    height_mm = round(max_y - min_y, 2)
    within = (
        abs(min_x) <= FM2000D_SAFE_LIMIT_MM + 0.01
        and abs(max_x) <= FM2000D_SAFE_LIMIT_MM + 0.01
        and abs(min_y) <= FM2000D_SAFE_LIMIT_MM + 0.01
        and abs(max_y) <= FM2000D_SAFE_LIMIT_MM + 0.01
    )
    # Brother FM2000D stitches at ~550-650 spm average + ~1.0 min per manual thread change
    est_min = round(total_stitches / 560.0 + max(0, len(color_blocks) - 1) * 1.0, 1)

    return CompiledEmbroidery(
        events=events,
        color_blocks=color_blocks,
        bounds_mm=(round(min_x, 2), round(min_y, 2), round(max_x, 2), round(max_y, 2)),
        width_mm=width_mm,
        height_mm=height_mm,
        total_stitches=total_stitches,
        jump_count=jump_count,
        total_jump_distance_mm=round(total_jump_dist, 1),
        color_changes=max(0, len(color_blocks) - 1),
        estimated_minutes=est_min,
        within_fm2000d_bounds=within,
    )
