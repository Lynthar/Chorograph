/* 战术图生成（v0.14 createTacticalFromEvent 的纯内核）：以战役年份为准，把"当年在场"的
   地点/连线/布景/派系/地形涂改按战场 bbox 烘焙进一张新战术世界——
   - owners 归属沿革 → 当年归属（faction），owners 键剥离；
   - since/until 一律剥离（战术图内时间轴是"日"，年语义不再适用）；
   - 地形涂改带原块尺寸继承（step，战略=1°粗块）作为战术图初稿底子；
   - 事件点不带入（战役本身即这张图）；units 空（落地后用部队工具编辑）。
   纯函数：不 prompt、不入库、不改 ev；库链接与打开、日期戳(today)由外壳完成。

   ⚠ **战术图恒为平面世界**（2026-08-13 尺度定形批，用户拍板「战术图取消球形星球设置」）：
   战场尺度上曲率毫无意义，平面把三处别扭一次抹平——格子成真正的 100m 正方（球面版东西向
   ×cosφ）、直径上限与纬度无关、距离账走直角。既有球面战术档照旧能开（运行时兼容路径不删），
   只是出生点不再产出球面。边长范围见 TAC_DIA_KM。 */
import { frameLonRef, kmPerDeg, lonCos, lonRefOf } from "./geo.ts";
import { segIntersectsRect } from "./geometry.ts";
import { climateAt } from "./climzone.ts";
import { autoGridN, buildGridCells, gridGeom, stampRect, type Grid } from "./grid.ts";
import { ERODE_STAMP, terrainProps } from "./constants.ts";
import { baseElev, bedDepth, buildSurface, elevUnitM, landformRel, type ElevField, type FieldGeom, type Surface } from "./elev.ts";
import { bodyAt, bodyCores, seaOf, waterMask, waterName, waterTopo } from "./waters.ts";
import { COAST_MAX_M, MARSH_MAX_M, gen2Macro, gen2Params, isGen2, treeOf, uplandOf, type Gen2MesoField } from "./gen2.ts";
import { packSnap, snapField, SNAP_H_CELLS, type SnapField } from "./snap.ts";
import { routeLines, vnoise } from "./rivroute.ts";
import { activeAt, ownerAt, paintLayersAt } from "./time.ts";
import { FIT_PAD, paintStep, resamplePaintRuns, smoothPaintRuns } from "./territory.ts";
import { fitMask, inMask, splineW } from "./maskfit.ts";
import { calOf, fmtYear, yearSpanT } from "./calendar.ts";
import { erodeMode, upscaleOf, type ErodeInput, type ErodeMode } from "./erode.ts";
import { nestWindow, tileAcrit } from "./tiles.ts";
import type { NestSrc } from "./nested.ts";
import { reliefSeedOf } from "./relief.ts";
import { MARCH_STAMP } from "./units.ts";
import type { BaseOverrides, BBox, CalendarCfg, Edge, GenStyle, HeightOverride, Meta, PaintLayer, TerrainMode, TerrainOverride, TerrainSnap, Timed, TplKind, WaterMark, World, WorldNode } from "./types.ts";

const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));

/** 战场边长（km）的范围；空白、导入与从母图生成共用此一处。边长过约 160 km 列数封顶（SCALE_PROFILES.tactical），
    格边随边长放粗；真实经纬的图幅越大，平面图南北两端的东西向距离偏得越多，上限是这两样的折中。 */
export const TAC_DIA_KM: readonly [number, number] = [20, 1000];
export const tacDiaClamp = (d: number): number => Math.max(TAC_DIA_KM[0], Math.min(TAC_DIA_KM[1], d || 60));
/** 生成战术图的直径框上的说明（检查器与事件表单两处同文） */
export const TAC_DIA_TIP = `战场直径 km——生成范围（默认 60，${TAC_DIA_KM[0]}~${TAC_DIA_KM[1]}）。约 160 km 以内格边 100 m，再大格边随边长放粗`;
/** 生成战术图带什么、不带什么（两处入口同文；与 createTacticalWorld 的取舍一致） */
export const TAC_CARRY_TIP = "带过去：当年的地形、地点、标注、连线、派系与布景。不带：部队、事件点、作战线与显示设置";
/** 刚生成的这张战术图实际带过来了什么：数得出来的给数，一个都没有的不提 */
export function tacCarried(w: World): string {
  const notes = w.nodes.filter(n => n.type === "label").length;
  return ["当年的地形", ...([[w.nodes.length - notes, "个地点"], [notes, "条标注"], [w.edges.length, "条连线"], [w.factions.length, "个派系"], [w.decor.length, "处布景"]] as const)
    .filter(([n]) => n).map(([n, t]) => `${n} ${t}`)].join("、");
}
/** 战场模板只给到这个边长（km）：模板按会战尺度定形，生成耗时与河的条数随边长涨得快（140 km 十秒上下、300 km 二十多秒七百条河） */
export const TPL_DIA_MAX_KM = 140;
/** 战术平面世界的缺省每度里程（地球级密度＝真史战役坐标读感与文档一致） */
export const TAC_KM_PER_DEG = 111.19;
/** 快照物化的章数上限：战略母图（格边 ≥3.7km）远够不到；细格母图 k×k 粗采后 ≤2 万条（~1MB 档内） */
export const BAKE_CAP = 20_000;

/* 2026-08-13 平面化：旧的 `tacDiaDeg`（直径 km → 经纬跨度，球面按 cosφ 拉宽经跨）已删——
   战场恒平面后跨度就是 `dia / kmPerDeg` 一行，两个出生点各自写明；既有球面战术档的 bbox
   早已烘死在存档里，运行时不需要它。 */

/* ── 直接新建战术战场（2026-07 特化柱B）：真史战役没有母图可烘——此前只能写脚本手搓 JSON。
   与烘焙共用直径钳与 meta 构造，只是内容全空（parent 亦无）。给校验喂的档形必须完整
   （空数组齐备，同 blankWorld 与 sampleWorld 之规）——meta-only 字面量会被导入校验拦死。 ── */
export interface BlankTacSpec {
  名称?: string;
  kmPerDeg?: number | null;      // 缺省 111.19（创建面板不再问星球参数;手编存档可覆写）
  lon: number; lat: number;      // 战场中心（文档锚,照战役考据抄;平面世界坐标自此起算）
  diaKm: number;                 // 战场直径 km＝方图边长（钳进 TAC_DIA_KM）
  battleYear: number;            // 战役年份（时间轴锚在这一年的日戳区间）
  calendar?: CalendarCfg;        // 缺省不落盘（=custom SE 12×30）；真史战役用 {kind:"earth"}
  terrain?: TerrainMode;
  genSeed?: number; genStyle?: GenStyle;
  relief?: number;
  contourM?: number;             // 最细等高距 米（战场常用 10~100；缺省不落盘=10m）
  vault?: string;
  period?: "modern";             // 时代：现代解锁雷达等近现代账目；缺省不落盘＝古代
  lonRef?: boolean;              // 经度换算：按图幅中心纬度记经度压缩（meta.lonRef），读数与键入走真实经度；缺省不记
  tpl?: TplKind; tplSeed?: number;   // 战场模板与种子：给了就是模板图（terrain＝snapshot），底稿由 core/battlefield 另行生成后挂上；边长过 TPL_DIA_MAX_KM 时不认，按 terrain 建
}

