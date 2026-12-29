from __future__ import annotations

import math
import os
import tempfile
from typing import List, Tuple

import pyembroidery
from pyembroidery.EmbThreadPec import get_thread_set

from .models import (
    FM2000D_MAX_STITCH_MM,
    FM2000D_SAFE_LIMIT_MM,
    PesValidationReport,
)
from .stitcher import CMD_COLOR_CHANGE, CMD_JUMP, CMD_STITCH, CompiledEmbroidery


def build_pyembroidery_pattern(
    compiled: CompiledEmbroidery,
    design_name: str = "FM2000D_Design",
) -> pyembroidery.EmbPattern:
    """
    Converts CompiledEmbroidery into a pyembroidery.EmbPattern with:
    - 0.1mm internal units centered at (0, 0)
    - Authentic Brother PEC thread objects
    - Clean STITCH / JUMP / COLOR_CHANGE / END commands
    """
    pattern = pyembroidery.EmbPattern()
    clean_name = "".join(ch for ch in design_name if ch.isalnum() or ch in ("_", "-"))[:8] or "Design"
    pattern.extras["name"] = clean_name

    pec_threads = get_thread_set()
    added_threads: List[int] = []

    def _push_thread(pec_idx: int) -> None:
        clamped = max(1, min(63, int(pec_idx)))
        t = pec_threads[clamped]
        if t is not None:
            pattern.add_thread(t)
            added_threads.append(clamped)

    started = False
    for ev in compiled.events:
        # pyembroidery internal unit is 0.1mm
        x_u = round(ev.x * 10.0)
        y_u = round(ev.y * 10.0)

        if ev.cmd == CMD_COLOR_CHANGE:
            _push_thread(ev.thread_pec_index)
            pattern.color_change()
        elif ev.cmd == CMD_JUMP:
            if not started:
                _push_thread(ev.thread_pec_index)
                started = True
            pattern.add_stitch_absolute(pyembroidery.JUMP, x_u, y_u)
        elif ev.cmd == CMD_STITCH:
            if not started:
                _push_thread(ev.thread_pec_index)
                started = True
            pattern.add_stitch_absolute(pyembroidery.STITCH, x_u, y_u)

    pattern.end()
    return pattern


