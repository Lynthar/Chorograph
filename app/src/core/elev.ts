/* 高程场（渲染层数据源）：格高程 = ELEV[类型] + 程序化地势起伏(meta.relief) + 高程涂改(heightOverrides)。
   两个特性全关时逐格 === ELEV[类型]——旧图渲染逐位不变（UI 1:1 验收保持）。
   GL（RG32F 纹理 R 通道）与 CPU 兜底（elevOf）共用本模块产出的场；地形类型仍是游戏真源，
   寻路/生态/涂域一概不读高程（坡度代价留作将来的显式行为变更）。
   起伏走 core/relief（波长按公里定、坐标按经纬×每度公里锚定）：战略图与其战术烘焙在同一位置
   取到同一套山系，粗格与细分场只是解析深浅不同。
   等高线等距（contourStepFor）与光标读数采样（elevBilinear）也居此——等高线与读数同源于本场。 */
import { kmPerDeg, kmPerDegXY, lonCos } from "./geo.ts";
import { terrainProps } from "./constants.ts";
import { GEN_COAST_BAND, GEN_HILL, GEN_MOUNTAIN, genHeightAt, genLandformOf, genSeaLevel } from "./terrain.ts";
import { makeRelief, mountainness, reliefSeedOf, RELIEF_M, RELIEF_MESO_CELLS } from "./relief.ts";
import { activeAt } from "./time.ts";
import { stampRect, type Grid } from "./grid.ts";
import { gen2Fine, isGen2, type UpliftCells } from "./gen2.ts";
import { scaleProfile } from "./scale.ts";
import { ECO_ORDER, LANDFORM, LANDFORM_ORDER, NO_WATER, SHORE_E, SHORE_LAND, WATER_EPS } from "./constants.ts";
import { snapBase, snapFillBase } from "./snap.ts";
import type { BBox, HeightOverride, Meta, UpliftOverride } from "./types.ts";

/* 起伏/涂改后的钳制：陆地不跌成海滩之下、水面不浮出海（类型才是真源，观感须与类型自洽）。
   地板/天花随类型收敛（2026-07 裁决）：地板=min(0.10, 类型基础)、天花=max(-0.06, 类型基础)——
   基础值天然合规 ⇒ 未涂改格永不因开起伏/涂高程而被钳动；否则沿海(0.06)/沼泽复合(0.03/-0.07)
   这些设计低地会在特性开启瞬间被全图统一抬到 0.10（局部动一笔、远处海岸线等高线堆聚）。 */
export const LAND_FLOOR = 0.10, WATER_CEIL = -0.06;
/** 一格的高程涂改合计，绝对值不到它当没涂：同格一加一减在 Float32 上留 1e-8 量级的残差 */
export const DH_EPS = 1e-6;

/** 场几何（采样只需这四样——Grid 与细分 ElevField 都满足，结构子型） */
export interface FieldGeom { bb: BBox; step: number; cols: number; rows: number }
/** 高程场（含几何）：粗格=coarseField 包装 buildElevField 产出；细分=core/erode.erodeField。
    eroded＝经侵蚀的细分场（粗格恒 false）：渲染端据此给装饰按坡门控、宏观纹理降档。 */
export interface ElevField extends FieldGeom { data: Float32Array; eroded: boolean }
/** 规则场：读数、等高线取档与注记、视域、标高点只收它。只有粗格场与落地的工作档带 src——
    精修档与块层的场不带，传进规则 API 过不了编译（读了它们，读数就随本机内存与计算进度变） */
export interface RuleField extends ElevField { src: "coarse" | "work" }
/** 粗格场包装（旧 buildElevField 产出 + 网格几何；relief=0 契约路径） */
export function coarseField(grid: FieldGeom, data: Float32Array): RuleField {
  return { bb: grid.bb, step: grid.step, cols: grid.cols, rows: grid.rows, data, eroded: false, src: "coarse" };
}
/** 把场按整数倍 k 合并成较粗的一份：k×k 块取平均（贴边不足一块的按有的格平均），原点不变、步长 ×k。
    只给放不进显卡纹理的场用；读数与规则不读它（返回的不是 RuleField） */
export function shrinkField(f: ElevField, k: number): ElevField {
  const cols = Math.ceil(f.cols / k), rows = Math.ceil(f.rows / k), data = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const y1 = Math.min(f.rows, (r + 1) * k), x1 = Math.min(f.cols, (c + 1) * k);
    let s = 0;
    for (let y = r * k; y < y1; y++) for (let x = c * k; x < x1; x++) s += f.data[y * f.cols + x];
    data[r * cols + c] = s / ((y1 - r * k) * (x1 - c * k));
  }
  return { bb: f.bb, step: f.step * k, cols, rows, data, eroded: f.eroded };
}

/** 粗格增量 now − base 与它的变化范围（粗格闭区间）；两份逐位相同且没有 drop 格＝null。
    drop＝细场在这些粗格上的细节作废多少（0..1，dropWeights 给）：取 1 的地方不叠增量、改取 now 的双线性，之间按权重混 */
export interface CoarseDelta { diff: Float32Array; c0: number; r0: number; c1: number; r1: number; drop?: Float32Array | null;
  /** deltaOf 带 aux 时才有：这一份的粗格输入与它对上一份的变化范围（applyDelta 内部用） */
  tag?: DeltaTag }
/** applyDelta 除增量之外还要读的粗格输入（同它的 cells / free / sf 三个参数） */
export interface DeltaAux { cells?: string[][]; free?: Uint8Array | null; sf?: Surface | null }
/** 一次 deltaOf 的粗格输入。id＝这一份的记号；since＝对同一个 base 的上一份，哪个粗格范围里有输入变了（闭区间，c1 < c0＝一格没变） */
interface DeltaTag { id: object; since: { id: object; c0: number; r0: number; c1: number; r1: number } | null;
  now: Float32Array; drop: Float32Array | null; cells: string[][] | null; free: Uint8Array | null; low: Float32Array | null; wsurf: Float32Array | null;
  cols: number; rows: number; d: CoarseDelta | null }
/* 只留最近一份（连同它的 base）：按 base 各留一份的话，撤销用的那几份旧工作档各拖着一代粗格输入不放 */
let deltaLast: { base: Float32Array; tag: DeltaTag } | null = null;
/**
 * @param aux 给了就按 base 记住这一份输入：下一次同一个 base 再来，逐格比出哪片变了（CoarseDelta.tag），applyDelta 只重算那片；
 *   输入全是同一批数组时直接交出上一份结果。同一次重建里给工作档、精修与各块合成时传同一组数组，各自的上一份才接得上
 */
export function deltaOf(base: Float32Array, now: Float32Array, geom: FieldGeom, drop?: Float32Array | null, aux?: DeltaAux): CoarseDelta | null {
  const { cols, rows } = geom, sf = aux ? aux.sf : null;
  const tag: DeltaTag | null = aux ? { id: {}, since: null, now, drop: drop || null, cells: aux.cells || null, free: aux.free || null, low: sf ? sf.low : null, wsurf: sf ? sf.wsurf : null, cols, rows, d: null } : null;
  const last = tag && deltaLast && deltaLast.base === base ? deltaLast.tag : undefined, cmp = !!last && last.cols === cols && last.rows === rows && last.free === tag!.free;
  if (cmp && last!.now === now && last!.drop === tag!.drop && last!.cells === tag!.cells && last!.low === tag!.low && last!.wsurf === tag!.wsurf) return last!.d;
  let c0 = cols, c1 = -1, r0 = rows, r1 = -1;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (now[r * cols + c] !== base[r * cols + c] || (drop && drop[r * cols + c])) {
      if (c < c0) c0 = c; if (c > c1) c1 = c;
      if (r < r0) r0 = r; if (r > r1) r1 = r;
    }
  }
  if (tag) {
    if (cmp) tag.since = { id: last!.id, ...changedBox(last!, tag) };
    deltaLast = { base, tag };
  }
  if (c1 < 0) return null;
  const diff = new Float32Array(rows * cols);
  for (let i = 0; i < rows * cols; i++) diff[i] = now[i] - base[i];
  const d: CoarseDelta = { diff, c0, r0, c1, r1, drop: drop || null };
  if (tag) { d.tag = tag; tag.d = d; }
  return d;
}
/** 两份粗格输入逐格比，变了的格的包围盒。浮点数组按位型比；一边没有的（drop、low）当全 0；格类型按串比 */
function changedBox(a: DeltaTag, b: DeltaTag): { c0: number; r0: number; c1: number; r1: number } {
  const { cols, rows } = b, n = cols * rows, box = Int32Array.of(cols, rows, -1, -1);   // c0, r0, c1, r1
  const all = (): void => { box[0] = 0; box[1] = 0; box[2] = cols - 1; box[3] = rows - 1; };
  boxBits(a.now, b.now, n, cols, box);
  for (const [x, y] of [[a.drop, b.drop], [a.low, b.low]]) {
    if (x && y) boxBits(x, y, n, cols, box);
    else if (x || y) { const z = (x || y)!; for (let i = 0; i < n; i++) if (z[i] !== 0) boxAdd(box, i, cols); }
  }
  if (a.wsurf && b.wsurf) boxBits(a.wsurf, b.wsurf, n, cols, box); else if (a.wsurf !== b.wsurf) all();
  if (a.cells !== b.cells) {
    if (!a.cells || !b.cells) all();
    else for (let r = 0; r < rows; r++) { const ra = a.cells[r], rb = b.cells[r]; if (ra !== rb) for (let c = 0; c < cols; c++) if (ra[c] !== rb[c]) boxAdd(box, r * cols + c, cols); }
  }
  return { c0: box[0], r0: box[1], c1: box[2], r1: box[3] };
}
function boxAdd(box: Int32Array, i: number, cols: number): void {
  const r = (i / cols) | 0, c = i - r * cols;
  if (c < box[0]) box[0] = c; if (r < box[1]) box[1] = r; if (c > box[2]) box[2] = c; if (r > box[3]) box[3] = r;
}
function boxBits(x: Float32Array, y: Float32Array, n: number, cols: number, box: Int32Array): void {
  if (x === y) return;
  const u = new Uint32Array(x.buffer, x.byteOffset, n), v = new Uint32Array(y.buffer, y.byteOffset, n);
  for (let i = 0; i < n; i++) if (u[i] !== v[i]) boxAdd(box, i, cols);
}
/** 地貌轴不同的格的作废权重（a、b 是同几何的两份类型格；一格都没有＝null）：不同的格连同周围 core 格取 1，再往外 fade 格线性降到 0（按方窗距离）。
    only＝只在这些格里找不同（外扩不受它限）。渐降是因为侵蚀过的地面整体比粗格场低几米，一格之内切换会留一道坎，晕渲把它画成细线 */
