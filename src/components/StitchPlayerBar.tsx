import React from 'react';
import { Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import { getThreadByIndex } from '../data/brotherThreads';
import type { CompiledPattern } from '../types/embroidery';

interface StitchPlayerBarProps {
  pattern: CompiledPattern;
  isPlaying: boolean;
  playbackIndex: number | null;
  speed: number;
  onTogglePlay: () => void;
  onSeek: (idx: number | null) => void;
  onStep: (delta: number) => void;
  onChangeSpeed: (speed: number) => void;
}

export const StitchPlayerBar: React.FC<StitchPlayerBarProps> = ({
  pattern,
  isPlaying,
  playbackIndex,
  speed,
  onTogglePlay,
  onSeek,
  onStep,
  onChangeSpeed,
}) => {
  const total = pattern.stitches.length;
  const current = playbackIndex === null ? total : playbackIndex;

  return (
    <footer className="player-bar" aria-label="ステッチシミュレーター">
      <div className="player-controls">
        <button
          type="button"
          className="btn btn-icon btn-primary"
          onClick={onTogglePlay}
          disabled={total === 0}
          title={isPlaying ? '一時停止' : '1針目から縫製シミュレーション再生'}
        >
          {isPlaying ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => onStep(-1)}
          disabled={total === 0 || current <= 0}
          title="1針戻る"
        >
          <SkipBack size={14} />
        </button>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => onStep(1)}
          disabled={total === 0 || current >= total}
          title="1針進む"
        >
          <SkipForward size={14} />
        </button>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => onSeek(null)}
          disabled={playbackIndex === null}
          title="全体表示に戻す"
        >
          <RotateCcw size={14} />
        </button>
        <select
          className="select-input"
          style={{ width: 64, height: 32, padding: '0 6px', fontSize: 11 }}
          value={speed}
          onChange={(e) => onChangeSpeed(Number(e.target.value))}
          aria-label="再生速度"
        >
          <option value={1}>1x</option>
          <option value={5}>5x</option>
          <option value={15}>15x</option>
          <option value={45}>45x</option>
        </select>
      </div>

      <div className="player-timeline">
        <div className="color-track" title="色替えシーケンス">
          {pattern.colorBlocks.map((blk) => {
            const pct = total > 0 ? ((blk.endIndex - blk.startIndex) / total) * 100 : 0;
            const th = getThreadByIndex(blk.threadIndex);
            return (
              <div
                key={blk.blockIndex}
                style={{
                  width: `${Math.max(1.5, pct)}%`,
                  background: th.hex,
                  cursor: 'pointer',
                }}
                title={`#${th.code} ${th.nameJa} (${blk.stitchCount}針) — クリックでジャンプ`}
                onClick={() => onSeek(blk.startIndex)}
              />
            );
          })}
        </div>
        <input
          type="range"
          min={0}
          max={Math.max(1, total)}
          value={current}
          disabled={total === 0}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onSeek(v >= total ? null : v);
          }}
          aria-label="ステッチ再生位置"
        />
      </div>

      <div className="player-stats">
        <span className="stat-chip">
          針数 <strong>{pattern.stats.totalStitches.toLocaleString()}</strong>
        </span>
        <span className="stat-chip">
          色 <strong>{pattern.colorBlocks.length}</strong>
        </span>
        <span className="stat-chip">
          実寸{' '}
          <strong>
            {pattern.bounds.width.toFixed(1)}×{pattern.bounds.height.toFixed(1)}mm
          </strong>
        </span>
        <span className="stat-chip">
          約<strong>{Math.max(1, Math.round(pattern.stats.estimatedMinutes))}分</strong>
        </span>
      </div>
    </footer>
  );
};