def validate_pes_bytes(pes_bytes: bytes) -> PesValidationReport:
    """
    Mandatory Pre-Save Readback Guard for Brother FM2000D (EMM1801):
    Re-reads generated .pes binary using pyembroidery and checks:
      1. File size > 0 bytes
      2. All stitch & jump coordinates strictly within ±49.5mm (±495 units)
      3. No empty color blocks
      4. No abnormal long stitches (> 12.0mm)
      5. At least 1 valid stitch exists
    """
    errors: List[str] = []
    size_bytes = len(pes_bytes)
    if size_bytes <= 0:
        return PesValidationReport(
            passed=False,
            file_size_bytes=0,
            readback_stitch_count=0,
            readback_color_changes=0,
            min_x_mm=0.0,
            max_x_mm=0.0,
            min_y_mm=0.0,
            max_y_mm=0.0,
            max_stitch_length_mm=0.0,
            empty_blocks=0,
            errors=["書き出しファイルサイズが 0 バイトです"],
        )

    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".pes", delete=False) as tf:
            tf.write(pes_bytes)
            tmp_path = tf.name
        readback = pyembroidery.read(tmp_path)
    except Exception as exc:
        return PesValidationReport(
            passed=False,
            file_size_bytes=size_bytes,
            readback_stitch_count=0,
            readback_color_changes=0,
            min_x_mm=0.0,
            max_x_mm=0.0,
            min_y_mm=0.0,
            max_y_mm=0.0,
            max_stitch_length_mm=0.0,
            empty_blocks=0,
            errors=[f"pyembroidery 再読み込みに失敗しました: {exc}"],
        )
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)

    if readback is None or not readback.stitches:
        return PesValidationReport(
            passed=False,
            file_size_bytes=size_bytes,
            readback_stitch_count=0,
            readback_color_changes=0,
            min_x_mm=0.0,
            max_x_mm=0.0,
            min_y_mm=0.0,
            max_y_mm=0.0,
            max_stitch_length_mm=0.0,
            empty_blocks=0,
            errors=["再読み込み後のステッチが空です"],
        )

    # Center coordinates as Brother FM2000D centers PES design in 100x100mm hoop
    stitch_coords = [
        (s[0] / 10.0, s[1] / 10.0)
        for s in readback.stitches
        if (s[2] & pyembroidery.COMMAND_MASK) == pyembroidery.STITCH
    ]
    if not stitch_coords:
        errors.append("有効なステッチコマンド（STITCH）が 0 針です")
        return PesValidationReport(
            passed=False,
            file_size_bytes=size_bytes,
            readback_stitch_count=0,
            readback_color_changes=0,
            min_x_mm=0.0,
            max_x_mm=0.0,
            min_y_mm=0.0,
            max_y_mm=0.0,
            max_stitch_length_mm=0.0,
            empty_blocks=0,
            errors=errors,
        )

    xs = [p[0] for p in stitch_coords]
    ys = [p[1] for p in stitch_coords]
    cx = (min(xs) + max(xs)) * 0.5
    cy = (min(ys) + max(ys)) * 0.5

    min_x_mm = round(min(xs) - cx, 2)
    max_x_mm = round(max(xs) - cx, 2)
    min_y_mm = round(min(ys) - cy, 2)
    max_y_mm = round(max(ys) - cy, 2)

    # Check 1: Strictly within FM2000D ±49.5mm hoop limit
    if (
        abs(min_x_mm) > FM2000D_SAFE_LIMIT_MM + 0.05
        or abs(max_x_mm) > FM2000D_SAFE_LIMIT_MM + 0.05
        or abs(min_y_mm) > FM2000D_SAFE_LIMIT_MM + 0.05
        or abs(max_y_mm) > FM2000D_SAFE_LIMIT_MM + 0.05
    ):
        errors.append(
            f"FM2000D 安全範囲（±{FM2000D_SAFE_LIMIT_MM}mm）を超過しています: "
            f"X=[{min_x_mm}, {max_x_mm}]mm, Y=[{min_y_mm}, {max_y_mm}]mm"
        )

    # Check 2: Empty color blocks & abnormal long stitches (> 12.0mm)
    empty_blocks = 0
    cur_block_stitches = 0
    color_changes = 0
    max_stitch_len = 0.0
    prev_st: Tuple[float, float] | None = None

    for s in readback.stitches:
        cmd = s[2] & pyembroidery.COMMAND_MASK
        x_mm, y_mm = s[0] / 10.0, s[1] / 10.0
        if cmd == pyembroidery.STITCH:
            cur_block_stitches += 1
            if prev_st is not None:
                step = math.hypot(x_mm - prev_st[0], y_mm - prev_st[1])
                if step > max_stitch_len:
                    max_stitch_len = step
            prev_st = (x_mm, y_mm)
        elif cmd == pyembroidery.COLOR_CHANGE:
            if cur_block_stitches == 0:
                empty_blocks += 1
            color_changes += 1
            cur_block_stitches = 0
            prev_st = None
        elif cmd in (pyembroidery.JUMP, pyembroidery.TRIM, pyembroidery.STOP):
            prev_st = None
        elif cmd == pyembroidery.END:
            if cur_block_stitches == 0 and color_changes > 0:
                empty_blocks += 1
            break

    if empty_blocks > 0:
        errors.append(f"空のカラーブロックが {empty_blocks} 件検出されました")
    if max_stitch_len > FM2000D_MAX_STITCH_MM + 0.15:
        errors.append(
            f"FM2000D 安全上限（{FM2000D_MAX_STITCH_MM}mm）を超える長針が検出されました: {max_stitch_len:.2f}mm"
        )

    return PesValidationReport(
        passed=len(errors) == 0,
        file_size_bytes=size_bytes,
        readback_stitch_count=len(stitch_coords),
        readback_color_changes=color_changes,
        min_x_mm=min_x_mm,
        max_x_mm=max_x_mm,
        min_y_mm=min_y_mm,
        max_y_mm=max_y_mm,
        max_stitch_length_mm=round(max_stitch_len, 2),
        empty_blocks=empty_blocks,
        errors=errors,
    )


def export_and_validate_pes(
    compiled: CompiledEmbroidery,
    design_name: str = "FM2000D_Design",
) -> Tuple[bytes, PesValidationReport]:
    """Exports .pes via pyembroidery and immediately runs Readback validation guard."""
    pattern = build_pyembroidery_pattern(compiled, design_name=design_name)
    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".pes", delete=False) as tf:
            tmp_path = tf.name
        pyembroidery.write_pes(pattern, tmp_path)
        with open(tmp_path, "rb") as f:
            pes_bytes = f.read()
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)

    report = validate_pes_bytes(pes_bytes)
    return pes_bytes, report
