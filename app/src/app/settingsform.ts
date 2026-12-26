/* 设置与新建面板的表单逻辑（node:test 可测）：各控件预填什么、读出来的值怎么落进世界、新图按什么参数建。
   组件（ui/SettingsOverlay）只管渲染控件、把值读成 Form、调这里、显示回执。 */
import { blankWorld, clampWorldBBox, genRiverKey, genTerrKey, WORLD_KM_PER_DEG, WORLD_RADIUS_KM, type BlankWorldSpec } from "../core/world.ts";
import { blankTacticalWorld, TAC_DIA_KM, type BlankTacSpec } from "../core/tactical.ts";
import { templateRivers, TPL_NAME, tplOf } from "../core/battlefield.ts";
import type { Gen2Style } from "../core/gen2.ts";
import { calOf, fmtYearForm, yearFormWhole } from "../core/calendar.ts";
import { CLIMATE, MARK_PX, MARK_SHAPES } from "../core/constants.ts";
import { erodeMode } from "../core/erode.ts";
import { kmPerDeg, kmPerDegXY, lonRefOf } from "../core/geo.ts";
import { gridStepDeg } from "../core/grid.ts";
import { MARCH_STAMP } from "../core/units.ts";
import { brushActualKm, brushRadiusCells, fmtBrushKm, BRUSH_NOTCHES } from "../core/brush.ts";
import { tget } from "../core/util.ts";
import { exagSetOf } from "../render/material.ts";
import { calendarOf, pickCalendarCfg, type CalTemplate } from "../data/calstore.ts";
import { mutateWorld, readWhen, selSig, showToast } from "./state.ts";
import { regenRivers, setErodeMode, setLonRef } from "./editops.ts";
import { DEFAULT_BBOX, type BBox, type CalendarCfg, type Climate, type GenStyle, type MarkShape, type Meta, type TerrainMode, type TplKind, type World, type WorldModel } from "../core/types.ts";

/** 面板上的控件。值一律是控件上的原样字符串（勾选框＝"1" / ""，单选组＝选中那一项的值）；没渲染的行不在表单里 */
export type FormKey = "名称" | "vault" | "terrain" | "genStyle" | "genSeed" | "genLand" | "genMtn" | "genIsl" | "genRiv" | "genWater"
  | "relief" | "climate" | "contourM" | "period" | "lonRef"
  | "outside" | "exag" | "erode" | "mark" | "markPx" | "mn_sq" | "mn_ci" | "mn_tri" | "era"
  | "model" | "radius" | "kmdeg" | "lonMin" | "lonMax" | "latMin" | "latMax" | "clon" | "clat" | "dia" | "byear" | "tpl" | "tplSeed" | "cal";
export type Form = Partial<Record<FormKey, string>>;

/** 风格值归一：v2 只认三档（v1 的「群岛」带过来记作群岛、其余记作单块大陆），v1 只认旧两档 */
export const v2Style = (st: unknown): Gen2Style => st === "multi" || st === "isles" ? st : st === "archipelago" ? "isles" : "mono";
const v1Style = (st: unknown): GenStyle => st === "archipelago" ? "archipelago" : "continent";
/** 生成器版本：战略图新建、既有战略图这次才切到自动生成，一律第二版；已是 v1 自动生成的图与战术图仍给旧两档——v1 图永远按 v1 打开，两版风格不混排 */
export const gen2Offered = (m: Meta): boolean => m.mapKind !== "tactical" && (m.terrain !== "auto" || m.genVer === 2);

/** 地形初稿单选选中哪一项。不认识的旧 id 一律归示例大陆（与 seedTerrain 的兜底分派同判）：四项无一命中的话，读出来就是空的 */
const terrainShown = (m: Meta): string => ["auto", "plain", "island", "sample", "snapshot"].includes(m.terrain as string) ? m.terrain as string : "sample";
/** 新建面板的地形初稿：纯新建时战略图自动生成、战术战场空白平原；新图拿不到别的图的底稿——模板图照同一个模板重新生成（只战术战场有），其余底稿退回空白平原 */
export function newTerrain(from: Meta | null, tac: boolean): string {
  if (!from) return tac ? "plain" : "auto";
  const t = terrainShown(from);
  return t === "snapshot" ? (tac && tplOf(from) ? "tpl" : "plain") : t;
}

