from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from backend.app.main import app
from backend.app.models import FM2000D_DEFAULT_MAX_MM, PreprocessParams
from backend.app.preprocess import pick_color_at_normalized, run_preprocess

client = TestClient(app)


def _make_synthetic_character_png() -> bytes:
    """Create a 300x300 character image with white background, yellow face, green vest,
    black eyes with white catchlights, and intentional 1px/2px speckle noise dots."""
    im = Image.new("RGBA", (300, 300), (255, 255, 255, 255))
    d = ImageDraw.Draw(im)
    # Yellow head
    d.ellipse([60, 40, 240, 200], fill=(248, 224, 120, 255), outline=(25, 20, 18, 255), width=6)
    # Green vest
    d.rectangle([95, 195, 205, 275], fill=(95, 175, 70, 255), outline=(25, 20, 18, 255), width=5)
    # Black eyes + enclosed white catchlights (must survive background removal!)
    d.ellipse([105, 95, 130, 125], fill=(15, 15, 15, 255))
    d.ellipse([170, 95, 195, 125], fill=(15, 15, 15, 255))
    d.ellipse([112, 102, 120, 110], fill=(255, 255, 255, 255))
    d.ellipse([177, 102, 185, 110], fill=(255, 255, 255, 255))
    # Red mouth
    d.ellipse([135, 145, 165, 170], fill=(230, 60, 80, 255))
    # Intentional tiny noise speckles (< 1.0 mm^2) on face
    d.rectangle([85, 115, 86, 116], fill=(230, 60, 80, 255))
    d.rectangle([210, 115, 211, 116], fill=(95, 175, 70, 255))

    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def test_phase1_fm2000d_size_normalization_and_speckle_removal():
    png_bytes = _make_synthetic_character_png()
    params = PreprocessParams(max_size_mm=94.0, num_colors=6, min_region_mm2=1.0)
    state = run_preprocess(png_bytes, params, session_id="t1")

    # Max dimension must never exceed 94mm default for FM2000D (100x100mm hoop)
    assert max(state.width_mm, state.height_mm) <= FM2000D_DEFAULT_MAX_MM + 0.01
    assert max(state.width_mm, state.height_mm) >= 93.5

    # Zero tiny speckle regions (< 1.0mm^2) must remain after absorption
    assert state.remaining_tiny_regions == 0
    assert len(state.layers) >= 4
    # Darkest color should be detected as outline candidate
    assert any(layer.is_darkest_outline for layer in state.layers)


def test_phase1_color_count_range_2_to_20():
    png_bytes = _make_synthetic_character_png()
    for k in (2, 6, 14, 20):
        params = PreprocessParams(max_size_mm=80.0, num_colors=k, min_region_mm2=1.0)
        state = run_preprocess(png_bytes, params, session_id=f"tk-{k}")
        assert 1 <= len(state.layers) <= k
        assert state.remaining_tiny_regions == 0


def test_phase1_transparent_and_click_color_exclusion_api():
    png_bytes = _make_synthetic_character_png()
    resp = client.post(
        "/api/preprocess",
        files={"file": ("char.png", png_bytes, "image/png")},
        data={"max_size_mm": "90", "num_colors": "6", "remove_background": "true"},
    )
    assert resp.status_code == 200
    body = resp.json()
    sid = body["session_id"]
    assert body["remaining_tiny_regions"] == 0
    assert body["width_mm"] <= 90.1 and body["height_mm"] <= 90.1

    # Pick color at center of yellow face (around x=0.5, y=0.35)
    pick = client.post("/api/pick-color", json={"session_id": sid, "x_norm": 0.5, "y_norm": 0.35})
    assert pick.status_code == 200
    picked = pick.json()
    assert picked["is_background"] is False
    picked_cid = picked["color_id"]
    assert picked_cid is not None

    # Re-run preprocess excluding that picked color_id (without re-uploading file)
    resp2 = client.post(
        "/api/preprocess",
        data={
            "session_id": sid,
            "max_size_mm": "90",
            "num_colors": "6",
            "excluded_color_ids": f"[{picked_cid}]",
        },
    )
    assert resp2.status_code == 200
    layers2 = resp2.json()["layers"]
    target = [l for l in layers2 if l["color_id"] == picked_cid][0]
    assert target["excluded"] is True


def test_phase1_real_character_sizue_jpg():
    sizue_path = Path("/home/antigravity/upload/639c97c8-713e-48a6-a955-2e0ab23bba7c/sizue.jpg")
    if not sizue_path.exists():
        return
    params = PreprocessParams(
        max_size_mm=94.0,
        num_colors=9,
        remove_background=True,
        auto_crop=True,
        remove_soft_shadow=True,
        min_region_mm2=1.0,
    )
    state = run_preprocess(sizue_path.read_bytes(), params, session_id="sizue")
    assert state.height_mm <= 94.05
    assert state.width_mm <= 94.05
    assert state.remaining_tiny_regions == 0
    assert len(state.layers) >= 6
    # Verify border pixel is recognized as background (-1)
    assert pick_color_at_normalized(state, 0.0, 0.0) is None
