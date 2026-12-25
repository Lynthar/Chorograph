/* 造山（导入高程建的战略图）：涂抹区一片一片各解一次河流功率律稳态（core/steady），得到带脊谷的山，叠在原来的地形上。
   没涂到的格是出口、不动，所以山外面一米不变。只算增高多少；写成哪些涂改在 app/editops.applyRaise。 */
import { boxBlur3 } from "./gen2.ts";
import { buildMesh, cellRand } from "./gen2mesh.ts";
import { vnoise } from "./rivroute.ts";
import { steady } from "./steady.ts";

/** 网格都是行主序、行 0 在南。z＝现在的高程（米）；peak＝目标峰高（米，0＝没涂）；fixed＝不许动的格（水面与挨着水的一圈）；
    river＝已有的河经过的格：不抬、当出水口，山谷因此朝它开、河留在谷底（与 fixed 不同，它不算山脚）；
    kmx＝各行一格东西多少公里、kmy＝南北多少公里；wrap＝东西两边相接 */
export interface RaiseIn { cols: number; rows: number; z: Float32Array; peak: Float32Array; fixed: Uint8Array; river: Uint8Array; kmx: Float32Array; kmy: number; wrap: boolean }
/** 一片山：目标峰高（米）、格数、最宽处的格数 */
export interface RaiseArea { peakM: number; cells: number; wide: number }

/** 一片山最宽处不到这么多格，就只剩一道山脊、出不来山谷 */
export const RAISE_VALLEY_CELLS = 15;

/** 四样变化的尺度（公里，与不小于几格）：岩石软硬、起始地形、山脚的进出、沿山脊的高低 */
const ROCK_KM = 100, ROCK_CELLS = 8, START_KM = 150, START_CELLS = 12, FRONT_KM = 100, FRONT_CELLS = 5, CREST_KM = 300, CREST_CELLS = 10;
/** 四样变化的幅度（无量纲）。起始地形决定水先往哪儿汇：不给它，谷就一条挨一条地垂直于山脊，像梳子 */
const ROCK_VAR = 1, START_VAR = 2, START_RAMP = 0.6, FRONT_VAR = 0.5, CREST_VAR = 0.4;
/** 从山脚起、占半宽的这么多，抬升由弱到强 */
const TAPER = 0.45;
/** 汇流面积不到这么多格的坡面不下切：再小，谷就一格挨一格 */
const ACRIT_CELLS = 12, MAX_IT = 300;
/** 解完平均几遍 */
const SMOOTH = 3;

const ease = (t: number): number => { const u = t < 0 ? 0 : t > 1 ? 1 : t; return u * u * (3 - 2 * u); };
/** 三层值噪声，约 −1..1；L＝最粗那层的波长（公里） */
function fbm(x: number, y: number, L: number, s: number): number {
  return (vnoise(x / L, y / L, s) + 0.5 * vnoise(2 * x / L, 2 * y / L, s + 1) + 0.25 * vnoise(4 * x / L, 4 * y / L, s + 2)) / 1.75;
}

/** 一遍 1-2-1 平均；出口格恒 0 */
function blur(f: Float64Array, out: Uint8Array, W: number, H: number): Float64Array {
  const o = new Float64Array(f.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (out[y * W + x]) continue;
    let s = 0, w = 0;
    for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(W - 1, x + 1); u++) {
      const k = (u === x ? 2 : 1) * (v === y ? 2 : 1);
      s += k * f[v * W + u]; w += k;
    }
    o[y * W + x] = s / w;
  }
  return o;
}

