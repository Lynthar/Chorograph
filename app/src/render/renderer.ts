/* 地形渲染器统一入口：
   优先 WebGL2——PoC 实测连 SwiftShader 纯软渲都比旧 CPU 瓦片快 6×，故**凡能建出
   WebGL2 上下文（含软渲）一律走 GPU**；仅上下文创建/着色器编译失败才退 CPU 瓦片。 */
import type { Grid } from "../core/grid.ts";
import type { TileLayer } from "../core/tiles.ts";
import { contourStats, contourStepFor, type ContourStep, type ElevField, type FieldRect, type RuleField } from "../core/elev.ts";
import type { BBox, Meta } from "../core/types.ts";
import { beachOf, climLook, floeOf, paperOf, poolsOf, shadeGain, slopeKOf, snowSpec, type ClimLook, type SnowSpec } from "./material.ts";
import { zoneLooks, zoneWeights, type ZoneLooks, type ZoneWeights } from "./zones.ts";
import { riverThr, type RiverSet, type TerrainRivers } from "./rivers.ts";
import { kmPerDeg } from "../core/geo.ts";
import type { ZoneField } from "../core/climzone.ts";
import { createTerrainGL } from "./terrainGL.ts";
import { createTerrainCPU } from "./terrainCPU.ts";
export { riverSet } from "./rivers.ts";

/** 底图样式：shaded＝观感底图（域扭曲＋晕渲＋材质，地类边界揉成有机走向；画面场可为精修档）；
    flat＝推演底图（逐格类型平色，像素颜色＝光标读数与寻路读到的那一格；高程取规则场；纸色照画）。
    两种底图的等高线都画在规则场（工作档）上＝与光标读数同一个数。 */
export type TerrainStyle = "shaded" | "flat";

/** flat=推演底图（见 TerrainStyle）；cStep=等高距（抽象单位，contourStepFor 产出：1-2-5 阶梯上的一档，任一时刻只有一套线系）；
    paper=地形画布的纸模式（material.paperOf：画布上图幅外的底色；屏上看得见的纸由叠加层一律铺上）；pools=画沼泽里的小水塘（material.poolsOf：只战术图）；
    beach=画滩带：水边的浅色带（material.beachOf：只战术图；缺省＝画）；slopeK=宏观坡换坡角正切（material.slopeKOf；缺省 0＝沼泽不按坡淡出）；
    snow=雪线参数（material.snowSpec：气候档基准 + 球面图随纬度；缺省=不落雪）；clim=气候配色与林线（material.climLook；缺省＝出厂色阶、无林线）；
    zones=气候分区（render/zones：各档权重 + 观感表；缺省＝无分区，两端走 snow/clim 的旧路径，逐位不变）；
    rivers=当水画的河（render/rivers：河段 + 本帧门槛；缺省＝不画，两端逐位不变）；
    gain=晕渲法线增益（material.shadeGain 按 meta 与 degPerPx 算；缺省 1＝旧式 64 倍夸张，调用点必须传）；
    dpr=设备像素比：等高线的线宽、挤线门、间曲线浮现门与虚线节距按 CSS 像素锚定（缺省 1＝物理像素；出图放大随 composeFrame 的临时 DPR 同变）；
    px=可见区物理像素 [宽, 高]（缺省整幅画布）：画布后备存储可大于可见区（host.resize 只增不减），只画左上这一块，viewBB 就是它的取景。 */
export interface TerrainRenderOpts { flat?: boolean; contour?: boolean; wrap?: boolean; cStep?: number; paper?: boolean; pools?: boolean; beach?: boolean; slopeK?: number; snow?: SnowSpec; clim?: ClimLook; zones?: TerrainZones; rivers?: TerrainRivers; floe?: readonly [number, number]; gain?: number; dpr?: number; px?: [number, number] }
/** 气候分区的渲染输入：wt 随分区栅格换代（CPU 按它补画变了的那片），looks 随 meta（key 进两端的跳帧指纹与瓦片键） */
export interface TerrainZones { wt: ZoneWeights; looks: ZoneLooks }