/** 战术图的图幅到南北纬多少度为止：再往极点，经度一度没有多宽，平面坐标撑不住 */
export const TAC_LAT_MAX = 85;
/** 新建一张空白战术战场（恒平面）。today=YYYY-MM-DD（外部传入以保持纯函数，同 blankWorld） */
export function blankTacticalWorld(s: BlankTacSpec, today: string): World {
  const d = tacDiaClamp(s.diaKm);
  const lat = Math.max(-TAC_LAT_MAX, Math.min(TAC_LAT_MAX, s.lat));
  const kmdeg = +(s.kmPerDeg as number) > 0 ? +(s.kmPerDeg as number) : TAC_KM_PER_DEG;
  const span = d / kmdeg;
  const bbox = {
    lonMin: +(s.lon - span / 2).toFixed(4), lonMax: +(s.lon + span / 2).toFixed(4),
    latMin: +Math.max(-TAC_LAT_MAX, lat - span / 2).toFixed(4), latMax: +Math.min(TAC_LAT_MAX, lat + span / 2).toFixed(4)
  };
  const cs = calOf(s.calendar);
  const meta: Meta = {
    名称: s.名称 || "新战场",
    说明: `战术战场（${fmtYear(cs, s.battleYear)}，边长≈${d}km）：时间轴细化到日与时。`,
    mapKind: "tactical", worldModel: "flat", kmPerDeg: kmdeg,
    terrain: s.terrain || "plain", battleYear: s.battleYear,
    tacSpan: yearSpanT(cs, s.battleYear),
    view: { lon0: s.lon, lat0: lat, degPerPx0: (bbox.lonMax - bbox.lonMin) / 900 },
    bbox, 版本: "0.6", 更新: today
  };
  if (s.calendar) meta.calendar = s.calendar;             // 历法创建时定死（改 kind 会重释一切已存日戳）
  if (s.tpl && d <= TPL_DIA_MAX_KM) { meta.terrain = "snapshot"; meta.tpl = s.tpl; meta.tplSeed = meta.reliefSeed = Math.max(1, Math.floor(+(s.tplSeed as number)) || 1); }
  else if (s.terrain === "auto") { meta.genSeed = s.genSeed; meta.genStyle = s.genStyle; }
  else if (s.genSeed) meta.reliefSeed = s.genSeed;   // 同 blankWorld
  /* 起伏缺省 0.6：新战场没有起伏＝类型与手雕高程都渲成光滑圆包（2026-08-08 实证——侵蚀与
     微地形全系于此系数；三张示例战术图均取 0.7 同档）。显式给 0 仍尊重＝有意全平,不落盘 */
  const relief = s.relief ?? 0.6;
  if (relief > 0) meta.relief = relief;
  if (s.contourM != null && s.contourM > 0) meta.contourM = s.contourM;
  if (s.vault) meta.vault = s.vault;
  if (s.period === "modern") meta.period = "modern";
  if (s.lonRef) meta.lonRef = frameLonRef(bbox);
  meta.gridN = autoGridN(meta);   // 尺度身份盖章（创建时定形）：此后法则常数演进不动旧图
  meta.erodeVer = ERODE_STAMP;    // 侵蚀的版本章（同 blankWorld）
  meta.marchVer = MARCH_STAMP;    // 行程账的版本章（同上）
  meta.erode = "base";            // 同 blankWorld：新图出生即手动档
  return { meta, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] };
}

/** 经度换算在这张图上能不能改：true / false＝锁在开 / 关，null＝随用户。
    导入的高程与从母图生成的战术图，几何出生时就定了压没压过，改了读数就错；战略图与球面战场本来就是真实经度 */
export function lonRefLock(w: World): boolean | null {
  const m = w.meta, on = !!lonRefOf(m);
  if (m.mapKind !== "tactical" || m.worldModel !== "flat") return false;
  if (m.parent) return on;
  return on && w.terrainSnap?.src === "import" ? true : null;
}

export interface TacBakeOpts {
  parentMapId?: string | null;   // 双向链接：meta.parent.map（外壳传当前图 id）
  yearNow?: number;              // 事件无 year 时的年份兜底
  today?: string;               // 更新戳 YYYY-MM-DD（外壳传，保持纯函数）
  erode?: ErodeMode;             // 子图的侵蚀计算档（作者生成时选）；缺省＝母图的档——母图上还没侵蚀的涂改不该在子图上被侵蚀
  meso?: Gen2MesoField;          // v2 母图屏上那份中尺度场：物化地类时取它重判过的地类（不给＝宏观那份，与母图屏上对不上）
  snap?: SnapSource | null;      // v2 母图：给了就出母图快照（子图 terrain＝snapshot），不再物化地貌章
}

/**
 * 母图快照的来源，外壳在生成那一刻交进来（都出自母图当时屏上那一份）。
 * - field：战场范围（至少外扩一格母图格）按固定倍率做的嵌套解，母图经纬网上，抽象高程单位；还没收进底图的涂改已经合在里面（同屏上的块）
 * - grid：母图屏上的网格（带中尺度场，地类含作者的涂改）；wsurf：与它成对的水面
 */
export interface SnapSource { field: ElevField; grid: Grid; wsurf: Float32Array }

/* 取样扭曲 [幅度, 波长, 种子]，单位是母图的格。母图一格只有一个水陆标志、一种生态，照原样取，子图上的边界压在半格线上成直线：
   岸线取温和的四档，地类边界细档给足。高程与岸线同取一份（warpS，以战场中心为零点，战役所在的那一点不挪）——
   谷跟着弯，母图河网节点之间的直骨架不照样露在子图上，岸边的地面也对得上岸线 */
const SNAP_SHORE_WARP = [[0.3, 3, 11], [0.15, 1.2, 12], [0.072, 0.5, 13], [0.036, 0.2, 14]] as const;
const SNAP_CLASS_WARP = [[0.5, 3, 31], [0.35, 1.2, 32], [0.25, 0.5, 33], [0.18, 0.2, 34], [0.12, 0.08, 35]] as const;
/** 水体的芯：没扭曲的位置上陆占比不到它。水＝从芯沿四邻穿过岸值为负的格能到的那些（扭曲甩出去的零星水斑不算） */
const SNAP_CORE_LAND = 0.25;

const catmull = (p0: number, p1: number, p2: number, p3: number, t: number): number =>
  0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);
/** 场在 (lon, lat) 处的双三次取样；出界沿用边缘的格 */
function bicubic(d: Float32Array, g: FieldGeom, lon: number, lat: number): number {
  const at = (c: number, r: number): number => d[(r < 0 ? 0 : r >= g.rows ? g.rows - 1 : r) * g.cols + (c < 0 ? 0 : c >= g.cols ? g.cols - 1 : c)];
  const gx = (lon - g.bb.lonMin) / g.step - 0.5, gy = (lat - g.bb.latMin) / g.step - 0.5, x = Math.floor(gx), y = Math.floor(gy), tx = gx - x, ty = gy - y;
  const row = (r: number): number => catmull(at(x - 1, r), at(x, r), at(x + 1, r), at(x + 2, r), tx);
  return catmull(row(y - 1), row(y), row(y + 1), row(y + 2), ty);
}
/** 快照图没涂改时屏上的那一面（米）：陆格是快照的基底，水格是水面 */
function snapFace(meta: Meta, sf: SnapField): { grid: Grid; wat: Uint8Array; z: Float32Array } {
  const grid = buildGridCells(meta, [], 0, undefined, sf), ws = buildSurface(meta, [], grid, 0).wsurf, wat = waterMask(grid), U = elevUnitM(meta);
  return { grid, wat, z: sf.m.map((m, i) => (wat[i] ? ws[i] * U : m)) };
}