export function landformChanged(a: string[][], b: string[][], only: Uint8Array | null, core: number, fade: number): Float32Array | null {
  const rows = a.length, cols = rows ? a[0].length : 0, memo = new Map<string, string>();
  const lf = (t: string): string => { let v = memo.get(t); if (v === undefined) memo.set(t, v = terrainProps(t).lf); return v; };
  let out: Float32Array | null = null;
  for (let r = 0; r < rows; r++) {
    const ra = a[r], rb = b[r];
    for (let c = 0; c < cols; c++) {
      if (ra[c] === rb[c] || (only && !only[r * cols + c]) || lf(ra[c]) === lf(rb[c])) continue;
      (out ||= new Float32Array(rows * cols))[r * cols + c] = 1;
    }
  }
  if (!out) return null;
  /* 逐圈外扩（八邻一圈＝方窗距离加一）：front 是上一圈新标上的格 */
  let front: number[] = [];
  for (let i = 0; i < out.length; i++) if (out[i]) front.push(i);
  for (let d = 1; d <= core + fade && front.length; d++) {
    const v = d <= core ? 1 : 1 - (d - core) / (fade + 1), next: number[] = [];
    for (const i of front) {
      const r = (i / cols) | 0, c = i - r * cols;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= rows || cc >= cols || out[rr * cols + cc]) continue;
        out[rr * cols + cc] = v; next.push(rr * cols + cc);
      }
    }
    front = next;
  }
  return out;
}
/** 手动档增量合成丢细节的范围：换了地貌的格外扩 DROP_CORE 格全丢、再 DROP_FADE 格渐降；低地上基面被地貌涂改动过 DROP_HI_M 米以上全丢、不到 DROP_LO_M 米不算 */
export const DROP_CORE = 1, DROP_FADE = 3, DROP_LO_M = 3, DROP_HI_M = 15;
/** 细场出自 from、屏上是 to（同几何的两个 Grid）时，增量合成在哪些粗格上丢掉细场的细节（deltaOf 的 drop；没有＝null）。
    基面那一项管战术图的山前带：山脚外十几格的平原基面都跟着山在变，留着那里的细节＝涂掉的山脚外一圈浅沟。权重乘「1 − 这一格地貌类型的山地度」（平原、沿海全算，山地不算）：涂掉半座山，剩下半座的基面也在降，它的沟谷照旧留着。
    only＝两者的中尺度场不同时传涂改差（core/grid.overrideDiff）：只认涂改换掉的地貌，基面差不看——它含抬升的高差，那是整片照叠的 */
export function dropWeights(meta: Meta | undefined, from: Grid, to: Grid, only: Uint8Array | null): Float32Array | null {
  let out = landformChanged(from.cells, to.cells, only, DROP_CORE, DROP_FADE);
  if (only) return out;
  const a = baseElev(meta || {}, from), b = baseElev(meta || {}, to), u = elevUnitM(meta), lo = DROP_LO_M / u, hi = DROP_HI_M / u, cols = to.cols;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(b[i] - a[i]);
    if (d <= lo) continue;
    const t = d >= hi ? 1 : (d - lo) / (hi - lo), w = t * t * (3 - 2 * t) * (1 - mountainness(terrainProps(to.cells[(i / cols) | 0][i % cols]).elev));
    if (!out) out = new Float32Array(a.length);
    if (w > out[i]) out[i] = w;
  }
  return out;
}
/**
 * 细场 + 粗格增量：增量按细格中心双线性叠进 fine，只写变化粗格支撑到的细格，其余逐位照抄。fine 可以只是图幅的一块（分块精修的块心、战场范围的一窗）：
 * 粗格恒按全图几何取。陆格不低于 min(类型地板, fine 的原值)、水格不高过 now——涂平原盖掉高山这种大的负增量会穿过海平面，画面按高程判水陆，陆地就闪成水域。
 * @param d 同一份 now 的 deltaOf。带着 aux 时这一回的结果按 fine.data 记着、下一回只重算变了的那片：fine.data 与返回的数组都不许原地改，改了下一回照抄的就是错的
 * @param now 屏上含涂改的粗格场  @param cells 屏上的地类（不传＝不钳）
 * @param free 不钳陆地地板的粗格（画的盆地 Grid.meso.basin：盆底可低于类型地板与海面）
 * @param sf now 所出的那份 Surface：涂改合计为负的粗格上陆地地板随涂改下移，改以该格水面的判据线为底（不传＝地板不动，被涂低的地停在类型地板上）
 * @returns 补丁窗碰不到这块＝fine 本身（引用不变）
 */
export function applyDelta<F extends ElevField>(fine: F, d: CoarseDelta, now: Float32Array, geom: FieldGeom, cells?: string[][], free?: Uint8Array | null, sf?: Surface | null): F {
  const { cols, rows } = geom, { diff, c0, r0, c1, r1, drop } = d, low = sf ? sf.low : null;
  /* 补丁窗＝变化粗格 [c0..c1]×[r0..r1] 的双线性支撑域折到细格（k=粗细步长比），外留 1 格余量；
     出界钳到边缘格＝边缘章的支撑域自然含边界细格。oc/or＝fine 原点在全图细格网上的偏移（整幅场为 0） */
  const k = geom.step / fine.step;
  const oc = Math.round((fine.bb.lonMin - geom.bb.lonMin) / fine.step), or = Math.round((fine.bb.latMin - geom.bb.latMin) / fine.step);
  const fc0 = Math.max(0, Math.floor(k * (c0 - 0.5) - 0.5) - 1 - oc), fc1 = Math.min(fine.cols - 1, Math.ceil(k * (c1 + 1.5) - 0.5) + 1 - oc);
  const fr0 = Math.max(0, Math.floor(k * (r0 - 0.5) - 0.5) - 1 - or), fr1 = Math.min(fine.rows - 1, Math.ceil(k * (r1 + 1.5) - 0.5) + 1 - or);
  if (fc1 < fc0 || fr1 < fr0) return fine;
  /* 细格闭区间 [ra..rb]×[ca..cb] 上的合成：只读 fine.data，写 data */
  const run = (data: Float32Array, ra: number, rb: number, ca: number, cb: number): void => {
    for (let r = ra; r <= rb; r++) {
      const lat = fine.bb.latMin + (r + 0.5) * fine.step;
      const pr = cells ? Math.max(0, Math.min(rows - 1, Math.floor((lat - geom.bb.latMin) / geom.step))) : 0;
      for (let c = ca; c <= cb; c++) {
        const i = r * fine.cols + c;
        const lon = fine.bb.lonMin + (c + 0.5) * fine.step;
        let v = fine.data[i] + elevBilinear(diff, geom, lon, lat);
        if (drop) { const m = elevBilinear(drop, geom, lon, lat); if (m > 0) v += (elevBilinear(now, geom, lon, lat) - v) * m; }
        if (cells) {
          const pc = Math.max(0, Math.min(cols - 1, Math.floor((lon - geom.bb.lonMin) / geom.step)));
          const p = terrainProps(cells[pr][pc]);
          /* 水域天花取**本次粗格场**的该格值（＝所属水体的水面下切后的床面），不取类型表：
             类型表只有一个 −0.35，拿它当天花会把内陆湖在等待窗里按回海平面、侵蚀落地又弹回来。 */
          const k = pr * cols + pc, lo = low ? low[k] : 0;
          v = p.lf === "water" ? Math.min(v, Math.max(WATER_CEIL, now[k]))
            : free && free[k] ? v
            : lo < 0 ? Math.max(v, Math.min(Math.min(LAND_FLOOR, p.elev) + lo, fine.data[i]), sf!.wsurf[k] + SHORE_LAND)
            : Math.max(v, Math.min(Math.min(LAND_FLOOR, p.elev), fine.data[i]));
        }
        data[i] = v;
      }
    }
  };
  /* 上一回对这份细场合成的结果还在、这一份粗格输入又接着上一份：没变的地方照抄，只动三处——旧窗里新窗外的还原成细场原值，
     新窗里旧窗外的补算，输入变了的那片重算。一格的结果只由它四周的粗格输入与它在不在窗里定 */
  const t = d.tag && d.tag.now === now && d.tag.cells === (cells || null) && d.tag.free === (free || null) && d.tag.low === low && d.tag.wsurf === (sf ? sf.wsurf : null) ? d.tag : null;
  const gk = [fine.cols, fine.rows, fine.step, fine.bb.lonMin, fine.bb.latMin, cols, rows, geom.step, geom.bb.lonMin, geom.bb.latMin].join();
  const s = t ? t.since : null, e = t ? patchLast.get(fine.data) : undefined, prev = e && e.gk === gk ? e.out.deref() : undefined;
  let data: Float32Array;
  if (e && prev && e.id === t!.id) data = prev;   // 同一份输入又来一次
  else if (s && e && prev && e.id === s.id) {
    const same = e.fc0 === fc0 && e.fc1 === fc1 && e.fr0 === fr0 && e.fr1 === fr1;
    if (same && s.c1 < s.c0) data = prev;
    else {
      data = prev.slice();
      if (!same) {
        for (let r = e.fr0; r <= e.fr1; r++) for (let c = e.fc0; c <= e.fc1; c++) if (r < fr0 || r > fr1 || c < fc0 || c > fc1) data[r * fine.cols + c] = fine.data[r * fine.cols + c];
        run(data, fr0, Math.min(fr1, e.fr0 - 1), fc0, fc1);
        run(data, Math.max(fr0, e.fr1 + 1), fr1, fc0, fc1);
        run(data, Math.max(fr0, e.fr0), Math.min(fr1, e.fr1), fc0, Math.min(fc1, e.fc0 - 1));
        run(data, Math.max(fr0, e.fr0), Math.min(fr1, e.fr1), Math.max(fc0, e.fc1 + 1), fc1);
      }
      if (s.c1 >= s.c0) run(data, Math.max(fr0, Math.floor(k * (s.r0 - 0.5) - 0.5) - 1 - or), Math.min(fr1, Math.ceil(k * (s.r1 + 1.5) - 0.5) + 1 - or),
        Math.max(fc0, Math.floor(k * (s.c0 - 0.5) - 0.5) - 1 - oc), Math.min(fc1, Math.ceil(k * (s.c1 + 1.5) - 0.5) + 1 - oc));
    }
  } else { data = fine.data.slice(); run(data, fr0, fr1, fc0, fc1); }
  if (t) patchLast.set(fine.data, { id: t.id, gk, fc0, fc1, fr0, fr1, out: new WeakRef(data) });
  return { ...fine, data };
}
/** applyDelta 上一回的结果，按细场的数组记：id＝那一回用的粗格输入的记号，gk＝两份几何，fc0..fr1＝那一回的补丁窗。
    结果只弱引用着——它在屏上就一直在；留着强引用，换下来的旧工作档每份都多拖一张整幅的合成场 */
const patchLast = new WeakMap<Float32Array, { id: object; gk: string; fc0: number; fc1: number; fr0: number; fr1: number; out: WeakRef<Float32Array> }>();

/** 默认高程标定：1 抽象单位 = 2000 米（雪线 0.82≈1640m、示意山 0.9≈1800m 的合理观感） */
export function elevUnitM(meta: Meta | undefined): number {
  return +((meta || {}).elevUnitM as number) || 2000;
}
/** 一枚高程涂改的幅度上限（米，正负同值；画抬升的目标峰高同用它）：宽过地球（珠峰 8.8 km、马里亚纳 11 km）与火星奥林帕斯山（约 22 km）的起伏。
    外来档的荒谬值（如 1e20）超限即钳边，不带进高程场、等高线与侵蚀 */
