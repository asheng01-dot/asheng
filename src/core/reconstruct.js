// ============================================================
// reconstruct.js —— 三视图涂色蒙版 → 三维实体（阶段2核心）
//
// 原理：视觉外壳（voxel carving / shape-from-silhouette）
//   体素 (i,j,k) 属于实体 ⇔ 它在三个视图里的投影都被涂色。
//   （没涂任何格的视图视为“不约束”；只涂一个视图时，
//     其余轴默认拉伸 4 格 = 2 个世界单位。）
//   视觉外壳 = 与三视图轮廓一致的【最大】实体；
//   凹槽等凹特征用“雕刻”修正：
//     挖(carve)：沿某视图射线把实体整条挖穿
//     补(restore)：沿射线把挖掉的外壳材料恢复回来
//
// 一致性检查（教学反馈）：
//   over （矛盾格）= 涂了色，但实体在该视图投影不到 → 涂多了/挖多了
//   under（推导线）= 该视图还没涂，实体在此视图的投影 → 系统自动推导出的
//                    视图轮廓，提示“照这个涂”（即自动补画另外的视图）
//   注：已涂视图的投影必然 ⊆ 涂色区域（实体由蒙版交集构成），故 under
//   只对未涂的视图计算。
//
// 蒙版坐标：与投影视图一致（绝对格 0..DN-1）
//   front: "u,v" = (i, j)   top: (i, k)   left: (k, j)
// ============================================================

import { GRID } from './model.js';

export const DN = 20;          // 涂色网格每边格数（= 10 个世界单位）
export const DEFAULT_DEPTH = 4; // 只涂一个视图时的默认拉伸格数

const cellKey = (a, b) => `${a},${b}`;

/** 从若干约束蒙版求某轴的取值范围 [lo, hi)；无约束返回 null */
function axisRange(sets, pick) {
  let lo = Infinity, hi = -Infinity;
  for (const s of sets) {
    if (!s || s.size === 0) continue;
    for (const kk of s) {
      const p = kk.split(',');
      const v = pick(+p[0], +p[1]);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v + 1);
    }
  }
  return hi > lo ? [lo, hi] : null;
}

function intersectRange(a, b) {
  if (!a) return b;
  if (!b) return a;
  const lo = Math.max(a[0], b[0]);
  const hi = Math.min(a[1], b[1]);
  return hi > lo ? [lo, hi] : [0, 0];
}

/**
 * 重建实体。
 * @param {object} masks {front:Set, top:Set, left:Set}（"u,v" 字符串集合）
 * @param {Set<string>} carve 被“挖”掉的体素（"i,j,k"）
 * @returns {{voxels:Set, over:{front:Set,top:Set,left:Set}, under:object, stats:object}}
 */
