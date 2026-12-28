// ============================================================
// lines.js —— 线稿提取：从底图像素中提取 横/竖 线段（区分实线/虚线）、
//             闭合区域（孔候选）、剪影蒙版（纯函数，无 DOM）
// 适用对象：轴对齐线画（工程制图三视图均为横竖线），白底深线。
// 坐标：输出全部为“画布格坐标”（col, row，row 向下），格 = 图像宽/dn。
// ============================================================

export const LINE_DEFAULTS = {
  dn: 20,        // 网格每边格数
  thresh: 165,   // 灰度阈值
  dilate: 1,     // 仅用于剪影泛洪的闭缝膨胀
  minRun: 3,     // 像素游程下限（含虚线短划）
  dashLenMax: 0.9,  // 虚线短划最大长度（格）
  gapMax: 0.9,      // 虚线间隔上限（格）
  dashCountMin: 2,  // 判定虚线所需短划数（首划常被相邻实线像素吞并，故取 2）
  minSeg: 0.9,      // 有效线段最小长度（格）：滤掉剖切符号/数字/尺寸界线等短划
  curveThresh: 0.12, // 未被横/竖笔画覆盖的线像素占比超过此值 → 曲线证据1
  shortThresh: 0.22, // 短弦笔画像素占比超过此值 → 曲线证据2（圆弧分解产物）
};

function dilate1(src, W, H) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (src[i]) { out[i] = 1; continue; }
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < W && src[yy * W + xx]) { hit = 1; break; }
        }
      }
      out[i] = hit;
    }
  }
  return out;
}

/** 提取一行/一列的游程 */
function runsAlong(get, len, cross) {
  const out = [];
  for (let c = 0; c < cross; c++) {
    let s = -1;
    for (let t = 0; t <= len; t++) {
      const on = t < len && get(t, c);
      if (on && s < 0) s = t;
      if (!on && s >= 0) { out.push({ c, s, e: t }); s = -1; }
    }
  }
  return out;
}

/** 把游程聚合成笔画：先按线宽聚簇，再把同线带上的短划链成虚线笔画 */
function strokes(runs, cs, o) {
  const els = [];
  for (const r of runs) {
    if (r.e - r.s < o.minRun) continue;
    let g = null;
    for (const cand of els) {
      if (r.c > cand.c1 + 1 || r.c < cand.c0 - 1) continue;
      const overlap = Math.min(cand.e, r.e) - Math.max(cand.s, r.s);
      // 只与“几乎同范围”的游程合并（线宽聚簇）；虚线短划不得并入长实线
      if (overlap >= 0.6 * Math.max(cand.e - cand.s, r.e - r.s)) { g = cand; break; }
    }
    if (!g) els.push({ c0: r.c, c1: r.c, s: r.s, e: r.e });
    else {
      g.c0 = Math.min(g.c0, r.c); g.c1 = Math.max(g.c1, r.c);
      g.s = Math.min(g.s, r.s); g.e = Math.max(g.e, r.e);
    }
  }
  els.sort((a, b) => (a.c0 + a.c1) - (b.c0 + b.c1) || a.s - b.s);
  const out = [];
  const used = new Array(els.length).fill(false);
  for (let i = 0; i < els.length; i++) {
    if (used[i]) continue;
    const chain = [els[i]];
    used[i] = true;
    let j = i + 1;
    while (j < els.length) {
      const a = chain[chain.length - 1], b = els[j];
      const sameBand = Math.abs((a.c0 + a.c1) / 2 - (b.c0 + b.c1) / 2) <= 2;
      const gap = b.s - a.e;
      const shortA = (a.e - a.s) <= o.dashLenMax * cs;
      const shortB = (b.e - b.s) <= o.dashLenMax * cs;
      if (sameBand && gap >= 1 && gap <= o.gapMax * cs && shortA && shortB) {
        chain.push(b); used[j] = true; j++;
      } else break;
    }
    let c0 = Infinity, c1 = -Infinity;
    for (const e of chain) { c0 = Math.min(c0, e.c0); c1 = Math.max(c1, e.c1); }
    out.push({
      c0, c1,
      s: chain[0].s,
      e: chain[chain.length - 1].e,
      dashed: chain.length >= o.dashCountMin,
    });
  }
  return out;
}