export const DH_MAX_M = 30000;
/** 涂改的生效幅度（抽象单位）：非数＝0，超出 ±DH_MAX_M 钳边。读端（高程场 / 侵蚀门 / 侵蚀输入）一律经此取值——各读各的就不再逐位同判 */
export function dhOf(o: { dh?: unknown }, meta: Meta | undefined): number {
  const cap = DH_MAX_M / elevUnitM(meta), v = +(o.dh as number) || 0;
  return v > cap ? cap : v < -cap ? -cap : v;
}
/** 画抬升生效的图（v2 战略图）：高程笔在这里画目标峰高与目标盆底、读端只在这里读 upliftOverrides。笔、读端与校验同判 */
export const upliftOn = (meta: Meta | undefined): boolean => isGen2(meta) && (meta as Meta).mapKind !== "tactical";
/** 导入高程建的战略图：造山在这里点「应用」就写成高程与地貌涂改（core/raise），不留目标，也没有造盆地 */
export const raiseOn = (meta: Meta | undefined): boolean => (meta || {}).terrain === "snapshot" && (meta as Meta).mapKind !== "tactical";
/** 高程页能涂造山目标的图 */
export const aimOn = (meta: Meta | undefined): boolean => upliftOn(meta) || raiseOn(meta);
/** 当年生效的画抬升栅到网格（格号升序；同格峰取最大、盆取最小，一格既有峰又有盆按盆；坏值跳过、超限钳到 ±DH_MAX_M）。
    不生效的图或一格没有＝null；没有盆时不带 fidx / floorM */
export function upliftCells(meta: Meta | undefined, ups: UpliftOverride[] | undefined, grid: FieldGeom, yearNow: number): UpliftCells | null {
  if (!ups || !ups.length || !aimOn(meta)) return null;
  const pk = new Map<number, number>(), fl = new Map<number, number>();
  for (const o of ups) {
    if (!isFinite(o.lon) || !isFinite(o.lat) || !activeAt(o, yearNow)) continue;
    const p = +(o.peakM as number), f = typeof o.floorM === "number" ? o.floorM : NaN, isP = p > 0;
    if (isP === isFinite(f)) continue;
    const v = isP ? Math.min(p, DH_MAX_M) : Math.max(-DH_MAX_M, Math.min(DH_MAX_M, f)), rc = stampRect(o, grid);
    if (rc) for (let r = rc.r0; r <= rc.r1; r++) for (let c = rc.c0; c <= rc.c1; c++) {
      const i = r * grid.cols + c;
      if (isP) { if (!(pk.get(i)! >= v)) pk.set(i, v); } else if (!(fl.get(i)! <= v)) fl.set(i, v);
    }
  }
  for (const i of fl.keys()) pk.delete(i);
  if (!pk.size && !fl.size) return null;
  const idx = Int32Array.from(pk.keys()).sort(), out: UpliftCells = { idx, peakM: Float64Array.from(idx, i => pk.get(i)!) };
  if (fl.size) { const fidx = Int32Array.from(fl.keys()).sort(); out.fidx = fidx; out.floorM = Float64Array.from(fidx, i => fl.get(i)!); }
  return out;
}
/** 涂了还没应用的造山 / 造盆地目标的图上示意：三类格的行程（peak 要长山 / floor 要压盆 / erase 已应用的目标被擦掉）与每片连通区的标注 */
export interface UpliftMarks {
  runs: Record<"peak" | "floor" | "erase", number[]>;   // [行, 起列, 长, …]，行列按 grid
  labels: { lon: number; lat: number; kind: "peak" | "floor" | "erase"; m: number }[];   // 落在区内离重心最近的格心；m＝区内最高峰 / 最低盆底（erase 为 0）
}
/** 草稿与已应用的那份逐格比（都栅到 grid、只看当年生效的）：一样的格不标；没有不同＝null */
export function upliftDraftMarks(meta: Meta | undefined, applied: UpliftOverride[] | undefined, draft: UpliftOverride[] | undefined, grid: FieldGeom, yearNow: number): UpliftMarks | null {
  if (!draft || !aimOn(meta)) return null;
  const { cols, rows, bb, step } = grid, kind = new Uint8Array(cols * rows), val = new Float64Array(cols * rows);   // kind：1 peak / 2 floor / 3 erase
  const A = upliftCells(meta, applied, grid, yearNow), D = upliftCells(meta, draft, grid, yearNow);
  const was = new Map<number, number>(), wasF = new Map<number, number>();   // 已应用的：格 → 峰高 / 格 → 盆底；草稿里对上的逐个划掉，剩下的就是被擦的
  if (A) { A.idx.forEach((i, k) => was.set(i, A.peakM[k])); if (A.fidx) A.fidx.forEach((i, k) => wasF.set(i, A.floorM![k])); }
  let any = false;
  if (D) {
    D.idx.forEach((i, k) => { if (was.get(i) !== D.peakM[k]) { kind[i] = 1; val[i] = D.peakM[k]; any = true; } was.delete(i); wasF.delete(i); });
    if (D.fidx) D.fidx.forEach((i, k) => { if (wasF.get(i) !== D.floorM![k]) { kind[i] = 2; val[i] = D.floorM![k]; any = true; } was.delete(i); wasF.delete(i); });
  }
  for (const i of [...was.keys(), ...wasF.keys()]) { kind[i] = 3; any = true; }
  if (!any) return null;
  const NAME = ["", "peak", "floor", "erase"] as const, runs: UpliftMarks["runs"] = { peak: [], floor: [], erase: [] }, labels: UpliftMarks["labels"] = [];
  for (let r = 0; r < rows; r++) for (let c = 1, c0 = 0; c <= cols; c++) {
    const k0 = kind[r * cols + c0];
    if (c === cols || kind[r * cols + c] !== k0) { if (k0) runs[NAME[k0] as "peak" | "floor" | "erase"].push(r, c0, c - c0); c0 = c; }
  }
  /* 每片四邻连通、同类的区一个标注：洪泛时累计重心与极值，落点取区内离重心最近的格 */
  const seen = new Uint8Array(cols * rows), stack: number[] = [];
  for (let s = 0; s < kind.length; s++) {
    if (!kind[s] || seen[s]) continue;
    const k = kind[s], cellsOf: number[] = [];
    let sx = 0, sy = 0, ext = k === 2 ? Infinity : -Infinity;
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop()!, r = (i / cols) | 0, c = i - r * cols;
      cellsOf.push(i); sx += c; sy += r;
      if (k === 1 ? val[i] > ext : k === 2 && val[i] < ext) ext = val[i];
      for (const j of [r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1, c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1])
        if (j >= 0 && kind[j] === k && !seen[j]) { seen[j] = 1; stack.push(j); }
    }
    const mx = sx / cellsOf.length, my = sy / cellsOf.length;
    let best = cellsOf[0], bd = Infinity;
    for (const i of cellsOf) { const r = (i / cols) | 0, c = i - r * cols, d = (c - mx) * (c - mx) + (r - my) * (r - my); if (d < bd) { bd = d; best = i; } }
    const br = (best / cols) | 0, bc = best - br * cols;
    labels.push({ lon: bb.lonMin + (bc + 0.5) * step, lat: bb.latMin + (br + 0.5) * step, kind: NAME[k] as "peak" | "floor" | "erase", m: k === 3 ? 0 : ext });
  }
  return { runs, labels };
}
/** 画盆地的目标盆底预设（米）：可以低于海面；表单另有数字框 */
export const UPLIFT_FLOORS_M = [-400, -100, 100, 300, 600, 1000];
/** 画抬升的目标峰高预设（米）：表单另有数字框，预设之外的值照样能画 */
export const UPLIFT_PEAKS_M = [500, 1000, 2000, 3000, 5000, 8000];
/** 生效的每笔米数：chosen≤0/缺省＝本图种的自动档（core/scale 的 heightAutoM）；
    显式值钳到本图种幅度档的首项——换图后残留的另一图种档位不至于越下限。 */
export function heightStepM(meta: Meta | undefined, chosen: number): number {
  const P = scaleProfile(meta);
  if (!(chosen > 0)) return P.heightAutoM;
  return Math.max(P.heightStepsM[0], chosen);
}


/** 等高距的场统计：陆格坡度 75 分位（米/米）与陆地高程范围（米，p1～p99）。rect＝只统计这片场格（半开 [c0,c1)×[r0,r1)，缺省整场；
    渲染器按视口窗取坡度）；按（场, rect）缓存，窗变才重算。 */
export interface ContourStats { slope75: number; rangeM: number }
export interface FieldRect { c0: number; r0: number; c1: number; r1: number }
const statsMemo = new WeakMap<ElevField, Map<string, ContourStats>>();
/** a[0..n) 里第 k 小（0 起）＝排序后的 a[k]，quickselect 原地分划：整场排两次 65536 个数要 30 ms，落地那一帧扛不起 */
function kth(a: Float64Array, n: number, k: number): number {
  let lo = 0, hi = n - 1;
  while (hi > lo) {
    const p = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < p) i++;
      while (a[j] > p) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
  }
  return a[k];
}
const STATS_MEMO_MAX = 64;
export function contourStats(field: ElevField, grid: Grid, wsurf: Float32Array, meta: Meta | undefined, rect?: FieldRect): ContourStats {
  const { cols, rows, step, data, bb } = field;
  const cA = rect ? Math.max(0, rect.c0) : 0, cB = rect ? Math.min(cols, rect.c1) : cols;
  const rA = rect ? Math.max(0, rect.r0) : 0, rB = rect ? Math.min(rows, rect.r1) : rows;
  const key = rect ? `${cA},${rA},${cB},${rB}` : "";
  let memo = statsMemo.get(field);
  if (!memo) statsMemo.set(field, memo = new Map());
  const hit = memo.get(key);
  if (hit) return hit;
  const { kmx, kmy } = kmPerDegXY(meta, bb);
  const unit = elevUnitM(meta), mx = step * kmx * 1000, my = step * kmy * 1000;   // 米/场格
  const stride = Math.max(1, Math.ceil(Math.sqrt(Math.max(0, cB - cA) * Math.max(0, rB - rA) / 65536)));   // 抽样 ≤ 65536 点
  const cap = (Math.ceil(Math.max(0, cB - cA) / stride) + 1) * (Math.ceil(Math.max(0, rB - rA) / stride) + 1);
  const slopes = new Float64Array(cap), elevs = new Float64Array(cap);
  let n = 0;
  for (let r = rA + (stride >> 1); r < rB; r += stride) {
    const gr = Math.max(0, Math.min(grid.rows - 1, Math.floor((bb.latMin + (r + 0.5) * step - grid.bb.latMin) / grid.step)));
    const r0 = Math.max(0, r - 1), r1 = Math.min(rows - 1, r + 1);
    for (let c = cA + (stride >> 1); c < cB; c += stride) {
      const gc = Math.max(0, Math.min(grid.cols - 1, Math.floor((bb.lonMin + (c + 0.5) * step - grid.bb.lonMin) / grid.step)));
      const e = data[r * cols + c];
      if (e < wsurf[gr * grid.cols + gc] - 0.02) continue;   // 水格不计（判据同渲染器的等高线门）
      const c0 = Math.max(0, c - 1), c1 = Math.min(cols - 1, c + 1);
      const gx = (data[r * cols + c1] - data[r * cols + c0]) * unit / ((c1 - c0) * mx);
      const gy = (data[r1 * cols + c] - data[r0 * cols + c]) * unit / ((r1 - r0) * my);
      slopes[n] = Math.hypot(gx, gy); elevs[n] = e * unit; n++;
    }
  }
  let st: ContourStats = { slope75: 0, rangeM: 0 };
  if (n) st = { slope75: kth(slopes, n, Math.floor(0.75 * (n - 1))), rangeM: kth(elevs, n, Math.floor(0.99 * (n - 1))) - kth(elevs, n, Math.floor(0.01 * (n - 1))) };
  if (memo.size >= STATS_MEMO_MAX) memo.delete(memo.keys().next().value!);
  memo.set(key, st);
  return st;
}

