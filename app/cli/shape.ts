/* 按描述摆地形：读一份描述（陆地、山、河、湖、一片一片的地面），算出逐格高程与地面，写成图的地形底稿。
   山用网页「造山」同一套解法（core/raise），河与关口当出水口，所以山谷朝它们开；图上别的东西一概不动。 */
import { geoLon, kmPerDeg, lonCos, mapLon } from "../src/core/geo.ts";
import { gridGeom } from "../src/core/grid.ts";
import { raiseField, RAISE_VALLEY_CELLS } from "../src/core/raise.ts";
import { vnoise } from "../src/core/rivroute.ts";
import type { DemStats } from "../src/core/demimport.ts";
import type { World, WorldNode } from "../src/core/types.ts";
import { fillHeights, type Asc } from "./heights.ts";
import { Oops } from "./scene.ts";

export type Pt = [number, number];
/** 一块地方：多边形，或一点加直径 */
export interface Place { poly?: Pt[]; at?: Pt; km?: number }
export interface GapSpec { 名称?: string; at?: Pt; line?: Pt[]; width?: number; height?: number }
export interface MountainSpec extends Place { 名称?: string; line?: number[][]; width?: number; height: number; gaps?: GapSpec[]; cover?: string }
export interface AreaSpec extends Place { 名称?: string; height?: number; cover?: string }
export interface RiverSpec { 名称: string; line: Pt[]; widthM?: number; source?: number }
export interface LakeSpec extends Place { 名称?: string; level?: number }
export interface SeabedSpec extends Place { line?: Pt[]; width?: number; depth: number }
export interface ShapeSpec { land?: (Place & { height?: number })[]; sea?: Place[]; seabed?: SeabedSpec[]; plain?: number; mountains?: MountainSpec[]; areas?: AreaSpec[]; rivers?: RiverSpec[]; lakes?: LakeSpec[]; seed?: number; rough?: number }

/** 做出来的关口：山脊上的那一点、宽（公里），连同它所在的山脊线与半宽，给「是不是必经」那一查用。坐标是图上的 */
export interface GapMade { name: string; range: string; at: Pt; width: number; ridge: Pt[]; half: number[] }
export interface ShapeMade { stats: DemStats; rivers: { name: string; km: number; from: number; end: string; at: Pt }[]; mountains: { name: string; top: number; at: Pt; cells: number }[]; gaps: GapMade[]; notes: string[] }

const ease = (t: number): number => { const u = t < 0 ? 0 : t > 1 ? 1 : t; return u * u * (3 - 2 * u); };
const COVER: Record<string, number> = { none: 0, forest: 1, grassland: 2, desert: 3, marsh: 4 };
/** 切角：每段留中间一半，折线拐弯处就圆了。ring＝首尾相接 */
function round(p: Pt[], ring: boolean): Pt[] {
  const o: Pt[] = ring ? [] : [p[0]], mix = (a: Pt, b: Pt, f: number): Pt => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  for (let i = ring ? 0 : 1; i < p.length; i++) { const a = p[(i || p.length) - 1], b = p[i]; o.push(mix(a, b, 0.25), mix(a, b, 0.75)); }
  if (!ring) o.push(p[p.length - 1]);
  return o;
}
/** 两段线交不交 */
function crosses(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const s = (p: Pt, q: Pt, r: Pt): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return s(a, b, c) * s(a, b, d) < 0 && s(c, d, a) * s(c, d, b) < 0;
}
/** 山先整片鼓起这么大一份，再在上面刻出脊谷：河往上游走因此一路抬高。战术图上的低山更圆，鼓得多 */
const SWELL = 0.28, SWELL_TAC = 0.45;
/** 战术图上脊谷再抹平几遍（百米一格的坡面刻得太碎）；山的鼓起与河岸抹平几遍 */
const SOFTEN_TAC = 10, SOFTEN_SWELL = 12;
/** 山外的地面往山脚慢慢抬起来，山脚处抬这么大一份 */
const APRON = 0.05;
/** 写了水深的那一片，边上几格之内缓到四周的水深 */
const SEABED_EDGE = 3;
/** 造山的噪声按公里定、照两百公里宽的山调的：别的宽窄先折成这么宽再解 */
const RAISE_KM = 200;

/**
 * 照描述生成地形，写进 w：换掉地形底稿与同名的河，补上带名称的标注。别的对象不动。
 * @param s 查过键与类型的描述；坐标是真实经纬度，经度压过的图在这里换算
 * @throws {Oops} 河没有归宿、关口不在山上、坐标在图外
 */
