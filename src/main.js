// ============================================================
// main.js —— 视图工坊主程序：状态管理、UI 绑定、三视图刷新、导出
// ============================================================

import {
  GRID, MAX_CELLS, boxesToVoxels, boxContainsVoxel, boxLabel, normalizeBox, voxelBounds, evalSolid,
} from './core/model.js';
import { computeAllViews } from './core/projection.js';
import { computeCylElements } from './core/cylview.js';
import { composeSheet, composeSectionSheet } from './core/svgview.js';
import { computeSection } from './core/section.js';
import { viewsToDxf } from './core/dxf.js';
import { voxelsToStl } from './core/stl.js';
import { createScene } from './scene.js';
import { createDrawMode } from './drawmode.js';

// ---------- 示例模型 ----------
const EXAMPLES = [
  {
    id: 'notch', name: '凹槽块（有虚线）',
    boxes: [
      { x: 0, y: 0, z: 0, w: 3, h: 2, d: 0.5 },
      { x: 0, y: 0, z: 0.5, w: 1, h: 2, d: 0.5 },
      { x: 2, y: 0, z: 0.5, w: 1, h: 2, d: 0.5 },
      { x: 1, y: 1, z: 0.5, w: 1, h: 1, d: 0.5 },
    ],
  },
  {
    id: 'step', name: '阶梯块',
    boxes: [
      { x: 0, y: 0, z: 0, w: 3, h: 0.5, d: 2 },
      { x: 0, y: 0.5, z: 0, w: 2, h: 0.5, d: 2 },
      { x: 0, y: 1, z: 0, w: 1, h: 0.5, d: 2 },
    ],
  },
  {
    id: 'pierce', name: '穿孔块（通孔）',
    boxes: [
      { x: 0, y: 0, z: 0, w: 1, h: 2, d: 1 },
      { x: 2, y: 0, z: 0, w: 1, h: 2, d: 1 },
      { x: 1, y: 0, z: 0, w: 1, h: 0.5, d: 1 },
      { x: 1, y: 1.5, z: 0, w: 1, h: 0.5, d: 1 },
    ],
  },
  {
    id: 'cross', name: '底座立柱',
    boxes: [
      { x: 0, y: 0, z: 0, w: 4, h: 0.5, d: 4 },
      { x: 1.5, y: 0.5, z: 1.5, w: 1, h: 2, d: 1 },
    ],
  },
  {
    id: 'stairs', name: '楼梯块',
    boxes: [
      { x: 0, y: 0, z: 0, w: 4, h: 0.5, d: 3 },
      { x: 0, y: 0.5, z: 0, w: 3, h: 0.5, d: 3 },
      { x: 0, y: 1, z: 0, w: 2, h: 0.5, d: 3 },
      { x: 0, y: 1.5, z: 0, w: 1, h: 0.5, d: 3 },
    ],
  },
  {
    id: 'bearing', name: '轴承座（圆柱+圆孔）',
    boxes: [
      { x: 0, y: 0, z: 0, w: 4, h: 0.5, d: 3 },
      { x: 0.5, y: 0.5, z: 0.5, w: 3, h: 2, d: 2 },
    ],
    cyls: [
      { axis: 'x', a0: 1, a1: 7, c1: 5, c2: 3, r: 2, op: 'add' },
      { axis: 'x', a0: 0, a1: 8, c1: 5, c2: 3, r: 1, op: 'sub' },
    ],
  },
  // 真题形：圆底板 ∪ 横置圆柱 − 贯通矩形槽 − 同轴横孔
  //   主视图 = U 形；左视图 = 拱形 + 实线圆（横孔）；俯视图 = 大圆 + 两根条（圆柱被槽切开的两半）+ 小圆
  {
    id: 'archslot', name: '拱形座（圆底板+横置圆柱+U槽+横孔）',
    boxes: [
      { x: 3.5, y: 1, z: 0, w: 3, h: 4.5, d: 10, op: 'sub' },   // 贯通矩形槽 → 主视图 U
    ],
    cyls: [
      { axis: 'y', a0: 0, a1: 2, c1: 10, c2: 10, r: 10, op: 'add' },   // 圆底板 ⌀10，高 1
      { axis: 'x', a0: 1, a1: 19, c1: 4, c2: 10, r: 7, op: 'add' },    // 横置圆柱 r3.5，轴心离地 2
      { axis: 'x', a0: 1, a1: 19, c1: 4, c2: 10, r: 3, op: 'sub' },    // 同轴横孔 r1.5（完整落在拱内）
    ],
  },
  { id: 'empty', name: '空白（自己搭）', boxes: [] },
];