/** 等高距法则的阈值：75 分位坡度处首曲线线距不小于 CONTOUR_PX 个 CSS 像素；整幅陆地高程范围至少容下 CONTOUR_LEVELS 级；
    在细档上时下限要超过它 CONTOUR_HYST 倍才升档（迟滞）。8 → 12 px 与单系取档均为 2026-09-21 用户按候选截图拍板。 */
export const CONTOUR_PX = 12, CONTOUR_LEVELS = 4, CONTOUR_HYST = 1.15;
/* 1-2-5 阶梯（米）：≥x 的最小档 / ≤x 的最大档，都不低于地板 floorM——地板本身也算一档（哪怕不在 1-2-5 上）。
   decade 防 Math.log10 的 1 ULP 误差（log10(1000) 在 V8 是 2.9999…）。 */
function decade(x: number): number {
  let b = 10 ** Math.floor(Math.log10(x));
  if (b > x) b /= 10; else if (b * 10 <= x) b *= 10;
  return b;
}
function ladderUp(x: number, floorM: number): number {
  if (x <= floorM) return floorM;
  const b = decade(x);
  for (const m of [1, 2, 5, 10]) if (m * b >= x * (1 - 1e-9)) return Math.max(floorM, m * b);
  return 10 * b;
}
function ladderDown(x: number, floorM: number): number {
  if (x <= floorM) return floorM;
  const b = decade(x);
  let v = b;
  for (const m of [1, 2, 5, 10]) if (m * b <= x * (1 + 1e-9)) v = m * b;
  return Math.max(floorM, v);
}
/** 最细等高距（米）：本图 contourM，缺键或非正＝10——自适应等距的地板 */
export function contourFloorM(meta: Meta | undefined): number {
  const v = +((meta || {}).contourM as number);
  return v > 0 ? v : 10;
}
/** 缩放与地势自适应的等高距：m 米、v 抽象单位；任一时刻只有一套线系（换档在跨过判据的那一刻跳一次）。
    法则：地板 contourM（缺省 10）> 上限 高程范围÷CONTOUR_LEVELS > 下限 CONTOUR_PX×坡度₇₅×米/像素，取 1-2-5 阶梯上 ≥ 下限的最小档；
    粗档装不下四级就留细档；下限越过上限（陡坡 / 整幅视角）＝上限向下吸附。stats 为 null（还没有场）按坡度 0.2、范围无穷。
    prevM＝上一帧的档（米）：正在细档上时，下限要超过它 CONTOUR_HYST 倍才升档（降档在下限跌回细档时）——统计量随视口小幅漂移不来回跳。 */
export interface ContourStep { m: number; v: number }
export function contourStepFor(degPerPx: number, meta: Meta | undefined, stats: ContourStats | null, prevM?: number): ContourStep {
  const m = meta || {};
  const floorM = contourFloorM(m);
  const mPerPx = Math.max(1e-9, degPerPx) * kmPerDeg(m) * 1000;
  const lowM = Math.max(floorM, CONTOUR_PX * (stats ? stats.slope75 : 0.2) * mPerPx);
  const capM = Math.max(floorM, (stats ? stats.rangeM : Infinity) / CONTOUR_LEVELS);
  const out = (mm: number): ContourStep => ({ m: mm, v: mm / elevUnitM(m) });
  if (lowM >= capM) return out(ladderDown(capM, floorM));
  const lo = ladderDown(lowM, floorM), hi = ladderUp(lowM, floorM);
  return out(hi > capM || lowM <= lo * (prevM === lo ? CONTOUR_HYST : 1) * (1 + 1e-9) ? lo : hi);   // 1e-9 同阶梯函数：下限恰在档上时浮点不许把它挤上去
}

/** 间曲线 / 助曲线（基本等高距的 1/2 与 1/4，测绘规范里的补充等高线）：只在上一级线距 ≥ 这些像素数处浮现——
    平缓地补出微地形、山区不添乱。线距按 ±10 px 差分的**粗坡**估（局部梯度被侵蚀微起伏放大几十倍，按它算平地永远开不了门）；
    虚线节距按屏幕像素、相位锚世界坐标（平移不爬动）。GL 与 CPU 各自内联同一组数，两端同式。 */
export const SUP_LO_PX = 28, SUP_HI_PX = 56, SUP_DASH_PX = 16;

/* —— 连续高程基底（渲染层，粗格，抽象单位）——
   类型阶梯不再直接当基底：山地 0.9 与平原 0.16 在一格（战术 100 m）内完成＝65° 的悬崖圈，
   湖面 −0.35 与岸格 0.06 同理。基底按三条规则出：
   ① auto 模式的格若与生成器的地貌一致，取生成器连续高程 elevFromGenH（分类阈值同源）；
   ② 其余取类型值，再按山前最大坡 BASE_SLOPE_DEG 做下包络，台阶展成山前带、小山体自然矮；
   ③ 包络之上按 BASE_BLUR_KM 做物理尺度模糊，**再补一次包络**：包络单独作用时涂改块恰是平顶锥，
      块缘那道折角是「同心圆蛋糕」的外圈；模糊把折角摊成缓肩。半径按公里定＝战术细格上生效
      （0.6 km≈6 格）、战略 6.67 km 格上不足一格自动退化为不做。
      ⚠ 半径只取山前带宽（≈5.5 km）的一成——大了会连宏观一起吃掉：σ=1.5 km 时 auto 图 14 km 的
      主特征衰减两成、3 km 见方的山地块塌到接近平原（实测踩过）。**平顶是台地的另一半病根，
      归起伏模型治，不归模糊**。
      ⚠ 补的那次包络专治「模糊把海岸线抬起来」：0 与 0.16 在岸线两侧对称平均＝岸格凭空抬到 80 m，
      而包络从水格算起恒压回 ≤ 每格坡上限；它只降不升，块内（离水远）分毫不动。
   ④ 水格自岸边起按海床坡 SEABED_SLOPE_DEG 向外变深，深度与地板都从**所属水体的水面**算起
      （见 waterSurfaceOf）：海的水面是 0＝逐位同旧式，内陆湖的水面在岸线高度上。
   ⚠ 只改基底不改分类；水格恒 ≤ 水面 + SHORE_E＝渲染端「低于水面即水」的判据成立。 */
export const BASE_SLOPE_DEG = 15, SEABED_SLOPE_DEG = 3, BASE_BLUR_KM = 0.6;
export { NO_WATER, SHORE_E, SHORE_LAND, WATER_EPS };
/** 生成器连续高程 h → 抽象高程：分段线性，各地貌带的均值落回类型值（平原 0.16 / 丘陵 0.5 / 山地 0.9） */
export function elevFromGenH(h: number, meta: Meta | undefined): number {
  const sea = genSeaLevel(meta);
  const seg = (h0: number, e0: number, h1: number, e1: number): number => e0 + (e1 - e0) * (h - h0) / (h1 - h0);
  if (h < sea) return Math.max(-0.35, seg(sea - 0.12, -0.35, sea, SHORE_E));
  if (h < sea + GEN_COAST_BAND) return seg(sea, 0, sea + GEN_COAST_BAND, 0.06);
  if (h < GEN_HILL) return seg(sea + GEN_COAST_BAND, 0.06, GEN_HILL, 0.26);
  if (h < GEN_MOUNTAIN) return seg(GEN_HILL, 0.26, GEN_MOUNTAIN, 0.74);
  return seg(GEN_MOUNTAIN, 0.74, 1, 1.06);
}

/* 生成器连续场按几何记忆（与 grid.seedMemo 同键思路）：涂改不改它，每笔重建只重算包络 */
let genHMemo: { key: string; h: Float32Array } | null = null;
function genHField(m: Meta, grid: FieldGeom): Float32Array {
  const { bb, step, cols, rows } = grid;
  const key = `${bb.lonMin},${bb.latMin},${bb.lonMax},${bb.latMax}|${step}|${cols}x${rows}|${(m.genSeed as number) ?? ""}|${m.genStyle || ""}`;
  if (genHMemo && genHMemo.key === key) return genHMemo.h;
  const h = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) h[r * cols + c] = genHeightAt(m, bb.lonMin + (c + 0.5) * step, bb.latMin + (r + 0.5) * step);
  genHMemo = { key, h };
  return h;
}
/** 8 邻倒角下包络（前向 + 后向两趟即收敛）：b[i] = min(b[i], b[j] + 代价)，代价按轴向距离给。
    邻格的值留在局部变量里少读内存（出界的记 Infinity）；刚写下的那一格要取 fround——下一格读到的是存进数组之后的单精度值。 */
function chamferMin(b: Float32Array, cols: number, rows: number, cx: number, cy: number, cd: number): void {
  const L = cols - 1, fr = Math.fround;
  for (let r = 0; r < rows; r++) {
    const o = r * cols, u0 = o - cols;
    let ul = Infinity, u = r > 0 ? b[u0] : Infinity, ur = r > 0 && L > 0 ? b[u0 + 1] : Infinity, left = Infinity;
    for (let c = 0; c < cols; c++) {
      left = fr(Math.min(Math.min(b[o + c], left + cx), Math.min(u + cy, Math.min(ul + cd, ur + cd))));
      b[o + c] = left;
      ul = u; u = ur; ur = r > 0 && c + 2 < cols ? b[u0 + c + 2] : Infinity;
    }
  }
  for (let r = rows - 1; r >= 0; r--) {
    const o = r * cols, d0 = o + cols, lo = r < rows - 1;
    let dr = Infinity, d = lo ? b[d0 + L] : Infinity, dl = lo && L > 0 ? b[d0 + L - 1] : Infinity, right = Infinity;
    for (let c = L; c >= 0; c--) {
      right = fr(Math.min(Math.min(b[o + c], right + cx), Math.min(d + cy, Math.min(dr + cd, dl + cd))));
      b[o + c] = right;
      dr = d; d = dl; dl = lo && c - 2 >= 0 ? b[d0 + c - 2] : Infinity;
    }
  }
}
/** 分离式方框模糊三趟（≈高斯 σ≈r+0.5）：边缘钳制延伸、就地改写；r<1 直接返回＝粗格图不动。
    每行、每列各是一个滑动和，先加进窗的、再减出窗的。纵向按行走、每列留一个和（S）只为少跳内存——
    同一列里加减的次序不许变，变了和的舍入跟着变，基面差一位。 */
