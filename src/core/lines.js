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
    if (!g) els.push({ c0: r.c, c1: r.c, s: r.s, e: r.e, runs: [r] });
    else {
      g.c0 = Math.min(g.c0, r.c); g.c1 = Math.max(g.c1, r.c);
      g.s = Math.min(g.s, r.s); g.e = Math.max(g.e, r.e);
      g.runs.push(r);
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
    const allRuns = [];
    for (const e of chain) {
      c0 = Math.min(c0, e.c0); c1 = Math.max(c1, e.c1);
      for (const r of e.runs) allRuns.push(r);
    }
    out.push({
      c0, c1,
      s: chain[0].s,
      e: chain[chain.length - 1].e,
      dashed: chain.length >= o.dashCountMin,
      runs: allRuns,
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
  // 注：必须按“原始游程”逐像素标记，不能用合并后笔画的包围矩形——
  //     相邻行的短游程合并后 s..e 跨度被撑大，矩形会把整片弧区误判为直边覆盖。
  let linePx = 0;
  for (let i = 0; i < N; i++) if (line[i]) linePx++;
  const covered = new Uint8Array(N);
  const markRuns = (strokesList, vertical, mask, shouldMark) => {
    for (const st of strokesList) {
      for (const r of st.runs) {
        if (!shouldMark(st, r)) continue;
        for (let t = r.s; t < r.e; t++) {
          const idx = vertical ? t * W + r.c : r.c * W + t;
          if (idx >= 0 && idx < N) mask[idx] = 1;
        }
      }
    }
  };
  markRuns(hStrokes, false, covered, () => true);
  markRuns(vStrokes, true, covered, () => true);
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

  // —— 圆检测 v2（残差弧法）——
  // 未被横/竖笔画覆盖的线像素 = 斜向/弧像素（中心线、粘连直边本就是笔画，天然不入残差）；
  // 弧连通块 → 三点定圆（弦两端 + 弧顶）→ 同圆聚类 → 「圆周被线像素覆盖率」验收。
  // 不再要求连通块纯度：真实底图里圆与中心线/直边粘成一整块是常态（旧法在此全灭）。
  // 残差 = 未被「长笔画」或「虚线笔画」覆盖的线像素。
  //   - 长笔画 ≥minSeg：直边 / 尺寸线 / 剖面线，不含圆弧信息；
  //   - 虚线笔画：点划中心线（短划链），若不剔除会沿中心线把残差连到图像边缘，拟合被拉飞；
  //   - 留下的正是圆弧被分解出的短弦笔画（短且非虚线）。
  const coveredExcl = new Uint8Array(N);
  const longRun = (r) => (r.e - r.s) >= o.minSeg * cs;
  markRuns(hStrokes, false, coveredExcl, (st, r) => st.dashed || longRun(r));
  markRuns(vStrokes, true, coveredExcl, (st, r) => st.dashed || longRun(r));
  // —— 圆检测 v3：法向投票定圆心 + 距离直方图定半径 + 覆盖率/法向一致性验收 ——
  // 为什么不用"逐弧拟合"：一段 50~70° 的短弧在数学上无法唯一确定半径
  // （r=33 的圆可在 0.8px 内贴合 r=40 弧的 57° 段），实测会把 r=40 拟成 33。
  // 为什么还要法向一致性：粗线圆环上存在"内切于环带"的伪圆（同心双圆的对角处必然出现），
  // 它能骗过覆盖率检验，但其支撑像素的法向指向别处 → 用法向对齐率否决。
  const diag = [];   // o.debug 时输出候选与验收细节（调参用）
  const residual = new Uint8Array(N);
  const resPix = [];
  for (let i = 0; i < N; i++) {
    if (line[i] && !coveredExcl[i]) { residual[i] = 1; resPix.push(i); }
  }
  const circles = [];
  const minR = Math.max(6, 1.0 * cs);                       // 半径下限（≈1 格）
  const maxR = Math.max(minR + 4, 0.55 * Math.min(W, H));   // 半径上限
  if (resPix.length >= 40) {
    // 1) 每个残差像素用 7×7 邻域 PCA 估切向（最大方差方向）→ 法向（切向+90°）
    const nrm = new Float32Array(N * 2);   // 0,0 = 未算出
    const nb = [];
    for (const p0 of resPix) {
      const px = p0 % W, py = (p0 / W) | 0;
      nb.length = 0;
      for (let dy = -3; dy <= 3; dy++) {
        const yy = py + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -3; dx <= 3; dx++) {
          const xx = px + dx;
          if (xx < 0 || xx >= W) continue;
          if (!residual[yy * W + xx]) continue;
          nb.push([xx - px, yy - py]);
        }
      }
      if (nb.length < 6) continue;
      let sxx = 0, sxy = 0, syy = 0;
      for (const [dx, dy] of nb) { sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
      const tanA = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      nrm[p0 * 2] = Math.cos(tanA + Math.PI / 2);
      nrm[p0 * 2 + 1] = Math.sin(tanA + Math.PI / 2);
    }
    // 2) 沿 ±法向投票（每个圆心的票来自同一圆各段弧的共同指向）
    const acc = new Float32Array(N);
    const sampleStep = resPix.length > 5000 ? Math.ceil(resPix.length / 5000) : 1;
    for (let k = 0; k < resPix.length; k += sampleStep) {
      const p0 = resPix[k];
      const nx = nrm[p0 * 2], ny = nrm[p0 * 2 + 1];
      if (!nx && !ny) continue;
      const px = p0 % W, py = (p0 / W) | 0;
      for (let t = minR; t <= maxR; t += 1.5) {
        const a1 = Math.round(py + ny * t) * W + Math.round(px + nx * t);
        if (a1 >= 0 && a1 < N) acc[a1] += 1;
        const a2 = Math.round(py - ny * t) * W + Math.round(px - nx * t);
        if (a2 >= 0 && a2 < N) acc[a2] += 1;
      }
    }
    // 3) 3×3 平滑后取局部极大 = 圆心候选
    const sm = new Float32Array(N);
    let accMax = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let v = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            v += acc[yy * W + xx];
          }
        }
        sm[y * W + x] = v;
        if (v > accMax) accMax = v;
      }
    }
    const centers = [];
    if (accMax > 0) {
      // 阈值不能太狠：小圆（内孔）票数远少于大圆，靠后面的验收兜底
      const thr = accMax * 0.22;
      for (let y = 2; y < H - 2; y++) {
        for (let x = 2; x < W - 2; x++) {
          const v = sm[y * W + x];
          if (v < thr) continue;
          let isMax = true;
          for (let dy = -2; dy <= 2 && isMax; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              if (!dx && !dy) continue;
              if (sm[(y + dy) * W + (x + dx)] > v) { isMax = false; break; }
            }
          }
          if (isMax) centers.push({ cx: x, cy: y, v });
        }
      }
      centers.sort((a, b) => b.v - a.v);
      centers.length = Math.min(centers.length, 12);
    }
    // 4) 每个圆心做距离直方图 → 半径峰
    const rCands = [];
    for (const c of centers) {
      const hist = new Float32Array(W + 2);
      for (const p of resPix) {
        const x = p % W, y = (p / W) | 0;
        const d = Math.hypot(x - c.cx, y - c.cy);
        if (d < minR || d > maxR) continue;
        hist[Math.round(d)] += 1;
      }
      const hs = new Float32Array(W + 2);   // ±1 窗平滑（3px 粗线会跨两三个 bin）
      for (let b = 1; b < W; b++) hs[b] = hist[b - 1] + hist[b] + hist[b + 1];
      let hmax = 0;
      for (let b = 1; b < W; b++) if (hs[b] > hmax) hmax = hs[b];
      if (hmax < 18) continue;
      const rThr = Math.max(12, hmax * 0.12);   // 同心小孔票数天然远低于外圆
      const mine = [];
      for (let b = 2; b < W - 1; b++) {
        if (hs[b] < rThr) continue;
        if (hs[b] < hs[b - 1] || hs[b] < hs[b + 1]) continue;
        mine.push({ cx: c.cx, cy: c.cy, r: b, votes: hs[b] });
      }
      // 每个圆心最多取 4 个最强半径峰：精修要对全部残差像素遍历，候选太多会拖慢
      mine.sort((p, q) => q.votes - p.votes);
      for (const m of mine.slice(0, 4)) rCands.push(m);
    }
    // 5) 用环带内残差像素做几何精修（修正 ±1px 量化偏差）
    function refineCircle(cx0, cy0, r0) {
      let cx = cx0, cy = cy0, r = r0;
      for (let it = 0; it < 12; it++) {
        let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0;
        let b0 = 0, b1 = 0, b2 = 0, n = 0;
        for (const p of resPix) {
          const x = p % W, y = (p / W) | 0;
          const dx = x - cx, dy = y - cy;
          const dist = Math.hypot(dx, dy);
          if (Math.abs(dist - r) > 2.5 || dist < 1e-6) continue;
          const d = dist - r;
          const j0 = -dx / dist, j1 = -dy / dist, j2 = -1;
          a00 += j0 * j0; a01 += j0 * j1; a02 += j0 * j2;
          a11 += j1 * j1; a12 += j1 * j2; a22 += j2 * j2;
          b0 -= j0 * d; b1 -= j1 * d; b2 -= j2 * d;
          n++;
        }
        if (n < 20) break;
        const mu = 1e-3 * (a00 + a11 + a22);
        const m00 = a00 + mu, m11 = a11 + mu, m22 = a22 + mu;
        const det = m00 * (m11 * m22 - a12 * a12) - a01 * (a01 * m22 - a12 * a02) + a02 * (a01 * a12 - m11 * a02);
        if (Math.abs(det) < 1e-12) break;
        const dcx = (b0 * (m11 * m22 - a12 * a12) - a01 * (b1 * m22 - a12 * b2) + a02 * (b1 * a12 - m11 * b2)) / det;
        const dcy = (m00 * (b1 * m22 - a12 * b2) - b0 * (a01 * m22 - a12 * a02) + a02 * (a01 * b2 - b1 * a02)) / det;
        const dr = (m00 * (m11 * b2 - a12 * b1) - a01 * (a01 * b2 - a12 * b0) + b0 * (a01 * a12 - m11 * a02)) / det;
        if (!isFinite(dcx) || !isFinite(dcy) || !isFinite(dr)) break;
        cx += dcx; cy += dcy; r += dr;
        if (Math.hypot(dcx, dcy) < 0.05 && Math.abs(dr) < 0.05) break;
      }
      return { cx, cy, r };
    }
    const refined = rCands.map((c) => ({ ...refineCircle(c.cx, c.cy, c.r), votes: c.votes }));
    // 6) 合并重复（圆心/半径都接近），保留票数高者
    refined.sort((a, b) => b.votes - a.votes);
    const uniq = [];
    for (const c of refined) {
      if (uniq.some((k) => Math.hypot(k.cx - c.cx, k.cy - c.cy) <= 0.35 * cs && Math.abs(k.r - c.r) <= 0.35 * cs)) continue;
      uniq.push(c);
    }
    // 7) 验收：整圈覆盖率 + 扇区覆盖 + 法向一致性（否决"内切于环带"的伪圆）
    const candsOk = [];
    for (const k of uniq) {
      if (k.r < minR || k.r > maxR) continue;
      const T = 72;
      let hit = 0;
      const hitBin = new Uint8Array(24);
      for (let t = 0; t < T; t++) {
        const ang = (t / T) * Math.PI * 2;
        const x = Math.round(k.cx + Math.cos(ang) * k.r), y = Math.round(k.cy + Math.sin(ang) * k.r);
        let ok = false;
        for (let dy = -2; dy <= 2 && !ok; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            if (line[yy * W + xx]) { ok = true; break; }
          }
        }
        if (ok) { hit++; hitBin[Math.floor(t / T * 24)] = 1; }
      }
      const cov = hit / T;
      let sectors = 0;
      for (let b = 0; b < 24; b++) sectors += hitBin[b];
      // 法向一致性：真圆的支撑像素法向都指向圆心；伪圆（内切环带）法向指向别处
      let sup = 0, graded = 0, aligned = 0;
      for (const p of resPix) {
        const x = p % W, y = (p / W) | 0;
        const dx = x - k.cx, dy = y - k.cy;
        const d = Math.hypot(dx, dy);
        if (Math.abs(d - k.r) > 2.0 || d < 1e-6) continue;
        sup++;
        const nx = nrm[p * 2], ny = nrm[p * 2 + 1];
        if (!nx && !ny) continue;
        graded++;
        if (Math.abs((dx / d) * nx + (dy / d) * ny) >= 0.85) aligned++;
      }
      const alignRate = graded ? aligned / graded : 1;
      const okc = cov >= 0.55 && sectors >= 16 && sup >= 20 && alignRate >= 0.7;
      diag.push({
        cx: +k.cx.toFixed(1), cy: +k.cy.toFixed(1), r: +k.r.toFixed(1),
        votes: Math.round(k.votes), cov: +cov.toFixed(2), sectors,
        sup, align: +alignRate.toFixed(2), ok: okc,
      });
      if (okc) candsOk.push({ cx: k.cx, cy: k.cy, r: k.r, votes: k.votes });
    }
    // 8) 否决「内切/外切重合」伪圆：粗线圆环上，任何圆都会与环带的某条边近似内切，
    //    切点附近弧与法向几乎完全一致，几何检验无法区分 → 用切合性语义：
    //    两圆中心距 ≈ |r1−r2|（内切）或 ≈ r1+r2（外切）时二者弧重合，保留票高者。
    candsOk.sort((a, b) => b.votes - a.votes);
    const kept = [];
    for (const c of candsOk) {
      let dup = false;
      for (const k of kept) {
        const d = Math.hypot(k.cx - c.cx, k.cy - c.cy);
        if (Math.abs(d - Math.abs(k.r - c.r)) < 0.35 * cs || Math.abs(d - (k.r + c.r)) < 0.35 * cs) { dup = true; break; }
      }
      if (!dup) kept.push(c);
    }
    for (const c of kept) circles.push({ cx: c.cx / cs, cy: c.cy / cs, r: c.r / cs });
  }
  // 曲线判定 = 三证据合一：未覆盖像素占比 / 短弦笔画占比 / 圆检测命中
  const hasCurves = curveRatio > o.curveThresh || shortRatio > (o.shortThresh ?? 0.22) || circles.length > 0;

  const out = { solid, dashed, sil, regions: regionCells.filter((r) => r.size >= 1), curveRatio, shortRatio, hasCurves, circles, linePx };
  if (o.debug) {
    out.diag = diag;
    out.residualMask = residual;   // 1 = 参与圆检测的残差像素
    out.hStrokes = hStrokes.map((st) => ({ dashed: st.dashed, c0: st.c0, c1: st.c1, s: st.s, e: st.e, runs: st.runs.length }));
    out.vStrokes = vStrokes.map((st) => ({ dashed: st.dashed, c0: st.c0, c1: st.c1, s: st.s, e: st.e, runs: st.runs.length }));
  }
  return out;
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
