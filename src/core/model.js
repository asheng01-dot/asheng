// ============================================================
// model.js —— 积木（长方体）模型 与 体素化
// 世界坐标约定（与 three.js 一致）：
//   x = 长度（左右，向右为正）
//   y = 高度（上下，向上为正）
//   z = 深度（前后，向前为正，即朝向主视图观察者）
// 体素网格：GRID = 每世界单位的格子数（吸附步长 = 1/GRID = 0.5）
// 体素 (i,j,k) 占据世界空间 [i/GRID, (i+1)/GRID) × ... 
// ============================================================

export const GRID = 2;          // 吸附步长 0.5 世界单位
export const MAX_CELLS = 32;    // 每轴最大体素数（= 16 世界单位）
export const CELL = 1 / GRID;   // 体素边长（世界单位）

/** 把一个数值吸附到 0.5 网格 */
export function snap(v) {
  const r = Math.round(v * GRID) / GRID;
  return Object.is(r, -0) ? 0 : r; // 避免 -0
}

/** 规范化一个积木定义：{x,y,z,w,h,d}，x/y/z 为最小角点，w=长(x) h=高(y) d=深(z) */
export function normalizeBox(b) {
  const x = Math.max(0, snap(b.x));
  const y = Math.max(0, snap(b.y));
  const z = Math.max(0, snap(b.z));
  const w = Math.max(CELL, snap(b.w));
  const h = Math.max(CELL, snap(b.h));
  const d = Math.max(CELL, snap(b.d));
  return { x, y, z, w, h, d };
}

export const key = (i, j, k) => `${i},${j},${k}`;

export function parseKey(s) {
  const p = s.split(',');
  return { i: +p[0], j: +p[1], k: +p[2] };
}

/** 积木在体素网格上占据的范围（整数格子，max 为开区间） */
export function boxCellRange(b) {
  const nb = normalizeBox(b);
  return {
    i0: Math.round(nb.x * GRID), i1: Math.min(MAX_CELLS, Math.round((nb.x + nb.w) * GRID)),
    j0: Math.round(nb.y * GRID), j1: Math.min(MAX_CELLS, Math.round((nb.y + nb.h) * GRID)),
    k0: Math.round(nb.z * GRID), k1: Math.min(MAX_CELLS, Math.round((nb.z + nb.d) * GRID)),
  };
}

/** 积木列表 → 体素集合（按顺序：op!=='sub' 加料，op==='sub' 挖掉） */
export function boxesToVoxels(boxes) {
  const vox = new Set();
  for (const b of boxes) {
    const { i0, i1, j0, j1, k0, k1 } = boxCellRange(b);
    const sub = b.op === 'sub';
    for (let i = i0; i < i1; i++)
      for (let j = j0; j < j1; j++)
        for (let k = k0; k < k1; k++) {
          if (sub) vox.delete(key(i, j, k));
          else vox.add(key(i, j, k));
        }
  }
  return vox;
}

/** 体素集合的包围盒（max 为开区间）；空模型返回 null */
export function voxelBounds(voxels) {
  if (!voxels || voxels.size === 0) return null;
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity, k0 = Infinity, k1 = -Infinity;
  for (const s of voxels) {
    const { i, j, k } = parseKey(s);
    if (i < i0) i0 = i;
    if (i + 1 > i1) i1 = i + 1;
    if (j < j0) j0 = j;
    if (j + 1 > j1) j1 = j + 1;
    if (k < k0) k0 = k;
    if (k + 1 > k1) k1 = k + 1;
  }
  return { i0, i1, j0, j1, k0, k1 };
}

// 六个面方向：[di, dj, dk, 名称]
const DIRS = [
  [1, 0, 0, 'px'], [-1, 0, 0, 'nx'],
  [0, 1, 0, 'py'], [0, -1, 0, 'ny'],
  [0, 0, 1, 'pz'], [0, 0, -1, 'nz'],
];

