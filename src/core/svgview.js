// ============================================================
// svgview.js —— 把三个视图排成第一角投影图纸（SVG）
// 布局（GB 第一角）：
//   主视图（左上）  左视图（主视图右方，高平齐）
//   俯视图（主视图下方，长对正）
//   右下角 45° 辅助斜线（宽相等）
// ============================================================

import { segInFootprints } from './cylview.js';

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

  // —— 三个视图的图线（含圆柱解析元素；圆柱足迹内的体素阶梯线被抑制）——
  for (const [vid, view, O] of [['front', front, F], ['top', top, T], ['left', left, Lp]]) {
    const ce = o.cylEls && o.cylEls[vid];
    const fp = ce ? ce.footprints : [];
    const vis = fp.length ? view.visible.filter((s) => !segInFootprints(fp, s)) : view.visible;
    const hid = fp.length ? view.hidden.filter((s) => !segInFootprints(fp, s)) : view.hidden;
    const seg = (s) =>
      `x1="${tx(O, s.x1)}" y1="${ty(O, view.V, s.y1)}" x2="${tx(O, s.x2)}" y2="${ty(O, view.V, s.y2)}"`;
    const visExtra = [];
    const hidExtra = [];
    if (ce) {
      for (const el of ce.elements) {
        if (el.kind === 'circle') {
          const c = `<circle cx="${tx(O, el.u)}" cy="${ty(O, view.V, el.v)}" r="${(el.r * S).toFixed(2)}"/>`;
          (el.visible ? visExtra : hidExtra).push(c);
        } else {
          const l = `<line ${seg(el)}/>`;
          (el.visible ? visExtra : hidExtra).push(l);
        }
      }
    }
    parts.push(`<g class="vc-vis">${vis.map((s) => `<line ${seg(s)}/>`).join('')}${visExtra.join('')}</g>`);
    if (o.showHidden && (hid.length || hidExtra.length)) {
      parts.push(`<g class="vc-hid">${hid.map((s) => `<line ${seg(s)}/>`).join('')}${hidExtra.join('')}</g>`);
    }
  }

  // —— 剖切符号 A-A（点划线 + 投射箭头 + 字母）——
  if (o.cut) {
    const cut = o.cut;
    const O = cut.viewId === 'top' ? T : F;
    const Vw = cut.viewId === 'top' ? Tw : Fw;
    const Vh = cut.viewId === 'top' ? Th : Fh;
    let lx1, ly1, lx2, ly2;
    if (cut.orient === 'v') { lx1 = lx2 = O.x + cut.pos * S; ly1 = O.y - 7; ly2 = O.y + Vh + 7; }
    else {
      // 主视图：v 向上 → 屏幕 y = O.y + (V-pos)*S；俯视图：行 = k = pos
      const vv = cut.viewId === 'top' ? cut.pos : (Vh / S - cut.pos);
      ly1 = ly2 = O.y + vv * S; lx1 = O.x - 7; lx2 = O.x + Vw + 7;
    }
    const [ax, ay] = cut.arrow || [1, 0];
    const lbl = cut.label || 'A';
    const arrow = (x, y) => {
      const s = Math.max(5, S * 0.5);
      const px = -ay, py = ax; // 垂直于箭头方向
      return `<polygon points="${x + ax * s},${y + ay * s} ${x - ax * s * 0.4 + px * s * 0.45},${y - ay * s * 0.4 + py * s * 0.45} ${x - ax * s * 0.4 - px * s * 0.45},${y - ay * s * 0.4 - py * s * 0.45}"/>`;
    };
    parts.push(
      `<g class="vc-cut">` +
      `<line x1="${lx1}" y1="${ly1}" x2="${lx2}" y2="${ly2}"/>` +
      arrow(lx1, ly1) + arrow(lx2, ly2) +
      `<text x="${lx1 + ax * S * 1.1 - ay * S * 0.9}" y="${ly1 + ay * S * 1.1 + ax * S * 0.9 + 4}" text-anchor="middle">${lbl}</text>` +
      `<text x="${lx2 + ax * S * 1.1 - ay * S * 0.9}" y="${ly2 + ay * S * 1.1 + ax * S * 0.9 + 4}" text-anchor="middle">${lbl}</text>` +
      `</g>`
    );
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
    `.vc-vis line,.vc-vis circle{stroke:#16202a;stroke-width:${visW.toFixed(2)};stroke-linecap:square;fill:none}` +
    `.vc-hid line,.vc-hid circle{stroke:#5c6b7a;stroke-width:${hidW.toFixed(2)};stroke-dasharray:${dash};fill:none}` +
    `.vc-guide line{stroke:#9db4c6;stroke-width:0.7;stroke-dasharray:4 3}` +
    `.vc-guide line.vc-mitre{stroke:#8aa2b6;stroke-width:0.9;stroke-dasharray:6 3}` +
    `.vc-cut line{stroke:#d0342c;stroke-width:1.7;stroke-dasharray:${(S * 0.8).toFixed(1)} ${(S * 0.22).toFixed(1)} ${(S * 0.18).toFixed(1)} ${(S * 0.22).toFixed(1)}}` +
    `.vc-cut polygon{fill:#d0342c}` +
    `.vc-cut text{fill:#d0342c;font-weight:700;font-size:${Math.max(11, S * 0.95)}px}` +
    `.vc-label text{fill:#3c4a58}` +
    `</style>`);
  parts.push(`</svg>`);

  return {
    svg: parts.join(''), width: W, height: H,
    layout: { S, M, G, F, T, L: Lp, Fw, Fh, Tw, Th, Lw, Lh, W, H },
  };
}

