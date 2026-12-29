import React from 'react';
import {
  Brush,
  Circle,
  Eye,
  Heart,
  MousePointer2,
  PenTool,
  Pencil,
  Spline,
  Square,
  Star,
  Type,
} from 'lucide-react';
import type { ToolMode } from '../types/embroidery';

interface ToolbarProps {
  tool: ToolMode;
  onChangeTool: (tool: ToolMode) => void;
}

const TOOL_ITEMS: Array<{
  id: ToolMode;
  label: string;
  title: string;
  icon: React.ReactNode;
  dividerAfter?: boolean;
}> = [
  { id: 'select', label: '選択', title: '選択・移動・拡大縮小', icon: <MousePointer2 size={18} /> },
  {
    id: 'node',
    label: '頂点',
    title: '頂点ノード編集・縫い角度調整',
    icon: <Spline size={18} />,
    dividerAfter: true,
  },
  { id: 'freehand', label: 'ペン', title: 'フリーハンド描画（塗り／三重縫い）', icon: <Pencil size={18} /> },
  {
    id: 'satin_brush',
    label: 'サテン',
    title: '筆圧サテンブラシ（StitchPencil風）',
    icon: <Brush size={18} />,
  },
  {
    id: 'bezier',
    label: '輪郭',
    title: '点置き精密ペン（下絵トレース向け）',
    icon: <PenTool size={18} />,
    dividerAfter: true,
  },
  { id: 'shape_circle', label: '円', title: '円・楕円', icon: <Circle size={17} /> },
  { id: 'shape_rect', label: '四角', title: '四角形', icon: <Square size={17} /> },
  { id: 'shape_star', label: '星', title: '星形', icon: <Star size={17} /> },
  {
    id: 'shape_heart',
    label: 'ハート',
    title: 'ハート形',
    icon: <Heart size={17} />,
    dividerAfter: true,
  },
  {
    id: 'eye_stamp',
    label: '目',
    title: '目クイック配置（マイクロサテン瞳＋ハイライト）',
    icon: <Eye size={18} />,
  },
  { id: 'text', label: '文字', title: '文字刺繍（日本語・英数字・アーチ）', icon: <Type size={18} /> },
];

export const Toolbar: React.FC<ToolbarProps> = ({ tool, onChangeTool }) => {
  return (
    <aside className="tool-rail" aria-label="描画ツール">
      {TOOL_ITEMS.map((item) => (
        <React.Fragment key={item.id}>
          <button
            type="button"
            className={`tool-btn ${tool === item.id ? 'active' : ''}`}
            onClick={() => onChangeTool(item.id)}
            title={item.title}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
          {item.dividerAfter && <div className="tool-divider" />}
        </React.Fragment>
      ))}
    </aside>
  );
};
