/* 战场模板：独立新建的战术战场按模板生成地形底稿与河。模板给抬升、岩性、出口与图外来水，在比战场大一圈的范围里
   按高程样点的间距解河流侵蚀的稳态，裁出战场、标定高差，存成母图快照同一种底稿（TerrainSnap）。
   只在建图那一刻跑一次，结果进存档、之后不重算；本文件只用四则、开方与整数哈希，同一份输入在各浏览器出同一张图。 */
import { sstep } from "./constants.ts";
import { buildMesh, cellRand } from "./gen2mesh.ts";
import { steady } from "./steady.ts";
import { kmPerDeg } from "./geo.ts";
import { packSnap, snapField, snapOk, unpackRiv, SNAP_H_CELLS } from "./snap.ts";
import { channelLine, routeLines, VALLEY_FLOOR_M, vnoise, type RouteRiver } from "./rivroute.ts";
import { tget } from "./util.ts";
import type { BBox, Edge, Meta, TerrainSnap, TplKind, World } from "./types.ts";

/** 模板的显示名；键进存档（meta.tpl） */
export const TPL_NAME: Record<TplKind, string> = { pass: "山口", valley: "河谷", hills: "丘陵" };
/** 新建面板下拉的顺序 */
export const TPL_ORDER: readonly TplKind[] = ["pass", "valley", "hills"];
/** 这张图是不是模板图、用的哪个模板（键来自存档：不认识的一律当没有） */
export const tplOf = (m: Meta | undefined): TplKind | null => (m && typeof m.tpl === "string" && tget(TPL_NAME, m.tpl) ? m.tpl : null);

/** 求解范围的边长：战场的 TPL_DOMAIN_K 倍、且不小于 TPL_DOMAIN_MIN_KM（图边才有从图外流进来的支流，小战场也装得下整个模板） */
const TPL_DOMAIN_K = 1.5, TPL_DOMAIN_MIN_KM = 90;
/** 高差在求解范围正中这么大的一块上标定（公里）：同一个模板在大小战场上一样陡 */
const TPL_REF_KM = 60;
/** 河道起始面积（km²）与稳态的轮数上限 */
const TPL_ACRIT_KM2 = 1, TPL_MAX_IT = 300;
/** 汇流面积过它的河道要在样点栅格上四邻连通（km²） */
const TPL_DRAIN_KM2 = 4;
/** 地貌判据：周围 TPL_RL_KM 公里之内的高差到 TPL_HILL_M 算丘陵、到 TPL_MTN_M 算山地 */
const TPL_RL_KM = 1.2, TPL_HILL_M = 45, TPL_MTN_M = 260;
/** 河的水面宽（米）＝TPL_RIV_W_K × √汇流面积（km²），钳在两头之间 */
const TPL_RIV_W_K = 5, TPL_RIV_W_MIN_M = 4, TPL_RIV_W_MAX_M = 600;
/** 谷坡（米/米）＝模板高差 ÷ TPL_SLOPE_REF_M，钳在两头之间：刻谷把河两侧陡过它的坡削到它，山越高要给得越陡 */
const TPL_SLOPE_REF_M = 1200, TPL_SLOPE_MIN = 0.15, TPL_SLOPE_MAX = 0.8;

/** 钟形（0 处为 1，x＝1 处约 0.37） */
const bell = (x: number): number => { const q = 1 + x * x / 2.56; return 1 / (q * q * q); };
/** 分形值噪声（约 −1..1）：L＝最粗一档的波长（公里） */
const fbm = (x: number, y: number, L: number, seed: number, oct = 3): number => {
  let s = 0, a = 1, n = 0;
  for (let o = 0; o < oct; o++) { s += a * vnoise(x / L, y / L, seed + o * 7); n += a; a *= 0.5; L *= 0.5; }
  return s / n;
};

/**
 * 一个模板在一颗种子下的全部参数。坐标 x 向东、y 向北，原点在战场中心，公里。
 * - relief / floor：标定范围里的高差与最低点高程（米）；rivKm2：汇流面积过它的画成河；inflowKm2：图外来水（记在轴线进域处）
 * - out：出口。axis＝轴线出域处一个节点；ns / ew＝求解范围的南北 / 东西两条边
 * - u：抬升（相对量）；k：岩性（越大越软）；guide：初值的引导面，定第一轮的流向；axis：[沿轴线的位置, 到轴线的距离]
 */
interface Tpl { relief: number; floor: number; rivKm2: number; inflowKm2: number; out: "axis" | "ns" | "ew";
  u(x: number, y: number): number; k(x: number, y: number): number; guide(x: number, y: number): number; axis?(x: number, y: number): [number, number] }