/**
 * 从母图一处出母图快照。高程是嵌套解的双三次重采（水域上的样点存水面）；水陆照母图画面的岸值、取样加扭曲再按连通过滤；
 * 地貌按细地形的高程与母图的起伏重判（作者用地貌笔换过的格照涂上去的那一种），生态取母图那一带权重最大的。
 * @param m 母图的 meta（v2）
 * @param meta 子图的 meta（网格已盖章）
 * @param invLon 子图平面经度 → 母图经度；fwdLon 是它的逆
 * @returns snap＝快照；shift＝母图上一点（子图坐标）在这份扭曲过的底稿上落在哪（子图坐标）——带过来的河先经它挪到位再重走；
 *   at＝子图上一点取的是母图格坐标的哪里（shift 的逆）：疆域照它取，边界才跟着岸线一起扭
 */
function bakeSnap(m: Meta, S: SnapSource, meta: Meta, invLon: (lon: number) => number, fwdLon: (lon: number) => number): { snap: TerrainSnap; shift: (lon: number, lat: number) => [number, number]; at: (lon: number, lat: number) => [number, number] } {
  const P = S.grid, F = S.field, pw = waterMask(P), U = elevUnitM(m), cg = gridGeom(meta), { cols, rows, step } = cg, n = cols * rows;
  const pc = (c: number): number => c < 0 ? 0 : c >= P.cols ? P.cols - 1 : c, pr = (r: number): number => r < 0 ? 0 : r >= P.rows ? P.rows - 1 : r;
  const fxOf = (lon: number): number => (invLon(lon) - P.bb.lonMin) / P.step - 0.5, fyOf = (lat: number): number => (lat - P.bb.latMin) / P.step - 0.5;
  /* 母图格周围两格之内水陆是不是混着、地类是不是不止一种：都不是的地方不必算扭曲 */
  const mixKey = (k: number, water: boolean): boolean => {
    const r = (k / P.cols) | 0, c = k - r * P.cols, t0 = water ? pw[k] : P.cells[r][c];
    for (let y = pr(r - 2); y <= pr(r + 2); y++) for (let x = pc(c - 2); x <= pc(c + 2); x++) if ((water ? pw[y * P.cols + x] : P.cells[y][x]) !== t0) return true;
    return false;
  };
  const mixW = new Map<number, boolean>(), mixC = new Map<number, boolean>();
  const mixed = (memo: Map<number, boolean>, k: number, water: boolean): boolean => { let v = memo.get(k); if (v === undefined) memo.set(k, v = mixKey(k, water)); return v; };
  const warp = (fx: number, fy: number, W: readonly (readonly [number, number, number])[]): [number, number] => {
    let gx = fx, gy = fy;
    for (const [a, L, sd] of W) { gx += a * vnoise(fx / L, fy / L, sd); gy += a * vnoise(fx / L, fy / L, sd + 50); }
    return [gx, gy];
  };
  const f0x = fxOf((cg.bb.lonMin + cg.bb.lonMax) / 2), f0y = fyOf((cg.bb.latMin + cg.bb.latMax) / 2), w0 = warp(f0x, f0y, SNAP_SHORE_WARP);
  const warpS = (fx: number, fy: number): [number, number] => { const g = warp(fx, fy, SNAP_SHORE_WARP); g[0] -= w0[0] - f0x; g[1] -= w0[1] - f0y; return g; };
  /* 四角的母图格号与双线性权重（写进共用的两个小数组） */
  const ks = new Int32Array(4), ws = new Float64Array(4);
  const corners = (fx: number, fy: number): void => {
    const x = Math.floor(fx), y = Math.floor(fy), tx = fx - x, ty = fy - y;
    ks[0] = pr(y) * P.cols + pc(x); ks[1] = pr(y) * P.cols + pc(x + 1); ks[2] = pr(y + 1) * P.cols + pc(x); ks[3] = pr(y + 1) * P.cols + pc(x + 1);
    ws[0] = (1 - tx) * (1 - ty); ws[1] = tx * (1 - ty); ws[2] = (1 - tx) * ty; ws[3] = tx * ty;
  };
  /* 陆占比与挨着的水面（权重最大的水角；没有水角＝NaN） */
  const shore = (fx: number, fy: number): [number, number] => {
    corners(fx, fy);
    let land = 0, lvl = NaN, lw = -1;
    for (let k = 0; k < 4; k++) { if (!pw[ks[k]]) land += ws[k]; else if (ws[k] > lw) { lw = ws[k]; lvl = S.wsurf[ks[k]]; } }
    return [land, lvl];
  };
  /* 母图格坐标上的一点（已扭曲）的高程（米）：嵌套解在母图经纬上的双三次取样 */
  const elevAt = (g: [number, number]): number => bicubic(F.data, F, P.bb.lonMin + (g[0] + 0.5) * P.step, P.bb.latMin + (g[1] + 0.5) * P.step) * U;
  /* 第一趟：岸值为负的格是「可能是水」，记下它挨着的水面；陆占比够低的是水体的芯 */
  const cand = new Uint8Array(n), isW = new Uint8Array(n), wl = new Float32Array(n), stack: number[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, fx = fxOf(cg.bb.lonMin + (c + 0.5) * step), fy = fyOf(cg.bb.latMin + (r + 0.5) * step);
    const k0 = pr(Math.round(fy)) * P.cols + pc(Math.round(fx));
    if (!mixed(mixW, k0, true)) { if (pw[k0]) { cand[i] = isW[i] = 1; wl[i] = S.wsurf[k0]; stack.push(i); } continue; }
    const [l0, v0] = shore(fx, fy), [gx, gy] = warpS(fx, fy), [l1, v1] = shore(gx, gy);
    if (l1 < 0.5) { cand[i] = 1; wl[i] = v1 === v1 ? v1 : v0 === v0 ? v0 : 0; if (l0 < SNAP_CORE_LAND) { isW[i] = 1; stack.push(i); } }
  }
  while (stack.length) {
    const i = stack.pop()!, r = (i / cols) | 0, c = i - r * cols;
    for (let k = 0; k < 4; k++) {
      const j = k === 0 ? (c > 0 ? i - 1 : -1) : k === 1 ? (c < cols - 1 ? i + 1 : -1) : k === 2 ? (r > 0 ? i - cols : -1) : (r < rows - 1 ? i + cols : -1);
      if (j >= 0 && cand[j] && !isW[j]) { isW[j] = 1; stack.push(j); }
    }
  }
  /* 第二趟：地类。起伏取母图上半宽一个宏观格的方窗（逐母图格，现算现记）；地貌被涂改换掉的格，中尺度基底还是涂之前的，改取涂上去之后的基面 */
  const p2 = gen2Params(m), rw = Math.max(1, Math.round(gen2Macro(m).dy / (P.step * p2.kmd))), base = P.meso ? P.meso.base : null, rel = landformRel(P), eb = rel && baseElev(m, P), rlMemo = new Map<number, number>();
  const sP = (k: number): number => (pw[k] || !base ? S.wsurf[k] : rel && rel[k] >= 0 ? eb![k] : base[k]) * U;
  const rlP = (k: number): number => {
    let v = rlMemo.get(k);
    if (v !== undefined) return v;
    const r = (k / P.cols) | 0, c = k - r * P.cols; let lo = Infinity, hi = -Infinity;
    for (let y = pr(r - rw); y <= pr(r + rw); y++) for (let x = pc(c - rw); x <= pc(c + rw); x++) { const e = sP(y * P.cols + x); if (e < lo) lo = e; if (e > hi) hi = e; }
    rlMemo.set(k, v = hi - lo);
    return v;
  };
  const names: string[] = ["water", "water"], SEA = 0, LAKE = 1, idOf = new Map<string, number>(), cls = new Uint16Array(n);   // 两个水类：头一个是海，第二个是湖
  const id = (t: string): number => { let k = idOf.get(t); if (k === undefined) { k = names.length; names.push(t); idOf.set(t, k); } return k; };
  const eco = new Map<string, number>(), own = new Map<string, number>();   // 四角的票：生态 · 涂上去的地貌
  const top = (m: Map<string, number>): string => { let t = "", w = -1; for (const [k, v] of m) if (v > w) { w = v; t = k; } return t; };
  for (let r = 0; r < rows; r++) {
    const lat = cg.bb.latMin + (r + 0.5) * step, fy = fyOf(lat), tree = treeOf(p2, lat);
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (isW[i]) { cls[i] = wl[i] === 0 ? SEA : LAKE; continue; }
      const lon = cg.bb.lonMin + (c + 0.5) * step, fx = fxOf(lon), e = elevAt(warpS(fx, fy));
      const k0 = pr(Math.round(fy)) * P.cols + pc(Math.round(fx));
      let rl = 0, lsum = 0, free = 0, coast = 0; eco.clear(); own.clear();
      for (let pass = mixed(mixC, k0, false) ? 0 : 1; pass < 2 && !(lsum > 0); pass++) {   // 扭曲后的位置四角全是水时退回原位
        if (pass) corners(fx, fy); else { const [gx, gy] = warp(fx, fy, SNAP_CLASS_WARP); corners(gx, gy); }
        for (let k = 0; k < 4; k++) {
          if (pw[ks[k]]) continue;
          const tp = terrainProps(P.cells[(ks[k] / P.cols) | 0][ks[k] % P.cols]);
          lsum += ws[k]; if (tp.lf === "coast") coast += ws[k];
          if (rel && rel[ks[k]] >= 0) own.set(tp.lf, (own.get(tp.lf) || 0) + ws[k]); else { free += ws[k]; rl += ws[k] * rlP(ks[k]); }
          eco.set(tp.eco, (eco.get(tp.eco) || 0) + ws[k]);
        }
      }
      let ec = top(eco) || "none";
      let lf: string = lsum > 0 && free < lsum / 2 ? top(own) : uplandOf(e, free > 0 ? rl / free : 0) || (coast > lsum / 2 && e < COAST_MAX_M ? "coast" : "plain");
      if (ec === "salt") lf = "plain";
      else if (ec === "marsh" && !((lf === "plain" || lf === "coast") && e < MARSH_MAX_M)) ec = "none";
      else if (ec === "forest" && !(e < tree)) ec = "none";
      cls[i] = id(ec === "none" ? lf : lf + "/" + ec);
    }
  }
  /* 高程样点：样点落在水格上就存那片水的水面 */
  const hcols = Math.ceil(cols / SNAP_H_CELLS), hrows = Math.ceil(rows / SNAP_H_CELLS), hstep = step * SNAP_H_CELLS, hm = new Float32Array(hcols * hrows);
  for (let r = 0; r < hrows; r++) for (let c = 0; c < hcols; c++) {
    const lon = cg.bb.lonMin + (c + 0.5) * hstep, lat = cg.bb.latMin + (r + 0.5) * hstep;
    const ci = Math.min(rows - 1, Math.floor((r + 0.5) * SNAP_H_CELLS)) * cols + Math.min(cols - 1, Math.floor((c + 0.5) * SNAP_H_CELLS));
    hm[r * hcols + c] = isW[ci] ? wl[ci] * U : elevAt(warpS(fxOf(lon), fyOf(lat)));
  }
  const bb: BBox = { lonMin: cg.bb.lonMin, latMin: cg.bb.latMin, lonMax: cg.bb.lonMin + cols * step, latMax: cg.bb.latMin + rows * step };
  /* 取样点 f 取的是母图的 f + w(f)，母图的一点 q 因此落在 q − w(q) 附近（扭曲比波长小一个量级，一阶就够） */
  const shift = (lon: number, lat: number): [number, number] => {
    const fx = fxOf(lon), fy = fyOf(lat), g = warpS(fx, fy);
    return [fwdLon(P.bb.lonMin + (2 * fx - g[0] + 0.5) * P.step), P.bb.latMin + (2 * fy - g[1] + 0.5) * P.step];
  };
  return { snap: packSnap(bb, step, cols, rows, names, SEA, cls, hstep, hcols, hrows, hm), shift, at: (lon, lat) => warpS(fxOf(lon), fyOf(lat)) };
}

