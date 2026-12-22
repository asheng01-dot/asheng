// ============================================================
// vectorize.js —— 阶段3：题目图自动矢量化（纯函数，无 DOM）
//
// 输入：已按“视图对齐变换”渲染好的像素块 {data:Uint8ClampedArray,width,height}
//      （即底图在当前缩放/平移下铺满画布的样子，白底黑线）
// 输出：dn×dn 网格的蒙版（"col,row" 画布坐标集合，row 向下）
//
// 流程：灰度 → 二值化（深色=线）→ 膨胀闭合断缝（扫描件/JPEG 噪点）
//       → 从画布边界泛洪求“外部” → 剪影 = 线 ∪ 非外部
//       → 按格统计覆盖率 → 阈值化 → 去孤立点/补单格洞
//
// 诚实边界：只保证**外轮廓**正确；图中的孔/凹槽等内部闭合轮廓
// 会被一并填入，需要用户用 擦/挖/补 校对（工具已具备）。
// ============================================================

export const VEC_DEFAULTS = {
  dn: 20,          // 网格每边格数（与 DN 一致）
  thresh: 165,     // 灰度低于此值视为线
  dilate: 2,       // 膨胀半径（像素，闭合断缝）
  cover: 0.5,      // 格内剪影覆盖率阈值（膨胀会让外角格沾到线，0.5 可滤掉）
};

function dilate1(src, W, H) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (src[i]) { out[i] = 1; continue; }
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          if (src[yy * W + xx]) { hit = 1; break; }
        }
      }
      out[i] = hit;
    }
  }
  return out;
}

/**
 * @param {{data:Uint8ClampedArray|Uint8Array,width:number,height:number}} px
 * @param {object} opts 覆盖 VEC_DEFAULTS
 * @returns {Set<string>} "col,row"（画布坐标，row 向下）
 */
export function pixelsToMask(px, opts = {}) {
  const o = { ...VEC_DEFAULTS, ...opts };
  const { data, width: W, height: H } = px;
  const N = W * H;

  // 1) 灰度 + 二值化
  let line = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const a = data[i * 4 + 3];
    const gray = (r * 299 + g * 587 + b * 114) / 1000;
    if (a > 40 && gray < o.thresh) line[i] = 1;
  }

  // 2) 膨胀闭缝
  for (let d = 0; d < o.dilate; d++) line = dilate1(line, W, H);

  // 3) 泛洪外部（从边界出发，穿过非线像素）
  const outside = new Uint8Array(N);
  const stack = new Int32Array(N);
  let sp = 0;
  const push = (i) => { if (!outside[i] && !line[i]) { outside[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % W, y = (i / W) | 0;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (y > 0) push(i - W);
    if (y < H - 1) push(i + W);
  }

  // 4) 剪影 = 线 ∪ 非外部
  const sil = new Uint8Array(N);
  for (let i = 0; i < N; i++) sil[i] = line[i] || !outside[i] ? 1 : 0;

  // 5) 按格覆盖率
  const dn = o.dn;
  const cells = new Set();
  const grid = new Uint8Array(dn * dn);
  for (let cv = 0; cv < dn; cv++) {
    const y0 = Math.floor(cv * H / dn), y1 = Math.max(y0 + 1, Math.floor((cv + 1) * H / dn));
    for (let cu = 0; cu < dn; cu++) {
      const x0 = Math.floor(cu * W / dn), x1 = Math.max(x0 + 1, Math.floor((cu + 1) * W / dn));
      let hit = 0, tot = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * W;
        for (let x = x0; x < x1; x++) { tot++; if (sil[row + x]) hit++; }
      }
      if (tot && hit / tot >= o.cover) { grid[cv * dn + cu] = 1; cells.add(`${cu},${cv}`); }
    }
  }

  // 6) 清理：去孤立点、补单格洞
  const has = (u, v) => u >= 0 && u < dn && v >= 0 && v < dn && grid[v * dn + u] === 1;
  for (const kk of [...cells]) {
    const p = kk.split(',');
    const u = +p[0], v = +p[1];
    const nb = has(u + 1, v) + has(u - 1, v) + has(u, v + 1) + has(u, v - 1);
    if (nb === 0) cells.delete(kk);
  }
  for (let v = 1; v < dn - 1; v++) {
    for (let u = 1; u < dn - 1; u++) {
      if (!has(u, v) && has(u + 1, v) && has(u - 1, v) && has(u, v + 1) && has(u, v - 1)) {
        cells.add(`${u},${v}`);
      }
    }
  }
  return cells;
}
