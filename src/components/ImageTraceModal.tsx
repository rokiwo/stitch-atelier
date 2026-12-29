import React, { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Layers, Sparkles, Upload, X } from 'lucide-react';
import { BROTHER_THREADS, getThreadByIndex } from '../data/brotherThreads';
import {
  traceImageDataToEmbroidery,
  type ImageTraceOptions,
  type ImageTraceResult,
} from '../engine/imageTrace';
import { compilePattern } from '../engine/stitchOptimizer';
import type {
  BackdropImage,
  EmbroideryObject,
  FabricPreset,
  HoopPreset,
} from '../types/embroidery';

interface ImageTraceModalProps {
  open: boolean;
  onClose: () => void;
  fabric: FabricPreset;
  hoop: HoopPreset;
  onApplyObjects: (
    objects: EmbroideryObject[],
    backdrop: BackdropImage | null,
    replaceExisting: boolean
  ) => void;
}

const DEFAULT_OPTIONS: ImageTraceOptions = {
  targetWidthMm: 86,
  maxColors: 8,
  removeOuterBackground: true,
  autoCrop: true,
  removeSoftShadow: true,
  flatten3D: true,
  bgTolerance: 18,
  defringeStrength: 1,
  minRegionMm2: 1.5,
  protectDetails: true,
  smoothness: 1,
  snapToBrotherThreads: true,
  addAutoOutlines: false,
  outlineWidthMm: 1.5,
  mode: 'illustration',
  crossSizeMm: 2.5,
};

