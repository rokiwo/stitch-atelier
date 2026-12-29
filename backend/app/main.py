from __future__ import annotations

import json
import uuid
from typing import Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from .analyzer import analyze_parts, to_part_summaries
from .brother_threads import BROTHER_THREADS, get_thread
from .models import (
    FM2000D_DEFAULT_MAX_MM,
    PickColorRequest,
    PickColorResponse,
    PreprocessParams,
    PreprocessResponse,
    StitchGenerateRequest,
    StitchGenerateResponse,
    ThreadInfo,
)
from .preprocess import (
    PreprocessedState,
    pick_color_at_normalized,
    render_original_preview_b64,
    render_quantized_preview_b64,
    run_preprocess,
)
from .stitcher import CompiledEmbroidery, generate_embroidery

app = FastAPI(
    title="StitchAtelier FM2000D Auto-Punch API",
    version="1.0.0",
    description="Character image to Brother FM2000D (.pes) embroidery digitizing engine",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# In-memory session stores (maps session_id -> preprocessed state, raw image bytes, compiled stitches)
SESSIONS: Dict[str, PreprocessedState] = {}
SESSION_IMAGES: Dict[str, bytes] = {}
COMPILED_SESSIONS: Dict[str, CompiledEmbroidery] = {}
MAX_SESSIONS = 24


def _trim_sessions() -> None:
    while len(SESSIONS) > MAX_SESSIONS:
        oldest = next(iter(SESSIONS))
        SESSIONS.pop(oldest, None)
        SESSION_IMAGES.pop(oldest, None)
        COMPILED_SESSIONS.pop(oldest, None)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "machine": "Brother FM2000D (EMM1801)", "hoop_mm": [100, 100]}


@app.get("/api/threads", response_model=List[ThreadInfo])
def list_threads() -> List[ThreadInfo]:
    return BROTHER_THREADS[:63]


@app.post("/api/preprocess", response_model=PreprocessResponse)
async def api_preprocess(
    file: Optional[UploadFile] = File(default=None),
    session_id: Optional[str] = Form(default=None),
    max_size_mm: float = Form(default=FM2000D_DEFAULT_MAX_MM),
    num_colors: int = Form(default=8),
    remove_background: bool = Form(default=True),
    auto_crop: bool = Form(default=True),
    remove_soft_shadow: bool = Form(default=True),
    bilateral_strength: int = Form(default=2),
    min_region_mm2: float = Form(default=1.0),
    excluded_color_ids: str = Form(default="[]"),
    thread_overrides: str = Form(default="{}"),
) -> PreprocessResponse:
    if file is not None:
        raw_bytes = await file.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="空の画像ファイルです")
        sid = uuid.uuid4().hex[:12]
        SESSION_IMAGES[sid] = raw_bytes
    elif session_id and session_id in SESSION_IMAGES:
        sid = session_id
        raw_bytes = SESSION_IMAGES[sid]
    else:
        raise HTTPException(status_code=400, detail="画像ファイルまたは有効な session_id を指定してください")

    try:
        excl = [int(x) for x in json.loads(excluded_color_ids)]
        t_ov = {int(k): int(v) for k, v in json.loads(thread_overrides).items()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"パラメータJSON不正: {exc}") from exc

    params = PreprocessParams(
        max_size_mm=max_size_mm,
        num_colors=num_colors,
        remove_background=remove_background,
        auto_crop=auto_crop,
        remove_soft_shadow=remove_soft_shadow,
        bilateral_strength=bilateral_strength,
        min_region_mm2=min_region_mm2,
        excluded_color_ids=excl,
        thread_overrides=t_ov,
    )

    state = run_preprocess(raw_bytes, params, session_id=sid)
    SESSIONS[sid] = state
    COMPILED_SESSIONS.pop(sid, None)
    _trim_sessions()

    return PreprocessResponse(
        session_id=sid,
        width_mm=state.width_mm,
        height_mm=state.height_mm,
        px_per_mm=state.px_per_mm,
        image_width_px=int(state.label_map.shape[1]),
        image_height_px=int(state.label_map.shape[0]),
        original_preview_b64=render_original_preview_b64(state),
        quantized_preview_b64=render_quantized_preview_b64(
            state,
            excluded_ids=set(params.excluded_color_ids),
            thread_overrides=params.thread_overrides,
        ),
        layers=state.layers,
        removed_speckle_count=state.removed_speckle_count,
        remaining_tiny_regions=state.remaining_tiny_regions,
    )


@app.post("/api/pick-color", response_model=PickColorResponse)
def api_pick_color(req: PickColorRequest) -> PickColorResponse:
    state = SESSIONS.get(req.session_id)
    if state is None:
        raise HTTPException(status_code=404, detail="セッションが見つかりません。画像を再読み込みしてください。")
    cid = pick_color_at_normalized(state, req.x_norm, req.y_norm)
    return PickColorResponse(color_id=cid, is_background=cid is None)


