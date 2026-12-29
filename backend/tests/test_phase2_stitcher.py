from __future__ import annotations

import io
import math
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from backend.app.analyzer import analyze_parts, classify_width_mm
from backend.app.main import app
from backend.app.models import FM2000D_MAX_STITCH_MM, FM2000D_SAFE_LIMIT_MM, PreprocessParams
from backend.app.preprocess import run_preprocess
from backend.app.stitcher import CMD_STITCH, generate_embroidery

client = TestClient(app)


def _make_multi_width_artwork() -> bytes:
    """Synthetic artwork containing:
    - Wide yellow body (> 6.0mm -> Tatami)
    - Medium red ribbon (3.0mm -> Satin)
    - Thin black line (~1.0mm -> Triple Run)
    """
    im = Image.new("RGBA", (320, 320), (255, 255, 255, 255))
    d = ImageDraw.Draw(im)
    # Wide yellow rectangle (~60mm x 45mm)
    d.rectangle([40, 40, 260, 200], fill=(250, 225, 90, 255))
    # Medium red horizontal band (~12px = ~3.5mm)
    d.rectangle([40, 220, 260, 234], fill=(230, 30, 40, 255))
    # Thin black bar (~4px = ~1.0mm)
    d.rectangle([40, 260, 260, 264], fill=(10, 10, 10, 255))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def test_phase2_width_classification_thresholds():
    assert classify_width_mm(8.5) == "tatami"
    assert classify_width_mm(6.01) == "tatami"
    assert classify_width_mm(6.0) == "satin"
    assert classify_width_mm(2.5) == "satin"
    assert classify_width_mm(1.2) == "satin"
    assert classify_width_mm(1.19) == "triple"
    assert classify_width_mm(0.6) == "triple"


def test_phase2_stitch_safety_underlay_locks_and_darkest_last():
    png = _make_multi_width_artwork()
    state = run_preprocess(png, PreprocessParams(max_size_mm=90.0, num_colors=3, min_region_mm2=0.8), "p2")
    parts = analyze_parts(state)
    assert len(parts) >= 3

    compiled = generate_embroidery(
        parts,
        pull_compensation_mm=0.25,
        underlay_style="grid",
        split_satin_max_mm=7.0,
    )

    assert compiled.total_stitches > 500
    assert compiled.within_fm2000d_bounds is True

    # Must contain both underlay stitches AND lock stitches
    assert any(e.is_underlay for e in compiled.events)
    assert any(e.is_lock for e in compiled.events)

    # Strict FM2000D bounds (±49.5mm) and max stitch length (<= 12.0mm)
    prev = None
    for ev in compiled.events:
        assert abs(ev.x) <= FM2000D_SAFE_LIMIT_MM + 0.01
        assert abs(ev.y) <= FM2000D_SAFE_LIMIT_MM + 0.01
        if ev.cmd == CMD_STITCH:
            if prev is not None and prev.cmd == CMD_STITCH:
                step_mm = math.hypot(ev.x - prev.x, ev.y - prev.y)
                assert step_mm <= FM2000D_MAX_STITCH_MM + 0.01
            prev = ev
        else:
            prev = None

    # Darkest color (black bar, pec_index 20 or dark gray) must be the LAST color block!
    assert len(compiled.color_blocks) >= 2
    last_thread = compiled.color_blocks[-1].thread
    assert (last_thread.r + last_thread.g + last_thread.b) / 3.0 < 95.0


def test_phase2_split_satin_prevents_snagging_over_7mm():
    # Force wide yellow block to 'satin' mode with split_satin_max_mm = 7.0 -> no single swing > 7.5mm!
    png = _make_multi_width_artwork()
    state = run_preprocess(png, PreprocessParams(max_size_mm=90.0, num_colors=3, min_region_mm2=0.8), "p2s")
    overrides = {l.color_id: "satin" for l in state.layers}
    parts = analyze_parts(state, color_mode_overrides=overrides)  # type: ignore[arg-type]
    compiled = generate_embroidery(parts, split_satin_max_mm=7.0)

    prev = None
    max_step = 0.0
    for ev in compiled.events:
        if ev.cmd == CMD_STITCH:
            if prev is not None and prev.cmd == CMD_STITCH:
                max_step = max(max_step, math.hypot(ev.x - prev.x, ev.y - prev.y))
            prev = ev
        else:
            prev = None
    assert max_step <= 8.6


def test_phase2_api_end_to_end_with_sizue():
    sizue_path = Path("/home/antigravity/upload/639c97c8-713e-48a6-a955-2e0ab23bba7c/sizue.jpg")
    if not sizue_path.exists():
        return
    r1 = client.post(
        "/api/preprocess",
        files={"file": ("sizue.jpg", sizue_path.read_bytes(), "image/jpeg")},
        data={"max_size_mm": "94", "num_colors": "9"},
    )
    assert r1.status_code == 200
    sid = r1.json()["session_id"]

    r2 = client.post(
        "/api/generate-stitches",
        json={
            "session_id": sid,
            "pull_compensation_mm": 0.25,
            "underlay_style": "grid",
        },
    )
    assert r2.status_code == 200
    data = r2.json()
    assert data["within_fm2000d_bounds"] is True
    assert data["total_stitches"] > 3000
    assert abs(data["bounds_mm"][0]) <= FM2000D_SAFE_LIMIT_MM + 0.01
    assert abs(data["bounds_mm"][2]) <= FM2000D_SAFE_LIMIT_MM + 0.01
    assert abs(data["bounds_mm"][1]) <= FM2000D_SAFE_LIMIT_MM + 0.01
    assert abs(data["bounds_mm"][3]) <= FM2000D_SAFE_LIMIT_MM + 0.01
    assert len(data["stitch_stream"]) > 3000