function mergeSegs(list) {
  const map = new Map();
  for (const s of list) {
    const k = `${s.orient}|${s.coord}`;
    let l = map.get(k);
    if (!l) map.set(k, (l = []));
    l.push([s.a, s.b]);
  }
  const out = [];
  for (const [k, l] of map) {
    l.sort((p, q) => p[0] - q[0]);
    const [orient, coord] = k.split('|');
    let cur = null;
    for (const [a, b] of l) {
      if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
      else { if (cur) out.push({ orient, coord: +coord, a: cur[0], b: cur[1] }); cur = [a, b]; }
    }
    if (cur) out.push({ orient, coord: +coord, a: cur[0], b: cur[1] });
  }
  return out;
}

/** 像素索引数组 → 最大 8-连通块 */
function largestComp(pix, W, H) {
  if (pix.length < 2) return pix;
  const set = new Set(pix);
  const seen = new Set();
  let best = [];
  for (const start of pix) {
    if (seen.has(start)) continue;
    const comp = [];
    const st = [start];
    seen.add(start);
    while (st.length) {
      const j = st.pop();
      comp.push(j);
      const x = j % W, y = (j / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
          const n = yy * W + xx;
          if (seen.has(n) || !set.has(n)) continue;
          seen.add(n);
          st.push(n);
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  return best;
}

/**
 * @param {{data:Uint8ClampedArray|Uint8Array,width:number,height:number}} px
 * @returns {{solid:Array, dashed:Array, sil:Set<string>, regions:Array<Set<string>>}}
 *   solid/dashed: [{orient:'h'|'v', coord, a, b}] 格坐标线段（h: y=coord, x∈[a,b)）
 */
export function extractView(px, opts = {}) {
  const o = { ...LINE_DEFAULTS, ...opts };
  const { data, width: W, height: H } = px;
  const dn = o.dn;
  const cs = W / dn;
  const N = W * H;

  const line = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const a = data[i * 4 + 3];
    const gray = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
    if (a > 40 && gray < o.thresh) line[i] = 1;
  }

  // —— 笔画提取（横 / 竖）——
  const hRuns = runsAlong((x, y) => line[y * W + x] === 1, W, H);
  const vRuns = runsAlong((y, x) => line[y * W + x] === 1, H, W);
  const hStrokes = strokes(hRuns, cs, o);   // c = 行 y
  const vStrokes = strokes(vRuns, cs, o);   // c = 列 x

  // 曲线检测：统计未被任何横/竖笔画覆盖的线像素占比（圆弧=大量斜向像素）
  let linePx = 0;
  for (let i = 0; i < N; i++) if (line[i]) linePx++;
  const covered = new Uint8Array(N);
  for (const st of hStrokes) {
    for (let c = st.c0; c <= st.c1; c++)
      for (let t = st.s; t < st.e; t++) covered[c * W + t] = 1;
  }
  for (const st of vStrokes) {
    for (let c = st.c0; c <= st.c1; c++)
      for (let t = st.s; t < st.e; t++) covered[t * W + c] = 1;
  }
  let covPx = 0;
  for (let i = 0; i < N; i++) if (line[i] && covered[i]) covPx++;
  const curveRatio = linePx ? 1 - covPx / linePx : 0;
  // 圆弧会被分解成许多短“弦”笔画（0.3~0.7 格）；直角阶梯边 ≥1 格不算
  let shortPx = 0;
  for (const st of [...hStrokes, ...vStrokes]) {
    if (st.e - st.s < 0.8 * cs && !st.dashed) shortPx += (st.c1 - st.c0 + 1) * (st.e - st.s);
  }
  const shortRatio = linePx ? shortPx / linePx : 0;

  const segs = (strokes, orient) => strokes.map((st) => {
    const coord = Math.round(((st.c0 + st.c1 + 1) / 2) / cs);
    const a = Math.round(st.s / cs);
    const b = Math.round(st.e / cs);
    return { orient, coord, a: Math.min(a, b), b: Math.max(a, b), dashed: st.dashed };
  }).filter((s) => s.b > s.a);

  const all = [...segs(hStrokes, 'h'), ...segs(vStrokes, 'v')];
  // 长度过滤：剖切符号箭头、数字笔画、尺寸界线等短划不参与图线匹配
  const kept = all.filter((s) => (s.b - s.a) >= o.minSeg);
  const solid = mergeSegs(kept.filter((s) => !s.dashed));
  const dashed = mergeSegs(kept.filter((s) => s.dashed));

  // —— 剪影 + 闭合区域 ——
  let ld = line;
  for (let d = 0; d < o.dilate; d++) ld = dilate1(ld, W, H);
  const outside = new Uint8Array(N);
  const stack = new Int32Array(N);
  let sp = 0;
  const push = (i) => { if (!outside[i] && !ld[i]) { outside[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % W, y = (i / W) | 0;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (y > 0) push(i - W);
    if (y < H - 1) push(i + W);
  }
  // 剪影：中心像素判定 + 内部占比，避免粗轮廓线在半格错位时把外侧半格涂进来
  const sil = new Set();
  for (let cv = 0; cv < dn; cv++) {
    const y0 = Math.floor(cv * H / dn), y1 = Math.max(y0 + 1, Math.floor((cv + 1) * H / dn));
    const yc = (y0 + y1 - 1) >> 1;
    for (let cu = 0; cu < dn; cu++) {
      const x0 = Math.floor(cu * W / dn), x1 = Math.max(x0 + 1, Math.floor((cu + 1) * W / dn));
      const xc = (x0 + x1 - 1) >> 1;
      let interior = 0, out = 0, tot = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * W;
        for (let x = x0; x < x1; x++) {
          tot++;
          const i = row + x;
          if (outside[i]) out++;
          else if (!ld[i]) interior++;
        }
      }
      const centerNotOutside = !outside[yc * W + xc];
      const iFrac = interior / tot, oFrac = out / tot;
      if (iFrac >= 0.5 || (centerNotOutside && iFrac > oFrac)) sil.add(`${cu},${cv}`);
    }
  }
  // 闭合区域 = 非线且非外部 的连通块 → 格集合（按格中心判定，避免边界格污染）
  const comp = new Int32Array(N).fill(-1);
  const regions = [];
  for (let i = 0; i < N; i++) {
    if (comp[i] >= 0 || ld[i] || outside[i]) continue;
    const id = regions.length;
    regions.push(id);
    const st2 = [i];
    comp[i] = id;
    while (st2.length) {
      const j = st2.pop();
      const x = j % W, y = (j / W) | 0;
      const nb = [j - 1, j + 1, j - W, j + W];
      for (const n of nb) {
        if (n < 0 || n >= N) continue;
        if (comp[n] >= 0 || ld[n] || outside[n]) continue;
        comp[n] = id;
        st2.push(n);
      }
    }
  }
  const regionCells = regions.map(() => new Set());
  for (let cv = 0; cv < dn; cv++) {
    const yc = Math.min(H - 1, Math.floor((cv + 0.5) * H / dn));
    for (let cu = 0; cu < dn; cu++) {
      const xc = Math.min(W - 1, Math.floor((cu + 0.5) * W / dn));
      const id = comp[yc * W + xc];
      if (id >= 0) regionCells[id].add(`${cu},${cv}`);
    }
  }

  // —— 圆检测：线像素连通块 → 去掉穿越的中心线 → 环状测试（周长≈πd）——
  const comp2 = new Int32Array(N).fill(-1);
  const comps = [];
  for (let i = 0; i < N; i++) {
    if (comp2[i] >= 0 || !line[i]) continue;
    const id = comps.length;
    const pix = [];
    const st = [i];
    comp2[i] = id;
    while (st.length) {
      const j = st.pop();
      pix.push(j);
      const x = j % W, y = (j / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
          const n = yy * W + xx;
          if (comp2[n] >= 0 || !line[n]) continue;
          comp2[n] = id;
          st.push(n);
        }
      }
    }
    comps.push(pix);
  }
  const circles = [];
  for (let pix0 of comps) {
    let pix = pix0;
    // 剥环迭代：外圆检出后剥掉该环像素，继续检同心内圆（最多 3 层）
    for (let iter = 0; iter < 3 && pix.length >= 30; iter++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const j of pix) {
        const x = j % W, y = (j / W) | 0;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      // 去掉穿越中心线（两端伸出包围盒 ≥0.8 格的长笔画）
      const keep = [];
      for (const j of pix) {
        const x = j % W, y = (j / W) | 0;
        let onCenter = false;
        for (const st of hStrokes) {
          if (y >= st.c0 && y <= st.c1 && st.s < x0 - 0.8 * cs && st.e > x1 + 0.8 * cs) { onCenter = true; break; }
        }
        if (!onCenter) {
          for (const st of vStrokes) {
            if (x >= st.c0 && x <= st.c1 && st.s < y0 - 0.8 * cs && st.e > y1 + 0.8 * cs) { onCenter = true; break; }
          }
        }
        if (!onCenter) keep.push(j);
      }
      if (keep.length < 30) break;
      x0 = Infinity; x1 = -Infinity; y0 = Infinity; y1 = -Infinity;
      for (const j of keep) {
        const x = j % W, y = (j / W) | 0;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      if (w < 12 || h < 12) break;
      const aspect = w / h;
      if (aspect < 0.8 || aspect > 1.25) break;
      // 线厚比放宽到 12：真实底图线粗、环上常粘连直边；多边形靠四角测试排除
      const perim = Math.PI * (w + h) / 2;
      const thick = keep.length / perim;
      if (thick < 0.8 || thick > 12) break;
      // 四角空测试：圆不碰包围盒四角；矩形/多边形必占角
      const cq = Math.max(3, Math.floor(Math.min(w, h) / 8));
      let corner = false;
      for (const j of keep) {
        const x = j % W, y = (j / W) | 0;
        const dx = Math.min(x - x0, x1 - x), dy = Math.min(y - y0, y1 - y);
        if (dx <= cq && dy <= cq) { corner = true; break; }
      }
      if (corner) break;
      const cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2, r = (w + h) / 4;
      circles.push({ cx: cx / cs, cy: cy / cs, r: r / cs });
      // 剥掉本环像素，重取最大连通块（甩掉粘连的直边残段），继续检内圆
      const band = Math.max(2.5, Math.min(thick, 6) + 1);
      const peeled = keep.filter((j) => {
        const x = j % W, y = (j / W) | 0;
        return Math.abs(Math.hypot(x - cx, y - cy) - r) > band;
      });
      pix = largestComp(peeled, W, H);
    }
  }

  // 曲线判定 = 三证据合一：未覆盖像素占比 / 短弦笔画占比 / 圆检测命中
  const hasCurves = curveRatio > o.curveThresh || shortRatio > (o.shortThresh ?? 0.22) || circles.length > 0;

  return { solid, dashed, sil, regions: regionCells.filter((r) => r.size >= 1), curveRatio, shortRatio, hasCurves, circles };
}

/** 线段集合 → 单元边集合（"h|y|x" / "v|x|y"）；兼容 {orient,coord,a,b} 与 {x1,y1,x2,y2} 两种格式 */
export function unitEdges(segs) {
  const out = new Set();
  for (const s of segs) {
    let orient, coord, a, b;
    if (s.orient) { orient = s.orient; coord = s.coord; a = s.a; b = s.b; }
    else if (s.x1 === s.x2) { orient = 'v'; coord = s.x1; a = Math.min(s.y1, s.y2); b = Math.max(s.y1, s.y2); }
    else { orient = 'h'; coord = s.y1; a = Math.min(s.x1, s.x2); b = Math.max(s.x1, s.x2); }
    for (let t = a; t < b; t++) out.add(`${orient}|${coord}|${t}`);
  }
  return out;
}
