from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

# Brother FM2000D (EMM1801) hard hardware constraints
FM2000D_HOOP_MM = 100.0
FM2000D_DEFAULT_MAX_MM = 94.0
FM2000D_SAFE_LIMIT_MM = 49.5  # ±495 in 0.1mm pyembroidery units
FM2000D_MAX_STITCH_MM = 12.0
FM2000D_MIN_STITCH_MM = 0.3

StitchMode = Literal["auto", "tatami", "satin", "triple", "skip"]
ResolvedStitchMode = Literal["tatami", "satin", "triple"]
UnderlayStyle = Literal["grid", "zigzag", "edge_only", "none"]


class ThreadInfo(BaseModel):
    pec_index: int
    code: str
    name_ja: str
    name_en: str
    hex: str
    r: int
    g: int
    b: int


class ColorLayerSummary(BaseModel):
    color_id: int
    hex: str
    r: int
    g: int
    b: int
    thread: ThreadInfo
    pixel_count: int
    area_mm2: float
    region_count: int
    excluded: bool = False
    is_darkest_outline: bool = False
    suggested_stitch: ResolvedStitchMode = "tatami"
    avg_width_mm: float = 0.0
    max_width_mm: float = 0.0
    mask_preview_b64: str = ""


class PreprocessParams(BaseModel):
    max_size_mm: float = Field(default=FM2000D_DEFAULT_MAX_MM, ge=20.0, le=98.0)
    num_colors: int = Field(default=8, ge=2, le=20)
    remove_background: bool = True
    auto_crop: bool = True
    remove_soft_shadow: bool = True
    bilateral_strength: int = Field(default=2, ge=0, le=4)
    min_region_mm2: float = Field(default=1.0, ge=0.2, le=10.0)
    excluded_color_ids: List[int] = Field(default_factory=list)
    thread_overrides: Dict[int, int] = Field(default_factory=dict)


class PreprocessResponse(BaseModel):
    session_id: str
    width_mm: float
    height_mm: float
    px_per_mm: float
    image_width_px: int
    image_height_px: int
    original_preview_b64: str
    quantized_preview_b64: str
    layers: List[ColorLayerSummary]
    removed_speckle_count: int
    remaining_tiny_regions: int


class PickColorRequest(BaseModel):
    session_id: str
    x_norm: float = Field(..., ge=0.0, le=1.0)
    y_norm: float = Field(..., ge=0.0, le=1.0)


class PickColorResponse(BaseModel):
    color_id: Optional[int]
    is_background: bool


class PartSummary(BaseModel):
    part_id: str
    color_id: int
    area_mm2: float
    avg_width_mm: float
    max_width_mm: float
    recommended_mode: ResolvedStitchMode
    active_mode: StitchMode
    angle_deg: float
    centroid_mm: List[float]


class StitchGenerateRequest(BaseModel):
    session_id: str
    pull_compensation_mm: float = Field(default=0.25, ge=0.0, le=0.5)
    tatami_spacing_mm: float = Field(default=0.40, ge=0.28, le=0.70)
    tatami_stitch_length_mm: float = Field(default=3.5, ge=1.8, le=5.5)
    satin_spacing_mm: float = Field(default=0.38, ge=0.26, le=0.65)
    split_satin_max_mm: float = Field(default=7.0, ge=4.5, le=9.5)
    underlay_style: UnderlayStyle = "grid"
    color_mode_overrides: Dict[int, StitchMode] = Field(default_factory=dict)
    part_mode_overrides: Dict[str, StitchMode] = Field(default_factory=dict)
    thread_overrides: Dict[int, int] = Field(default_factory=dict)
    excluded_color_ids: List[int] = Field(default_factory=list)


class StitchPreviewSegment(BaseModel):
    x1: float
    y1: float
    x2: float
    y2: float
    cmd: Literal["stitch", "jump"]
    color_hex: str
    thread_code: str
    is_underlay: bool = False


class StitchColorBlock(BaseModel):
    block_index: int
    color_id: int
    thread: ThreadInfo
    stitch_count: int
    start_index: int
    end_index: int


class StitchGenerateResponse(BaseModel):
    session_id: str
    width_mm: float
    height_mm: float
    bounds_mm: List[float]  # [min_x, min_y, max_x, max_y]
    total_stitches: int
    jump_count: int
    total_jump_distance_mm: float
    color_changes: int
    estimated_minutes: float
    parts: List[PartSummary]
    color_blocks: List[StitchColorBlock]
    # Compact flat array for fast 60fps canvas simulation: [x_mm, y_mm, cmd_int(0=stitch,1=jump,2=color_change), color_idx, is_underlay(0/1)]
    stitch_stream: List[List[float]]
    palette_hex: List[str]
    within_fm2000d_bounds: bool


class PesValidationReport(BaseModel):
    passed: bool
    file_size_bytes: int
    readback_stitch_count: int
    readback_color_changes: int
    min_x_mm: float
    max_x_mm: float
    min_y_mm: float
    max_y_mm: float
    max_stitch_length_mm: float
    empty_blocks: int
    errors: List[str] = Field(default_factory=list)
