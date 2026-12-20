// ============================================================
// stl.js —— 体素模型 → 二进制 STL（1 世界单位 = 10 mm）
// 只输出外表面；每个暴露的单元面 = 2 个三角形，法线朝外。
// ============================================================

import { surfaceFaces, GRID } from './model.js';

// 每个方向的单元面四边形（格坐标，绕向保证叉积法线朝外）—— scene.js 建模也复用
export const FACE_VERTS = {
  px: (i, j, k) => [[i + 1, j, k], [i + 1, j + 1, k], [i + 1, j + 1, k + 1], [i + 1, j, k + 1]],
  nx: (i, j, k) => [[i, j, k], [i, j, k + 1], [i, j + 1, k + 1], [i, j + 1, k]],
  py: (i, j, k) => [[i, j + 1, k], [i, j + 1, k + 1], [i + 1, j + 1, k + 1], [i + 1, j + 1, k]],
  ny: (i, j, k) => [[i, j, k], [i + 1, j, k], [i + 1, j, k + 1], [i, j, k + 1]],
  pz: (i, j, k) => [[i, j, k + 1], [i + 1, j, k + 1], [i + 1, j + 1, k + 1], [i, j + 1, k + 1]],
  nz: (i, j, k) => [[i, j, k], [i, j + 1, k], [i + 1, j + 1, k], [i + 1, j, k]],
};
export const DIRV = {
  px: [1, 0, 0], nx: [-1, 0, 0],
  py: [0, 1, 0], ny: [0, -1, 0],
  pz: [0, 0, 1], nz: [0, 0, -1],
};

/**
 * @param {Set<string>} voxels
 * @param {object} opts {unitMm=10} 1 世界单位对应多少 mm
 * @returns {ArrayBuffer} 二进制 STL
 */
export function voxelsToStl(voxels, opts = {}) {
  const unitMm = opts.unitMm ?? 10;
  const s = unitMm / GRID; // 1 格 → mm
  const faces = surfaceFaces(voxels);
  const triCount = faces.length * 2;
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, triCount, true);

  let off = 84;
  const putV = (p) => {
    dv.setFloat32(off, p[0] * s, true); off += 4;
    dv.setFloat32(off, p[1] * s, true); off += 4;
    dv.setFloat32(off, p[2] * s, true); off += 4;
  };
  for (const f of faces) {
    const quad = FACE_VERTS[f.dir](f.i, f.j, f.k);
    const n = DIRV[f.dir];
    for (const tri of [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]]) {
      dv.setFloat32(off, n[0], true); off += 4;
      dv.setFloat32(off, n[1], true); off += 4;
      dv.setFloat32(off, n[2], true); off += 4;
      putV(tri[0]); putV(tri[1]); putV(tri[2]);
      dv.setUint16(off, 0, true); off += 2;
    }
  }
  return buf;
}