// ---------- 状态 ----------
const state = {
  boxes: [],
  cyls: [],
  history: [],
  mode: 'build',
  showHidden: true,
  showGuides: true,
  brush: { fw: 2, fh: 2, fd: 2 }, // 格数（0.5 单位）
  boxBrush: { op: 'add' },        // 长方体笔刷：add 加料 / sub 挖槽
  section: { on: false, axis: 'x', c: 3, dir: 1 },
  cylMode: false,
  cylBrush: { axis: 'z', r: 2, len: 4, op: 'add' },
};
let currentVoxels = new Set();
let currentViews = null;
let lastLayout = null;

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const sheetEl = $('sheet');
const boxlistEl = $('boxlist');
const statsEl = $('stats');
const hintEl = $('viewport-hint');

// ---------- 三维场景 ----------
const scene = createScene($('viewport'), {
  onPlace(boxWorld) {
    const b = clampBox(boxWorld);
    if (!b) return;
    pushHistory();
    if (state.boxBrush.op === 'sub') b.op = 'sub';
    state.boxes.push(b);
    recompute();
  },
  onRemoveAt(i, j, k) {
    for (let idx = state.boxes.length - 1; idx >= 0; idx--) {
      if (boxContainsVoxel(state.boxes[idx], i, j, k)) {
        pushHistory();
        state.boxes.splice(idx, 1);
        recompute();
        return;
      }
    }
  },
  queryBoxAt(i, j, k) {
    for (let idx = state.boxes.length - 1; idx >= 0; idx--) {
      if (boxContainsVoxel(state.boxes[idx], i, j, k)) return state.boxes[idx];
    }
    return null;
  },
  onPlaceCyl(cell) {
    const b = state.cylBrush;
    const ai = b.axis === 'x' ? cell.i : b.axis === 'y' ? cell.j : cell.k;
    const others = b.axis === 'x' ? [cell.j, cell.k] : b.axis === 'y' ? [cell.i, cell.k] : [cell.i, cell.j];
    pushHistory();
    state.cyls.push({
      axis: b.axis,
      a0: ai, a1: Math.min(MAX_CELLS, ai + b.len),
      c1: others[0] + 0.5, c2: others[1] + 0.5,
      r: b.r, op: b.op,
    });
    recompute();
  },
});

function clampBox(b) {
  const nb = normalizeBox(b);
  const lim = MAX_CELLS / GRID;
  if (nb.x >= lim || nb.y >= lim || nb.z >= lim) return null;
  nb.w = Math.min(nb.w, lim - nb.x);
  nb.h = Math.min(nb.h, lim - nb.y);
  nb.d = Math.min(nb.d, lim - nb.z);
  return nb;
}

// ---------- 核心刷新 ----------
const AXN = { x: '长度', y: '高度', z: '深度' };

function cutSpecForSheet(s, b) {
  const arrow = s.axis === 'x' ? (s.dir === 1 ? [1, 0] : [-1, 0])
    : s.axis === 'y' ? (s.dir === 1 ? [0, -1] : [0, 1])
    : (s.dir === 1 ? [0, 1] : [0, -1]);
  if (s.axis === 'x') return { viewId: 'front', orient: 'v', pos: s.c - b.i0, arrow, label: 'A' };
  if (s.axis === 'y') return { viewId: 'front', orient: 'h', pos: s.c - b.j0, arrow, label: 'A' };
  return { viewId: 'top', orient: 'h', pos: s.c - b.k0, arrow, label: 'A' };
}