/**
 * 把带过来的河在快照基底上重走：河的折线换成重走出来的，河道存进快照。没有河＝null。
 * 一条河在图幅里断成几段的，每段各成一条；整条贴着图边的不带。都不再带曲流强度：走成的已经沿着谷底走，没走成的那里没有河谷，再合成弯道就画在坡上。
 * @param s0 还没有河道的快照  @param edges 子图的连线（坐标已是子图的）  @param shift 原折线上的点先经它挪到扭曲过的底稿上（bakeSnap 给的）
 */
function snapRivers(meta: Meta, s0: TerrainSnap, edges: Edge[], shift: (lon: number, lat: number) => [number, number]): { snap: TerrainSnap; edges: Edge[] } | null {
  const idx: number[] = [];
  edges.forEach((e, k) => { if (e.type === "river" && Array.isArray(e.pts) && e.pts.length >= 2) idx.push(k); });
  const cg = gridGeom(meta), sf = idx.length ? snapField(s0, cg) : null;
  if (!sf) return null;
  const { wat, z } = snapFace(meta, sf);
  const { lonMin, latMin } = cg.bb, step = cg.step;
  const rr = routeLines(cg, step * kmPerDeg(meta), z, wat, idx.map(k => ({
    pts: edges[k].pts!.map(p => { const q = shift(p[0], p[1]); return [(q[0] - lonMin) / step, (q[1] - latMin) / step] as [number, number]; }), ws: edges[k].ws, widthM: +(edges[k].widthM as number) || 0 })));
  const out: (Edge | null)[] = edges.slice(), used = new Map<number, number>();
  idx.forEach((k, src) => { if (rr.edgy.has(src)) out[k] = null; else { const e = { ...edges[k] }; delete e.mz; out[k] = e; } });
  for (const L of rr.lines) {
    const k = idx[L.src], e0 = edges[k], nth = used.get(k) || 0;
    used.set(k, nth + 1);
    const e: Edge = { ...clone(e0), pts: L.pts };
    delete e.mz;
    if (e0.ws) e.ws = L.w; else delete e.ws;
    if (nth) out.push(e); else out[k] = e;
  }
  return { snap: rr.riv ? { ...s0, riv: rr.riv } : s0, edges: out.filter(e => e !== null) };
}

/**
 * 导入高程建的图上的一块，换成子图平面上的快照：子图比母图细得多，照搬同一份，岸线与地类的边就是母图格子的直角台阶；球面母图的子图经度还按战场纬度压过。
 * 岸线与地类的边按母图格磨圆（core/maskfit），不加扭曲：细节只来自数据。陆上样点取母图屏上那一面的双三次；
 * 水域样点存水底，按四角的水格插值（没有水底数据的照旧没有）。母图当年的涂改一起烘进来，不再另带：带过去是一枚枚母图格大的方章，边又是台阶。
 * @param src 母图；yr 战役年份  @param P 母图那一年的网格；face＝它的水面与各片水
 * @param invLon 子图平面经度 → 母图经度  @param cosc 经度压缩比
 * @returns 坏档＝undefined
 */
