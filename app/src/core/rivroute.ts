/* 快照里的河道：把一组河（母图带过来的，或战场模板解出来的）在快照基底上重走一遍，定出每条的谷底线。
   只在生成战术图那一刻跑一次（core/tactical、core/battlefield），结果存进快照；刻谷与展开在 core/snap。 */
import { carveChannel, chanCells, packRiv, rimFloor, SNAP_RIV_MAX_WORK, SNAP_VALLEY_SLOPE } from "./snap.ts";
import { rdp } from "./geometry.ts";
import type { BBox, SnapRiv } from "./types.ts";

/** 重走时离原折线最远多少公里（母图半格：再远就不是母图画的那条河了） */
export const ROUTE_CORRIDOR_KM = 3.3;
/** 支流末端离另一条河的原折线这么近才算汇入（公里） */
const JOIN_KM = 0.35;
/** 谷底半宽的下限（米）：再窄的河也刻出这么宽的平底 */
export const VALLEY_FLOOR_M = 150;
/** 入水的河在水边比水面高出的量（米） */
const MOUTH_LIFT_M = 0.5;
/** 挑起点时填洼高程差在这之内算一样低，取离原折线端点近的（米） */
const START_TIE_M = 0.5;
/** 路离先走好的别的河这么近就算汇入了（公里）：再往下走就是两条河的线叠在同一道谷里 */
const TOUCH_KM = 0.2;
/** 出入图幅的一头离图边这么近还沿边走，就从进这条带的地方直着出图（公里） */
const EDGE_BAND_KM = 0.2;
/** 找路时叠在地面上的细起伏 [幅度 m, 波长 km]：只进找路的排序。底稿平缓处八邻的流向会走成成段的直线与 45° 折角，
    有它河才有小弯；幅度只有几米，有坡有谷的地方它拗不过地形 */
const WANDER: readonly (readonly [number, number])[] = [[4, 3], [2, 1.2]];

/* 值噪声（−1..1，整数哈希 + 三次平滑） */
const hash2 = (x: number, y: number, s: number): number => {
  let h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1;
};
/** 值噪声（−1..1）：快照的取样扭曲（core/tactical）与这里的找路同用 */
export const vnoise = (x: number, y: number, s: number): number => {
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash2(x0, y0, s), b = hash2(x0 + 1, y0, s), c = hash2(x0, y0 + 1, s), d = hash2(x0 + 1, y0 + 1, s);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
};

/** 一条带过来的河：pts 是格坐标（x 向东、y 向北，以格为单位），ws 逐点水面宽（米，可缺），widthM 整条的宽（米，没有填 0） */
export interface RouteRiver { pts: [number, number][]; ws?: number[]; widthM: number }
/** 重走出来的一段：src＝rivers 的下标；V＝逐顶点 [x, y, 谷底高程 m, 谷底半宽 m]（格坐标，自上游向下游）；w＝逐顶点水面宽（米） */
export interface Routed { src: number; V: Float32Array; w: Float32Array }

interface Job {
  src: number; w: number;
  /** 原折线在图幅内的一段，按一格一个取样：位置与它在整条折线上的参数（0..1） */
  xs: number[]; ys: number[]; ts: number[];
  /** 汇入的那一段在 jobs 里的下标（−1＝不汇入别的河） */
  recv: number;
  /** 尾巴出图幅（往图廓外伸半格）：原折线从图边出去，或尾巴在边带里改成直着出图；中途汇入别的河的不出 */
  exit: boolean;
  path: number[];
  done: boolean;
}

/**
 * 重走河道并沿河刻通。两头照母图那条河（出入图幅的边、入的那片水、汇入的那条河），中间只在原折线两侧 ROUTE_CORRIDOR_KM 之内沿低处走；
 * 走不通的照原折线。谷底线沿程只降不升。
 * @param z 逐格高程（米）：陆格是地面，水格是水面。**原地改**——刻过的谷留在里面
 * @param wat 1＝水格
 * @param slope 刻谷的谷坡（米/米）；要与存进快照的那个数相同，否则展开时刻出来的谷与这里的对不上
 * @returns 每段一条，干流在前；图幅内不足两格的段不出，整条贴着图边（EDGE_BAND_KM）的只留个名、V 为空
 */