const slider = (m: Meta, k: "genLand" | "genMtn" | "genIsl" | "genRiv" | "genWater"): string => m.genVer === 2 && m[k] != null ? String(+m[k]!) : "0.5";
/** 两种面板共有的几行 */
const sharedForm = (m: Meta, gen2: boolean, seed0: number) => ({
  genStyle: gen2 ? v2Style(m.genStyle) : v1Style(m.genStyle) as string, genSeed: String((m.genSeed as number | 0) || seed0),
  genLand: slider(m, "genLand"), genMtn: slider(m, "genMtn"), genIsl: slider(m, "genIsl"), genRiv: slider(m, "genRiv"), genWater: slider(m, "genWater"),
  climate: tget(CLIMATE, m.climate as string) ? m.climate as string : "", contourM: m.contourM != null ? String(m.contourM) : "", period: m.period === "modern" ? "modern" : "ancient"
});

/** 「设置」的预填：这张图现在的值。seed0＝没有种子的图点开时给的一颗 */
export function appForm(m: Meta, seed0: number) {
  const names = m.markNames || {}, exag = exagSetOf(m);
  return { ...sharedForm(m, gen2Offered(m), seed0), 名称: m.名称 || "新地图", vault: m.vault || "", terrain: terrainShown(m),
    relief: String(m.relief != null ? +m.relief : 0), lonRef: lonRefOf(m) ? "1" : "",
    outside: m.outside === "land" ? "land" : "sea", exag: exag == null ? "" : String(exag), erode: erodeMode(m) as string,
    mark: m.markPx != null ? "hand" : "auto", markPx: String(m.markPx ?? 16), mn_sq: names.sq || "", mn_ci: names.ci || "", mn_tri: names.tri || "",
    era: calOf(m.calendar).era };
}

/** 新建面板的预填：from＝「以此参数新建」带来的那张图（纯新建为 null），vault＝当前图的 Obsidian 库名 */
export function createForm(from: Meta | null, tac: boolean, seed0: number, vault: string) {
  const m = from || {}, bb = clampWorldBBox(m.worldModel, m.bbox || DEFAULT_BBOX), radius = m.planetRadiusKm ?? 10000;
  const war = m.mapKind === "tactical" && m.bbox ? m.bbox : null;   // 从战术图进来：中心＝图幅中心、直径＝纬跨 × 每度里程
  return { ...sharedForm(m, !tac, seed0), vault: from ? m.vault || "" : vault, terrain: newTerrain(from, tac),
    名称: tac ? (m.mapKind === "tactical" ? m.名称 || "新地图" : "新战场") : m.名称 || "新地图",
    relief: String(from ? (m.relief != null ? +m.relief : 0) : 0.7), lonRef: m.mapKind === "tactical" && !lonRefOf(m) ? "" : "1",
    model: (m.worldModel === "flat" ? "flat" : "sphere") as string, radius: String(radius),
    /* 平面的每度里程：带来的图有就用它，没有就按预填半径换算摆出来 */
    kmdeg: m.kmPerDeg != null ? String(m.kmPerDeg) : String(+(2 * Math.PI * (+radius || 10000) / 360).toFixed(2)),
    lonMin: String(bb.lonMin), lonMax: String(bb.lonMax), latMin: String(bb.latMin), latMax: String(bb.latMax),
    clon: String(war ? +((war.lonMin + war.lonMax) / 2).toFixed(3) : 114), clat: String(war ? +((war.latMin + war.latMax) / 2).toFixed(3) : 38),
    dia: String(war ? Math.max(TAC_DIA_KM[0], Math.min(TAC_DIA_KM[1], Math.round((war.latMax - war.latMin) * kmPerDeg(m)))) : 20),
    byear: m.mapKind === "tactical" && m.battleYear ? fmtYearForm(calOf(m.calendar), m.battleYear) : "",   // 0＝没填
    tpl: tplOf(m) || "valley", tplSeed: String(tplOf(m) && +(m.tplSeed as number) > 0 ? +(m.tplSeed as number) : seed0) };
}

/** 框里的数；空的、不是数的按 dflt */
const num = (s: string | undefined, dflt: number): number => { const v = parseFloat(s ?? ""); return isFinite(v) ? v : dflt; };
const unit = (s: string | undefined): number => Math.max(0, Math.min(1, num(s, 0.5)));
/** 种子框：空的、不是数的＝0，由调用方定替谁 */
const seedNum = (s: string | undefined): number => { const n = parseInt(s ?? "", 10); return n ? Math.max(1, n) : 0; };