/** 剖切工作台：对给定体素源生效（搭积木模式与画三视图模式共用）。返回图纸剖切标记或 null */
function applySection(voxels) {
  const s = state.section;
  const b = voxelBounds(voxels);
  let sec = null;
  if (s.on && b) {
    const base = s.axis === 'x' ? b.i0 : s.axis === 'y' ? b.j0 : b.k0;
    const size = s.axis === 'x' ? b.i1 - b.i0 : s.axis === 'y' ? b.j1 - b.j0 : b.k1 - b.k0;
    s.c = Math.min(Math.max(s.c, base), base + size);
    const slider = $('sec-pos');
    slider.min = String(base); slider.max = String(base + size); slider.value = String(s.c);
    sec = computeSection(voxels, s);
  }
  if (sec) {
    scene.setVoxels(sec.kept);
    scene.setGhostVoxels(voxels);
    scene.setCutFace(sec.regionVoxels, s.axis, s.c, s.dir === 1);
    $('section-box').innerHTML = composeSectionSheet(sec, { cell: 12 }).svg;
    $('sec-info').textContent =
      `⊥${AXN[s.axis]} @ ${(s.c / GRID).toFixed(1)} · 切面 ${sec.region.size} 格 · 保留 ${sec.kept.size} 体素`;
  } else {
    scene.setGhostVoxels(null);
    scene.setCutFace(null);
    $('section-box').innerHTML = '';
    $('sec-info').textContent = '';
  }
  return s.on && b ? cutSpecForSheet(s, b) : null;
}

function recompute() {
  currentVoxels = evalSolid(state.boxes, state.cyls);
  scene.setVoxels(currentVoxels);
  currentViews = computeAllViews(currentVoxels);
  const cylEls = state.cyls.length ? {
    front: computeCylElements(state.cyls, currentVoxels, 'front'),
    top: computeCylElements(state.cyls, currentVoxels, 'top'),
    left: computeCylElements(state.cyls, currentVoxels, 'left'),
  } : null;

  const cutMark = applySection(currentVoxels);
  const sheetRes = composeSheet(currentViews, {
    cell: 14,
    showHidden: state.showHidden,
    showGuides: state.showGuides,
    cut: cutMark,
    cylEls,
    sub: `1 格 = 0.5 单位 = 5 mm · ${state.boxes.length} 块积木 ${state.cyls.length ? '+ ' + state.cyls.length + ' 圆柱' : ''}`,
  });
  lastLayout = sheetRes.layout;
  sheetEl.innerHTML = sheetRes.svg;

  renderBoxList();
  statsEl.textContent = `（${state.boxes.length} 块 / ${currentVoxels.size} 体素）`;
}

function renderBoxList() {
  boxlistEl.innerHTML = '';
  state.boxes.forEach((b, idx) => {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = boxLabel(b, idx);
    const btn = document.createElement('button');
    btn.textContent = '✕';
    btn.title = '删除这块积木';
    btn.addEventListener('click', () => {
      pushHistory();
      state.boxes.splice(idx, 1);
      recompute();
    });
    li.append(span, btn);
    boxlistEl.appendChild(li);
  });
  const AXNAME = { x: '长度轴', y: '高度轴', z: '深度轴' };
  state.cyls.forEach((c, idx) => {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = `⭘${idx + 1} ${c.op === 'sub' ? '圆孔' : '圆柱'} 沿${AXNAME[c.axis]} r=${c.r / GRID} 长${(c.a1 - c.a0) / GRID}`;
    const btn = document.createElement('button');
    btn.textContent = '✕';
    btn.title = '删除该圆柱基元';
    btn.addEventListener('click', () => {
      pushHistory();
      state.cyls.splice(idx, 1);
      recompute();
    });
    li.append(span, btn);
    boxlistEl.appendChild(li);
  });
}