/** 渲染选项唯一装配点（只有帧绘制调它；出图与缩略图取帧绘制画好的画布，不另画地形）：等高距＝调用方经 contourStepOf 取的那一档（抽象单位）、纸色与雪线按 meta、气候分区＝core/climzone.zoneField、
    河＝rivers.riverSet（只给观感底图且河流层开着；叠加层按同一份跳过这些段，推演底图上宽河照旧是线）、
    floe＝浮冰的频率与显隐、增益＝shadeGain × 本机「山影深浅」、flat 按底图样式、dpr＝画布当前设备像素比、px＝可见区物理像素（host.pxSize）。等高线仍是独立图层，推演底图不替它做主。 */
export function terrainOpts(meta: Meta, degPerPx: number, layers: Record<string, boolean>, relief: number, style: TerrainStyle, dpr: number, px: [number, number], cStep: number, zones: ZoneField | null, rivers: RiverSet | null): TerrainRenderOpts {
  return { flat: style === "flat", contour: layers.contour, cStep, wrap: meta.worldModel !== "flat",
    paper: paperOf(meta), pools: poolsOf(meta), beach: beachOf(meta), slopeK: slopeKOf(meta), snow: snowSpec(meta), clim: climLook(meta),
    zones: zones ? { wt: zoneWeights(zones, kmPerDeg(meta)), looks: zoneLooks(meta) } : undefined,
    rivers: rivers && style === "shaded" && layers.river !== false ? { set: rivers, thr: riverThr(degPerPx) } : undefined,
    floe: floeOf(degPerPx, kmPerDeg(meta)), gain: shadeGain(meta, degPerPx) * relief, dpr, px };
}
/** 等距的取场与取档：渲染器与注记吃同一次取的档，等距才不会「落笔即变、落地又变」，注记也才与线同一档。
    场＝落定的规则场优先（演算中沿用上一份），没有就用当前规则场；ws＝屏上粗格场所出的水面（与 grid 成对）；坡度按**视口窗**统计（放大进山不再按整图的 75 分位算＝线距不随放大变密），
    高程范围按全场（「整幅至少四级」是整张图的承诺，不随视窗变）；上一档按 meta 记忆＝换档带迟滞（平移中统计量小幅漂移不来回跳）。没有网格＝无场手感。
    @param onScreen 屏上的取景传 true；临时取景（整幅出图）传 false：不读不写那份记忆，否则还原相机之后屏上换了档 */
const lastStep = new WeakMap<Meta, number>();
export function contourStepOf(meta: Meta, degPerPx: number, grid: Grid | null, ws: Float32Array | null, landed: RuleField | null, current: RuleField | null, view: BBox, onScreen: boolean): ContourStep {
  const f = landed || current;
  let stats = null;
  if (grid && ws && f) {
    const whole = contourStats(f, grid, ws, meta), win = statsWindow(f, view, meta.worldModel !== "flat");
    stats = win ? { slope75: contourStats(f, grid, ws, meta, win).slope75, rangeM: whole.rangeM } : whole;
  }
  const cs = contourStepFor(degPerPx, meta, stats, onScreen ? lastStep.get(meta) : undefined);
  if (onScreen) lastStep.set(meta, cs.m);
  return cs;
}
/** 视口 → 统计窗（场格半开矩形）：视口的边向外量化到「⅛ 视口边长的 2 的幂」格＝挪过约八分之一屏才换窗、窗至多比视口大四分之一——
    不再外扩：放大进山时外扩会把山外的缓坡掺进统计，等距又掉回细档（2.8 m/px 实测 20 m vs 视口内 50 m）。
    盖住整场或落在场外＝undefined（全场统计）。球面图先把视口折回场所在的世界拷贝。 */
