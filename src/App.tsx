import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FilePlus2,
  FolderOpen,
  ImagePlus,
  Redo2,
  Scissors,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { CanvasViewport } from './components/CanvasViewport';
import { FM2000DWizard } from './components/FM2000DWizard';
import { ImageTraceModal } from './components/ImageTraceModal';
import { InspectorPanel } from './components/InspectorPanel';
import { StitchPlayerBar } from './components/StitchPlayerBar';
import {
  DiagnosticsModal,
  ExportModal,
  InstallPwaModal,
  TextModal,
} from './components/StudioModals';
import { Toolbar } from './components/Toolbar';
import {
  createDefaultStitchSettings,
  createSampleDesigns,
  getFabricPreset,
  HOOP_PRESETS,
} from './data/presets';
import { getBBox } from './engine/geometry';
import { decodePesOrPec } from './engine/pesFormat';
import { autoOptimizeLayerOrder, compilePattern } from './engine/stitchOptimizer';
import { parseSvgToEmbroidery } from './engine/svgParser';
import { digitizeTextToEmbroidery } from './engine/textDigitizer';
import { useBackNavigation } from './hooks/useBackNavigation';
import { useHistory } from './hooks/useHistory';
import type {
  BackdropImage,
  DiagnosticIssue,
  EmbroideryObject,
  FabricId,
  Point,
  ToolMode,
  ViewSettings,
} from './types/embroidery';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

