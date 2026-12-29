import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  Printer,
  ShieldCheck,
  Smartphone,
  Type,
  Wrench,
  X,
} from 'lucide-react';
import { getThreadByIndex } from '../data/brotherThreads';
import { encodeDST, encodePEC, encodePES } from '../engine/pesFormat';
import { openProductionWorksheet } from '../engine/worksheet';
import type {
  CompiledPattern,
  DiagnosticIssue,
  FabricPreset,
  HoopPreset,
} from '../types/embroidery';

function triggerDownload(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------------- Export Modal ---------------- */
interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  pattern: CompiledPattern;
  designName: string;
  hoop: HoopPreset;
  fabric: FabricPreset;
  onExported: (msg: string) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  onClose,
  pattern,
  designName,
  hoop,
  fabric,
  onExported,
}) => {
  if (!open) return null;

  const safeFileBase = designName.trim().replace(/[\\/:*?"<>|]/g, '_') || 'stitch_design';
  const hasErrors = pattern.issues.some((i) => i.severity === 'error');

  const handleDownload = (format: 'pes' | 'pec' | 'dst') => {
    const bytes =
      format === 'pes'
        ? encodePES(pattern, safeFileBase)
        : format === 'pec'
        ? encodePEC(pattern, safeFileBase)
        : encodeDST(pattern, safeFileBase);
    triggerDownload(bytes, `${safeFileBase}.${format}`);
    onExported(`${safeFileBase}.${format} を書き出しました（${pattern.stats.totalStitches.toLocaleString()}針）`);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">
            <Download size={17} color="var(--accent-indigo)" /> Brother 刺繍データ書き出し
          </h2>
          <button type="button" className="icon-mini-btn" onClick={onClose} aria-label="閉じる">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {hasErrors && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent-danger-soft)',
                border: '1px solid #f1b7b7',
                color: 'var(--accent-danger)',
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              <strong>書き出し前の警告があります：</strong>
              フープはみ出しまたは過密エリアが検出されています。品質チェックから自動修正することをおすすめします。
            </div>
          )}

          <div className="prop-section">
            <div className="prop-section-title">デザインサマリー</div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, 1fr)',
                gap: 8,
                fontSize: 12,
              }}
            >
              <div>
                サイズ：
                <strong style={{ fontFamily: 'var(--font-mono)' }}>
                  {pattern.bounds.width.toFixed(1)} × {pattern.bounds.height.toFixed(1)} mm
                </strong>
              </div>
              <div>
                総針数：
                <strong style={{ fontFamily: 'var(--font-mono)' }}>
                  {pattern.stats.totalStitches.toLocaleString()} 針
                </strong>
              </div>
              <div>
                糸色数：<strong>{pattern.colorBlocks.length} 色</strong>
              </div>
              <div>
                推定縫製時間：
                <strong>約 {Math.max(1, Math.round(pattern.stats.estimatedMinutes))} 分</strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ height: 42, fontSize: 13 }}
              disabled={pattern.stats.totalStitches === 0}
              onClick={() => handleDownload('pes')}
            >
              <Download size={16} /> Brother PES 形式で書き出す（.pes・推奨 / サムネイル付）
            </button>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                className="btn"
                style={{ height: 36 }}
                disabled={pattern.stats.totalStitches === 0}
                onClick={() => handleDownload('pec')}
              >
                <FileText size={14} /> Brother PEC (.pec)
              </button>
              <button
                type="button"
                className="btn"
                style={{ height: 36 }}
                disabled={pattern.stats.totalStitches === 0}
                onClick={() => handleDownload('dst')}
              >
                <FileText size={14} /> 業務用汎用 DST (.dst)
              </button>
            </div>
            <button
              type="button"
              className="btn"
              style={{ height: 36 }}
              disabled={pattern.stats.totalStitches === 0}
              onClick={() => openProductionWorksheet(pattern, designName, hoop, fabric.name)}
            >
              <Printer size={14} /> 実寸100% 生産ワークシートを印刷 / PDF保存
            </button>
          </div>

          <div className="prop-section">
            <div className="prop-section-title">縫う順番＆用意するBrother糸</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 160, overflowY: 'auto' }}>
              {pattern.colorBlocks.map((blk, i) => {
                const th = getThreadByIndex(blk.threadIndex);
                return (
                  <div
                    key={blk.blockIndex}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}
                  >
                    <span style={{ fontFamily: 'var(--font-mono)', width: 20, color: 'var(--text-muted)' }}>
                      {i + 1}.
                    </span>
                    <span
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: 4,
                        background: th.hex,
                        border: '1px solid #0003',
                      }}
                    />
                    <span style={{ fontWeight: 600 }}>
                      #{th.code} {th.nameJa}
                    </span>
                    <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)' }}>
                      {blk.stitchCount.toLocaleString()} 針
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};