/* ================= 应用到当前世界 ================= */
/** 除河以外的全部写入：只写创建后还能改的项，尺度一概不碰。was＝打开面板时从控件读到的那份，与它相同的项一个字不写——
    写了，存档里的档外值、旧 id 就被控件上最近的那一档换掉。返回要接在回执后面的话 */
function writeItems(w: World, v: Form, was: Form): string {
  const m = w.meta, g2 = gen2Offered(m);
  const moved = (...ks: FormKey[]): boolean => ks.some(k => v[k] != null && v[k] !== was[k]);
  let note = "";
  if (moved("名称")) m.名称 = v.名称!.trim() || "未命名世界";
  if (moved("vault")) { const s = v.vault!.trim(); if (s) m.vault = s; else delete m.vault; }
  const drafted = moved("terrain");   // 换了地形初稿
  if (drafted) {
    m.terrain = v.terrain as TerrainMode;
    if (w.terrainSnap && m.terrain !== "snapshot") {   // 改选别的地形初稿＝不要这份底稿了（撤销能拿回来）
      const cut = templateRivers(w), fate = snapRiverFate(w);
      if (cut.size) w.edges = w.edges.filter(e => !cut.has(e));
      delete w.terrainSnap; delete m.tpl; delete m.tplSeed;
      if (fate) note += `；原来的底稿不用了，${fate}`;
    }
  }
  if (v.terrain === "auto") {   // 刚切到自动生成＝整套落；本来就是＝只落动过的
    if (drafted || moved("genSeed")) m.genSeed = seedNum(v.genSeed) || (drafted ? seedNum(was.genSeed) : m.genSeed);   // 清空了的框＝不动
    if (drafted || moved("genStyle")) m.genStyle = g2 ? v2Style(v.genStyle) : v1Style(v.genStyle);
    if (g2) {
      if (drafted) m.genVer = 2;
      for (const k of ["genLand", "genMtn", "genIsl", "genRiv", "genWater"] as const) if (drafted || moved(k)) m[k] = unit(v[k]);
    }
  } else if (drafted) {
    if (m.genSeed && m.reliefSeed == null) m.reliefSeed = m.genSeed;   // 离开自动生成时留住起伏种子：不留＝落回种子 1，山整体换一套
    delete m.genSeed; delete m.genStyle; delete m.genVer; delete m.genLand; delete m.genMtn; delete m.genIsl; delete m.genRiv; delete m.genWater;
  }
  if (moved("relief")) { const r = num(v.relief, 0); if (r > 0) m.relief = r; else delete m.relief; }
  if (moved("outside")) { if (v.outside === "land") m.outside = "land"; else delete m.outside; }   // 缺键＝海
  if (moved("climate")) { if (tget(CLIMATE, v.climate)) m.climate = v.climate as Climate; else delete m.climate; }   // 缺键＝未设定
  if (moved("exag")) { const x = num(v.exag, 0); if (x > 0) m.exag = x; else delete m.exag; }   // 缺键＝按格边自动
  if (moved("contourM")) { const c = num(v.contourM, 0); if (c > 0) m.contourM = c; else delete m.contourM; }   // 缺键＝10
  if (moved("period")) { if (v.period === "modern") m.period = "modern"; else delete m.period; }   // 改回古代只收起表单行，数据不动
  if (moved("mark", "markPx")) {
    const px = Math.round(num(v.markPx, NaN));
    if (v.mark === "hand" && isFinite(px)) m.markPx = Math.min(MARK_PX[1], Math.max(MARK_PX[0], px)); else delete m.markPx;
  }
  if (moved("mn_sq", "mn_ci", "mn_tri")) {
    const names: Partial<Record<MarkShape, string>> = {};
    for (const k of Object.keys(MARK_SHAPES) as MarkShape[]) { const t = (v[`mn_${k}`] ?? "").trim(); if (t) names[k] = t; }
    if (Object.keys(names).length) m.markNames = names; else delete m.markNames;
  }
  if (moved("lonRef") && setLonRef(w, !!v.lonRef)) note += v.lonRef ? "；经度改按真实经度读写，已放的对象没有挪" : "；经度不再换算，已放的对象没有挪";
  if (moved("erode")) setErodeMode(w, v.erode === "base" || v.erode === "none" ? v.erode : "all");   // 换档连带侵蚀底图的记录
  if (moved("era")) {   // 纪元前缀是纯显示层；历法的结构创建后锁定
    const era = v.era!.trim(), cc: CalendarCfg = { ...(m.calendar || {}) };
    if (era && era !== "SE") cc.era = era; else delete cc.era;
    if (Object.keys(cc).length) m.calendar = cc; else delete m.calendar;
  }
  return note;
}