/** @returns dz＝每格增高多少米（没涂的、fixed 的恒 0；原来就高过目标的不动）；areas＝各片，没有一格能动的不算 */
export function raiseField(inp: RaiseIn): { dz: Float32Array; areas: RaiseArea[] } {
  const { cols, rows, peak, fixed, wrap } = inp, n = cols * rows, dz = new Float32Array(n), lab = new Int32Array(n), areas: RaiseArea[] = [];
  for (let i0 = 0, id = 0; i0 < n; i0++) {
    if (!(peak[i0] > 0) || fixed[i0] || lab[i0]) continue;
    /* 八邻连通的一片；列号跨过东西图廓接着数，成片的山不在 ±180° 上断开 */
    const at: number[] = [i0], cu: number[] = [i0 % cols];
    lab[i0] = ++id;
    let T = 0, ra = rows, rb = 0, ca = Infinity, cb = -Infinity;
    for (let q = 0; q < at.length; q++) {
      const r = (at[q] / cols) | 0, c = cu[q];
      if (peak[at[q]] > T) T = peak[at[q]];
      ra = Math.min(ra, r); rb = Math.max(rb, r); ca = Math.min(ca, c); cb = Math.max(cb, c);
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= rows || (!wrap && (nc < 0 || nc >= cols))) continue;
        const j = nr * cols + (nc % cols + cols) % cols;
        if (lab[j] || fixed[j] || !(peak[j] > 0)) continue;
        lab[j] = id; at.push(j); cu.push(nc);
      }
    }
    const r0 = Math.max(0, ra - 1), r1 = Math.min(rows - 1, rb + 1), c0 = wrap ? ca - 1 : Math.max(0, ca - 1), c1 = wrap ? Math.min(cb + 1, c0 + cols - 1) : Math.min(cols - 1, cb + 1);
    const wide = solveArea(inp, lab, id, T, i0, c0, r0, c1 - c0 + 1, r1 - r0 + 1, dz);
    if (wide) areas.push({ peakM: T, cells: at.length, wide });
  }
  return { dz, areas };
}

