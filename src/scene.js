// ============================================================
// scene.js —— three.js 三维编辑场景
// 职责：渲染体素实体、积木放置（点击/拖拽橡皮筋）、删除拾取、
//       标准视角切换（主/俯/左/轴测）
// ============================================================

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GRID, MAX_CELLS, surfaceFaces, boxCellRange } from './core/model.js';
import { FACE_VERTS, DIRV } from './core/stl.js';

const WORLD = MAX_CELLS / GRID; // 可建造范围（世界单位）：16
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function createScene(container, callbacks) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  container.appendChild(renderer.domElement);
  const dom = renderer.domElement;
  dom.style.touchAction = 'none';

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeef2f6);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 600);
  camera.position.set(12, 10, 16);

  const controls = new OrbitControls(camera, dom);
  controls.target.set(3, 1.2, 3);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.maxPolarAngle = Math.PI * 0.52; // 不允许钻到地面以下太多
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

  // —— 灯光 ——
  scene.add(new THREE.HemisphereLight(0xffffff, 0x93a3b3, 1.0));
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(10, 16, 12);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.4);
  fill.position.set(-8, 6, -10);
  scene.add(fill);

  // —— 地面网格 + 拾取平面 ——
  const grid = new THREE.GridHelper(WORLD, MAX_CELLS, 0x8fa3b5, 0xc9d4dd);
  grid.position.set(WORLD / 2, 0, WORLD / 2);
  scene.add(grid);

  const groundGeo = new THREE.PlaneGeometry(WORLD, WORLD).rotateX(-Math.PI / 2);
  groundGeo.translate(WORLD / 2, 0, WORLD / 2);
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshBasicMaterial({ visible: false }));
  scene.add(ground);

  // 坐标轴标记：x=红(长) z=蓝(前) y=绿(高)
  const axes = new THREE.AxesHelper(1.6);
  axes.position.set(0.02, 0.02, 0.02);
  scene.add(axes);

  // —— 实体网格 ——
  const solidMat = new THREE.MeshStandardMaterial({ color: 0x9db9d6, roughness: 0.82, metalness: 0.02 });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x2e4a66, transparent: true, opacity: 0.5 });
  let solidMesh = null;
  let edgeLines = null;
  let currentVoxels = new Set();

  function buildGeometry(voxels) {
    const faces = surfaceFaces(voxels);
    const pos = new Float32Array(faces.length * 18);
    const nor = new Float32Array(faces.length * 18);
    let o = 0;
    for (const f of faces) {
      const q = FACE_VERTS[f.dir](f.i, f.j, f.k);
      const n = DIRV[f.dir];
      for (const tri of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
        for (const p of tri) {
          pos[o] = p[0] / GRID; pos[o + 1] = p[1] / GRID; pos[o + 2] = p[2] / GRID;
          nor[o] = n[0]; nor[o + 1] = n[1]; nor[o + 2] = n[2];
          o += 3;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    return g;
  }

  function setVoxels(voxels) {
    currentVoxels = voxels;
    if (solidMesh) { scene.remove(solidMesh); solidMesh.geometry.dispose(); solidMesh = null; }
    if (edgeLines) { scene.remove(edgeLines); edgeLines.geometry.dispose(); edgeLines = null; }
    if (!voxels || voxels.size === 0) return;
    const g = buildGeometry(voxels);
    solidMesh = new THREE.Mesh(g, solidMat);
    scene.add(solidMesh);
    edgeLines = new THREE.LineSegments(new THREE.EdgesGeometry(g, 1), edgeMat);
    scene.add(edgeLines);
  }

  // —— 幽灵整体（剖切时显示被移去半边的原位）——
  const ghostSolidMat = new THREE.MeshBasicMaterial({
    color: 0x9db9d6, transparent: true, opacity: 0.13, depthWrite: false,
  });
  let ghostMesh = null;
  function setGhostVoxels(voxels) {
    if (ghostMesh) { scene.remove(ghostMesh); ghostMesh.geometry.dispose(); ghostMesh = null; }
    if (!voxels || voxels.size === 0) return;
    ghostMesh = new THREE.Mesh(buildGeometry(voxels), ghostSolidMat);
    ghostMesh.renderOrder = -1;
    scene.add(ghostMesh);
  }

  // —— 剖切面着色（橙色四边形片）——
  const cutMat = new THREE.MeshBasicMaterial({
    color: 0xe8722a, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false,
  });
  let cutMesh = null;
  /**
   * @param {Array<string>|null} sliceVoxels 切面上的体素 key
   * @param {'x'|'y'|'z'} axis
   * @param {number} c 格边界
   * @param {boolean} keepGe 保留半边是否为 >= c（决定偏移方向）
   */
  function setCutFace(sliceVoxels, axis, c, keepGe) {
    if (cutMesh) { scene.remove(cutMesh); cutMesh.geometry.dispose(); cutMesh = null; }
    if (!sliceVoxels || sliceVoxels.length === 0) return;
    const eps = 0.012;
    const plane = (c - (keepGe ? eps * GRID : -eps * GRID)) / GRID;
    const pos = [];
    for (const sKey of sliceVoxels) {
      const p = sKey.split(',');
      const i = +p[0], j = +p[1], k = +p[2];
      const a0 = i / GRID, a1 = (i + 1) / GRID;
      const b0 = j / GRID, b1 = (j + 1) / GRID;
      const c0 = k / GRID, c1 = (k + 1) / GRID;
      let q;
      if (axis === 'x') q = [[plane, b0, c0], [plane, b0, c1], [plane, b1, c1], [plane, b1, c0]];
      else if (axis === 'y') q = [[a0, plane, c0], [a1, plane, c0], [a1, plane, c1], [a0, plane, c1]];
      else q = [[a0, b0, plane], [a0, b1, plane], [a1, b1, plane], [a1, b0, plane]];
      for (const tri of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]])
        for (const v of tri) pos.push(v[0], v[1], v[2]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.computeVertexNormals();
    cutMesh = new THREE.Mesh(g, cutMat);
    cutMesh.renderOrder = 5;
    scene.add(cutMesh);
  }

  // —— 预览幽灵 & 删除高亮 ——
  const ghost = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x27ae60, transparent: true, opacity: 0.32, depthWrite: false })
  );
  ghost.visible = false;
  const ghostEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(ghost.geometry),
    new THREE.LineBasicMaterial({ color: 0x14652f })
  );
  ghost.add(ghostEdges);
  scene.add(ghost);
  /** 预览色：加料=绿，挖槽=红 */
  function setGhostOp(op) {
    ghost.material.color.setHex(op === 'sub' ? 0xe74c3c : 0x27ae60);
    ghost.material.opacity = op === 'sub' ? 0.22 : 0.32;
    ghostEdges.material.color.setHex(op === 'sub' ? 0xb03024 : 0x14652f);
  }

  const delBox = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({ color: 0xd63c3c, linewidth: 2 })
  );
  delBox.visible = false;
  scene.add(delBox);

  function showGhostCellBox(cellBox) { // {i,j,k,ci,cj,ck} 格坐标+格数
    if (!cellBox) { ghost.visible = false; return; }
    const { i, j, k, ci, cj, ck } = cellBox;
    ghost.scale.set(ci / GRID, cj / GRID, ck / GRID);
    ghost.position.set((i + ci / 2) / GRID, (j + cj / 2) / GRID, (k + ck / 2) / GRID);
    ghost.visible = true;
  }
  function showDelHighlight(box) {
    if (!box) { delBox.visible = false; return; }
    const r = boxCellRange(box);
    delBox.scale.set((r.i1 - r.i0) / GRID + 0.01, (r.j1 - r.j0) / GRID + 0.01, (r.k1 - r.k0) / GRID + 0.01);
    delBox.position.set((r.i0 + r.i1) / 2 / GRID, (r.j0 + r.j1) / 2 / GRID, (r.k0 + r.k1) / 2 / GRID);
    delBox.visible = true;
  }

  // —— 拾取 ——
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const planeY = new THREE.Plane();
  const hitPt = new THREE.Vector3();

  function toNdc(e) {
    const r = dom.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** 返回 {i,j,k, horiz}：命中表面外侧相邻的空格（可直接放置），horiz=是否水平面 */
  function pick(e) {
    toNdc(e);
    raycaster.setFromCamera(ndc, camera);
    const targets = [ground];
    if (solidMesh) targets.unshift(solidMesh);
    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const h = hits[0];
    const n = h.face
      ? h.face.normal.clone().applyQuaternion(h.object.quaternion)
      : new THREE.Vector3(0, 1, 0);
    const p = h.point.clone().addScaledVector(n, 0.01);
    return {
      i: clamp(Math.floor(p.x * GRID), 0, MAX_CELLS - 1),
      j: clamp(Math.floor(p.y * GRID), 0, MAX_CELLS - 1),
      k: clamp(Math.floor(p.z * GRID), 0, MAX_CELLS - 1),
      horiz: Math.abs(n.y) > 0.5,
      ny: n.y,
    };
  }

  /** 拖拽时：射线与水平面 y=jBase/GRID 的交点 → 格坐标 */
  function pickPlane(e, jBase) {
    toNdc(e);
    raycaster.setFromCamera(ndc, camera);
    planeY.set(new THREE.Vector3(0, 1, 0), -jBase / GRID);
    if (!raycaster.ray.intersectPlane(planeY, hitPt)) return null;
    return {
      i: clamp(Math.floor(hitPt.x * GRID), 0, MAX_CELLS - 1),
      k: clamp(Math.floor(hitPt.z * GRID), 0, MAX_CELLS - 1),
    };
  }

  // —— 交互状态 ——
  let mode = 'build';
  let cylMode = false;
  let brush = { fw: 2, fh: 2, fd: 2 }; // 格数
  let drag = null;

  function applyMode() {
    controls.enableRotate = mode === 'orbit';
    ghost.visible = false;
    delBox.visible = false;
    dom.style.cursor = mode === 'del' ? 'crosshair' : mode === 'build' ? 'cell' : 'grab';
  }

  function stampBox(i, j, k) {
    return {
      i0: clamp(i, 0, MAX_CELLS - brush.fw), j0: j, k0: clamp(k, 0, MAX_CELLS - brush.fd),
      ci: brush.fw, cj: brush.fh, ck: brush.fd,
    };
  }
  function boxToWorld(b) {
    return { x: b.i0 / GRID, y: b.j0 / GRID, z: b.k0 / GRID, w: b.ci / GRID, h: b.cj / GRID, d: b.ck / GRID };
  }

  dom.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || mode === 'orbit') return;
    const h = pick(e);
    if (!h) return;
    if (mode === 'del') {
      callbacks.onRemoveAt(h.i, h.j, h.k);
      showDelHighlight(callbacks.queryBoxAt ? callbacks.queryBoxAt(h.i, h.j, h.k) : null);
      return;
    }
    // build
    drag = { ...h, x0: e.clientX, y0: e.clientY, moved: false, preview: null };
    if (h.horiz && h.ny > 0) {
      drag.jBase = h.j; // 在水平面上橡皮筋
    } else if (h.horiz && h.ny < 0) {
      // 底面（罕见）：退化为图章
      drag.jBase = null;
    } else {
      drag.jBase = null; // 垂直面：图章
    }
    controls.enableRotate = false;
    dom.setPointerCapture(e.pointerId);
    updateDragPreview(e, h);
  });

  function updateDragPreview(e, hFixed) {
    if (!drag) return;
    if (drag.jBase == null) {
      showGhostCellBox(stampBox(hFixed ? hFixed.i : drag.i, hFixed ? hFixed.j : drag.j, hFixed ? hFixed.k : drag.k));
      return;
    }
    const cur = pickPlane(e, drag.jBase);
    if (!cur) return;
    if (Math.abs(e.clientX - drag.x0) > 4 || Math.abs(e.clientY - drag.y0) > 4) drag.moved = true;
    const i0 = Math.min(drag.i, cur.i), i1 = Math.max(drag.i, cur.i);
    const k0 = Math.min(drag.k, cur.k), k1 = Math.max(drag.k, cur.k);
    drag.preview = {
      i0, j0: drag.jBase, k0,
      ci: i1 - i0 + 1, cj: brush.fh, ck: k1 - k0 + 1,
    };
    showGhostCellBox(drag.preview);
  }

  dom.addEventListener('pointermove', (e) => {
    if (drag) { updateDragPreview(e); return; }
    if (mode === 'orbit') return;
    const h = pick(e);
    if (!h || cylMode) { ghost.visible = false; delBox.visible = false; return; }
    if (mode === 'build') showGhostCellBox(stampBox(h.i, h.j, h.k));
    else if (mode === 'del') showDelHighlight(callbacks.queryBoxAt ? callbacks.queryBoxAt(h.i, h.j, h.k) : null);
  });

  dom.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    ghost.visible = false;
    applyMode();
    if (cylMode) {
      callbacks.onPlaceCyl({ i: d.i, j: d.j, k: d.k });
      return;
    }
    let cellBox = null;
    if (d.jBase != null && d.moved && d.preview) {
      cellBox = d.preview; // 橡皮筋拖出的板
    } else {
      cellBox = stampBox(d.i, d.j, d.k); // 图章
    }
    // 高度方向截断到上限
    cellBox.cj = Math.min(cellBox.cj, MAX_CELLS - cellBox.j0);
    if (cellBox.ci > 0 && cellBox.cj > 0 && cellBox.ck > 0) callbacks.onPlace(boxToWorld(cellBox));
  });

  dom.addEventListener('pointerleave', () => { ghost.visible = false; delBox.visible = false; });
  dom.addEventListener('contextmenu', (e) => e.preventDefault());

  // —— 视角切换 ——
  function modelCenter() {
    if (!currentVoxels.size) return new THREE.Vector3(WORLD / 4, 0.8, WORLD / 4);
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity, k0 = Infinity, k1 = -Infinity;
    for (const s of currentVoxels) {
      const p = s.split(',');
      const i = +p[0], j = +p[1], k = +p[2];
      i0 = Math.min(i0, i); i1 = Math.max(i1, i + 1);
      j0 = Math.min(j0, j); j1 = Math.max(j1, j + 1);
      k0 = Math.min(k0, k); k1 = Math.max(k1, k + 1);
    }
    return new THREE.Vector3((i0 + i1) / 2 / GRID, (j0 + j1) / 2 / GRID, (k0 + k1) / 2 / GRID);
  }
  function modelDist() {
    if (!currentVoxels.size) return 8;
    // 粗略取包围球
    const c = modelCenter();
    let r2 = 0;
    for (const s of currentVoxels) {
      const p = s.split(',');
      const v = new THREE.Vector3((+p[0] + 0.5) / GRID, (+p[1] + 0.5) / GRID, (+p[2] + 0.5) / GRID).sub(c);
      r2 = Math.max(r2, v.lengthSq());
    }
    return Math.sqrt(r2);
  }

  function snapCam(which) {
    const c = modelCenter();
    const dist = modelDist() * 2.6 + 4;
    controls.target.copy(c);
    camera.up.set(0, 1, 0);
    if (which === 'front') { camera.position.set(c.x, c.y, c.z + dist); }
    else if (which === 'top') { camera.up.set(0, 0, -1); camera.position.set(c.x, c.y + dist, c.z); }
    else if (which === 'left') { camera.position.set(c.x - dist, c.y, c.z); }
    else { camera.position.set(c.x + dist * 0.75, c.y + dist * 0.58, c.z + dist * 0.9); }
    controls.update();
  }

  // —— 尺寸与主循环 ——
  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });

  return {
    setVoxels,
    setGhostVoxels,
    setCutFace,
    setMode(m) { mode = m; applyMode(); },
    setCylMode(on) { cylMode = !!on; ghost.visible = false; },
    setGhostOp,
    setBrush(b) { brush = { ...brush, ...b }; },
    snapCam,
    domElement: dom,
  };
}
