// ============================================================
// drawmode.js —— 「画三视图」模式
// 上传题目图作底图 → 沿底图涂画三个视图 → 实时重建三维
// 工具：涂（材料）/ 擦（涂错）/ 挖（沿视线挖穿，做凹槽）/ 补（恢复）
// ============================================================

import { DN, reconstructHull, rayCells, boxesFromVoxels } from './core/reconstruct.js';
import { boxesToVoxels, voxelBounds, cylVoxels } from './core/model.js';
import { computeAllViews, computeViewLines } from './core/projection.js';
import { composeSheet } from './core/svgview.js';
import { extractView } from './core/lines.js';
import { interpret, matchScore, viewSegsToCanvas } from './core/interpret.js';
import { autoCyls } from './core/autoholes.js';

const S = 10;                 // 画布格像素
const SIZE = DN * S;          // 画布边长
const VIEWS = ['front', 'top', 'left'];
const VIEW_NAMES = { front: '主视图', top: '俯视图', left: '左视图' };

export function createDrawMode(hooks) {
  const masks = { front: new Set(), top: new Set(), left: new Set() };
  let carve = new Set();
  let cyls = [];          // 由圆检测生成的圆柱基元（多为减法=孔），与涂色重建结果合体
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

    // 线叠画（全部在画布坐标）：青色=底图提取线；绿=推导视图模型线；深色=已涂视图的模型线
    const drawSegList = (segs, style, w, dash) => {
      if (!segs || !segs.length) return;
      ctx.lineWidth = w; ctx.strokeStyle = style;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      for (const s of segs) { ctx.moveTo(s.x1 * S, s.y1 * S); ctx.lineTo(s.x2 * S, s.y2 * S); }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    if (extracted[v] && !extracted[v].hasCurves) {
      drawSegList(extracted[v].solid, 'rgba(14,127,168,0.9)', 1.2);
      drawSegList(extracted[v].dashed, 'rgba(14,127,168,0.7)', 1.0, [4, 3]);
    }
    if (result && result.voxels.size && !(extracted[v] && extracted[v].hasCurves)) {
      const b = voxelBounds(result.voxels);
      const lv = computeViewLines(result.voxels, v);
      const vis = viewSegsToCanvas(v, b, lv.visible, DN);
      const hid = viewSegsToCanvas(v, b, lv.hidden, DN);
      if (!masks[v].size) {
        drawSegList(vis, '#1d7a41', 1.8);
        drawSegList(hid, '#2f9e5f', 1.1, [4, 3]);
      } else {
        drawSegList(vis, 'rgba(12,22,32,0.85)', 1.5);
        drawSegList(hid, 'rgba(12,22,32,0.6)', 1.0, [4, 2.5]);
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
  /** 把圆柱基元施加到体素上（加料并集 / 打孔删格） */
  function applyCyls(vox) {
    if (!cyls.length) return vox;
    const out = new Set(vox);
    for (const c of cyls) {
      const cv = cylVoxels(c);
      if (c.op === 'sub') { for (const k of cv) out.delete(k); }
      else { for (const k of cv) out.add(k); }
    }
    return out;
  }

  function reconstruct() {
    result = reconstructHull(masks, carve);
    const shown = applyCyls(result.voxels);   // 显示/校验用：轮廓解 − 孔
    for (const v of VIEWS) drawView(v);
    hooks.onVoxels(shown);
    if (hooks.onCyls) hooks.onCyls(cyls);

    const views = computeAllViews(shown);
    const { svg } = composeSheet(views, { cell: 7, showGuides: false, margin: 14 });
    $('draw-sheet').innerHTML = svg;

    const overN = result.stats.over, underN = result.stats.under;
    let statsHtml =
      `实体 <b>${shown.size}</b> 体素` +
      (cyls.length ? ` · <span class="chip chip-curve">⭘${cyls.length} 圆柱</span>` : '') +
      (overN ? ` · <span class="chip chip-over">矛盾 ${overN} 格</span>` : '') +
      (underN ? ` · <span class="chip chip-under">自动推导 ${underN} 格</span>` : '');
    // 线匹配徽章（识别过底图的视图）
    const active = {};
    for (const vv of VIEWS) if (extracted[vv]) active[vv] = extracted[vv];
    if (Object.keys(active).length && shown.size) {
      const ms = matchScore(shown, active, masks);
      for (const vv of VIEWS) {
        if (extracted[vv] && extracted[vv].hasCurves) {
          statsHtml += ` · <span class="chip chip-curve">${VIEW_NAMES[vv]}曲面·仅剪影</span>`;
          if (extracted[vv].circles && extracted[vv].circles.length) {
            statsHtml += `<span class="chip chip-curve">⭘${extracted[vv].circles.length} 圆·点⭘转基元</span>`;
          }
          continue;
        }
        if (!ms.per[vv]) continue;
        const p = ms.per[vv];
        statsHtml += ` · ${VIEW_NAMES[vv]}线 <b>${p.inter}/${p.total}</b>` + (p.sym ? `<span class="chip chip-over">Δ${p.sym}</span>` : '✓');
      }
    }
    $('draw-stats').innerHTML = statsHtml;

    const paintedAny = masks.front.size || masks.top.size || masks.left.size;
    let hint;
    if (!paintedAny) {
      hint = '① 点视图右上角 📷 上传题目图当<b>底图</b>（右键拖动=移动，滚轮=缩放）　② 点 <b>🪄</b> 自动线级识别：外轮廓+孔/盲凹槽自动判定，多数题<b>零校对</b>直接出三维；青色线=底图提取线，深色/绿线=模型线，二者重合即正确　③ 个别对不上的用 涂/擦/挖/补 微调';
    } else if (result.stats.contradiction) {
      hint = '⚠ 三个视图的取值范围没有交集——检查一下是不是某个视图涂错了位置';
    } else if (overN) {
      hint = '<b>红色格 = 矛盾</b>：这里涂了色，但按其他视图实体到不了这里。常见原因：① 两张底图的<b>缩放/位置没对齐</b>（用缩放滑杆/右键拖动对齐）；② 该处本应是孔/槽 → 用[擦]擦掉或用[挖]处理';
    } else if (underN) {
      hint = '<b>绿色图线 = 系统由当前实体自动推导出的视图</b>（该视图还没涂）——这就是“给两个视图自动补第三视图”。点该视图标题栏的 <b>[✓采纳]</b> 可一键转为涂色，也可直接生成积木';
    } else {
      hint = '✓ 三视图与实体完全一致！已涂视图上的<b>深色线 = 实体应有的图线</b>，与底图逐线对照：底图有而深色线没有 = 实体缺特征（通孔/凹槽用[擦]在俯视图擦出孔区，或用[挖]/[补]）。确认无误后可点「→ 生成积木」导出，或勾选「剖切」出剖视图';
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
      y: cyls.map((c) => ({ ...c })),
    });
    if (history.length > 60) history.shift();
  }
  function undo() {
    const s = history.pop();
    if (!s) return;
    masks.front = new Set(s.f); masks.top = new Set(s.t); masks.left = new Set(s.l);
    carve = new Set(s.c);
    cyls = (s.y || []).map((c) => ({ ...c }));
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

  // ---------- 阶段3：底图自动识别（线级读取 + 孔/挖假设搜索）----------
  const RES = 400; // 识别分辨率（画布 200px 的 2 倍，利于闭缝与虚线分辨）
  const off = document.createElement('canvas');
  off.width = RES; off.height = RES;
  const offCtx = off.getContext('2d', { willReadFrequently: true });
  const extracted = { front: null, top: null, left: null };

  /** 把某视图的底图按当前对齐变换渲染 → 线级提取（不直接改蒙版） */
  function recognizeView(v) {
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
    const ex = extractView(imgData, { dn: DN });
    if (ex.sil.size === 0) return false;
    extracted[v] = {
      solid: ex.solid,     // 画布坐标（匹配与叠画用）
      dashed: ex.dashed,
      circles: ex.circles || [],
      hasCurves: ex.hasCurves,
      skipLines: ex.hasCurves, // 曲面视图只提供剪影约束，不参与图线裁判
      sil: new Set([...ex.sil].map((s) => { const p = s.split(','); const [u, vv] = toMask(v, +p[0], +p[1]); return `${u},${vv}`; })),
      regions: ex.regions.map((rg) => new Set([...rg].map((s) => { const p = s.split(','); const [u, vv] = toMask(v, +p[0], +p[1]); return `${u},${vv}`; }))),
    };
    return true;
  }

  /** 对所有已提取的视图跑自动解释（孔/挖近半/挖远半 假设搜索），并**自动**套用推断出的孔 */
  function runInterpret() {
    const active = {};
    for (const v of VIEWS) if (extracted[v]) active[v] = extracted[v];
    if (!Object.keys(active).length) return false;
    pushHistory();
    const r = interpret(active);
    for (const v of VIEWS) if (active[v]) masks[v] = new Set(r.masks[v]);
    carve = new Set(r.carve);
    // 一步到位：自动从圆/虚线对推孔，不需要用户再点 ⭘
    const hull = reconstructHull(masks, carve);
    const auto = autoCyls(hull, active, masks, DN);
    cyls = auto.cyls;
    reconstruct();
    const bad = Object.entries(r.per).filter(([, p]) => p.sym > 0 || !p.silOk);
    const curved = VIEWS.filter((v) => extracted[v] && extracted[v].hasCurves);
    if (curved.length) {
      $('draw-hint').innerHTML =
        `✓ 已自动重建（含曲面）。` +
        (auto.notes.length
          ? `自动推断出 <b>${auto.cyls.length}</b> 个孔：${auto.notes.join('；')}。`
          : '未推断出孔。') +
        `若某个孔不该有，按 <b>撤销</b> 即可回退；需要加实心圆柱请切「搭积木」用圆柱笔刷。` +
        (bad.length ? `\n仍对不上的视图：${bad.map(([v]) => VIEW_NAMES[v]).join('、')}` : '');
    } else {
      $('draw-hint').innerHTML = bad.length
        ? `🪄 已自动解释，但 <b>${bad.map(([v]) => VIEW_NAMES[v]).join('、')}</b> 仍有线对不上（Δ=差异线数）：对照青色提取线与深色模型线，用 涂/擦/挖/补 微调`
        : '🪄 自动解释完成：<b>三视图所有线（含虚线）与实体完全吻合</b>，无需校对。可直接生成积木或开剖切';
    }
    return true;
  }

  document.querySelectorAll('[data-recog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.recog;
      if (!underlays[v]) {
        $('draw-hint').innerHTML = `先给<b>${VIEW_NAMES[v]}</b>上传底图（📷）并对齐，再点 🪄`;
        return;
      }
      if (recognizeView(v)) runInterpret();
      else $('draw-hint').innerHTML = '没识别到轮廓：检查底图是否对齐到画布、线条是否清晰';
    });
  });
  $('draw-recog-all').addEventListener('click', () => {
    const targets = VIEWS.filter((v) => underlays[v]);
    if (!targets.length) {
      $('draw-hint').innerHTML = '先给视图上传底图（📷）并对齐，再点 🪄';
      return;
    }
    let n = 0;
    for (const v of targets) if (recognizeView(v)) n++;
    if (n) runInterpret();
    else $('draw-hint').innerHTML = '没识别到轮廓：检查底图对齐与清晰度';
  });

  // ⭘：把检测到的圆转成圆柱基元
  // 判定语义（关键）：看「圆内部是否已涂色」——
  //   内部已涂色 → 这个圆就是该视图的外轮廓，涂色已经表达了它，再加实心圆柱只会把模型封顶 → 跳过；
  //   内部未涂色 → 它是孔/凹腔 → 生成减法圆柱，沿该视图的视线方向贯穿。
  // 旧实现用"圆心那一格是否涂色"判断，且一律贯穿整个包围盒，导致按一下就封顶。
  const AXIS_OF = { front: 'z', top: 'y', left: 'x' };
  const AXIS_NAME = { x: '长度', y: '高度', z: '深度' };
  document.querySelectorAll('[data-circ]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.circ;
      const ex = extracted[v];
      if (!ex || !ex.circles || !ex.circles.length || !result || !result.voxels.size) {
        $('draw-hint').innerHTML = '先 🪄 识别出圆（曲面视图徽章会显示 ⭘n），再点 ⭘';
        return;
      }
      const b = voxelBounds(result.voxels);
      const axis = AXIS_OF[v];
      const holes = [];
      const skipped = [];
      for (const c of ex.circles) {
        const u = c.cx;
        const vv = v === 'top' ? c.cy : DN - 1 - c.cy;
        // 圆内部（0.7r 以内）的涂色比例
        const rr = Math.max(1, c.r * 0.7);
        const R = Math.ceil(rr);
        let inside = 0, painted = 0;
        for (let du = -R; du <= R; du++) {
          for (let dv = -R; dv <= R; dv++) {
            if (du * du + dv * dv > rr * rr) continue;
            inside++;
            if (masks[v].has(`${Math.round(u) + du},${Math.round(vv) + dv}`)) painted++;
          }
        }
        if (!inside || painted / inside >= 0.5) { skipped.push(c); continue; }
        let c1, c2;
        if (axis === 'z') { c1 = u; c2 = vv; }        // (x, y)
        else if (axis === 'y') { c1 = u; c2 = vv; }   // (x, z)
        else { c1 = vv; c2 = u; }                     // (y, z)
        const a0 = axis === 'x' ? b.i0 : axis === 'y' ? b.j0 : b.k0;
        const a1 = axis === 'x' ? b.i1 : axis === 'y' ? b.j1 : b.k1;
        // 同心重复圆去重（同轴、圆心≈、半径≈）
        const dup = holes.some((h) => h.axis === axis
          && Math.abs(h.c1 - c1) <= 0.4 && Math.abs(h.c2 - c2) <= 0.4 && Math.abs(h.r - c.r) <= 0.4);
        if (dup) continue;
        holes.push({ axis, a0, a1, c1, c2, r: c.r, op: 'sub' });
      }
      if (!holes.length) {
        $('draw-hint').innerHTML =
          `⭘ 检测到 <b>${ex.circles.length}</b> 个圆，但圆内部都已涂色 → 判定为<b>外轮廓</b>（已由涂色表达），` +
          `不做加料圆柱（否则会把模型封顶）。需要实心圆柱请切「搭积木」页签用<b>圆柱笔刷</b>手动加`;
        return;
      }
      pushHistory();
      cyls = holes.slice();
      reconstruct();
      $('draw-hint').innerHTML =
        `⭘ 已生成 <b>${holes.length}</b> 个<b>减法圆柱（孔）</b>，沿${AXIS_NAME[axis]}贯穿；` +
        (skipped.length ? `另有 ${skipped.length} 个圆内部已涂色，判为外轮廓已跳过。` : '') +
        `三维里孔已挖出，三视图会显示孔的虚线；点「→ 生成积木」可带圆柱一起进入编辑器`;
    });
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
    cyls = [];
    reconstruct();
  });
  $('draw-load').addEventListener('click', () => {
    if (!result || result.voxels.size === 0) {
      $('draw-hint').innerHTML = '还没有实体——先在视图上涂色';
      return;
    }
    // 积木取轮廓解（不含孔），圆柱（孔）单独带过去，编辑器里 = 积木 ∪ 圆柱 − 孔
    hooks.onLoadBoxes(boxesFromVoxels(result.voxels), cyls.map((c) => ({ ...c })));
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
    // 桥洞块：U 形槽前后贯通 + 中段上下通孔（俯视图带“洞”的真实题形）
    bridge() {
      const vox = boxesToVoxels([
        { x: 0, y: 0, z: 0, w: 1, h: 3, d: 1 },
        { x: 3, y: 0, z: 0, w: 1, h: 3, d: 1 },
        { x: 1, y: 0, z: 0, w: 2, h: 1, d: 1 },
        { x: 0, y: 0, z: 1, w: 1, h: 3, d: 1 },
        { x: 3, y: 0, z: 1, w: 1, h: 3, d: 1 },
        { x: 0, y: 0, z: 2, w: 1, h: 3, d: 1 },
        { x: 3, y: 0, z: 2, w: 1, h: 3, d: 1 },
        { x: 1, y: 0, z: 2, w: 2, h: 1, d: 1 },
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
    cyls = [];
    fn();
    reconstruct();
    e.target.value = '';
  });

  select('front');
  reconstruct();

  return { refresh: reconstruct, undo, hasContent: () => !!(result && result.voxels.size) };
}
