/* 逐格高程 → 地形底稿：读 ESRI ASCII 栅格（.asc，纯文本），走与网页「导入高程栅格」同一条管线 */
import { readFileSync } from "node:fs";
import { coverAcc, COVER_ECO, DEM_SUB, demAcc, demAdd, demFinish, demGrid, lakeMaskOk, type DemStats, type LevelGeo } from "../src/core/demimport.ts";
import type { BBox, Landform, World } from "../src/core/types.ts";
import { Oops } from "./scene.ts";

/** cellX＝一格的经度宽，不写同 cell */
export interface Asc { W: number; H: number; lon0: number; lat0: number; cell: number; cellX?: number; nodata: number; v: Float64Array }
/** 头六行：ncols nrows xllcorner yllcorner cellsize NODATA_value（次序不论，xllcenter / yllcenter 也认），然后逐行的数，第一行在最北
    @throws {Oops} 读不到、头不全、数的个数不对 */
export function readAsc(file: string): Asc {
  let s: string;
  try { s = readFileSync(file, "utf8"); } catch (e) { throw new Oops(`读不到 ${file}：${(e as Error).message}`); }
  const h: Record<string, number> = {};
  let at = 0;
  for (let m; (m = /^\s*([A-Za-z_]+)\s+(-?[\d.eE+-]+)[^\S\n]*\n?/.exec(s.slice(at, at + 200))); at += m[0].length) h[m[1].toLowerCase()] = +m[2];
  const W = h.ncols, H = h.nrows, cell = h.cellsize;
  const lon0 = h.xllcorner ?? h.xllcenter - cell / 2, south = h.yllcorner ?? h.yllcenter - cell / 2;
  if (!(Number.isInteger(W) && Number.isInteger(H) && W > 1 && H > 1 && cell > 0 && isFinite(lon0) && isFinite(south))) throw new Oops(`${file} 的头不全：要有 ncols nrows xllcorner yllcorner cellsize（经纬度，度），格数是整数`);
  if (W * H > 6e7) throw new Oops(`${file} 有 ${W}×${H} 个点，超过 6000 万`);
  const v = new Float64Array(W * H), re = /[^\s,]+/g;
  re.lastIndex = at;
  let n = 0;
  for (let m; (m = re.exec(s));) { if (n < v.length) v[n] = +m[0]; n++; }
  if (n !== v.length) throw new Oops(`${file} 应有 ${W}×${H}＝${W * H} 个数，实有 ${n} 个`);
  return { W, H, cell, lon0, lat0: south + H * cell, nodata: h.nodata_value ?? NaN, v };
}
export const ascBox = (a: Asc): BBox => ({ lonMin: a.lon0, lonMax: a.lon0 + a.W * a.cell, latMin: a.lat0 - a.H * a.cell, latMax: a.lat0 });

/** 地面码：个位是生态，十位指定地貌（0＝按高程自动），90＝湖 */
export const COVER_CODE = "0 无 · 1 森林 · 2 草原 · 3 荒漠 · 4 沼泽；加 10 平原、20 丘陵、30 山地、40 高山（不加＝按高程定）；90 湖";
const FORCE: (Landform | "")[] = ["", "plain", "hill", "mountain", "alpine"], ECO_AT = [4, 0, 1, 2, 3];   // COVER_ECO 的次序是 林 草 漠 沼 无

/** 把图的地形底稿换成这份高程（与地面码），别的对象不动；地面码的格数与范围要和高程一样。
    底稿本来就是高程做的，侵蚀与起伏的设置照用户改过的留着；别的来历换过来就关掉 @throws {Oops} */