export function App() {
  const [appMode, setAppMode] = useState<'fm2000d' | 'studio'>('fm2000d');
  const samples = useMemo(() => createSampleDesigns(), []);
  const fileImportRef = useRef<HTMLInputElement>(null);

  const [designName, setDesignName] = useState(samples[0].name);
  const history = useHistory<EmbroideryObject[]>(samples[0].objects);
  const objects = history.state;

  const [selectedId, setSelectedId] = useState<string | null>(samples[0].objects[0]?.id ?? null);
  const [tool, setTool] = useState<ToolMode>('select');
  const [activeThreadIndex, setActiveThreadIndex] = useState<number>(20); // Black
  const [fabricId, setFabricId] = useState<FabricId>('cotton');
  const [hoopId, setHoopId] = useState<string>(HOOP_PRESETS[0].id);
  const [backdrop, setBackdrop] = useState<BackdropImage | null>(null);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const [view, setView] = useState<ViewSettings>({
    realisticThread: true,
    showNeedlePoints: false,
    showJumps: false,
    showUnderlay: true,
    showDensityHeatmap: false,
    showVectors: false,
    showGrid: true,
    showBackdrop: true,
  });

  // Modals
  const [traceOpen, setTraceOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [textAnchor, setTextAnchor] = useState<Point>({ x: 0, y: 0 });
  const [installOpen, setInstallOpen] = useState(false);
  const [sampleMenuOpen, setSampleMenuOpen] = useState(false);

  // Toast
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  // PWA install prompt capture
  const [deferredInstall, setDeferredInstall] = useState<BeforeInstallPromptEvent | null>(null);
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredInstall(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  // Android hardware back / gesture exit prevention
  const hasOpenModal = traceOpen || exportOpen || diagOpen || textOpen || installOpen || sampleMenuOpen;
  useBackNavigation({
    hasOpenModal,
    closeTopModal: () => {
      if (traceOpen) setTraceOpen(false);
      else if (exportOpen) setExportOpen(false);
      else if (diagOpen) setDiagOpen(false);
      else if (textOpen) setTextOpen(false);
      else if (installOpen) setInstallOpen(false);
      else if (sampleMenuOpen) setSampleMenuOpen(false);
    },
    hasOpenDrawer: mobileInspectorOpen,
    closeDrawer: () => setMobileInspectorOpen(false),
    onShowExitToast: showToast,
  });

  const fabric = useMemo(() => getFabricPreset(fabricId), [fabricId]);
  const hoop = useMemo(
    () => HOOP_PRESETS.find((h) => h.id === hoopId) ?? HOOP_PRESETS[0],
    [hoopId]
  );

  // Compile full stitch pattern whenever objects or hoop change
  const pattern = useMemo(() => compilePattern(objects, hoop), [objects, hoop]);

  // Stitch Simulator Player state
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackIndex, setPlaybackIndex] = useState<number | null>(null);
  const [playSpeed, setPlaySpeed] = useState<number>(15);

  useEffect(() => {
    if (!isPlaying) return;
    const total = pattern.stitches.length;
    if (total === 0) {
      setIsPlaying(false);
      return;
    }
    const id = window.setInterval(() => {
      setPlaybackIndex((curr) => {
        const next = (curr ?? 0) + playSpeed;
        if (next >= total) {
          setIsPlaying(false);
          return null;
        }
        return next;
      });
    }, 30);
    return () => window.clearInterval(id);
  }, [isPlaying, playSpeed, pattern.stitches.length]);

  const handleTogglePlay = () => {
    if (isPlaying) {
      setIsPlaying(false);
    } else {
      if (playbackIndex === null || playbackIndex >= pattern.stitches.length - 1) {
        setPlaybackIndex(0);
      }
      setIsPlaying(true);
    }
  };

  // Global keyboard shortcuts (Undo/Redo/Delete)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) history.redo();
        else history.undo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        history.set((prev) => prev.filter((o) => o.id !== selectedId));
        setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [history, selectedId]);

  const handleAddObjects = useCallback(
    (newObjs: EmbroideryObject[], selectFirst = true) => {
      if (newObjs.length === 0) return;
      history.set((prev) => [...prev, ...newObjs]);
      if (selectFirst) setSelectedId(newObjs[0].id);
      setPlaybackIndex(null);
    },
    [history]
  );

  const handleUpdateObject = useCallback(
    (id: string, updater: (o: EmbroideryObject) => EmbroideryObject) => {
      history.set((prev) => prev.map((o) => (o.id === id ? updater(o) : o)));
    },
    [history]
  );

  const handleDuplicateObject = useCallback(
    (id: string) => {
      const target = objects.find((o) => o.id === id);
      if (!target) return;
      const copy: EmbroideryObject = {
        ...target,
        id: `dup-${Date.now().toString(36)}`,
        name: `${target.name}（複製）`,
        points: target.points.map((p) => ({ ...p, x: p.x + 4, y: p.y + 4 })),
        holes: target.holes.map((h) => h.map((p) => ({ ...p, x: p.x + 4, y: p.y + 4 }))),
        stitch: { ...target.stitch },
      };
      history.set((prev) => [...prev, copy]);
      setSelectedId(copy.id);
      showToast('パーツを複製しました');
    },
    [objects, history, showToast]
  );

  const handleDeleteObject = useCallback(
    (id: string) => {
      history.set((prev) => prev.filter((o) => o.id !== id));
      if (selectedId === id) setSelectedId(null);
    },
    [history, selectedId]
  );

  const handleMoveLayer = useCallback(
    (id: string, dir: -1 | 1) => {
      history.set((prev) => {
        const idx = prev.findIndex((o) => o.id === id);
        const nextIdx = idx + dir;
        if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
        const copy = [...prev];
        const [item] = copy.splice(idx, 1);
        copy.splice(nextIdx, 0, item);
        return copy;
      });
    },
    [history]
  );

  const handleAddOutlineFromObject = useCallback(
    (id: string) => {
      const target = objects.find((o) => o.id === id);
      if (!target) return;
      const st = createDefaultStitchSettings('satin', fabric);
      st.satinWidth = 1.8;
      st.underlay = 'center_run';
      st.shortStitches = true;
      const outline: EmbroideryObject = {
        id: `outline-${Date.now().toString(36)}`,
        name: `${target.name} の輪郭サテン`,
        visible: true,
        locked: false,
        threadIndex: 20, // Black
        closed: true,
        points: target.points.map((p) => ({ ...p })),
        holes: [],
        stitch: st,
      };
      history.set((prev) => [...prev, outline]);
      setSelectedId(outline.id);
      showToast('輪郭サテンを最前面に追加しました');
    },
    [objects, fabric, history, showToast]
  );

  const handleChangeFabric = (nextId: FabricId, applyToAll: boolean) => {
    setFabricId(nextId);
    const nextFabric = getFabricPreset(nextId);
    if (applyToAll) {
      history.set((prev) =>
        prev.map((o) => ({
          ...o,
          stitch: {
            ...o.stitch,
            spacing:
              o.stitch.type === 'satin' || o.stitch.type === 'satin_fill'
                ? nextFabric.defaults.satinSpacing
                : nextFabric.defaults.tatamiSpacing,
            pullCompensation: nextFabric.defaults.pullCompensation,
            underlay: o.stitch.isDetailPart ? 'center_run' : nextFabric.defaults.underlay,
            minStitchLength: nextFabric.defaults.minStitchLength,
          },
        }))
      );
      showToast(`全パーツに「${nextFabric.name}」の推奨設定を適用しました`);
    }
  };

  // Import SVG / PES / PEC files
  const handleFileImport = async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    try {
      if (ext === 'svg') {
        const text = await file.text();
        const imported = parseSvgToEmbroidery(text, Math.round(hoop.widthMm * 0.78), fabric);
        if (imported.length === 0) {
          showToast('SVG内に変換できるパスが見つかりませんでした');
          return;
        }
        history.set(imported);
        setDesignName(file.name.replace(/\.svg$/i, ''));
        setSelectedId(imported[0].id);
        showToast(`SVGから ${imported.length} パーツを刺繍化しました`);
      } else if (ext === 'pes' || ext === 'pec') {
        const buf = await file.arrayBuffer();
        const { objects: imported } = decodePesOrPec(buf, file.name.replace(/\.(pes|pec)$/i, ''));
        if (imported.length === 0) {
          showToast('刺繍ステッチを読み込めませんでした');
          return;
        }
        history.set(imported);
        setDesignName(file.name.replace(/\.(pes|pec)$/i, ''));
        setSelectedId(imported[0].id);
        showToast(`${file.name} を読み込みました（${imported.length} パート）`);
      } else {
        showToast('対応形式は .svg / .pes / .pec です（画像は「画像トレース」を使用）');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ファイルの読み込みに失敗しました');
    }
  };

  // One-click automated safety fixes from Pre-Flight Diagnostics
  const handleRunDiagnosticFix = (action: NonNullable<DiagnosticIssue['fixAction']>) => {
    if (action === 'fit_hoop') {
      const allPts = objects.flatMap((o) => o.points);
      const bbox = getBBox(allPts);
      const maxW = hoop.widthMm - 6;
      const maxH = hoop.heightMm - 6;
      const scale = Math.min(1, maxW / Math.max(1, bbox.width), maxH / Math.max(1, bbox.height));
      const cx = (bbox.minX + bbox.maxX) * 0.5;
      const cy = (bbox.minY + bbox.maxY) * 0.5;
      const tx = (p: Point): Point => ({
        ...p,
        x: (p.x - cx) * scale,
        y: (p.y - cy) * scale,
      });
      history.set((prev) =>
        prev.map((o) => ({
          ...o,
          points: o.points.map(tx),
          holes: o.holes.map((h) => h.map(tx)),
        }))
      );
      showToast('デザインを中央配置し、フープ内にぴったり収めました');
    } else if (action === 'auto_optimize') {
      history.set((prev) =>
        autoOptimizeLayerOrder(
          prev.map((o) => ({
            ...o,
            stitch: {
              ...o.stitch,
              spacing: Math.max(0.42, o.stitch.spacing),
              removeOverlap: !o.stitch.isDetailPart && o.stitch.type === 'tatami',
            },
          }))
        )
      );
      showToast('重なりくり抜きと密度・縫い順を自動最適化しました');
    } else if (action === 'remove_short_stitches') {
      history.set((prev) =>
        prev.map((o) => ({
          ...o,
          stitch: { ...o.stitch, minStitchLength: Math.max(0.45, o.stitch.minStitchLength) },
        }))
      );
      showToast('最小ステッチ長を 0.45mm に調整しました');
    } else if (action === 'add_pull_comp') {
      history.set((prev) =>
        prev.map((o) =>
          o.stitch.type === 'tatami'
            ? {
                ...o,
                stitch: {
                  ...o.stitch,
                  pullCompensation: Math.max(fabric.defaults.pullCompensation, o.stitch.pullCompensation),
                },
              }
            : o
        )
      );
      showToast('タタミ塗りに生地推奨のプル補正を適用しました');
    }
  };

  const errorCount = pattern.issues.filter((i) => i.severity === 'error').length;
  const warnCount = pattern.issues.filter((i) => i.severity === 'warning').length;
  const diagStatusClass = errorCount > 0 ? 'error' : warnCount > 0 ? 'warn' : 'ok';

  if (appMode === 'fm2000d') {
    return (
      <div className="studio-shell" style={{ gridTemplateRows: '52px 1fr' }}>
        <header className="studio-header">
          <div className="header-left">
            <div className="brand-mark">
              <div className="brand-icon" aria-hidden="true">
                <Scissors size={16} />
              </div>
              <div>
                <h1 className="brand-title">StitchAtelier Pro</h1>
                <div className="brand-sub">Brother FM2000D（EMM1801）専用オートパンチ</div>
              </div>
            </div>
          </div>
          <div className="header-right">
            <button
              type="button"
              className="btn btn-icon"
              onClick={() => setInstallOpen(true)}
              title="アプリ保存（ホーム画面に追加）"
            >
              <Smartphone size={15} />
            </button>
          </div>
        </header>

        <FM2000DWizard
          onShowToast={showToast}
          onSwitchToFreeStudio={() => setAppMode('studio')}
        />

        <InstallPwaModal
          open={installOpen}
          onClose={() => setInstallOpen(false)}
          canNativeInstall={deferredInstall !== null}
          onNativeInstall={async () => {
            if (!deferredInstall) return;
            await deferredInstall.prompt();
            setDeferredInstall(null);
            setInstallOpen(false);
          }}
        />

        {toast && <div className="toast-banner" role="status">{toast}</div>}
      </div>
    );
  }

  return (
    <div className="studio-shell">
      {/* Hidden SVG / PES / PEC Importer */}
      <input
        ref={fileImportRef}
        type="file"
        accept=".svg,.pes,.pec"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFileImport(f);
          e.target.value = '';
        }}
      />

      {/* Top Studio Header */}
      <header className="studio-header">
        <div className="header-left">
          <div className="brand-mark">
            <div className="brand-icon" aria-hidden="true">
              <Scissors size={16} />
            </div>
            <div>
              <h1 className="brand-title">StitchAtelier</h1>
              <div className="brand-sub">Brother PES / PEC Studio</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => setAppMode('fm2000d')}
            title="FM2000D 専用 4ステップ・オートパンチへ切替"
          >
            <Sparkles size={13} /> FM2000D オートパンチ
          </button>
          <input
            className="design-name-input"
            value={designName}
            onChange={(e) => setDesignName(e.target.value)}
            aria-label="デザイン名"
          />
        </div>

        <div className="header-center">
          <button
            type="button"
            className="btn"
            onClick={() => setTraceOpen(true)}
            title="PNG/JPGイラストを高精度トレースして刺繍データ化"
          >
            <ImagePlus size={15} color="var(--accent-terracotta)" />
            <span className="desktop-label">画像トレース</span>
          </button>

          <button
            type="button"
            className="btn"
            onClick={() => fileImportRef.current?.click()}
            title="SVGまたは既存のBrother PES/PECファイルを開く"
          >
            <FolderOpen size={15} />
            <span className="desktop-label">SVG / PES読込</span>
          </button>

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="btn"
              onClick={() => setSampleMenuOpen((s) => !s)}
              title="サンプルデザインまたは新規キャンバス"
            >
              <Sparkles size={14} />
              <span className="desktop-label">サンプル</span>
            </button>
            {sampleMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 38,
                  left: 0,
                  width: 268,
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: 'var(--shadow-md)',
                  padding: 6,
                  zIndex: 50,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <button
                  type="button"
                  className="stitch-chip"
                  onClick={() => {
                    history.reset([]);
                    setSelectedId(null);
                    setBackdrop(null);
                    setDesignName('新規デザイン');
                    setSampleMenuOpen(false);
                    showToast('新規キャンバスを作成しました');
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <FilePlus2 size={13} /> 白紙から新規作成
                  </span>
                  <small>自由に描画・トレースを開始</small>
                </button>
                {samples.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="stitch-chip"
                    onClick={() => {
                      history.reset(s.objects);
                      setDesignName(s.name);
                      setSelectedId(s.objects[0]?.id ?? null);
                      setBackdrop(null);
                      setSampleMenuOpen(false);
                      showToast(`サンプル「${s.name}」を開きました`);
                    }}
                  >
                    <span>{s.name}</span>
                    <small>{s.subtitle}</small>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn btn-icon"
            disabled={!history.canUndo}
            onClick={history.undo}
            title="元に戻す (Ctrl+Z)"
          >
            <Undo2 size={15} />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            disabled={!history.canRedo}
            onClick={history.redo}
            title="やり直す (Ctrl+Shift+Z)"
          >
            <Redo2 size={15} />
          </button>
        </div>

        <div className="header-right">
          <button
            type="button"
            className={`diag-pill ${diagStatusClass}`}
            onClick={() => setDiagOpen(true)}
            title="実機縫製前の品質チェックレポートを開く"
          >
            {errorCount > 0 ? (
              <>
                <AlertTriangle size={13} /> 要修正 {errorCount}
              </>
            ) : warnCount > 0 ? (
              <>
                <AlertTriangle size={13} /> 注意 {warnCount}
              </>
            ) : (
              <>
                <CheckCircle2 size={13} /> 実機OK
              </>
            )}
          </button>

          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setInstallOpen(true)}
            title="アプリ保存（ホーム画面に追加）"
          >
            <Smartphone size={15} />
          </button>

          <button
            type="button"
            className="btn btn-icon mobile-only"
            onClick={() => setMobileInspectorOpen((v) => !v)}
            title="ステッチ・レイヤー設定を開く"
          >
            <SlidersHorizontal size={16} />
          </button>

          <button
            type="button"
            className="btn btn-accent"
            onClick={() => setExportOpen(true)}
            title="Brother PES / PEC / DST 書き出し"
          >
            <Download size={15} />
            <span className="desktop-label">PES書き出し</span>
          </button>
        </div>
      </header>

      {/* Main Studio Body */}
      <main className="studio-body" onClick={() => sampleMenuOpen && setSampleMenuOpen(false)}>
        <Toolbar tool={tool} onChangeTool={setTool} />

        <CanvasViewport
          objects={objects}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onChangeObjects={history.set}
          onAddObjects={handleAddObjects}
          pattern={pattern}
          hoop={hoop}
          fabric={fabric}
          tool={tool}
          activeThreadIndex={activeThreadIndex}
          view={view}
          onToggleView={(key) => setView((v) => ({ ...v, [key]: !v[key] }))}
          backdrop={backdrop}
          playbackIndex={playbackIndex}
          onOpenTextModal={(at) => {
            setTextAnchor(at);
            setTextOpen(true);
          }}
        />

        <InspectorPanel
          mobileOpen={mobileInspectorOpen}
          objects={objects}
          selectedId={selectedId}
          onSelect={setSelectedId}
          activeThreadIndex={activeThreadIndex}
          onChangeActiveThread={setActiveThreadIndex}
          onUpdateObject={handleUpdateObject}
          onDuplicateObject={handleDuplicateObject}
          onDeleteObject={handleDeleteObject}
          onMoveLayer={handleMoveLayer}
          onAddOutlineFromObject={handleAddOutlineFromObject}
          onAutoOptimizeOrder={() => {
            history.set((prev) => autoOptimizeLayerOrder(prev));
            showToast('ベース塗り → 目・ディテール → 輪郭の最適順に並べ替えました');
          }}
          fabric={fabric}
          onChangeFabric={handleChangeFabric}
          hoop={hoop}
          onChangeHoop={setHoopId}
          backdrop={backdrop}
          onUpdateBackdrop={setBackdrop}
        />
      </main>

      {/* Bottom Stitch Player */}
      <StitchPlayerBar
        pattern={pattern}
        isPlaying={isPlaying}
        playbackIndex={playbackIndex}
        speed={playSpeed}
        onTogglePlay={handleTogglePlay}
        onSeek={(idx) => {
          setIsPlaying(false);
          setPlaybackIndex(idx);
        }}
        onStep={(delta) => {
          setIsPlaying(false);
          setPlaybackIndex((curr) => {
            const base = curr ?? pattern.stitches.length;
            return Math.max(0, Math.min(pattern.stitches.length, base + delta));
          });
        }}
        onChangeSpeed={setPlaySpeed}
      />

      {/* Modals */}
      <ImageTraceModal
        open={traceOpen}
        onClose={() => setTraceOpen(false)}
        fabric={fabric}
        hoop={hoop}
        onApplyObjects={(newObjs, nextBackdrop, replace) => {
          if (nextBackdrop) setBackdrop(nextBackdrop);
          if (newObjs.length > 0) {
            if (replace) {
              history.set(newObjs);
            } else {
              history.set((prev) => [...prev, ...newObjs]);
            }
            setSelectedId(newObjs[0].id);
            showToast(`画像から ${newObjs.length} パーツを自動刺繍化しました`);
          } else if (nextBackdrop) {
            showToast('下絵レイヤーとして配置しました（ペンや輪郭ツールでなぞれます）');
          }
        }}
      />

      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        pattern={pattern}
        designName={designName}
        hoop={hoop}
        fabric={fabric}
        onExported={(msg) => showToast(msg)}
      />

      <DiagnosticsModal
        open={diagOpen}
        onClose={() => setDiagOpen(false)}
        pattern={pattern}
        onRunFix={handleRunDiagnosticFix}
      />

      <TextModal
        open={textOpen}
        onClose={() => setTextOpen(false)}
        defaultThreadIndex={activeThreadIndex}
        onSubmit={(opts) => {
          const textObjs = digitizeTextToEmbroidery(opts, fabric).map((o) => ({
            ...o,
            points: o.points.map((p) => ({ ...p, x: p.x + textAnchor.x, y: p.y + textAnchor.y })),
            holes: o.holes.map((h) =>
              h.map((p) => ({ ...p, x: p.x + textAnchor.x, y: p.y + textAnchor.y }))
            ),
          }));
          if (textObjs.length > 0) {
            handleAddObjects(textObjs, true);
            showToast(`文字「${opts.text}」を ${textObjs.length} パーツで刺繍化しました`);
          }
        }}
      />

      <InstallPwaModal
        open={installOpen}
        onClose={() => setInstallOpen(false)}
        canNativeInstall={deferredInstall !== null}
        onNativeInstall={async () => {
          if (!deferredInstall) return;
          await deferredInstall.prompt();
          setDeferredInstall(null);
          setInstallOpen(false);
        }}
      />

      {toast && <div className="toast-banner" role="status">{toast}</div>}
    </div>
  );
}

export default App;