// ---------- 历史 ----------
function pushHistory() {
  state.history.push(JSON.stringify({ b: state.boxes, c: state.cyls }));
  if (state.history.length > 120) state.history.shift();
}
function undo() {
  if (!state.history.length) return;
  const p = JSON.parse(state.history.pop());
  if (Array.isArray(p)) state.boxes = p;
  else { state.boxes = p.b || []; state.cyls = p.c || []; }
  recompute();
}

// ---------- 导出 ----------
function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}
$('exp-svg').addEventListener('click', () => {
  const { svg } = composeSheet(currentViews, {
    cell: 20,
    showHidden: state.showHidden,
    showGuides: false,
    showLabels: true,
    sub: `导出自视图工坊 · ${new Date().toLocaleString('zh-CN')}`,
  });
  download('三视图.svg', new Blob([svg], { type: 'image/svg+xml' }));
});
$('exp-dxf').addEventListener('click', () => {
  download('三视图.dxf', new Blob([viewsToDxf(currentViews)], { type: 'application/dxf' }));
});
$('exp-stl').addEventListener('click', () => {
  download('模型.stl', new Blob([voxelsToStl(currentVoxels)], { type: 'model/stl' }));
});

// ---------- 模式 / 工具栏 ----------
const HINTS = {
  build: '建造：在网格或积木表面<b>按住左键拖拽</b>拉出一块板（高度=所选“高”）；<b>单击</b>按所选长×宽×高放置；滚轮缩放，右键拖拽平移',
  del: '删除：<b>左键点击</b>积木即可删除（重叠处删除最后添加的那块）；红色线框为将被删除的积木',
  orbit: '漫游：左键旋转 / 滚轮缩放 / 右键平移；按 1 2 3 4 或顶部按钮切换标准视角',
};
function setMode(m) {
  state.mode = m;
  scene.setMode(m);
  for (const id of ['build', 'del', 'orbit']) {
    $(`mode-${id}`).classList.toggle('active', id === m);
  }
  hintEl.innerHTML = HINTS[m];
}
$('mode-build').addEventListener('click', () => setMode('build'));
$('mode-del').addEventListener('click', () => setMode('del'));
$('mode-orbit').addEventListener('click', () => setMode('orbit'));

// 积木尺寸选择（单位：世界单位，0.5 步进）
function fillSizeSelect(sel, def) {
  for (const u of [0.5, 1, 1.5, 2, 3, 4, 5]) {
    const opt = document.createElement('option');
    opt.value = String(u);
    opt.textContent = `${u}`;
    if (u === def) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => {
    state.brush = {
      fw: Math.round(+$('brush-w').value * GRID),
      fh: Math.round(+$('brush-h').value * GRID),
      fd: Math.round(+$('brush-d').value * GRID),
    };
    scene.setBrush(state.brush);
  });
}
fillSizeSelect($('brush-w'), 1);
fillSizeSelect($('brush-d'), 1);
fillSizeSelect($('brush-h'), 1);

$('btn-undo').addEventListener('click', undo);
$('btn-clear').addEventListener('click', () => {
  if (!state.boxes.length) return;
  pushHistory();
  state.boxes = [];
  recompute();
});

// 示例
const exSel = $('examples');
for (const ex of EXAMPLES) {
  const opt = document.createElement('option');
  opt.value = ex.id;
  opt.textContent = `示例：${ex.name}`;
  exSel.appendChild(opt);
}
exSel.addEventListener('change', () => {
  const ex = EXAMPLES.find((e) => e.id === exSel.value);
  if (!ex) return;
  pushHistory();
  state.boxes = ex.boxes.map((b) => ({ ...b }));
  state.cyls = (ex.cyls || []).map((c) => ({ ...c }));
  recompute();
  scene.snapCam('iso');
});

