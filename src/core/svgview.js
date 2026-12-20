// ============================================================
// svgview.js —— 把三个视图排成第一角投影图纸（SVG）
// 布局（GB 第一角）：
//   主视图（左上）  左视图（主视图右方，高平齐）
//   俯视图（主视图下方，长对正）
//   右下角 45° 辅助斜线（宽相等）
// ============================================================

export const SHEET_DEFAULTS = {
  cell: 14,          // 每格像素
  gapCells: 3,       // 视图间距（格数）
  margin: 26,        // 图框边距
  showHidden: true,  // 画虚线
  showGuides: true,  // 画对齐参考线 + 45° 斜线
  showLabels: true,  // 视图名称
  title: '视图工坊 · 第一角投影（GB）',
  sub: '1 格 = 0.5 单位 = 5 mm',
};

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * @param {object} views computeAllViews 的结果
 * @param {object} opts 覆盖 SHEET_DEFAULTS
 * @returns {{svg:string, width:number, height:number}}
 */
export function composeSheet(views, opts = {}) {
  const o = { ...SHEET_DEFAULTS, ...opts };
  const front = views?.front, top = views?.top, left = views?.left;

  if (!front || front.U === 0 || front.V === 0) {
    const W = 460, H = 280;
    return {
      width: W, height: H,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
        `<rect width="${W}" height="${H}" fill="#fff"/>` +
        `<text x="${W / 2}" y="${H / 2 - 10}" text-anchor="middle" font-size="15" fill="#889">还没有积木</text>` +
        `<text x="${W / 2}" y="${H / 2 + 16}" text-anchor="middle" font-size="12" fill="#aab">在左侧 3D 视图里用「建造」模式点击或拖放网格来搭建形体</text>` +
        `</svg>`,
    };
  }

  const S = o.cell;
  const G = o.gapCells * S;
  const M = o.margin;

  // 三个视图的左上角（SVG y 向下）
  const F = { x: M, y: M };
  const Fw = front.U * S, Fh = front.V * S;
  const T = { x: M, y: M + Fh + G };
  const Tw = top.U * S, Th = top.V * S;
  const Lp = { x: M + Fw + G, y: M };
  const Lw = left.U * S, Lh = left.V * S;

  const LB = o.showLabels ? S * 1.7 : S * 0.4;
  const W = Math.ceil(M + Fw + G + Lw + M);
  const H = Math.ceil(T.y + Th + LB + M * 0.5);

  const visW = Math.max(1.5, Math.min(2.6, S * 0.13));
  const hidW = Math.max(1, Math.min(1.8, S * 0.09));
  const dash = `${(S * 0.5).toFixed(1)} ${(S * 0.28).toFixed(1)}`;
  const fs = Math.max(11, Math.min(16, S * 0.9));

  // 格子坐标(v 向上) → SVG 坐标
  const tx = (O, x) => O.x + x * S;
  const ty = (O, V, y) => O.y + (V - y) * S;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui,'Microsoft YaHei',sans-serif">`);
  parts.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(`<g>`);

  // —— 对齐参考线（长对正 / 高平齐）+ 45° 宽相等斜线 ——
  if (o.showGuides) {
    const us = new Set(), vs = new Set();
    for (const s of [...front.visible, ...front.hidden]) {
      us.add(s.x1); us.add(s.x2); vs.add(s.y1); vs.add(s.y2);
    }
    const gl = [];
    for (const u of us) {
      const x = tx(F, u);
      gl.push(`<line x1="${x}" y1="${F.y + Fh + 3}" x2="${x}" y2="${T.y - 3}"/>`);
    }
    for (const v of vs) {
      const y = ty(F, front.V, v);
      gl.push(`<line x1="${F.x + Fw + 3}" y1="${y}" x2="${Lp.x - 3}" y2="${y}"/>`);
    }
    // 45° 斜线：右下角正方形区域的对角线（俯视图“下=前” ↔ 左视图“右=前”）
    gl.push(`<line x1="${Lp.x}" y1="${T.y + Th}" x2="${Lp.x + Lw}" y2="${T.y}" class="vc-mitre"/>`);
    parts.push(`<g class="vc-guide">${gl.join('')}</g>`);
  }

  // —— 三个视图的图线 ——
  for (const [view, O] of [[front, F], [top, T], [left, Lp]]) {
    const seg = (s) =>
      `x1="${tx(O, s.x1)}" y1="${ty(O, view.V, s.y1)}" x2="${tx(O, s.x2)}" y2="${ty(O, view.V, s.y2)}"`;
    parts.push(`<g class="vc-vis">${view.visible.map((s) => `<line ${seg(s)}/>`).join('')}</g>`);
    if (o.showHidden && view.hidden.length) {
      parts.push(`<g class="vc-hid">${view.hidden.map((s) => `<line ${seg(s)}/>`).join('')}</g>`);
    }
  }

  // —— 视图名称 ——
  if (o.showLabels) {
    parts.push(
      `<g class="vc-label" font-size="${fs}">` +
      `<text x="${F.x + Fw / 2}" y="${F.y + Fh + G * 0.62}" text-anchor="middle">主视图</text>` +
      `<text x="${Lp.x + Lw / 2}" y="${Lp.y + Lh + G * 0.62}" text-anchor="middle">左视图</text>` +
      `<text x="${T.x + Tw / 2}" y="${T.y + Th + S * 1.25}" text-anchor="middle">俯视图</text>` +
      `</g>`
    );
  }

  // —— 标题栏（右下角简式）——
  parts.push(
    `<g fill="#98a4b0" font-size="${Math.max(9, fs - 3)}">` +
    `<text x="${W - M * 0.5}" y="${H - M * 0.55}" text-anchor="end">${esc(o.title)}　${esc(o.sub)}</text>` +
    `</g>`
  );

  // 图框
  parts.push(`<rect x="6" y="6" width="${W - 12}" height="${H - 12}" fill="none" stroke="#cfd8e0"/>`);
  parts.push(`</g>`);

  // 线型样式
  parts.push(`<style>` +
    `.vc-vis line{stroke:#16202a;stroke-width:${visW.toFixed(2)};stroke-linecap:square}` +
    `.vc-hid line{stroke:#5c6b7a;stroke-width:${hidW.toFixed(2)};stroke-dasharray:${dash}}` +
    `.vc-guide line{stroke:#9db4c6;stroke-width:0.7;stroke-dasharray:4 3}` +
    `.vc-guide line.vc-mitre{stroke:#8aa2b6;stroke-width:0.9;stroke-dasharray:6 3}` +
    `.vc-label text{fill:#3c4a58}` +
    `</style>`);
  parts.push(`</svg>`);

  return { svg: parts.join(''), width: W, height: H };
}