function boxBlur3(f: Float32Array, cols: number, rows: number, r: number): void {
  if (r < 1) return;
  const tmp = new Float32Array(f.length), w = 2 * r + 1, S = new Float64Array(cols), L = cols - 1, B = rows - 1;
  const xa = Math.min(cols, r), xb = Math.max(xa, L - r);   // [xa, xb)：窗的两头都不出界
  for (let p = 0; p < 3; p++) {
    for (let y = 0; y < rows; y++) {   // 横向
      const o = y * cols;
      let s = 0, x = 0;
      for (let k = -r; k <= r; k++) s += f[o + (k < 0 ? 0 : k > L ? L : k)];
      for (; x < xa; x++) { tmp[o + x] = s / w; s += f[o + (x + r + 1 > L ? L : x + r + 1)] - f[o]; }
      for (; x < xb; x++) { tmp[o + x] = s / w; s += f[o + x + r + 1] - f[o + x - r]; }
      for (; x < cols; x++) { tmp[o + x] = s / w; s += f[o + L] - f[o + (x - r < 0 ? 0 : x - r)]; }
    }
    S.fill(0);                         // 纵向
    for (let k = -r; k <= r; k++) { const o = (k < 0 ? 0 : k > B ? B : k) * cols; for (let x = 0; x < cols; x++) S[x] += tmp[o + x]; }
    for (let y = 0; y < rows; y++) {
      const o = y * cols, a = (y + r + 1 > B ? B : y + r + 1) * cols, z = (y - r < 0 ? 0 : y - r) * cols;
      for (let x = 0; x < cols; x++) { const s = S[x]; f[o + x] = s / w; S[x] = s + (tmp[a + x] - tmp[z + x]); }
    }
  }
}

/* —— 水面高程（粗格）——
   连通水体（4 邻）逐个定水面：碰到图幅边、或含生成器定为海的格（seaSeed）的算海，恒钉在海平面 0（既有海图逐位不变）；
   其余算内陆湖，水面取岸线最低陆地类型高程——水从最低处溢走，站不到比它更高的位置。
   meta.outside==="land"（图幅外是陆地）时无海可言，被图幅切开的湖也按湖算。
   ⚠ 陆格也记一份（相邻水体水面取最小、无水邻＝0；画的盆地里无水邻＝NO_WATER，那里的干地可以低于海面）：渲染端按格最近取，湖面不晕开一格则
     湖岸线被粗格边切成方块；取最小＝夹在高低两湖之间的陆地不被高的那个淹掉。 */
function waterSurfaceOf(t: Float32Array, water: Uint8Array, tp: WaterTopo, inland: boolean, seaSeed: Uint8Array | null, dry: Uint8Array | null): { ws: Float32Array; bodies: WaterBodies } {
  const { cols, rows, lab, edge, rim } = tp, n = cols * rows, nb = edge.length;
  const sea = new Uint8Array(nb), lo = new Float64Array(nb).fill(Infinity), surf = new Float64Array(nb);
  if (!inland) sea.set(edge);
  if (seaSeed && nb) for (let i = 0; i < n; i++) if (seaSeed[i] && lab[i] >= 0) sea[lab[i]] = 1;
  for (let k = 0; k < rim.length; k++) {   // 岸线最低的陆格：只有岸格挨得着水
    const j = rim[k], c = j % cols, v = t[j];
    if (c > 0 && lab[j - 1] >= 0) lo[lab[j - 1]] = Math.min(lo[lab[j - 1]], v);
    if (c < cols - 1 && lab[j + 1] >= 0) lo[lab[j + 1]] = Math.min(lo[lab[j + 1]], v);
    if (j >= cols && lab[j - cols] >= 0) lo[lab[j - cols]] = Math.min(lo[lab[j - cols]], v);
    if (j + cols < n && lab[j + cols] >= 0) lo[lab[j + cols]] = Math.min(lo[lab[j + cols]], v);
  }
  for (let b = 0; b < nb; b++) {
    if (sea[b] || !isFinite(lo[b])) sea[b] = 1; else surf[b] = lo[b];   // 整幅皆水（无岸）同样按海平面
  }
  const ws = new Float32Array(n);
  if (dry) for (let i = 0; i < n; i++) if (dry[i] && !water[i]) ws[i] = NO_WATER;
  if (nb) for (let i = 0; i < n; i++) if (lab[i] >= 0) ws[i] = surf[lab[i]];
  for (let k = 0; k < rim.length; k++) {
    const i = rim[k], r = (i / cols) | 0, c = i - r * cols;
    let v = Infinity;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
      if (lab[nr * cols + nc] >= 0) v = Math.min(v, surf[lab[nr * cols + nc]]);
    }
    ws[i] = v;
  }
  return { ws, bodies: { lab, sea, surf: Float32Array.from(surf) } };
}
/** 连通水体（4 邻）：lab＝每格所属水体号（陆格 −1），sea＝该水体算海（水面钉 0），surf＝不看高程涂改时的水面 */
interface WaterBodies { lab: Int32Array; sea: Uint8Array; surf: Float32Array }
/** 水域掩码定下来的那些量（按掩码数组记忆，数组都只读）：lab＝连通水体号（4 邻，陆格 −1），edge＝各水体碰不碰图幅边，
    rim＝岸格（八邻里有水的陆格，格号升序），dist＝水格到最近陆格的距离（按格距的三个代价记） */
interface WaterTopo { cols: number; rows: number; lab: Int32Array; edge: Uint8Array; rim: Int32Array; dist: { cx: number; cy: number; cd: number; d: Float32Array } | null }
const topoMemo = new WeakMap<Uint8Array, WaterTopo>();
export function waterTopo(water: Uint8Array, cols: number, rows: number): WaterTopo {
  const hit = topoMemo.get(water);
  if (hit && hit.cols === cols && hit.rows === rows) return hit;
  const n = cols * rows, lab = new Int32Array(n).fill(-1), edge: number[] = [], st: number[] = [], rim: number[] = [];
  const DR = [0, 0, 1, -1], DC = [1, -1, 0, 0];
  for (let s0 = 0; s0 < n; s0++) {
    if (!water[s0] || lab[s0] >= 0) continue;
    const id = edge.length;
    let e = 0;
    lab[s0] = id; st.push(s0);
    while (st.length) {
      const i = st.pop()!, r = (i / cols) | 0, c = i % cols;
      if (r === 0 || c === 0 || r === rows - 1 || c === cols - 1) e = 1;
      for (let k = 0; k < 4; k++) {
        const nr = r + DR[k], nc = c + DC[k];
        if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
        const j = nr * cols + nc;
        if (water[j] && lab[j] < 0) { lab[j] = id; st.push(j); }
      }
    }
    edge.push(e);
  }
  if (edge.length) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (water[r * cols + c]) continue;
    let near = false;
    for (let dr = -1; dr <= 1 && !near; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nc >= 0 && nr < rows && nc < cols && water[nr * cols + nc]) { near = true; break; }
    }
    if (near) rim.push(r * cols + c);
  }
  const tp: WaterTopo = { cols, rows, lab, edge: Uint8Array.from(edge), rim: Int32Array.from(rim), dist: null };
  topoMemo.set(water, tp);
  return tp;
}
/** 水格到最近陆格的距离（陆格 0；同一份掩码、同一组代价只算一次） */
function shoreDist(tp: WaterTopo, water: Uint8Array, cx: number, cy: number, cd: number): Float32Array {
  const hit = tp.dist;
  if (hit && hit.cx === cx && hit.cy === cy && hit.cd === cd) return hit.d;
  const d = new Float32Array(water.length);
  for (let i = 0; i < d.length; i++) if (water[i]) d[i] = Infinity;
  chamferMin(d, tp.cols, tp.rows, cx, cy, cd);
  tp.dist = { cx, cy, cd, d };
  return d;
}

/* —— 按 Grid 实例记忆的派生场（水域掩码 / 基底与水面 / 基底+起伏）——
   ⚠ 键是 Grid 的引用，值却还读 meta：调用方须保证一个 Grid 实例只与一份 meta 配对
   （host 按 terrMetaKey 换键即换 Grid），否则改「图幅外」「起伏」后旧场还魂。数组都是共享只读的。 */
const waterMemo = new WeakMap<Grid, Uint8Array>();
let waterLast: { cols: number; rows: number; w: Uint8Array } | null = null;
/** 两个等长的 Float32Array 逐位相同（按位型比：+0 与 −0 不算同，NaN 的位型对上才算同） */
export function sameBits(a: Float32Array, b: Float32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
/** 每格水域掩码（1＝地貌 water）：基底、起伏钳制、侵蚀输入与水面标高共用一份，别各自再扫一遍 terrainProps。
    内容与上一份相同的新 Grid 拿到的就是上一份那个数组：地貌笔每个 move 换一个 Grid，没动到水的，按掩码记的量都不重算 */
export function waterMask(grid: Grid): Uint8Array {
  let w = waterMemo.get(grid);
  if (w) return w;
  const { cols, rows, cells } = grid;
  w = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const row = cells[r], o = r * cols;
    let last = "", v = 0;   // 一行里连着的同一个串只查一次表
    for (let c = 0; c < cols; c++) { const s = row[c]; if (s !== last) { last = s; v = terrainProps(s).lf === "water" ? 1 : 0; } w[o + c] = v; }
  }
  const p = waterLast;
  let same = !!p && p.cols === cols && p.rows === rows;
  for (let i = 0; same && i < w.length; i++) if (w[i] !== p!.w[i]) same = false;
  if (same) w = p!.w; else waterLast = { cols, rows, w };
  waterMemo.set(grid, w);
  return w;
}
interface BaseFields { base: Float32Array; wsurf: Float32Array; bodies: WaterBodies }
const baseMemo = new WeakMap<Grid, BaseFields>();
/** 连续高程基底（同一 Grid 实例按引用记忆：一次重建里 buildElevField 与 erodeInput 各取一次） */
export function baseElev(meta: Meta | undefined, grid: Grid): Float32Array { return baseFields(meta, grid).base; }
/** 不看高程涂改时的每格水面（海 0 / 内陆湖在岸线类型高程；陆格取相邻水体水面）：连续基底的参照。
    ⚠ 屏上与侵蚀用的水面取 buildSurface 的 wsurf（湖面随岸边的涂改变）——拿这份去判水陆，涂过岸的湖就对不上高程场。 */