function reprojSnap(src: World, yr: number, P: Grid, face: Surface, meta: Meta, invLon: (lon: number) => number, cosc: number): TerrainSnap | undefined {
  const m = src.meta, s = src.terrainSnap!, pg = gridGeom(m), sf = P.snap;
  if (!sf) return undefined;
  const tov = src.terrainOverrides, hov = src.heightOverrides, wat = waterMask(P), U = elevUnitM(m), { lab: body, sea: seaBody } = face.bodies;
  const edited = !!((tov && tov.length) || (hov && hov.length)), dep = bedDepth(m, hov, P, yr);   // dep＝水格的水深（米）；没有数据的是 NaN
  const z = Float32Array.from(wat, (w, i) => (w ? face.wsurf[i] : edited ? face.field[i] : sf.m[i] / U) * U);   // 没涂改时屏上那一面就是快照的基底
  const { bb, step, cols, rows } = gridGeom(meta), names = ["water", "water"], SEA = 0, LAKE = 1, idOf = new Map<string, number>();   // 两个水类：头一个是海，第二个是湖
  const lonAt = (c: number): number => invLon(bb.lonMin + (c + 0.5) * step), latAt = (r: number): number => bb.latMin + (r + 0.5) * step;
  const pc = (c: number): number => c < 0 ? 0 : c >= pg.cols ? pg.cols - 1 : c, pr = (r: number): number => r < 0 ? 0 : r >= pg.rows ? pg.rows - 1 : r;
  const xs = Float64Array.from({ length: cols }, (_, c) => (lonAt(c) - pg.bb.lonMin) / pg.step - 0.5), ys = Float64Array.from({ length: rows }, (_, r) => (latAt(r) - pg.bb.latMin) / pg.step - 0.5);   // 子图格心在母图的格坐标
  const c0 = Math.floor(xs[0]) - FIT_PAD, r0 = Math.floor(ys[0]) - FIT_PAD, fit = fitMask((c, r) => !wat[pr(r) * pg.cols + pc(c)], c0, r0, Math.ceil(xs[cols - 1]) + FIT_PAD - c0 + 1, Math.ceil(ys[rows - 1]) + FIT_PAD - r0 + 1);
  const cls = new Uint16Array(cols * rows), from = new Int32Array(cols * rows);   // from＝水格的水取自母图哪一格
  const wx = Array.from({ length: cols }, (_, c) => { const w = new Float64Array(4); splineW(xs[c] - Math.floor(xs[c]), w); return w; }), wy = Array.from({ length: rows }, (_, r) => { const w = new Float64Array(4); splineW(ys[r] - Math.floor(ys[r]), w); return w; });
  const idFor = (t: string): number => { let id = idOf.get(t); if (id === undefined) { id = names.length; names.push(t); idOf.set(t, id); } return id; };
  /* 一格周围 4×4 母图格的票（样条权）：want＝要水还是要陆。水取票最多的那一片水里最近的格，陆取票最多的地类；一票都没有＝−1 */
  const votes = new Map<number | string, [number, number, number]>();   // 键 → [票数, 权最大的格, 它的权]
  const pick = (r: number, c: number, want: boolean): [number, number] => {
    const X = Math.floor(xs[c]), Y = Math.floor(ys[r]);
    votes.clear();
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const pk = pr(Y - 1 + j) * pg.cols + pc(X - 1 + i), w = wy[r][j] * wx[c][i];
      if (!!wat[pk] !== want || !(w > 0)) continue;
      const key = want ? body[pk] : P.cells[(pk / pg.cols) | 0][pk % pg.cols], v = votes.get(key);
      if (!v) votes.set(key, [w, pk, w]); else { v[0] += w; if (w > v[2]) { v[1] = pk; v[2] = w; } }
    }
    let k = -1, id = -1, top = -1;
    for (const [key, v] of votes) if (v[0] > top) { top = v[0]; k = v[1]; id = want ? (seaBody[body[k]] ? SEA : LAKE) : idFor(key as string); }
    return [id, k];
  };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const land = inMask(fit, xs[c], ys[r]);
    let v = pick(r, c, !land);
    if (v[0] < 0) v = pick(r, c, land);
    cls[r * cols + c] = v[0]; from[r * cols + c] = v[1];
  }
  /* 母图上不相通的两片水，磨圆之后不许在斜角上碰着：碰着就算一片，湖面跟着变。水面高的那片退一格 */
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (cls[i] !== SEA && cls[i] !== LAKE) continue;
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) {
      const j = y * cols + x;
      if ((cls[j] !== SEA && cls[j] !== LAKE) || (cls[i] !== SEA && cls[i] !== LAKE) || body[from[j]] === body[from[i]]) continue;
      const hi = z[from[j]] > z[from[i]] || (z[from[j]] === z[from[i]] && body[from[j]] > body[from[i]]) ? j : i, v = pick((hi / cols) | 0, hi % cols, false);
      cls[hi] = v[0] < 0 ? idFor("plain") : v[0];
    }
  }
  /* 样点间距取母图格宽（压过之后）装得下的整格数，不粗过它；样点落在哪一格就随哪一格是水是陆，出了图幅的那一排只给插值用、当陆 */
  const k = Math.max(1, Math.min(SNAP_H_CELLS, Math.floor(pg.step * cosc / step))), hcols = Math.ceil(cols / k), hrows = Math.ceil(rows / k), n = hcols * hrows;
  const hm = new Float32Array(n), lake = new Uint8Array(n), lvl = new Float32Array(n);
  for (let r = 0; r < hrows; r++) for (let c = 0; c < hcols; c++) {
    const i = r * hcols + c, x = Math.floor((c + 0.5) * k), y = Math.floor((r + 0.5) * k), id = x < cols && y < rows ? cls[y * cols + x] : -1;
    if (id !== SEA && id !== LAKE) { hm[i] = bicubic(z, pg, lonAt((c + 0.5) * k - 0.5), latAt((r + 0.5) * k - 0.5)); continue; }
    const q = from[y * cols + x];
    if (id === LAKE) { lake[i] = 1; lvl[i] = z[q]; }
    if (!dep) { hm[i] = z[q]; continue; }
    const X = Math.floor(xs[x]), Y = Math.floor(ys[y]), tx = xs[x] - X, ty = ys[y] - Y;
    let sw = 0, sd = 0;   // 四角里同一片水、有水底数据的格按双线性权平均水深；一角都没有就用 from 那一格的
    for (let j = 0; j < 2; j++) for (let e = 0; e < 2; e++) {
      const pk = pr(Y + j) * pg.cols + pc(X + e), w = (e ? tx : 1 - tx) * (j ? ty : 1 - ty);
      if (w > 0 && wat[pk] && body[pk] === body[q] && dep[pk] === dep[pk]) { sw += w; sd += w * dep[pk]; }
    }
    hm[i] = z[q] - (sw > 0 ? sd / sw : dep[q]);
  }
  /* 读端按岸上最低的样点定湖面：比湖面低的岸样点抬到湖面，每片湖最低的那个恰为湖面 */
  const { lab, edge, rim } = waterTopo(lake, hcols, hrows), low = new Int32Array(edge.length).fill(-1), at = new Float32Array(edge.length);
  for (let i = 0; i < n; i++) if (lab[i] >= 0) at[lab[i]] = lvl[i];
  const around = (i: number, fn: (b: number) => void): void => {
    const r = (i / hcols) | 0, c = i - r * hcols;
    for (let y = Math.max(0, r - 1); y <= Math.min(hrows - 1, r + 1); y++) for (let x = Math.max(0, c - 1); x <= Math.min(hcols - 1, c + 1); x++) if (lab[y * hcols + x] >= 0) fn(lab[y * hcols + x]);
  };
  for (const i of rim) around(i, b => { if (hm[i] < at[b]) hm[i] = at[b]; });
  for (const i of rim) around(i, b => { if (low[b] < 0 || hm[i] < hm[low[b]]) low[b] = i; });
  low.forEach((i, b) => { if (i >= 0) hm[i] = at[b]; });
  const out = packSnap({ lonMin: bb.lonMin, latMin: bb.latMin, lonMax: bb.lonMin + cols * step, latMax: bb.latMin + rows * step }, step, cols, rows, names, SEA, cls, step * k, hcols, hrows, hm);
  if (s.v) out.v = s.v;
  if (s.src) out.src = s.src;
  return out;
}

