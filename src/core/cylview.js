// ============================================================
// cylview.js —— 圆柱基元的解析投影：真圆 / 真切线 + 可见性判定
//
// 圆柱基元：{axis:'x'|'y'|'z', a0,a1(轴范围,格), c1,c2(另两轴圆心,格,可.5), r(半径,格), op:'add'|'sub'}
//   另两轴顺序：x→(y,z)  y→(x,z)  z→(x,y)
//
// 每个视图产出：
//   elements  ：{kind:'circle',u,v,r,visible} 或 {kind:'edge',x1,y1,x2,y2,visible}（切线/端面线）
//   footprints：圆柱在该视图的占据区域（用于抑制体素阶梯线）
// 可见性用 depthMaps 的 D/L/occ 采样判定（容差以格为单位）。
// ============================================================

import { depthMaps } from './projection.js';
import { voxelBounds } from './model.js';

const AXIS_OTHER = { x: ['j', 'k'], y: ['i', 'k'], z: ['i', 'j'] };
const AXIS_CELL = { x: 'i', y: 'j', z: 'k' };

function baseOf(bounds, axis) {
  return axis === 'i' ? bounds.i0 : axis === 'j' ? bounds.j0 : bounds.k0;
}

/** 浮点体素坐标 → 视图浮点格子坐标 (u,v) */
function mapFloat(def, bounds, U, V, fi, fj, fk) {
  const val = (a) => (a === 'i' ? fi : a === 'j' ? fj : fk);
  const ur = val(def.u) - baseOf(bounds, def.u);
  const vr = val(def.v) - baseOf(bounds, def.v);
  return [
    def.uSign === -1 ? U - 1 - ur : ur,
    def.vSign === -1 ? V - 1 - vr : vr,
  ];
}

/**
 * @param {Array} cyls 圆柱基元列表
 * @param {Set<string>} voxels 当前实体体素（可见性采样用）
 * @param {string} viewId
 */