export const ImageTraceModal: React.FC<ImageTraceModalProps> = ({
  open,
  onClose,
  fabric,
  hoop,
  onApplyObjects,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const quantCanvasRef = useRef<HTMLCanvasElement>(null);
  const stitchCanvasRef = useRef<HTMLCanvasElement>(null);

  const [sourceDataUrl, setSourceDataUrl] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState<string>('');
  const [sourceImgData, setSourceImgData] = useState<ImageData | null>(null);
  const [options, setOptions] = useState<ImageTraceOptions>({
    ...DEFAULT_OPTIONS,
    targetWidthMm: Math.min(86, Math.round(Math.min(hoop.widthMm, hoop.heightMm) * 0.86)),
  });
  const [disabledLabels, setDisabledLabels] = useState<Set<number>>(new Set());
  const [threadOverrides, setThreadOverrides] = useState<Map<number, number>>(new Map());
  const [keepBackdrop, setKeepBackdrop] = useState(true);
  const [replaceExisting, setReplaceExisting] = useState(true);
  const [traceResult, setTraceResult] = useState<ImageTraceResult | null>(null);
  const [previewStitchCount, setPreviewStitchCount] = useState(0);

  const loadImageFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      setSourceDataUrl(url);
      setSourceName(file.name);
      setDisabledLabels(new Set());
      setThreadOverrides(new Map());

      const img = new Image();
      img.onload = () => {
        // High-resolution working bitmap (max 340px) so cropped characters stay crisp & detailed!
        const maxSide = 340;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(24, Math.round(img.width * scale));
        const h = Math.max(24, Math.round(img.height * scale));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        setSourceImgData(ctx.getImageData(0, 0, w, h));
      };
      img.src = url;
    };
    reader.readAsDataURL(file);
  };

  const loadDemoIllustration = () => {
    const w = 240;
    const h = 240;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    const drawCircle = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      fill: string,
      stroke?: string,
      lw = 0
    ) => {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke && lw > 0) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
    };

    drawCircle(58, 62, 31, 31, '#C89262', '#2E1A0C', 6);
    drawCircle(182, 62, 31, 31, '#C89262', '#2E1A0C', 6);
    drawCircle(58, 62, 16, 16, '#F6B2BE');
    drawCircle(182, 62, 16, 16, '#F6B2BE');
    drawCircle(120, 130, 84, 79, '#C89262', '#2E1A0C', 7);
    drawCircle(120, 156, 36, 26, '#F6E8CA');
    drawCircle(86, 113, 13, 14, '#0F0F0F');
    drawCircle(154, 113, 13, 14, '#0F0F0F');
    drawCircle(82, 108, 5, 5, '#FFFFFF');
    drawCircle(150, 108, 5, 5, '#FFFFFF');
    drawCircle(62, 144, 14, 10, '#F69EB6');
    drawCircle(178, 144, 14, 10, '#F69EB6');
    drawCircle(120, 146, 12, 8, '#2E1A0C');

    setSourceDataUrl(c.toDataURL('image/png'));
    setSourceName('デモイラスト_クマさん.png');
    setDisabledLabels(new Set());
    setThreadOverrides(new Map());
    setSourceImgData(ctx.getImageData(0, 0, w, h));
  };

  // Run trace pipeline whenever image or tuning options change
  useEffect(() => {
    if (!open || !sourceImgData) return;
    const timer = window.setTimeout(() => {
      const res = traceImageDataToEmbroidery(
        sourceImgData,
        options,
        fabric,
        disabledLabels,
        threadOverrides
      );
      setTraceResult(res);

      // Draw quantized preview
      const qCanvas = quantCanvasRef.current;
      if (qCanvas) {
        qCanvas.width = res.quantizedImageData.width;
        qCanvas.height = res.quantizedImageData.height;
        const qCtx = qCanvas.getContext('2d');
        qCtx?.putImageData(res.quantizedImageData, 0, 0);
      }

      // Compile & render realistic stitch preview
      const compiled = compilePattern(res.objects, hoop);
      setPreviewStitchCount(compiled.stats.totalStitches);

      const sCanvas = stitchCanvasRef.current;
      if (sCanvas) {
        const cw = 340;
        const ch = 280;
        sCanvas.width = cw;
        sCanvas.height = ch;
        const ctx = sCanvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = fabric.canvasBg;
          ctx.fillRect(0, 0, cw, ch);
          const pad = 16;
          const bw = Math.max(1, res.widthMm);
          const bh = Math.max(1, res.heightMm);
          const scale = Math.min((cw - pad * 2) / bw, (ch - pad * 2) / bh);
          const ox = cw * 0.5;
          const oy = ch * 0.5;

          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          let prev: { x: number; y: number } | null = null;
          for (const st of compiled.stitches) {
            const px = ox + st.x * scale;
            const py = oy + st.y * scale;
            if (st.command === 'stitch') {
              if (prev) {
                const th = getThreadByIndex(st.threadIndex);
                ctx.strokeStyle = th.hex;
                ctx.lineWidth = Math.max(1.1, scale * 0.43);
                ctx.beginPath();
                ctx.moveTo(prev.x, prev.y);
                ctx.lineTo(px, py);
                ctx.stroke();
              }
              prev = { x: px, y: py };
            } else {
              prev = null;
            }
          }
        }
      }
    }, 70);

    return () => window.clearTimeout(timer);
  }, [open, sourceImgData, options, fabric, hoop, disabledLabels, threadOverrides]);

  if (!open) return null;

  const togglePaletteLabel = (label: number) => {
    setDisabledLabels((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  const changePaletteThread = (label: number, nextThreadIndex: number) => {
    setThreadOverrides((prev) => {
      const next = new Map(prev);
      next.set(label, nextThreadIndex);
      return next;
    });
  };

  // Crop the backdrop image to the exact same cropBox so manual touch-up aligns pixel-for-pixel!
  const buildAlignedBackdrop = (): BackdropImage | null => {
    if (!keepBackdrop || !sourceDataUrl || !traceResult || !sourceImgData) return null;
    const { cropBox, widthMm, heightMm } = traceResult;
    const c = document.createElement('canvas');
    c.width = cropBox.w;
    c.height = cropBox.h;
    const ctx = c.getContext('2d');
    if (ctx) {
      const srcC = document.createElement('canvas');
      srcC.width = sourceImgData.width;
      srcC.height = sourceImgData.height;
      srcC.getContext('2d')?.putImageData(sourceImgData, 0, 0);
      ctx.drawImage(srcC, cropBox.x, cropBox.y, cropBox.w, cropBox.h, 0, 0, cropBox.w, cropBox.h);
      return {
        dataUrl: c.toDataURL('image/png'),
        name: sourceName,
        x: 0,
        y: 0,
        widthMm,
        heightMm,
        opacity: 0.38,
        visible: true,
      };
    }
    return {
      dataUrl: sourceDataUrl,
      name: sourceName,
      x: 0,
      y: 0,
      widthMm,
      heightMm,
      opacity: 0.38,
      visible: true,
    };
  };

  const handleApply = () => {
    if (!traceResult) return;
    onApplyObjects(traceResult.objects, buildAlignedBackdrop(), replaceExisting);
    onClose();
  };

  const handleBackdropOnly = () => {
    if (!sourceDataUrl || !sourceImgData) return;
    const ratio = sourceImgData.height / Math.max(1, sourceImgData.width);
    const maxDim = options.targetWidthMm;
    const wMm = ratio >= 1 ? maxDim / ratio : maxDim;
    const hMm = ratio >= 1 ? maxDim : maxDim * ratio;
    onApplyObjects(
      [],
      {
        dataUrl: sourceDataUrl,
        name: sourceName,
        x: 0,
        y: 0,
        widthMm: wMm,
        heightMm: hMm,
        opacity: 0.45,
        visible: true,
      },
      false
    );
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">
            <Sparkles size={17} color="var(--accent-terracotta)" /> 高精度・画像自動トレーススタジオ
          </h2>
          <button type="button" className="icon-mini-btn" onClick={onClose} aria-label="閉じる">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) loadImageFile(f);
            }}
          />

          {!sourceImgData ? (
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) loadImageFile(f);
              }}
              style={{
                border: '2px dashed var(--border-strong)',
                borderRadius: 'var(--radius-md)',
                padding: '48px 24px',
                textAlign: 'center',
                cursor: 'pointer',
                background: 'var(--bg-elevated)',
              }}
            >
              <Upload size={36} color="var(--accent-indigo)" style={{ marginBottom: 10 }} />
              <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                イラスト・3Dキャラ・ロゴ・写真を選択またはドロップ（PNG / JPG / WebP）
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  maxWidth: 540,
                  margin: '0 auto',
                  lineHeight: 1.6,
                }}
              >
                余白オートクロップ・3D陰影の自動フラット塗り化・足元影除去・外周限定背景抜き（目の中の白ハイライト保護）・
                Brother糸への自動振り分けで、複雑なイラストも高品質な刺繍データへ自動変換します。
              </div>
              <div style={{ marginTop: 18 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={(e) => {
                    e.stopPropagation();
                    loadDemoIllustration();
                  }}
                >
                  <Sparkles size={14} /> デモ用クマさんイラストで即トレースを試す
                </button>
              </div>
            </div>
          ) : (
            <div className="trace-grid">
              {/* Left Previews */}
              <div className="trace-preview-pane">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 700 }}>
                    {sourceName}{' '}
                    {traceResult && (
                      <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 500, color: 'var(--text-muted)' }}>
                        ({traceResult.widthMm.toFixed(1)} × {traceResult.heightMm.toFixed(1)} mm)
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImageIcon size={13} /> 別の画像を選ぶ
                  </button>
                </div>

                <div className="trace-canvases">
                  <div className="trace-canvas-box">
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      1. オートクロップ・フラット化・背景抜き
                    </span>
                    <canvas ref={quantCanvasRef} />
                  </div>
                  <div className="trace-canvas-box">
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      2. 実機ステッチ変換プレビュー（約 {previewStitchCount.toLocaleString()} 針）
                    </span>
                    <canvas ref={stitchCanvasRef} />
                  </div>
                </div>

                {/* Extracted Palette with per-color Brother thread remapping & merging */}
                {traceResult && (
                  <div className="prop-section">
                    <div className="prop-section-title">
                      <span>抽出された色（糸変更で同色自動統合 / チェックで除外）</span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>
                        {traceResult.objects.length} パーツ
                      </span>
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
                        gap: 6,
                        maxHeight: 150,
                        overflowY: 'auto',
                      }}
                    >
                      {traceResult.palette.map((p) => {
                        const th = getThreadByIndex(p.threadIndex);
                        return (
                          <div
                            key={p.label}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                              padding: '4px 6px',
                              borderRadius: 6,
                              border: '1px solid var(--border-subtle)',
                              background: 'var(--bg-surface)',
                              opacity: p.enabled ? 1 : 0.4,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={p.enabled}
                              onChange={() => togglePaletteLabel(p.label)}
                              title="この色を含める/除外"
                            />
                            <span
                              style={{
                                width: 14,
                                height: 14,
                                borderRadius: 3,
                                background: th.hex,
                                border: '1px solid #0003',
                                flexShrink: 0,
                              }}
                            />
                            <select
                              value={p.threadIndex}
                              onChange={(e) =>
                                changePaletteThread(p.label, parseInt(e.target.value, 10))
                              }
                              style={{
                                flex: 1,
                                minWidth: 0,
                                border: 'none',
                                background: 'transparent',
                                fontSize: 11,
                                fontWeight: 600,
                                color: 'var(--text-primary)',
                                cursor: 'pointer',
                              }}
                              title="同じBrother糸を選ぶと自動で1つの面に統合されます"
                            >
                              {BROTHER_THREADS.slice(0, 63).map((opt) => (
                                <option key={opt.pecIndex} value={opt.pecIndex}>
                                  #{opt.code} {opt.nameJa}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Right Tuning Controls */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="prop-section">
                  <div className="prop-section-title">変換モード・サイズ</div>
                  <select
                    className="select-input"
                    value={options.mode}
                    onChange={(e) =>
                      setOptions((o) => ({
                        ...o,
                        mode: e.target.value as ImageTraceOptions['mode'],
                      }))
                    }
                  >
                    <option value="illustration">イラスト・3Dキャラ（タタミ＋目マイクロサテン）</option>
                    <option value="line_art">線画・スタンプ（濃い線のみ三重縫い/サテン化）</option>
                    <option value="cross_stitch">クロスステッチ変換</option>
                  </select>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>仕上がり最大サイズ（長辺）</span>
                      <span className="prop-value">{options.targetWidthMm} mm</span>
                    </label>
                    <input
                      type="range"
                      min={25}
                      max={Math.max(96, Math.min(hoop.widthMm, hoop.heightMm) - 4)}
                      step={2}
                      value={options.targetWidthMm}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, targetWidthMm: parseInt(e.target.value, 10) }))
                      }
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>抽出色数</span>
                      <span className="prop-value">{options.maxColors} 色</span>
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={14}
                      step={1}
                      value={options.maxColors}
                      onChange={(e) => {
                        setDisabledLabels(new Set());
                        setThreadOverrides(new Map());
                        setOptions((o) => ({ ...o, maxColors: parseInt(e.target.value, 10) }));
                      }}
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>アンチエイリアス除去</span>
                      <span className="prop-value">{options.defringeStrength} 回</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={1}
                      value={options.defringeStrength}
                      onChange={(e) =>
                        setOptions((o) => ({
                          ...o,
                          defringeStrength: parseInt(e.target.value, 10),
                        }))
                      }
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>ノイズ除去しきい値</span>
                      <span className="prop-value">{options.minRegionMm2.toFixed(1)} mm²</span>
                    </label>
                    <input
                      type="range"
                      min={0.5}
                      max={8.0}
                      step={0.3}
                      value={options.minRegionMm2}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, minRegionMm2: parseFloat(e.target.value) }))
                      }
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>輪郭のなめらかさ</span>
                      <span className="prop-value">Lv.{options.smoothness}</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={1}
                      value={options.smoothness}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, smoothness: parseInt(e.target.value, 10) }))
                      }
                    />
                  </div>
                </div>

                <div className="prop-section">
                  <div className="prop-section-title">3D絵・背景・目ディテール最適化</div>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>余白オートクロップ（キャラを実寸いっぱいに）</span>
                    <input
                      type="checkbox"
                      checked={options.autoCrop}
                      onChange={(e) => setOptions((o) => ({ ...o, autoCrop: e.target.checked }))}
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>3D陰影・グラデーションを自動でフラット塗り化</span>
                    <input
                      type="checkbox"
                      checked={options.flatten3D}
                      onChange={(e) => setOptions((o) => ({ ...o, flatten3D: e.target.checked }))}
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>外周の背景だけ透過（目の白ハイライトは残す）</span>
                    <input
                      type="checkbox"
                      checked={options.removeOuterBackground}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, removeOuterBackground: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>足元の影・薄いロゴ透かしを自動除去</span>
                    <input
                      type="checkbox"
                      checked={options.removeSoftShadow}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, removeSoftShadow: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>目・ハイライト高コントラスト保護</span>
                    <input
                      type="checkbox"
                      checked={options.protectDetails}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, protectDetails: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>主パーツに黒い輪郭サテンを自動追加</span>
                    <input
                      type="checkbox"
                      checked={options.addAutoOutlines}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, addAutoOutlines: e.target.checked }))
                      }
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>位置合わせ済み元画像を下絵レイヤーに残す</span>
                    <input
                      type="checkbox"
                      checked={keepBackdrop}
                      onChange={(e) => setKeepBackdrop(e.target.checked)}
                    />
                  </label>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>現在のキャンバスを置き換える</span>
                    <input
                      type="checkbox"
                      checked={replaceExisting}
                      onChange={(e) => setReplaceExisting(e.target.checked)}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {sourceImgData && (
            <button
              type="button"
              className="btn"
              onClick={handleBackdropOnly}
              style={{ marginRight: 'auto' }}
            >
              <Layers size={14} /> トレースせず「下絵」としてだけ配置（手動なぞり用）
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!traceResult || traceResult.objects.length === 0}
            onClick={handleApply}
          >
            <Sparkles size={14} /> 刺繍データとして取り込む
          </button>
        </div>
      </div>
    </div>
  );
};
