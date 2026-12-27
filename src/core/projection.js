// ============================================================
// projection.js —— 三视图投影核心算法（体素 → 工程图线）
//
// 第一角投影（GB），世界坐标 y 向上、+z 为物体前方：
//   主视图 front：从 +z 向 -z 看。屏幕右 = +x，屏幕上 = +y
//   俯视图 top  ：从 +y 向下看。屏幕右 = +x，屏幕上 = -z（上方是物体后方）
//   左视图 left ：从 -x 向 +x 看。屏幕右 = +z（右方是物体前方），屏幕上 = +y
//
// 图线生成规则（对轴对齐体素并集是精确的）：
//   1. 轮廓（可见）  ：占用格与空格之间的边界
//   2. 前表面台阶（可见）：相邻两列“首命中深度 D”不同 —— 迎面可见的立面
//   3. 后表面台阶（虚线）：相邻两列“末命中深度 L”不同 —— 背面高差棱线
//   4. 内部空腔面（虚线）：一条投影射线中段出现空腔时，空腔两端的内壁
//      投影为该格子区域，其边界中不与邻格同深度内壁相连的部分画虚线
//   最后：共线区间归并；虚线中与可见线重合的部分被剔除。
//
// 每个视图输出“格子坐标”(u, v)，v 向上，线段端点均为整数。
// ============================================================

import { voxelBounds } from './model.js';

// 视图定义：u/v/w 取体素轴 'i'(x) 'j'(y) 'k'(z)；w 为视线轴
// wSign = +1：观察者在 w 轴负侧（沿 w 递增方向看）；-1：观察者在正侧
// vSign = -1：屏幕 v 轴与体素轴反向
export const VIEW_DEFS = {
  front: { u: 'i', v: 'j', w: 'k', wSign: -1, vSign: 1, label: '主视图' },
  top:   { u: 'i', v: 'k', w: 'j', wSign: -1, vSign: -1, label: '俯视图' },
  left:  { u: 'k', v: 'j', w: 'i', wSign: 1,  vSign: 1, label: '左视图' },
  // 扩展视图（剖视/断面用）：
  right:  { u: 'k', uSign: -1, v: 'j', w: 'i', wSign: -1, vSign: 1, label: '右视方向' },
  bottom: { u: 'i', v: 'k', w: 'j', wSign: 1, vSign: 1, label: '仰视方向' },
  back:   { u: 'i', uSign: -1, v: 'j', w: 'k', wSign: 1, vSign: 1, label: '后视方向' },
};

export const VIEW_IDS = ['front', 'top', 'left'];

function axisBase(bounds, axis) {
  if (axis === 'i') return bounds.i0;
  if (axis === 'j') return bounds.j0;
  return bounds.k0;
}
function axisSize(bounds, axis) {
  if (axis === 'i') return bounds.i1 - bounds.i0;
  if (axis === 'j') return bounds.j1 - bounds.j0;
  return bounds.k1 - bounds.k0;
}

// ---------- 区间集合工具 ----------

function makeSegMap() { return new Map(); } // `${'v'|'h'}|${coord}` -> [[a,b],...]
function addInterval(map, orient, coord, a, b) {
  const kk = `${orient}|${coord}`;
  let list = map.get(kk);
  if (!list) map.set(kk, (list = []));
  list.push([a, b]);
}
function mergeIntervals(list) {
  list.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const out = [];
  for (const [a, b] of list) {
    if (out.length && a <= out[out.length - 1][1]) {
      out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    } else out.push([a, b]);
  }
  return out;
}
function subtractIntervals(hidList, visList) {
  let cur = hidList;
  for (const [a, b] of visList) {
    const next = [];
    for (const [c, d] of cur) {
      if (d <= a || c >= b) { next.push([c, d]); continue; }
      if (c < a) next.push([c, a]);
      if (d > b) next.push([b, d]);
    }
    cur = next;
  }
  return cur;
}

/**
 * 计算单个视图的全部图线。
 * @param {Set<string>} voxels 体素集合（"i,j,k"）
 * @param {'front'|'top'|'left'} viewId
 * @returns {{U:number,V:number,visible:Array<{x1,y1,x2,y2}>,hidden:Array,label:string}}
 */
/**
 * 视图深度图：D=前表面深度、L=后表面深度、gapFaces=中段空腔内壁深度集合。
 * 供图线计算与圆柱解析投影共用。
 */
