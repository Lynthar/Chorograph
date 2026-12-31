/* 导入高程栅格：GeoTIFF 的样点按地形网格聚合成第四版母图快照（导入的高程）。读文件在外壳（shell/demimport），
   这里管图幅与图种、逐块累加、判海与湖、定湖面、分地貌与地类、打包。只新建图，不动已有的图。 */
import { demRivers, flowSplit } from "./demriver.ts";
import { kmPerDeg, lonCos, lonRefOf } from "./geo.ts";
import { autoGridN, fitGridN, gridGeom } from "./grid.ts";
import { GEO_NEW, rasterizeMask, type GeoCaps } from "./geojson.ts";
import { SCALE_PROFILES, scaleProfile } from "./scale.ts";
import { packSnap } from "./snap.ts";
import { blankTacticalWorld, TAC_DIA_KM, TAC_KM_PER_DEG, TAC_LAT_MAX } from "./tactical.ts";
import { labelBodies } from "./waters.ts";
import { blankWorld } from "./world.ts";
import type { BBox, Ecotype, Landform, Meta, World } from "./types.ts";
import type { GeoTiff, TiffImage } from "./tiff.ts";

export type DemKind = "tactical" | "strategic";
/** 给界面看的栅格摘要（外壳打开文件后给） */
export interface DemFileInfo { name: string; sizeMB: number; W: number; H: number; pxSec: number; dtype: string; comp: string; levels: number; ext: BBox; guessed: boolean }
/** 导入前的估算：图的网格与要读的块数、字节 */
export interface DemEstimate { cols: number; rows: number; k: number; demBlocks: number; demMB: number; coverBlocks: number; coverMB: number }
export interface DemProgress { stage: "dem" | "cover" | "water" | "build"; done: number; total: number }
/** 按地势推河画多少：汇水面积到陆地的几分之一才画（0＝不画） */
export const DEM_RIVERS = { none: 0, few: 100, some: 300, many: 800 };
export type DemRivers = keyof typeof DEM_RIVERS;
export interface DemImportReq { dem: File; cover: File | null; water: File | null; kind: DemKind; name: string; radiusKm: number; rivers: DemRivers }
/** 每个样点格在每个方向分几个子格：水体掩膜按子格画，样点按子格归陆归湖 */
export const DEM_SUB = 4;
/** 挑概览层：每个样点格在每个方向至少这么多个像素（高程 / 地类） */
const DEM_MIN_PX = 4;
export const COVER_MIN_PX = 8;
/** 高程读哪一层：每个样点格每个方向至少这么多像素；格子粗的图读细些，走水的细格才有东西 */
export const demMinPx = (d: DemGrid): number => Math.max(DEM_MIN_PX, flowSplit(d.sc * d.sr));
/** 一片湖的格均值里至少这么大的份额落在中位数 ±LAKE_FLAT_M 米以内＝栅格在湖上量的是水面（没有湖底）。
    份额而不是极差：概括过的湖岸会把岸上的格圈进湖里 */
const LAKE_FLAT_M = 5, LAKE_FLAT_SHARE = 0.6;
/** 不连大洋的低洼里最深处低于它（米）的当水体：地球上最低的干地是死海岸边约 −430 m，更深的封闭洼地只会是里海、黑海这类内陆海 */
const DEM_DRY_MIN_M = -500;
/** 推定的内陆水体的湖面取岸格高程的这个分位：最低那格混着水里的深样点偏低，中位数被山岸抬高（黑海实测 −93 / +88 m，取它 +5 m） */
const INLAND_RIM_Q = 0.1;
/** 连着图边的一片无数据，挨着它的格里最低的一成都比这高（米），就只是栅格没盖到（重投影留下的斜边）；低到它以下的是没写数的海 */
const VOID_COAST_M = 10, VOID_RIM_Q = 0.1;
/** 比这更高或更低的样点当无数据（−32768、−9999 这类没写进无数据标签的占位） */
const DEM_VALID_M = 12000;
/** 水体掩膜的格数上限（子格）：盖得住两种图自动开得出的最密的网格，否则大图上水体整个画不出、判海也退回按格 */
const MASK_CAP = Math.max(SCALE_PROFILES.tactical.base.cellCap, SCALE_PROFILES.strategic.base.cellCap) * DEM_SUB * DEM_SUB;
/** 存进底稿的高程取整到几分之一米：战略图 5 厘米，战术图 1 厘米（格小，等高线密） */
const DEM_Q: Record<DemKind, number> = { strategic: 20, tactical: 100 };

/** 一层影像的地理参考（全分辨率与概览按宽高比例换算） */
export interface LevelGeo { lon0: number; lat0: number; dx: number; dy: number; W: number; H: number }
export const levelGeo = (g: GeoTiff, L: TiffImage): LevelGeo =>
  ({ lon0: g.lon0, lat0: g.lat0, dx: g.dx * g.levels[0].W / L.W, dy: g.dy * g.levels[0].H / L.H, W: L.W, H: L.H });

/** 栅格的经纬范围（像素外沿；纬度钳进 ±90） */
export function rasterExt(g: GeoTiff): BBox {
  const L = g.levels[0];
  return { lonMin: g.lon0, lonMax: g.lon0 + L.W * g.dx, latMin: Math.max(-90, g.lat0 - L.H * g.dy), latMax: Math.min(90, g.lat0) };
}
/** 范围在半径 radiusKm 的星球上的东西、南北跨度（km，东西按中纬度） */
export function extKm(b: BBox, radiusKm: number): { wKm: number; hKm: number } {
  const mid = (b.latMin + b.latMax) / 2 * Math.PI / 180, kpd = radiusKm * Math.PI / 180;
  return { wKm: (b.lonMax - b.lonMin) * kpd * Math.cos(mid), hKm: (b.latMax - b.latMin) * kpd };
}
/** 图种缺省：较长边在战术图边长上限以内建战术图，否则战略图 */
export const demAutoKind = (b: BBox, radiusKm: number): DemKind => { const { wKm, hKm } = extKm(b, radiusKm); return Math.max(wKm, hKm) <= TAC_DIA_KM[1] ? "tactical" : "strategic"; };
/**
 * 导入成战术图时图幅的边长：取栅格较短边、钳进战术图的边长范围。
 * @returns side 图幅边长 · short 栅格较短边（都是 km）· grown 较短边不到下限，图幅放大到了下限、栅格之外的格是补出来的
 */