/** 体素集合的外表面（单元面）列表：被相邻体素遮住的面不输出 */
export function surfaceFaces(voxels) {
  const faces = [];
  for (const s of voxels) {
    const { i, j, k } = parseKey(s);
    for (const [di, dj, dk, dir] of DIRS) {
      if (!voxels.has(key(i + di, j + dj, k + dk))) faces.push({ i, j, k, dir });
    }
  }
  return faces;
}

/** 判断体素 (i,j,k) 是否落在积木 b 内 */
export function boxContainsVoxel(b, i, j, k) {
  const r = boxCellRange(b);
  return i >= r.i0 && i < r.i1 && j >= r.j0 && j < r.j1 && k >= r.k0 && k < r.k1;
}

// ------------------------------------------------------------
// 圆柱基元：{axis:'x'|'y'|'z', a0,a1(轴范围,格,开), c1,c2(另两轴圆心,格,可.5), r(半径,格,可.5), op:'add'|'sub'}
// 体素判定 = 格中心落在圆内且轴范围内
// ------------------------------------------------------------

/** 圆柱包含的体素集合 */
export function cylVoxels(cy) {
  const out = new Set();
  const r2 = cy.r * cy.r;
  const a0 = Math.max(0, Math.floor(cy.a0));
  const a1 = Math.min(MAX_CELLS, Math.ceil(cy.a1));
  const o0 = Math.max(0, Math.floor(cy.c1 - cy.r - 1));
  const o1 = Math.min(MAX_CELLS, Math.ceil(cy.c1 + cy.r + 1));
  const p0 = Math.max(0, Math.floor(cy.c2 - cy.r - 1));
  const p1 = Math.min(MAX_CELLS, Math.ceil(cy.c2 + cy.r + 1));
  for (let a = a0; a < a1; a++) {
    for (let u = o0; u < o1; u++) {
      const du = u + 0.5 - cy.c1;
      for (let v = p0; v < p1; v++) {
        const dv = v + 0.5 - cy.c2;
        if (du * du + dv * dv <= r2) {
          if (cy.axis === 'x') out.add(key(a, u, v));
          else if (cy.axis === 'y') out.add(key(u, a, v));
          else out.add(key(u, v, a));
        }
      }
    }
  }
  return out;
}

/** 积木 + 圆柱（加/减）→ 最终体素集合
 *  顺序语义：先把所有「加料」（积木 ∪ 圆柱）并起来，再统一减去所有「减料」。
 *  这样「圆柱本体 + 矩形挖槽」不会因为先后顺序被重新填满。 */
export function evalSolid(boxes, cyls) {
  const vox = new Set();
  for (const b of boxes || []) {
    if (b.op === 'sub') continue;
    const { i0, i1, j0, j1, k0, k1 } = boxCellRange(b);
    for (let i = i0; i < i1; i++)
      for (let j = j0; j < j1; j++)
        for (let k = k0; k < k1; k++) vox.add(key(i, j, k));
  }
  for (const cy of cyls || []) {
    if (cy.op === 'sub') continue;
    for (const s of cylVoxels(cy)) vox.add(s);
  }
  for (const b of boxes || []) {
    if (b.op !== 'sub') continue;
    const { i0, i1, j0, j1, k0, k1 } = boxCellRange(b);
    for (let i = i0; i < i1; i++)
      for (let j = j0; j < j1; j++)
        for (let k = k0; k < k1; k++) vox.delete(key(i, j, k));
  }
  for (const cy of cyls || []) {
    if (cy.op !== 'sub') continue;
    for (const s of cylVoxels(cy)) vox.delete(s);
  }
  return vox;
}

/** 积木的显示文字，例如 “#2 位置(1, 0.5, 0) 尺寸 2×1×0.5” */
export function boxLabel(b, idx) {
  const nb = normalizeBox(b);
  return `#${idx + 1}  位置(${nb.x}, ${nb.y}, ${nb.z})  尺寸 ${nb.w}×${nb.h}×${nb.d}`;
}