/* ---------------- Pre-Flight Diagnostics Modal ---------------- */
interface DiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
  pattern: CompiledPattern;
  onRunFix: (action: NonNullable<DiagnosticIssue['fixAction']>) => void;
}

export const DiagnosticsModal: React.FC<DiagnosticsModalProps> = ({
  open,
  onClose,
  pattern,
  onRunFix,
}) => {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">
            <ShieldCheck size={17} color="var(--accent-emerald)" /> 実機セーフティ品質診断
          </h2>
          <button type="button" className="icon-mini-btn" onClick={onClose} aria-label="閉じる">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {pattern.issues.map((issue) => (
            <div
              key={issue.id}
              className="prop-section"
              style={{
                borderColor:
                  issue.severity === 'error'
                    ? '#f1b7b7'
                    : issue.severity === 'warning'
                    ? '#f0d399'
                    : '#b6e0d0',
                background:
                  issue.severity === 'error'
                    ? 'var(--accent-danger-soft)'
                    : issue.severity === 'warning'
                    ? '#fefaf0'
                    : 'var(--accent-emerald-soft)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13 }}>
                {issue.severity === 'info' ? (
                  <CheckCircle2 size={16} color="var(--accent-emerald)" />
                ) : (
                  <AlertTriangle
                    size={16}
                    color={issue.severity === 'error' ? 'var(--accent-danger)' : '#96630c'}
                  />
                )}
                <span>{issue.title}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                {issue.detail}
              </div>
              {issue.fixAction && (
                <div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onRunFix(issue.fixAction!)}
                  >
                    <Wrench size={12} /> ワンクリック自動修正を実行
                  </button>
                </div>
              )}
            </div>
          ))}

          <div className="prop-section">
            <div className="prop-section-title">詳細メトリクス</div>
            <div style={{ fontSize: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <div>最大針密度: <strong>{pattern.stats.maxDensityPerMm2} 針/mm²</strong></div>
              <div>ジャンプ移動: <strong>{pattern.stats.jumpCount} 回</strong></div>
              <div>糸切り推定: <strong>{pattern.stats.trimCount} 回</strong></div>
              <div>使用糸長: <strong>約 {pattern.stats.threadLengthMeters.toFixed(1)} m</strong></div>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            確認しました
          </button>
        </div>
      </div>
    </div>
  );
};

/* ---------------- Text Digitizer Modal ---------------- */
interface TextModalProps {
  open: boolean;
  onClose: () => void;
  defaultThreadIndex: number;
  onSubmit: (opts: {
    text: string;
    fontFamily: string;
    fontWeight: 'normal' | 'bold';
    heightMm: number;
    arcCurve: number;
    threadIndex: number;
    stitchMode: 'satin_fill' | 'tatami';
  }) => void;
}

export const TextModal: React.FC<TextModalProps> = ({
  open,
  onClose,
  defaultThreadIndex,
  onSubmit,
}) => {
  const [text, setText] = useState('Atelier');
  const [fontFamily, setFontFamily] = useState('"Noto Sans JP", sans-serif');
  const [fontWeight, setFontWeight] = useState<'normal' | 'bold'>('bold');
  const [heightMm, setHeightMm] = useState(14);
  const [arcCurve, setArcCurve] = useState(0);
  const [stitchMode, setStitchMode] = useState<'satin_fill' | 'tatami'>('satin_fill');

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">
            <Type size={17} color="var(--accent-indigo)" /> 文字刺繍デジタイズ（日本語・アーチ対応）
          </h2>
          <button type="button" className="icon-mini-btn" onClick={onClose} aria-label="閉じる">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="prop-row">
            <label className="prop-label">文字内容（日本語・ひらがな・漢字・英数字OK）</label>
            <input
              className="text-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="例：はなこ / Stitch"
              autoFocus
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="prop-row">
              <label className="prop-label">書体</label>
              <select
                className="select-input"
                value={fontFamily}
                onChange={(e) => setFontFamily(e.target.value)}
              >
                <option value='"Noto Sans JP", sans-serif'>ゴシック（くっきり・推奨）</option>
                <option value='Georgia, "Yu Mincho", serif'>明朝・セリフ</option>
                <option value='"Comic Sans MS", "Hiragino Maru Gothic ProN", sans-serif'>丸文字・ポップ</option>
              </select>
            </div>
            <div className="prop-row">
              <label className="prop-label">太さ・ステッチ</label>
              <select
                className="select-input"
                value={stitchMode}
                onChange={(e) => setStitchMode(e.target.value as 'satin_fill' | 'tatami')}
              >
                <option value="satin_fill">サテン文字（光沢・小さい文字に推奨）</option>
                <option value="tatami">タタミ文字（20mm以上の大きな文字向け）</option>
              </select>
            </div>
          </div>

          <div className="prop-row">
            <label className="prop-label">
              <span>文字の高さ</span>
              <span className="prop-value">{heightMm} mm</span>
            </label>
            <input
              type="range"
              min={7}
              max={34}
              step={1}
              value={heightMm}
              onChange={(e) => setHeightMm(parseInt(e.target.value, 10))}
            />
          </div>

          <div className="prop-row">
            <label className="prop-label">
              <span>アーチカーブ（ワッペン円弧配置）</span>
              <span className="prop-value">{arcCurve === 0 ? '直線' : `${arcCurve > 0 ? '上アーチ' : '下アーチ'} ${Math.abs(arcCurve)}%`}</span>
            </label>
            <input
              type="range"
              min={-70}
              max={70}
              step={5}
              value={arcCurve}
              onChange={(e) => setArcCurve(parseInt(e.target.value, 10))}
            />
          </div>

          <label className="prop-row-inline" style={{ fontSize: 12, cursor: 'pointer' }}>
            <span>太字にする（実機で文字が潰れにくくなります）</span>
            <input
              type="checkbox"
              checked={fontWeight === 'bold'}
              onChange={(e) => setFontWeight(e.target.checked ? 'bold' : 'normal')}
            />
          </label>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!text.trim()}
            onClick={() => {
              onSubmit({
                text,
                fontFamily,
                fontWeight,
                heightMm,
                arcCurve,
                threadIndex: defaultThreadIndex,
                stitchMode,
              });
              onClose();
            }}
          >
            キャンバスに配置
          </button>
        </div>
      </div>
    </div>
  );
};