type Rand = (lo?: number, hi?: number) => number;

/** 随机方向的单位向量 */
function dirOf(R: Rand): [number, number] {
  for (;;) { const a = R(-1, 1), b = R(-1, 1), q = a * a + b * b; if (q > 0.01 && q <= 1) { const s = Math.sqrt(q); return [a / s, b / s]; } }
}
/** D＝求解范围的半边长（公里） */
const TEMPLATES: Record<TplKind, (R: Rand, D: number) => Tpl> = {
  /* 河谷：从图外流进来的干流沿一条弯曲的低抬升走廊穿过战场，两侧是丘陵或山地 */
  valley(R, D) {
    const [ca, sa] = dirOf(R), amp = R(3, 6.5), w0 = R(1.2, 2.8), w1 = w0 + R(5, 10), asym = R(-0.35, 0.35), sd = Math.floor(R(0, 1e4));
    const ab = (x: number, y: number): [number, number] => { const a = x * ca + y * sa; return [a, -x * sa + y * ca - 1.7 * amp * fbm(a, 0, 28, sd + 3, 2)]; };
    return {
      relief: R(380, 680), floor: R(80, 300), rivKm2: 40, inflowKm2: R(2500, 9000), out: "axis",
      u: (x, y) => { const b = ab(x, y)[1], t = sstep((Math.abs(b) - w0) / (w1 - w0)); return (0.05 + 0.95 * t) * (1 + asym * Math.sign(b) * t) * (1 + 0.4 * fbm(x, y, 18, sd)); },
      k: (x, y) => 1 + 0.3 * fbm(x, y, 6, sd + 11),
      guide: (x, y) => { const [a, b] = ab(x, y); return 0.02 * Math.abs(b) / D + 0.01 * (1 - a / D) + 0.003 * fbm(x, y, 12, sd + 23); },
      axis: (x, y) => { const [a, b] = ab(x, y); return [a, Math.abs(b)]; },
    };
  },
  /* 山口：一道山岭横过战场，战场中心附近一处抬升低的垭口，水往岭两侧流 */
  pass(R, D) {
    const vert = R() < 0.5, wR = R(11, 16), a0 = R(-6, 6), wp = R(2.2, 3.5), depth = R(0.45, 0.62), bend = R(3, 7), sd = Math.floor(R(0, 1e4));
    const off = (a: number): number => 2 * bend * fbm(a, 0, 40, sd + 5, 2), o0 = off(a0);
    const ab = (x: number, y: number): [number, number] => { const a = vert ? y : x; return [a, (vert ? x : y) - off(a) + o0]; };
    return {
      relief: R(900, 1400), floor: R(150, 500), rivKm2: 35, inflowKm2: 0, out: vert ? "ew" : "ns",
      u: (x, y) => { const [a, b] = ab(x, y); return (0.07 + 0.93 * bell(b / wR) * (1 - depth * bell((a - a0) / wp))) * (1 + 0.35 * fbm(x, y, 14, sd)); },
      k: (x, y) => 1 + 0.3 * fbm(x, y, 6, sd + 11),
      guide: () => 0,
    };
  },
  /* 丘陵：整片低抬升的缓丘，一条小河带着图外的来水穿过 */
  hills(R, D) {
    const [ca, sa] = dirOf(R), sd = Math.floor(R(0, 1e4));
    const ab = (x: number, y: number): [number, number] => { const a = x * ca + y * sa; return [a, -x * sa + y * ca - 12 * fbm(a, 0, 35, sd + 3, 2)]; };
    return {
      relief: R(170, 260), floor: R(60, 220), rivKm2: 30, inflowKm2: R(250, 1200), out: "axis",
      u: (x, y) => 0.75 * (1 + 0.5 * fbm(x, y, 22, sd)),
      k: (x, y) => 1 + 0.4 * fbm(x, y, 5, sd + 11),
      guide: (x, y) => { const [a, b] = ab(x, y); return 0.01 * (1 - a / D) + 0.004 * Math.abs(b) / D + 0.003 * fbm(x, y, 20, sd + 23); },
      axis: (x, y) => { const [a, b] = ab(x, y); return [a, Math.abs(b)]; },
    };
  },
};

