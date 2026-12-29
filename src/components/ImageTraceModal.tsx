import React, { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Layers, Sparkles, Upload, X } from 'lucide-react';
import { getThreadByIndex } from '../data/brotherThreads';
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
  targetWidthMm: 76,
  maxColors: 6,
  removeOuterBackground: true,
  bgTolerance: 28,
  defringeStrength: 1,
  minRegionMm2: 1.6,
  protectDetails: true,
  smoothness: 1,
  snapToBrotherThreads: true,
  addAutoOutlines: false,
  outlineWidthMm: 1.6,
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
    targetWidthMm: Math.min(78, Math.round(hoop.widthMm * 0.78)),
  });
  const [disabledLabels, setDisabledLabels] = useState<Set<number>>(new Set());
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

      const img = new Image();
      img.onload = () => {
        // Resize working bitmap to max 220px for sharp edges + instant real-time tuning
        const maxSide = 220;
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
    const w = 200;
    const h = 200;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return;

    // White outer background (will be cleanly flood-removed while keeping eye highlights!)
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    // Ears
    const drawCircle = (cx: number, cy: number, rx: number, ry: number, fill: string, stroke?: string, lw = 0) => {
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

    drawCircle(48, 52, 26, 26, '#C89262', '#2E1A0C', 5);
    drawCircle(152, 52, 26, 26, '#C89262', '#2E1A0C', 5);
    drawCircle(48, 52, 13, 13, '#F6B2BE');
    drawCircle(152, 52, 13, 13, '#F6B2BE');

    // Head
    drawCircle(100, 108, 70, 66, '#C89262', '#2E1A0C', 6);
    // Snout
    drawCircle(100, 130, 30, 22, '#F6E8CA');
    // Eyes (black) + White catchlights inside eyes!
    drawCircle(72, 94, 11, 12, '#0F0F0F');
    drawCircle(128, 94, 11, 12, '#0F0F0F');
    drawCircle(68, 90, 4, 4, '#FFFFFF');
    drawCircle(124, 90, 4, 4, '#FFFFFF');
    // Cheeks
    drawCircle(52, 120, 12, 8, '#F69EB6');
    drawCircle(148, 120, 12, 8, '#F69EB6');
    // Nose
    drawCircle(100, 122, 10, 7, '#2E1A0C');

    setSourceDataUrl(c.toDataURL('image/png'));
    setSourceName('デモイラスト_クマさん.png');
    setDisabledLabels(new Set());
    setSourceImgData(ctx.getImageData(0, 0, w, h));
  };

  // Run trace pipeline whenever image or tuning options change
  useEffect(() => {
    if (!open || !sourceImgData) return;
    const timer = window.setTimeout(() => {
      const res = traceImageDataToEmbroidery(sourceImgData, options, fabric, disabledLabels);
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
        const cw = 320;
        const ch = 260;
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
                ctx.lineWidth = Math.max(1, scale * 0.34);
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
    }, 60);

    return () => window.clearTimeout(timer);
  }, [open, sourceImgData, options, fabric, hoop, disabledLabels]);

  if (!open) return null;

  const togglePaletteLabel = (label: number) => {
    setDisabledLabels((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  const handleApply = () => {
    if (!traceResult) return;
    const backdropObj: BackdropImage | null =
      keepBackdrop && sourceDataUrl
        ? {
            dataUrl: sourceDataUrl,
            name: sourceName,
            x: 0,
            y: 0,
            widthMm: traceResult.widthMm,
            heightMm: traceResult.heightMm,
            opacity: 0.35,
            visible: true,
          }
        : null;
    onApplyObjects(traceResult.objects, backdropObj, replaceExisting);
    onClose();
  };

  const handleBackdropOnly = () => {
    if (!sourceDataUrl || !sourceImgData) return;
    const ratio = sourceImgData.height / Math.max(1, sourceImgData.width);
    onApplyObjects(
      [],
      {
        dataUrl: sourceDataUrl,
        name: sourceName,
        x: 0,
        y: 0,
        widthMm: options.targetWidthMm,
        heightMm: options.targetWidthMm * ratio,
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
                イラスト・ロゴ・写真を選択またはドロップ（PNG / JPG / WebP）
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 520, margin: '0 auto', lineHeight: 1.6 }}>
                アンチエイリアス除去・外周フラッド背景抜き（目の中の白ハイライトを自動保護！）・
                サイズに応じたタタミ／マイクロサテン自動振り分けで、実機で綺麗に縫えるデータに変換します。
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
                  <span style={{ fontSize: 12, fontWeight: 700 }}>{sourceName}</span>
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
                      1. 減色・背景抜き・デフリンジ結果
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

                {/* Extracted Palette Toggle */}
                {traceResult && (
                  <div className="prop-section">
                    <div className="prop-section-title">
                      <span>抽出されたBrother糸色（クリックで除外/復活）</span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>
                        {traceResult.objects.length} パーツ生成
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {traceResult.palette.map((p) => {
                        const th = getThreadByIndex(p.threadIndex);
                        return (
                          <button
                            key={p.label}
                            type="button"
                            className="btn btn-sm"
                            onClick={() => togglePaletteLabel(p.label)}
                            style={{
                              opacity: p.enabled ? 1 : 0.35,
                              textDecoration: p.enabled ? 'none' : 'line-through',
                            }}
                          >
                            <span
                              style={{
                                width: 12,
                                height: 12,
                                borderRadius: 3,
                                background: th.hex,
                                border: '1px solid #0003',
                              }}
                            />
                            #{th.code} {th.nameJa}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Right Tuning Controls */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="prop-section">
                  <div className="prop-section-title">変換モード</div>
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
                    <option value="illustration">イラスト・ロゴ（タタミ＋目マイクロサテン自動判別）</option>
                    <option value="line_art">線画・スタンプ（濃い線のみ三重縫い/サテン化）</option>
                    <option value="cross_stitch">クロスステッチ変換</option>
                  </select>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>仕上がり横幅</span>
                      <span className="prop-value">{options.targetWidthMm} mm</span>
                    </label>
                    <input
                      type="range"
                      min={25}
                      max={Math.max(95, hoop.widthMm - 4)}
                      step={2}
                      value={options.targetWidthMm}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, targetWidthMm: parseInt(e.target.value, 10) }))
                      }
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>使用色数（減色）</span>
                      <span className="prop-value">{options.maxColors} 色</span>
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={12}
                      step={1}
                      value={options.maxColors}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, maxColors: parseInt(e.target.value, 10) }))
                      }
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>アンチエイリアス除去（輪郭ゴミ防止）</span>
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
                  <div className="prop-section-title">目・輪郭の保護設定</div>
                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>外周の背景だけ自動透過（目の白は残す）</span>
                    <input
                      type="checkbox"
                      checked={options.removeOuterBackground}
                      onChange={(e) =>
                        setOptions((o) => ({ ...o, removeOuterBackground: e.target.checked }))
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
                    <span>元画像を下絵レイヤーとして残す</span>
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
            <button type="button" className="btn" onClick={handleBackdropOnly} style={{ marginRight: 'auto' }}>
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
