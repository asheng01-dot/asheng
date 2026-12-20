// ============================================================
// main.js —— 视图工坊主程序：状态管理、UI 绑定、三视图刷新、导出
// ============================================================

import {
  GRID, MAX_CELLS, boxesToVoxels, boxContainsVoxel, boxLabel, normalizeBox,
} from './core/model.js';
import { computeAllViews } from './core/projection.js';
import { composeSheet } from './core/svgview.js';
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
  { id: 'empty', name: '空白（自己搭）', boxes: [] },
];

// ---------- 状态 ----------
const state = {
  boxes: [],
  history: [],
  mode: 'build',
  showHidden: true,
  showGuides: true,
  brush: { fw: 2, fh: 2, fd: 2 }, // 格数（0.5 单位）
};
let currentVoxels = new Set();
let currentViews = null;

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
function recompute() {
  currentVoxels = boxesToVoxels(state.boxes);
  scene.setVoxels(currentVoxels);
  currentViews = computeAllViews(currentVoxels);
  const { svg } = composeSheet(currentViews, {
    cell: 14,
    showHidden: state.showHidden,
    showGuides: state.showGuides,
    sub: `1 格 = 0.5 单位 = 5 mm · ${state.boxes.length} 块积木`,
  });
  sheetEl.innerHTML = svg;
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
}

// ---------- 历史 ----------
function pushHistory() {
  state.history.push(JSON.stringify(state.boxes));
  if (state.history.length > 120) state.history.shift();
}
function undo() {
  if (!state.history.length) return;
  state.boxes = JSON.parse(state.history.pop());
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
  recompute();
  scene.snapCam('iso');
});

// 视图开关
$('tg-hidden').addEventListener('change', (e) => { state.showHidden = e.target.checked; recompute(); });
$('tg-guides').addEventListener('change', (e) => { state.showGuides = e.target.checked; recompute(); });

// 视角按钮
for (const btn of document.querySelectorAll('[data-cam]')) {
  btn.addEventListener('click', () => scene.snapCam(btn.dataset.cam));
}

// ---------- 页签：搭积木 / 画三视图 ----------
const DRAW_HINT = '画三视图：左键旋转 / 滚轮缩放 / 右键平移 —— 左侧实体随右侧涂色<b>实时重建</b>；按 1 2 3 4 切换标准视角';
const draw = createDrawMode({
  onVoxels(voxels) { scene.setVoxels(voxels); },
  onLoadBoxes(boxes) {
    pushHistory();
    state.boxes = boxes;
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
exSel.value = EXAMPLES[0].id;
setMode('build');
recompute();
scene.snapCam('iso');