export function depthMaps(voxels, viewId) {
  const def = VIEW_DEFS[viewId];
  const bounds = voxelBounds(voxels);
  if (!bounds) {
    return { U: 0, V: 0, W: 0, occ: null, D: null, L: null, gapFaces: null, def, bounds: null, wSign: def.wSign };
  }
  const U = axisSize(bounds, def.u);
  const V = axisSize(bounds, def.v);
  const W = axisSize(bounds, def.w);
  const uBase = axisBase(bounds, def.u);
  const vBase = axisBase(bounds, def.v);
  const wBase = axisBase(bounds, def.w);
  const wSign = def.wSign;

  // 深度换算：run [t1,t2) 为一段连续占用（t 是沿视线轴的格子序号，0..W-1）
  const nearS = (t1, t2) => (wSign > 0 ? t1 : W - t2);
  const farS = (t1, t2) => (wSign > 0 ? t2 : W - t1);

  // 1) 按列收集视线轴格子号
  const colTs = new Array(U * V);
  for (const s of voxels) {
    const p = s.split(',');
    const i = +p[0], j = +p[1], k = +p[2];
    const av = def.u === 'i' ? i : def.u === 'j' ? j : k;
    const bv = def.v === 'i' ? i : def.v === 'j' ? j : k;
    const cv = def.w === 'i' ? i : def.w === 'j' ? j : k;
    const uu0 = av - uBase;
    const uu = def.uSign === -1 ? U - 1 - uu0 : uu0;
    const vRaw = bv - vBase;
    const vv = def.vSign === -1 ? V - 1 - vRaw : vRaw;
    const idx = vv * U + uu;
    (colTs[idx] || (colTs[idx] = [])).push(cv - wBase);
  }

  // 2) 每列求占用 run，得到 D / L / 空腔内壁深度集合
  const occ = new Uint8Array(U * V);
  const D = new Int16Array(U * V);
  const L = new Int16Array(U * V);
  const gapFaces = new Array(U * V); // Set<s> —— 该列中段的内壁深度

  for (let idx = 0; idx < U * V; idx++) {
    const ts = colTs[idx];
    if (!ts) continue;
    ts.sort((a, b) => a - b);
    // 提取 run（ts 来自 Set，严格递增无重复）
    const runs = [];
    let a = ts[0], b = ts[0] + 1;
    for (let n = 1; n < ts.length; n++) {
      if (ts[n] === b) { b++; continue; }
      runs.push([a, b]);
      a = ts[n]; b = ts[n] + 1;
    }
    runs.push([a, b]);

    occ[idx] = 1;
    // 注意方向：wSign>0 时 runs[0] 离观察者最近；wSign<0 时相反（t 大者更近）
    const firstHit = wSign > 0 ? runs[0] : runs[runs.length - 1];
    const lastHit = wSign > 0 ? runs[runs.length - 1] : runs[0];
    D[idx] = nearS(firstHit[0], firstHit[1]);
    L[idx] = farS(lastHit[0], lastHit[1]);
    for (let r = 0; r + 1 < runs.length; r++) {
      // 中段空腔：夹住空腔的两个内壁（朝向随观察方向镜像）都是不可见面上
      const ra = runs[r], rb = runs[r + 1];
      let set = gapFaces[idx];
      if (!set) gapFaces[idx] = set = new Set();
      set.add(wSign > 0 ? farS(ra[0], ra[1]) : nearS(ra[0], ra[1]));
      set.add(wSign > 0 ? nearS(rb[0], rb[1]) : farS(rb[0], rb[1]));
    }
  }
  return { U, V, W, occ, D, L, gapFaces, def, bounds, uBase, vBase, wBase, wSign, nearS, farS };
}

/**
 * 计算单个视图的全部图线。
 * @param {Set<string>} voxels 体素集合（"i,j,k"）
 * @param {'front'|'top'|'left'} viewId
 * @returns {{U:number,V:number,visible:Array<{x1,y1,x2,y2}>,hidden:Array,label:string}}
 */
