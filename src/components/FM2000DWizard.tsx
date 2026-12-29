import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FolderOpen,
  Layers,
  Loader2,
  Pause,
  Pipette,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Sliders,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  checkBackendHealth,
  fetchThreads,
  generateStitches,
  listGoogleDriveFiles,
  pickColorAt,
  preprocessImage,
  saveToGoogleDrive,
  validateAndExportPes,
  type BackendThreadInfo,
  type DriveProjectItem,
  type PesValidationReport,
  type PreprocessResponse,
  type StitchGenerateResponse,
  type UnderlayStyle,
  type WizardStitchMode,
} from '../api/fm2000dApi';
import { BROTHER_THREADS } from '../data/brotherThreads';

interface FM2000DWizardProps {
  onShowToast: (msg: string) => void;
  onSwitchToFreeStudio: () => void;
}

const STEP_LABELS = [
  { num: 1, title: '画像前処理・色除外', short: '1. 前処理' },
  { num: 2, title: '色レイヤー縫い方', short: '2. 縫い方' },
  { num: 3, title: 'プレビュー・再生', short: '3. プレビュー' },
  { num: 4, title: 'FM2000D検証＆保存', short: '4. 書き出し' },
] as const;

const MODE_LABELS: Record<WizardStitchMode, string> = {
  auto: '自動',
  tatami: 'タタミ',
  satin: 'サテン',
  triple: '三重縫い',
  skip: '縫わない',
};