/** 设置的表单落进世界（写什么见 writeItems）。note＝接在回执后面的话，redrawn＝图上的连线换过一批 */
export function writeForm(w: World, v: Form, was: Form): { note: string; redrawn: boolean } {
  const m = w.meta, rk = genRiverKey(m), tk = genTerrKey(m), edges = w.edges, note = writeItems(w, v, was);
  /* 河的参数变了才重画：地形换了先用宏观河顶上、删改记录作废；只挪了两个河流滑杆，地形不变，host 按新滑杆重抽 */
  if (genRiverKey(m) === rk) return { note, redrawn: w.edges !== edges };
  const r = genTerrKey(m) !== tk ? regenRivers(w, true) : { added: 1, removed: 0 }, redrawn = r.added + r.removed > 0;
  return { note: (!redrawn ? "" : r.added ? "，河流按新参数重画" : "，自动生成的河一并撤下") + note, redrawn };
}
/** 不要底稿之后图上的河怎么办（面板的提示与应用的回执同一句；图上没有河＝空串）：模板带来、没改过的一并删掉，其余留着。
    从母图带过来的与导入时画的分不出哪几条归用户，全留 */
export function snapRiverFate(w: World): string {
  const cut = templateRivers(w).size, left = w.edges.filter(e => e.type === "river").length - cut;
  if (!cut) return left ? `图上的 ${left} 条河留着，不要的自己删` : "";
  return `模板带来的河删掉没改过的 ${cut} 条` + (left ? `，改过的和自己画的 ${left} 条留着` : "");
}

/** 「应用到当前世界」：一步撤销；地形没变的不重建。一个字没改＝不留撤销步、不触发保存 */
export function applyForm(v: Form, was: Form): void {
  let done = null as { note: string; redrawn: boolean } | null;   // 写在 mutateWorld 的回调里：as 免得被收窄成 null
  const wrote = mutateWorld(w => {
    const meta = JSON.stringify(w.meta);
    done = writeForm(w, v, was);
    return JSON.stringify(w.meta) !== meta;   // 每一项都落在 meta 上；底稿、河与侵蚀底图只随其中某一项动
  }, { grid: "ifChanged" });
  if (!done) return;   // 只读：闸里已经说过
  if (!wrote) { showToast("没有要应用的改动"); return; }
  if (done.redrawn && selSig.peek()?.kind === "edge") selSig.value = null;   // 连线按下标选中，换河之后下标指向别的线
  showToast("已应用到当前世界" + done.note, { undo: true });
}

/** 旧图换行军耗时口径：立即执行，不等「应用」。只盖章，地形与航点一个字不动 */
export function switchMarch(): void {
  if (mutateWorld(w => { w.meta.marchVer = MARCH_STAMP; })) showToast("行军耗时已换成新口径", { undo: true });
}

/** 「以此参数新建」带过去的那份：当前图的 meta 加上面板里改了还没应用的。不动当前图 */
export function carriedMeta(w: World, v: Form, was: Form): Meta {
  const x: World = { ...w, meta: structuredClone(w.meta) };
  writeItems(x, v, was);
  return x.meta;
}

/* ================= 新建 ================= */
/** 新建要用到的、不在控件上的东西。shown＝打开面板时各框里的值（createForm）：清空了的框照它算，读数与建出来的图因此同一份 */
export interface CreateCtx { tac: boolean; from: Meta | null; shown: Form; templates: readonly CalTemplate[] }