export function demTacSide(b: BBox, radiusKm: number): { side: number; short: number; grown: boolean } {
  const { wKm, hKm } = extKm(b, radiusKm), short = Math.min(wKm, hKm);
  return { side: Math.max(TAC_DIA_KM[0], Math.min(TAC_DIA_KM[1], short)), short, grown: short < TAC_DIA_KM[0] };
}

/** 这份栅格照这种图导不导得了：导不了就说该怎么办，没有问题＝null。
    战略图是球面，图幅收在 ±180° 之内（core/world.clampWorldBBox），越过去的那一半会被悄悄切掉；全球栅格按像素中心配准时两头各多出半个像素，不算越过。
    战术图只到 TAC_LAT_MAX，图幅伸过去会被悄悄挪开或截短 */
export function demExtIssue(b: BBox, kind: DemKind, radiusKm: number): string | null {
  if (kind === "strategic") return b.lonMin < -180.5 || b.lonMax > 180.5
    ? "栅格的范围跨过了 180° 经线，战略图不支持。先用 GDAL 把经度换成 -180 ~ 180，或裁成 180° 经线一侧的一块再导入；范围不大的可以选战术图" : null;
  const top = Math.abs(b.latMin + b.latMax) / 2 + demTacSide(b, radiusKm).side / (radiusKm * Math.PI / 180) / 2;
  return top > TAC_LAT_MAX + 1e-6 ? `战术图只到南北纬 ${TAC_LAT_MAX}°，照这份栅格建会伸到 ${top.toFixed(1)}°。裁到 ${TAC_LAT_MAX}° 以内再导入，或者选战略图` : null;
}

/** 有真山河的战略图至少开这么多格：整幅放在屏上约一格一个像素。照 6.7 km 一格，几百公里的图只有几十列，山脉成了几团 */
export const DEM_CELLS = 600_000;
/** 照高程建的战略图要多少列：开得比别的图密，但只密到栅格的像素（pxDeg，经度宽，度）那么细——再密没有新东西，存档与内存白占 */
export function demGridN(m: Meta, pxDeg: number): number {
  const b = m.bbox!;
  return Math.max(autoGridN(m), Math.min(fitGridN(m, scaleProfile(m).base, DEM_CELLS), Math.ceil((b.lonMax - b.lonMin) / pxDeg - 1e-6)));
}
/**
 * 按栅格范围建一张空白图（地形初稿＝快照、侵蚀关闭、没有起伏）。战术图以范围中心为中心、边长取较短边（钳进战术图的边长范围），
 * 方图整个落在数据里，较长方向两头不进图；
 * 平面坐标的经度按中心纬度的 cos 压，压法记进 meta.lonRef。战略图是球面、图幅＝范围。
 * @param radiusKm 栅格所在星球的半径：两种图的里程都按它算
 * @param pxDeg 栅格一个像素的经度宽（度），见 demGridN
 */
export function demBlankWorld(ext: BBox, kind: DemKind, name: string, today: string, radiusKm: number, pxDeg: number): World {
  let w: World;
  if (kind === "tactical") {
    const { wKm, hKm } = extKm(ext, radiusKm), kmPerDeg = radiusKm === GEO_NEW.radiusKm ? TAC_KM_PER_DEG : +(radiusKm * Math.PI / 180).toFixed(4);
    w = blankTacticalWorld({ 名称: name, lon: (ext.lonMin + ext.lonMax) / 2, lat: (ext.latMin + ext.latMax) / 2, diaKm: Math.min(wKm, hKm), kmPerDeg, battleYear: 1, terrain: "snapshot", relief: 0, lonRef: true }, today);
  } else w = blankWorld({ 名称: name, worldModel: "sphere", planetRadiusKm: radiusKm, terrain: "snapshot", bbox: ext }, today);
  if (kind === "strategic") w.meta.gridN = demGridN(w.meta, pxDeg);
  w.meta.terrain = "snapshot";
  w.meta.erode = "none";
  delete w.meta.relief;
  return w;
}

/** 聚合用的网格：样点格＝k×k 个地形格（栅格比格粗时 k > 1，展开时由快照插值）；真实经度 → 图上经度＝clon + (经度 − clon)·cos */
export interface DemGrid {
  bb: BBox; step: number; cols: number; rows: number;
  k: number; sc: number; sr: number; sstep: number;
  clon: number; cos: number;
  /** 图幅在真实经纬下的范围（挑要读的块） */
  real: BBox;
}
/** @param pxDeg 栅格全分辨率的像素纬度宽（度）：粗过地形格时样点格放大到盖得住一个像素 */
export function demGrid(w: World, pxDeg: number): DemGrid {
  const { bb, step, cols, rows } = gridGeom(w.meta);
  const ref = lonRefOf(w.meta), clon = ref ? ref.lon : 0, cos = ref ? ref.k : 1;
  const k = Math.max(1, Math.ceil(pxDeg / step - 1e-9));
  return { bb, step, cols, rows, k, sc: Math.ceil(cols / k), sr: Math.ceil(rows / k), sstep: step * k, clon, cos,
    real: { lonMin: clon + (bb.lonMin - clon) / cos, lonMax: clon + (bb.lonMax - clon) / cos, latMin: bb.latMin, latMax: bb.latMax } };
}