// 视图开关
$('tg-hidden').addEventListener('change', (e) => { state.showHidden = e.target.checked; recompute(); });
$('tg-guides').addEventListener('change', (e) => { state.showGuides = e.target.checked; recompute(); });

// ---------- 圆柱基元工具 ----------
function setCylMode(on) {
  state.cylMode = on;
  scene.setCylMode(on);
  $('cyl-toggle').classList.toggle('active', on);
  if (on) hintEl.innerHTML = '圆柱笔刷：<b>单击</b>网格/表面放置圆柱或圆孔（轴/半径/长在工具栏选）；再点一次「圆柱笔刷」退出';
  else hintEl.innerHTML = HINTS[state.mode];
}
$('cyl-toggle').addEventListener('click', () => setCylMode(!state.cylMode));
$('cyl-axis').addEventListener('change', (e) => { state.cylBrush.axis = e.target.value; });
$('cyl-r').addEventListener('change', (e) => { state.cylBrush.r = Math.round(+e.target.value * GRID); });
$('cyl-len').addEventListener('change', (e) => { state.cylBrush.len = Math.round(+e.target.value * GRID); });
$('cyl-op').addEventListener('click', () => {
  state.cylBrush.op = state.cylBrush.op === 'add' ? 'sub' : 'add';
  const b = $('cyl-op');
  b.textContent = state.cylBrush.op === 'add' ? '加料' : '打孔';
  b.classList.toggle('active', state.cylBrush.op === 'sub');
});
// 积木笔刷：加料 / 挖槽（减法长方体，用来切 U 形槽、台阶槽）
$('box-op').addEventListener('click', () => {
  state.boxBrush.op = state.boxBrush.op === 'add' ? 'sub' : 'add';
  const b = $('box-op');
  b.textContent = state.boxBrush.op === 'add' ? '加料' : '挖槽';
  b.classList.toggle('active', state.boxBrush.op === 'sub');
  scene.setGhostOp(state.boxBrush.op);
  hintEl.innerHTML = state.boxBrush.op === 'sub'
    ? '<b>挖槽</b>：按所选尺寸拉出的长方体是<b>减法</b>（红框预览）——用来切 U 形槽/凹口。再点一次「挖槽」回到加料'
    : HINTS[state.mode];
});
for (const [sel, def, units] of [['cyl-r', 1, [0.5, 1, 1.5, 2, 2.5, 3]], ['cyl-len', 2, [1, 2, 3, 4, 6, 8]]]) {
  const el = $(sel);
  for (const u of units) {
    const opt = document.createElement('option');
    opt.value = String(u); opt.textContent = String(u);
    if (u === def) opt.selected = true;
    el.appendChild(opt);
  }
}
state.cylBrush.r = 2; state.cylBrush.len = 4;

// ---------- 剖切控件 ----------
$('sec-on').addEventListener('change', (e) => { state.section.on = e.target.checked; recompute(); });
$('sec-axis').addEventListener('change', (e) => { state.section.axis = e.target.value; recompute(); });
$('sec-pos').addEventListener('input', (e) => { state.section.c = +e.target.value; recompute(); });
$('sec-dir').addEventListener('click', () => { state.section.dir *= -1; recompute(); });

// 在图纸上点击放置剖切线（主视图：⊥长度/⊥高度；俯视图：⊥深度）
sheetEl.addEventListener('click', (e) => {
  const s = state.section;
  if (!s.on || !lastLayout) return;
  const svg = sheetEl.querySelector('svg');
  const b = voxelBounds(currentVoxels);
  if (!svg || !b) return;
  const r = svg.getBoundingClientRect();
  const L = lastLayout;
  const sc = r.width / L.W;
  const px = (e.clientX - r.left) / sc;
  const py = (e.clientY - r.top) / sc;
  if (s.axis === 'z') {
    if (px >= L.T.x - 4 && px <= L.T.x + L.Tw + 4 && py >= L.T.y - 4 && py <= L.T.y + L.Th + 4) {
      s.c = b.k0 + Math.round((py - L.T.y) / L.S);
      recompute();
    }
    return;
  }
  if (px >= L.F.x - 4 && px <= L.F.x + L.Fw + 4 && py >= L.F.y - 4 && py <= L.F.y + L.Fh + 4) {
    if (s.axis === 'x') s.c = b.i0 + Math.round((px - L.F.x) / L.S);
    else s.c = b.j0 + Math.round((L.F.y + L.Fh - py) / L.S);
    recompute();
  }
});