export function shapeWorld(w: World, s: ShapeSpec): ShapeMade {
  const tac = w.meta.mapKind === "tactical", swell = tac ? SWELL_TAC : SWELL, { bb, step, cols, rows } = gridGeom(w.meta), N = cols * rows, kmy = step * kmPerDeg(w.meta), kpd = kmPerDeg(w.meta);
  const kmx = Float32Array.from({ length: rows }, (_, r) => kmy * lonCos(w.meta, bb.latMin + (r + 0.5) * step)), midx = kmx[rows >> 1];
  const span = Math.max(cols * midx, rows * kmy), seed = s.seed ?? 1, rough = s.rough ?? 0.5, notes: string[] = [];
  const M = (p: readonly number[]): Pt => [mapLon(w.meta, p[0]), p[1]];
  const cellAt = (p: Pt): number => { const c = Math.floor((p[0] - bb.lonMin) / step), r = Math.floor((p[1] - bb.latMin) / step); return c >= 0 && r >= 0 && c < cols && r < rows ? r * cols + c : -1; };
  const km = (a: Pt, b: Pt): number => Math.hypot((b[0] - a[0]) * kpd * lonCos(w.meta, (a[1] + b[1]) / 2), (b[1] - a[1]) * kpd);
  /** 值噪声叠到两格为止，约 −1..1；L＝最粗的波长（公里） */
  const fbm = (x: number, y: number, L: number, k: number): number => {
    let v = 0, a = 1, t = 0;
    for (let l = L, o = 0; l > 2 * kmy && o < 7; l /= 2, a *= 0.55, o++) { v += a * vnoise(x / l, y / l, seed * 131 + k * 17 + o); t += a; }
    return t ? v / t : 0;
  };
  const each = (f: (i: number, r: number, c: number, x: number, y: number) => void): void => { for (let r = 0, i = 0; r < rows; r++) for (let c = 0; c < cols; c++, i++) f(i, r, c, c * midx, r * kmy); };

  /** 揉过边的一块地方：边界按噪声挪动，挪多少随它的大小与 rough */
  const maskOf = (q: Place, k: number): Uint8Array => {
    const out = new Uint8Array(N), poly = q.poly && round(round(q.poly.map(M), true), true), at = q.at && M(q.at), R = (q.km ?? 0) / 2;
    const pts = poly ?? [[at![0] - R / kpd / lonCos(w.meta, at![1]), at![1] - R / kpd], [at![0] + R / kpd / lonCos(w.meta, at![1]), at![1] + R / kpd]] as Pt[];
    const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0])), y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
    const size = Math.min(km([x0, y0], [x1, y0]), km([x0, y0], [x0, y1])), A = rough * Math.min(0.14 * span, 0.5 * size), L = Math.max(2.6 * A, 6 * kmy);
    const pad = A / kpd;
    each((i, r, c, x, y) => {
      let lon = bb.lonMin + (c + 0.5) * step, lat = bb.latMin + (r + 0.5) * step;
      if (lat < y0 - pad || lat > y1 + pad || lon < x0 - 2 * pad - step || lon > x1 + 2 * pad + step) return;
      lon += A * fbm(x, y, L, k) / kpd * kmy / kmx[r]; lat += A * fbm(x, y, L, k + 1) / kpd;
      if (!poly) { if (km(at!, [lon, lat]) < R) out[i] = 1; return; }
      let on = false;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) if ((poly[a][1] <= lat) !== (poly[b][1] <= lat) && lon < poly[a][0] + (lat - poly[a][1]) * (poly[b][0] - poly[a][0]) / (poly[b][1] - poly[a][1])) on = !on;
      if (on) out[i] = 1;
    });
    return out;
  };
  /** 1-2-1 平均 n 遍，只动 yes 说是的格 */
  const soften = (f: Float32Array | Float64Array, n: number, yes: (i: number) => boolean): void => {
    for (let q = 0; q < n; q++) for (const d of [1, cols]) {
      const g = f.slice();
      for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) { const i = r * cols + c; if (yes(i)) f[i] = (g[i - d] + 2 * g[i] + g[i + d]) / 4; }
    }
  };
  /** 每格离最近的那种格（want）多少公里 */
  const distTo = (m: Uint8Array, want: number): Float32Array => {
    const d = new Float32Array(N);
    for (let i = 0; i < N; i++) d[i] = m[i] === want ? 0 : Infinity;
    for (const o of [1, -1]) for (let k = 0; k < N; k++) {
      const i = o > 0 ? k : N - 1 - k, r = (i / cols) | 0, c = i - r * cols, a = kmx[r], b = Math.hypot(a, kmy);
      if (c - o >= 0 && c - o < cols) d[i] = Math.min(d[i], d[i - o] + a);
      if (r - o < 0 || r - o >= rows) continue;
      d[i] = Math.min(d[i], d[i - o * cols] + kmy);
      for (const e of [-1, 1]) if (c + e >= 0 && c + e < cols) d[i] = Math.min(d[i], d[i - o * cols + e] + b);
    }
    return d;
  };
  /** 折线揉弯：先把拐点磨圆，再把每段中点往旁边挪一点，越细挪得越少，一直细分到约一格半。两头不动 */
  const wiggle = (p: Pt[], amp: number, k: number): Pt[] => {
    let q = round(round(p, false), false);
    for (let lv = 0; lv < 9; lv++) {
      const o: Pt[] = [q[0]];
      let cut = false;
      for (let i = 1; i < q.length; i++) {
        const [a, b] = [q[i - 1], q[i]], L = km(a, b);
        if (L > 1.5 * kmy) { const v = amp * Math.pow(0.8, lv) * vnoise(i * 1.7 + 0.3, lv * 3.1, seed * 131 + k); o.push([(a[0] + b[0]) / 2 - (b[1] - a[1]) * v, (a[1] + b[1]) / 2 + (b[0] - a[0]) * v]); cut = true; }
        o.push(b);
      }
      q = o;
      if (!cut) break;
    }
    return round(q, false);
  };
  /** 折线近旁各格：离它多少公里（不近的 ∞）、最近的那一点在第几点上（可带小数） */
  const nearLine = (p: Pt[], reach: number): { d: Float32Array; t: Float32Array } => {
    const d = new Float32Array(N).fill(Infinity), t = new Float32Array(N), py = reach / kpd;
    for (let k = 1; k < p.length; k++) {
      const [a, b] = [p[k - 1], p[k]], ck = lonCos(w.meta, (a[1] + b[1]) / 2) || 1, px = py / ck;
      const r0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - py - bb.latMin) / step)), r1 = Math.min(rows - 1, Math.floor((Math.max(a[1], b[1]) + py - bb.latMin) / step));
      const c0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - px - bb.lonMin) / step)), c1 = Math.min(cols - 1, Math.floor((Math.max(a[0], b[0]) + px - bb.lonMin) / step));
      const ux = (b[0] - a[0]) * kpd * ck, uy = (b[1] - a[1]) * kpd, LL = ux * ux + uy * uy;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const vx = (bb.lonMin + (c + 0.5) * step - a[0]) * kpd * ck, vy = (bb.latMin + (r + 0.5) * step - a[1]) * kpd, f = LL ? Math.max(0, Math.min(1, (vx * ux + vy * uy) / LL)) : 0, e = Math.hypot(vx - f * ux, vy - f * uy), i = r * cols + c;
        if (e < d[i] && e <= reach) { d[i] = e; t[i] = k - 1 + f; }
      }
    }
    return { d, t };
  };

  /* —— 海陆与地面 —— */
  const land = new Uint8Array(N).fill(s.land ? 0 : 1);
  (s.land || []).forEach((q, k) => { const m = maskOf(q, 100 + 2 * k); for (let i = 0; i < N; i++) if (m[i]) land[i] = 1; });
  (s.sea || []).forEach((q, k) => { const m = maskOf(q, 300 + 2 * k); for (let i = 0; i < N; i++) if (m[i]) land[i] = 0; });
  if (!land.includes(1)) throw new Oops("一格陆地都没有：查 land 与 sea 的坐标是不是在图里");
  const isle = land.includes(0), dSea = isle ? distTo(land, 0) : new Float32Array(N).fill(Infinity), dLand = isle ? distTo(land, 1) : new Float32Array(N);
  const plain = s.plain ?? (tac ? 40 : 120), ramp = Math.min(0.12 * span, 250), wave = tac ? 4 + 0.08 * plain : 0.9 * plain, z = new Float64Array(N), eco = new Uint8Array(N);
  each((i, r, c, x, y) => {
    if (!land[i]) { z[i] = -Math.min(tac ? 60 : 3500, (tac ? 3 : 25) + dLand[i] * (tac ? 8 : 9) * (1 + 0.5 * fbm(x, y, 0.1 * span, 7))); return; }
    z[i] = Math.max(1.5, (plain + wave * fbm(x, y, 0.12 * span, 5)) * (0.06 + 0.94 * ease(dSea[i] / ramp + 0.12)));
  });
  /* 海底只改水深，不动岸线：圈大一点伸到陆地上也不要紧。写多深就是多深，后写的盖先写的。水道不揉走向、只揉两边：它得从写的每一点底下过 */
  (s.seabed || []).forEach((q, k) => {
    const half = Math.max((q.width ?? 3 * kmy) / 2, 0.71 * kmy), run = q.line ? nearLine(q.line.map(M), 1.5 * half).d : null, m = run ? new Uint8Array(N) : maskOf(q, 1100 + 2 * k);
    if (run) each((i, r, c, x, y) => { if (run[i] + 0.5 * rough * half * fbm(x, y, 5 * half, 1100 + 2 * k) < half) m[i] = 1; });
    const away = distTo(m, 1);
    let hit = 0;
    for (let i = 0; i < N; i++) if (!land[i]) { z[i] += (-q.depth - z[i]) * ease(1 - away[i] / (SEABED_EDGE * kmy)); hit += m[i]; }
    if (!hit) notes.push(`seabed[${k}] 没圈到海：它只改海有多深，要挖海另写 sea`);
  });
  (s.areas || []).forEach((q, k) => {
    const m = maskOf(q, 500 + 2 * k), h = q.height, code = q.cover ? COVER[q.cover] : -1;
    if (h != null) {
      const inn = distTo(m, 0), out = distTo(m, 1), band = Math.max(3 * kmy, Math.min(0.035 * span, 90));
      each((i, r, c, x, y) => { if (land[i] && out[i] < band) z[i] += (Math.max(1.5, h + 0.06 * Math.abs(h - plain) * fbm(x, y, 0.08 * span, 9 + k)) - z[i]) * ease(0.5 + (inn[i] - out[i]) / (2 * band)); });
    }
    if (code >= 0) for (let i = 0; i < N; i++) if (m[i] && land[i]) eco[i] = code;
  });

  /* —— 山：先圈出范围、整片鼓起，脊谷留到河与关口定了再刻 —— */
  interface Range { q: MountainSpec; name: string; ridge: Pt[]; half: number[]; mask: Uint8Array; wide: number; group: number }
  const goal = new Float32Array(N), own = new Int16Array(N).fill(-1), ranges: Range[] = [], top = (a: number): number => { while (ranges[a].group !== a) a = ranges[a].group; return a; };
  /* 岛上的山罩满那块陆地：范围沿用它自己的那份边界（land 的第几块） */
  const all: { q: MountainSpec; name: string; isle: number }[] = [...(s.mountains || []).map((q, i) => ({ q, name: q.名称 || `mountains[${i}]`, isle: -1 })),
    ...(s.land || []).flatMap((q, i) => (q.height ? [{ q: { ...q, height: q.height }, name: `land[${i}] 上的山`, isle: i }] : []))];
  all.forEach(({ q, name, isle: own0 }, k) => {
    const g: Range = { q, name, ridge: [], half: [], mask: new Uint8Array(N), wide: 0, group: k }, mine = new Float32Array(N), lift = new Float32Array(N);
    ranges.push(g);
    if (q.line) {
      const width = q.width ?? (tac ? 5 : 200), hs = q.line.map(p => p[2] ?? q.height), base = q.line.map(M), at: number[] = [0];
      for (let j = 1; j < base.length; j++) at.push(at[j - 1] + km(base[j - 1], base[j]));
      g.ridge = wiggle(base, 0.13, 40 + k); g.wide = width;
      const run: number[] = [0]; for (let j = 1; j < g.ridge.length; j++) run.push(run[j - 1] + km(g.ridge[j - 1], g.ridge[j]));
      const total = run[run.length - 1], tail = Math.min(0.2 * total, width), n = nearLine(g.ridge, width * 1.6);
      g.half = run.map(v => width / 2 * (0.45 + 0.55 * ease(Math.min(v, total - v) / tail)) * (1 + 0.6 * rough * vnoise(v / (1.5 * width), 3.3, seed * 131 + 60 + k)));
      each((i, r, c, x, y) => {
        if (!(n.d[i] < Infinity) || !land[i]) return;
        const j = Math.floor(n.t[i]), f = n.t[i] - j, hw = g.half[j] + ((g.half[j + 1] ?? g.half[j]) - g.half[j]) * f, e = n.d[i] + 0.9 * rough * hw * fbm(x, y, 1.6 * hw, 80 + k);
        lift[i] = APRON * Math.max(0, q.height - z[i]) * ease(1 - n.d[i] / (1.6 * width));
        if (e >= hw) return;
        const v = (run[j] + ((run[j + 1] ?? run[j]) - run[j]) * f) / total * at[at.length - 1];
        let u = 1; while (u < at.length - 1 && at[u] < v) u++;
        g.mask[i] = 1; mine[i] = hs[u - 1] + (hs[u] - hs[u - 1]) * ease((v - at[u - 1]) / (at[u] - at[u - 1] || 1)); lift[i] += swell * Math.max(0, mine[i] - z[i]) * ease(1 - Math.max(0, e) / hw);
      });
    } else {
      const m = maskOf(q, own0 >= 0 ? 100 + 2 * own0 : 700 + 2 * k), inn = distTo(m, 0);
      let far = 0; for (let i = 0; i < N; i++) if (m[i] && inn[i] > far) far = inn[i];
      g.wide = 2 * far;
      for (let i = 0; i < N; i++) if (m[i] && land[i] && dSea[i] > 1.5 * kmy) { g.mask[i] = 1; mine[i] = q.height; lift[i] = swell * Math.max(0, q.height - z[i]) * ease(inn[i] / far); }
    }
    /* 山脊线是揉碎的，相邻两格对着的山脊位置会跳：不抹平就是一排垂直于山脊的台阶 */
    soften(lift, SOFTEN_SWELL, i => !!land[i]);
    for (let i = 0; i < N; i++) if (land[i]) z[i] += lift[i];
    for (let i = 0; i < N; i++) if (g.mask[i]) { if (own[i] >= 0) { const a = top(own[i]), b = top(k); if (a !== b) ranges[b].group = a; } own[i] = k; goal[i] = Math.max(goal[i], mine[i]); }
    if (!g.mask.includes(1)) notes.push(`${name}一格都没落在陆地上`);
  });

  /* —— 湖 —— */
  const lake = new Uint8Array(N), lakes: { name: string; m: Uint8Array; level: number }[] = [];
  (s.lakes || []).forEach((q, k) => {
    const m = maskOf(q, 900 + 2 * k);
    let lo = Infinity; for (let i = 0; i < N; i++) if (m[i] && land[i] && z[i] < lo) lo = z[i];
    if (!isFinite(lo)) throw new Oops(`湖${q.名称 ? `「${q.名称}」` : ""}没有落在陆地上，或者比一格还小（一格 ${kmy.toFixed(1)} km）`);
    const level = Math.max(1, q.level ?? lo), rim = distTo(m, 1), band = Math.max(3 * kmy, 0.01 * span);
    for (let i = 0; i < N; i++) if (land[i]) { if (m[i]) { lake[i] = 1; z[i] = level; } else if (rim[i] < band && !lake[i]) z[i] = Math.max(level + 1, level + 1 + (z[i] - level - 1) * ease(rim[i] / band)); }
    lakes.push({ name: q.名称 || `第 ${k + 1} 个湖`, m, level });
  });

  /* —— 河：先定归宿（海、湖、图边、已经排好的河），再沿程只降不升地定河床，把两岸顺到河床上 —— */
  const out = new Uint8Array(N), bank = new Uint8Array(N), rivers: { q: RiverSpec; pts: Pt[]; bed: number[]; end: string }[] = [], waiting = (s.rivers || []).map((q, k) => ({ q, k }));
  const inFrame = (p: Pt): boolean => cellAt(p) >= 0;
  /** reach 公里之内离 p 最近的、yes 说是的那一格的格心；没有＝null */
  const closest = (p: Pt, reach: number, yes: (i: number) => boolean): Pt | null => {
    const i0 = cellAt(p); if (i0 < 0) return null;
    const r0 = (i0 / cols) | 0, c0 = i0 % cols, R = Math.ceil(reach / Math.min(kmy, kmx[r0])); let best: Pt | null = null, bd = reach;
    for (let r = Math.max(0, r0 - R); r <= Math.min(rows - 1, r0 + R); r++) for (let c = Math.max(0, c0 - R); c <= Math.min(cols - 1, c0 + R); c++) {
      if (!yes(r * cols + c)) continue;
      const v: Pt = [bb.lonMin + (c + 0.5) * step, bb.latMin + (r + 0.5) * step], d = km(p, v);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  };
  while (waiting.length) {
    const before = waiting.length;
    for (let n = 0; n < waiting.length; n++) {
      const { q, k } = waiting[n], given = q.line.map(M), reach = Math.max(4 * kmy, 0.03 * span), ends = [given[0], given[given.length - 1]];
      /* 两头差一点到湖的，接进湖里 */
      const [la, lb] = ends.map(p => (cellAt(p) >= 0 && !lake[cellAt(p)] ? closest(p, reach, i => !!lake[i]) : null));
      const raw = wiggle([...(la ? [la] : []), ...given, ...(lb ? [lb] : [])], 0.3, 200 + k), first = raw.findIndex(inFrame);
      if (first < 0) throw new Oops(`河「${q.名称}」整条在图外`);
      let pts = raw.slice(Math.max(0, first - 1)), end = "", floor = 0, stop = -1;
      const hits = (p: Pt): boolean => { const i = cellAt(p); return i >= 0 && !land[i]; };
      stop = pts.findIndex((p, j) => j > 0 && hits(p));
      if (stop > 0) { pts = pts.slice(0, stop + 1); end = "海"; floor = 1; }
      const last = pts[pts.length - 1], li = cellAt(last);
      if (!end) { const L = lakes.find(o => li >= 0 && o.m[li]); if (L) { pts = pts.slice(0, pts.findIndex((p, j) => j > 0 && cellAt(p) >= 0 && L.m[cellAt(p)] && pts.slice(j).every(v => cellAt(v) < 0 || L.m[cellAt(v)])) + 1); end = L.name; floor = L.level; } }
      const edge = (p: Pt): boolean => p[0] - bb.lonMin < 1.5 * step || bb.lonMin + cols * step - p[0] < 1.5 * step || p[1] - bb.latMin < 1.5 * step || bb.latMin + rows * step - p[1] < 1.5 * step;
      /* 越过一条河就在那里汇进去，不穿过去再折回来 */
      const over = pts.findIndex((p, j) => j > 0 && rivers.some(r => r.pts.some((v, n) => n > 0 && crosses(pts[j - 1], p, r.pts[n - 1], v))));
      if (over > 0) { pts = pts.slice(0, over); end = ""; }
      if (!end) {
        const last = pts[pts.length - 1];
        let best = reach, join: { r: typeof rivers[number]; j: number } | null = null;
        for (const r of rivers) r.pts.forEach((p, j) => { const d = km(last, p); if (d < best) { best = d; join = { r, j }; } });
        if (join) { const { r, j } = join as { r: typeof rivers[number]; j: number }; pts.push(...wiggle([last, r.pts[j]], 0.1, 260 + k).slice(1)); end = r.q.名称; floor = r.bed[j]; }
      }
      if (!end && (li < 0 || edge(last))) { end = "图边"; floor = 1; }
      if (!end && isle && li >= 0 && dSea[li] < reach) {   // 差一点到海：接到最近的水面
        const to = closest(last, reach, i => !land[i]);
        if (to) { const add = wiggle([last, to], 0.1, 280 + k).slice(1), cut = add.findIndex(hits); pts.push(...add.slice(0, cut + 1)); end = "海"; floor = 1; }
      }
      if (!end) continue;
      const cut = tac ? 4 : 15, run: number[] = [0]; for (let j = 1; j < pts.length; j++) run.push(run[j - 1] + km(pts[j - 1], pts[j]));
      const total = run[run.length - 1], ground = pts.map(p => { const i = cellAt(p); return i >= 0 ? z[i] : NaN; }), lakeOf = (p: Pt): number | null => { const i = cellAt(p), L = i >= 0 ? lakes.find(o => o.m[i]) : null; return L ? L.level : null; };
      const head = lakeOf(pts[0]) ?? q.source ?? Math.max(floor + 2, (ground.find(isFinite) ?? plain) - cut), slope = Math.max(0.01, (head - floor) * 0.1 / total);
      if (head <= floor) throw new Oops(`河「${q.名称}」的源头 ${Math.round(head)} m，不高于它流到的地方（${end}，${Math.round(floor)} m）`);
      let b = head;
      const bed = pts.map((p, j) => { if (j) { b -= slope * (run[j] - run[j - 1]); const g = ground[j]; if (isFinite(g) && g - cut < b) b = g - cut; b = Math.max(b, floor + 0.01 * (total - run[j])); } return lakeOf(p) ?? b; });
      const r0 = Math.max(0.71 * kmy, (q.widthM ?? 0) / 2000), rv = Math.max(tac ? 6 * kmy : 2.5 * kmy, tac ? 0.8 : 12), nl = nearLine(pts, r0 + rv);
      for (let i = 0; i < N; i++) if (nl.d[i] < Infinity && land[i] && !lake[i]) {
        const j = Math.floor(nl.t[i]), v = bed[j] + ((bed[j + 1] ?? bed[j]) - bed[j]) * (nl.t[i] - j);
        if (nl.d[i] <= r0) { z[i] = out[i] ? Math.min(z[i], v) : v; out[i] = 1; } else if (!out[i]) { z[i] = Math.max(v + 0.5, v + (z[i] - v) * ease((nl.d[i] - r0) / rv)); bank[i] = 1; }
      }
      rivers.push({ q, pts, bed, end }); waiting.splice(n--, 1);
    }
    if (waiting.length === before) throw new Oops(`河「${waiting[0].q.名称}」的末端没有归宿：要流到海、湖、图边或另一条河${isle ? "" : "（这张图没有海）"}`);
  }

  soften(z, SOFTEN_SWELL, i => !!bank[i] && !out[i]);   // 河岸对着的河床位置也会跳

  /* —— 关口：横穿山脊的一条平底通道 —— */
  const pass = new Uint8Array(N), gaps: GapMade[] = [];
  ranges.forEach(g => (g.q.gaps || []).forEach((q, k) => {
    const name = q.名称 || `第 ${k + 1} 个关口`, H = g.q.height, width = q.width ?? Math.max(2.2 * kmy, tac ? 0.6 : 0);
    let line: Pt[], mid: Pt;
    if (q.line) { line = q.line.map(M); mid = line[line.length >> 1]; }
    else {
      if (!g.ridge.length) throw new Oops(`${g.name}是一片（poly 或 at），它的关口要用 line 写出通道怎么走`);
      const at = M(q.at!); let j = 0, best = Infinity;
      g.ridge.forEach((p, n) => { const d = km(at, p); if (d < best) { best = d; j = n; } });
      if (best > g.half[j]) throw new Oops(`关口「${name}」离${g.name}的山脊 ${Math.round(best)} km，不在山上`);
      const a = g.ridge[Math.max(0, j - 4)], b = g.ridge[Math.min(g.ridge.length - 1, j + 4)], ck = lonCos(w.meta, at[1]), tx = (b[0] - a[0]) * ck, ty = b[1] - a[1], L = Math.hypot(tx, ty) || 1, R = (g.half[j] * 1.35 + 2 * kmy) / kpd;
      line = [[at[0] - ty / L * R / ck, at[1] + tx / L * R], at, [at[0] + ty / L * R / ck, at[1] - tx / L * R]]; mid = at;
    }
    /* 写了 at 的，两半各揉各的：通道恰好穿过写的那一点，关城放在那里就在路上 */
    const pts = q.line ? wiggle(line, 0.5, 320 + k) : [...wiggle(line.slice(0, 2), 0.5, 320 + k), ...wiggle(line.slice(1), 0.5, 360 + k).slice(1)], run: number[] = [0]; for (let j = 1; j < pts.length; j++) run.push(run[j - 1] + km(pts[j - 1], pts[j]));
    const inside = (p: Pt): boolean => { const i = cellAt(p); return i >= 0 && own[i] >= 0; }, zAt = (p: Pt): number => { const i = cellAt(p); return i >= 0 && land[i] ? z[i] : plain; };
    let m = 0; pts.forEach((p, j) => { if (km(p, mid) < km(pts[m], mid)) m = j; });
    /* 通道只到山脚：从垭口往两头走到出山的那一点，山外的地面不动 */
    let e0 = m, e1 = m; while (e0 > 0 && inside(pts[e0])) e0--; while (e1 < pts.length - 1 && inside(pts[e1])) e1++;
    const z0 = zAt(pts[e0]), z1 = zAt(pts[e1]);
    const hi = q.height ?? Math.max(z0, z1) + 0.22 * Math.max(0, H - Math.max(z0, z1)), nl = nearLine(pts, width / 2 + kmy);
    for (let i = 0; i < N; i++) if (nl.d[i] <= Math.max(width / 2, 0.71 * kmy) && own[i] >= 0 && land[i] && !lake[i] && !out[i]) {
      const j = Math.floor(nl.t[i]), v = run[j] + ((run[j + 1] ?? run[j]) - run[j]) * (nl.t[i] - j);
      z[i] = v < run[m] ? z0 + (hi - z0) * ease((v - run[e0]) / (run[m] - run[e0] || 1)) : hi + (z1 - hi) * ease((v - run[m]) / (run[e1] - run[m] || 1)); pass[i] = 1;
    }
    gaps.push({ name, range: g.name, at: mid, width, ridge: g.ridge, half: g.half });
  }));

  /* —— 刻山：连着的几座一起解 —— */
  const fixed = new Uint8Array(N), exit = out.slice(), wet = land.map((v, i) => (!v || lake[i] ? 1 : 0)), dWet = wet.includes(1) ? distTo(wet, 1) : null;
  for (let i = 0; i < N; i++) { if (dWet && dWet[i] < 1.5 * kmy) fixed[i] = 1; if (pass[i]) exit[i] = 1; }
  const made: ShapeMade["mountains"] = [];
  /** 屏上在这格的格心读到的高程（同 core/elev.elevSmooth） */
  const shown = (i: number): number => {
    const r = (i / cols) | 0, c = i - r * cols; let v = 0;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) v += (x ? 1 : 2) * (y ? 1 : 2) * z[Math.max(0, Math.min(rows - 1, r + y)) * cols + Math.max(0, Math.min(cols - 1, c + x))];
    return v / 16;
  };
  for (const a of new Set(ranges.map((_, k) => top(k)))) {
    const inG = ranges.map((g, k) => (top(k) === a ? g : null)).filter(g => g !== null), peak = new Float32Array(N), f = RAISE_KM / Math.max(...inG.map(g => g.wide), 4 * kmy);
    for (let i = 0; i < N; i++) if (own[i] >= 0 && top(own[i]) === a) peak[i] = goal[i];
    const { dz } = raiseField({ cols, rows, z: Float32Array.from(z), peak, fixed, river: exit, kmx: kmx.map(v => v * f), kmy: kmy * f, wrap: false });
    if (tac) soften(dz, SOFTEN_TAC, i => !fixed[i] && !exit[i]);
    /* 屏上的读数是 3×3 平滑过的，峰顶会低一截：把增高放大一点，读到的才是写的峰高 */
    const was = z.slice(), T = peak.reduce((m, v, i) => (dz[i] > 0 && v > m ? v : m), 0);
    for (let f = 1, turn = 0; turn < 6; turn++) {   // 放大之后最高的可能换成另一格，来回几次就对上
      let hi = -1;
      for (let i = 0; i < N; i++) z[i] = was[i] + dz[i] * f;
      for (let i = 0; i < N; i++) if (dz[i] > 0 && (hi < 0 || shown(i) > shown(hi))) hi = i;
      if (hi < 0 || Math.abs(shown(hi) - T) < 0.5) break;
      f = Math.max(1, Math.min(1.5, f * (T - was[hi]) / Math.max(1, shown(hi) - was[hi])));
    }
    for (const g of inG) {
      let bi = -1; for (let i = 0; i < N; i++) if (g.mask[i] && (bi < 0 || shown(i) > shown(bi))) bi = i;
      if (bi < 0) continue;
      const cells = Math.round(g.wide / kmy);
      made.push({ name: g.name, top: shown(bi), at: [bb.lonMin + (bi % cols + 0.5) * step, bb.latMin + (((bi / cols) | 0) + 0.5) * step], cells });
      if (cells < RAISE_VALLEY_CELLS && !g.name.startsWith("land[")) notes.push(`${g.name}只有 ${cells} 格宽（一格 ${kmy.toFixed(1)} km），出不来山谷，像一道墙；想要沟谷就加宽到 ${Math.ceil(RAISE_VALLEY_CELLS * kmy)} km 以上`);
    }
  }

  /* —— 地貌：看高程与四周的起伏；关口的通道是平地，山里的河谷是丘陵 —— */
  const code = new Float64Array(N), R = Math.max(1, Math.round(1.5 / kmy)), W = (2 * R + 1) * kmy, bar = (v: number, wd: number): number => v * Math.pow(Math.max(wd, 3) / 3, 0.6);
  const lo = z.slice(), hi = z.slice(), l2 = z.slice(), h2 = z.slice();
  each((i, r, c) => { for (let u = Math.max(0, c - R); u <= Math.min(cols - 1, c + R); u++) { const v = land[r * cols + u] ? z[r * cols + u] : 0; if (v < lo[i]) lo[i] = v; if (v > hi[i]) hi[i] = v; } });
  each((i, r, c) => { l2[i] = lo[i]; h2[i] = hi[i]; for (let u = Math.max(0, r - R); u <= Math.min(rows - 1, r + R); u++) { const v = u * cols + c; if (lo[v] < l2[i]) l2[i] = lo[v]; if (hi[v] > h2[i]) h2[i] = hi[v]; } });
  each((i, r, c) => {
    if (!land[i]) return;
    if (lake[i]) { code[i] = 90; return; }
    const rel = h2[i] - l2[i], inside = own[i] >= 0;
    let k = !inside ? 1 : z[i] >= 3500 || (z[i] >= 2500 && rel >= bar(480, W)) ? 4 : z[i] >= 1500 || rel >= bar(320, W) ? 3 : rel >= bar(80, W) ? 2 : 1;
    if (pass[i]) k = 1; else if (out[i] && k > 2) k = 2;
    const e = inside && !pass[i] ? COVER[ranges[own[i]].q.cover || "none"] : eco[i];
    code[i] = 10 * k + (k === 4 || (e === 1 && z[i] > 3200) ? 0 : e);
  });

  /* —— 写进图 —— */
  const lon0 = geoLon(w.meta, bb.lonMin), flip = (v: Float64Array): Float64Array => { const o = new Float64Array(N); for (let r = 0; r < rows; r++) o.set(v.subarray((rows - 1 - r) * cols, (rows - r) * cols), r * cols); return o; };
  const asc = (v: Float64Array): Asc => ({ W: cols, H: rows, lon0, lat0: bb.latMin + rows * step, cell: step, cellX: step / (w.meta.lonRef?.k ?? 1), nodata: NaN, v: flip(v) });
  const stats = fillHeights(w, asc(z), asc(code)), dec = tac ? 5 : 4;
  for (const r of rivers) {
    const n = r.pts.length - 1, W1 = r.q.widthM ?? (tac ? 120 : 500), w0 = inFrame(r.pts[0]) ? 0.25 : 1, pts = r.pts.map(([x, y]): Pt => [+x.toFixed(dec), +y.toFixed(dec)]), ws = pts.map((_, j) => Math.round(W1 * (w0 + (1 - w0) * Math.sqrt(j / n))));
    const old = w.edges.find(e => e.type === "river" && e.名称 === r.q.名称);
    if (old) { delete old.from; delete old.to; delete old.mz; Object.assign(old, { pts, widthM: W1, ws }); } else w.edges.push({ type: "river", 名称: r.q.名称, pts, widthM: W1, ws });
  }
  const label = (名称: string | undefined, [x, y]: Pt, fs: number): void => {
    const id = `shape-${名称}`;
    if (!名称 || !inFrame([x, y]) || w.nodes.some(n => n.id === id || (n.type === "label" && n.名称 === 名称))) return;
    w.nodes.push({ id, 名称, type: "label", lon: +x.toFixed(dec), lat: +y.toFixed(dec), fs } as WorldNode);
  };
  const center = (q: Place): Pt => { if (q.at) return M(q.at); const p = q.poly!.map(M); return [p.reduce((a, v) => a + v[0], 0) / p.length, p.reduce((a, v) => a + v[1], 0) / p.length]; };
  for (const g of ranges) label(g.q.名称, g.ridge.length ? g.ridge[Math.round(g.ridge.length * 0.3)] : center(g.q), 17);
  for (const r of rivers) { const p = r.pts[Math.round(r.pts.length * 0.55)]; label(r.q.名称, [p[0], p[1] - 0.012 * span / kpd], 15); }
  for (const q of s.areas || []) label(q.名称, center(q), 17);
  for (const q of s.lakes || []) label(q.名称, center(q), 14);
  return { stats, gaps, notes, mountains: made, rivers: rivers.map(r => { let v = 0; for (let j = 1; j < r.pts.length; j++) v += km(r.pts[j - 1], r.pts[j]); return { name: r.q.名称, km: v, from: r.bed[0], end: r.end, at: r.pts[r.pts.length - 1] }; }) };
}