/** 挑概览层：样点格每个方向至少 minPx 个像素的最粗一层；全分辨率都不够就用全分辨率 */
export function pickLevel(g: GeoTiff, d: DemGrid, minPx: number): number {
  let best = 0;
  g.levels.forEach((L, i) => { if (levelGeo(g, L).dy <= d.sstep / minPx) best = i; });
  return best;
}
/** 一层里与图幅相交的块（块号） */
export function blocksIn(L: TiffImage, lg: LevelGeo, real: BBox): number[] {
  const x0 = Math.max(0, Math.floor((real.lonMin - lg.lon0) / lg.dx)), x1 = Math.min(L.W - 1, Math.floor((real.lonMax - lg.lon0) / lg.dx));
  const y0 = Math.max(0, Math.floor((lg.lat0 - real.latMax) / lg.dy)), y1 = Math.min(L.H - 1, Math.floor((lg.lat0 - real.latMin) / lg.dy));
  const out: number[] = [];
  if (x1 < x0 || y1 < y0) return out;
  for (let by = Math.floor(y0 / L.BH); by <= Math.floor(y1 / L.BH); by++) for (let bx = Math.floor(x0 / L.BW); bx <= Math.floor(x1 / L.BW); bx++) out.push(by * L.BX + bx);
  return out;
}

/* 一块里每列、每行落在哪个样点格与子格（出界＝−1） */
function blockMap(d: DemGrid, bw: number, bh: number, x0: number, y0: number, lg: LevelGeo, sub: number): { col: Int32Array; scx: Int32Array; row: Int32Array; scy: Int32Array } {
  const col = new Int32Array(bw).fill(-1), scx = new Int32Array(bw), row = new Int32Array(bh).fill(-1), scy = new Int32Array(bh);
  for (let x = 0; x < bw && x0 + x < lg.W; x++) {
    const lon = d.clon + (lg.lon0 + (x0 + x + 0.5) * lg.dx - d.clon) * d.cos, f = (lon - d.bb.lonMin) / d.sstep, c = Math.floor(f);
    if (c >= 0 && c < d.sc && lon < d.bb.lonMax) { col[x] = c; scx[x] = Math.min(sub - 1, Math.floor((f - c) * sub)); }
  }
  for (let y = 0; y < bh && y0 + y < lg.H; y++) {
    const lat = lg.lat0 - (y0 + y + 0.5) * lg.dy, f = (lat - d.bb.latMin) / d.sstep, r = Math.floor(f);
    if (r >= 0 && r < d.sr && lat < d.bb.latMax) { row[y] = r; scy[y] = Math.min(sub - 1, Math.floor((f - r) * sub)); }
  }
  return { col, scx, row, scy };
}

/** 一排像素各压住哪几格、压在每一格里的占自己几成（整个在一格里＝1）：第 i 个像素的是 at[i] 到 at[i + 1] 之间那几条。edge(i)＝它的左沿在第几格 */
function spans(n: number, cells: number, edge: (i: number) => number): { at: Int32Array; cell: Int32Array; part: Float64Array } {
  const at = new Int32Array(n + 1), cell: number[] = [], part: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = edge(i), q = edge(i + 1), lo = Math.min(p, q), hi = Math.max(p, q);
    for (let c = Math.max(0, Math.floor(lo)); c < hi && c < cells; c++) {
      const f = (Math.min(hi, c + 1) - Math.max(lo, c)) / (hi - lo);
      if (f > 1e-6) { cell.push(c); part.push(f); }   // 再小的是边对着边时的舍入误差
    }
    at[i + 1] = cell.length;
  }
  return { at, cell: Int32Array.from(cell), part: Float64Array.from(part) };
}

/** 高程的累加，都在样点格上。均值按像素压住的面积摊给各格；判海陆的个数与最高最低按像素中心归格。
    四块并发、先后不定，所以权重也用双精度：单精度的舍入随次序变，同一份文件两次导入会差一厘米 */