export function fillHeights(w: World, a: Asc, cover: Asc | null): DemStats {
  const m = w.meta;
  m.terrain = "snapshot"; delete m.tpl; delete m.tplSeed;
  if (w.terrainSnap?.src !== "import") { m.erode = "none"; delete m.relief; }
  if (cover && (cover.W !== a.W || cover.H !== a.H)) throw new Oops(`地面码是 ${cover.W}×${cover.H}，高程是 ${a.W}×${a.H}，要一样大`);
  const d = demGrid(w, a.cell), dx = a.cellX ?? a.cell, lg: LevelGeo = { lon0: a.lon0, lat0: a.lat0, dx, dy: a.cell, W: a.W, H: a.H };
  if (!lakeMaskOk(d)) throw new Oops("网格太密，画不了湖");
  /* 地面码按样点格的中心取：两样东西同大同位，细分没有意义 */
  const codeAt = (lon: number, lat: number): number => {
    const x = Math.floor((d.clon + (lon - d.clon) / d.cos - a.lon0) / dx), y = Math.floor((a.lat0 - lat) / a.cell);
    return cover && x >= 0 && y >= 0 && x < a.W && y < a.H ? cover.v[y * a.W + x] | 0 : 0;
  };
  const N = d.sc * d.sr, eco = coverAcc(d), force = new Uint8Array(N), lw = d.sc * DEM_SUB;
  const lake = cover && cover.v.some(v => v === 90) ? new Uint8Array(lw * d.sr * DEM_SUB) : null;
  if (cover) for (let r = 0; r < d.sr; r++) for (let c = 0; c < d.sc; c++) {
    const i = r * d.sc + c, k = codeAt(d.bb.lonMin + (c + 0.5) * d.sstep, d.bb.latMin + (r + 0.5) * d.sstep);
    if (k === 90) { for (let y = 0; y < DEM_SUB; y++) lake!.fill(1, (r * DEM_SUB + y) * lw + c * DEM_SUB, (r * DEM_SUB + y) * lw + (c + 1) * DEM_SUB); continue; }
    eco[i * COVER_ECO.length + (ECO_AT[k % 10] ?? 4)] = 1;
    force[i] = k < 50 ? (k / 10) | 0 : 0;
  }
  const acc = demAcc(d, lake);
  demAdd(acc, a.v, a.W, a.H, 0, 0, lg, a.nodata);
  const st = demFinish(w, acc, cover ? eco : null, "none");
  if (force.some(v => v)) relabel(w, d.k, d.sc, force);
  return st;
}
/** 这份高程盖不盖得满图幅：缺一格以上就说缺在哪边。盖得满＝null */
export function ascShort(w: World, a: Asc): string | null {
  const f = demGrid(w, a.cell).real, b = ascBox(a), no = ([["西", b.lonMin - f.lonMin], ["南", b.latMin - f.latMin], ["东", f.lonMax - b.lonMax], ["北", f.latMax - b.latMax]] as const).filter(([, v]) => v > a.cell * 1.001);
  const say = (q: BBox): string => [q.lonMin, q.latMin, q.lonMax, q.latMax].map(v => +v.toFixed(4)).join(",");
  return no.length ? `图幅是 ${say(f)}（西,南,东,北），高程只有 ${say(b)}：${no.map(([k, v]) => `${k}边缺 ${+v.toFixed(4)}°`).join("、")}` : null;
}
/** 类别表里把点名的格换成指定的地貌（生态不动，水不动） */
function relabel(w: World, k: number, sc: number, force: Uint8Array): void {
  const s = w.terrainSnap!, cls = new Uint16Array(s.cols * s.rows), names = s.names.slice(), idx = new Map(names.map((n, i): [string, number] => [n, i]).filter(([n]) => n !== "water"));
  for (let o = 0, q = 0; q < s.runs.length; o += s.runs[q + 1], q += 2) cls.fill(s.runs[q], o, o + s.runs[q + 1]);
  for (let i = 0; i < cls.length; i++) {
    const r = (i / s.cols) | 0, f = FORCE[force[Math.floor(r / k) * sc + Math.floor((i - r * s.cols) / k)]], was = names[cls[i]];
    if (!f || was === "water") continue;
    const t = [f, ...was.split("/").slice(1)].join("/");
    let j = idx.get(t);
    if (j === undefined) { j = names.length; names.push(t); idx.set(t, j); }
    cls[i] = j;
  }
  const runs: number[] = [];
  for (let i = 0; i < cls.length;) { let j = i + 1; while (j < cls.length && cls[j] === cls[i]) j++; runs.push(cls[i], j - i); i = j; }
  w.terrainSnap = { ...s, names, runs };
}