/**
 * 按 meta.tpl / meta.tplSeed 生成这张战术图的地形底稿与河。不是模板图＝null。
 * @param meta 模板图的 meta：terrain 已是 snapshot（blankTacticalWorld 出的那份）
 * @param cg 这张图的网格几何（core/grid.gridGeom(meta)）。由调用方给：本文件不引 core/grid 与 core/tactical，引了 Worker 那份内联包要把建网格的一串模块再带一遍
 * @returns snap＝底稿（按第三版读，带河道）；edges＝河（普通的河流连线，逐点带水面宽）
 */
export function templateTerrain(meta: Meta, cg: { bb: BBox; step: number; cols: number; rows: number }): { snap: TerrainSnap; edges: Edge[] } | null {
  const kind = tplOf(meta);
  if (!kind || meta.terrain !== "snapshot") return null;
  const seed = Math.max(1, Math.floor(+(meta.tplSeed as number)) || 1);
  let rk = 0;
  const R: Rand = (lo = 0, hi = 1) => lo + (hi - lo) * cellRand(++rk * 7919, seed * 131 + TPL_ORDER.indexOf(kind) * 17 + 1);
  const { cols, rows, step } = cg, cellKm = step * kmPerDeg(meta), H = SNAP_H_CELLS, KM = cellKm * H;
  const hc = Math.ceil(cols / H), hr = Math.ceil(rows / H);
  const M = Math.max(Math.round(hc * (TPL_DOMAIN_K - 1) / 2), Math.ceil((TPL_DOMAIN_MIN_KM / KM - hc) / 2)), Hc = hc + 2 * M, Hr = hr + 2 * M, n = Hc * Hr, D = Hc * KM / 2;
  const tp = TEMPLATES[kind](R, D);

  /* 求解图：抖动三角网，边长按公里；出口、图外来水与初值照模板 */
  const mesh = buildMesh(Hc, Hr, seed + 100), X = mesh.X, Y = mesh.Y, len = new Float64Array(mesh.nb.length), area = new Float64Array(n).fill(KM * KM);
  for (let i = 0; i < n; i++) for (let e = mesh.nbOff[i]; e < mesh.nbOff[i + 1]; e++) { const j = mesh.nb[e], dx = (X[j] - X[i]) * KM, dy = (Y[j] - Y[i]) * KM; len[e] = Math.sqrt(dx * dx + dy * dy); }
  const xk = (i: number): number => (X[i] - (Hc - 1) / 2) * KM, yk = (i: number): number => (Y[i] - (Hr - 1) / 2) * KM;
  const out = new Uint8Array(n), U = new Float64Array(n), K = new Float64Array(n), h0 = new Float64Array(n);
  let entry = -1;
  if (tp.out === "axis") {
    let be = Infinity, bx = Infinity, exit = -1;
    for (let i = 0; i < n; i++) {
      const r = (i / Hc) | 0, c = i - r * Hc;
      if (r > 0 && c > 0 && r < Hr - 1 && c < Hc - 1) continue;
      const [a, d] = tp.axis!(xk(i), yk(i));
      if (a > 0 && d < bx) { bx = d; exit = i; }
      if (a < 0 && d < be) { be = d; entry = i; }
    }
    out[exit] = 1;
    if (entry >= 0) area[entry] += tp.inflowKm2;
  } else for (let i = 0; i < n; i++) { const r = (i / Hc) | 0, c = i - r * Hc; if (tp.out === "ns" ? r === 0 || r === Hr - 1 : c === 0 || c === Hc - 1) out[i] = 1; }
  for (let i = 0; i < n; i++) {
    const x = xk(i), y = yk(i);
    U[i] = Math.max(0.02, tp.u(x, y)); K[i] = Math.max(0.4, tp.k(x, y));
    if (!out[i]) h0[i] = tp.guide(x, y) + 1e-4 * cellRand(i, seed + 17);
  }
  const S = steady({ nbOff: mesh.nbOff, nb: mesh.nb, len, area }, { U, K, acrit: TPL_ACRIT_KM2, out, hOut: new Float64Array(n), head: 0 }, h0, { maxIt: TPL_MAX_IT, tol: 0, canon: true });

  /* 不是河道的节点向邻居均值靠两遍：稳态解在节点尺度上分水岭两侧各算各的，不磨会留下划痕 */
  const h = Float64Array.from(S.h), tmp = new Float64Array(n);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      tmp[i] = h[i];
      if (out[i] || S.A[i] >= 2 * TPL_ACRIT_KM2) continue;
      let s = 0, k = 0;
      for (let e = mesh.nbOff[i]; e < mesh.nbOff[i + 1]; e++) { s += h[mesh.nb[e]]; k++; }
      if (k) tmp[i] = h[i] + 0.5 * (s / k - h[i]);
    }
    h.set(tmp);
  }
  /* 标定：正中 TPL_REF_KM 见方里 0.5%–99.5% 的高差＝模板的高差，最低点＝底高 */
  const rh = Math.min(Hc >> 1, Hr >> 1, Math.round(TPL_REF_KM / KM / 2)), ref: number[] = [];
  for (let r = (Hr >> 1) - rh; r < (Hr >> 1) + rh; r++) for (let c = (Hc >> 1) - rh; c < (Hc >> 1) + rh; c++) ref.push(h[r * Hc + c]);
  ref.sort((a, b) => a - b);
  const sc = tp.relief / (ref[Math.floor(0.995 * (ref.length - 1))] - ref[Math.floor(0.005 * (ref.length - 1))]), E = new Float32Array(n);
  for (let i = 0; i < n; i++) E[i] = tp.floor + (h[i] - ref[0]) * sc;
  /* 流向斜跨一步的河道：把拐角上较低的那个样点压到上游节点的高度——不压，双三次取样在两个河道样点之间鼓一个包 */
  for (let i = 0; i < n; i++) {
    const j = S.rcv[i];
    if (j === i || S.A[i] < TPL_DRAIN_KM2) continue;
    let c = i % Hc, r = (i / Hc) | 0;
    const cj = j % Hc, rj = (j / Hc) | 0;
    while (c !== cj || r !== rj) {
      const dc = Math.sign(cj - c), dr = Math.sign(rj - r);
      let k: number;
      if (dc && dr) { const a = r * Hc + c + dc, b = (r + dr) * Hc + c; k = E[a] <= E[b] ? a : b; if (k === a) c += dc; else r += dr; }
      else { c += dc; r += dr; k = r * Hc + c; }
      if (k !== j && E[k] > E[i]) E[k] = E[i];
    }
  }
  const hm = new Float32Array(hc * hr), rl = new Float32Array(hc * hr), rlR = Math.max(1, Math.round(TPL_RL_KM / KM));
  for (let r = 0; r < hr; r++) for (let c = 0; c < hc; c++) {
    hm[r * hc + c] = E[(r + M) * Hc + c + M];
    let lo = Infinity, hi = -Infinity;   // 起伏在整个求解范围上取，战场边上不缺邻居
    for (let y = Math.max(0, r + M - rlR); y <= Math.min(Hr - 1, r + M + rlR); y++) for (let x = Math.max(0, c + M - rlR); x <= Math.min(Hc - 1, c + M + rlR); x++) { const e = E[y * Hc + x]; if (e < lo) lo = e; if (e > hi) hi = e; }
    rl[r * hc + c] = hi - lo;
  }

  /* 地类（战术格）：起伏与高程双线性取到格上，取样位置加一点扭曲，边界不压在样点的方块上；山地与丘陵上按噪声铺林，高处稀 */
  const names: string[] = ["water", "water"], idOf = new Map<string, number>(), cls = new Uint16Array(cols * rows);
  const id = (t: string): number => { let k = idOf.get(t); if (k === undefined) { k = names.length; names.push(t); idOf.set(t, k); } return k; };
  const bil = (F: Float32Array, fx: number, fy: number): number => {
    const x = Math.max(0, Math.min(hc - 1.001, fx)), y = Math.max(0, Math.min(hr - 1.001, fy)), x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0, i = y0 * hc + x0;
    return (F[i] + (F[i + 1] - F[i]) * tx) * (1 - ty) + (F[i + hc] + (F[i + hc + 1] - F[i + hc]) * tx) * ty;
  };
  const thin0 = tp.floor + 0.75 * tp.relief, thin1 = tp.floor + 1.05 * tp.relief;   // 林自这么高开始稀、到这么高稀到底
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = (c + 0.5) * cellKm, y = (r + 0.5) * cellKm, fx = (c + 0.5) / H - 0.5 + 0.35 * fbm(x, y, 1.6, seed + 61) / KM, fy = (r + 0.5) / H - 0.5 + 0.35 * fbm(x, y, 1.6, seed + 67) / KM;
    const v = bil(rl, fx, fy), lf = v >= TPL_MTN_M ? "mountain" : v >= TPL_HILL_M ? "hill" : "plain";
    const wood = lf !== "plain" && fbm(x, y, 7, seed + 71, 4) + (lf === "mountain" ? 0.12 : 0) - 0.25 * sstep((bil(hm, fx, fy) - thin0) / (thin1 - thin0)) > 0.02;
    cls[r * cols + c] = id(wood ? lf + "/forest" : lf);
  }
  const bb = { lonMin: cg.bb.lonMin, latMin: cg.bb.latMin, lonMax: cg.bb.lonMin + cols * step, latMax: cg.bb.latMin + rows * step };
  const s0: TerrainSnap = { ...packSnap(bb, step, cols, rows, names, 0, cls, step * H, hc, hr, hm), v: 3 };

  /* 河：汇流面积过门槛的节点连成折线（先走图外来水那条，再按到出口的路程由远到近），支流走到已有的河为止；折线取样点格心 */
  const A = S.A, rcv = S.rcv, feeders = new Uint8Array(n), dist = new Float64Array(n), seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (rcv[i] !== i && A[i] >= tp.rivKm2) feeders[rcv[i]] = 1;
  for (let i = 0; i < n; i++) {
    const st: number[] = [];
    let j = i;
    while (!seen[j] && rcv[j] !== j) { st.push(j); j = rcv[j]; }
    seen[j] = 1;
    for (let q = st.length - 1; q >= 0; q--) { const a = st[q], b = rcv[a], dx = (X[a] - X[b]) * KM, dy = (Y[a] - Y[b]) * KM; dist[a] = dist[b] + Math.sqrt(dx * dx + dy * dy); seen[a] = 1; }
  }
  const heads: number[] = [];
  for (let i = 0; i < n; i++) if (A[i] >= tp.rivKm2 && !feeders[i]) heads.push(i);
  heads.sort((a, b) => (b === entry ? 1 : 0) - (a === entry ? 1 : 0) || dist[b] - dist[a] || a - b);
  const taken = new Uint8Array(n), rivers: RouteRiver[] = [];
  const wOf = (a: number): number => Math.round(Math.max(TPL_RIV_W_MIN_M, Math.min(TPL_RIV_W_MAX_M, TPL_RIV_W_K * Math.sqrt(a))));
  for (const hd of heads) {
    const pts: [number, number][] = [], ws: number[] = [];
    let any = false;
    for (let j = hd; ; j = rcv[j]) {
      const c = j % Hc - M, r = ((j / Hc) | 0) - M;
      pts.push([(c + 0.5) * H, (r + 0.5) * H]);
      ws.push(taken[j] && ws.length ? ws[ws.length - 1] : wOf(A[j]));   // 汇进别的河的那一点照支流自己的宽
      if (c >= 0 && r >= 0 && c < hc && r < hr) any = true;
      if (taken[j] || rcv[j] === j) break;
      taken[j] = 1;
    }
    if (any && pts.length >= 2) rivers.push({ pts, ws, widthM: ws[ws.length - 1] });
  }
  /* 这三种模板的图上没有水：地面就是底稿的展开，不必建网格与高程场 */
  const rr = routeLines(cg, cellKm, Float32Array.from(snapField(s0, cg)!.m), new Uint8Array(cols * rows), rivers, +Math.max(TPL_SLOPE_MIN, Math.min(TPL_SLOPE_MAX, tp.relief / TPL_SLOPE_REF_M)).toFixed(3));
  return rr.riv ? { snap: { ...s0, riv: rr.riv }, edges: rr.lines.map((L): Edge => ({ type: "river", pts: L.pts, ws: L.w })) } : { snap: s0, edges: [] };
}