export function routeRivers(cols: number, rows: number, cellKm: number, z: Float32Array, wat: Uint8Array, rivers: RouteRiver[], slope = SNAP_VALLEY_SLOPE): Routed[] {
  const n = cols * rows, cellM = cellKm * 1000;
  /* 找路看的地面：陆格叠细起伏，水格照旧；种子取自地面本身，同一份输入走出同一条河 */
  const zr = Float32Array.from(z), seed0 = (Math.round(z[0]) * 31 + Math.round(z[n - 1]) * 17 + Math.round(z[n >> 1])) | 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (wat[i]) continue;
    for (let o = 0; o < WANDER.length; o++) zr[i] += WANDER[o][0] * vnoise((c + 0.5) * cellKm / WANDER[o][1], (r + 0.5) * cellKm / WANDER[o][1], seed0 + o);
  }
  const cellOf = (x: number, y: number): number => Math.max(0, Math.min(rows - 1, Math.floor(y))) * cols + Math.max(0, Math.min(cols - 1, Math.floor(x)));
  const dTo = (i: number, x: number, y: number): number => { const r = (i / cols) | 0, dx = i - r * cols + 0.5 - x, dy = r + 0.5 - y; return Math.sqrt(dx * dx + dy * dy); };
  const lens = rivers.map(rv => { const L = new Float64Array(rv.pts.length); for (let i = 1; i < L.length; i++) { const dx = rv.pts[i][0] - rv.pts[i - 1][0], dy = rv.pts[i][1] - rv.pts[i - 1][1]; L[i] = L[i - 1] + Math.sqrt(dx * dx + dy * dy); } return L; });
  /* 水面宽沿原折线按弧长插值 */
  const widthAt = (src: number, t: number): number => {
    const rv = rivers[src], ws = rv.ws, L = lens[src];
    if (!ws || ws.length !== rv.pts.length) return rv.widthM;
    const s = t * L[L.length - 1];
    let k = 1; while (k < L.length - 1 && L[k] < s) k++;
    const u = L[k] > L[k - 1] ? (s - L[k - 1]) / (L[k] - L[k - 1]) : 0;
    return ws[k - 1] + (ws[k] - ws[k - 1]) * Math.max(0, Math.min(1, u));
  };

  let jobs: Job[] = [];
  rivers.forEach((rv, src) => {
    const P = rv.pts, L = lens[src], tot = L[L.length - 1];
    if (!(tot > 0)) return;
    let cur: Job | null = null;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], len = L[i] - L[i - 1];
      if (Math.max(a[0], b[0]) < 0 || Math.min(a[0], b[0]) > cols || Math.max(a[1], b[1]) < 0 || Math.min(a[1], b[1]) > rows) { cur = null; continue; }
      const m = Math.max(1, Math.ceil(len));
      for (let k = i === 1 ? 0 : 1; k <= m; k++) {
        const u = k / m, x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u;
        if (x < 0 || x > cols || y < 0 || y > rows) { cur = null; continue; }
        if (!cur) jobs.push(cur = { src, w: 0, xs: [], ys: [], ts: [], recv: -1, exit: false, path: [], done: false });
        cur.xs.push(x); cur.ys.push(y); cur.ts.push((L[i - 1] + len * u) / tot);
      }
    }
  });
  jobs = jobs.filter(J => J.xs.length >= 2);
  for (const J of jobs) J.w = Math.max(widthAt(J.src, J.ts[0]), widthAt(J.src, J.ts[J.ts.length - 1]), rivers[J.src].widthM);
  jobs.sort((a, b) => b.w - a.w || b.xs.length - a.xs.length || a.src - b.src || a.ts[0] - b.ts[0]);
  if (!jobs.length) return [];
  const endIn = (J: Job): boolean => J.ts[J.ts.length - 1] >= 1 - 1e-9, startIn = (J: Job): boolean => J.ts[0] <= 1e-9;
  const lastCell = (J: Job): number => cellOf(J.xs[J.xs.length - 1], J.ys[J.ys.length - 1]);
  /* 汇入谁：末端是折线真正的终点、落在陆上，旁边有别的河的原折线经过——取最宽的那条 */
  jobs.forEach((J, a) => {
    if (!endIn(J) || wat[lastCell(J)]) return;
    const lx = J.xs[J.xs.length - 1], ly = J.ys[J.ys.length - 1], lim = JOIN_KM / cellKm;
    let bw = -1, bd = Infinity;
    jobs.forEach((K, b) => {
      if (K.src === J.src) return;
      let d = Infinity;
      for (let k = 0; k < K.xs.length; k++) { const dx = K.xs[k] - lx, dy = K.ys[k] - ly, v = Math.sqrt(dx * dx + dy * dy); if (v < d) d = v; }
      if (d < lim && (K.w > bw || (K.w === bw && d < bd))) { bw = K.w; bd = d; J.recv = b; }
    });
  });

  const ring: number[] = [];
  for (let c = 0; c < cols; c++) { ring.push(c); if (rows > 1) ring.push((rows - 1) * cols + c); }
  for (let r = 1; r < rows - 1; r++) { ring.push(r * cols); if (cols > 1) ring.push(r * cols + cols - 1); }
  const rcv = new Int32Array(n), fill = new Float32Array(n), seen = new Uint8Array(n), seed = new Uint8Array(n), ok = new Uint8Array(n), dist = new Float32Array(n);
  const hk = new Float64Array(n), hv = new Int32Array(n);
  let hn = 0;
  const less = (a: number, b: number): boolean => hk[a] < hk[b] || (hk[a] === hk[b] && hv[a] < hv[b]);
  const swap = (a: number, b: number): void => { const k = hk[a], v = hv[a]; hk[a] = hk[b]; hv[a] = hv[b]; hk[b] = k; hv[b] = v; };
  const push = (key: number, v: number): void => { let i = hn++; hk[i] = key; hv[i] = v; while (i > 0) { const p = (i - 1) >> 1; if (!less(i, p)) break; swap(i, p); i = p; } };
  const pop = (): number => {
    const v = hv[0]; hn--;
    if (hn > 0) { hk[0] = hk[hn]; hv[0] = hv[hn]; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hn && less(l, m)) m = l; if (r < hn && less(r, m)) m = r; if (m === i) break; swap(i, m); i = m; } }
    return v;
  };
  /* 走廊：到引导格的倒角距离（两趟，权 1 与 √2）不超过 lim 格 */
  const corridor = (guide: number[], lim: number): void => {
    const D = Math.SQRT2;
    dist.fill(1e9);
    for (const i of guide) dist[i] = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c; let v = dist[i];
      if (c > 0 && dist[i - 1] + 1 < v) v = dist[i - 1] + 1;
      if (r > 0) { if (dist[i - cols] + 1 < v) v = dist[i - cols] + 1; if (c > 0 && dist[i - cols - 1] + D < v) v = dist[i - cols - 1] + D; if (c < cols - 1 && dist[i - cols + 1] + D < v) v = dist[i - cols + 1] + D; }
      dist[i] = v;
    }
    for (let r = rows - 1; r >= 0; r--) for (let c = cols - 1; c >= 0; c--) {
      const i = r * cols + c; let v = dist[i];
      if (c < cols - 1 && dist[i + 1] + 1 < v) v = dist[i + 1] + 1;
      if (r < rows - 1) { if (dist[i + cols] + 1 < v) v = dist[i + cols] + 1; if (c < cols - 1 && dist[i + cols + 1] + D < v) v = dist[i + cols + 1] + D; if (c > 0 && dist[i + cols - 1] + D < v) v = dist[i + cols - 1] + D; }
      dist[i] = v;
    }
    for (let i = 0; i < n; i++) ok[i] = dist[i] <= lim ? 1 : 0;
  };
  /* 一片水（四邻连通）的全部格 */
  const bodyOf = (i0: number): number[] => {
    const out = [i0], mark = new Uint8Array(n); mark[i0] = 1;
    for (let q = 0; q < out.length; q++) {
      const i = out[q], r = (i / cols) | 0, c = i - r * cols;
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (c > 0 ? i - 1 : -1) : k === 1 ? (c < cols - 1 ? i + 1 : -1) : k === 2 ? (r > 0 ? i - cols : -1) : (r < rows - 1 ? i + cols : -1);
        if (j >= 0 && wat[j] && !mark[j]) { mark[j] = 1; out.push(j); }
      }
    }
    return out;
  };
  /* 候选格里填洼高程最低的（差不多低的取离 (x, y) 近的）；出口与洪泛没到的格不算 */
  const pick = (cands: number[], x: number, y: number): number => {
    let best = -1, bd = 0;
    for (const i of cands) {
      if (seed[i] || rcv[i] < 0) continue;
      const d = dTo(i, x, y);
      if (best < 0 || fill[i] < fill[best] - START_TIE_M || (fill[i] < fill[best] + START_TIE_M && d < bd)) { best = i; bd = d; }
    }
    return best;
  };
  /* 在走廊里从下游出口往上洪泛（八邻，先走低的格），再从起点顺流向取路径；走不通＝null */
  const route = (J: Job): number[] | null => {
    const N = J.xs.length, oc: number[] = [], fx = J.xs[0], fy = J.ys[0], lx = J.xs[N - 1], ly = J.ys[N - 1], lC = lastCell(J), fC = cellOf(fx, fy);
    for (let k = 0; k < N; k++) { const i = cellOf(J.xs[k], J.ys[k]); if (!oc.length || oc[oc.length - 1] !== i) oc.push(i); }
    const guide = oc.slice(), R = J.recv >= 0 ? jobs[J.recv] : null;
    if (R) {   // 干流重走后可能挪出支流的走廊：从支流末端到干流新河道最近的一格连一段，走廊接得上
      let bi = -1, bd = Infinity;
      for (const i of R.path) { const d = dTo(i, lx, ly); if (d < bd) { bd = d; bi = i; } }
      if (bi >= 0) { const r = (bi / cols) | 0, tx = bi - r * cols + 0.5, ty = r + 0.5, m = Math.max(1, Math.ceil(bd * 2)); for (let t = 1; t <= m; t++) guide.push(cellOf(lx + (tx - lx) * t / m, ly + (ty - ly) * t / m)); }
    }
    corridor(guide, ROUTE_CORRIDOR_KM / cellKm);
    seed.fill(0);
    const nearLast = (i: number): boolean => dTo(i, lx, ly) < dTo(i, fx, fy);
    let any = false;
    if (!endIn(J)) { for (const i of ring) if (!wat[i] && ok[i] && nearLast(i)) { seed[i] = 1; any = true; } }
    else if (wat[lC]) { for (const i of bodyOf(lC)) seed[i] = 1; any = true; }
    else if (R) { for (const i of R.path) { seed[i] = 1; any = true; } }
    if (!any) seed[lC] = 1;
    rcv.fill(-1); seen.fill(0); hn = 0;
    for (let i = 0; i < n; i++) if (seed[i]) { seen[i] = 1; rcv[i] = i; fill[i] = zr[i]; push(zr[i], i); }
    while (hn > 0) {
      const i = pop(), r = (i / cols) | 0, c = i - r * cols;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const y = r + dy, x = c + dx;
        if ((!dx && !dy) || y < 0 || x < 0 || y >= rows || x >= cols) continue;
        const j = y * cols + x;
        if (seen[j] || !ok[j]) continue;
        seen[j] = 1; rcv[j] = i; fill[j] = zr[j] > fill[i] ? zr[j] : fill[i]; push(zr[j], j);
      }
    }
    let st = fC;
    if (!startIn(J)) { const b = pick(ring.filter(i => !wat[i] && ok[i] && !nearLast(i)), fx, fy); if (b >= 0) st = b; }
    else if (wat[fC]) {   // 从湖里流出来：起点取那片湖在走廊里最低的岸格
      let k0 = 0; while (k0 < N - 1 && wat[cellOf(J.xs[k0], J.ys[k0])]) k0++;
      const shore = new Set<number>();
      for (const i of bodyOf(fC)) { const r = (i / cols) | 0, c = i - r * cols; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const y = r + dy, x = c + dx; if (y >= 0 && x >= 0 && y < rows && x < cols && !wat[y * cols + x] && ok[y * cols + x]) shore.add(y * cols + x); } }
      const b = pick([...shore], J.xs[k0], J.ys[k0]); if (b >= 0) st = b;
    }
    if (rcv[st] < 0) return null;
    const path = [st];
    for (let cur = st; rcv[cur] !== cur;) { cur = rcv[cur]; path.push(cur); }
    return path.length >= 2 ? path : null;
  };
  /* 走完的路收两头：中途挨上先走好的别的河＝汇入它，从那里截断接过去；出入图幅的一头在边上那条带里沿边走＝从进带的地方直着出图。
     整条都在边带里的不画；碰不到别的河、也不沿边走的路一格不动 */
  const own = new Int32Array(n).fill(-1), TOUCH = Math.max(1, Math.round(TOUCH_KM / cellKm)), BAND = Math.max(1, Math.round(EDGE_BAND_KM / cellKm));
  const edgeDist = (i: number): number => { const r = (i / cols) | 0, c = i - r * cols; return Math.min(c, cols - 1 - c, r, rows - 1 - r); };
  /** 从 i 直着走到最近的图边那一格（i 离边一格时就是相邻的边格） */
  const outStep = (i: number): number => { const r = (i / cols) | 0, c = i - r * cols, m = edgeDist(i); return c === m ? r * cols : cols - 1 - c === m ? r * cols + cols - 1 : r === m ? c : (rows - 1) * cols + c; };
  /** i 周围 TOUCH 格之内别的河（不同来源）占着的、最近的一格；没有＝−1 */
  const touch = (i: number, src: number): number => {
    const r = (i / cols) | 0, c = i - r * cols; let best = -1, bd = Infinity;
    for (let dy = -TOUCH; dy <= TOUCH; dy++) for (let dx = -TOUCH; dx <= TOUCH; dx++) {
      const y = r + dy, x = c + dx;
      if (y < 0 || x < 0 || y >= rows || x >= cols) continue;
      const j = y * cols + x, o = own[j];
      if (o >= 0 && jobs[o].src !== src && dx * dx + dy * dy < bd) { bd = dx * dx + dy * dy; best = j; }
    }
    return best;
  };
  const trimEnds = (J: Job): void => {
    let P = J.path;
    J.exit = !endIn(J);
    let q0 = 0; while (q0 < P.length && touch(P[q0], J.src) >= 0) q0++;   // 起头就挨着别的河的那一段不算
    for (let q = q0; q < P.length; q++) {
      const t = touch(P[q], J.src);
      if (t < 0) continue;
      if (P.length - 1 - q > TOUCH + 1) {   // 挨上之后还要走一段：截断，一步步接到那条河上
        const out = P.slice(0, q + 1), tr = (t / cols) | 0, tc = t - tr * cols;
        for (let cur = P[q]; cur !== t;) { const r = (cur / cols) | 0, c = cur - r * cols; cur = (r + Math.sign(tr - r)) * cols + c + Math.sign(tc - c); out.push(cur); }
        J.path = P = out; J.recv = own[t]; J.exit = false;
      }
      break;
    }
    const last = P[P.length - 1];
    if (P.length && edgeDist(last) < BAND && !wat[last]) {   // 尾巴落在边带里（出图，或在图边汇入）：沿边走了一段的，从进带处直着出图
      let q = P.length; while (q > 0 && edgeDist(P[q - 1]) < BAND) q--;
      if (q > 0 && P.length - q > BAND) { J.path = P = edgeDist(P[q]) > 0 ? [...P.slice(0, q + 1), outStep(P[q])] : P.slice(0, q + 1); J.exit = true; J.recv = -1; }
    }
    if (!startIn(J)) {
      let q = 0; while (q < P.length && edgeDist(P[q]) < BAND) q++;
      if (q < P.length && q > BAND) J.path = edgeDist(P[q - 1]) > 0 ? [outStep(P[q - 1]), ...P.slice(q - 1)] : P.slice(q - 1);
    }
    if (J.path.every(i => edgeDist(i) < BAND)) J.path = [];   // 整条都在边带里＝图外的河擦进来一点，不画
  };
  /* 先走完全部的路（汇入的排在受水的后面），刻谷放到后面：每条都在没刻过的基底上找路 */
  const order: number[] = [];
  for (let left = jobs.length; left > 0;) {
    let k = jobs.findIndex(J => !J.done && (J.recv < 0 || jobs[J.recv].done));
    if (k < 0) { k = jobs.findIndex(J => !J.done); jobs[k].recv = -1; }   // 互相汇入：最宽的那条当它不汇入
    const J = jobs[k], p = route(J);
    if (p) J.path = p;
    else { J.path = []; for (let q = 0; q < J.xs.length; q++) { const i = cellOf(J.xs[q], J.ys[q]); if (!J.path.length || J.path[J.path.length - 1] !== i) J.path.push(i); } }
    trimEnds(J);
    for (const i of J.path) if (own[i] < 0) own[i] = k;
    J.done = true; order.push(k); left--;
  }

  const rim = rimFloor(z, wat, cols, rows), thal = new Float32Array(n).fill(Infinity), near = new Float32Array(n).fill(Infinity), out: Routed[] = [];
  const quota = { left: SNAP_RIV_MAX_WORK };
  let zmax = -Infinity;
  for (let i = 0; i < n; i++) if (!wat[i] && z[i] > zmax) zmax = z[i];
  for (const k of order) {
    const J = jobs[k], P = J.path, N = P.length;
    if (!N) out.push({ src: J.src, V: new Float32Array(0), w: new Float32Array(0) });
    if (N < 2) continue;
    /* 路径格心顺一顺：五点滑动平均两遍，两头不动 */
    let X = P.map(i => i % cols + 0.5), Y = P.map(i => ((i / cols) | 0) + 0.5);
    for (let pass = 0; pass < 2; pass++) {
      const A = X.slice(), B = Y.slice();
      for (let q = 1; q < N - 1; q++) { let sx = 0, sy = 0, m = 0; for (let j = Math.max(0, q - 2); j <= Math.min(N - 1, q + 2); j++) { sx += X[j]; sy += Y[j]; m++; } A[q] = sx / m; B[q] = sy / m; }
      X = A; Y = B;
    }
    const t0 = J.ts[0], t1 = J.ts[J.ts.length - 1], W = X.map((_, q) => widthAt(J.src, t0 + (t1 - t0) * q / (N - 1)));
    /* 出入图幅的那一头往外伸半格：河画到图廓，不停在边格的格心 */
    const outward = (i: number, x: number, y: number): [number, number] | null => {
      const r = (i / cols) | 0, c = i - r * cols;
      return c === 0 ? [-0.5, y] : c === cols - 1 ? [cols + 0.5, y] : r === 0 ? [x, -0.5] : r === rows - 1 ? [x, rows + 0.5] : null;
    };
    const head = startIn(J) ? null : outward(P[0], X[0], Y[0]), tail = J.exit ? outward(P[N - 1], X[N - 1], Y[N - 1]) : null;
    if (head) { X.unshift(head[0]); Y.unshift(head[1]); W.unshift(W[0]); }
    if (tail) { X.push(tail[0]); Y.push(tail[1]); W.push(W[W.length - 1]); }
    const nv = X.length, V = new Float32Array(nv * 4);
    for (let q = 0; q < nv; q++) { V[q * 4] = X[q]; V[q * 4 + 1] = Y[q]; V[q * 4 + 3] = Math.max(VALLEY_FLOOR_M, W[q] / 2); }
    /* 谷底线：沿程只降不升，取谷底宽度之内地面的最低处（只看河道压过的格，旁边更低的谷底格会留在原处，河面在宽度上就不平）；
       入水的不低于水面之上一点，汇入的不低于受水那条在汇合处的谷底 */
    const last = P[N - 1], lr = (last / cols) | 0, lc = last - lr * cols;
    let lowB = -Infinity;
    if (wat[last]) lowB = z[last] + MOUTH_LIFT_M;
    else if (J.recv >= 0) { let v = Infinity; for (let y = Math.max(0, lr - 2); y <= Math.min(rows - 1, lr + 2); y++) for (let x = Math.max(0, lc - 2); x <= Math.min(cols - 1, lc + 2); x++) if (thal[y * cols + x] < v) v = thal[y * cols + x]; if (v < Infinity) lowB = v; }
    const cs = chanCells(V, cols, rows);
    let run = Infinity, q = 0, firstOk = -1;
    for (let v = 0; v < nv; v++) {
      for (; q < cs.i.length && cs.k[q] <= v; q++) {
        const i = cs.i[q], r0 = (i / cols) | 0, c0 = i - r0 * cols, lim = V[cs.k[q] * 4 + 3] / cellM, R = Math.floor(lim);
        for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
          const y = r0 + dy, x = c0 + dx;
          if (y < 0 || x < 0 || y >= rows || x >= cols || dx * dx + dy * dy > lim * lim) continue;
          const j = y * cols + x;
          if (!wat[j] && z[j] < run) run = z[j];
        }
      }
      if (run < Infinity) { V[v * 4 + 2] = Math.max(lowB, run); if (firstOk < 0) firstOk = v; }
    }
    if (firstOk < 0) continue;   // 整段都在水里
    for (let v = 0; v < firstOk; v++) V[v * 4 + 2] = V[firstOk * 4 + 2];
    if (!carveChannel(z, cols, rows, cellM, slope, V, wat, rim, thal, near, zmax, quota)) return [];   // 存进快照的河道展开时也过同一道闸：这里刻不完的，存了也不刻
    out.push({ src: J.src, V, w: Float32Array.from(W) });
  }
  return out;
}