@app.post("/api/generate-stitches", response_model=StitchGenerateResponse)
def api_generate_stitches(req: StitchGenerateRequest) -> StitchGenerateResponse:
    state = SESSIONS.get(req.session_id)
    if state is None:
        raise HTTPException(status_code=404, detail="セッションが見つかりません。Step 1 から画像を読み込んでください。")

    parts = analyze_parts(
        state,
        excluded_color_ids=set(req.excluded_color_ids),
        color_mode_overrides=req.color_mode_overrides,
        part_mode_overrides=req.part_mode_overrides,
        thread_overrides=req.thread_overrides,
    )
    compiled = generate_embroidery(
        parts,
        pull_compensation_mm=req.pull_compensation_mm,
        tatami_spacing_mm=req.tatami_spacing_mm,
        tatami_stitch_length_mm=req.tatami_stitch_length_mm,
        satin_spacing_mm=req.satin_spacing_mm,
        split_satin_max_mm=req.split_satin_max_mm,
        underlay_style=req.underlay_style,
    )
    COMPILED_SESSIONS[req.session_id] = compiled

    # Build compact palette index lookup for 60fps canvas playback stream
    palette_hex: List[str] = []
    pec_to_slot: Dict[int, int] = {}
    stream: List[List[float]] = []

    for ev in compiled.events:
        if ev.thread_pec_index not in pec_to_slot:
            pec_to_slot[ev.thread_pec_index] = len(palette_hex)
            palette_hex.append(get_thread(ev.thread_pec_index).hex)
        slot = pec_to_slot[ev.thread_pec_index]
        stream.append([round(ev.x, 2), round(ev.y, 2), float(ev.cmd), float(slot), 1.0 if ev.is_underlay else 0.0])

    return StitchGenerateResponse(
        session_id=req.session_id,
        width_mm=compiled.width_mm,
        height_mm=compiled.height_mm,
        bounds_mm=list(compiled.bounds_mm),
        total_stitches=compiled.total_stitches,
        jump_count=compiled.jump_count,
        total_jump_distance_mm=compiled.total_jump_distance_mm,
        color_changes=compiled.color_changes,
        estimated_minutes=compiled.estimated_minutes,
        parts=to_part_summaries(parts, req.color_mode_overrides, req.part_mode_overrides),
        color_blocks=compiled.color_blocks,
        stitch_stream=stream,
        palette_hex=palette_hex,
        within_fm2000d_bounds=compiled.within_fm2000d_bounds,
    )


from pathlib import Path
from urllib.parse import quote

from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .drive_storage import list_drive_files, save_pes_and_project_to_drive
from .models import PesValidationReport
from .pes_exporter import export_and_validate_pes


class ExportPesRequest(BaseModel):
    session_id: str
    design_name: str = "FM2000D_Design"


@app.post("/api/validate-pes", response_model=PesValidationReport)
def api_validate_pes(req: ExportPesRequest) -> PesValidationReport:
    compiled = COMPILED_SESSIONS.get(req.session_id)
    if compiled is None:
        raise HTTPException(status_code=404, detail="先にステッチ生成を実行してください。")
    _, report = export_and_validate_pes(compiled, design_name=req.design_name)
    return report


@app.post("/api/export-pes")
def api_export_pes(req: ExportPesRequest) -> Response:
    compiled = COMPILED_SESSIONS.get(req.session_id)
    if compiled is None:
        raise HTTPException(status_code=404, detail="先にステッチ生成を実行してください。")

    pes_bytes, report = export_and_validate_pes(compiled, design_name=req.design_name)
    if not report.passed:
        raise HTTPException(
            status_code=422,
            detail=f"FM2000D 保存前自動検証に失敗しました: {'; '.join(report.errors)}",
        )

    safe_name = "".join(ch for ch in req.design_name.strip() if ch not in '\\/:*?"<>|') or "FM2000D_Design"
    ascii_fallback = "".join(ch for ch in safe_name if ch.isascii() and (ch.isalnum() or ch in ("_", "-"))) or "FM2000D_Design"
    return Response(
        content=pes_bytes,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{ascii_fallback}.pes"; filename*=UTF-8\'\'{quote(safe_name)}.pes',
            "X-Pes-Validation": quote(report.model_dump_json()),
            "Access-Control-Expose-Headers": "X-Pes-Validation, Content-Disposition",
        },
    )


@app.get("/api/drive/list")
def api_drive_list() -> dict:
    return list_drive_files()


@app.post("/api/drive/save")
def api_drive_save(req: ExportPesRequest) -> dict:
    compiled = COMPILED_SESSIONS.get(req.session_id)
    state = SESSIONS.get(req.session_id)
    if compiled is None or state is None:
        raise HTTPException(status_code=404, detail="先にステッチ生成を実行してください。")

    pes_bytes, report = export_and_validate_pes(compiled, design_name=req.design_name)
    if not report.passed:
        raise HTTPException(
            status_code=422,
            detail=f"FM2000D 保存前自動検証に失敗したため Drive 保存を中止しました: {'; '.join(report.errors)}",
        )

    meta = {
        "machine": "Brother FM2000D (EMM1801)",
        "design_name": req.design_name,
        "width_mm": compiled.width_mm,
        "height_mm": compiled.height_mm,
        "total_stitches": compiled.total_stitches,
        "color_changes": compiled.color_changes,
        "estimated_minutes": compiled.estimated_minutes,
        "validation": report.model_dump(),
        "params": state.params.model_dump(),
    }
    try:
        return save_pes_and_project_to_drive(req.design_name, pes_bytes, meta)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# Serve built Vite SPA automatically when deployed as a unified container (Cloud Run / Docker)
_DIST_DIR = Path(__file__).resolve().parents[2] / "dist"
if _DIST_DIR.exists():
    app.mount("/", StaticFiles(directory=str(_DIST_DIR), html=True), name="spa")