// ============================================================
// 剖视图 + 断面图 合成图纸（含 45° 剖面线）
// ============================================================

const SECTION_VIEW_WORDS = {
  left: '向左投射', right: '向右投射', top: '向下投射',
  bottom: '向上投射', front: '向前投射', back: '向后投射',
};

/**
 * @param {object} sec computeSection 的结果
 * @param {object} opts {cell, label}
 */
export function composeSectionSheet(sec, opts = {}) {
  const S = opts.cell ?? 14;
  const lbl = opts.label || 'A';
  const lv = sec.lines;
  // 断面区域范围
  let ru0 = Infinity, ru1 = -Infinity, rv0 = Infinity, rv1 = -Infinity;
  for (const kk of sec.region) {
    const p = kk.split(',');
    const u = +p[0], v = +p[1];
    ru0 = Math.min(ru0, u); ru1 = Math.max(ru1, u + 1);
    rv0 = Math.min(rv0, v); rv1 = Math.max(rv1, v + 1);
  }
  const RU = ru1 - ru0, RV = rv1 - rv0;

  const gap = S * 3;
  const M = 22;
  const LB = S * 1.7;
  const P1 = { x: M, y: M };                       // 剖视图
  const P2 = { x: M + lv.U * S + gap, y: M };      // 断面图
  const W = Math.ceil(M + lv.U * S + gap + RU * S + M);
  const H = Math.ceil(M + Math.max(lv.V, RV) * S + LB + M * 0.4);

  const visW = Math.max(1.5, Math.min(2.6, S * 0.13));
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui,'Microsoft YaHei',sans-serif">`);
  parts.push(`<defs><pattern id="vcHatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="#6b7a89" stroke-width="1.1"/></pattern></defs>`);
  parts.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);

  const seg = (O, V, s) =>
    `x1="${O.x + s.x1 * S}" y1="${O.y + (V - s.y1) * S}" x2="${O.x + s.x2 * S}" y2="${O.y + (V - s.y2) * S}"`;

  // —— 剖视图：剖面线区域 + 保留半边图线 ——
  parts.push(`<g>`);
  for (const kk of sec.region) {
    const p = kk.split(',');
    const u = +p[0], v = +p[1];
    parts.push(`<rect x="${P1.x + u * S}" y="${P1.y + (lv.V - v - 1) * S}" width="${S}" height="${S}" fill="url(#vcHatch)"/>`);
  }
  parts.push(`<g class="vc-vis">${lv.visible.map((s) => `<line ${seg(P1, lv.V, s)}/>`).join('')}</g>`);
  if (lv.hidden.length) parts.push(`<g class="vc-hid">${lv.hidden.map((s) => `<line ${seg(P1, lv.V, s)}/>`).join('')}</g>`);
  parts.push(`</g>`);

  // —— 断面图：仅切面轮廓 + 剖面线 ——
  parts.push(`<g>`);
  for (const kk of sec.region) {
    const p = kk.split(',');
    const u = +p[0] - ru0, v = +p[1] - rv0;
    parts.push(`<rect x="${P2.x + u * S}" y="${P2.y + (RV - v - 1) * S}" width="${S}" height="${S}" fill="url(#vcHatch)"/>`);
  }
  parts.push(`<g class="vc-vis">${sec.outline.map((s) => `<line ${seg({ x: P2.x - ru0 * S, y: P2.y + rv0 * S }, RV, s)}/>`).join('')}</g>`);
  parts.push(`</g>`);

  const fs = Math.max(11, Math.min(16, S * 0.9));
  parts.push(
    `<g fill="#3c4a58" font-size="${fs}" text-anchor="middle">` +
    `<text x="${P1.x + lv.U * S / 2}" y="${P1.y + lv.V * S + S * 1.25}">剖视 ${lbl}-${lbl}（${SECTION_VIEW_WORDS[sec.viewId] || ''}）</text>` +
    `<text x="${P2.x + RU * S / 2}" y="${P2.y + RV * S + S * 1.25}">断面 ${lbl}-${lbl}</text>` +
    `</g>`
  );
  parts.push(`<rect x="5" y="5" width="${W - 10}" height="${H - 10}" fill="none" stroke="#cfd8e0"/>`);
  parts.push(`<style>` +
    `.vc-vis line{stroke:#16202a;stroke-width:${visW.toFixed(2)};stroke-linecap:square}` +
    `.vc-hid line{stroke:#5c6b7a;stroke-width:${Math.max(1, S * 0.09).toFixed(2)};stroke-dasharray:${(S * 0.5).toFixed(1)} ${(S * 0.28).toFixed(1)}}` +
    `</style>`);
  parts.push(`</svg>`);
  return { svg: parts.join(''), width: W, height: H };
}