/* ---------------- PWA Install Guide Modal ---------------- */
interface InstallPwaModalProps {
  open: boolean;
  onClose: () => void;
  canNativeInstall: boolean;
  onNativeInstall: () => void;
}

export const InstallPwaModal: React.FC<InstallPwaModalProps> = ({
  open,
  onClose,
  canNativeInstall,
  onNativeInstall,
}) => {
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">
            <Smartphone size={17} color="var(--accent-indigo)" /> アプリとして保存（ホーム画面に追加）
          </h2>
          <button type="button" className="icon-mini-btn" onClick={onClose} aria-label="閉じる">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13, lineHeight: 1.65 }}>
          <p style={{ margin: 0 }}>
            StitchAtelier は PWA に対応しています。ホーム画面に追加すると、オフライン環境でも全画面のタブレット／スマホアプリとして起動し、Apple Pencil やタッチペンで快適に刺繍データを作成できます。
          </p>
          {canNativeInstall && (
            <button type="button" className="btn btn-primary" style={{ height: 40 }} onClick={onNativeInstall}>
              <Download size={15} /> この端末にインストールする
            </button>
          )}
          <div className="prop-section">
            <div className="prop-section-title">iPad / iPhone（Safari）の場合</div>
            <div>1. 画面上（または下）の「共有」ボタンをタップします。</div>
            <div>2.「ホーム画面に追加」を選んで「追加」をタップします。</div>
          </div>
          <div className="prop-section">
            <div className="prop-section-title">Android（Chrome）の場合</div>
            <div>1. 右上のメニュー（︙）をタップします。</div>
            <div>2.「アプリをインストール」または「ホーム画面に追加」をタップします。</div>
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};
