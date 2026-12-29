// ============================================================
// autoholes.js —— 自动推断「孔」基元（纯函数，无 DOM）
//   🪄 识别后直接得到可用的三维，不需要用户再点 ⭘。
// 两条证据：
//   1) 圆：圆内部未涂色 → 该圆是孔（不是外轮廓），生成沿该视图视线的减法圆柱；
//   2) 虚线对：同一轴向的两条平行虚线 = 被遮住的孔壁 → 生成横向通孔。
//      （主视图的一对水平虚线给 孔心高度 + 半径；俯视图的一对给 孔心深度，
//        两者 x 范围吻合才认，避免把普通虚线误判成孔）
// 坐标：与 drawmode 一致——圆柱 c1/c2/a0/a1 全部用「格」（1 格 = 0.5 单位 = 视图网格 1 格）。
// ============================================================

import { voxelBounds } from './model.js';

const AXIS_OF = { front: 'z', top: 'y', left: 'x' };
const AXIS_NAME = { x: '长度', y: '高度', z: '深度' };

/** 视图画布坐标 → 蒙版坐标 (u,v) */
function toMask(v, c, r, DN) {
  return v === 'top' ? [c, r] : [c, DN - 1 - r];
}

/** 圆内部（0.7r 以内）的涂色比例 */
function interiorFrac(v, c, masks, DN) {
  const [cu, cv] = toMask(v, c.cx, c.cy, DN);
  const rr = Math.max(1, c.r * 0.7);
  const R = Math.ceil(rr);
  let inside = 0, painted = 0;
  for (let du = -R; du <= R; du++) {
    for (let dv = -R; dv <= R; dv++) {
      if (du * du + dv * dv > rr * rr) continue;
      inside++;
      if (masks[v].has(`${Math.round(cu) + du},${Math.round(cv) + dv}`)) painted++;
    }
  }
  return inside ? painted / inside : 1;
}

/** 取某视图里所有「水平虚线」段（画布坐标 orient='h'） */
function hDashed(ex) {
  return ((ex && ex.dashed) || []).filter((s) => s.orient === 'h' && s.b - s.a >= 3);
}

/** 一对平行虚线 → 候选孔 {r, center, a, b}（a..b 为横轴范围） */
function dashedPairs(segs) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s1 = segs[i], s2 = segs[j];
      const d = Math.abs(s2.coord - s1.coord);
      if (d < 4 || d > 22) continue;                    // 直径 2~11 格
      const a = Math.max(s1.a, s2.a), b = Math.min(s1.b, s2.b);
      const ov = b - a;
      const minLen = Math.min(s1.b - s1.a, s2.b - s2.a);
      if (ov < 0.7 * minLen) continue;                  // 两段要基本重合
      out.push({ r: d / 2, center: (s1.coord + s2.coord) / 2, a, b, len: ov });
    }
  }
  return out;
}

/**
 * 自动推断孔基元
 * @param {Set<string>} hull 轮廓体素（用于取模型范围）
 * @param {object} extracted 各视图提取结果（含 circles / dashed）
 * @param {object} masks 各视图涂色（蒙版坐标）
 * @param {number} DN 网格格数
 * @returns {{cyls:Array, notes:string[]}}
 */
export function autoCyls(hull, extracted, masks, DN = 20) {
  const b = voxelBounds(hull);
  const cyls = [];
  const notes = [];
  if (!b) return { cyls, notes };

  const push = (c) => {
    const dup = cyls.some((k) => k.axis === c.axis
      && Math.abs(k.c1 - c.c1) <= 0.6 && Math.abs(k.c2 - c.c2) <= 0.6 && Math.abs(k.r - c.r) <= 0.6);
    if (!dup) cyls.push(c);
  };

  // —— 证据 1：圆（内部未涂色 = 孔）——
  for (const v of Object.keys(extracted)) {
    const ex = extracted[v];
    if (!ex || !ex.circles || !ex.circles.length) continue;
    const axis = AXIS_OF[v];
    const a0 = axis === 'x' ? b.i0 : axis === 'y' ? b.j0 : b.k0;
    const a1 = axis === 'x' ? b.i1 : axis === 'y' ? b.j1 : b.k1;
    for (const c of ex.circles) {
      if (interiorFrac(v, c, masks, DN) >= 0.5) continue;   // 内部涂满 = 外轮廓，不是孔
      const [u, vv] = toMask(v, c.cx, c.cy, DN);
      let c1, c2;
      if (axis === 'x') { c1 = vv; c2 = u; }                // (y, z)
      else if (axis === 'y') { c1 = u; c2 = vv; }           // (x, z)
      else { c1 = u; c2 = vv; }                             // (x, y)
      push({ axis, a0, a1, c1, c2, r: c.r, op: 'sub' });
      notes.push(`${v === 'front' ? '主' : v === 'top' ? '俯' : '左'}视图圆 r=${c.r.toFixed(1)} → 沿${AXIS_NAME[axis]}的通孔`);
    }
  }

  // —— 证据 2：主视图 + 俯视图的水平虚线对 → 沿长度的横孔 ——
  // 只在"确实含圆"的曲面件上启用：普通平面件也有大量隐藏线，不该被当成孔。
  const hasCircles = Object.values(extracted).some((e) => e && e.circles && e.circles.length);
  const fPairs = hasCircles ? dashedPairs(hDashed(extracted.front)).map((p) => ({
    ...p,
    yCenter: DN - p.center,          // 画布 row → 高度格（v 向上）
    a: p.a, b: p.b,
  })) : [];
  const tPairs = hasCircles ? dashedPairs(hDashed(extracted.top)).map((p) => ({
    ...p,
    zCenter: p.center,               // 画布 row = k
  })) : [];
  for (const f of fPairs) {
    for (const t of tPairs) {
      if (Math.abs(f.r - t.r) > 1.2) continue;                    // 半径要对得上
      const ov = Math.min(f.b, t.b) - Math.max(f.a, t.a);
      const minLen = Math.min(f.b - f.a, t.b - t.a);
      if (ov < 0.6 * minLen || ov < 3) continue;                  // 长度范围要吻合
      push({
        axis: 'x', a0: Math.max(b.i0, Math.round(Math.max(f.a, t.a))), a1: Math.min(b.i1, Math.round(Math.min(f.b, t.b))),
        c1: f.yCenter, c2: t.zCenter, r: (f.r + t.r) / 2, op: 'sub',
      });
      notes.push(`虚线对 → 沿长度方向的横孔 r≈${((f.r + t.r) / 2).toFixed(1)}（高 ${f.yCenter.toFixed(1)}，深 ${t.zCenter.toFixed(1)}）`);
      break;
    }
  }

  return { cyls, notes };
}