// 视角按钮
for (const btn of document.querySelectorAll('[data-cam]')) {
  btn.addEventListener('click', () => scene.snapCam(btn.dataset.cam));
}

// ---------- 页签：搭积木 / 画三视图 ----------
const DRAW_HINT = '画三视图：左键旋转 / 滚轮缩放 / 右键平移 —— 左侧实体随右侧涂色<b>实时重建</b>；按 1 2 3 4 切换标准视角';
const draw = createDrawMode({
  onVoxels(voxels) {
    scene.setVoxels(voxels);
    if (document.body.dataset.mode === 'draw') applySection(voxels);
  },
  onCyls(list) {
    // 画三视图页签自己会把圆柱施加到体素上并显示，这里只同步到编辑器状态，
    // 不能 recompute()——那会用「积木+圆柱」覆盖掉画布的三维显示
    state.cyls = list.map((c) => ({ ...c }));
  },
  onLoadBoxes(boxes, cyls) {
    pushHistory();
    state.boxes = boxes;
    state.cyls = (cyls || []).map((c) => ({ ...c }));
    setTab('build');
    recompute();
    scene.snapCam('iso');
  },
});

function setTab(t) {
  document.body.dataset.mode = t;
  $('tab-build').classList.toggle('active', t === 'build');
  $('tab-draw').classList.toggle('active', t === 'draw');
  $('sheet-section').hidden = t !== 'build';
  $('draw-panel').hidden = t !== 'draw';
  // 剖切工作台在两个页签间移动（数据源自动切换：积木体素 / 重建体素）
  const secCtl = $('section-ctl'), secBox = $('section-box');
  if (t === 'draw') {
    const anchor = $('draw-actions');
    anchor.parentNode.insertBefore(secCtl, anchor);
    anchor.parentNode.insertBefore(secBox, anchor);
  } else {
    $('sheet-section').insertBefore(secCtl, sheetEl);
    $('sheet-section').insertBefore(secBox, sheetEl.nextSibling);
  }
  if (t === 'draw') {
    scene.setMode('orbit');
    hintEl.innerHTML = DRAW_HINT;
    draw.refresh();
  } else {
    setMode(state.mode); // 恢复建造交互与提示
    recompute();         // 从积木列表恢复实体
  }
}
$('tab-build').addEventListener('click', () => setTab('build'));
$('tab-draw').addEventListener('click', () => setTab('draw'));

// 键盘
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  const inDraw = document.body.dataset.mode === 'draw';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (inDraw) draw.undo(); else undo();
    return;
  }
  if (inDraw) {
    switch (e.key) {
      case '1': scene.snapCam('front'); break;
      case '2': scene.snapCam('top'); break;
      case '3': scene.snapCam('left'); break;
      case '4': scene.snapCam('iso'); break;
    }
    return;
  }
  switch (e.key.toLowerCase()) {
    case 'b': setMode('build'); break;
    case 'd': setMode('del'); break;
    case 'o': setMode('orbit'); break;
    case '1': scene.snapCam('front'); break;
    case '2': scene.snapCam('top'); break;
    case '3': scene.snapCam('left'); break;
    case '4': scene.snapCam('iso'); break;
  }
});

// ---------- 启动 ----------
state.boxes = EXAMPLES[0].boxes.map((b) => ({ ...b }));
state.cyls = (EXAMPLES[0].cyls || []).map((c) => ({ ...c }));
exSel.value = EXAMPLES[0].id;
setMode('build');
recompute();
scene.snapCam('iso');