export function computeViewLines(voxels, viewId) {
  const def = VIEW_DEFS[viewId];
  const dm = depthMaps(voxels, viewId);
  const { U, V, occ, D, L, gapFaces } = dm;
  const empty = { U: 0, V: 0, visible: [], hidden: [], label: def.label };
  if (!occ) return empty;

  const visH = makeSegMap(), visV = makeSegMap();
  const hidH = makeSegMap(), hidV = makeSegMap();

  // 3) 轮廓 / 前后表面台阶
  for (let vv = 0; vv < V; vv++) {
    for (let uu = 0; uu < U; uu++) {
      const idx = vv * U + uu;
      if (!occ[idx]) continue;
      const d = D[idx], l = L[idx];

      const hasR = uu + 1 < U && occ[idx + 1];
      const hasL = uu - 1 >= 0 && occ[idx - 1];
      const hasU = vv + 1 < V && occ[idx + U];
      const hasD = vv - 1 >= 0 && occ[idx - U];
      if (!hasR) addInterval(visV, 'v', uu + 1, vv, vv + 1);
      if (!hasL) addInterval(visV, 'v', uu, vv, vv + 1);
      if (!hasU) addInterval(visH, 'h', vv + 1, uu, uu + 1);
      if (!hasD) addInterval(visH, 'h', vv, uu, uu + 1);

      if (hasR) {
        const o = idx + 1;
        if (D[o] !== d) addInterval(visV, 'v', uu + 1, vv, vv + 1);
        if (L[o] !== l) addInterval(hidV, 'v', uu + 1, vv, vv + 1);
      }
      if (hasU) {
        const o = idx + U;
        if (D[o] !== d) addInterval(visH, 'h', vv + 1, uu, uu + 1);
        if (L[o] !== l) addInterval(hidH, 'h', vv + 1, uu, uu + 1);
      }
    }
  }

  // 4) 内部空腔内壁的边界（虚线）：邻格若在同一深度也有内壁则视为连续，不出线
  const hasFace = (idx2, s) => idx2 >= 0 && idx2 < U * V && gapFaces[idx2] && gapFaces[idx2].has(s);
  for (let vv = 0; vv < V; vv++) {
    for (let uu = 0; uu < U; uu++) {
      const idx = vv * U + uu;
      const set = gapFaces[idx];
      if (!set) continue;
      for (const s of set) {
        // 四个方向：邻格不存在（视图边界）或没有同深度内壁 → 出虚线段
        // （视图边界处的虚线随后会被可见轮廓线剔除）
        if (uu - 1 < 0 || !hasFace(idx - 1, s)) addInterval(hidV, 'v', uu, vv, vv + 1);
        if (uu + 1 >= U || !hasFace(idx + 1, s)) addInterval(hidV, 'v', uu + 1, vv, vv + 1);
        if (vv - 1 < 0 || !hasFace(idx - U, s)) addInterval(hidH, 'h', vv, uu, uu + 1);
        if (vv + 1 >= V || !hasFace(idx + U, s)) addInterval(hidH, 'h', vv + 1, uu, uu + 1);
      }
    }
  }

  // 5) 归并 + 虚线剔除与可见线重合的部分 + 转成线段
  const visible = [];
  const hidden = [];
  const visByKey = new Map();
  for (const [map, orient] of [[visV, 'v'], [visH, 'h']]) {
    for (const [kk, list] of map) {
      const merged = mergeIntervals(list);
      visByKey.set(`${orient}|${kk}`, merged);
      for (const [p, q] of merged) pushSeg(visible, kk, p, q);
    }
  }
  for (const [map, orient] of [[hidV, 'v'], [hidH, 'h']]) {
    for (const [kk, list] of map) {
      const merged = mergeIntervals(list);
      const vis = visByKey.get(`${orient}|${kk}`) || [];
      for (const [p, q] of subtractIntervals(merged, vis)) pushSeg(hidden, kk, p, q);
    }
  }

  return { U, V, visible, hidden, label: def.label };
}

function pushSeg(out, mapKey, a, b) {
  const sep = mapKey.indexOf('|');
  const orient = mapKey.slice(0, sep);
  const coord = +mapKey.slice(sep + 1);
  if (orient === 'v') out.push({ x1: coord, y1: a, x2: coord, y2: b });
  else out.push({ x1: a, y1: coord, x2: b, y2: coord });
}

/** 一次算出三个视图 */
export function computeAllViews(voxels) {
  const views = {};
  for (const id of VIEW_IDS) views[id] = computeViewLines(voxels, id);
  return views;
}

/**
 * 体素格 → 某视图的格子坐标 (u,v)（与 computeViewLines 内部映射一致）。
 * @param {string} viewId
 * @param {object} bounds voxelBounds 结果（须与所投影集合一致）
 */
export function viewCellOf(viewId, bounds, i, j, k) {
  const def = VIEW_DEFS[viewId];
  const U = axisSize(bounds, def.u);
  const V = axisSize(bounds, def.v);
  const av = def.u === 'i' ? i : def.u === 'j' ? j : k;
  const bv = def.v === 'i' ? i : def.v === 'j' ? j : k;
  const ur = av - axisBase(bounds, def.u);
  const vr = bv - axisBase(bounds, def.v);
  return [
    def.uSign === -1 ? U - 1 - ur : ur,
    def.vSign === -1 ? V - 1 - vr : vr,
  ];
}

/**
 * 2D 格子区域（Set<"u,v">）→ 合并后的轮廓线段（断面图轮廓用）。
 * @returns {Array<{x1,y1,x2,y2}>}
 */
export function cellsOutline(cells) {
  const visH = makeSegMap(), visV = makeSegMap();
  const has = (u, v) => cells.has(`${u},${v}`);
  for (const kk of cells) {
    const p = kk.split(',');
    const u = +p[0], v = +p[1];
    if (!has(u + 1, v)) addInterval(visV, 'v', u + 1, v, v + 1);
    if (!has(u - 1, v)) addInterval(visV, 'v', u, v, v + 1);
    if (!has(u, v + 1)) addInterval(visH, 'h', v + 1, u, u + 1);
    if (!has(u, v - 1)) addInterval(visH, 'h', v, u, u + 1);
  }
  const out = [];
  for (const [map, orient] of [[visV, 'v'], [visH, 'h']]) {
    for (const [kk, list] of map) {
      for (const [a, b] of mergeIntervals(list)) pushSeg(out, kk, a, b);
    }
  }
  return out;
}