/** 解一片，增高写进 dz；返回最宽处的格数，没有一格能动＝0 */
function solveArea(inp: RaiseIn, lab: Int32Array, id: number, T: number, seed: number, c0: number, r0: number, W: number, H: number, dz: Float32Array): number {
  const { cols, z, peak, river, kmx, kmy } = inp, n = W * H, g = new Int32Array(n), out = new Uint8Array(n);
  let outs = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; g[i] = (r0 + y) * cols + ((c0 + x) % cols + cols) % cols;
    if (lab[g[i]] !== id) { out[i] = 1; outs++; }
  }
  if (!outs) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!x || !y || x === W - 1 || y === H - 1) out[y * W + x] = 1;   // 整张图都涂了：水从图边出去
  const kx = (y: number): number => kmx[r0 + (y < 0 ? 0 : y >= H ? H - 1 : y)], mid = kx(H >> 1);
  const rim = out.slice();   // 山脚：量离它多远；下面再把河加进出口
  for (let i = 0; i < n; i++) if (river[g[i]]) out[i] = 1;
  /* d＝到山脚多少格；half＝所在那一段山的半宽：罩着这格的最大内切圆半径。窄尾巴照自己的宽窄渐强，不然挨着宽的一头就长不起来 */
  const d = new Float64Array(n), half = new Float64Array(n);
  for (let i = 0; i < n; i++) d[i] = rim[i] ? 0 : Infinity;
  for (const s of [1, -1]) for (let k = 0; k < n; k++) {
    const i = s > 0 ? k : n - 1 - k, y = (i / W) | 0, x = i - y * W, a = kx(y) / kmy, b = Math.sqrt(1 + a * a);
    if (x - s >= 0 && x - s < W) d[i] = Math.min(d[i], d[i - s] + a);
    if (y - s < 0 || y - s >= H) continue;
    d[i] = Math.min(d[i], d[i - s * W] + 1);
    for (const e of [-1, 1]) if (x + e >= 0 && x + e < W) d[i] = Math.min(d[i], d[i - s * W + e] + b);
  }
  const ord: number[] = [];
  for (let i = 0; i < n; i++) {
    const y = (i / W) | 0, x = i - y * W;
    if (!rim[i] && !(x && d[i - 1] > d[i]) && !(x < W - 1 && d[i + 1] > d[i]) && !(y && d[i - W] > d[i]) && !(y < H - 1 && d[i + W] > d[i])) ord.push(i);
  }
  ord.sort((p, q) => d[q] - d[p] || p - q);
  let far = 0;
  for (const i of ord) {
    if (half[i] * 0.9 >= d[i]) continue;   // 已经在差不多大的圆里
    const R = d[i], y = (i / W) | 0, x = i - y * W, a = kx(y) / kmy;
    far = Math.max(far, R);
    for (let v = Math.max(0, Math.ceil(y - R)); v <= Math.min(H - 1, y + R); v++) {
      const h = Math.sqrt(R * R - (v - y) * (v - y)) / a;
      for (let u = Math.max(0, Math.ceil(x - h)); u <= Math.min(W - 1, x + h); u++) if (half[v * W + u] < R) half[v * W + u] = R;
    }
  }
  for (let i = 0; i < n; i++) if (half[i] < d[i]) half[i] = d[i];
  boxBlur3(half, W, H, 2);

  const { nbOff, nb, X, Y } = buildMesh(W, H, seed + 77), len = new Float64Array(nb.length);
  for (let i = 0; i < n; i++) for (let e = nbOff[i]; e < nbOff[i + 1]; e++) {
    const j = nb[e], dx = (X[j] - X[i]) * (kx((i / W) | 0) + kx((j / W) | 0)) / 2, dy = (Y[j] - Y[i]) * kmy;
    len[e] = Math.sqrt(dx * dx + dy * dy);
  }
  const area = new Float64Array(n), U = new Float64Array(n), K = new Float64Array(n), h0 = new Float64Array(n), L = (km: number, cells: number): number => Math.max(km, cells * kmy);
  const rock = L(ROCK_KM, ROCK_CELLS), start = L(START_KM, START_CELLS), front = L(FRONT_KM, FRONT_CELLS), crest = L(CREST_KM, CREST_CELLS);
  for (let i = 0; i < n; i++) {
    const y = (i / W) | 0, x = i - y * W, px = (c0 + x) * mid, py = (r0 + y) * kmy;
    area[i] = kx(y) * kmy; K[i] = 1;
    if (out[i]) continue;
    const up = ease((d[i] + FRONT_VAR * half[i] * fbm(px, py, front, seed + 11)) / (TAPER * half[i]));
    U[i] = Math.max(1e-3, peak[g[i]] / T * (1 + CREST_VAR * fbm(px, py, crest, seed + 21)) * up);
    K[i] = (0.8 + 0.4 * cellRand(i, seed + 913)) * Math.exp(ROCK_VAR * fbm(px, py, rock, seed + 31));
    h0[i] = START_RAMP * d[i] / far + START_VAR * (1 + fbm(px, py, start, seed + 41)) / 2 + 1e-3 * cellRand(i, seed + 17);
  }
  const S = steady({ nbOff, nb, len, area }, { U, K, acrit: ACRIT_CELLS * mid * kmy, out, hOut: new Float64Array(n), head: 0 }, h0, { maxIt: MAX_IT, tol: 0, canon: true });
  /* 与八邻加权平均：节点一高一低的划痕不进画面 */
  let h = S.h, top = 0, all = 0;
  for (let q = 0; q < SMOOTH; q++) h = blur(h, out, W, H);
  for (let i = 0; i < n; i++) {
    if (out[i]) continue;
    if (h[i] > all) all = h[i];
    if (h[i] > top && z[g[i]] < T / 2) top = h[i];
  }
  if (!top) top = all;
  /* 最高的格恰到目标：原来越高的地方加得越少，到了目标的不加。峰高在原来不到目标一半的格里定——
     涂到一座现成的高山上，不该让它占了最高的那格、别处都长不够 */
  let any = false;
  for (let i = 0; i < n; i++) {
    const v = h[i] > 0 ? Math.min(1, h[i] / top) * (T - z[g[i]]) : 0;
    if (v > 0) { dz[g[i]] = v; any = true; }
  }
  return any ? Math.max(1, Math.round(2 * far - 1)) : 0;
}
