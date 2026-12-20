// ============================================================
// dxf.js —— 三视图 → DXF R12（AutoCAD 兼容）
// 单位：mm。1 世界单位 = 10 mm → 1 体素格 = 5 mm。
// 布局与图纸一致：主视图左上、俯视图下方、左视图右方（DXF y 向上）。
// 可见线在 VISIBLE 层（连续线），虚线在 HIDDEN 层（DASHED 线型）。
// ============================================================

const r3 = (n) => Math.round(n * 1000) / 1000;

function lineEntity(layer, x1, y1, x2, y2) {
  return `0\nLINE\n8\n${layer}\n10\n${r3(x1)}\n20\n${r3(y1)}\n30\n0\n11\n${r3(x2)}\n21\n${r3(y2)}\n31\n0\n`;
}

function textEntity(layer, x, y, h, s) {
  return `0\nTEXT\n8\n${layer}\n10\n${r3(x)}\n20\n${r3(y)}\n30\n0\n40\n${r3(h)}\n1\n${s}\n`;
}

/**
 * @param {object} views computeAllViews 的结果
 * @param {object} opts {cellMm=5, gap=15, labels=true}
 * @returns {string} DXF 文件内容
 */
export function viewsToDxf(views, opts = {}) {
  const cellMm = opts.cellMm ?? 5;
  const gap = opts.gap ?? 15;
  const front = views?.front, top = views?.top, left = views?.left;

  let entities = '';
  if (front && front.U > 0) {
    const Fw = front.U * cellMm, Fh = front.V * cellMm;
    const Tw = top.U * cellMm, Th = top.V * cellMm;
    const Lh = left.V * cellMm, Lw = left.U * cellMm;
    // DXF y 向上：俯视图放在 y=0，主视图在其上方 gap 处
    const F0 = { x: 0, y: Th + gap };
    const T0 = { x: 0, y: 0 };
    const L0 = { x: Fw + gap, y: Th + gap };

    for (const [view, O] of [[front, F0], [top, T0], [left, L0]]) {
      const map = (s) => [O.x + s.x1 * cellMm, O.y + s.y1 * cellMm, O.x + s.x2 * cellMm, O.y + s.y2 * cellMm];
      for (const s of view.visible) entities += lineEntity('VISIBLE', ...map(s));
      for (const s of view.hidden) entities += lineEntity('HIDDEN', ...map(s));
    }
    if (opts.labels !== false) {
      const h = 3.5;
      entities += textEntity('LABELS', F0.x + Fw / 2 - 10, F0.y - gap * 0.6, h, 'FRONT');
      entities += textEntity('LABELS', T0.x + Tw / 2 - 8, T0.y - 8, h, 'TOP');
      entities += textEntity('LABELS', L0.x + Lw / 2 - 9, L0.y - gap * 0.6, h, 'LEFT');
    }
  }

  return `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n` +
    `0\nSECTION\n2\nTABLES\n` +
    `0\nTABLE\n2\nLTYPE\n70\n2\n` +
    `0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n` +
    `0\nLTYPE\n2\nDASHED\n70\n0\n3\nDashed __ __ __\n72\n65\n73\n2\n40\n19.05\n49\n12.7\n49\n-6.35\n` +
    `0\nENDTAB\n` +
    `0\nTABLE\n2\nLAYER\n70\n3\n` +
    `0\nLAYER\n2\nVISIBLE\n70\n0\n62\n7\n6\nCONTINUOUS\n` +
    `0\nLAYER\n2\nHIDDEN\n70\n0\n62\n8\n6\nDASHED\n` +
    `0\nLAYER\n2\nLABELS\n70\n0\n62\n9\n6\nCONTINUOUS\n` +
    `0\nENDTAB\n` +
    `0\nTABLE\n2\nSTYLE\n70\n1\n0\nSTYLE\n2\nSTANDARD\n70\n0\n40\n0\n41\n1\n50\n0\n71\n0\n42\n2.5\n3\ntxt\n4\n\n0\nENDTAB\n` +
    `0\nENDSEC\n` +
    `0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
}
