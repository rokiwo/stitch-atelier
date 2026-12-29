export type WizardStitchMode = 'auto' | 'tatami' | 'satin' | 'triple' | 'skip';
export type UnderlayStyle = 'grid' | 'zigzag' | 'edge_only' | 'none';

export interface BackendThreadInfo {
  pec_index: number;
  code: string;
  name_ja: string;
  name_en: string;
  hex: string;
  r: number;
  g: number;
  b: number;
}

export interface ColorLayerSummary {
  color_id: number;
  hex: string;
  r: number;
  g: number;
  b: number;
  thread: BackendThreadInfo;
  pixel_count: number;
  area_mm2: number;
  region_count: number;
  excluded: boolean;
  is_darkest_outline: boolean;
  suggested_stitch: 'tatami' | 'satin' | 'triple';
  avg_width_mm: number;
  max_width_mm: number;
  mask_preview_b64: string;
}

export interface PreprocessResponse {
  session_id: string;
  width_mm: number;
  height_mm: number;
  px_per_mm: number;
  image_width_px: number;
  image_height_px: number;
  original_preview_b64: string;
  quantized_preview_b64: string;
  layers: ColorLayerSummary[];
  removed_speckle_count: number;
  remaining_tiny_regions: number;
}

export interface PartSummary {
  part_id: string;
  color_id: number;
  area_mm2: number;
  avg_width_mm: number;
  max_width_mm: number;
  recommended_mode: 'tatami' | 'satin' | 'triple';
  active_mode: WizardStitchMode;
  angle_deg: number;
  centroid_mm: [number, number];
}

export interface StitchColorBlock {
  block_index: number;
  color_id: number;
  thread: BackendThreadInfo;
  stitch_count: number;
  start_index: number;
  end_index: number;
}

export interface StitchGenerateResponse {
  session_id: string;
  width_mm: number;
  height_mm: number;
  bounds_mm: [number, number, number, number];
  total_stitches: number;
  jump_count: number;
  total_jump_distance_mm: number;
  color_changes: number;
  estimated_minutes: number;
  parts: PartSummary[];
  color_blocks: StitchColorBlock[];
  stitch_stream: Array<[number, number, number, number, number]>;
  palette_hex: string[];
  within_fm2000d_bounds: boolean;
}

export interface PesValidationReport {
  passed: boolean;
  file_size_bytes: number;
  readback_stitch_count: number;
  readback_color_changes: number;
  min_x_mm: number;
  max_x_mm: number;
  min_y_mm: number;
  max_y_mm: number;
  max_stitch_length_mm: number;
  empty_blocks: number;
  errors: string[];
}

export interface DriveProjectItem {
  id: string;
  name: string;
  modified_time: string;
  size_bytes?: number;
  web_view_link?: string;
}

// Configurable API base (same-origin /api in dev & Cloud Run, or custom VITE_API_BASE)
const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export async function checkBackendHealth(): Promise<{ status: string; machine: string }> {
  const res = await fetch(`${API_BASE}/api/health`);
  if (!res.ok) throw new Error('FM2000D Python エンジンに接続できません');
  return res.json();
}

export async function fetchThreads(): Promise<BackendThreadInfo[]> {
  const res = await fetch(`${API_BASE}/api/threads`);
  if (!res.ok) throw new Error('糸一覧の取得に失敗しました');
  return res.json();
}

export async function preprocessImage(args: {
  file?: File;
  sessionId?: string;
  maxSizeMm: number;
  numColors: number;
  removeBackground: boolean;
  autoCrop: boolean;
  removeSoftShadow: boolean;
  bilateralStrength: number;
  minRegionMm2: number;
  excludedColorIds: number[];
  threadOverrides: Record<number, number>;
}): Promise<PreprocessResponse> {
  const form = new FormData();
  if (args.file) form.append('file', args.file);
  if (args.sessionId) form.append('session_id', args.sessionId);
  form.append('max_size_mm', String(args.maxSizeMm));
  form.append('num_colors', String(args.numColors));
  form.append('remove_background', String(args.removeBackground));
  form.append('auto_crop', String(args.autoCrop));
  form.append('remove_soft_shadow', String(args.removeSoftShadow));
  form.append('bilateral_strength', String(args.bilateralStrength));
  form.append('min_region_mm2', String(args.minRegionMm2));
  form.append('excluded_color_ids', JSON.stringify(args.excludedColorIds));
  form.append('thread_overrides', JSON.stringify(args.threadOverrides));

  const res = await fetch(`${API_BASE}/api/preprocess`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: '前処理に失敗しました' }));
    throw new Error(err.detail || '前処理に失敗しました');
  }
  return res.json();
}

export async function pickColorAt(
  sessionId: string,
  xNorm: number,
  yNorm: number
): Promise<{ color_id: number | null; is_background: boolean }> {
  const res = await fetch(`${API_BASE}/api/pick-color`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, x_norm: xNorm, y_norm: yNorm }),
  });
  if (!res.ok) throw new Error('色の取得に失敗しました');
  return res.json();
}

export async function generateStitches(payload: {
  session_id: string;
  pull_compensation_mm: number;
  tatami_spacing_mm: number;
  tatami_stitch_length_mm: number;
  satin_spacing_mm: number;
  split_satin_max_mm: number;
  underlay_style: UnderlayStyle;
  color_mode_overrides: Record<number, WizardStitchMode>;
  part_mode_overrides: Record<string, WizardStitchMode>;
  thread_overrides: Record<number, number>;
  excluded_color_ids: number[];
}): Promise<StitchGenerateResponse> {
  const res = await fetch(`${API_BASE}/api/generate-stitches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'ステッチ生成に失敗しました' }));
    throw new Error(err.detail || 'ステッチ生成に失敗しました');
  }
  return res.json();
}

export async function validateAndExportPes(
  sessionId: string,
  designName: string
): Promise<{ report: PesValidationReport; blob?: Blob }> {
  const res = await fetch(`${API_BASE}/api/export-pes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, design_name: designName }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'PES書き出し検証に失敗しました' }));
    throw new Error(err.detail || 'PES書き出し検証に失敗しました');
  }
  const reportHeader = res.headers.get('X-Pes-Validation');
  const report: PesValidationReport = reportHeader
    ? JSON.parse(decodeURIComponent(reportHeader))
    : {
        passed: true,
        file_size_bytes: 0,
        readback_stitch_count: 0,
        readback_color_changes: 0,
        min_x_mm: 0,
        max_x_mm: 0,
        min_y_mm: 0,
        max_y_mm: 0,
        max_stitch_length_mm: 0,
        empty_blocks: 0,
        errors: [],
      };
  const blob = await res.blob();
  return { report, blob };
}

export async function saveToGoogleDrive(
  sessionId: string,
  designName: string
): Promise<{ status: string; pes_file: DriveProjectItem; project_file?: DriveProjectItem; folder_name: string }> {
  const res = await fetch(`${API_BASE}/api/drive/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, design_name: designName }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Google Drive 保存に失敗しました' }));
    throw new Error(err.detail || 'Google Drive 保存に失敗しました');
  }
  return res.json();
}

export async function listGoogleDriveFiles(): Promise<{
  available: boolean;
  folder_name: string;
  files: DriveProjectItem[];
  message?: string;
}> {
  const res = await fetch(`${API_BASE}/api/drive/list`);
  if (!res.ok) return { available: false, folder_name: 'FM2000D_Embroidery', files: [] };
  return res.json();
}
