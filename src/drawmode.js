// ============================================================
// drawmode.js —— 「画三视图」模式
// 上传题目图作底图 → 沿底图涂画三个视图 → 实时重建三维
// 工具：涂（材料）/ 擦（涂错）/ 挖（沿视线挖穿，做凹槽）/ 补（恢复）
// ============================================================

import { DN, reconstructHull, rayCells, boxesFromVoxels } from './core/reconstruct.js';
import { boxesToVoxels } from './core/model.js';
import { computeAllViews, computeViewLines } from './core/projection.js';
import { composeSheet } from './core/svgview.js';
import { pixelsToMask } from './core/vectorize.js';

const S = 10;                 // 画布格像素
const SIZE = DN * S;          // 画布边长
const VIEWS = ['front', 'top', 'left'];
const VIEW_NAMES = { front: '主视图', top: '俯视图', left: '左视图' };

export function createDrawMode(hooks) {
  const masks = { front: new Set(), top: new Set(), left: new Set() };
  let carve = new Set();
  let tool = 'paint';
  let selected = 'front';
  const underlays = { front: null, top: null, left: null };
  const history = [];
  let result = null;
  let stroke = null;
  let pan = null;

  const $ = (id) => document.getElementById(id);
  const canvases = {}, ctxs = {};
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (const v of VIEWS) {
    const cv = $('cv-' + v);
    cv.width = SIZE * dpr;
    cv.height = SIZE * dpr;
    cv.style.width = SIZE + 'px';
    cv.style.height = SIZE + 'px';
    canvases[v] = cv;
    ctxs[v] = cv.getContext('2d');
  }

  // 画布行列 ↔ 蒙版坐标 (u,v)
  //   front/left: v 向上（行 = DN-1-v）；top: 行 = k（上=后，下=前）
  const toMask = (v, c, r) => (v === 'top' ? [c, r] : [c, DN - 1 - r]);
  const toCanvas = (v, u, vv) => (v === 'top' ? [u, vv] : [u, DN - 1 - vv]);

  // ---------- 绘制 ----------
  function drawView(v) {
    const ctx = ctxs[v];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, SIZE, SIZE);

    // 底图
    const ul = underlays[v];
    if (ul && ul.img.complete && ul.img.naturalWidth) {
      ctx.globalAlpha = ul.opacity;
      ctx.drawImage(ul.img, ul.ox, ul.oy,
        ul.img.naturalWidth * ul.base * ul.zoom,
        ul.img.naturalHeight * ul.base * ul.zoom);
      ctx.globalAlpha = 1;
    }

    const fillCell = (key, style) => {
      const p = key.split(',');
      const [x, y] = toCanvas(v, +p[0], +p[1]);
      ctx.fillStyle = style;
      ctx.fillRect(x * S, y * S, S, S);
    };

    // 已涂区域
    for (const key of masks[v]) fillCell(key, 'rgba(47,110,190,0.30)');

    // 未涂视图：用正式图线画出系统推导的视图（绿实线/绿虚线）
    if (!masks[v].size && result && result.voxels.size) {
      const lv = computeViewLines(result.voxels, v);
      const pt = (u, vv) => (v === 'top' ? [u * S, vv * S] : [u * S, (DN - vv) * S]);
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#1d7a41';
      ctx.beginPath();
      for (const sg of lv.visible) {
        const a = pt(sg.x1, sg.y1), b2 = pt(sg.x2, sg.y2);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b2[0], b2[1]);
      }
      ctx.stroke();
      if (lv.hidden.length) {
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = '#2f9e5f';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (const sg of lv.hidden) {
          const a = pt(sg.x1, sg.y1), b2 = pt(sg.x2, sg.y2);
          ctx.moveTo(a[0], a[1]); ctx.lineTo(b2[0], b2[1]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (result) {
      // 矛盾格（涂了但实体到不了）
      for (const key of result.over[v]) fillCell(key, 'rgba(224,74,60,0.55)');
      // 自动推导的建议轮廓（该视图未涂时）
      if (result.under[v].size) {
        for (const key of result.under[v]) {
          const p = key.split(',');
          const [x, y] = toCanvas(v, +p[0], +p[1]);
          ctx.fillStyle = 'rgba(38,160,90,0.15)';
          ctx.fillRect(x * S, y * S, S, S);
          ctx.strokeStyle = 'rgba(30,130,70,0.8)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 2]);
          ctx.strokeRect(x * S + 0.5, y * S + 0.5, S - 1, S - 1);
          ctx.setLineDash([]);
        }
      }
    }

    // 网格：每格细线、每单位（2格）粗线
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(90,120,150,0.16)';
    ctx.beginPath();
    for (let c = 1; c < DN; c++) {
      if (c % 2 === 0) continue;
      ctx.moveTo(c * S + 0.5, 0); ctx.lineTo(c * S + 0.5, SIZE);
      ctx.moveTo(0, c * S + 0.5); ctx.lineTo(SIZE, c * S + 0.5);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(70,100,130,0.42)';
    ctx.beginPath();
    for (let c = 2; c < DN; c += 2) {
      ctx.moveTo(c * S + 0.5, 0); ctx.lineTo(c * S + 0.5, SIZE);
      ctx.moveTo(0, c * S + 0.5); ctx.lineTo(SIZE, c * S + 0.5);
    }
    ctx.stroke();
    ctx.strokeStyle = '#5b7288';
    ctx.strokeRect(0.5, 0.5, SIZE - 1, SIZE - 1);

    // 方向标记
    ctx.fillStyle = '#7d90a0';
    ctx.font = '9px sans-serif';
    if (v === 'top') ctx.fillText('前 ↓', SIZE / 2 - 10, SIZE - 4);
    if (v === 'left') ctx.fillText('前 →', SIZE - 26, SIZE / 2 + 3);
    if (v === 'front') ctx.fillText('前 ⊙(朝你)', SIZE - 52, SIZE - 4);
  }

  // ---------- 重建与反馈 ----------
  function reconstruct() {
    result = reconstructHull(masks, carve);
    for (const v of VIEWS) drawView(v);
    hooks.onVoxels(result.voxels);

    const views = computeAllViews(result.voxels);
    const { svg } = composeSheet(views, { cell: 7, showGuides: false, margin: 14 });
    $('draw-sheet').innerHTML = svg;

    const overN = result.stats.over, underN = result.stats.under;
    $('draw-stats').innerHTML =
      `实体 <b>${result.stats.voxels}</b> 体素` +
      (overN ? ` · <span class="chip chip-over">矛盾 ${overN} 格</span>` : '') +
      (underN ? ` · <span class="chip chip-under">自动推导 ${underN} 格</span>` : '');

    const paintedAny = masks.front.size || masks.top.size || masks.left.size;
    let hint;
    if (!paintedAny) {
      hint = '① 点视图右上角 📷 上传题目图当<b>底图</b>（右键拖动=移动，滚轮=缩放）　② 点 <b>🪄</b> 自动识别该视图外轮廓（或工具栏「🪄 自动识别三视图」一次跑全部），也可用<b>[涂]</b>手动涂　③ 孔/凹槽用[擦][挖][补]校对；左侧实时重建三维';
    } else if (result.stats.contradiction) {
      hint = '⚠ 三个视图的取值范围没有交集——检查一下是不是某个视图涂错了位置';
    } else if (overN) {
      hint = '<b>红色格 = 矛盾</b>：这里涂了色，但按其他视图实体到不了这里。修改涂色；若是[挖]过头，用[补]涂回来';
    } else if (underN) {
      hint = '<b>绿色图线 = 系统由当前实体自动推导出的视图</b>（该视图还没涂）——这就是“给两个视图自动补第三视图”。点该视图标题栏的 <b>[✓采纳]</b> 可一键转为涂色，也可直接生成积木';
    } else {
      hint = '✓ 三视图与实体完全一致！可以点「→ 生成积木并进入搭建编辑器」导出 DXF / STL，或继续修改';
    }
    $('draw-hint').innerHTML = hint;
  }

  let rafPending = false;
  function scheduleReconstruct() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; reconstruct(); });
  }

  // ---------- 历史 ----------
  function pushHistory() {
    history.push({
      f: [...masks.front], t: [...masks.top], l: [...masks.left], c: [...carve],
    });
    if (history.length > 60) history.shift();
  }
  function undo() {
    const s = history.pop();
    if (!s) return;
    masks.front = new Set(s.f); masks.top = new Set(s.t); masks.left = new Set(s.l);
    carve = new Set(s.c);
    reconstruct();
  }

  // ---------- 指针交互 ----------
  function cellFromEvent(v, e) {
    const rect = canvases[v].getBoundingClientRect();
    const c = Math.floor((e.clientX - rect.left) / rect.width * DN);
    const r = Math.floor((e.clientY - rect.top) / rect.height * DN);
    if (c < 0 || c >= DN || r < 0 || r >= DN) return null;
    return toMask(v, c, r);
  }

  function applyCell(v, u, vv) {
    const mk = `${u},${vv}`;
    if (tool === 'paint') masks[v].add(mk);
    else if (tool === 'erase') masks[v].delete(mk);
    else if (tool === 'dig') for (const vk of rayCells(v, u, vv)) carve.add(vk);
    else if (tool === 'fill') for (const vk of rayCells(v, u, vv)) carve.delete(vk);
  }

  function applyStroke(e) {
    const cell = cellFromEvent(stroke.v, e);
    if (!cell) return;
    const [u, v] = cell;
    const last = stroke.last;
    if (last) {
      // 两次采样之间插值，快速滑动不漏格
      const du = u - last[0], dv = v - last[1];
      const steps = Math.max(Math.abs(du), Math.abs(dv));
      for (let s = 1; s <= steps; s++) {
        applyCell(stroke.v,
          last[0] + Math.round(du * s / steps),
          last[1] + Math.round(dv * s / steps));
      }
    } else {
      applyCell(stroke.v, u, v);
    }
    stroke.last = [u, v];
    drawView(stroke.v);
    scheduleReconstruct();
  }

  for (const v of VIEWS) {
    const cv = canvases[v];
    cv.addEventListener('pointerdown', (e) => {
      select(v);
      if (e.button === 2 || e.altKey) {
        pan = { v, x: e.clientX, y: e.clientY };
        cv.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (e.button !== 0) return;
      pushHistory();
      stroke = { v, last: null };
      applyStroke(e);
      cv.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener('pointermove', (e) => {
      if (pan && pan.v === v) {
        const ul = underlays[v];
        if (ul) {
          ul.ox += e.clientX - pan.x;
          ul.oy += e.clientY - pan.y;
          pan.x = e.clientX; pan.y = e.clientY;
          drawView(v);
        }
        return;
      }
      if (stroke && stroke.v === v) applyStroke(e);
    });
    cv.addEventListener('pointerup', () => { stroke = null; pan = null; });
    cv.addEventListener('pointercancel', () => { stroke = null; pan = null; });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('wheel', (e) => {
      const ul = underlays[v];
      if (!ul) return;
      e.preventDefault();
      select(v);
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const nz = Math.min(6, Math.max(0.15, ul.zoom * Math.exp(-e.deltaY * 0.0012)));
      const kk = nz / ul.zoom;
      ul.ox = mx - (mx - ul.ox) * kk;
      ul.oy = my - (my - ul.oy) * kk;
      ul.zoom = nz;
      syncUlBar();
      drawView(v);
    }, { passive: false });
  }

  // ---------- 底图上传 / 选中视图 ----------
  const ulFile = $('ul-file');
  const ulTarget = $('ul-target');
  const ulOpacity = $('ul-opacity');
  const ulZoom = $('ul-zoom');

  function select(v) {
    selected = v;
    document.querySelectorAll('.dcell').forEach((el) => {
      el.classList.toggle('selected', el.dataset.view === v);
    });
    ulTarget.textContent = '当前: ' + VIEW_NAMES[v];
    syncUlBar();
  }
  function syncUlBar() {
    const ul = underlays[selected];
    ulOpacity.disabled = !ul;
    ulZoom.disabled = !ul;
    if (ul) { ulOpacity.value = String(ul.opacity); ulZoom.value = String(ul.zoom); }
  }

  function uploadTo(v) {
    ulFile.dataset.target = v;
    ulFile.click();
  }
  ulFile.addEventListener('change', () => {
    const file = ulFile.files && ulFile.files[0];
    const target = ulFile.dataset.target || selected;
    ulFile.value = '';
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      const base = Math.min(SIZE / img.width, SIZE / img.height);
      underlays[target] = {
        img, base, zoom: 1,
        ox: (SIZE - img.width * base) / 2,
        oy: (SIZE - img.height * base) / 2,
        opacity: 0.5,
      };
      select(target);
      drawView(target);
    };
    img.src = URL.createObjectURL(file);
  });

  document.querySelectorAll('[data-ulfor]').forEach((btn) => {
    btn.addEventListener('click', () => uploadTo(btn.dataset.ulfor));
  });
  document.querySelectorAll('[data-clearv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.clearv;
      pushHistory();
      masks[v].clear();
      reconstruct();
    });
  });
  document.querySelectorAll('[data-adopt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.adopt;
      const derived = result && result.under[v];
      if (!derived || derived.size === 0) return;
      pushHistory();
      masks[v] = new Set(derived);
      reconstruct();
    });
  });

  // ---------- 阶段3：底图自动识别 ----------
  const RES = 400; // 识别分辨率（画布 200px 的 2 倍，利于闭缝）
  const off = document.createElement('canvas');
  off.width = RES; off.height = RES;
  const offCtx = off.getContext('2d', { willReadFrequently: true });

  /** 把某视图的底图按当前对齐变换渲染 → 矢量化 → 填入蒙版 */
  function recognize(v) {
    const ul = underlays[v];
    if (!ul || !ul.img.complete || !ul.img.naturalWidth) return false;
    const kk = RES / SIZE;
    offCtx.fillStyle = '#ffffff';
    offCtx.fillRect(0, 0, RES, RES);
    offCtx.drawImage(ul.img,
      ul.ox * kk, ul.oy * kk,
      ul.img.naturalWidth * ul.base * ul.zoom * kk,
      ul.img.naturalHeight * ul.base * ul.zoom * kk);
    const imgData = offCtx.getImageData(0, 0, RES, RES);
    const raw = pixelsToMask(imgData, { dn: DN });
    if (raw.size === 0) return false;
    const mapped = new Set();
    for (const s of raw) {
      const p = s.split(',');
      const [u, vv] = toMask(v, +p[0], +p[1]);
      mapped.add(`${u},${vv}`);
    }
    masks[v] = mapped;
    return true;
  }

  document.querySelectorAll('[data-recog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.recog;
      if (!underlays[v]) {
        $('draw-hint').innerHTML = `先给<b>${VIEW_NAMES[v]}</b>上传底图（📷），对齐后再点 🪄 识别`;
        return;
      }
      pushHistory();
      const ok = recognize(v);
      reconstruct();
      if (!ok) $('draw-hint').innerHTML = '没识别到轮廓：检查底图是否对齐到画布、线条是否清晰';
    });
  });
  $('draw-recog-all').addEventListener('click', () => {
    const targets = VIEWS.filter((v) => underlays[v]);
    if (!targets.length) {
      $('draw-hint').innerHTML = '先给视图上传底图（📷），对齐后再点 🪄';
      return;
    }
    pushHistory();
    let n = 0;
    for (const v of targets) if (recognize(v)) n++;
    reconstruct();
    $('draw-hint').innerHTML = n
      ? `🪄 已识别 ${n} 个视图的外轮廓。<b>请校对</b>：孔/凹槽用[擦][挖][补]修正；识别只保证外轮廓，内部闭合轮廓会被当作材料填入`
      : '没识别到轮廓：检查底图对齐与清晰度';
  });
  $('ul-set').addEventListener('click', () => uploadTo(selected));
  $('ul-del').addEventListener('click', () => {
    underlays[selected] = null;
    drawView(selected);
    syncUlBar();
  });
  ulOpacity.addEventListener('input', () => {
    const ul = underlays[selected];
    if (ul) { ul.opacity = +ulOpacity.value; drawView(selected); }
  });
  ulZoom.addEventListener('input', () => {
    const ul = underlays[selected];
    if (ul) {
      const nz = +ulZoom.value;
      const c = SIZE / 2;
      const kk = nz / ul.zoom;
      ul.ox = c - (c - ul.ox) * kk;
      ul.oy = c - (c - ul.oy) * kk;
      ul.zoom = nz;
      drawView(selected);
    }
  });

  // ---------- 工具 / 按钮 ----------
  document.querySelectorAll('input[name="dtool"]').forEach((r) => {
    r.addEventListener('change', () => { if (r.checked) tool = r.value; });
  });
  $('draw-undo').addEventListener('click', undo);
  $('draw-clear').addEventListener('click', () => {
    pushHistory();
    for (const v of VIEWS) masks[v].clear();
    carve = new Set();
    reconstruct();
  });
  $('draw-load').addEventListener('click', () => {
    if (!result || result.voxels.size === 0) {
      $('draw-hint').innerHTML = '还没有实体——先在视图上涂色';
      return;
    }
    hooks.onLoadBoxes(boxesFromVoxels(result.voxels));
  });

  // ---------- 演示 ----------
  const DEMOS = {
    notch() {
      const rect = (set, u0, u1, v0, v1) => {
        for (let u = u0; u < u1; u++) for (let v = v0; v < v1; v++) set.add(`${u},${v}`);
      };
      rect(masks.front, 0, 6, 0, 4);
      rect(masks.top, 0, 6, 0, 2);
      rect(masks.left, 0, 2, 0, 4);
      carve = new Set();
      // 前下半正中凹槽：主视图挖穿 i2-3×j0-1，再补回后半 (k=0)
      for (const i of [2, 3]) for (const j of [0, 1]) carve.add(`${i},${j},1`);
    },
    lshape() {
      const vox = boxesToVoxels([
        { x: 0, y: 0, z: 0, w: 1.5, h: 0.5, d: 1 },
        { x: 0, y: 0.5, z: 0, w: 0.5, h: 0.5, d: 1 },
      ]);
      for (const s of vox) {
        const p = s.split(',');
        masks.front.add(`${p[0]},${p[1]}`);
        masks.top.add(`${p[0]},${p[2]}`);
        masks.left.add(`${p[2]},${p[1]}`);
      }
      carve = new Set();
    },
    pierce() {
      const vox = boxesToVoxels([
        { x: 0, y: 0, z: 0, w: 1, h: 2, d: 1 },
        { x: 2, y: 0, z: 0, w: 1, h: 2, d: 1 },
        { x: 1, y: 0, z: 0, w: 1, h: 0.5, d: 1 },
        { x: 1, y: 1.5, z: 0, w: 1, h: 0.5, d: 1 },
      ]);
      for (const s of vox) {
        const p = s.split(',');
        masks.front.add(`${p[0]},${p[1]}`);
        masks.top.add(`${p[0]},${p[2]}`);
        masks.left.add(`${p[2]},${p[1]}`);
      }
      carve = new Set();
    },
  };
  $('draw-demo').addEventListener('change', (e) => {
    const fn = DEMOS[e.target.value];
    if (!fn) return;
    pushHistory();
    for (const v of VIEWS) masks[v].clear();
    fn();
    reconstruct();
    e.target.value = '';
  });

  select('front');
  reconstruct();

  return { refresh: reconstruct, undo, hasContent: () => !!(result && result.voxels.size) };
}