export function reconstructHull(masks, carve = new Set()) {
  const front = masks.front || new Set();
  const top = masks.top || new Set();
  const left = masks.left || new Set();

  const over = { front: new Set(), top: new Set(), left: new Set() };
  const under = { front: new Set(), top: new Set(), left: new Set() };
  const voxels = new Set();

  const anyPainted = front.size || top.size || left.size;
  if (!anyPainted) {
    return { voxels, over, under, stats: { voxels: 0, over: 0, under: 0 } };
  }

  // 各轴范围：i 受 front(u)+top(u) 约束；j 受 front(v)+left(v)；k 受 top(v)+left(u)
  const uOf = (u, v) => u;
  const vOf = (u, v) => v;
  let ri = intersectRange(axisRange([front], uOf), axisRange([top], uOf));
  let rj = intersectRange(axisRange([front], vOf), axisRange([left], vOf));
  let rk = intersectRange(axisRange([top], vOf), axisRange([left], uOf));
  if (!ri) ri = [0, DEFAULT_DEPTH];
  if (!rj) rj = [0, DEFAULT_DEPTH];
  if (!rk) rk = [0, DEFAULT_DEPTH];
  if (ri[1] <= ri[0] || rj[1] <= rj[0] || rk[1] <= rk[0]) {
    // 视图互相矛盾到没有任何交集
    return { voxels, over, under, stats: { voxels: 0, over: 0, under: 0, contradiction: true } };
  }

  for (let i = ri[0]; i < ri[1]; i++) {
    for (let j = rj[0]; j < rj[1]; j++) {
      if (front.size && !front.has(cellKey(i, j))) continue;
      for (let k = rk[0]; k < rk[1]; k++) {
        if (top.size && !top.has(cellKey(i, k))) continue;
        if (left.size && !left.has(cellKey(k, j))) continue;
        const vk = `${i},${j},${k}`;
        if (carve.has(vk)) continue;
        voxels.add(vk);
      }
    }
  }

  // 实体在三个视图上的投影蒙版
  const proj = { front: new Set(), top: new Set(), left: new Set() };
  for (const s of voxels) {
    const p = s.split(',');
    const i = +p[0], j = +p[1], k = +p[2];
    proj.front.add(cellKey(i, j));
    proj.top.add(cellKey(i, k));
    proj.left.add(cellKey(k, j));
  }

  // over：涂了但实体投影不到（矛盾）；under：未涂视图上实体的投影（自动推导建议）
  for (const id of ['front', 'top', 'left']) {
    const painted = id === 'front' ? front : id === 'top' ? top : left;
    if (painted.size) {
      for (const c of painted) if (!proj[id].has(c)) over[id].add(c);
    } else {
      for (const c of proj[id]) under[id].add(c);
    }
  }

  return {
    voxels, over, under,
    stats: {
      voxels: voxels.size,
      over: over.front.size + over.top.size + over.left.size,
      under: under.front.size + under.top.size + under.left.size,
    },
  };
}

/** 沿某视图的一条射线，返回其穿过的所有体素 key（"i,j,k"） */
export function rayCells(viewId, u, v) {
  const out = [];
  if (viewId === 'front') {           // (i=u, j=v)，沿 k
    for (let k = 0; k < DN; k++) out.push(`${u},${v},${k}`);
  } else if (viewId === 'top') {      // (i=u, k=v)，沿 j
    for (let j = 0; j < DN; j++) out.push(`${u},${j},${v}`);
  } else {                            // left: (k=u, j=v)，沿 i
    for (let i = 0; i < DN; i++) out.push(`${i},${v},${u}`);
  }
  return out;
}

/**
 * 体素集合 → 积木（长方体）列表：贪心覆盖。
 * 保证 boxesToVoxels(结果) 与原集合一致（有测试覆盖）。
 */
export function boxesFromVoxels(voxels) {
  const rem = new Set(voxels);
  const has = (i, j, k) => rem.has(`${i},${j},${k}`);
  const boxes = [];
  while (rem.size) {
    // 取剩余体素中 (j,k,i) 字典序最小者作种子
    let seed = null;
    for (const s of rem) {
      const p = s.split(',');
      const c = { i: +p[0], j: +p[1], k: +p[2] };
      if (!seed || c.j < seed.j || (c.j === seed.j && (c.k < seed.k || (c.k === seed.k && c.i < seed.i)))) seed = c;
    }
    const { i: i0, j: j0, k: k0 } = seed;
    // 先沿 i 延展
    let i1 = i0;
    while (has(i1 + 1, j0, k0)) i1++;
    // 再沿 j 延展（要求整条 i-run 都在）
    let j1 = j0;
    outer: while (true) {
      for (let i = i0; i <= i1; i++) if (!has(i, j1 + 1, k0)) break outer;
      j1++;
    }
    // 最后沿 k 延展（要求整个 i×j 板都在）
    let k1 = k0;
    outer2: while (true) {
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++)
          if (!has(i, j, k1 + 1)) break outer2;
      k1++;
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (let k = k0; k <= k1; k++) rem.delete(`${i},${j},${k}`);
    boxes.push({
      x: i0 / GRID, y: j0 / GRID, z: k0 / GRID,
      w: (i1 - i0 + 1) / GRID, h: (j1 - j0 + 1) / GRID, d: (k1 - k0 + 1) / GRID,
    });
  }
  return boxes;
}