export function waterSurface(meta: Meta | undefined, grid: Grid): Float32Array { return baseFields(meta, grid).wsurf; }
/** 图廓上按海算（水面恰为 0）的水格数；v2 图与「图幅外＝陆地」的图恒 0——前者的海由生成器定，后者碰图廓的水都按湖算 */
export function edgeSeaCells(meta: Meta | undefined, grid: Grid, wsurf: Float32Array): number {
  if (isGen2(meta) || (meta && meta.outside === "land")) return 0;
  const { cols, rows } = grid;
  let n = 0;
  const one = (r: number, c: number) => { const t = grid.cells[r][c]; if (t && terrainProps(t).lf === "water" && wsurf[r * cols + c] === 0) n++; };
  for (let c = 0; c < cols; c++) { one(0, c); if (rows > 1) one(rows - 1, c); }
  for (let r = 1; r < rows - 1; r++) { one(r, 0); if (cols > 1) one(r, cols - 1); }
  return n;
}
function baseFields(meta: Meta | undefined, grid: Grid): BaseFields {
  const hit = baseMemo.get(grid);
  if (hit) return hit;
  const m = meta || {};
  const { bb, step, cols, rows, cells } = grid, n = cols * rows;
  const kmd = kmPerDeg(m);
  const cosc = lonCos(m, (bb.latMin + bb.latMax) / 2);
  const dxKm = step * kmd * cosc, dyKm = step * kmd, ddKm = Math.hypot(dxKm, dyKm);
  const U = elevUnitM(m);
  const gLand = Math.tan(BASE_SLOPE_DEG * Math.PI / 180) * 1000 / U;   // 抽象/km
  const K: BaseK = { cols, rows, lx: gLand * dxKm, ly: gLand * dyKm, ld: gLand * ddKm, dx: dxKm, dy: dyKm, dd: ddKm,
    gSea: Math.tan(SEABED_SLOPE_DEG * Math.PI / 180) * 1000 / U, blur: Math.round(BASE_BLUR_KM / Math.max(dxKm, dyKm)) };
  /* v2：中尺度到了，基底与派生地类都取它（地类随中尺度基底重判）；没到取宏观那份 */
  const v2 = isGen2(m) ? gen2Fine(m, grid) : null, vb = v2 ? (grid.meso ? grid.meso.base : v2.base) : null, vc = grid.meso ? grid.meso.cls : null;
  const gen = m.terrain === "auto" && !v2 ? genHField(m, grid) : null;
  const t = new Float32Array(n), water = waterMask(grid), tp = waterTopo(water, cols, rows), wet = tp.edge.length > 0;
  for (let r = 0; r < rows; r++) {
    const row = cells[r];
    let last = "", p = terrainProps(last);   // 一行里连着的同一个串只查一次表
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c, s = row[c];
      if (s !== last) { last = s; p = terrainProps(s); }
      t[i] = p.elev;
      if (gen && genLandformOf(gen[i], m) === p.lf) t[i] = elevFromGenH(gen[i], m);
      else if (v2 && LANDFORM_ORDER[vc ? (vc[i] / ECO_ORDER.length) | 0 : v2.lf[i]] === p.lf) t[i] = vb![i];   // 没被涂过（现类型＝派生类型）取 v2 基底
    }
  }
  /* 海的种子：v2 是生成器的海格（没被涂成别的）——整球图与「图幅外＝陆地」下碰图幅边判不出海；
     母图快照由快照定（没被涂成别的的海格），碰图幅边不算——战术图切到一半的湖仍是湖 */
  const sn = grid.snap, src = sn ? sn.sea : v2 ? v2.sea : null;
  let seed: Uint8Array | null = null;
  if (src && wet) { seed = new Uint8Array(n); for (let i = 0; i < n; i++) if (src[i] && water[i]) seed[i] = 1; }
  const dry = grid.meso ? grid.meso.basin : null;
  const { ws, bodies } = waterSurfaceOf(t, water, tp, m.outside === "land" || !!sn, seed, dry);
  let b = baseOf(0, K, t, wet ? water : null, wet || dry ? ws : null, tp);
  /* 第二版的母图快照：换掉地貌的格的类型基面按「周围都是平原」另算、不低于平原——快照里的地类只是画面，它们的类型高度不往涂上去的地貌里渗。
     快照图没有生成器的底稿，t 就是类型表里的值，合成的那两份直接从它拼 */
  const sw = snapSwap(grid);
  if (sw) {
    const pe = terrainProps("plain").elev, ta = new Float32Array(n).fill(pe);
    for (let i = 0; i < n; i++) if (sw[i] || water[i]) ta[i] = t[i];
    const alt = baseOf(1, K, ta, wet ? water : null, wet ? waterSurfaceOf(ta, water, tp, m.outside === "land", null, null).ws : null, tp);
    /* 第三版：原是水的那些格另算一份、剩下的水也当平原——它们的底已是水面，再按近岸坡压一遍，涂山地与涂丘陵在离岸几公里内都被压成平地 */
    const fill = snapFill(grid);
    let alt2 = fill ? alt : null;   // 图上已经没有水：两份是同一份输入
    if (fill && wet) { const tb = new Float32Array(n).fill(pe); for (let i = 0; i < n; i++) if (sw[i]) tb[i] = t[i]; alt2 = baseOf(2, K, tb, null, null, tp); }
    b = b.slice();   // 主基面那份留在 baseOf 里给下一个 Grid 比，不能就地改
    for (let i = 0; i < n; i++) if (sw[i]) b[i] = Math.max(LANDFORM.plain.elev, fill && fill[i] ? alt2![i] : alt[i]);
  }
  /* 第四版快照的水格有床面数据：基底就是它（离快照水面多深，就在这片水的水面之下多深）。浅过 SHORE_E 的按它给，否则渲染端把水画成陆 */
  if (sn && sn.bed && sn.wl && wet) {
    b = b.slice();
    for (let i = 0; i < n; i++) { const d = water[i] ? (sn.bed[i] - sn.wl[i]) / U : NaN; if (d === d) b[i] = ws[i] + Math.min(SHORE_E, d); }
  }
  const out = { base: b, wsurf: ws, bodies };
  baseMemo.set(grid, out);
  return out;
}
/** 基面数值部分的常数：lx / ly / ld＝山前坡在横、纵、斜一步上的落差，dx / dy / dd＝一步的公里数，blur＝模糊半径（格） */
interface BaseK { cols: number; rows: number; lx: number; ly: number; ld: number; dx: number; dy: number; dd: number; gSea: number; blur: number }
/* 基面数值部分上一回的输入与结果（主基面、换地貌格的两份合成基面各一槽）：输入逐位相同就直接交出上一回的结果。
   地貌笔每个 move 换一个 Grid，类型高度没变的（只动了生态、合成基面里只多了平原）不必重算；交出去的数组只读。 */
const baseRuns: ({ K: BaseK; t: Float32Array; water: Uint8Array | null; ws: Float32Array | null; base: Float32Array } | null)[] = [null, null, null];
/**
 * 类型高度 → 连续基面：水格作源压山前坡的包络、模糊、再压一次包络，水格自岸边起按海床坡变深。
 * @param water 水域掩码；图上没有水格传 null
 * @param ws 与 t 成对的每格水面（waterSurfaceOf）；处处为 0 传 null
 */
function baseOf(slot: number, K: BaseK, t: Float32Array, water: Uint8Array | null, ws: Float32Array | null, tp: WaterTopo): Float32Array {
  const hit = baseRuns[slot], { cols, rows } = K, n = t.length;
  const sameK = !!hit && (Object.keys(K) as (keyof BaseK)[]).every(k => hit.K[k] === K[k]);
  if (hit && sameK && hit.water === water && !hit.ws === !ws && sameBits(hit.t, t) && (!ws || sameBits(hit.ws!, ws))) return hit.base;
  if (slot === 0 && !sameK) baseRuns[1] = baseRuns[2] = null;   // 换了图：合成基面那两槽不留
  const b = t.slice();
  if (water) for (let i = 0; i < n; i++) if (water[i]) b[i] = ws![i];
  chamferMin(b, cols, rows, K.lx, K.ly, K.ld);   // 陆地：水格作源（海=0，湖=湖面），坡不超山前坡
  boxBlur3(b, cols, rows, K.blur);               // 磨掉块缘折角（水格此刻是水面，随即被海床式覆盖）
  if (water) for (let i = 0; i < n; i++) if (water[i]) b[i] = ws![i];   // 补包络前把水源复位到水面（模糊抬过它们）
  chamferMin(b, cols, rows, K.lx, K.ly, K.ld);   // 补一次：只降不升，把被模糊抬起的岸线压回
  if (water) {
    const d = shoreDist(tp, water, K.dx, K.dy, K.dd);   // 水：到最近陆格的距离 km
    for (let i = 0; i < n; i++) if (water[i]) b[i] = Math.max(t[i], ws![i] - 0.35, ws![i] + SHORE_E - K.gSea * d[i]);
    else if (b[i] < ws![i]) b[i] = ws![i];       // 模糊后的陆地不许跌破身旁的水面（钳制参照系之约）
  } else if (ws) { for (let i = 0; i < n; i++) if (b[i] < ws[i]) b[i] = ws[i]; }
  else for (let i = 0; i < n; i++) if (b[i] < 0) b[i] = 0;
  baseRuns[slot] = { K, t, water, ws, base: b };
  return b;
}
const swapMemo = new WeakMap<Grid, Uint8Array | null>();
/** 第二版起的快照图上地貌被涂改换掉的陆格（1；按 Grid 记忆，一格都没有、或是第一版＝null） */
function snapSwap(grid: Grid): Uint8Array | null {
  const sn = grid.snap;
  if (!sn || !sn.v2) return null;
  const hit = swapMemo.get(grid);
  if (hit !== undefined) return hit;
  const { cols, rows, cells } = grid;
  let out: Uint8Array | null = null;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, a = cells[r][c], b = sn.cells[r][c];
    if (!sn.has[i] || a === b) continue;
    const lf = terrainProps(a).lf;
    if (lf !== "water" && lf !== terrainProps(b).lf) (out ||= new Uint8Array(cols * rows))[i] = 1;
  }
  swapMemo.set(grid, out);
  return out;
}
const fillMemo = new WeakMap<Grid, Uint8Array | null>();
/** 第三版快照图上原是水、被地貌笔换成陆地的格（snapSwap 的子集；按 Grid 记忆，一格都没有、或不是第三版＝null） */
function snapFill(grid: Grid): Uint8Array | null {
  const sn = grid.snap, sw = snapSwap(grid);
  if (!sn || !sn.v3 || !sn.wl || !sw) return null;
  const hit = fillMemo.get(grid);
  if (hit !== undefined) return hit;
  let out: Uint8Array | null = null;
  for (let i = 0; i < sw.length; i++) if (sw[i] && sn.wl[i] === sn.wl[i]) (out ||= new Uint8Array(sw.length))[i] = 1;
  fillMemo.set(grid, out);
  return out;
}
/** 岸格：八邻里有水的陆格（格号升序） */
const rimCells = (grid: Grid): Int32Array => waterTopo(waterMask(grid), grid.cols, grid.rows).rim;

/** 整幅高程场（行主序 rows×cols，与 grid.cells 对齐）。relief 与涂改全无 → 逐格 === 连续基底 baseElev。
    ⚠ 起伏与侵蚀细分场同走 core/relief 的同一采样器，只是参照细格取粗格边——粗帧与定形后的真形
    是同一套山系的两种解析度，换场时不再「换了张图」。 */
export function buildElevField(meta: Meta | undefined, hov: HeightOverride[] | undefined,
  grid: Grid, yearNow: number): Float32Array {
  return buildSurface(meta, hov, grid, yearNow).field;
}

/** 粗格高程场与它的水面（同一次计算，两者必须成对用） */
const hovCoverMemo = new WeakMap<object, { grid: Grid; len: number; year: number; m: Uint8Array }>();
/**
 * 被生效的高程涂改盖到的格（行主序，1＝盖到；没有涂改返 null）。结果只读。
 * 按涂改数组、长度、网格实例与年份记忆：增删涂改必须换新数组或改了长度，原地增删＝读到旧的覆盖。
 */
