// ============================================================
// interpret.js —— 阶段3 核心：让工具“读懂”线画
//
// 在剪影填充的基础上，对每个视图的每个闭合区域做
// “是材料 还是 孔”的假设搜索，裁判 = 图线级完全匹配：
//   重建实体的投影图线（实线/虚线）必须与底图提取的实线/虚线逐单元吻合，
//   剪影也必须逐格吻合。只有能同时解释所有视图全部线（含虚线）的假设才被接受。
//
// 例：桥洞块——俯视图中间的闭合区域若当材料，主视图的两条竖虚线无法解释；
//     当孔则三视图全部线一一吻合 → 自动判孔，零校对。
//     凹槽块——把主视图凹槽区当孔会丢失主视图内部实线 → 假设被否决（不误判）。
//
// 输入 extracted（视图坐标）：{viewId: {solid, dashed, sil:Set, regions:Array<Set>}}
// ============================================================

import { reconstructHull, DN, rayCells } from './reconstruct.js';
import { computeViewLines } from './projection.js';
import { unitEdges } from './lines.js';
import { voxelBounds } from './model.js';

const VIEWS = ['front', 'top', 'left'];
const RAY_AXIS = { front: 'k', top: 'j', left: 'i' };

/**
 * 模型图线（包围盒相对坐标）→ 画布坐标（与底图/提取线同系）。
 * front/left：row = DN - j0 - y；top：row = k0 + y；col 加各自基址。
 */
export function viewSegsToCanvas(viewId, b, segs, dn = DN) {
  return segs.map((s) => {
    if (viewId === 'top') {
      return { x1: b.i0 + s.x1, y1: b.k0 + s.y1, x2: b.i0 + s.x2, y2: b.k0 + s.y2 };
    }
    if (viewId === 'left') {
      return { x1: b.k0 + s.x1, y1: dn - 1 - b.j0 - s.y1, x2: b.k0 + s.x2, y2: dn - 1 - b.j0 - s.y2 };
    }
    return { x1: b.i0 + s.x1, y1: dn - 1 - b.j0 - s.y1, x2: b.i0 + s.x2, y2: dn - 1 - b.j0 - s.y2 };
  });
}