function statsWindow(f: ElevField, v: BBox, wrap: boolean): FieldRect | undefined {
  const k = wrap ? 360 * Math.round(((f.bb.lonMin + f.bb.lonMax) / 2 - (v.lonMin + v.lonMax) / 2) / 360) : 0;
  const cw = (v.lonMax - v.lonMin) / f.step, ch = (v.latMax - v.latMin) / f.step;
  const q = 2 ** Math.max(3, Math.round(Math.log2(Math.max(cw, ch) / 8)));
  const x0 = (v.lonMin + k - f.bb.lonMin) / f.step, x1 = (v.lonMax + k - f.bb.lonMin) / f.step;
  const y0 = (v.latMin - f.bb.latMin) / f.step, y1 = (v.latMax - f.bb.latMin) / f.step;
  const c0 = Math.max(0, Math.floor(x0 / q) * q), c1 = Math.min(f.cols, Math.ceil(x1 / q) * q);
  const r0 = Math.max(0, Math.floor(y0 / q) * q), r1 = Math.min(f.rows, Math.ceil(y1 / q) * q);
  return c1 <= c0 || r1 <= r0 || (c0 === 0 && r0 === 0 && c1 === f.cols && r1 === f.rows) ? undefined : { c0, r0, c1, r1 };
}

/** 最近一次交给渲染器的那份：屏上的等高线与水面出自它。演算中它可以是过渡合成，也可以还是上一份（算完才换的那种） */
export interface ShownTerrain { grid: Grid; wsurf: Float32Array; rule: RuleField;
  /** 与 rule 只差落笔叠上去的涂改的那一族场（含它自己）：按其中一份算的峰表照画，别的一律是另一份地形的 */
  kin: WeakSet<RuleField> }
export interface TerrainRenderer {
  canvas: HTMLCanvasElement;
  kind: "webgl2" | "cpu";
  /** 传网格与高程场。field=画面场含几何（粗格=coarseField 包装；细分=erode 产出，eroded 为真；精修档也在此）。
      rule=规则场（粗格或工作档）：两种底图的等高线与推演底图的高程都取它＝与光标读数同源。两场都必传——
      缺省成「同一份」会让精修场在没人察觉时顶替规则场。
      wsurf=每格水面高程（core/elev.waterSurface，海 0／内陆湖在岸线高度）：
      水陆判据与深浅色都以它为基准，必传——漏了内陆湖会静默沉回海平面。
      传入的数组一律当不可变快照：内容变了就换新数组——CPU 渲染器按引用判「这份没变」、只补画变了的那片，原地改写的内容不会上屏。 */
  uploadGrid(grid: Grid, wsurf: Float32Array, field: ElevField, rule: RuleField): void;
  /** 分块精修的块层（core/tiles；null＝没有块）：只进观感底图的晕渲高程，按缩放连续过渡（tileWeight），块所在处的装饰噪声随之退场——
      块里的起伏是真算出来的，再叠噪声就是同一波段画两遍。块数组同 uploadGrid 之约当不可变快照，按引用判要不要重传 */
  uploadTiles(layer: TileLayer | null): void;
  render(viewBB: BBox, opts?: TerrainRenderOpts): void;
  /** 单帧可渲染的最大画布边长 px（高清出图按此钳倍数；超限 GL 会静默给黑帧或裁切） */
  maxDim(): number;
  rendererName(): string;
  dispose(): void;
}

/**
 * 着色器在后台编（冷缓存十几秒），编完或判定退 CPU 才兑现；期间主线程不等。
 * @param opts.onRestoreFail 上下文丢失、恢复之后着色器没能重编成：地形从此空白，调用方要告诉用户刷新
 * @returns null＝着色器没建成而 canvas 已锁进 GL，在它上面建不了任何渲染器：调用方只能刷新页面，并且要防着没完没了地刷
 */
export async function createTerrainRenderer(
  canvas: HTMLCanvasElement, opts: { force?: "cpu" | "webgl2"; onRestoreFail: () => void }
): Promise<TerrainRenderer | null> {
  if (opts.force !== "cpu") {
    try {
      const gl = await createTerrainGL(canvas, opts.onRestoreFail);
      if (gl) return gl;
    } catch (e) {
      console.warn("WebGL2 初始化失败，退回 CPU 瓦片：", e);
    }
  }
  return createTerrainCPU(canvas);
}
