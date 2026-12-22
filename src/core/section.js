// ============================================================
// section.js —— 剖切核心：剖视图 / 断面图（GB 概念，体素精确实现）
//
// 剖切规格 spec = { axis:'x'|'y'|'z', c:整数边界(0..N), dir:+1|-1 }
//   c    ：剖切面所在的格边界（世界坐标 = c/GRID）
//   dir  ：投射方向（剖切符号箭头指向）沿轴的正/负
//          观察者在箭头尾侧，被移去的是靠近观察者的半边，
//          保留半边 kept = 轴序号 >= c（dir=+1）或 < c（dir=-1）
//
// 输出：
//   viewId      ：剖视图所用的投影方向（left/right/top/bottom/front/back）
//   lines       ：保留半边的投影图线（= 剖视图的轮廓+虚线部分）
//   region      ：剖切面与材料的交（2D 格集合，剖视图/断面图坐标）→ 画剖面线
//   outline     ：region 的轮廓线段（断面图图线）
//   regionVoxels：切面上的体素（三维着色用）
// ============================================================

import { voxelBounds } from './model.js';
import { computeViewLines, viewCellOf } from './projection.js';

/** 剖切方向 → 剖视图投影视图 */
export function sectionViewId(spec) {
  if (spec.axis === 'x') return spec.dir === 1 ? 'left' : 'right';
  if (spec.axis === 'y') return spec.dir === 1 ? 'bottom' : 'top';
  return spec.dir === 1 ? 'back' : 'front';
}

const axisOf = (spec, s) => {
  const p = s.split(',');
  return spec.axis === 'x' ? +p[0] : spec.axis === 'y' ? +p[1] : +p[2];
};

/**
 * @param {Set<string>} voxels 完整实体
 * @param {object} spec {axis, c, dir}
 * @returns {null|object} 保留半边为空时返回 null
 */
export function computeSection(voxels, spec) {
  if (!voxels || voxels.size === 0) return null;
  const keepGe = spec.dir === 1;

  const kept = new Set();
  for (const s of voxels) {
    const a = axisOf(spec, s);
    if (keepGe ? a >= spec.c : a < spec.c) kept.add(s);
  }
  if (kept.size === 0) return null;

  const viewId = sectionViewId(spec);
  const lines = computeViewLines(kept, viewId);
  const bounds = voxelBounds(kept);

  // 切面 = 保留半边中贴着剖切面边界的那一层体素
  const sliceIdx = keepGe ? spec.c : spec.c - 1;
  const region = new Set();
  const regionVoxels = [];
  for (const s of kept) {
    if (axisOf(spec, s) !== sliceIdx) continue;
    regionVoxels.push(s);
    const p = s.split(',');
    const [u, v] = viewCellOf(viewId, bounds, +p[0], +p[1], +p[2]);
    region.add(`${u},${v}`);
  }

  // 断面轮廓
  const outline = regionOutline(region);

  return { spec, viewId, kept, region, regionVoxels, lines, outline };
}

/** region 轮廓（复用投影模块的合并逻辑太重，这里轻量实现） */
function regionOutline(cells) {
  const segsV = new Map(); // coord -> intervals
  const segsH = new Map();
  const has = (u, v) => cells.has(`${u},${v}`);
  const add = (map, coord, a, b) => {
    let l = map.get(coord);
    if (!l) map.set(coord, (l = []));
    l.push([a, b]);
  };
  for (const kk of cells) {
    const p = kk.split(',');
    const u = +p[0], v = +p[1];
    if (!has(u + 1, v)) add(segsV, u + 1, v, v + 1);
    if (!has(u - 1, v)) add(segsV, u, v, v + 1);
    if (!has(u, v + 1)) add(segsH, v + 1, u, u + 1);
    if (!has(u, v - 1)) add(segsH, v, u, u + 1);
  }
  const merge = (list) => {
    list.sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const [a, b] of list) {
      if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
      else out.push([a, b]);
    }
    return out;
  };
  const out = [];
  for (const [coord, list] of segsV) for (const [a, b] of merge(list)) out.push({ x1: coord, y1: a, x2: coord, y2: b });
  for (const [coord, list] of segsH) for (const [a, b] of merge(list)) out.push({ x1: a, y1: coord, x2: b, y2: coord });
  return out;
}