export interface DemAcc {
  d: DemGrid;
  /** 水体掩膜（子格，行主序、行自南起，宽 sc×DEM_SUB）；没给水体＝null */
  lake: Uint8Array | null;
  /** 子格的「湿」票（低于 0 或无数据 +1、不低于 0 −1，饱和在 Int16）：判海在子格上连通，窄海峡才连得上大洋；子格超上限＝null，退回按格 */
  wet: Int16Array | null;
  /** 像素数：全部、无数据、不高于 0 */
  n: Int32Array; nd: Int32Array; cN: Int32Array;
  /** 高于 0（P）、低于 0（N）、湖上（L）的样点按面积的和与面积；恰为 0 的只有面积（Z）。没给水体时湖上两份是空数组 */
  sP: Float64Array; wP: Float64Array; sN: Float64Array; wN: Float64Array; wZ: Float64Array; sL: Float64Array; wL: Float64Array;
  /** 不在湖上的样点的最低与最高（没有＝±Infinity），后两份只看高于 0 的 */
  loA: Float32Array; hiA: Float32Array; loP: Float32Array; hiP: Float32Array;
  /** 每个样点格一边几个像素（读的那一层） */
  px: number;
  /** 推河走水的细格：每个样点格分 m×m 块，m 随第一块定。lowW 为 null 时 low 是块里的最低点（Infinity＝没有样点）；
      像素不比块细一倍时最低点跟着像素落在哪里晃，光滑的坡上会走出一排假河，这时改取均值：low 是按面积的和、lowW 是面积 */
  m: number; low: Float64Array; lowW: Float64Array | null;
}
export function demAcc(d: DemGrid, lake: Uint8Array | null): DemAcc {
  const N = d.sc * d.sr, f = (v: number) => new Float32Array(N).fill(v), sum = (n = N) => new Float64Array(n), nL = lake ? N : 0;
  return { d, lake, wet: lakeMaskOk(d) ? new Int16Array(N * DEM_SUB * DEM_SUB) : null, n: new Int32Array(N), nd: new Int32Array(N), cN: new Int32Array(N),
    sP: sum(), wP: sum(), sN: sum(), wN: sum(), wZ: sum(), sL: sum(nL), wL: sum(nL), loA: f(Infinity), hiA: f(-Infinity), loP: f(Infinity), hiP: f(-Infinity), px: 0, m: 0, low: sum(0), lowW: null };
}
/** 累加一块：vals 行主序 bw×bh，块左上像素在这一层的 (x0, y0) */
export function demAdd(a: DemAcc, vals: Float64Array, bw: number, bh: number, x0: number, y0: number, lg: LevelGeo, nodata: number | null): void {
  const { d, lake, wet } = a, { sc, sr } = d, { col, scx, row, scy } = blockMap(d, bw, bh, x0, y0, lg, DEM_SUB), lw = sc * DEM_SUB;
  a.px = d.sstep / lg.dy;
  if (!a.m) {
    a.m = Math.max(1, Math.min(flowSplit(a.n.length), Math.floor(a.px)));
    const n = a.n.length * a.m * a.m, mean = a.px < 2 * a.m;
    a.low = new Float64Array(n).fill(mean ? 0 : Infinity); a.lowW = mean ? new Float64Array(n) : null;
  }
  const { m, low, lowW } = a, fine = blockMap(d, bw, bh, x0, y0, lg, m), fw = sc * m, nx = Math.min(bw, lg.W - x0), ny = Math.min(bh, lg.H - y0);
  /* 每格分 u 份时，像素各压住哪几份 */
  const lonAt = (i: number): number => (d.clon + (lg.lon0 + (x0 + i) * lg.dx - d.clon) * d.cos - d.bb.lonMin) / d.sstep, latAt = (i: number): number => (lg.lat0 - (y0 + i) * lg.dy - d.bb.latMin) / d.sstep;
  const cover = (u: number) => ({ X: spans(nx, sc * u, i => lonAt(i) * u), Y: spans(ny, sr * u, i => latAt(i) * u), w: sc * u });
  const cells = cover(1), subs = lowW && cover(m);
  const spread = ({ X, Y, w }: ReturnType<typeof cover>, x: number, y: number, v: number, sum: Float64Array | null, area: Float64Array): void => {
    for (let p = Y.at[y]; p < Y.at[y + 1]; p++) for (let q = X.at[x]; q < X.at[x + 1]; q++) {
      const j = Y.cell[p] * w + X.cell[q], f = Y.part[p] * X.part[q];
      area[j] += f;
      if (sum) sum[j] += v * f;
    }
  };
  for (let y = 0; y < ny; y++) {
    if (cells.Y.at[y] === cells.Y.at[y + 1]) continue;
    const r = row[y], lrow = (r * DEM_SUB + scy[y]) * lw, frow = (r * m + fine.scy[y]) * fw;
    for (let x = 0; x < nx; x++) {
      if (cells.X.at[x] === cells.X.at[x + 1]) continue;
      const c = col[x], own = r >= 0 && c >= 0, i = r * sc + c, v = vals[y * bw + x], li = lrow + c * DEM_SUB + scx[x];   // own＝中心落在图幅里
      if (own) a.n[i]++;
      if (!(v === v) || v === nodata || v > DEM_VALID_M || v < -DEM_VALID_M) { if (own) { a.nd[i]++; if (wet && wet[li] < 32767) wet[li]++; } continue; }
      if (own && lake && lake[li]) { spread(cells, x, y, v, a.sL, a.wL); continue; }
      /* 恰为 0 的不算陆：不少高程产品把海面写成 0，算成陆样点整片海就成了 0 m 的平原。它们也不给床面 */
      if (v > 0) spread(cells, x, y, v, a.sP, a.wP); else if (v < 0) spread(cells, x, y, v, a.sN, a.wN); else spread(cells, x, y, 0, null, a.wZ);
      if (subs) spread(subs, x, y, v, low, lowW!);
      if (!own) continue;
      if (v > 0) { if (v < a.loP[i]) a.loP[i] = v; if (v > a.hiP[i]) a.hiP[i] = v; if (wet && wet[li] > -32767) wet[li]--; }
      else { a.cN[i]++; if (wet && wet[li] < 32767) wet[li]++; }
      if (v < a.loA[i]) a.loA[i] = v;
      if (v > a.hiA[i]) a.hiA[i] = v;
      const fi = frow + c * m + fine.scx[x];
      if (!lowW && v < low[fi]) low[fi] = v;
    }
  }
}

/** 地类栅格的类码 → 生态的组（ESA WorldCover 与 Copernicus LC100 同一套码）；水、海、无数据＝−1 */
export const COVER_ECO: readonly Ecotype[] = ["forest", "grassland", "desert", "marsh", "none"];
export function coverGroup(v: number): number {
  if (v === 10 || (v >= 111 && v <= 126)) return 0;
  if (v === 20 || v === 30 || v === 100) return 1;
  if (v === 60) return 2;
  if (v === 90 || v === 95) return 3;
  if (v === 40 || v === 50 || v === 70) return 4;
  return -1;
}
/** 地类的累加：样点格上各组的像素数（[格][组]） */
export const coverAcc = (d: DemGrid): Uint32Array => new Uint32Array(d.sc * d.sr * COVER_ECO.length);
export function coverAdd(acc: Uint32Array, d: DemGrid, vals: Float64Array, bw: number, bh: number, x0: number, y0: number, lg: LevelGeo): void {
  const { col, row } = blockMap(d, bw, bh, x0, y0, lg, DEM_SUB), K = COVER_ECO.length;
  for (let y = 0; y < bh; y++) {
    const r = row[y];
    if (r < 0) continue;
    for (let x = 0; x < bw; x++) {
      const c = col[x];
      if (c < 0) continue;
      const k = coverGroup(vals[y * bw + x]);
      if (k >= 0) acc[(r * d.sc + c) * K + k]++;
    }
  }
}