/** 重走出来的河线抽稀的容差（格）：离弦不到它的顶点不要——河道本身一格一个顶点地存在快照里，这里只管画的那条线 */
const SNAP_RIVER_SIMPLIFY_CELLS = 0.2;
/** 一条河道画在图上的线：抽稀后的顶点（经纬），at＝各在河道的第几个顶点。lonMin / latMin / step＝河道坐标所在的格网 */
export function channelLine(V: Float32Array, { lonMin, latMin }: BBox, step: number): { at: number[]; pts: [number, number][] } {
  const P: [number, number][] = [];
  for (let q = 0; q < V.length >> 2; q++) P.push([V[q * 4], V[q * 4 + 1]]);
  const idx = new Map(P.map((p, q) => [p, q])), kept = rdp(P, SNAP_RIVER_SIMPLIFY_CELLS);
  return { at: kept.map(p => idx.get(p)!), pts: kept.map(p => [+(lonMin + p[0] * step).toFixed(5), +(latMin + p[1] * step).toFixed(5)]) };
}
/** 重走出来的一段河线：src＝rivers 的下标；pts 是这张图的经纬；w 逐点水面宽（米） */
export interface SnapLine { src: number; pts: [number, number][]; w: number[] }
/**
 * 在一张图的地面上重走一组河（routeRivers），出画在图上的河线与存进快照的河道（riv；一条都没走成＝null）。
 * edgy＝整条贴着图边、不该画的河（rivers 的下标）；两样都不在的是图幅里不足两格的那些。
 * @param g 这张图的网格几何
 * @param z 逐格高程（米）：陆格是底稿展开出来的地面，水格是水面。**原地改**
 * @param slope 谷坡（米/米）：缺省照母图快照的；山比它陡的图给大一些，否则河两侧的山坡被削
 */
export function routeLines(g: { bb: BBox; step: number; cols: number; rows: number }, cellKm: number, z: Float32Array, wat: Uint8Array, rivers: RouteRiver[], slope = SNAP_VALLEY_SLOPE): { riv: SnapRiv | null; lines: SnapLine[]; edgy: Set<number> } {
  const all = rivers.length ? routeRivers(g.cols, g.rows, cellKm, z, wat, rivers, slope) : [], routed = all.filter(r => r.V.length);
  const edgy = new Set(all.filter(r => !r.V.length).map(r => r.src));
  const lines = routed.map(r => {
    const { at, pts } = channelLine(r.V, g.bb, g.step);
    return { src: r.src, pts, w: at.map(q => Math.max(1, Math.round(r.w[q]))) };
  });
  for (const L of lines) edgy.delete(L.src);
  return { riv: routed.length ? packRiv(routed.map(r => r.V), cellKm * 1000, slope) : null, lines, edgy };
}