export function hovCover(meta: Meta | undefined, hov: readonly HeightOverride[] | undefined, grid: Grid, yearNow: number): Uint8Array | null {
  if (!hov || !hov.length) return null;
  const hit = hovCoverMemo.get(hov);
  if (hit && hit.grid === grid && hit.len === hov.length && hit.year === yearNow) return hit.m;
  const { cols } = grid, m = new Uint8Array(cols * grid.rows);
  for (const o of hov) {
    if (!activeAt(o, yearNow) || !dhOf(o, meta)) continue;
    const rc = stampRect(o, grid);
    if (rc) for (let r = rc.r0; r <= rc.r1; r++) m.fill(1, r * cols + rc.c0, r * cols + rc.c1 + 1);
  }
  hovCoverMemo.set(hov, { grid, len: hov.length, year: yearNow, m });
  return m;
}

const bedDepthMemo = new WeakMap<Grid, { hov: readonly HeightOverride[] | undefined; len: number; year: number; d: Float32Array }>();
/**
 * 水格的水深（米，行主序）：只有存了床面的快照（第四版）给得出，别的图返 null。高程涂改把床面抬高或挖低多少，水就浅或深多少；
 * 抬出水面的 ≤ 0。陆格与没有床面数据的水格是 NaN。结果只读，按网格、涂改数组、长度与年份记忆。
 */
export function bedDepth(meta: Meta | undefined, hov: readonly HeightOverride[] | undefined, grid: Grid, yearNow: number): Float32Array | null {
  const sn = grid.snap;
  if (!sn || !sn.bed || !sn.wl) return null;
  const len = hov ? hov.length : 0, hit = bedDepthMemo.get(grid);
  if (hit && hit.hov === hov && hit.len === len && hit.year === yearNow) return hit.d;
  const { cols, rows } = grid, U = elevUnitM(meta), water = waterMask(grid), d = new Float32Array(cols * rows).fill(NaN);
  for (let i = 0; i < d.length; i++) if (water[i]) d[i] = sn.wl[i] - sn.bed[i];
  for (const o of hov || []) {
    if (!activeAt(o, yearNow)) continue;
    const dm = dhOf(o, meta) * U, rc = dm ? stampRect(o, grid) : null;
    if (rc) for (let r = rc.r0; r <= rc.r1; r++) for (let c = rc.c0; c <= rc.c1; c++) d[r * cols + c] -= dm;
  }
  bedDepthMemo.set(grid, { hov, len, year: yearNow, d });
  return d;
}

export interface Surface {
  /** 整幅高程场（行主序，与 grid.cells 对齐） */
  field: Float32Array;
  /** 每格水面；高程涂改没动到任何水面时就是 waterSurface(meta, grid) 那份数组本身 */
  wsurf: Float32Array;
  /** 每格高程涂改合计的负的那部分（≤ 0；一格都没有＝null）：陆地地板随它下移 */
  low: Float32Array | null;
}
/**
 * 高程场与水面：水面由岸定，陆地高程由涂改定。
 * - 类型地板（min(LAND_FLOOR, 基底)）只管起伏：涂改合计为负的格，地板随涂改一起下移；合计非负的格照旧钳。
 * - 海恒 0；紧挨着海（八邻）又被涂低的陆格不低于海面。
 * - 湖面跟岸走：岸格（八邻）有涂改时取涂过的岸格的最低高程——四邻岸格都涂过就照它，还有没涂过的只降不升；水格床面随湖面平移。
 * - 不挨水的陆格被涂到海面以下＝干地，它与它不挨水的八邻记 NO_WATER。
 * 没有涂改碰到岸、也没有格被涂到海面以下时，wsurf 就是按 Grid 记忆的那份（引用相同＝不重传、侵蚀键不变）。
 */
export function buildSurface(meta: Meta | undefined, hov: HeightOverride[] | undefined, grid: Grid, yearNow: number): Surface {
  const m = meta || {};
  const amp = Math.max(0, Math.min(1, +(m.relief as number) || 0));
  const { cols, rows } = grid, n = cols * rows;
  const { base, wsurf: ws0, bodies } = baseFields(m, grid), water = waterMask(grid);
  const rel = reliefField(m, grid), sd = snapDh(m, grid);
  let f: Float32Array, stamped = false, pu: Float32Array | null = null;   // 涂改逐笔叠在记忆的「基底+起伏」上
  if (sd) { f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = rel[i] + sd[i]; stamped = true; }   // 母图快照：垫在用户涂改之下的一层
  else f = rel.slice();
  (hov || []).forEach(o => {
    if (!activeAt(o, yearNow)) return;
    const dh = dhOf(o, m); if (!dh) return;
    const rc = stampRect(o, grid);
    if (!rc) return;
    if (sd && grid.snap!.ord && !pu) pu = new Float32Array(n);
    for (let r = rc.r0; r <= rc.r1; r++) for (let c = rc.c0; c <= rc.c1; c++) { f[r * cols + c] += dh; if (pu) pu[r * cols + c] += dh; }
    stamped = true;
  });
  const adj = pu ? floorPaint(m, grid, pu) : null;
  if (adj) for (let i = 0; i < n; i++) f[i] += adj[i];
  if (!(amp > 0 || (hov && hov.length) || sd)) return { field: f, wsurf: ws0, low: null };   // 全关路径零改动
  const rim = stamped ? rimCells(grid) : null, dRim = rim ? new Float32Array(rim.length) : null;
  if (rim) for (let k = 0; k < rim.length; k++) dRim![k] = f[rim[k]] - rel[rim[k]];   // 岸格的涂改合计（钳之前取）
  let low: Float32Array | null = null, deep: number[] | null = null;
  for (let i = 0; i < n; i++) {
    if (water[i]) { f[i] = Math.min(Math.max(WATER_CEIL, base[i]), f[i]); continue; }
    const fl = Math.min(LAND_FLOOR, base[i]), d = stamped ? f[i] - rel[i] : 0;
    if (d < -DH_EPS) {
      (low ||= new Float32Array(n))[i] = d;
      if (f[i] < fl + d) f[i] = fl + d;
      if (f[i] < 0) (deep ||= []).push(i);
    } else f[i] = Math.max(fl, f[i]);
  }
  if (!rim) return { field: f, wsurf: ws0, low };
  const { lab, sea, surf } = bodies, nb = surf.length;
  /* 八邻的水体：fn(水体号, 是否四邻) */
  const around = (i: number, fn: (b: number, side: boolean) => void): void => {
    const r = (i / cols) | 0, c = i - r * cols;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if ((dr || dc) && nr >= 0 && nc >= 0 && nr < rows && nc < cols && lab[nr * cols + nc] >= 0) fn(lab[nr * cols + nc], !dr || !dc);
    }
  };
  for (let k = 0; k < rim.length; k++) if (dRim![k] < -DH_EPS && f[rim[k]] < 0) {   // 海不会因为挖岸而降
    let bySea = false;
    around(rim[k], b => { if (sea[b]) bySea = true; });
    if (bySea) f[rim[k]] = 0;
  }
  /* 导入的高程：岸有多高由数据定，恰好等于类型高度的也是，不算「没涂过」 */
  const given = grid.snap && grid.snap.v4 ? grid.snap.has : null;
  const minT = new Float64Array(nb).fill(Infinity), minU = new Float64Array(nb).fill(Infinity), all4 = new Uint8Array(nb).fill(1);
  for (let k = 0; k < rim.length; k++) {
    const i = rim[k], v = f[i], touched = Math.abs(dRim![k]) > DH_EPS || !!(given && given[i]);
    around(i, (b, side) => {
      if (sea[b]) return;
      if (touched) { if (v < minT[b]) minT[b] = v; }
      else { const u = v > surf[b] ? v : surf[b]; if (u < minU[b]) minU[b] = u; if (side) all4[b] = 0; }
    });
  }
  const lvl = Float32Array.from(surf);
  let moved = false;
  for (let b = 0; b < nb; b++) {
    if (minT[b] === Infinity) continue;
    lvl[b] = all4[b] ? Math.min(minT[b], minU[b]) : Math.min(surf[b], minT[b]);
    if (lvl[b] !== surf[b]) moved = true;
  }
  /* 干地：涂到海面以下、八邻没有水的陆格，连同它不挨水的八邻（坡面在邻格里接着往下走，那里也不许判成水） */
  let dry: number[] | null = null;
  if (deep) {
    const lone = (i: number): boolean => { let w = false; around(i, () => { w = true; }); return !w; };
    for (const i of deep) {
      if (!lone(i)) continue;
      (dry ||= []).push(i);
      const r = (i / cols) | 0, c = i - r * cols;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const nr = r + dr, nc = c + dc, j = nr * cols + nc;
        if ((dr || dc) && nr >= 0 && nc >= 0 && nr < rows && nc < cols && !water[j] && lone(j)) dry.push(j);
      }
    }
  }
  if (!moved && !dry) return { field: f, wsurf: ws0, low };
  const ws = ws0.slice();
  if (moved) {
    for (let i = 0; i < n; i++) {
      const b = lab[i];
      if (b < 0 || lvl[b] === surf[b]) continue;
      ws[i] = lvl[b]; f[i] += lvl[b] - surf[b];
    }
    for (let k = 0; k < rim.length; k++) {
      let v = Infinity;
      around(rim[k], b => { if (lvl[b] < v) v = lvl[b]; });
      ws[rim[k]] = v;
    }
  }
  if (dry) for (const i of dry) ws[i] = NO_WATER;
  return { field: f, wsurf: ws, low };
}
const relMemo = new WeakMap<Grid, Float32Array | null>();
/** 带中尺度的图上，地貌涂改把地貌换掉的格的起伏权重：−1＝没换（照中尺度的包络），0..1＝涂上去的地貌类型的山地度；一格都没换＝null。
    中尺度的抬升与稳态解不知道这次涂改：嵌套解收尾的细节权重在这些格上改取它，否则涂成平原的山原样带着脊谷（目标面已是涂改后的基面）。
    细级侵蚀那条路靠 ErodeInput.lfDelta 认涂改；有没有换掉的格也由这里定（erodeInput 据此决定挂不挂那两样） */
export function landformRel(grid: Grid): Float32Array | null {
  const ms = grid.meso;
  if (!ms) return null;
  const hit = relMemo.get(grid);
  if (hit !== undefined) return hit;
  const { cols, rows, cells } = grid, vc = ms.cls;
  let out: Float32Array | null = null;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, p = terrainProps(cells[r][c]);
    if (LANDFORM_ORDER[(vc[i] / ECO_ORDER.length) | 0] === p.lf) continue;
    (out ||= new Float32Array(cols * rows).fill(-1))[i] = mountainness(p.elev);
  }
  relMemo.set(grid, out);
  return out;
}
const reliefMemo = new WeakMap<Grid, Float32Array>();
const snapMemo = new WeakMap<Grid, Float32Array | null>();
/**
 * 母图快照折成的逐格高程增量（按 Grid 记忆；没有快照、或一格都用不上＝null）：快照范围内、地貌没被涂改换掉的陆格，
 * 增量＝快照的基底高程 − 这一格的「类型基底 + 起伏」。屏上的场与侵蚀输入都把它当成垫在用户涂改之下的一层高程涂改——
 * 地板、湖面跟岸、侵蚀对雕体的处理因此全走现有路径；用地貌笔把地貌换掉的格不再有它，回到那种地貌的类型高度。
 * 第二版的快照（SnapField.v2）换掉地貌的格改以当地基准面为底：那里的类型基面按周围都是平原算（baseFields），整体垫到基准面上——
 * 平原落在基准面上，丘陵、山地从它上面按基面的坡升起来；谷底格换了地貌仍取谷底高程。
 * 第三版（SnapField.v3）原是水的格改以 snapFillBase 为底，类型基面另按「剩下的水也当平原」算（baseFields 的 snapFill 那一支）。
 * 水格一律不给：第四版（SnapField.v4）存的床面直接进基底（baseFields）。
 */