/** 母图快照的嵌套解倍率：固定，不跟本机内存走（母图放大到底时屏上的块，内存够的机器上也是这一档） */
export const SNAP_SX = 8;
/**
 * 生成母图快照要解的那一单：战场范围外扩一格母图格（双三次取样的支撑），按 SNAP_SX 倍做嵌套解。
 * 解出来的场交给 createTacticalWorld 的 opts.snap.field。
 * @param m 母图的 meta
 * @param inp 母图当前的全图侵蚀输入（带中尺度的 v2 图）
 * @param nest 那份输入出自的外层解（工作档也是嵌套解时带上 work）
 */
export function snapInput(m: Meta, inp: ErodeInput, nest: NestSrc, ev: { lon: number; lat: number }, dia: number): ErodeInput {
  const half = tacDiaClamp(dia) / kmPerDeg(m) / 2, hx = half / lonCos(m, ev.lat), { bb, step, cols, rows } = inp;
  const c0 = Math.max(0, Math.floor((ev.lon - hx - bb.lonMin) / step) - 1), c1 = Math.min(cols, Math.ceil((ev.lon + hx - bb.lonMin) / step) + 1);
  const r0 = Math.max(0, Math.floor((ev.lat - half - bb.latMin) / step) - 1), r1 = Math.min(rows, Math.ceil((ev.lat + half - bb.latMin) / step) + 1);
  const sxW = upscaleOf(cols, rows, inp.cap, inp.axisMax);
  return nestWindow(inp, nest, c0, r0, Math.max(c0 + 1, c1), Math.max(r0 + 1, r1), SNAP_SX, tileAcrit(inp, sxW, SNAP_SX), sxW);
}

/** 从战役事件点烘焙一张战术世界（子图恒平面）。dia 内部钳进 TAC_DIA_KM；units:[] 空。
    ⚠ **切平面投影**（2026-08-13）：母图多为球面而子图是平面——带入内容的经度按战场中心纬度
    折算 lon′=心+(lon−心)×cosφ、kmPerDeg 取母图每纬度里程,内容才落在**真实的公里位置**上
    （照抄经纬会把东西向整体拉宽 1/cosφ,38° 处 +27%）。两处如实注记：继承的 1° 粗块涂改经向
    覆盖宽会差一个 cosφ（本就是「粗块初稿」）；起伏噪声锚经纬度,投影后子图程序化起伏细节不再
    与母图逐点同位（类型与涂改才是地形主体）。母图本就是平面时 cosφ=1＝退化为原样。 */