/**
 * 水体掩膜：多边形（真实经纬）按样点格的子格画。战术图先把经度换到图上。
 * @returns 掩膜与是否撞了求交上限（撞了＝只画了一部分，调用方要告诉用户）；没有面＝null
 */
export function lakeMask(d: DemGrid, polys: [number, number][][][], caps: GeoCaps): { mask: Uint8Array; cut: boolean } | null {
  if (!polys.length) return null;
  const mp = d.cos === 1 ? polys : polys.map(p => p.map(ring => ring.map(([x, y]) => [d.clon + (x - d.clon) * d.cos, y] as [number, number])));
  const lw = d.sc * DEM_SUB, lh = d.sr * DEM_SUB, bb = { lonMin: d.bb.lonMin, latMin: d.bb.latMin, lonMax: d.bb.lonMin + lw * d.sstep / DEM_SUB, latMax: d.bb.latMin + lh * d.sstep / DEM_SUB };
  const cut = { hit: false }, m = rasterizeMask(mp, bb, d.sstep / DEM_SUB, { ...caps, cells: MASK_CAP }, cut);
  if (!m) return null;
  if (m.cols === lw && m.rows === lh) return { mask: m.mask, cut: cut.hit };
  const out = new Uint8Array(lw * lh);   // paintDims 的取整与 sc×SUB 差一行一列时按位置拷
  for (let r = 0; r < Math.min(lh, m.rows); r++) out.set(m.mask.subarray(r * m.cols, r * m.cols + Math.min(lw, m.cols)), r * lw);
  return { mask: out, cut: cut.hit };
}
/** 水体掩膜开不开得出来（子格数不超上限） */
export const lakeMaskOk = (d: DemGrid): boolean => d.sc * d.sr * DEM_SUB * DEM_SUB <= MASK_CAP;

/** 判地貌要的：每格高程均值（米，NaN＝没有）、格宽（公里；kmx 逐行）、不参与比较的格（水面），以及格里最低与最高的像素（米）和每格一边几个像素——没有就只看各格的均值 */
export interface ReliefIn { cols: number; rows: number; z: Float32Array; kmy: number; kmx(r: number): number; skip(i: number): boolean; lo?: Float32Array; hi?: Float32Array; px?: number }
/** 邻域一公里见方；格窄过 FINE_KM 时照邻域里陡坡占几成分平原，再粗坡度就被格子抹平了，改看高差 */
const WIN_KM = 1, FINE_KM = 0.25, STEEP = 0.08, STEEP_KM = 0.1, STEEP_EXP = -0.45;
/** 格宽在 NEAR_KM 这两头之间：照一公里邻域分，高差按格里最高、最低的像素算——均值把山尖与谷底抹平，单看一格又太窄，两样都漏认山地。
    每格不到 NEAR_MIN_PX 个像素时最高、最低就是均值，不走这条 */
const NEAR_KM = [0.12, 0.55] as const, NEAR_MIN_PX = 2;
/** 丘陵、山地、高山深谷的高差门槛（米，窗宽 1 公里时）与随窗宽涨的指数：窗越宽，同样的地面高差越大 */
const HILL_M = 53, HILL_EXP = 0.5, MOUNT_M = 140, GORGE_M = 400, MOUNT_EXP = 0.4;
/** 格内高差随像素变密而变大：折回每格 REL_PX 个像素时的数。像素不到 REL_MIN_PX 个的格不认 */
const REL_PX = 5, REL_GAIN = 0.2, REL_MIN_PX = 4;
/** 高山：山地里高过前一个数（米），或高过后一个数又是深谷 */
const ALPINE_M = 3500, ALPINE_GORGE_M = 2500;
/**
 * 地貌按当地的起伏分，不看绝对高度：高原上的平地是平原，低处的陡坡是山。
 * @returns 给格号，回这一格的地貌
 */
export function landformer(g: ReliefIn): (i: number) => Landform {
  const { cols, rows, z, kmy, lo: zlo, hi: zhi } = g, px = zlo && zhi ? g.px ?? 0 : 0;
  const near = kmy > NEAR_KM[0] && kmy <= NEAR_KM[1] && px >= NEAR_MIN_PX, fine = near || kmy <= FINE_KM, own = !fine && px >= REL_MIN_PX;
  const h = own ? 0 : Math.max(1, Math.round((WIN_KM / kmy - 1) / 2)), win = own ? kmy : fine ? (2 * h + 1) * kmy : kmy;
  const hill = HILL_M * win ** HILL_EXP, mount = MOUNT_M * win ** MOUNT_EXP, gorge = GORGE_M * win ** MOUNT_EXP, cut = STEEP * Math.max(1, kmy / STEEP_KM) ** STEEP_EXP, fix = own ? 1 + REL_GAIN * Math.log(px / REL_PX) : 1;
  const at = (j: number, i: number): number => !g.skip(j) && z[j] === z[j] ? z[j] : z[i];
  const steep = new Uint8Array(fine ? cols * rows : 0);   // 0 没算过、1 缓、2 陡
  const isSteep = (i: number): boolean => {
    if (!steep[i]) {
      const r = (i / cols) | 0, c = i - r * cols, d = r > 0 ? i - cols : i, u = r < rows - 1 ? i + cols : i, w = c > 0 ? i - 1 : i, e = c < cols - 1 ? i + 1 : i;
      steep[i] = Math.hypot((at(u, i) - at(d, i)) / ((u - d || cols) / cols * kmy), (at(e, i) - at(w, i)) / ((e - w || 1) * g.kmx(r))) / 1000 >= cut ? 2 : 1;
    }
    return steep[i] === 2;
  };
  return i => {
    let R = 0, gentle: boolean;
    if (own) { R = (zhi![i] - zlo![i]) / fix; gentle = R < hill; }
    else {
      const r0 = (i / cols) | 0, c0 = i - r0 * cols;
      let lo = Infinity, hi = -Infinity, n = 0, s = 0;
      for (let r = Math.max(0, r0 - h); r <= Math.min(rows - 1, r0 + h); r++) for (let c = Math.max(0, c0 - h); c <= Math.min(cols - 1, c0 + h); c++) {
        const j = r * cols + c;
        if (g.skip(j) || !(z[j] === z[j])) continue;
        lo = Math.min(lo, near ? zlo![j] : z[j]); hi = Math.max(hi, near ? zhi![j] : z[j]);
        n++;
        if (fine && isSteep(j)) s++;
      }
      R = n ? hi - lo : 0;
      gentle = fine ? s * 2 <= n : R < hill;
    }
    return gentle ? "plain" : R < mount ? "hill" : z[i] >= ALPINE_M || (z[i] >= ALPINE_GORGE_M && R >= gorge) ? "alpine" : "mountain";
  };
}