export const FM2000DWizard: React.FC<FM2000DWizardProps> = ({
  onShowToast,
  onSwitchToFreeStudio,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [threads, setThreads] = useState<BackendThreadInfo[]>(() =>
    BROTHER_THREADS.slice(0, 63).map((t) => ({
      pec_index: t.pecIndex,
      code: t.code,
      name_ja: t.nameJa,
      name_en: t.nameEn,
      hex: t.hex,
      r: t.r,
      g: t.g,
      b: t.b,
    }))
  );

  // Step 1 state
  const [designName, setDesignName] = useState('FM2000D_Character');
  const [maxSizeMm, setMaxSizeMm] = useState(94);
  const [numColors, setNumColors] = useState(8);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [autoCrop, setAutoCrop] = useState(true);
  const [removeSoftShadow, setRemoveSoftShadow] = useState(true);
  const [bilateralStrength, setBilateralStrength] = useState(2);
  const [minRegionMm2, setMinRegionMm2] = useState(1.0);
  const [excludedIds, setExcludedIds] = useState<number[]>([]);
  const [threadOverrides, setThreadOverrides] = useState<Record<number, number>>({});
  const [pickMode, setPickMode] = useState(true);
  const [showOriginalCompare, setShowOriginalCompare] = useState(false);

  const [prepData, setPrepData] = useState<PreprocessResponse | null>(null);
  const [loadingPrep, setLoadingPrep] = useState(false);

  // Step 2 & 3 state
  const [colorModes, setColorModes] = useState<Record<number, WizardStitchMode>>({});
  const [pullCompMm, setPullCompMm] = useState(0.25);
  const [tatamiSpacingMm, setTatamiSpacingMm] = useState(0.4);
  const [satinSpacingMm, setSatinSpacingMm] = useState(0.38);
  const [splitSatinMaxMm, setSplitSatinMaxMm] = useState(7.0);
  const [underlayStyle, setUnderlayStyle] = useState<UnderlayStyle>('grid');

  const [stitchData, setStitchData] = useState<StitchGenerateResponse | null>(null);
  const [loadingStitch, setLoadingStitch] = useState(false);

  // Step 3 Preview controls
  const [viewMode, setViewMode] = useState<'realistic' | 'lines'>('realistic');
  const [showJumps, setShowJumps] = useState(true);
  const [showUnderlay, setShowUnderlay] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playIndex, setPlayIndex] = useState<number | null>(null);
  const [playSpeed, setPlaySpeed] = useState(25);

  // Step 4 Export & Google Drive state
  const [validationReport, setValidationReport] = useState<PesValidationReport | null>(null);
  const [pesBlob, setPesBlob] = useState<Blob | null>(null);
  const [loadingExport, setLoadingExport] = useState(false);
  const [savingDrive, setSavingDrive] = useState(false);
  const [driveState, setDriveState] = useState<{
    available: boolean;
    folder_name: string;
    files: DriveProjectItem[];
    message?: string;
  }>({ available: false, folder_name: 'FM2000D_Embroidery', files: [] });
  const [lastSavedDrive, setLastSavedDrive] = useState<{
    pes_file: DriveProjectItem;
    folder_name: string;
  } | null>(null);

  // Check backend health & load Drive list on mount
  useEffect(() => {
    checkBackendHealth()
      .then(() => {
        setBackendOnline(true);
        fetchThreads().then(setThreads).catch(() => {});
        listGoogleDriveFiles().then(setDriveState).catch(() => {});
      })
      .catch(() => {
        setBackendOnline(false);
      });
  }, []);

  // Re-run preprocess on existing session when Step 1 parameters change
  const runPreprocess = useCallback(
    async (opts: {
      file?: File;
      sessionId?: string;
      nextExcluded?: number[];
      nextThreadOverrides?: Record<number, number>;
      nextNumColors?: number;
      nextMaxSize?: number;
      nextRemoveBg?: boolean;
      nextAutoCrop?: boolean;
      nextRemoveShadow?: boolean;
      nextBilateral?: number;
      nextMinRegion?: number;
    }) => {
      setLoadingPrep(true);
      try {
        const res = await preprocessImage({
          file: opts.file,
          sessionId: opts.sessionId ?? prepData?.session_id,
          maxSizeMm: opts.nextMaxSize ?? maxSizeMm,
          numColors: opts.nextNumColors ?? numColors,
          removeBackground: opts.nextRemoveBg ?? removeBackground,
          autoCrop: opts.nextAutoCrop ?? autoCrop,
          removeSoftShadow: opts.nextRemoveShadow ?? removeSoftShadow,
          bilateralStrength: opts.nextBilateral ?? bilateralStrength,
          minRegionMm2: opts.nextMinRegion ?? minRegionMm2,
          excludedColorIds: opts.nextExcluded ?? excludedIds,
          threadOverrides: opts.nextThreadOverrides ?? threadOverrides,
        });
        setPrepData(res);
        setStitchData(null);
        setValidationReport(null);
        setPesBlob(null);
      } catch (err) {
        onShowToast(err instanceof Error ? err.message : '画像前処理に失敗しました');
      } finally {
        setLoadingPrep(false);
      }
    },
    [
      prepData?.session_id,
      maxSizeMm,
      numColors,
      removeBackground,
      autoCrop,
      removeSoftShadow,
      bilateralStrength,
      minRegionMm2,
      excludedIds,
      threadOverrides,
      onShowToast,
    ]
  );

  const handleUploadFile = (file: File) => {
    const base = file.name.replace(/\.[^.]+$/, '') || 'FM2000D_Character';
    setDesignName(base);
    setExcludedIds([]);
    setThreadOverrides({});
    setColorModes({});
    runPreprocess({
      file,
      nextExcluded: [],
      nextThreadOverrides: {},
    });
  };

  // Click on quantized preview image to toggle "Do Not Sew" for that color!
  const handlePreviewClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!prepData || !pickMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xNorm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const yNorm = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    try {
      const picked = await pickColorAt(prepData.session_id, xNorm, yNorm);
      if (picked.is_background || picked.color_id === null) {
        onShowToast('クリックした場所は背景（縫わない領域）です');
        return;
      }
      const cid = picked.color_id;
      const next = excludedIds.includes(cid)
        ? excludedIds.filter((id) => id !== cid)
        : [...excludedIds, cid];
      setExcludedIds(next);
      const layer = prepData.layers.find((l) => l.color_id === cid);
      onShowToast(
        next.includes(cid)
          ? `#${layer?.thread.code ?? ''} ${layer?.thread.name_ja ?? ''} を「縫わない」に設定しました`
          : `#${layer?.thread.code ?? ''} ${layer?.thread.name_ja ?? ''} を縫う設定に戻しました`
      );
      runPreprocess({ sessionId: prepData.session_id, nextExcluded: next });
    } catch {
      onShowToast('色の特定に失敗しました');
    }
  };

  const handleGenerateStitches = useCallback(async () => {
    if (!prepData) return;
    setLoadingStitch(true);
    setIsPlaying(false);
    setPlayIndex(null);
    try {
      const res = await generateStitches({
        session_id: prepData.session_id,
        pull_compensation_mm: pullCompMm,
        tatami_spacing_mm: tatamiSpacingMm,
        tatami_stitch_length_mm: 3.5,
        satin_spacing_mm: satinSpacingMm,
        split_satin_max_mm: splitSatinMaxMm,
        underlay_style: underlayStyle,
        color_mode_overrides: colorModes,
        part_mode_overrides: {},
        thread_overrides: threadOverrides,
        excluded_color_ids: excludedIds,
      });
      setStitchData(res);
      setValidationReport(null);
      setPesBlob(null);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'ステッチ生成に失敗しました');
    } finally {
      setLoadingStitch(false);
    }
  }, [
    prepData,
    pullCompMm,
    tatamiSpacingMm,
    satinSpacingMm,
    splitSatinMaxMm,
    underlayStyle,
    colorModes,
    threadOverrides,
    excludedIds,
    onShowToast,
  ]);

  const handleRunExportValidation = useCallback(async () => {
    if (!prepData) return;
    setLoadingExport(true);
    try {
      const { report, blob } = await validateAndExportPes(prepData.session_id, designName);
      setValidationReport(report);
      if (blob) setPesBlob(blob);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'FM2000D 検証に失敗しました');
    } finally {
      setLoadingExport(false);
    }
  }, [prepData, designName, onShowToast]);

  // Step transitions
  const goToStep = async (target: 1 | 2 | 3 | 4) => {
    if (target > 1 && !prepData) {
      onShowToast('まず Step 1 でキャラクター画像を読み込んでください');
      return;
    }
    setStep(target);
    if (target === 3) {
      await handleGenerateStitches();
    } else if (target === 4) {
      if (!stitchData) await handleGenerateStitches();
      await handleRunExportValidation();
      listGoogleDriveFiles().then(setDriveState).catch(() => {});
    }
  };

  // Playback timer for Step 3 simulator
  useEffect(() => {
    if (!isPlaying || !stitchData) return;
    const total = stitchData.stitch_stream.length;
    if (total === 0) {
      setIsPlaying(false);
      return;
    }
    const id = window.setInterval(() => {
      setPlayIndex((curr) => {
        const next = (curr ?? 0) + playSpeed;
        if (next >= total) {
          setIsPlaying(false);
          return null;
        }
        return next;
      });
    }, 28);
    return () => window.clearInterval(id);
  }, [isPlaying, playSpeed, stitchData]);

  // High-precision FM2000D 100x100mm Canvas Renderer (Step 3)
  useEffect(() => {
    if (step !== 3 || !stitchData) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const sizePx = 500;
    canvas.width = sizePx * dpr;
    canvas.height = sizePx * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Table & 100x100mm FM2000D Hoop
    ctx.fillStyle = '#E9E5DC';
    ctx.fillRect(0, 0, sizePx, sizePx);

    const pad = 26;
    const hoopPx = sizePx - pad * 2; // 448px => 4.48 px/mm
    const pxPerMm = hoopPx / 100.0;
    const cx = sizePx * 0.5;
    const cy = sizePx * 0.5;

    // Fabric square inside 100x100mm hoop
    ctx.fillStyle = '#F7F4ED';
    ctx.beginPath();
    ctx.roundRect(pad, pad, hoopPx, hoopPx, 10);
    ctx.fill();

    // 10mm grid
    ctx.strokeStyle = 'rgba(43, 65, 98, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let mm = -40; mm <= 40; mm += 10) {
      const gx = cx + mm * pxPerMm;
      const gy = cy + mm * pxPerMm;
      ctx.moveTo(gx, pad);
      ctx.lineTo(gx, pad + hoopPx);
      ctx.moveTo(pad, gy);
      ctx.lineTo(pad + hoopPx, gy);
    }
    ctx.stroke();

    // FM2000D 94x94mm safe margin dashed box
    const safeHalf = 47 * pxPerMm;
    ctx.strokeStyle = 'rgba(31, 122, 92, 0.35)';
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(cx - safeHalf, cy - safeHalf, safeHalf * 2, safeHalf * 2);
    ctx.setLineDash([]);

    // Outer 100x100mm hoop border
    ctx.strokeStyle = '#2B4162';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(pad, pad, hoopPx, hoopPx, 10);
    ctx.stroke();

    // Render stitch stream up to playIndex
    const stream = stitchData.stitch_stream;
    const limit = playIndex === null ? stream.length : Math.min(stream.length, playIndex);
    const palette = stitchData.palette_hex;
    const threadWidth = viewMode === 'realistic' ? Math.max(1.5, pxPerMm * 0.44) : 1.1;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    let prev: { x: number; y: number } | null = null;
    let needlePos: { x: number; y: number } | null = null;
    const jumpLines: Array<[number, number, number, number]> = [];

    for (let i = 0; i < limit; i++) {
      const [xMm, yMm, cmd, slot, isUnderlay] = stream[i];
      const sx = cx + xMm * pxPerMm;
      const sy = cy + yMm * pxPerMm;

      if (cmd === 2) {
        prev = null;
        continue;
      }
      if (cmd === 1) {
        if (prev && Math.hypot(sx - prev.x, sy - prev.y) > 2.0) {
          jumpLines.push([prev.x, prev.y, sx, sy]);
        }
        prev = { x: sx, y: sy };
        needlePos = prev;
        continue;
      }
      if (cmd === 0) {
        if (isUnderlay === 1 && !showUnderlay) {
          prev = { x: sx, y: sy };
          continue;
        }
        if (prev) {
          const hex = palette[slot] || '#222222';
          if (viewMode === 'realistic') {
            ctx.strokeStyle = 'rgba(20, 24, 34, 0.22)';
            ctx.lineWidth = threadWidth * 1.15;
            ctx.beginPath();
            ctx.moveTo(prev.x + 0.35, prev.y + 0.55);
            ctx.lineTo(sx + 0.35, sy + 0.55);
            ctx.stroke();

            ctx.strokeStyle = hex;
            ctx.lineWidth = isUnderlay === 1 ? threadWidth * 0.65 : threadWidth;
            ctx.beginPath();
            ctx.moveTo(prev.x, prev.y);
            ctx.lineTo(sx, sy);
            ctx.stroke();

            if (isUnderlay === 0) {
              ctx.strokeStyle = 'rgba(255,255,255,0.28)';
              ctx.lineWidth = threadWidth * 0.3;
              ctx.beginPath();
              ctx.moveTo(prev.x * 0.8 + sx * 0.2, prev.y * 0.8 + sy * 0.2);
              ctx.lineTo(prev.x * 0.2 + sx * 0.8, prev.y * 0.2 + sy * 0.8);
              ctx.stroke();
            }
          } else {
            ctx.strokeStyle = isUnderlay === 1 ? 'rgba(99, 102, 241, 0.5)' : hex;
            ctx.lineWidth = isUnderlay === 1 ? 0.9 : 1.25;
            ctx.beginPath();
            ctx.moveTo(prev.x, prev.y);
            ctx.lineTo(sx, sy);
            ctx.stroke();
          }
        }
        prev = { x: sx, y: sy };
        needlePos = prev;
      }
    }

    // Draw Jump Threads as crisp red dashed lines ON TOP so FM2000D trim points are unmistakable
    if (showJumps && jumpLines.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.78)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (const [x1, y1, x2, y2] of jumpLines) {
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Live sewing needle indicator during playback
    if (playIndex !== null && needlePos) {
      ctx.strokeStyle = '#DC2626';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(needlePos.x, needlePos.y, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#DC2626';
      ctx.beginPath();
      ctx.arc(needlePos.x, needlePos.y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hoop label
    ctx.fillStyle = '#475569';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillText('Brother FM2000D — 100 × 100 mm 枠（緑点線: 94mm推奨範囲）', pad, 17);

    ctx.restore();
  }, [step, stitchData, playIndex, viewMode, showJumps, showUnderlay]);

  const handleDownloadPes = () => {
    if (!pesBlob) return;
    const url = URL.createObjectURL(pesBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${designName.trim() || 'FM2000D_Design'}.pes`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onShowToast(`${a.download} をダウンロードしました（FM2000D検証済み）`);
  };

  const handleSaveDrive = async () => {
    if (!prepData) return;
    setSavingDrive(true);
    try {
      const res = await saveToGoogleDrive(prepData.session_id, designName);
      setLastSavedDrive({ pes_file: res.pes_file, folder_name: res.folder_name });
      onShowToast(`Google Drive「${res.folder_name}」に .pes とプロジェクトを保存しました`);
      listGoogleDriveFiles().then(setDriveState).catch(() => {});
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'Google Drive 保存に失敗しました');
    } finally {
      setSavingDrive(false);
    }
  };

  // Load built-in crisp sample character PNG to try immediately without uploading
  const handleLoadDemoCharacter = () => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 320;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, 320, 320);

    const circle = (x: number, y: number, rx: number, ry: number, fill: string, stroke?: string, lw = 0) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke && lw > 0) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
    };
    circle(86, 86, 42, 42, '#F6C25B', '#231810', 8);
    circle(234, 86, 42, 42, '#F6C25B', '#231810', 8);
    circle(86, 86, 20, 20, '#F5A3B7');
    circle(234, 86, 20, 20, '#F5A3B7');
    circle(160, 168, 108, 96, '#FBE28A', '#231810', 8);
    circle(160, 204, 44, 30, '#FFF5D9');
    circle(118, 152, 16, 18, '#141414');
    circle(202, 152, 16, 18, '#141414');
    circle(112, 145, 6, 6, '#FFFFFF');
    circle(196, 145, 6, 6, '#FFFFFF');
    circle(160, 186, 13, 9, '#231810');
    circle(160, 212, 16, 11, '#E05268');
    // Green collar bow
    circle(138, 266, 24, 15, '#54A85B', '#1B4B27', 5);
    circle(182, 266, 24, 15, '#54A85B', '#1B4B27', 5);
    circle(160, 266, 12, 12, '#E05268', '#231810', 4);

    c.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], 'demo_character.png', { type: 'image/png' });
      handleUploadFile(file);
    }, 'image/png');
  };

  const activeLayers = prepData?.layers.filter((l) => !l.excluded && !excludedIds.includes(l.color_id)) ?? [];

  return (
    <div className="wizard-root">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleUploadFile(f);
          e.target.value = '';
        }}
      />

      {/* Top 4-Step Wizard Bar */}
      <div className="wizard-stepper-bar">
        <div className="wizard-stepper">
          {STEP_LABELS.map((s) => {
            const isCurrent = step === s.num;
            const isDone = step > s.num;
            const disabled = s.num > 1 && !prepData;
            return (
              <button
                key={s.num}
                type="button"
                disabled={disabled}
                className={`wizard-step-pill ${isCurrent ? 'active' : ''} ${isDone ? 'done' : ''}`}
                onClick={() => goToStep(s.num)}
              >
                <span className="step-num">{isDone ? '✓' : s.num}</span>
                <span className="step-text-full">{s.title}</span>
                <span className="step-text-short">{s.short}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            className={`engine-badge ${backendOnline ? 'online' : 'offline'}`}
            title="Python OpenCV / Shapely / pyembroidery エンジン接続状態"
          >
            {backendOnline === null
              ? 'エンジン確認中...'
              : backendOnline
              ? 'FM2000D Pro エンジン接続中'
              : 'Pythonエンジン未接続'}
          </span>
          <button type="button" className="btn btn-sm" onClick={onSwitchToFreeStudio}>
            フリー描画スタジオへ
          </button>
        </div>
      </div>

      {/* Offline backend helper notice */}
      {backendOnline === false && (
        <div className="wizard-offline-banner">
          <AlertTriangle size={15} />
          <span>
            Python エンジン（OpenCV / Shapely / pyembroidery）に接続できていません。サーバー（`uvicorn backend.app.main:app`）が起動している環境でご利用ください。手動編集は右上の「フリー描画スタジオへ」からオフラインでも利用できます。
          </span>
        </div>
      )}

      {/* Main Step Content */}
      <div className="wizard-content">
        {/* ================= STEP 1: Image Preprocess & Color Layers ================= */}
        {step === 1 && (
          <div className="wizard-two-col">
            {/* Left: Upload / Interactive Click-to-Exclude Preview */}
            <div className="wizard-card">
              <div className="wizard-card-head">
                <div>
                  <h2 style={{ margin: 0, fontSize: 15 }}>Step 1：画像前処理・背景＆不要色の除外</h2>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    プレビュー上の色をクリックすると「縫わない設定」に即切り替えできます
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {prepData && (
                    <>
                      <button
                        type="button"
                        className={`btn btn-sm ${pickMode ? 'btn-primary' : ''}`}
                        onClick={() => setPickMode((p) => !p)}
                        title="画像をクリックして縫わない色を指定"
                      >
                        <Pipette size={13} /> クリック除外 {pickMode ? 'ON' : 'OFF'}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${showOriginalCompare ? 'btn-primary' : ''}`}
                        onClick={() => setShowOriginalCompare((v) => !v)}
                      >
                        {showOriginalCompare ? '減色結果を見る' : '元画像と比較'}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} /> 画像を選ぶ
                  </button>
                </div>
              </div>

              {!prepData ? (
                <div
                  className="wizard-dropzone"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f) handleUploadFile(f);
                  }}
                >
                  {loadingPrep ? (
                    <Loader2 size={36} className="spin" color="var(--accent-indigo)" />
                  ) : (
                    <Upload size={38} color="var(--accent-indigo)" />
                  )}
                  <div style={{ fontSize: 16, fontWeight: 700, marginTop: 10 }}>
                    キャラクター画像をドラッグ＆ドロップ、またはタップして選択
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', maxWidth: 500, lineHeight: 1.6 }}>
                    Brother FM2000D（100×100mm枠）に合わせ、最大 94mm 以内へ自動正規化。
                    OpenCV Bilateral 平滑化・CIELAB K-means（2〜20色）・1.0mm²未満ノイズ自動統合を行います。
                  </div>
                  <div style={{ marginTop: 16, display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={loadingPrep}
                      onClick={(e) => {
                        e.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                    >
                      <FolderOpen size={14} /> 写真・イラストを選択
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={loadingPrep}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleLoadDemoCharacter();
                      }}
                    >
                      <Sparkles size={14} /> サンプルキャラで即試す
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="wizard-image-stage">
                    {loadingPrep && (
                      <div className="wizard-loading-overlay">
                        <Loader2 size={28} className="spin" /> 処理中...
                      </div>
                    )}
                    <img
                      src={showOriginalCompare ? prepData.original_preview_b64 : prepData.quantized_preview_b64}
                      alt="前処理プレビュー"
                      onClick={handlePreviewClick}
                      style={{ cursor: pickMode && !showOriginalCompare ? 'crosshair' : 'default' }}
                    />
                  </div>
                  <div className="wizard-stat-strip">
                    <span>
                      実寸: <strong>{prepData.width_mm.toFixed(1)} × {prepData.height_mm.toFixed(1)} mm</strong>
                    </span>
                    <span>
                      有効色数: <strong>{activeLayers.length} 色</strong>
                    </span>
                    <span>
                      ゴミドット自動統合: <strong>{prepData.removed_speckle_count} 個除去（残り {prepData.remaining_tiny_regions}）</strong>
                    </span>
                  </div>

                  {/* Color Layer Grid (Click to exclude / remap Brother thread) */}
                  <div className="wizard-layer-grid">
                    {prepData.layers.map((layer) => {
                      const isExcl = layer.excluded || excludedIds.includes(layer.color_id);
                      const curThreadIdx = threadOverrides[layer.color_id] ?? layer.thread.pec_index;
                      const curThread =
                        threads.find((t) => t.pec_index === curThreadIdx) ?? layer.thread;
                      return (
                        <div
                          key={layer.color_id}
                          className={`color-layer-card ${isExcl ? 'excluded' : ''}`}
                        >
                          <img src={layer.mask_preview_b64} alt="" className="layer-thumb" />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <span
                                style={{
                                  width: 12,
                                  height: 12,
                                  borderRadius: 3,
                                  background: curThread.hex,
                                  border: '1px solid #0003',
                                  flexShrink: 0,
                                }}
                              />
                              <select
                                value={curThreadIdx}
                                onChange={(e) => {
                                  const nextOv = {
                                    ...threadOverrides,
                                    [layer.color_id]: parseInt(e.target.value, 10),
                                  };
                                  setThreadOverrides(nextOv);
                                  runPreprocess({
                                    sessionId: prepData.session_id,
                                    nextThreadOverrides: nextOv,
                                  });
                                }}
                                className="layer-thread-select"
                              >
                                {threads.map((th) => (
                                  <option key={th.pec_index} value={th.pec_index}>
                                    #{th.code} {th.name_ja}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                              {layer.area_mm2.toFixed(1)} mm² ・ 太さ {layer.avg_width_mm.toFixed(1)}mm ・{' '}
                              {layer.is_darkest_outline ? '輪郭候補(最後)' : MODE_LABELS[layer.suggested_stitch]}
                            </div>
                          </div>
                          <button
                            type="button"
                            className={`btn btn-sm ${isExcl ? '' : 'btn-ghost'}`}
                            onClick={() => {
                              const next = isExcl
                                ? excludedIds.filter((id) => id !== layer.color_id)
                                : [...excludedIds, layer.color_id];
                              setExcludedIds(next);
                              runPreprocess({ sessionId: prepData.session_id, nextExcluded: next });
                            }}
                            title={isExcl ? '縫う設定に戻す' : 'この色を縫わない'}
                          >
                            {isExcl ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* Right: Step 1 Tuning Panel */}
            <div className="wizard-card">
              <div className="wizard-card-head">
                <h3 style={{ margin: 0, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Sliders size={15} /> 前処理パラメータ（FM2000D最適化）
                </h3>
              </div>

              <div className="prop-row">
                <label className="prop-label">デザイン名</label>
                <input
                  className="text-input"
                  value={designName}
                  onChange={(e) => setDesignName(e.target.value)}
                />
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>最大仕上がりサイズ（FM2000D枠 100mm）</span>
                  <span className="prop-value">{maxSizeMm} mm</span>
                </label>
                <input
                  type="range"
                  min={30}
                  max={94}
                  step={2}
                  value={maxSizeMm}
                  onChange={(e) => setMaxSizeMm(parseInt(e.target.value, 10))}
                />
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>減色数（2〜20色）</span>
                  <span className="prop-value">{numColors} 色</span>
                </label>
                <input
                  type="range"
                  min={2}
                  max={20}
                  step={1}
                  value={numColors}
                  onChange={(e) => setNumColors(parseInt(e.target.value, 10))}
                />
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>エッジ保持平滑化（3D陰影フラット化）</span>
                  <span className="prop-value">Lv.{bilateralStrength}</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={4}
                  step={1}
                  value={bilateralStrength}
                  onChange={(e) => setBilateralStrength(parseInt(e.target.value, 10))}
                />
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>極小ノイズ自動統合しきい値</span>
                  <span className="prop-value">{minRegionMm2.toFixed(1)} mm²</span>
                </label>
                <input
                  type="range"
                  min={0.5}
                  max={4.0}
                  step={0.1}
                  value={minRegionMm2}
                  onChange={(e) => setMinRegionMm2(parseFloat(e.target.value))}
                />
              </div>

              <label className="prop-row-inline" style={{ fontSize: 12, cursor: 'pointer' }}>
                <span>外周背景を自動透過（目の白ハイライト保護）</span>
                <input
                  type="checkbox"
                  checked={removeBackground}
                  onChange={(e) => setRemoveBackground(e.target.checked)}
                />
              </label>

              <label className="prop-row-inline" style={{ fontSize: 12, cursor: 'pointer' }}>
                <span>余白オートクロップ（キャラを実寸いっぱいに）</span>
                <input
                  type="checkbox"
                  checked={autoCrop}
                  onChange={(e) => setAutoCrop(e.target.checked)}
                />
              </label>

              <label className="prop-row-inline" style={{ fontSize: 12, cursor: 'pointer' }}>
                <span>足元の影・薄いロゴ透かしを自動除去</span>
                <input
                  type="checkbox"
                  checked={removeSoftShadow}
                  onChange={(e) => setRemoveSoftShadow(e.target.checked)}
                />
              </label>

              {prepData && (
                <button
                  type="button"
                  className="btn"
                  disabled={loadingPrep}
                  onClick={() => {
                    setExcludedIds([]);
                    runPreprocess({
                      sessionId: prepData.session_id,
                      nextExcluded: [],
                    });
                  }}
                >
                  <RefreshCw size={14} /> 上記パラメータで再計算する
                </button>
              )}

              <div style={{ marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: '100%', height: 40, fontSize: 13 }}
                  disabled={!prepData || loadingPrep}
                  onClick={() => goToStep(2)}
                >
                  次へ：色レイヤー縫い方設定 <ArrowRight size={15} />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================= STEP 2: StitchPencil-Style Per-Color Stitch Mode ================= */}
        {step === 2 && prepData && (
          <div className="wizard-two-col">
            <div className="wizard-card">
              <div className="wizard-card-head">
                <div>
                  <h2 style={{ margin: 0, fontSize: 15 }}>Step 2：色レイヤーごとの縫い方切替（StitchPencil風）</h2>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    骨格距離変換から「&gt;6mm タタミ / 1.2〜6mm サテン / &lt;1.2mm 三重縫い」を自動判定済み。色単位でいつでも上書きできます。
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {prepData.layers.map((layer) => {
                  const isExcl = layer.excluded || excludedIds.includes(layer.color_id);
                  const curMode: WizardStitchMode = isExcl
                    ? 'skip'
                    : colorModes[layer.color_id] ?? 'auto';
                  const curThreadIdx = threadOverrides[layer.color_id] ?? layer.thread.pec_index;
                  const curThread =
                    threads.find((t) => t.pec_index === curThreadIdx) ?? layer.thread;

                  return (
                    <div
                      key={layer.color_id}
                      className={`step2-layer-row ${curMode === 'skip' ? 'excluded' : ''}`}
                    >
                      <img src={layer.mask_preview_b64} alt="" className="layer-thumb" />
                      <div style={{ flex: 1, minWidth: 140 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13 }}>
                          <span
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: 4,
                              background: curThread.hex,
                              border: '1px solid #0003',
                            }}
                          />
                          <span>#{curThread.code} {curThread.name_ja}</span>
                          {layer.is_darkest_outline && (
                            <span className="tag-badge">輪郭・最後に縫う</span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                          面積 {layer.area_mm2.toFixed(1)}mm² ・ パーツ {layer.region_count}個 ・ 骨格太さ {layer.avg_width_mm.toFixed(1)}mm（自動推奨：{MODE_LABELS[layer.suggested_stitch]}）
                        </div>
                      </div>

                      <div className="mode-seg-group">
                        {(['auto', 'tatami', 'satin', 'triple', 'skip'] as WizardStitchMode[]).map((m) => (
                          <button
                            key={m}
                            type="button"
                            className={`mode-seg-btn ${curMode === m ? 'active' : ''}`}
                            onClick={() => {
                              if (m === 'skip') {
                                if (!excludedIds.includes(layer.color_id)) {
                                  setExcludedIds([...excludedIds, layer.color_id]);
                                }
                                setColorModes((prev) => ({ ...prev, [layer.color_id]: 'skip' }));
                              } else {
                                setExcludedIds((prev) => prev.filter((id) => id !== layer.color_id));
                                setColorModes((prev) => ({ ...prev, [layer.color_id]: m }));
                              }
                            }}
                          >
                            {MODE_LABELS[m]}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: Ink/Stitch Embroidery Quality Parameters */}
            <div className="wizard-card">
              <div className="wizard-card-head">
                <h3 style={{ margin: 0, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Layers size={15} /> Ink/Stitch 品質パラメータ
                </h3>
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>引き縮み補正（Pull Compensation）</span>
                  <span className="prop-value">+{pullCompMm.toFixed(2)} mm</span>
                </label>
                <input
                  type="range"
                  min={0.0}
                  max={0.5}
                  step={0.05}
                  value={pullCompMm}
                  onChange={(e) => setPullCompMm(parseFloat(e.target.value))}
                />
                <small style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  縫い縮みによる隙間を防止（推奨: +0.25mm、Tシャツは +0.35mm）
                </small>
              </div>

              <div className="prop-row">
                <label className="prop-label">下縫い（Underlay：生地ズレ防止）</label>
                <select
                  className="select-input"
                  value={underlayStyle}
                  onChange={(e) => setUnderlayStyle(e.target.value as UnderlayStyle)}
                >
                  <option value="grid">エッジラン＋格子下縫い（標準・最強）</option>
                  <option value="zigzag">エッジラン＋ジグザグ下縫い</option>
                  <option value="edge_only">エッジランのみ（薄地向け）</option>
                  <option value="none">下縫いなし</option>
                </select>
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>タタミ列間隔（密度）</span>
                  <span className="prop-value">{tatamiSpacingMm.toFixed(2)} mm</span>
                </label>
                <input
                  type="range"
                  min={0.3}
                  max={0.65}
                  step={0.02}
                  value={tatamiSpacingMm}
                  onChange={(e) => setTatamiSpacingMm(parseFloat(e.target.value))}
                />
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>サテン列間隔（密度）</span>
                  <span className="prop-value">{satinSpacingMm.toFixed(2)} mm</span>
                </label>
                <input
                  type="range"
                  min={0.28}
                  max={0.6}
                  step={0.02}
                  value={satinSpacingMm}
                  onChange={(e) => setSatinSpacingMm(parseFloat(e.target.value))}
                />
              </div>

              <div className="prop-row">
                <label className="prop-label">
                  <span>サテン自動分割しきい値（Split Satin）</span>
                  <span className="prop-value">{splitSatinMaxMm.toFixed(1)} mm</span>
                </label>
                <input
                  type="range"
                  min={5.0}
                  max={9.0}
                  step={0.5}
                  value={splitSatinMaxMm}
                  onChange={(e) => setSplitSatinMaxMm(parseFloat(e.target.value))}
                />
                <small style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  7.0mm 超の広いサテンを自動分割し、糸の引っかかりを防止します
                </small>
              </div>

              <div className="prop-section" style={{ background: 'var(--accent-indigo-soft)', borderColor: '#c7d6ec', fontSize: 11.5, lineHeight: 1.5 }}>
                <strong>FM2000D 自動適用ガード：</strong>
                <br />・全パーツ始点/終点に <strong>止め縫い（Lock Stitch）</strong> 自動挿入
                <br />・同色パーツは <strong>最近傍法（TSP）</strong> でジャンプ糸最小化
                <br />・0.3mm未満の連続極小針を間引き／12.0mm超長針を自動分割
              </div>

              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, paddingTop: 12 }}>
                <button type="button" className="btn" onClick={() => setStep(1)}>
                  <ArrowLeft size={14} /> 戻る
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1, height: 40, fontSize: 13 }}
                  disabled={loadingStitch}
                  onClick={() => goToStep(3)}
                >
                  {loadingStitch ? (
                    <>
                      <Loader2 size={15} className="spin" /> ステッチ生成中...
                    </>
                  ) : (
                    <>
                      ステッチ生成＆プレビュー <ArrowRight size={15} />
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================= STEP 3: Stitch Preview, Jump Threads & Playback ================= */}
        {step === 3 && (
          <div className="wizard-two-col">
            <div className="wizard-card">
              <div className="wizard-card-head">
                <div>
                  <h2 style={{ margin: 0, fontSize: 15 }}>Step 3：ステッチプレビュー＆縫い順シミュレーション</h2>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                    赤い破線がジャンプ糸（FM2000D でカットする渡り糸）です。再生ボタンで1針目から確認できます。
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${viewMode === 'realistic' ? 'btn-primary' : ''}`}
                    onClick={() => setViewMode('realistic')}
                  >
                    完成イメージ
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${viewMode === 'lines' ? 'btn-primary' : ''}`}
                    onClick={() => setViewMode('lines')}
                  >
                    1本針ライン
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${showJumps ? 'btn-accent' : ''}`}
                    onClick={() => setShowJumps((v) => !v)}
                  >
                    ジャンプ糸 {showJumps ? '表示' : '非表示'}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${showUnderlay ? 'btn-primary' : ''}`}
                    onClick={() => setShowUnderlay((v) => !v)}
                  >
                    下縫い {showUnderlay ? '表示' : '非表示'}
                  </button>
                </div>
              </div>

              {loadingStitch || !stitchData ? (
                <div className="wizard-dropzone">
                  <Loader2 size={34} className="spin" color="var(--accent-indigo)" />
                  <div style={{ marginTop: 10, fontWeight: 700 }}>
                    Shapely＋Ink/Stitch アルゴリズムでステッチを生成中...
                  </div>
                </div>
              ) : (
                <>
                  <div className="wizard-canvas-wrap">
                    <canvas
                      ref={previewCanvasRef}
                      style={{ width: '100%', maxWidth: 500, aspectRatio: '1', borderRadius: 10 }}
                    />
                  </div>

                  {/* Playback Controls */}
                  <div className="wizard-player">
                    <button
                      type="button"
                      className="btn btn-icon btn-primary"
                      onClick={() => {
                        if (isPlaying) setIsPlaying(false);
                        else {
                          if (playIndex === null || playIndex >= stitchData.stitch_stream.length - 1) {
                            setPlayIndex(0);
                          }
                          setIsPlaying(true);
                        }
                      }}
                    >
                      {isPlaying ? <Pause size={15} /> : <Play size={15} />}
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon"
                      onClick={() => {
                        setIsPlaying(false);
                        setPlayIndex((c) => Math.max(0, (c ?? stitchData.stitch_stream.length) - 1));
                      }}
                      title="1針戻る"
                    >
                      <SkipBack size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon"
                      onClick={() => {
                        setIsPlaying(false);
                        setPlayIndex((c) =>
                          Math.min(stitchData.stitch_stream.length, (c ?? 0) + 1)
                        );
                      }}
                      title="1針進む"
                    >
                      <SkipForward size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon"
                      onClick={() => {
                        setIsPlaying(false);
                        setPlayIndex(null);
                      }}
                      title="全体表示"
                    >
                      <RotateCcw size={14} />
                    </button>
                    <select
                      className="select-input"
                      style={{ width: 64 }}
                      value={playSpeed}
                      onChange={(e) => setPlaySpeed(parseInt(e.target.value, 10))}
                    >
                      <option value={5}>5x</option>
                      <option value={25}>25x</option>
                      <option value={60}>60x</option>
                    </select>
                    <input
                      type="range"
                      min={0}
                      max={stitchData.stitch_stream.length}
                      value={playIndex === null ? stitchData.stitch_stream.length : playIndex}
                      onChange={(e) => {
                        setIsPlaying(false);
                        const v = parseInt(e.target.value, 10);
                        setPlayIndex(v >= stitchData.stitch_stream.length ? null : v);
                      }}
                      style={{ flex: 1 }}
                    />
                  </div>
                </>
              )}
            </div>

            {/* Right: Stitch Metrics & Color Sewing Order */}
            <div className="wizard-card">
              <div className="wizard-card-head">
                <h3 style={{ margin: 0, fontSize: 14 }}>FM2000D 縫製サマリー</h3>
              </div>

              {stitchData && (
                <>
                  <div className="metric-grid">
                    <div className="metric-box">
                      <small>総針数</small>
                      <strong>{stitchData.total_stitches.toLocaleString()} 針</strong>
                    </div>
                    <div className="metric-box">
                      <small>色替え回数</small>
                      <strong>{stitchData.color_changes} 回</strong>
                    </div>
                    <div className="metric-box">
                      <small>実寸（幅×高さ）</small>
                      <strong>
                        {stitchData.width_mm.toFixed(1)} × {stitchData.height_mm.toFixed(1)} mm
                      </strong>
                    </div>
                    <div className="metric-box">
                      <small>推定縫い時間</small>
                      <strong>約 {stitchData.estimated_minutes.toFixed(1)} 分</strong>
                    </div>
                    <div className="metric-box">
                      <small>ジャンプ糸</small>
                      <strong>
                        {stitchData.jump_count} 本 ({stitchData.total_jump_distance_mm} mm)
                      </strong>
                    </div>
                    <div className="metric-box">
                      <small>FM2000D 枠内チェック</small>
                      <strong style={{ color: stitchData.within_fm2000d_bounds ? 'var(--accent-emerald)' : 'var(--accent-danger)' }}>
                        {stitchData.within_fm2000d_bounds ? '±49.5mm OK' : '範囲外'}
                      </strong>
                    </div>
                  </div>

                  <div className="prop-section">
                    <div className="prop-section-title">縫う順番（クリックで先頭へジャンプ）</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 240, overflowY: 'auto' }}>
                      {stitchData.color_blocks.map((blk) => (
                        <button
                          key={blk.block_index}
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ justifyContent: 'space-between', height: 30 }}
                          onClick={() => {
                            setIsPlaying(false);
                            setPlayIndex(blk.start_index);
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                              {blk.block_index + 1}.
                            </span>
                            <span
                              style={{
                                width: 12,
                                height: 12,
                                borderRadius: 3,
                                background: blk.thread.hex,
                                border: '1px solid #0003',
                              }}
                            />
                            #{blk.thread.code} {blk.thread.name_ja}
                          </span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                            {blk.stitch_count.toLocaleString()} 針
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, paddingTop: 12 }}>
                <button type="button" className="btn" onClick={() => setStep(2)}>
                  <ArrowLeft size={14} /> 縫い方を調整
                </button>
                <button
                  type="button"
                  className="btn btn-accent"
                  style={{ flex: 1, height: 40, fontSize: 13 }}
                  disabled={!stitchData || loadingStitch}
                  onClick={() => goToStep(4)}
                >
                  検証＆.pes 書き出しへ <ArrowRight size={15} />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================= STEP 4: Readback Auto-Validation, .pes Export & Google Drive ================= */}
        {step === 4 && (
          <div className="wizard-two-col">
            <div className="wizard-card">
              <div className="wizard-card-head">
                <h2 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}>
                  <ShieldCheck size={18} color="var(--accent-emerald)" />
                  Step 4：pyembroidery Readback 自動検証＆.pes 書き出し
                </h2>
              </div>

              {loadingExport || !validationReport ? (
                <div className="wizard-dropzone">
                  <Loader2 size={32} className="spin" color="var(--accent-indigo)" />
                  <div style={{ marginTop: 8, fontWeight: 700 }}>
                    .pes を生成し、pyembroidery で再読み込み検証中...
                  </div>
                </div>
              ) : (
                <>
                  <div
                    className="prop-section"
                    style={{
                      background: validationReport.passed
                        ? 'var(--accent-emerald-soft)'
                        : 'var(--accent-danger-soft)',
                      borderColor: validationReport.passed ? '#b6e0d0' : '#f1b7b7',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14 }}>
                      {validationReport.passed ? (
                        <CheckCircle2 size={18} color="var(--accent-emerald)" />
                      ) : (
                        <AlertTriangle size={18} color="var(--accent-danger)" />
                      )}
                      <span>
                        {validationReport.passed
                          ? 'Brother FM2000D（EMM1801）書き出し前 Readback 検証 合格！'
                          : '検証エラーが検出されました'}
                      </span>
                    </div>

                    <div className="validation-checklist">
                      <div>
                        ✅ 全座標 ±49.5mm 以内：X [{validationReport.min_x_mm}, {validationReport.max_x_mm}]mm / Y [{validationReport.min_y_mm}, {validationReport.max_y_mm}]mm
                      </div>
                      <div>
                        ✅ 最大ステッチ長 12.0mm 以下：実測 <strong>{validationReport.max_stitch_length_mm} mm</strong>
                      </div>
                      <div>
                        ✅ 空ブロック・異常データなし：空ブロック <strong>{validationReport.empty_blocks} 件</strong> / 再読込針数 <strong>{validationReport.readback_stitch_count.toLocaleString()} 針</strong>
                      </div>
                      <div>
                        ✅ ファイルサイズ正常：<strong>{(validationReport.file_size_bytes / 1024).toFixed(1)} KB</strong>
                      </div>
                    </div>

                    {validationReport.errors.length > 0 && (
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--accent-danger)', fontSize: 12 }}>
                        {validationReport.errors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ height: 46, fontSize: 14 }}
                      disabled={!validationReport.passed || !pesBlob}
                      onClick={handleDownloadPes}
                    >
                      <Download size={17} /> Brother FM2000D 用 .pes をダウンロード（{designName}.pes）
                    </button>

                    <button
                      type="button"
                      className="btn btn-accent"
                      style={{ height: 44, fontSize: 13.5 }}
                      disabled={!validationReport.passed || savingDrive || !driveState.available}
                      onClick={handleSaveDrive}
                    >
                      {savingDrive ? (
                        <>
                          <Loader2 size={16} className="spin" /> Google Drive に保存中...
                        </>
                      ) : (
                        <>
                          <Cloud size={16} /> Google Drive「{driveState.folder_name}」へ保存（スマホ・PC共有）
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      className="btn"
                      style={{ height: 40, fontSize: 13 }}
                      disabled={!validationReport.passed || !pesBlob}
                      onClick={async () => {
                        if (!pesBlob) return;
                        const file = new File([pesBlob], `${designName.trim() || 'FM2000D_Design'}.pes`, {
                          type: 'application/octet-stream',
                        });
                        if (navigator.canShare && navigator.canShare({ files: [file] })) {
                          try {
                            await navigator.share({
                              title: file.name,
                              text: 'Brother FM2000D 用 刺繍データ (.pes)',
                              files: [file],
                            });
                            onShowToast('共有シートから保存しました');
                            return;
                          } catch {
                            // User cancelled share sheet
                            return;
                          }
                        }
                        handleDownloadPes();
                      }}
                    >
                      <FolderOpen size={15} /> スマホ共有シート / Google Drive アプリへ送る
                    </button>

                    {lastSavedDrive && (
                      <div
                        className="prop-section"
                        style={{ background: '#eff6ff', borderColor: '#bfdbfe', fontSize: 12, overflowWrap: 'anywhere' }}
                      >
                        <div>
                          Google Drive フォルダ「<strong>{lastSavedDrive.folder_name}</strong>」に保存しました：
                          <strong>{lastSavedDrive.pes_file.name}</strong>
                        </div>
                        {lastSavedDrive.pes_file.web_view_link && (
                          <a
                            href={lastSavedDrive.pes_file.web_view_link}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: 'var(--accent-indigo)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            Google Drive で開く <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, paddingTop: 12 }}>
                <button type="button" className="btn" onClick={() => setStep(3)}>
                  <ArrowLeft size={14} /> プレビューに戻る
                </button>
                <button type="button" className="btn" onClick={() => setStep(1)}>
                  別の画像を変換する
                </button>
              </div>
            </div>

            {/* Right: Google Drive Cloud Library */}
            <div className="wizard-card">
              <div className="wizard-card-head">
                <h3 style={{ margin: 0, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Cloud size={15} color="var(--accent-indigo)" /> Google Drive 保存領域（{driveState.folder_name}）
                </h3>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => listGoogleDriveFiles().then(setDriveState).catch(() => {})}
                >
                  <RefreshCw size={12} /> 更新
                </button>
              </div>

              {driveState.message && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.6,
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {driveState.message}
                </div>
              )}

              {driveState.available && driveState.files.length === 0 && !driveState.message ? (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  まだ保存された `.pes` ファイルはありません。左の「Google Drive へ保存」を押すと、専用フォルダ <strong>{driveState.folder_name}</strong> が作成され、スマホからもPCからもすぐ取り出せます。
                </div>
              ) : driveState.files.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 340, overflowY: 'auto' }}>
                  {driveState.files.map((f) => (
                    <div
                      key={f.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--bg-surface)',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {f.name}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {f.modified_time ? f.modified_time.slice(0, 16).replace('T', ' ') : ''}
                        </div>
                      </div>
                      {f.web_view_link && (
                        <a
                          href={f.web_view_link}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-sm"
                          style={{ textDecoration: 'none' }}
                        >
                          開く <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