/** 经纬四框收成能建的图幅（core/world.clampWorldBBox），连同要告诉用户的话（没动＝空串）。四框一起收：跨度管的是两两之差 */
export function snapBox(v: Form, shown: Form): { box: BBox; note: string } {
  const sphere = (v.model ?? shown.model) !== "flat", why: string[] = [], got: string[] = [];
  const at = (k: "lonMin" | "lonMax" | "latMin" | "latMax"): number => num(v[k], num(shown[k], 0));
  const raw = { lonMin: at("lonMin"), lonMax: at("lonMax"), latMin: at("latMin"), latMax: at("latMax") }, box = clampWorldBBox(sphere ? "sphere" : "flat", raw);
  if ((["lonMin", "lonMax", "latMin", "latMax"] as const).some(k => v[k] != null && !isFinite(parseFloat(v[k]!)))) why.push("经纬范围只收数字，空着的回到打开面板时的值");
  if (sphere && (raw.lonMin < -180 || raw.lonMax > 180)) why.push("经度只收 -180 ~ 180，跨 180° 经线的图幅不支持（东经 190° 写成 -170）");
  else if (raw.lonMax <= raw.lonMin) why.push("经度的「止」要大于「起」" + (sphere ? "，跨 180° 经线的图幅不支持" : ""));
  if (raw.latMax <= raw.latMin) why.push("纬度的「止」要大于「起」");
  if (sphere && (raw.latMin < -90 || raw.latMax > 90)) why.push("纬度只收 -90 ~ 90");
  if (!sphere && (raw.lonMax - raw.lonMin > 3600 || raw.latMax - raw.latMin > 1700)) why.push("平面图的经跨最多 3600、纬跨最多 1700");
  if (box.lonMin !== raw.lonMin || box.lonMax !== raw.lonMax) got.push(`经度改成 ${box.lonMin} ~ ${box.lonMax}`);
  if (box.latMin !== raw.latMin || box.latMax !== raw.latMax) got.push(`纬度改成 ${box.latMin} ~ ${box.latMax}`);
  return { box, note: why.concat(got).join("；") };
}

const calendarPicked = (v: Form, c: CreateCtx): CalendarCfg | undefined => {
  const cfg = v.cal === "keep" ? pickCalendarCfg((c.from && c.from.calendar) || {}) : calendarOf(v.cal ?? "", c.templates);
  return cfg && Object.keys(cfg).length ? cfg : undefined;   // 等于内置缺省的不落盘
};
const positive = (s: string | undefined): number | undefined => { const n = num(s, 0); return n > 0 ? n : undefined; };
/** 数值框现在的值；没渲染的行、清空了的框照打开面板时那个数 */
const at = (v: Form, c: CreateCtx, k: FormKey): number => num(v[k], num(c.shown[k], 0));
const seedAt = (v: Form, c: CreateCtx, k: "genSeed" | "tplSeed"): number => seedNum(v[k]) || seedNum(c.shown[k]);
const clampTo = (x: number, [lo, hi]: readonly [number, number]): number => Math.max(lo, Math.min(hi, x));

/** 图幅那几行：形态互斥＝只落该形态真读的那一项（球面只有半径、平面只有每度里程） */
function sizeSpec(v: Form, c: CreateCtx): Pick<BlankWorldSpec, "worldModel" | "planetRadiusKm" | "kmPerDeg" | "bbox"> {
  const model: WorldModel = (v.model ?? c.shown.model) === "flat" ? "flat" : "sphere";
  return { worldModel: model, planetRadiusKm: model === "sphere" ? clampTo(at(v, c, "radius"), WORLD_RADIUS_KM) : undefined, kmPerDeg: model === "sphere" ? null : clampTo(at(v, c, "kmdeg"), WORLD_KM_PER_DEG),
    bbox: clampWorldBBox(model, { lonMin: at(v, c, "lonMin"), lonMax: at(v, c, "lonMax"), latMin: at(v, c, "latMin"), latMax: at(v, c, "latMax") }) };
}

function strategicSpec(v: Form, c: CreateCtx): BlankWorldSpec {
  return { 名称: (v.名称 ?? "").trim() || "未命名世界", contourM: positive(v.contourM), ...sizeSpec(v, c), terrain: (v.terrain || "auto") as TerrainMode,
    genStyle: v2Style(v.genStyle), genVer: 2, genLand: unit(v.genLand), genMtn: unit(v.genMtn), genIsl: unit(v.genIsl), genRiv: unit(v.genRiv), genWater: unit(v.genWater),
    genSeed: seedAt(v, c, "genSeed"), vault: (v.vault ?? "").trim() || undefined, relief: num(v.relief, 0),
    climate: tget(CLIMATE, v.climate) ? v.climate as Climate : undefined, calendar: calendarPicked(v, c) };
}

/** 「战役年份」那一格能写的样子：存得下的只到月。当占位用，那一格只有九十来像素宽，别再加字 */
export const yearEg = (earth: boolean): string => earth ? "1815 / 前204-8" : "3107 / 3107-3";
/** 「战役年份」读不出来的原因（没填、读得出＝空串）：有它就不建图 */
export function yearIssue(v: Form, c: CreateCtx): string {
  if (!c.tac) return "";
  const cal = calOf(calendarPicked(v, c)), s = (v.byear ?? "").trim(), bad = readWhen(cal, false, s).bad || (yearFormWhole(cal, s) ? "" : `日期无法识别：${s}`);
  return bad && `${bad}　这一格写年或年-月，如 ${yearEg(cal.kind === "earth")}`;
}