function projCells(voxels) {
  const proj = { front: new Set(), top: new Set(), left: new Set() };
  for (const s of voxels) {
    const p = s.split(',');
    proj.front.add(`${p[0]},${p[1]}`);
    proj.top.add(`${p[0]},${p[2]}`);
    proj.left.add(`${p[2]},${p[1]}`);
  }
  return proj;
}
function setEq(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/**
 * 图线级匹配：返回总分与每视图明细。
 * @param {object} masks 当前蒙版（剪影吻合度与蒙版比，而非与泛洪剪影比——泛洪剪影含孔）
 * per[v] = {inter 匹配线数, sym 差异线数, silOk 剪影是否吻合, total 底图线数}
 */
export function matchScore(voxels, extracted, masks, dn = DN) {
  const proj = projCells(voxels);
  const b = voxelBounds(voxels);
  let score = 0;
  const per = {};
  for (const v of VIEWS) {
    const ex = extracted[v];
    if (!ex || ex.skipLines) continue; // 曲面视图：只提供剪影约束，不参与图线裁判
    const lv = computeViewLines(voxels, v);
    // 模型线转到画布坐标，与提取线（画布坐标）同系比较
    const meV = unitEdges(viewSegsToCanvas(v, b, lv.visible, dn));
    const meH = unitEdges(viewSegsToCanvas(v, b, lv.hidden, dn));
    const seV = unitEdges(ex.solid);
    const seH = unitEdges(ex.dashed);
    // 虚线端点天然有 ±1 划的不确定度 → 容差匹配；实线严格匹配
    const expand = (set) => {
      const out = new Set(set);
      for (const e of set) {
        const p = e.split('|');
        out.add(`${p[0]}|${p[1]}|${+p[2] - 1}`);
        out.add(`${p[0]}|${p[1]}|${+p[2] + 1}`);
      }
      return out;
    };
    const seHx = expand(seH);
    const meHx = expand(meH);
    let inter = 0, sym = 0;
    for (const e of meV) { if (seV.has(e)) inter++; else sym++; }
    for (const e of seV) if (!meV.has(e)) sym++;
    for (const e of meH) { if (seHx.has(e)) inter++; else sym++; }
    for (const e of seH) if (!meHx.has(e)) sym++;
    const ref = masks && masks[v] ? masks[v] : ex.sil;
    const silOk = setEq(proj[v], ref);
    score += inter - 2 * sym + (silOk ? 0 : -200);
    per[v] = { inter, sym, silOk, total: seV.size + seH.size };
  }
  return { score, per };
}

/**
 * 自动解释：剪影填充 + 逐区域假设搜索（孔 / 挖近半 / 挖远半），裁判 = 图线级匹配。
 * @param {object} extracted 视图坐标 {viewId:{solid,dashed,sil,regions}}
 * @returns {{masks, carve:Set, voxels:Set, score, per}}
 */
export function interpret(extracted, opts = {}) {
  const dn = opts.dn ?? DN;
  const masks = { front: new Set(), top: new Set(), left: new Set() };
  for (const v of VIEWS) if (extracted[v]) masks[v] = new Set(extracted[v].sil);
  let carve = new Set();
  let cur = reconstructHull(masks, carve);
  let best = matchScore(cur.voxels, extracted, masks, dn);

  const tried = new Set();
  for (let pass = 0; pass < 4; pass++) {
    const baseHull = reconstructHull(masks, carve).voxels;
    const hb = voxelBounds(baseHull);
    let bestTrial = null; // 本轮所有假设中的最优者（避免贪心顺序陷阱）
    if (!hb) break;
    for (const v of VIEWS) {
      const ex = extracted[v];
      if (!ex || ex.skipLines) continue; // 曲面视图不产生孔/挖假设
      const wAxis = RAY_AXIS[v];
      const w0 = wAxis === 'k' ? hb.k0 : wAxis === 'j' ? hb.j0 : hb.i0;
      const w1 = wAxis === 'k' ? hb.k1 : wAxis === 'j' ? hb.j1 : hb.i1;
      const mid = Math.round((w0 + w1) / 2);
      for (let ri = 0; ri < ex.regions.length; ri++) {
        const region = ex.regions[ri];
        let overlap = 0;
        for (const c of region) if (masks[v].has(c)) overlap++;
        if (overlap < region.size * 0.6) continue;
        const consider = (key, apply, voxels) => {
          if (tried.has(key) || !voxels.size) return;
          tried.add(key);
          const sc = matchScore(voxels, extracted, apply.masks, dn);
          if (sc.score > (bestTrial ? bestTrial.sc.score : best.score)) bestTrial = { apply, voxels, sc };
        };
        // 假设1：孔（从蒙版移除）
        {
          const nm = new Set(masks[v]);
          for (const c of region) nm.delete(c);
          const trial = { front: masks.front, top: masks.top, left: masks.left };
          trial[v] = nm;
          consider(`${v}#${ri}#hole`, { masks: trial, carve }, reconstructHull(trial, carve).voxels);
        }
        // 假设2/3：沿视线挖去近半 / 远半（盲凹槽/盲孔）
        for (const half of ['near', 'far']) {
          const cv = new Set(carve);
          for (const cc of region) {
            const p = cc.split(',');
            for (const key of rayCells(v, +p[0], +p[1])) {
              const q = key.split(',');
              const w = wAxis === 'k' ? +q[2] : wAxis === 'j' ? +q[1] : +q[0];
              if ((half === 'near') === (w >= mid)) cv.add(key);
            }
          }
          consider(`${v}#${ri}#${half}`, { masks, carve: cv }, reconstructHull(masks, cv).voxels);
        }
      }
    }
    if (!bestTrial) break;
    masks.front = bestTrial.apply.masks.front;
    masks.top = bestTrial.apply.masks.top;
    masks.left = bestTrial.apply.masks.left;
    carve = bestTrial.apply.carve;
    cur = reconstructHull(masks, carve);
    best = bestTrial.sc;
  }
  return { masks, carve, voxels: cur.voxels, score: best.score, per: best.per };
}
