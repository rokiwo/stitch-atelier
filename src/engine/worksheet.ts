import { getThreadByIndex } from '../data/brotherThreads';
import type { CompiledPattern, HoopPreset } from '../types/embroidery';

/**
 * Generates an actual-size (100% scale, 1mm = 1mm CSS print units) embroidery production worksheet
 * with hoop crosshairs, color sequence table, Brother thread codes, and stitch metrics.
 */
export function openProductionWorksheet(
  pattern: CompiledPattern,
  designName: string,
  hoop: HoopPreset,
  fabricName: string
): void {
  const { bounds, colorBlocks, stats, stitches } = pattern;
  const pad = 12; // mm margin
  const svgW = Math.max(hoop.widthMm, bounds.width + pad * 2);
  const svgH = Math.max(hoop.heightMm, bounds.height + pad * 2);
  const vx = -svgW / 2;
  const vy = -svgH / 2;

  // Build SVG polylines per color block
  const pathChunks: string[] = [];
  for (const blk of colorBlocks) {
    const thread = getThreadByIndex(blk.threadIndex);
    let d = '';
    let drawing = false;
    for (let i = blk.startIndex; i < blk.endIndex; i++) {
      const s = stitches[i];
      if (s.command === 'stitch') {
        d += `${drawing ? 'L' : 'M'}${s.x.toFixed(2)},${s.y.toFixed(2)} `;
        drawing = true;
      } else {
        drawing = false;
      }
    }
    if (d) {
      pathChunks.push(
        `<path d="${d}" fill="none" stroke="${thread.hex}" stroke-width="0.42" stroke-linecap="round" stroke-linejoin="round" />`
      );
    }
  }

  const rowsHtml = colorBlocks
    .map((blk, i) => {
      const th = getThreadByIndex(blk.threadIndex);
      return `<tr>
        <td>${i + 1}</td>
        <td><span class="swatch" style="background:${th.hex}"></span>#${th.code} ${th.nameJa} (${th.nameEn})</td>
        <td>${blk.objectNames.slice(0, 3).join(' / ')}</td>
        <td style="text-align:right">${blk.stitchCount.toLocaleString()}</td>
      </tr>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<title>実寸ワークシート - ${designName}</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", sans-serif; color: #1f2430; margin: 0; padding: 16px; }
  header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #233044; padding-bottom: 8px; margin-bottom: 14px; }
  h1 { margin: 0; font-size: 18px; }
  .meta { font-size: 12px; color: #526072; display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 14px; }
  .preview-box { border: 1px dashed #94a3b8; display: inline-block; padding: 4mm; background: #fff; }
  .note { font-size: 11px; color: #64748b; margin-top: 6px; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 12px; }
  th, td { border: 1px solid #d4dae3; padding: 6px 8px; text-align: left; }
  th { background: #f1f4f8; }
  .swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; border: 1px solid #0003; vertical-align: middle; margin-right: 6px; }
  @media print { .no-print { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <header>
    <h1>StitchAtelier 実寸刺繍ワークシート：${designName}</h1>
    <button class="no-print" onclick="window.print()" style="padding:6px 14px;background:#233044;color:#fff;border:none;border-radius:6px;cursor:pointer;">印刷 / PDF保存</button>
  </header>
  <div class="meta">
    <span><strong>実寸:</strong> ${bounds.width.toFixed(1)} × ${bounds.height.toFixed(1)} mm</span>
    <span><strong>総針数:</strong> ${stats.totalStitches.toLocaleString()} 針</span>
    <span><strong>色数:</strong> ${colorBlocks.length} 色</span>
    <span><strong>推定時間:</strong> 約 ${Math.max(1, Math.round(stats.estimatedMinutes))} 分</span>
    <span><strong>使用糸長:</strong> 約 ${stats.threadLengthMeters.toFixed(1)} m</span>
    <span><strong>フープ:</strong> ${hoop.name}</span>
    <span><strong>生地設定:</strong> ${fabricName}</span>
  </div>
  <div class="preview-box">
    <svg xmlns="http://www.w3.org/2000/svg" width="${svgW}mm" height="${svgH}mm" viewBox="${vx} ${vy} ${svgW} ${svgH}">
      <rect x="${-hoop.widthMm / 2}" y="${-hoop.heightMm / 2}" width="${hoop.widthMm}" height="${hoop.heightMm}" fill="none" stroke="#94a3b8" stroke-width="0.3" stroke-dasharray="2,2" />
      <line x1="${-hoop.widthMm / 2}" y1="0" x2="${hoop.widthMm / 2}" y2="0" stroke="#cbd5e1" stroke-width="0.2" />
      <line x1="0" y1="${-hoop.heightMm / 2}" x2="0" y2="${hoop.heightMm / 2}" stroke="#cbd5e1" stroke-width="0.2" />
      ${pathChunks.join('\n')}
      <line x1="-4" y1="0" x2="4" y2="0" stroke="#dc2626" stroke-width="0.35" />
      <line x1="0" y1="-4" x2="0" y2="4" stroke="#dc2626" stroke-width="0.35" />
    </svg>
    <div class="note">※ 100%実寸（倍率「実際のサイズ」で印刷してください）。赤十字がフープ中心です。</div>
  </div>
  <table>
    <thead>
      <tr><th style="width:42px">順</th><th>Brother 糸色</th><th>パーツ内容</th><th style="width:88px;text-align:right">針数</th></tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;

  const w = window.open('', '_blank', 'width=900,height=1000');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
  }
}