/** 战场恒平面：每度里程不在面板上，照带来的那张图，没有就用 blankTacticalWorld 自己的缺省 */
function tacticalSpec(v: Form, c: CreateCtx): BlankTacSpec {
  const calendar = calendarPicked(v, c), cal = calOf(calendar), tpl = v.terrain === "tpl" && tget(TPL_NAME, v.tpl) ? v.tpl as TplKind : undefined;
  return { 名称: (v.名称 ?? "").trim() || "未命名世界", kmPerDeg: c.from?.kmPerDeg != null ? Math.max(1, +c.from.kmPerDeg || 111) : null,
    lon: at(v, c, "clon"), lat: at(v, c, "clat"), diaKm: at(v, c, "dia"), battleYear: readWhen(cal, false, (v.byear ?? "").trim()).t ?? 0, calendar,
    /* 战场模板不是一种 TerrainMode：换成模板键交给 blankTacticalWorld（它把地形初稿记成 snapshot） */
    terrain: v.terrain === "tpl" ? "plain" : (v.terrain || "auto") as TerrainMode, tpl, tplSeed: tpl ? seedAt(v, c, "tplSeed") : undefined,
    genSeed: seedAt(v, c, "genSeed"), genStyle: v1Style(v.genStyle), relief: num(v.relief, 0), contourM: positive(v.contourM), vault: (v.vault ?? "").trim() || undefined,
    period: v.period === "modern" ? "modern" : undefined, lonRef: !!v.lonRef };
}

/** 按面板建一张新图。today＝YYYY-MM-DD */
export function newWorld(v: Form, c: CreateCtx, today: string): World {
  if (!c.tac) return blankWorld(strategicSpec(v, c), today);
  const w = blankTacticalWorld(tacticalSpec(v, c), today);
  if (tget(CLIMATE, v.climate)) w.meta.climate = v.climate as Climate;   // BlankTacSpec 没有气候一项
  return w;
}

/** 照现在的表单会建出来的那张图的尺度（读数用）。战略图不真建：自动生成要算宏观河网，跟着每一下键入重算吃不消 */
export function sizeMeta(v: Form, c: CreateCtx): Meta {
  if (c.tac) return blankTacticalWorld(tacticalSpec(v, c), "").meta;
  const s = sizeSpec(v, c);
  return { worldModel: s.worldModel, bbox: s.bbox, ...(s.planetRadiusKm != null ? { planetRadiusKm: s.planetRadiusKm } : {}), ...(s.kmPerDeg != null ? { kmPerDeg: s.kmPerDeg } : {}) };
}

/* ================= 尺度读数 ================= */
const kmTxt = (km: number): string => String(km < 100 ? +km.toFixed(1) : Math.round(km));
/** 新建面板的「尺度读数」。m＝sizeMeta 给的那份 */
export function sizeReadout(m: Meta): string {
  const b = m.bbox!, cellKm = gridStepDeg(m) * kmPerDeg(m), { kmx, kmy } = kmPerDegXY(m, b), rs = new Set<number>();
  for (let n = 1; n <= BRUSH_NOTCHES; n++) rs.add(brushRadiusCells(m, "terrain", n));
  const cell = `格边 ${fmtBrushKm(cellKm)} · 最小笔刷实得 ${fmtBrushKm(brushActualKm(m, "terrain", brushRadiusCells(m, "terrain", 1)))}`;
  const few = rs.size === BRUSH_NOTCHES ? "" : `；笔刷只分得出 ${rs.size} 档（共 ${BRUSH_NOTCHES} 档）——图大，格子放粗，相邻几档一样宽`;
  return m.mapKind === "tactical" ? `平面战场 · 边长 ${kmTxt((b.latMax - b.latMin) * kmy)} km ⇒ 网格 ${m.gridN}×${m.gridN} · ${cell} · 边长上限 ${TAC_DIA_KM[1]} km${few}`
    : `约 ${kmTxt((b.lonMax - b.lonMin) * kmx)} × ${kmTxt((b.latMax - b.latMin) * kmy)} km · ${cell}${few}`;
}