/**
 * 模板带来、之后没改过的那些河。底稿里存着每条河道：照生成时那样再出一遍河线，点点相同、又没有多出别的字段的就是。不是模板图、底稿坏了＝空。
 * 河宽只核得到宽过两倍 VALLEY_FLOOR_M 的河：河道里存的是谷底半宽，窄河都取那个下限。
 */
export function templateRivers(w: World): Set<Edge> {
  const s = w.terrainSnap, out = new Set<Edge>(), made = new Map<string, number[]>();   // 河线 → 逐点的谷底半宽
  if (!tplOf(w.meta) || !snapOk(s) || !s.riv) return out;
  for (const V of unpackRiv(s.riv)) {
    const { at, pts } = channelLine(V, s.bb, s.step);
    made.set(JSON.stringify(pts), at.map(q => V[q * 4 + 3]));
  }
  for (const e of w.edges) {
    const { id: _, type, pts, ws, ...more } = e, half = made.get(JSON.stringify(pts));
    if (type !== "river" || Object.keys(more).length || !half || !Array.isArray(ws) || ws.length !== half.length) continue;
    if (half.every((h, k) => Math.abs(Math.max(VALLEY_FLOOR_M, ws[k] / 2) - h) <= 0.25)) out.add(e);   // 河宽取整到米：半宽至多差四分之一米
  }
  return out;
}