export function computeCylElements(cyls, voxels, viewId) {
  const elements = [];
  const footprints = [];
  if (!cyls || cyls.length === 0) return { elements, footprints };
  const dm = depthMaps(voxels, viewId);
  if (!dm.occ) return { elements, footprints };
  const { U, V, occ, D, L, def, bounds, wSign, W } = dm;
  const dAt = (u, v) => {
    const cu = Math.min(U - 1, Math.max(0, Math.round(u)));
    const cv = Math.min(V - 1, Math.max(0, Math.round(v)));
    const idx = cv * U + cu;
    return occ[idx] ? D[idx] : -1;
  };
  const lAt = (u, v) => {
    const cu = Math.min(U - 1, Math.max(0, Math.round(u)));
    const cv = Math.min(V - 1, Math.max(0, Math.round(v)));
    const idx = cv * U + cu;
    return occ[idx] ? L[idx] : -1;
  };
  const oAt = (u, v) => {
    const cu = Math.round(u), cv = Math.round(v);
    if (cu < 0 || cu >= U || cv < 0 || cv >= V) return 0;
    return occ[cv * U + cu];
  };

  for (const cy of cyls) {
    const A = AXIS_CELL[cy.axis];
    const [o1, o2] = AXIS_OTHER[cy.axis];
    const sub = cy.op === 'sub';

    if (A === def.w) {
      // 轴线 ∥ 视线 → 圆
      const p = { i: 0, j: 0, k: 0 };
      p[o1] = cy.c1; p[o2] = cy.c2;
      const [cu, cv] = mapFloat(def, bounds, U, V, p.i, p.j, p.k);
      const t0 = cy.a0 - baseOf(bounds, def.w);
      const t1 = cy.a1 - baseOf(bounds, def.w);
      const sNearCap = wSign > 0 ? t0 : W - t1;
      const dIn = dAt(cu, cv);
      const dOut = dAt(cu + cy.r + 1.2, cv);
      const dRing = dAt(cu + cy.r * 0.5, cv);
      let visible;
      if (sub) {
        // 孔口朝向观察者（通孔/前开盲孔）→ 实线圆；被前壁盖住 → 虚线圆
        visible = dIn !== dOut && dRing === dIn;
      } else {
        visible = dIn >= 0 && Math.abs(dIn - sNearCap) <= 0.6; // 端盖是最前表面 → 实线圆
      }
      elements.push({ kind: 'circle', u: cu, v: cv, r: cy.r, visible: !!visible });
      footprints.push({ kind: 'circle', u: cu, v: cv, r: cy.r + 1.3 });
    } else {
      // 轴线 ⊥ 视线 → 矩形（两条切线 + 两条端面线）
      const uBase = baseOf(bounds, def.u);
      const mapU = (t) => (def.uSign === -1 ? U - (t - uBase) : t - uBase);
      const p = { i: 0, j: 0, k: 0 };
      p[o1] = cy.c1; p[o2] = cy.c2;
      const [cuF, cvF] = mapFloat(def, bounds, U, V, p.i, p.j, p.k);
      let ua, ub, cv, cu;
      let tangentH; // 切线是否水平（轴沿 u → 切线水平）
      if (A === def.u) {
        ua = mapU(cy.a0); ub = mapU(cy.a1);
        cv = cvF; cu = null;
        tangentH = true;
      } else { // A === def.v
        const vBase = baseOf(bounds, def.v);
        const mapV = (t) => (def.vSign === -1 ? V - (t - vBase) : t - vBase);
        ua = mapV(cy.a0); ub = mapV(cy.a1);
        cu = cuF; cv = null;
        tangentH = false;
      }
      const u1 = Math.min(ua, ub), u2 = Math.max(ua, ub);
      const v1 = (tangentH ? cv : cu) - cy.r;
      const v2 = (tangentH ? cv : cu) + cy.r;

      const edgeVis = (x1, y1, x2, y2) => {
        // 采样线段中点两侧：占位不同或深度台阶 → 可见；仅后表面台阶 → 虚线；否则内部不画
        const mu = (x1 + x2) / 2, mv = (y1 + y2) / 2;
        const horiz = y1 === y2;
        const inU = horiz ? mu : mu - 0.5;
        const inV = horiz ? mv + 0.5 : mv;
        const outU = horiz ? mu : mu + 0.5;
        const outV = horiz ? mv + 0.5 : mv;
        // 对水平线：内侧=上方(v+0.5)? 取两侧即可
        const a = horiz ? [mu, mv - 0.5] : [mu - 0.5, mv];
        const b = horiz ? [mu, mv + 0.5] : [mu + 0.5, mv];
        void inU; void inV; void outU; void outV;
        const oa = oAt(a[0], a[1]), ob = oAt(b[0], b[1]);
        if (oa !== ob) return 'vis';
        const da = dAt(a[0], a[1]), db = dAt(b[0], b[1]);
        if (Math.abs(da - db) > 0.5) return 'vis';
        const la = lAt(a[0], a[1]), lb = lAt(b[0], b[1]);
        if (Math.abs(la - lb) > 0.5) return 'hid';
        return 'none';
      };

      if (sub) {
        // 孔（轴⊥视线）：四条边默认虚线
        if (tangentH) {
          elements.push({ kind: 'edge', x1: u1, y1: v1, x2: u2, y2: v1, visible: false });
          elements.push({ kind: 'edge', x1: u1, y1: v2, x2: u2, y2: v2, visible: false });
        } else {
          elements.push({ kind: 'edge', x1: v1, y1: u1, x2: v1, y2: u2, visible: false });
          elements.push({ kind: 'edge', x1: v2, y1: u1, x2: v2, y2: u2, visible: false });
        }
      } else if (tangentH) {
        for (const vv of [v1, v2]) {
          const vis = edgeVis(u1, vv, u2, vv);
          if (vis !== 'none') elements.push({ kind: 'edge', x1: u1, y1: vv, x2: u2, y2: vv, visible: vis === 'vis' });
        }
        for (const uu of [u1, u2]) {
          const vis = edgeVis(uu, v1, uu, v2);
          if (vis !== 'none') elements.push({ kind: 'edge', x1: uu, y1: v1, x2: uu, y2: v2, visible: vis === 'vis' });
        }
      } else {
        for (const uu of [v1, v2]) {
          const vis = edgeVis(uu, u1, uu, u2);
          if (vis !== 'none') elements.push({ kind: 'edge', x1: uu, y1: u1, x2: uu, y2: u2, visible: vis === 'vis' });
        }
        for (const vv of [u1, u2]) {
          const vis = edgeVis(v1, vv, v2, vv);
          if (vis !== 'none') elements.push({ kind: 'edge', x1: v1, y1: vv, x2: v2, y2: vv, visible: vis === 'vis' });
        }
      }
      footprints.push({ kind: 'rect', u1: Math.min(u1, v1) - 1.3, u2: Math.max(u2, v2) + 1.3, v1: Math.min(v1, u1) - 1.3, v2: Math.max(v2, u2) + 1.3 });
    }
  }
  return { elements, footprints };
}

/** 线段中点是否落在某足迹内（用于抑制体素阶梯线） */
export function segInFootprints(footprints, s) {
  const mu = (s.x1 + s.x2) / 2, mv = (s.y1 + s.y2) / 2;
  for (const f of footprints) {
    if (f.kind === 'circle') {
      const d = Math.hypot(mu - f.u, mv - f.v);
      if (d <= f.r) return true;
    } else if (mu >= f.u1 && mu <= f.u2 && mv >= f.v1 && mv <= f.v2) return true;
  }
  return false;
}