export function snapDh(meta: Meta | undefined, grid: Grid): Float32Array | null {
  const sn = grid.snap;
  if (!sn) return null;
  const hit = snapMemo.get(grid);
  if (hit !== undefined) return hit;
  const m = meta || {}, { cols, rows, cells } = grid, rel = reliefField(m, grid), water = waterMask(grid), U = elevUnitM(m);
  const sw = snapSwap(grid), fill = snapFill(grid), fb = fill ? snapFillBase(sn, fill) : null;
  let out: Float32Array | null = null, lvl: Float32Array | null = null;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (!sn.has[i] || water[i]) continue;
    if (!sn.v2 && cells[r][c] !== sn.cells[r][c] && terrainProps(cells[r][c]).lf !== terrainProps(sn.cells[r][c]).lf) continue;
    out ||= new Float32Array(cols * rows);
    if (fill && fill[i]) out[i] = fb![i] / U - LANDFORM.plain.elev;
    else if (sw && sw[i] && !(sn.chan && sn.chan[i] < Infinity)) { lvl ||= snapBase(sn, sw)!; out[i] = lvl[i] / U - LANDFORM.plain.elev; }
    else out[i] = sn.m[i] / U - rel[i];
  }
  snapMemo.set(grid, out);
  return out;
}
const chanMemo = new WeakMap<Grid, Float32Array | null>(), envMemo = new WeakMap<Grid, Float32Array>();
/**
 * 快照里的河道在这张网格上的谷底格高程（抽象单位；不是谷底的格是 Infinity；按 Grid 记忆，一格都没有＝null）。
 * 只给 snapDh 给了增量的格：第一版的快照上地貌被涂改换掉的格回到类型高度，那里不再有谷底；第二版换了地貌仍是谷底。
 */
export function snapChan(meta: Meta | undefined, grid: Grid): Float32Array | null {
  const sn = grid.snap, dh = sn && sn.chan ? snapDh(meta, grid) : null;
  if (!sn || !sn.chan || !dh) return null;
  const hit = chanMemo.get(grid);
  if (hit !== undefined) return hit;
  const { cols, rows, cells } = grid, water = waterMask(grid), U = elevUnitM(meta || {});
  let out: Float32Array | null = null;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (!(sn.chan[i] < Infinity) || !sn.has[i] || water[i] || (!sn.v2 && cells[r][c] !== sn.cells[r][c] && terrainProps(cells[r][c]).lf !== terrainProps(sn.cells[r][c]).lf)) continue;
    (out ||= new Float32Array(cols * rows).fill(Infinity))[i] = sn.chan[i] / U;
  }
  chanMemo.set(grid, out);
  return out;
}
/**
 * 第二版快照图上，用户在谷底格上的高程涂改按河道限一遍，河不上坡：沿每条河道自上游向下游，一点抬不过它上游那一点，
 * 挖不过下游那一点原来的谷底；汇入别的河道的，受水那一点抬不过支流的末端。同一个河道顶点名下的谷底格取同一个增量（横截面取平），
 * 没涂到的顶点不动。屏上的场（buildSurface）与侵蚀输入（erodeInput）都要过它，漏一处＝谷底在等待窗与侵蚀落地之间跳一下。
 * @param p 用户涂改的逐格合计（抽象单位）
 * @returns 逐格要加回去的差（限过的 − 涂的；只在谷底格上非零）；没有谷底格被涂到＝null
 */
export function floorPaint(meta: Meta | undefined, grid: Grid, p: Float32Array): Float32Array | null {
  const sn = grid.snap, sc = sn && sn.ord && sn.vz && sn.vn && sn.vj ? snapChan(meta, grid) : null;
  if (!sn || !sc) return null;
  const ord = sn.ord!, vn = sn.vn!, vj = sn.vj!, U = elevUnitM(meta || {}), nv = sn.vz!.length, sum = new Float64Array(nv), cnt = new Int32Array(nv);
  let any = false;
  for (let i = 0; i < p.length; i++) { const v = ord[i]; if (v < 0 || !(sc[i] < Infinity)) continue; cnt[v]++; if (p[i]) { sum[v] += p[i]; any = true; } }
  if (!any) return null;
  /* Z：原谷底线沿程只降不升的那一份（岸格的下限会让存的谷底线略有起伏）；d：各顶点限过的增量；cap：支流末端给受水顶点的上限 */
  const Z = new Float64Array(nv), d = new Float32Array(nv), cap = new Float64Array(nv).fill(Infinity), at = new Int32Array(vn.length);
  for (let q = 0, a = 0; q < vn.length; a += vn[q++]) { at[q] = a; for (let k = a, lo = Infinity; k < a + vn[q]; k++) { lo = Math.min(lo, sn.vz![k] / U); Z[k] = lo; } }
  for (let q = vn.length - 1; q >= 0; q--) {   // 支流排在受水的后面，倒着走＝先支流
    const a = at[q], b = a + vn[q], j = vj[q];
    let up = Infinity;
    for (let k = a; k < b; k++) {
      const lo = k + 1 < b ? Z[k + 1] : j >= 0 ? Math.min(Z[k], Z[j]) : Z[k];
      let z = Math.max(Z[k] + (cnt[k] ? sum[k] / cnt[k] : 0), lo);
      if (z > up) z = up;
      if (z > cap[k] && z > Z[k]) z = Math.max(Z[k], cap[k]);
      d[k] = z - Z[k]; up = z;
    }
    if (j >= 0 && up < cap[j]) cap[j] = up;
  }
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) { const v = ord[i]; if (v >= 0 && sc[i] < Infinity) out[i] = d[v] - p[i]; }
  return out;
}
/** 逐格的山地度，按类型基底（按 Grid 记忆）：粗格场给起伏、snapDh 扣起伏都按它，快照图的侵蚀也得用同一份 */
export function baseMountainness(meta: Meta | undefined, grid: Grid): Float32Array {
  let out = envMemo.get(grid);
  if (out) return out;
  const base = baseElev(meta, grid);
  out = new Float32Array(base.length);
  for (let i = 0; i < out.length; i++) out[i] = mountainness(base[i]);
  envMemo.set(grid, out);
  return out;
}
/** 起伏场上一回的输入与结果（单槽，数组只读） */
let reliefLast: { key: string; env: Float32Array | null; water: Uint8Array; base: Float32Array; f: Float32Array } | null = null;
/** 基底 + 起伏（涂改之前的场，按 Grid 记忆）；relief=0 ＝ 基底逐位拷贝 */
function reliefField(m: Meta, grid: Grid): Float32Array {
  const hit = reliefMemo.get(grid);
  if (hit) return hit;
  const amp = Math.max(0, Math.min(1, +(m.relief as number) || 0));
  const seed = reliefSeedOf(m);
  const { bb, step, cols, rows } = grid;
  const base = baseElev(m, grid), water = waterMask(grid);
  const kmd = kmPerDeg(m);
  const sc = m.worldModel !== "flat" ? [(bb.lonMin + bb.lonMax) / 2, (bb.latMin + bb.latMax) / 2] as const : null;
  const env = grid.meso ? grid.meso.env : null;   // 中尺度图：起伏按包络、只加两格以下的带（同 core/erode）
  const relief = makeRelief(seed, step * kmd, kmd, sc, env ? RELIEF_MESO_CELLS * step * kmd : Infinity), reliefU = RELIEF_M / elevUnitM(m);
  /* 一格的起伏只由这一格的基底、山地度与位置定：基底与上一回逐位相同的陆格照抄上一回的结果，噪声只在基底变了的格上重取。
     基底恰为 0 的不抄（+0 与 −0 比出来相等，加上起伏却可以差一个符号位） */
  const key = [seed, amp, bb.lonMin, bb.latMin, bb.lonMax, bb.latMax, step, cols, rows, kmd, !!sc, reliefU].join();
  const p = reliefLast && reliefLast.key === key && reliefLast.env === env ? reliefLast : null;
  if (p && p.base === base && p.water === water) { reliefMemo.set(grid, p.f); return p.f; }
  const pb = p ? p.base : null, pw = p ? p.water : null, pf = p ? p.f : null;
  const f = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    let e: number = base[i];
    if (amp > 0 && !water[i]) {
      const mm = amp * (env ? env[i] : mountainness(e));
      if (mm > 0) e = pb && e === pb[i] && e !== 0 && !pw![i] ? pf![i] : e + relief(bb.lonMin + (c + 0.5) * step, bb.latMin + (r + 0.5) * step, mm) * reliefU;
    }
    f[i] = e;
  }
  reliefLast = { key, env, water, base, f };
  reliefMemo.set(grid, f);
  return f;
}

/** 制图分析面：双线性场再做 ±半格 4 抽头帐篷平滑（GIS 出等高线前的标准预平滑）。
    跨类型的单格陡坎被摊成两格缓坡——等高线在类型边界从"糊成一条带"展开为可读的线扇。
    光标读数与等高线同源于此面（读数=线，勿一个平滑一个不平滑）。
    细分场（侵蚀）下 grid 传 ElevField 本身＝半细格帐篷——谷线细节不被粗格平滑抹掉。 */
export function elevSmooth(field: Float32Array, grid: FieldGeom, lon: number, lat: number): number {
  const h = grid.step * 0.5;
  return 0.25 * (elevBilinear(field, grid, lon - h, lat - h) + elevBilinear(field, grid, lon + h, lat - h)
    + elevBilinear(field, grid, lon - h, lat + h) + elevBilinear(field, grid, lon + h, lat + h));
}

/** 高程场双线性采样（elevSmooth 的底层；渲染端晕渲同一插值）。lon 须已折回网格经度域；出格钳到边缘格。 */
export function elevBilinear(field: Float32Array, grid: FieldGeom, lon: number, lat: number): number {
  const { bb, step, cols, rows } = grid;
  const fx = (lon - bb.lonMin) / step - 0.5, fy = (lat - bb.latMin) / step - 0.5;
  const c0 = Math.max(0, Math.min(cols - 1, Math.floor(fx))), r0 = Math.max(0, Math.min(rows - 1, Math.floor(fy)));
  const c1 = Math.min(cols - 1, c0 + 1), r1 = Math.min(rows - 1, r0 + 1);
  const tx = Math.max(0, Math.min(1, fx - c0)), ty = Math.max(0, Math.min(1, fy - r0));
  const v = (r: number, c: number) => field[r * cols + c];
  const top = v(r0, c0) + (v(r0, c1) - v(r0, c0)) * tx, bot = v(r1, c0) + (v(r1, c1) - v(r1, c0)) * tx;
  return top + (bot - top) * ty;
}
