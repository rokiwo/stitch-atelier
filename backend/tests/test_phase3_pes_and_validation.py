from __future__ import annotations

import io
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import unquote

import pyembroidery
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from backend.app.analyzer import analyze_parts
from backend.app.main import app
from backend.app.models import FM2000D_MAX_STITCH_MM, FM2000D_SAFE_LIMIT_MM, PreprocessParams
from backend.app.pes_exporter import export_and_validate_pes, validate_pes_bytes
from backend.app.preprocess import run_preprocess
from backend.app.stitcher import generate_embroidery

client = TestClient(app)


def _make_character_png() -> bytes:
    im = Image.new("RGBA", (280, 280), (255, 255, 255, 255))
    d = ImageDraw.Draw(im)
    d.ellipse([40, 40, 240, 220], fill=(245, 215, 110, 255), outline=(20, 20, 20, 255), width=6)
    d.ellipse([95, 95, 120, 125], fill=(15, 15, 15, 255))
    d.ellipse([160, 95, 185, 125], fill=(15, 15, 15, 255))
    d.ellipse([120, 150, 160, 175], fill=(230, 50, 75, 255))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def test_phase3_pes_export_and_readback_validation_pass():
    png = _make_character_png()
    state = run_preprocess(png, PreprocessParams(max_size_mm=94.0, num_colors=4), "p3")
    parts = analyze_parts(state)
    compiled = generate_embroidery(parts, pull_compensation_mm=0.25, underlay_style="grid")

    pes_bytes, report = export_and_validate_pes(compiled, design_name="CharFM2000D")
    assert report.passed is True
    assert report.errors == []
    assert report.file_size_bytes == len(pes_bytes) > 512
    assert pes_bytes[:4] == b"#PES"
    assert report.readback_stitch_count > 500
    assert abs(report.min_x_mm) <= FM2000D_SAFE_LIMIT_MM
    assert abs(report.max_x_mm) <= FM2000D_SAFE_LIMIT_MM
    assert abs(report.min_y_mm) <= FM2000D_SAFE_LIMIT_MM
    assert abs(report.max_y_mm) <= FM2000D_SAFE_LIMIT_MM
    assert report.max_stitch_length_mm <= FM2000D_MAX_STITCH_MM
    assert report.empty_blocks == 0


def test_phase3_validation_guard_catches_out_of_hoop_and_long_stitch_and_empty_file():
    # 1. Empty bytes must fail
    r_empty = validate_pes_bytes(b"")
    assert r_empty.passed is False
    assert r_empty.file_size_bytes == 0

    # 2. Design exceeding ±49.5mm FM2000D hoop limit (e.g. 120mm wide) must fail!
    oversized = pyembroidery.EmbPattern()
    oversized.add_stitch_absolute(pyembroidery.STITCH, -600, 0)  # -60mm
    oversized.add_stitch_absolute(pyembroidery.STITCH, 0, 0)
    oversized.add_stitch_absolute(pyembroidery.STITCH, 600, 0)   # +60mm
    oversized.end()

    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".pes", delete=False) as tf:
            tmp_path = tf.name
        pyembroidery.write_pes(oversized, tmp_path)
        bad_bytes = Path(tmp_path).read_bytes()
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)

    r_bad = validate_pes_bytes(bad_bytes)
    assert r_bad.passed is False
    assert any("安全範囲" in e for e in r_bad.errors)
    assert any("長針" in e for e in r_bad.errors)


def test_phase3_full_pipeline_api_with_sizue_jpg():
    sizue_path = Path("/home/antigravity/upload/639c97c8-713e-48a6-a955-2e0ab23bba7c/sizue.jpg")
    if not sizue_path.exists():
        return

    # Step 1: Preprocess
    r1 = client.post(
        "/api/preprocess",
        files={"file": ("sizue.jpg", sizue_path.read_bytes(), "image/jpeg")},
        data={"max_size_mm": "94", "num_colors": "9"},
    )
    assert r1.status_code == 200
    sid = r1.json()["session_id"]

    # Step 2-3: Analyze & Compile stitches
    r2 = client.post(
        "/api/generate-stitches",
        json={
            "session_id": sid,
            "pull_compensation_mm": 0.25,
            "underlay_style": "grid",
        },
    )
    assert r2.status_code == 200
    gen = r2.json()
    assert gen["within_fm2000d_bounds"] is True
    # Single-needle optimization: 9 colors => <= 8 color changes (no duplicate thread stops!)
    assert gen["color_changes"] <= 8

    # Step 4: Export .pes with automatic Readback validation guard
    r3 = client.post(
        "/api/export-pes",
        json={"session_id": sid, "design_name": "Sizue_FM2000D"},
    )
    assert r3.status_code == 200
    assert r3.content[:4] == b"#PES"
    report_hdr = json.loads(unquote(r3.headers["X-Pes-Validation"]))
    assert report_hdr["passed"] is True
    assert report_hdr["file_size_bytes"] == len(r3.content) > 1000
    assert abs(report_hdr["min_x_mm"]) <= FM2000D_SAFE_LIMIT_MM
    assert abs(report_hdr["max_x_mm"]) <= FM2000D_SAFE_LIMIT_MM
    assert abs(report_hdr["min_y_mm"]) <= FM2000D_SAFE_LIMIT_MM
    assert abs(report_hdr["max_y_mm"]) <= FM2000D_SAFE_LIMIT_MM
    assert report_hdr["max_stitch_length_mm"] <= FM2000D_MAX_STITCH_MM
    assert report_hdr["empty_blocks"] == 0