export interface DemStats { cells: number; sea: number; lake: number; lakesSurface: number; lakesBed: number; filled: number; noBedSea: number; rivers: number }

/**
 * 收尾：判海（多半样点不高于 0 或无数据、且在子格上连到有数据那一片的边上的格）、湖（水体掩膜过半的格，与不连大洋又深过 DEM_DRY_MIN_M 的低洼，四邻连通成片）、陆的高程与地貌地类。
 * 栅格没盖到的格不自己定海陆：海从有数据那一片的边上灌起，它们最后随最近的有数据格是海是湖是陆。湖上量的是水面的湖把湖面钉上（湖岸八邻比它低的抬到它、最低那格恰为它），湖样点存 NaN。
 * @param rivers 按地势推多少条河（写进 w.edges，就是普通的河）
 * @returns 打包好的世界（在 w 上挂 terrainSnap，原地改 w）与统计
 */
export function demFinish(w: World, a: DemAcc, cover: Uint32Array | null, rivers: DemRivers): DemStats {
  const d = a.d, { sc, sr } = d, N = sc * sr, half = DEM_SUB * DEM_SUB / 2;
  /* 不在湖上的样点的均值，没有＝NaN */
  const mean = (i: number): number => (a.sP[i] + a.sN[i]) / (a.wP[i] + a.wN[i] + a.wZ[i]);
  const lakeN = new Uint8Array(N);
  if (a.lake) {
    const lw = sc * DEM_SUB;
    for (let r = 0; r < sr; r++) for (let c = 0; c < sc; c++) {
      let s = 0;
      for (let y = 0; y < DEM_SUB; y++) for (let x = 0; x < DEM_SUB; x++) s += a.lake[(r * DEM_SUB + y) * lw + c * DEM_SUB + x];
      lakeN[r * sc + c] = s;
    }
  }
  const SEA = 1, LAKE = 2, LAND = 3, kind = new Uint8Array(N), q: number[] = [];
  const n4 = (i: number, fn: (j: number) => void): void => {
    const r = (i / sc) | 0, c = i - r * sc;
    if (c > 0) fn(i - 1); if (c < sc - 1) fn(i + 1); if (r > 0) fn(i - sc); if (r < sr - 1) fn(i + sc);
  };
  const n8 = (i: number, fn: (j: number) => void): void => {
    const r = (i / sc) | 0, c = i - r * sc;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if ((dr || dc) && rr >= 0 && cc >= 0 && rr < sr && cc < sc) fn(rr * sc + cc);
    }
  };
  /* 栅格没盖到的格（out）：一个像素都没有的，与连着图边、又看得出不是海的无数据 */
  const out = new Uint8Array(N), rim = (i: number): boolean => { let e = i < sc || i >= N - sc || i % sc === 0 || i % sc === sc - 1; if (!e) n4(i, j => { if (out[j]) e = true; }); return e; };
  for (let i = 0; i < N; i++) if (!a.n[i]) out[i] = 1;
  const isVoid = (i: number): boolean => a.n[i] > 0 && a.nd[i] * 2 > a.n[i], met = new Uint8Array(N), gaps: number[][] = [];
  for (let s0 = 0; s0 < N; s0++) {
    if (met[s0] || !isVoid(s0)) continue;
    const comp = [s0], low: number[] = [];
    let open = false;
    met[s0] = 1;
    for (let k = 0; k < comp.length; k++) {
      if (rim(comp[k])) open = true;
      n4(comp[k], j => { if (isVoid(j)) { if (!met[j]) { met[j] = 1; comp.push(j); } } else if (a.n[j]) low.push(a.loA[j]); });
    }
    low.sort((x, y) => x - y);
    if (open && low.length && low[Math.floor(low.length * VOID_RIM_Q)] > VOID_COAST_M) gaps.push(comp);
  }
  for (const g of gaps) for (const i of g) out[i] = 1;
  /* 海：从有数据那一片的边上（图幅边，或挨着没盖到的格）的候选格起四邻灌 */
  const cand = (i: number): boolean => !out[i] && (a.nd[i] + a.cN[i]) * 2 > a.n[i] && lakeN[i] < half;
  if (!a.wet) for (let i = 0; i < N; i++) if (cand(i) && rim(i)) { kind[i] = SEA; q.push(i); }
  if (!a.wet) for (let k = 0; k < q.length; k++) n4(q[k], j => { if (!kind[j] && cand(j)) { kind[j] = SEA; q.push(j); } });
  else {   // 在子格上灌：子格没有样点就随它所在的格；被灌到的子格所在的候选格是海
    const lw = sc * DEM_SUB, lh = sr * DEM_SUB, wet = a.wet, lake = a.lake, flood = new Uint8Array(lw * lh), sq: number[] = [];
    const ok = (j: number): boolean => {
      if (flood[j] || (lake && lake[j])) return false;
      const v = wet[j];
      return v ? v > 0 : cand(((j / lw / DEM_SUB) | 0) * sc + (((j % lw) / DEM_SUB) | 0));
    };
    const seed = (j: number): void => { if (ok(j)) { flood[j] = 1; sq.push(j); } };
    for (let x = 0; x < lw; x++) { seed(x); seed((lh - 1) * lw + x); }
    for (let y = 0; y < lh; y++) { seed(y * lw); seed(y * lw + lw - 1); }
    for (let i = 0; i < N; i++) if (out[i]) n4(i, j => {   // 没盖到的格挨着的那一排子格
      if (out[j]) return;
      const r = (j / sc) | 0, c = j - r * sc, y0 = r * DEM_SUB, x0 = c * DEM_SUB, d = j - i;
      for (let t = 0; t < DEM_SUB; t++) seed(d === 1 ? (y0 + t) * lw + x0 : d === -1 ? (y0 + t) * lw + x0 + DEM_SUB - 1 : (d > 0 ? y0 : y0 + DEM_SUB - 1) * lw + x0 + t);
    });
    for (let k = 0; k < sq.length; k++) {
      const j = sq[k], y = (j / lw) | 0, x = j - y * lw;
      if (x > 0) seed(j - 1); if (x < lw - 1) seed(j + 1); if (y > 0) seed(j - lw); if (y < lh - 1) seed(j + lw);
    }
    for (let k = 0; k < sq.length; k++) {
      const j = sq[k], i = ((j / lw / DEM_SUB) | 0) * sc + (((j % lw) / DEM_SUB) | 0);
      if (!kind[i] && cand(i)) kind[i] = SEA;
    }
  }
  for (let i = 0; i < N; i++) if (!kind[i] && lakeN[i] >= half) kind[i] = LAKE;
  /* 不连大洋的低洼（四邻连通的候选格）最深处低于 DEM_DRY_MIN_M 的当水体：存湖底，湖面由读端按岸定 */
  const inland = new Uint8Array(N);
  for (let s0 = 0; s0 < N; s0++) {
    if (kind[s0] || !cand(s0) || inland[s0]) continue;
    const comp = [s0];
    inland[s0] = 2;
    let lo = Infinity;
    for (let k = 0; k < comp.length; k++) {
      const i = comp[k];
      if (a.wN[i]) lo = Math.min(lo, a.sN[i] / (a.wN[i] + a.wZ[i]));
      n4(i, j => { if (!kind[j] && !inland[j] && cand(j)) { inland[j] = 2; comp.push(j); } });
    }
    if (lo < DEM_DRY_MIN_M) for (const i of comp) { kind[i] = LAKE; inland[i] = 1; }
  }
  /* 没盖到的格随最近的有数据格；src＝每格的数取自哪一格 */
  const src = Int32Array.from({ length: N }, (_, i) => i), fill = (i: number): boolean => !!out[i] && !kind[i];   // 水体掩膜盖得到的已经是湖
  q.length = 0;
  for (let i = 0; i < N; i++) if (!kind[i] && !out[i]) kind[i] = LAND;
  for (let i = 0; i < N; i++) if (kind[i]) { let e = false; n4(i, j => { if (fill(j)) e = true; }); if (e) q.push(i); }
  for (let k = 0; k < q.length; k++) { const i = q[k]; n4(i, j => { if (fill(j)) { kind[j] = kind[i]; src[j] = src[i]; q.push(j); } }); }
  for (let i = 0; i < N; i++) if (!kind[i]) kind[i] = LAND;   // 整幅没有一格有数据
  /* 陆：高程与起伏；挨着海的格只算 ≥0 的样点（海里的样点不拉低海岸） */
  const hm = new Float32Array(N).fill(NaN), lo = new Float32Array(N), hi = new Float32Array(N), lf: Landform[] = new Array(N), eco: Ecotype[] = new Array(N);
  let noBedSea = 0, filled = 0;
  for (let i = 0; i < N; i++) {
    if (src[i] !== i) { filled++; continue; }
    if (kind[i] === SEA) { if (a.wN[i]) hm[i] = a.sN[i] / a.wN[i]; else noBedSea++; continue; }
    if (kind[i] === LAKE || a.loA[i] === Infinity) continue;
    let coast = false;
    n8(i, j => { if (kind[j] === SEA) coast = true; });
    const useP = coast && a.loP[i] < Infinity;
    hm[i] = useP ? a.sP[i] / a.wP[i] : mean(i); lo[i] = useP ? a.loP[i] : a.loA[i]; hi[i] = useP ? a.hiP[i] : a.hiA[i];
    let e: Ecotype = "none";
    if (cover) { let best = 0; for (let k = 0; k < COVER_ECO.length; k++) { const v = cover[i * COVER_ECO.length + k]; if (v > best) { best = v; e = COVER_ECO[k]; } } }
    eco[i] = e;
  }
  const kmy = d.sstep * kmPerDeg(w.meta), formOf = landformer({ cols: sc, rows: sr, z: hm, kmy, kmx: r => kmy * lonCos(w.meta, d.bb.latMin + (r + 0.5) * d.sstep), skip: i => kind[i] !== LAND, lo, hi, px: a.px });
  /* 没有数据的陆格（四面有数据的空洞）：从最近的有数据陆格补高程、地貌与地类 */
  q.length = 0;
  for (let i = 0; i < N; i++) if (kind[i] === LAND && hm[i] === hm[i]) { lf[i] = formOf(i); q.push(i); }
  for (let k = 0; k < q.length; k++) { const i = q[k]; n4(i, j => { if (kind[j] === LAND && src[j] === j && !(hm[j] === hm[j])) { hm[j] = hm[i]; lf[j] = lf[i]; eco[j] = eco[i]; filled++; q.push(j); } }); }
  for (let i = 0; i < N; i++) if (kind[i] === LAND && src[i] === i && !(hm[i] === hm[i])) { hm[i] = 0; lf[i] = "plain"; eco[i] = "none"; filled++; }   // 整幅没有一个陆样点
  for (let i = 0; i < N; i++) if (src[i] !== i) { const s = src[i]; hm[i] = hm[s]; lf[i] = lf[s]; eco[i] = eco[s]; }
  /* 湖：成片判湖上量的是水面还是湖底 */
  const lakes = labelBodies(Uint8Array.from(kind, k => (k === LAKE ? 1 : 0)), sc, sr), comps = Array.from(lakes.edge, (): number[] => []);
  for (let i = 0; i < N; i++) if (lakes.lab[i] >= 0) comps[lakes.lab[i]].push(i);
  let lakesSurface = 0, lakesBed = 0, lakeCells = 0;
  for (const comp of comps) {
    lakeCells += comp.length;
    const means: number[] = [];
    for (const i of comp) if (src[i] === i && a.wL[i]) means.push(a.sL[i] / a.wL[i]);
    means.sort((x, y) => x - y);
    const med = means[means.length >> 1];
    let near = 0;
    for (const v of means) if (Math.abs(v - med) <= LAKE_FLAT_M) near++;
    const flat = means.length > 0 && near >= LAKE_FLAT_SHARE * means.length;
    /* 湖面钉在 lv：湖岸八邻比它低的抬到它，最低那格恰为它——读端按岸上最低那格定湖面 */
    const pin = (lv: number): void => {
      let low = -1;
      for (const i of comp) n8(i, j => {
        if (kind[j] !== LAND) return;
        if (hm[j] < lv) hm[j] = lv;
        if (low < 0 || hm[j] < hm[low]) low = j;
      });
      if (low >= 0) hm[low] = lv;
    };
    if (!flat) {   // 湖底数据（或湖上没有样点）：床面照存，湖面由读端按岸定
      let inl = false;
      for (const j of comp) {
        const i = src[j];
        hm[j] = a.wL[i] ? a.sL[i] / a.wL[i] : inland[i] === 1 ? mean(i) : NaN;
        if (inland[i] === 1) inl = true;
      }
      if (inl) {   // 推定的内陆水体：岸格混着水里的深样点，湖面改取岸格里不低于 0 的样点的均值、再取低分位（这类盆地都低于海面）
        const rim: number[] = [];
        for (const i of comp) n8(i, j => { if (kind[j] === LAND) rim.push(a.wP[j] ? a.sP[j] / a.wP[j] : hm[j]); });
        rim.sort((x, y) => x - y);
        if (rim.length) pin(rim[Math.floor(rim.length * INLAND_RIM_Q)]);
      }
      lakesBed++;
      continue;
    }
    lakesSurface++;
    pin(med);
  }
  /* 类别：海与湖各占一个水类，陆按「地貌/生态」 */
  const names: string[] = ["water", "water"], idx = new Map<string, number>(), clsS = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    if (kind[i] === SEA) { clsS[i] = 0; continue; }
    if (kind[i] === LAKE) { clsS[i] = 1; continue; }
    const t = eco[i] === "none" ? lf[i] : `${lf[i]}/${eco[i]}`;
    let k = idx.get(t);
    if (k === undefined) { k = names.length; idx.set(t, k); names.push(t); }
    clsS[i] = k;
  }
  const { cols, rows, k } = d, cls = new Uint16Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cls[r * cols + c] = clsS[Math.floor(r / k) * sc + Math.floor(c / k)];
  w.terrainSnap = { ...packSnap(d.bb, d.step, cols, rows, names, 0, cls, d.sstep, sc, sr, hm, DEM_Q[w.meta.mapKind === "tactical" ? "tactical" : "strategic"]), v: 4, src: "import" };
  let sea = 0;
  for (let i = 0; i < N; i++) if (kind[i] === SEA) sea++;
  const share = DEM_RIVERS[rivers], r5 = (v: number): number => Math.round(v * 1e5) / 1e5;
  if (share) {   // 没有样点的细格看所在格补上的高程，海岸格里的海不算
    const m = Math.max(1, a.m), cols = sc * m, rows = sr * m, h = d.sstep / m, z = new Float32Array(cols * rows), wet = new Uint8Array(cols * rows);
    for (let j = 0; j < z.length; j++) {
      const r = (j / cols) | 0, i = Math.floor(r / m) * sc + Math.floor((j - r * cols) / m), v = a.lowW ? a.low[j] / a.lowW[j] : a.low[j];
      wet[j] = kind[i] === SEA ? 1 : kind[i] === LAKE ? 2 : 0;
      z[j] = wet[j] ? 0 : v < Infinity && !(v < 0 && hm[i] > 0) ? v : hm[i];
    }
    for (const v of demRivers({ cols, rows, z, wet, kmy: kmy / m, kmx: r => kmy / m * lonCos(w.meta, d.bb.latMin + (r + 0.5) * h), px: a.px / m }, share))
      w.edges.push({ type: "river", pts: v.W.map((_, i): [number, number] => [r5(d.bb.lonMin + (v.P[2 * i] + 0.5) * h), r5(d.bb.latMin + (v.P[2 * i + 1] + 0.5) * h)]), widthM: Math.max(...v.W), ws: v.W });
  }
  return { cells: N, sea, lake: lakeCells, lakesSurface, lakesBed, filled, noBedSea, rivers: share ? w.edges.length : 0 };
}
