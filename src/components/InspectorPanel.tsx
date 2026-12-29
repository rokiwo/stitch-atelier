import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Lock,
  PlusCircle,
  Sliders,
  Sparkles,
  Trash2,
  Unlock,
  Wand2,
} from 'lucide-react';
import { BROTHER_THREADS, getThreadByIndex } from '../data/brotherThreads';
import { FABRIC_PRESETS, HOOP_PRESETS } from '../data/presets';
import type {
  BackdropImage,
  EmbroideryObject,
  FabricId,
  FabricPreset,
  HoopPreset,
  StitchSettings,
  StitchType,
  UnderlayType,
} from '../types/embroidery';

interface InspectorPanelProps {
  mobileOpen: boolean;
  objects: EmbroideryObject[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  activeThreadIndex: number;
  onChangeActiveThread: (idx: number) => void;
  onUpdateObject: (id: string, updater: (o: EmbroideryObject) => EmbroideryObject) => void;
  onDuplicateObject: (id: string) => void;
  onDeleteObject: (id: string) => void;
  onMoveLayer: (id: string, dir: -1 | 1) => void;
  onAddOutlineFromObject: (id: string) => void;
  onAutoOptimizeOrder: () => void;
  fabric: FabricPreset;
  onChangeFabric: (id: FabricId, applyToAll: boolean) => void;
  hoop: HoopPreset;
  onChangeHoop: (id: string) => void;
  backdrop: BackdropImage | null;
  onUpdateBackdrop: (b: BackdropImage | null) => void;
}

const STITCH_TYPES: Array<{ id: StitchType; name: string; desc: string }> = [
  { id: 'tatami', name: 'タタミ塗り', desc: '広い面・背景に最適' },
  { id: 'satin_fill', name: 'マイクロサテン', desc: '目・小パーツ・細帯に' },
  { id: 'satin', name: 'サテン輪郭', desc: 'くっきり縁取り・枠線' },
  { id: 'triple', name: '三重縫い(Bean)', desc: '細い輪郭・口・線画' },
  { id: 'running', name: 'ランニング', desc: '軽やかな下絵・ステッチ' },
  { id: 'cross_stitch', name: 'クロスステッチ', desc: 'ドット・格子柄' },
  { id: 'applique', name: 'アップリケ', desc: '位置決め→仮止め→縁' },
];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  mobileOpen,
  objects,
  selectedId,
  onSelect,
  activeThreadIndex,
  onChangeActiveThread,
  onUpdateObject,
  onDuplicateObject,
  onDeleteObject,
  onMoveLayer,
  onAddOutlineFromObject,
  onAutoOptimizeOrder,
  fabric,
  onChangeFabric,
  hoop,
  onChangeHoop,
  backdrop,
  onUpdateBackdrop,
}) => {
  const [tab, setTab] = useState<'stitch' | 'layers' | 'fabric'>('stitch');
  const [showAllThreads, setShowAllThreads] = useState(false);

  const selected = objects.find((o) => o.id === selectedId) ?? null;
  const currentThread = getThreadByIndex(selected ? selected.threadIndex : activeThreadIndex);

  const quickThreadIndices = [
    20, 29, 24, 23, 5, 25, 43, 27, 47, 18, 12, 13, 11, 58, 37, 54, 3, 32, 2, 1, 9, 55, 16, 39,
  ];
  const visibleThreads = showAllThreads
    ? BROTHER_THREADS.slice(0, 63)
    : quickThreadIndices.map((idx) => getThreadByIndex(idx));

  const patchStitch = (patch: Partial<StitchSettings>) => {
    if (!selected) return;
    onUpdateObject(selected.id, (o) => ({
      ...o,
      stitch: { ...o.stitch, ...patch },
    }));
  };

  return (
    <aside className={`inspector-sidebar ${mobileOpen ? 'mobile-open' : ''}`}>
      <div className="sidebar-tabs">
        <button
          type="button"
          className={`sidebar-tab ${tab === 'stitch' ? 'active' : ''}`}
          onClick={() => setTab('stitch')}
        >
          <Sliders size={13} /> ステッチ
        </button>
        <button
          type="button"
          className={`sidebar-tab ${tab === 'layers' ? 'active' : ''}`}
          onClick={() => setTab('layers')}
        >
          <Layers size={13} /> 縫い順 ({objects.length})
        </button>
        <button
          type="button"
          className={`sidebar-tab ${tab === 'fabric' ? 'active' : ''}`}
          onClick={() => setTab('fabric')}
        >
          <Sparkles size={13} /> 生地・枠
        </button>
      </div>

      <div className="sidebar-scroll">
        {tab === 'stitch' && (
          <>
            {/* Brother Thread Selector */}
            <div className="prop-section">
              <div className="prop-section-title">
                <span>Brother 実糸カラー</span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setShowAllThreads((s) => !s)}
                >
                  {showAllThreads ? '定番24色' : '全63色表示'}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 6,
                    background: currentThread.hex,
                    border: '1px solid rgba(0,0,0,0.2)',
                    flexShrink: 0,
                  }}
                />
                <div style={{ fontSize: 12, fontWeight: 700 }}>
                  #{currentThread.code} {currentThread.nameJa}
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 500 }}>
                    Brother {currentThread.nameEn}
                  </div>
                </div>
              </div>
              <div className="thread-grid">
                {visibleThreads.map((th) => {
                  const isActive = th.pecIndex === currentThread.pecIndex;
                  return (
                    <button
                      key={th.pecIndex}
                      type="button"
                      className={`thread-swatch ${isActive ? 'active' : ''}`}
                      style={{ background: th.hex }}
                      title={`#${th.code} ${th.nameJa} (${th.nameEn})`}
                      onClick={() => {
                        onChangeActiveThread(th.pecIndex);
                        if (selected) {
                          onUpdateObject(selected.id, (o) => ({
                            ...o,
                            threadIndex: th.pecIndex,
                          }));
                        }
                      }}
                    />
                  );
                })}
              </div>
            </div>

            {selected ? (
              <>
                <div className="prop-section">
                  <div className="prop-section-title">
                    <span>パーツ設定</span>
                    <div style={{ display: 'flex', gap: 3 }}>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        title="複製"
                        onClick={() => onDuplicateObject(selected.id)}
                      >
                        <Copy size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        title="削除"
                        onClick={() => onDeleteObject(selected.id)}
                      >
                        <Trash2 size={14} color="var(--accent-danger)" />
                      </button>
                    </div>
                  </div>
                  <input
                    className="text-input"
                    value={selected.name}
                    onChange={(e) =>
                      onUpdateObject(selected.id, (o) => ({ ...o, name: e.target.value }))
                    }
                    aria-label="パーツ名"
                  />

                  <div className="stitch-type-grid">
                    {STITCH_TYPES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        className={`stitch-chip ${selected.stitch.type === st.id ? 'active' : ''}`}
                        onClick={() => patchStitch({ type: st.id })}
                      >
                        <span>{st.name}</span>
                        <small>{st.desc}</small>
                      </button>
                    ))}
                  </div>

                  {selected.closed && selected.stitch.type !== 'satin' && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onAddOutlineFromObject(selected.id)}
                      style={{ marginTop: 2 }}
                    >
                      <PlusCircle size={13} /> この形の輪郭サテンを上に自動追加
                    </button>
                  )}
                </div>

                {/* Precision Stitch Parameters */}
                <div className="prop-section">
                  <div className="prop-section-title">実機仕上がりパラメータ</div>

                  {(selected.stitch.type === 'tatami' ||
                    selected.stitch.type === 'satin_fill' ||
                    selected.stitch.type === 'satin') && (
                    <div className="prop-row">
                      <label className="prop-label">
                        <span>密度（列間隔）</span>
                        <span className="prop-value">{selected.stitch.spacing.toFixed(2)} mm</span>
                      </label>
                      <input
                        type="range"
                        min={0.28}
                        max={0.85}
                        step={0.02}
                        value={selected.stitch.spacing}
                        onChange={(e) => patchStitch({ spacing: parseFloat(e.target.value) })}
                      />
                    </div>
                  )}

                  {(selected.stitch.type === 'tatami' || selected.stitch.type === 'satin_fill') && (
                    <div className="prop-row">
                      <label className="prop-label">
                        <span>縫い方向（角度）</span>
                        <span className="prop-value">{selected.stitch.angleDeg}°</span>
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={180}
                        step={5}
                        value={selected.stitch.angleDeg}
                        onChange={(e) => patchStitch({ angleDeg: parseInt(e.target.value, 10) })}
                      />
                    </div>
                  )}

                  {(selected.stitch.type === 'satin' || selected.stitch.type === 'applique') && (
                    <div className="prop-row">
                      <label className="prop-label">
                        <span>サテン幅</span>
                        <span className="prop-value">{selected.stitch.satinWidth.toFixed(1)} mm</span>
                      </label>
                      <input
                        type="range"
                        min={1.0}
                        max={8.0}
                        step={0.2}
                        value={selected.stitch.satinWidth}
                        onChange={(e) => patchStitch({ satinWidth: parseFloat(e.target.value) })}
                      />
                    </div>
                  )}

                  {(selected.stitch.type === 'tatami' ||
                    selected.stitch.type === 'running' ||
                    selected.stitch.type === 'triple') && (
                    <div className="prop-row">
                      <label className="prop-label">
                        <span>ステッチ長</span>
                        <span className="prop-value">
                          {selected.stitch.stitchLength.toFixed(1)} mm
                        </span>
                      </label>
                      <input
                        type="range"
                        min={1.2}
                        max={5.5}
                        step={0.2}
                        value={selected.stitch.stitchLength}
                        onChange={(e) => patchStitch({ stitchLength: parseFloat(e.target.value) })}
                      />
                    </div>
                  )}

                  {selected.stitch.type === 'cross_stitch' && (
                    <div className="prop-row">
                      <label className="prop-label">
                        <span>クロス1マスサイズ</span>
                        <span className="prop-value">{selected.stitch.crossSize.toFixed(1)} mm</span>
                      </label>
                      <input
                        type="range"
                        min={1.5}
                        max={5.0}
                        step={0.25}
                        value={selected.stitch.crossSize}
                        onChange={(e) => patchStitch({ crossSize: parseFloat(e.target.value) })}
                      />
                    </div>
                  )}

                  <div className="prop-row">
                    <label className="prop-label">
                      <span>縮み補正（プル補正）</span>
                      <span className="prop-value">
                        +{selected.stitch.pullCompensation.toFixed(2)} mm
                      </span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={0.6}
                      step={0.05}
                      value={selected.stitch.pullCompensation}
                      onChange={(e) =>
                        patchStitch({ pullCompensation: parseFloat(e.target.value) })
                      }
                    />
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">下縫い（アンダーレイ）</label>
                    <select
                      className="select-input"
                      value={selected.stitch.underlay}
                      onChange={(e) => patchStitch({ underlay: e.target.value as UnderlayType })}
                    >
                      <option value="auto">自動最適（推奨）</option>
                      <option value="edge_and_tatami">エッジラン＋直交タタミ（ズレ防止最強）</option>
                      <option value="edge_run">エッジラン（輪郭くっきり）</option>
                      <option value="center_run">センターラン（目・細いサテン向け）</option>
                      <option value="zigzag">ジグザグ下縫い（太サテン向け）</option>
                      <option value="none">なし（極小ハイライト向け）</option>
                    </select>
                  </div>

                  <div className="prop-row">
                    <label className="prop-label">止め縫い（ほつれ防止）</label>
                    <select
                      className="select-input"
                      value={selected.stitch.lockStitch}
                      onChange={(e) =>
                        patchStitch({
                          lockStitch: e.target.value as StitchSettings['lockStitch'],
                        })
                      }
                    >
                      <option value="fine">微細ロック（標準・きれい）</option>
                      <option value="firm">しっかりロック（洗濯物向け）</option>
                      <option value="none">なし</option>
                    </select>
                  </div>

                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>カーブ内側ショートステッチ（団子防止）</span>
                    <input
                      type="checkbox"
                      checked={selected.stitch.shortStitches}
                      onChange={(e) => patchStitch({ shortStitches: e.target.checked })}
                    />
                  </label>

                  <label className="prop-row-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
                    <span>目・ディテール保護（下の塗りをくり抜かない）</span>
                    <input
                      type="checkbox"
                      checked={Boolean(selected.stitch.isDetailPart)}
                      onChange={(e) =>
                        patchStitch({
                          isDetailPart: e.target.checked,
                          removeOverlap: !e.target.checked,
                        })
                      }
                    />
                  </label>
                </div>
              </>
            ) : (
              <div className="prop-section" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                キャンバスまたは「縫い順」タブからパーツを選ぶと、ステッチ種類・密度・縫い角度・プル補正・下縫いを細かく調整できます。
              </div>
            )}
          </>
        )}

        {tab === 'layers' && (
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onAutoOptimizeOrder}
              style={{ width: '100%' }}
            >
              <Wand2 size={14} /> プロ縫い順に自動最適化
            </button>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              上から順に縫われます。「広いベース塗り → 目・ディテール → 輪郭線」の順に並べると実機でズレにくく仕上がります。
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {objects.map((obj, idx) => {
                const th = getThreadByIndex(obj.threadIndex);
                const isSel = obj.id === selectedId;
                return (
                  <div
                    key={obj.id}
                    className={`layer-item ${isSel ? 'selected' : ''}`}
                    onClick={() => onSelect(obj.id)}
                  >
                    <span
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 10,
                        color: 'var(--text-muted)',
                        width: 16,
                      }}
                    >
                      {idx + 1}
                    </span>
                    <span className="layer-color-dot" style={{ background: th.hex }} />
                    <div className="layer-meta">
                      <div className="layer-name">{obj.name}</div>
                      <div className="layer-sub">
                        #{th.code} {th.nameJa} ・ {obj.stitch.type}
                      </div>
                    </div>
                    <div className="layer-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        disabled={idx === 0}
                        onClick={() => onMoveLayer(obj.id, -1)}
                        title="先に縫う"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        disabled={idx === objects.length - 1}
                        onClick={() => onMoveLayer(obj.id, 1)}
                        title="後に縫う"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        onClick={() =>
                          onUpdateObject(obj.id, (o) => ({ ...o, visible: !o.visible }))
                        }
                        title={obj.visible ? '非表示' : '表示'}
                      >
                        {obj.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      <button
                        type="button"
                        className="icon-mini-btn"
                        onClick={() =>
                          onUpdateObject(obj.id, (o) => ({ ...o, locked: !o.locked }))
                        }
                        title={obj.locked ? 'ロック解除' : 'ロック'}
                      >
                        {obj.locked ? <Lock size={13} /> : <Unlock size={13} />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {tab === 'fabric' && (
          <>
            <div className="prop-section">
              <div className="prop-section-title">Brother 刺繍フープサイズ</div>
              <select
                className="select-input"
                value={hoop.id}
                onChange={(e) => onChangeHoop(e.target.value)}
              >
                {HOOP_PRESETS.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="prop-section">
              <div className="prop-section-title">生地プリセット（8種）</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                生地に合わせて縮み補正・下縫い・密度を自動最適化します。
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {FABRIC_PRESETS.map((f) => {
                  const active = f.id === fabric.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      className={`stitch-chip ${active ? 'active' : ''}`}
                      onClick={() => onChangeFabric(f.id, false)}
                    >
                      <span>{f.name}</span>
                      <small>{f.description}</small>
                      <small style={{ fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                        プル補正 +{f.defaults.pullCompensation}mm / 間隔 {f.defaults.tatamiSpacing}mm
                      </small>
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onChangeFabric(fabric.id, true)}
                style={{ marginTop: 4 }}
              >
                全パーツに「{fabric.name}」の推奨値を一括適用
              </button>
            </div>

            {backdrop && (
              <div className="prop-section">
                <div className="prop-section-title">
                  <span>下絵（スケッチレイヤー）</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onUpdateBackdrop(null)}
                  >
                    削除
                  </button>
                </div>
                <div className="prop-row">
                  <label className="prop-label">
                    <span>不透明度</span>
                    <span className="prop-value">{Math.round(backdrop.opacity * 100)}%</span>
                  </label>
                  <input
                    type="range"
                    min={0.1}
                    max={0.95}
                    step={0.05}
                    value={backdrop.opacity}
                    onChange={(e) =>
                      onUpdateBackdrop({ ...backdrop, opacity: parseFloat(e.target.value) })
                    }
                  />
                </div>
                <div className="prop-row">
                  <label className="prop-label">
                    <span>横幅サイズ</span>
                    <span className="prop-value">{Math.round(backdrop.widthMm)} mm</span>
                  </label>
                  <input
                    type="range"
                    min={20}
                    max={hoop.widthMm}
                    step={2}
                    value={backdrop.widthMm}
                    onChange={(e) => {
                      const nextW = parseFloat(e.target.value);
                      const ratio = backdrop.heightMm / Math.max(1, backdrop.widthMm);
                      onUpdateBackdrop({ ...backdrop, widthMm: nextW, heightMm: nextW * ratio });
                    }}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