export function createTacticalWorld(src: World, ev: WorldNode, dia: number, opts: TacBakeOpts = {}): World {
  const d = tacDiaClamp(dia);
  const m = src.meta || {};
  const yr = isFinite(ev.year as number) ? (ev.year as number) : (opts.yearNow ?? 0);
  const kmdeg = +kmPerDeg(m).toFixed(4);   // 母图每纬度里程＝子图平面尺度（4 位小数够 4e-5 相对精度）
  const cosc = lonCos(m, ev.lat);
  const tx = (lon: number): number => +(ev.lon + (lon - ev.lon) * cosc).toFixed(4);   // 母图经度→子图平面经度
  const invLon = (lon: number): number => ev.lon + (lon - ev.lon) / cosc;             // 子图平面经度→母图经度（tx 的逆）
  const span = d / kmdeg;
  const bbox = {
    lonMin: +(ev.lon - span / 2).toFixed(4), lonMax: +(ev.lon + span / 2).toFixed(4),
    latMin: +Math.max(-85, ev.lat - span / 2).toFixed(4), latMax: +Math.min(85, ev.lat + span / 2).toFixed(4)
  };
  /* 已知边界（2026-07 审阅裁定不改）：inBB 纯数值比较、不做 ±180 经度环绕——全球图上贴反经线
     （半径 1° 内）的战役烘焙会漏采另一侧；寻路网格同样不绕缝（平价锁定域）。实际用图（区域
     大陆/历史战场）触不到该缝，环绕改造涉及重采样/视角/寻路多处，收益不抵风险。
     判定在**子图空间**做（先投影再比框）＝「投影后落进战场」才带入。 */
  const inBB = (o: { lon: number; lat: number }) => { const l = tx(o.lon); return l >= bbox.lonMin && l <= bbox.lonMax && o.lat >= bbox.latMin && o.lat <= bbox.latMax; };
  const strip = <T extends object>(o: T): T => { delete (o as { since?: unknown }).since; delete (o as { until?: unknown }).until; return o; };

  // 当年在场的地点（事件点不带入）；归属沿革烘焙为当年归属；坐标投影到子图平面
  const nodes = src.nodes.filter(n => n.type !== "event" && inBB(n) && activeAt(n, yr)).map(n => {
    const c = strip(clone(n));
    c.lon = tx(n.lon);
    const f = ownerAt(n, yr); if (f) c.faction = f; else delete c.faction;
    delete c.owners; return c;
  });
  const ids = new Set(nodes.map(n => n.id));
  /* 自由折线（河/工事）＝任一**线段**穿过战场即带入（先投影再判，同 inBB 之规）——「任一顶点
     在框内」会漏掉两端都在框外的横贯河道（RDP 把长直段简化到零内部顶点；背水一战的那条河
     不能凭空消失）。带入后折线整条保留不裁剪＝与「一点在框内」时的既有行为一致（框外段画在
     图幅外纸面上，无害）。from/to 连线仍须两端地点都在框内（悬空引用表达不了，已知边界）。 */
  const ptsHitBB = (pts: [number, number][]): boolean => {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (!Array.isArray(a) || !Array.isArray(b)) continue;
      if (segIntersectsRect(tx(+a[0]), +a[1], tx(+b[0]), +b[1], bbox.lonMin, bbox.latMin, bbox.lonMax, bbox.latMax)) return true;
    }
    return false;
  };
  const edges = src.edges.filter(e => activeAt(e, yr) && (
    Array.isArray(e.pts) && e.pts.length >= 2
      ? ptsHitBB(e.pts)
      : (!!e.from && !!e.to && ids.has(e.from) && ids.has(e.to))
  )).map(e => {
    const c = strip(clone(e));
    delete c.gen;   // 战术图不重新生成河，带进来的就是普通的河
    if (Array.isArray(c.pts)) c.pts = c.pts.map(p => [tx(p[0]), p[1]] as [number, number]);
    return c;
  });
  const decor = (src.decor || []).filter(dc => inBB(dc) && activeAt(dc, yr)).map(dc => {
    const c = strip(clone(dc)); c.lon = tx(dc.lon); return c;
  });
  // 带入被引用的自定义印章资产（否则子图 img: 断链）
  const usedAssets = new Set(decor.map(dc => typeof dc.kind === "string" && dc.kind.startsWith("img:") ? dc.kind.slice(4) : "").filter(Boolean));
  const assets = usedAssets.size ? (src.assets || []).filter(a => usedAssets.has(a.id)).map(a => clone(a)) : [];
  /* 底稿快照物化（2026-08-26）：auto/island 把经纬按图幅归一喂噪声＝底稿锚在**图框**上，子图换
     bbox 即整体重摇（实测同点地貌 78~94% 不同、island 边缘还落水）——把母图当年可见网格（底稿⊕
     涂改，buildGridCells 同源）按母图分辨率烙成子图涂改、子图底稿改 plain＝所见即所得且永久稳定
     （生成器升级不再改旧战场）。sample/plain 锚世界坐标，子图照旧按经纬取底稿、涂改按子图格网重盖（carry）。
     BAKE_CAP 防细格母图（旧 auto 战术图再烘）烙爆章数：k×k 瓦片粗采、章尺寸随之放大。 */
  const bake = m.terrain === "auto" || m.terrain === "island";
  /** 母图的一份地貌涂改 → 子图的（物化或透传）：现状与「侵蚀看到的那份」各走一遍 */
  const bakeTerrain = (list: TerrainOverride[]): TerrainOverride[] => {
    const terrainOverrides: TerrainOverride[] = [];
    if (bake) {
      const g = buildGridCells(m, list, yr, opts.meso);
      const c0 = Math.max(0, Math.floor((invLon(bbox.lonMin) - g.bb.lonMin) / g.step));
      const c1 = Math.min(g.cols - 1, Math.floor((invLon(bbox.lonMax) - g.bb.lonMin) / g.step));
      const r0 = Math.max(0, Math.floor((bbox.latMin - g.bb.latMin) / g.step));
      const r1 = Math.min(g.rows - 1, Math.floor((bbox.latMax - g.bb.latMin) / g.step));
      if (c1 >= c0 && r1 >= r0) {   // 窗口全在母图幅外（不该发生）＝不烙，子图纯平原
        const k = Math.max(1, Math.ceil(Math.sqrt((c1 - c0 + 1) * (r1 - r0 + 1) / BAKE_CAP)));
        for (let r = r0; r <= r1; r += k) for (let c = c0; c <= c1; c += k)
          terrainOverrides.push({
            lon: +tx(g.bb.lonMin + (c + k / 2) * g.step).toFixed(4), lat: +(g.bb.latMin + (r + k / 2) * g.step).toFixed(4),
            t: g.cells[Math.min(r + (k >> 1), r1)][Math.min(c + (k >> 1), c1)],   // 瓦片中央格的类别
            step: +(g.step * k).toFixed(7)   // 写端 7 位（涂改块尺寸契约）；粗块经向宽了 cosφ 分之一，类别章重叠只是盖写
          });
      }
    } else for (const o of list || []) carry(o, terrainOverrides);
    return terrainOverrides;
  };
  const bakeHeights = (list: HeightOverride[] | undefined): HeightOverride[] => {
    const out: HeightOverride[] = [];
    for (const o of list || []) carry(o, out);
    return out;
  };
  /* v2 母图给了快照的来源：地形整个进快照（母图的涂改已在屏上那一份里），不再物化地貌章、也不带高程涂改 */
  const sn = opts.snap && isGen2(m) ? opts.snap : null;

  const cal = clone(m.calendar || { months: 12, dpm: 30 });
  const cs = calOf(cal);
  const meta: Meta = {
    名称: (ev.名称 || "战役") + "·战术",
    说明: `「${ev.名称 || ""}」战术图（${fmtYear(cs, yr)}，边长≈${d}km），自「${m.名称 || ""}」生成：地形/地点/派系为当年快照；时间轴细化到日。`,
    mapKind: "tactical", worldModel: "flat", kmPerDeg: kmdeg,   // 子图恒平面（切平面投影落地,见头注）
    terrain: sn ? "snapshot" : bake ? "plain" : (m.terrain || "sample"), battleYear: yr, calendar: cal,   // 物化后底稿即涂改快照,不再吃生成器
    tacSpan: yearSpanT(cs, yr),
    parent: { map: opts.parentMapId || undefined, mapName: m.名称 || "", event: ev.id, eventName: ev.名称 || "" },
    view: { lon0: ev.lon, lat0: ev.lat, degPerPx0: (bbox.lonMax - bbox.lonMin) / 900 },
    bbox, 版本: "0.6", 更新: opts.today || ""
  };
  const ref = lonRefOf(m) ?? (cosc < 1 ? { lon: ev.lon, k: cosc } : null);
  if (ref) meta.lonRef = { lon: ref.lon, k: ref.k };    // 经度压缩：球面母图按战场中心压（同 tx）；平面母图 tx 不变经度，沿用母图自己的
  if (m.relief != null) meta.relief = m.relief;           // 地势起伏与高程标定随图继承
  meta.reliefSeed = reliefSeedOf(m);                      // 起伏种子随图继承（物化后子图没有 genSeed，不带就落回种子 1）
  if (m.elevUnitM != null) meta.elevUnitM = m.elevUnitM;
  if (m.contourM != null) meta.contourM = m.contourM;
  const clim = climateAt(src, ev.lon, ev.lat);
  if (clim) meta.climate = clim;                          // 气候档继承母图在战场中心处那一档（涂的分区 > v2 派生 > 母图档；子图恒平面＝只取档值）
  if (m.period === "modern") meta.period = "modern";      // 时代随图继承（母图一般没有；设置里可改）
  if (m.outside === "land") meta.outside = "land";        // 图幅外随图继承：母图声明内陆，切边的湖在子图仍是湖（不继承＝水面沉回 0）
  const er = opts.erode ?? erodeMode(m);
  if (er !== "all") meta.erode = er;                      // 缺键＝自动档（同设置的写法）
  if (m.vault) meta.vault = m.vault;
  meta.gridN = autoGridN(meta);   // 尺度身份盖章（同 blankTacticalWorld）
  meta.erodeVer = ERODE_STAMP;    // 侵蚀的版本章：子图是新图，不跟母图走
  meta.marchVer = MARCH_STAMP;    // 行程账的版本章：同上

  /* 母图的涂改换成子图格网上的章：先按母图的读法落到母图的格上，再取格心落在这些格里的子图格、拼成对齐子图格网的方章。
     照抄原章会错格：同尺度的章在格边附近两笔进一格、旁边漏一格；球面母图的章经向宽了 1/cosφ、相邻两块压住一条——高程相加，压住处成双倍 */
  const pg = gridGeom(m), cg = gridGeom(meta), pcol = new Float64Array(cg.cols), prow = new Float64Array(cg.rows);   // 子图格心在母图的格坐标
  for (let c = 0; c < cg.cols; c++) pcol[c] = (invLon(cg.bb.lonMin + (c + 0.5) * cg.step) - pg.bb.lonMin) / pg.step;
  for (let r = 0; r < cg.rows; r++) prow[r] = (cg.bb.latMin + (r + 0.5) * cg.step - pg.bb.latMin) / pg.step;
  /** 格心落在母图格号 [a, b] 里的那段子图格号（格坐标单调增）；一格都没有＝null */
  const coverOf = (P: Float64Array, a: number, b: number): [number, number] | null => {
    let lo = 0, hi = P.length;
    while (lo < hi) { const k = (lo + hi) >> 1; if (P[k] < a) lo = k + 1; else hi = k; }
    const i0 = lo; hi = P.length;
    while (lo < hi) { const k = (lo + hi) >> 1; if (P[k] < b + 1) lo = k + 1; else hi = k; }
    return lo > i0 ? [i0, lo - 1] : null;
  };
  /** 一条当年生效的涂改 → 子图上互不重叠的方章（辗转相除铺满那块格）。章心在格块正中；边长 k>1 的章宽取 k−½ 格，
      读端按「压到哪格算哪格」取格时两边都落在格中间，写端的舍入挤不进邻格 */
  const carry = <T extends Timed & { lon: number; lat: number; step?: number }>(o: T, out: T[]): void => {
    if (!activeAt(o, yr)) return;
    const rc = stampRect(o, pg), cr = rc && coverOf(pcol, rc.c0, rc.c1), rr = rc && coverOf(prow, rc.r0, rc.r1);
    if (!cr || !rr) return;
    const put = (c0: number, r0: number, k: number): void => {
      const s = strip(clone(o));
      s.lon = +(cg.bb.lonMin + (c0 + k / 2) * cg.step).toFixed(6); s.lat = +(cg.bb.latMin + (r0 + k / 2) * cg.step).toFixed(6);
      s.step = +((k === 1 ? 1 : k - 0.5) * cg.step).toFixed(7);   // 写端 7 位（涂改块尺寸契约）
      out.push(s);
    };
    let c = cr[0], r = rr[0], w = cr[1] - cr[0] + 1, h = rr[1] - rr[0] + 1;
    while (w > 0 && h > 0) {
      if (w >= h) { const q = Math.floor(w / h); for (let i = 0; i < q; i++) put(c + i * h, r, h); c += q * h; w -= q * h; }
      else { const q = Math.floor(h / w); for (let i = 0; i < q; i++) put(c, r + i * w, w); r += q * w; h -= q * w; }
    }
  };
  /* 母图那一年屏上的网格与水面 */
  const P = sn ? sn.grid : buildGridCells(m, src.terrainOverrides, yr, opts.meso, snapField(src.terrainSnap, pg));
  let shown: Surface | undefined;
  const face = (): Surface => shown ??= buildSurface(m, src.heightOverrides, P, yr);
  /* 母图是导入高程建的（第四版快照）：球面的经度要压，格子比子图粗的边界要磨圆，都得重取一份；不粗的平面底稿按经纬取、同一份接着用 */
  const re = !sn && m.terrain === "snapshot" && src.terrainSnap && (cosc < 1 || (src.terrainSnap.v === 4 && pg.step > 1.5 * cg.step)) ? reprojSnap(src, yr, P, face(), meta, invLon, cosc) : undefined;
  const bk = sn ? bakeSnap(m, sn, meta, invLon, lon => ev.lon + (lon - ev.lon) * cosc) : null, whole = !!(sn || re);   // whole＝母图屏上那一份（连涂改）整个进了快照
  /* 子图上一点落在母图格坐标的哪里：岸线磨圆过的图，疆域照同一个位置取、同样磨圆，两条边才对得上 */
  const paintAt = bk ? bk.at : re ? (lon: number, lat: number): [number, number] => [(invLon(lon) - pg.bb.lonMin) / pg.step - 0.5, (lat - pg.bb.latMin) / pg.step - 0.5] : null;
  const terrainOverrides = whole ? [] : bakeTerrain(src.terrainOverrides), heightOverrides = whole ? [] : bakeHeights(src.heightOverrides);
  /* 涂域随图重采样：源格按「母图 bbox/pd」解读（cells/runs 双认）,目标格心**逆投影回母图空间**
     采样（lon_src=心+(lon−心)/cosφ）,产物直接写 runs（写新之约）。空层保留（「有涂域」即不回退
     据点凸包，语义与烘焙前一致）。dstPd 用**盖章后的完整 meta** 算（paintStep 经 gridStepDeg
     读 kmPerDeg/gridN——合成残缺 meta 会静默落回出厂尺度,behavior.test 逮住过）。 */
  const srcPd = paintStep(m), dstPd = paintStep(meta);
  const factions = src.factions.filter(f => activeAt(f, yr)).map(f => {
    const c = strip(clone(f));
    const paint = paintLayersAt(f, yr).map(L => {
      const p = strip(clone(L)) as PaintLayer;
      const rr = paintAt ? smoothPaintRuns(L, m.bbox, srcPd, bbox, dstPd, paintAt) : resamplePaintRuns(L, m.bbox, srcPd, bbox, dstPd, invLon);
      delete p.cells; delete p.runs;
      if (rr) p.runs = rr; else p.cells = [];
      return p;
    });
    if (paint.length) c.paint = paint; else delete c.paint;
    const lord = ownerAt(f, yr); if (lord) c.owners = [{ faction: lord }]; else delete c.owners;
    return c;
  });

  const out: World = { meta, factions, nodes, edges, decor, terrainOverrides, units: [] };
  if (heightOverrides.length) out.heightOverrides = heightOverrides;
  if (bk) {
    const s0: TerrainSnap = { ...bk.snap, v: 3 }, rr = snapRivers(meta, s0, edges, bk.shift);
    out.terrainSnap = rr ? rr.snap : s0;
    if (rr) out.edges = rr.edges;
  }
  else if (re) out.terrainSnap = re;
  else if (m.terrain === "snapshot" && src.terrainSnap && cosc === 1) out.terrainSnap = src.terrainSnap;
  /* 手动档的子图继承母图「哪些涂改收进了侵蚀」：自动档母图＝全收；手动档母图＝它记的那份照样烘一遍（没记就不带，子图照缺键读）。
     不带过来，母图上还没侵蚀的手画山在子图上被刻出谷网。画抬升不随图（战术图不读它） */
  const pb = src.baseOverrides, pm = erodeMode(m);
  if (er === "base" && (pm === "all" || (pm === "base" && pb))) {
    const b: BaseOverrides = {};
    if (pm === "base" && pb!.terrain && !whole) b.terrain = bakeTerrain(pb!.terrain);   // 快照图：屏上那一份整个算收进了底图
    if (pm === "base" && pb!.height && !whole) b.height = bakeHeights(pb!.height);
    out.baseOverrides = b;
  }
  if (assets.length) out.assets = assets;
  /* 子图里每片水在母图上是海是湖、叫什么：图框只切到湖的一半，子图自己推会当成海。推得一样、又没有名字的不记 */
  const G = buildGridCells(meta, out.terrainOverrides, yr, undefined, snapField(out.terrainSnap, cg)), tp = waterTopo(waterMask(G), G.cols, G.rows), own = seaOf(meta, G, tp, G.snap ? G.snap.sea : null).sea;
  const waters = Array.from(bodyCores(tp).at).flatMap((i, b): WaterMark[] => {
    const c = i % G.cols, r = (i - c) / G.cols, lon = +(G.bb.lonMin + (c + 0.5) * G.step).toFixed(6), lat = +(G.bb.latMin + (r + 0.5) * G.step).toFixed(6);
    const [x, y] = paintAt ? paintAt(lon, lat) : [pcol[c] - 0.5, prow[r] - 0.5], { lab, sea } = face().bodies, pb = bodyAt(lab, P, P.bb.lonMin + (x + 0.5) * P.step, P.bb.latMin + (y + 0.5) * P.step);
    if (pb < 0) return [];
    const 名称 = waterName(m, lab, P, pb);
    return 名称 || own[b] !== sea[pb] ? [{ lon, lat, kind: sea[pb] ? "sea" : "lake", ...(名称 ? { 名称 } : {}) }] : [];
  });
  if (waters.length) meta.waters = waters;
  return out;
}
