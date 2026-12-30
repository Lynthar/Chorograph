/* 编辑操作内核（纯函数，node:test 可测）：对世界对象的具体改动。
   语义对齐旧实现：删地点连带清理其连线与派系 territory 引用；新对象 id 走 core/util.newId；
   数据经度一律折回本初域（平面世界不折）。撤销/广播由调用方经 state.mutateWorld 走管线。 */
import { frameLonRef, geoLon, lonRefOf, shortLon, wrapLon } from "../core/geo.ts";
import { lonRefLock } from "../core/tactical.ts";
import { clampToFrame, inFrame, mapFrame } from "../core/frame.ts";
import { DH_MAX_M, buildSurface, elevSmooth, elevUnitM, upliftCells, type RuleField } from "../core/elev.ts";
import { bodyAt, waterMask, waterTopo, type WaterHit } from "../core/waters.ts";
import { landformer } from "../core/demimport.ts";
import { kmPerDeg, lonCos } from "../core/geo.ts";
import type { RaiseIn } from "../core/raise.ts";
import { erodeMode, erodePending, type ErodeMode } from "../core/erode.ts";
import { brushZones, encodeZones, paintedZones, zoneGeom } from "../core/climzone.ts";
import { HEX6, newId, parseKV, tget } from "../core/util.ts";
import { calOf, quantT } from "../core/calendar.ts";
import { segClipRect } from "../core/geometry.ts";
import { activeAt } from "../core/time.ts";
import { genRiverEdges, riverCells } from "../core/world.ts";
import { meanderSeed } from "../render/meander.ts";
import { TRACK_OK, arrowMul, isModern, setUnitPoint, idxAt, type TrackKey, trackDeclAt, type TrackText } from "../core/units.ts";
import { ALL_KINDS, ARR_L, ARR_W, armOptional, canonComposite, CERTAINTY, LANDFORM_ORDER, MZ_MAX, NOTE_MARKS, parseComposite } from "../core/constants.ts";
import { baseCells, buildGridCells, gridGeom, stampRect, type Grid } from "../core/grid.ts";
import type { Arm, Asset, BaseOverrides, BBox, Certainty, Decor, Edge, Faction, HeightOverride, Meta, NodeRange, NoteMark, Op, Owner, Phase, TerrainId, TerrainOverride, Timed, TrackPt, Unit, UpliftOverride, World, WorldNode, WaterMark } from "../core/types.ts";

export const newNodeId = (): string => newId("n");
export const newEventId = (): string => newId("ev");

/** 数据经度：球面折回 ±180、平面原样（对应旧 wrapLonData） */
export const dataLon = (meta: Meta | undefined, lon: number): number =>
  wrapLon(lon, (meta || {}).worldModel === "flat");

/* 「⏳新对象时间段」：勾选后新画的地点/连线/布景/地形涂改带 since/until（对齐旧 applyEra；
   调用方在创建点位传 eraNewSig 当前值，本函数保持纯函数可测）。 */
export interface EraNew { on: boolean; since: number | null; until: number | null }
export function applyEra<T extends { since?: number | null; until?: number | null }>(o: T, era?: EraNew | null): T {
  if (era && era.on) {
    if (era.since != null && isFinite(era.since)) o.since = era.since;
    if (era.until != null && isFinite(era.until)) o.until = era.until;
  }
  return o;
}

/** 「⏳」的时段 [起, 止)，留空一侧＝±∞；没勾或两侧都空＝null */
export function eraSpan(era?: EraNew | null): readonly [number, number] | null {
  const e = applyEra<Timed>({}, era);
  return e.since == null && e.until == null ? null : [e.since ?? -Infinity, e.until ?? Infinity];
}
/** 从 o 的时段里挖掉 [a, b)：剩下起之前、止之后的一两段，整个落在里面＝空；没重叠、[a, b) 倒置＝原样那一个 */
function cutSpan<T extends Timed>(o: T, [a, b]: readonly [number, number]): T[] {
  const s = o.since ?? -Infinity, u = o.until ?? Infinity;
  if (!(a < b) || s >= b || u <= a) return [o];
  return [...(s < a ? [{ ...o, until: a }] : []), ...(u > b ? [{ ...o, since: b }] : [])];
}

/* 落点精度统一 4 位小数（2026-08 审查修正，原 3 位）：三位＝111m 量子，在 100m 战术格上新落的
   点/章/线会从光标处跳开半格（高倍下十几像素可见），且粗于移动路径（moveNode/setUnitPoint 本就
   4 位）。四位≈11m，与移动同准。 */

/** 经度压过的战术图落点经度取 6 位：键入的 4 位真实经度换到图上再换回来仍是原数（图上只留 4 位会差末位） */
const lonDec = (meta: Meta | undefined): number => lonRefOf(meta) ? 6 : 4;

/** 给人看的经度：经度压过的战术图换回真实经度、取 4 位，其余原样（键入的经度用 core/geo.mapLon 换回图上） */
export const shownLon = (meta: Meta | undefined, x: number): number => lonRefOf(meta) ? +geoLon(meta, x).toFixed(4) : x;

/** 经度换算的开关：开＝按图幅中心记 meta.lonRef，关＝删键；锁住的图（core/tactical.lonRefLock）不动。
    只换读数、键入与 GeoJSON 的换算，已放的对象不挪。返回改没改 */
export function setLonRef(w: World, on: boolean): boolean {
  if (lonRefLock(w) != null || on === !!lonRefOf(w.meta)) return false;
  if (on) w.meta.lonRef = frameLonRef(mapFrame(w.meta)); else delete w.meta.lonRef;
  return true;
}

/** 点对象落点：先钳进图幅（拖到图廓就停在图廓上，判据在 core/frame），再折回经度、取四位小数（经度见 lonDec） */
export function placeLL(meta: Meta | undefined, lon: number, lat: number): [number, number] {
  const [lo, la] = clampToFrame(mapFrame(meta), lon, lat);
  return [+dataLon(meta, lo).toFixed(lonDec(meta)), +la.toFixed(4)];
}

/* 旧档或手编档里落在图廓外的点对象：被图廓外的纸盖住、也点不到。只算点（地点、布景、部队航点）——
   线跨出图廓是常态（河从图边流出去）；缺坐标的地点本就不画，不算在外。 */
const isOutside = (w: World) => {
  const f = mapFrame(w.meta);
  return (o: { lon: number; lat: number }) => isFinite(+o.lon) && isFinite(+o.lat) && !inFrame(f, +o.lon, +o.lat);
};

/** 图廓外的点对象数：地点、布景各按个数，部队有任一航点在外算一个 */
export function outsideCount(w: World): number {
  const out = isOutside(w);
  return w.nodes.filter(out).length + (w.decor || []).filter(out).length
    + (w.units || []).filter(u => (u.track || []).some(out)).length;
}

/** 把 outsideCount 数到的点钳到图廓上（数据只在作者点了才动，一次撤销） */
export function pullIntoFrame(w: World): void {
  const out = isOutside(w), f = mapFrame(w.meta);
  const pull = (o: { lon: number; lat: number }): void => {
    if (out(o)) { const [lo, la] = clampToFrame(f, +o.lon, +o.lat); o.lon = +lo.toFixed(4); o.lat = +la.toFixed(4); }
  };
  w.nodes.forEach(pull); (w.decor || []).forEach(pull);
  for (const u of w.units || []) (u.track || []).forEach(pull);
}

/** 起讫输入（数字串）落键：空或不是数字＝删键，缺席＝不动。倒置照样写进去，由提交处报 */
export function putSpan(o: Timed, v: { since?: string; until?: string }): void {
  for (const k of ["since", "until"] as const) {
    const s = v[k];
    if (s === undefined) continue;
    const x = parseFloat(s);
    if (isFinite(x)) o[k] = x; else delete o[k];
  }
}

/** 新建地点（旧 addNodeAt：缺省 city 起步；柱B 起「地点」子工具类型 chips 可预选 type,类型仍可在表单里改） */
export function addNode(w: World, 名称: string, lon: number, lat: number, type = "city", id = newNodeId()): WorldNode {
  const [plon, plat] = placeLL(w.meta, lon, lat);
  const n: WorldNode = { id, 名称, lon: plon, lat: plat, type, faction: null, 字段: {}, note: "" };
  w.nodes.push(n);
  return n;
}

/** 新建标注（v0.15 净新）：自由文本注记——名称即图面文本，字号/屏幕角/派系色在表单里改 */
export function addLabel(w: World, 文本: string, lon: number, lat: number, id = newNodeId()): WorldNode {
  const [plon, plat] = placeLL(w.meta, lon, lat);
  const n: WorldNode = { id, 名称: 文本, lon: plon, lat: plat, type: "label", faction: null };
  w.nodes.push(n);
  return n;
}

/** 新增事件点：默认战役、年份取当前 */
export function addEvent(w: World, 名称: string, lon: number, lat: number, yearNow: number, id = newEventId()): WorldNode {
  const [plon, plat] = placeLL(w.meta, lon, lat);
  const nd: WorldNode = { id, 名称, lon: plon, lat: plat, type: "event", evtype: "battle", year: yearNow, 字段: {}, note: "" };
  w.nodes.push(nd);
  return nd;
}
/** 在某地点旁新增事件点：挪开 dLon / dLat 度（调用方按屏幕像素折），那一侧出了图廓就往另一侧挪——钳到图廓上会离开原地 */
export function addEventNear(w: World, at: WorldNode, 名称: string, yearNow: number, dLon: number, dLat: number, id = newEventId()): WorldNode {
  const f = mapFrame(w.meta);
  return addEvent(w, 名称, at.lon + (inFrame(f, at.lon + dLon, at.lat) ? dLon : -dLon), at.lat + (inFrame(f, at.lon, at.lat + dLat) ? dLat : -dLat), yearNow, id);
}

/** 删地点 + 连带清理（旧 removeNodeRefs）：其连线、派系 territory 里的引用 */
export function removeNode(w: World, id: string): boolean {
  const n = w.nodes.find(x => x.id === id);
  if (!n) return false;
  w.nodes = w.nodes.filter(x => x !== n);
  w.edges = w.edges.filter(e => e.from !== id && e.to !== id);
  w.factions.forEach(f => {
    if (!f.territory) return;
    f.territory = f.territory.filter(t => t !== id);
    if (!f.territory.length) delete f.territory;
  });
  return true;
}

/** 连线：同两端同类型视为已存在（不重复建） */
export function addEdge(w: World, from: string, to: string, type: Edge["type"]): Edge | null {
  if (from === to) return null;
  if (w.edges.some(e => e.type === type && ((e.from === from && e.to === to) || (e.from === to && e.to === from)))) return null;
  const e: Edge = { id: newId("e"), from, to, type };
  w.edges.push(e);
  return e;
}

export function removeEdge(w: World, id: string): boolean {
  const e = w.edges.find(x => x.id === id);
  if (!e) return false;
  muteGenRiver(w, e);
  w.edges = w.edges.filter(x => x !== e);
  return true;
}

/* —— 生成的河：只换带 gen 标记的；删掉或改过的记进 genRiverOff，重抽时过半落在里面的不画（core/world.genRiverEdgesOf）—— */
const isGenRiver = (e: Edge): boolean => e.gen === true && e.type === "river";
/** 删改一条生成的河之前记下它经过的格；不是生成的河不记 */
export function muteGenRiver(w: World, e: Edge): void {
  if (!isGenRiver(e) || !Array.isArray(e.pts)) return;
  const s = new Set(w.genRiverOff || []);
  for (const c of riverCells(w.meta, e.pts)) s.add(c);
  w.genRiverOff = [...s].sort((a, b) => a - b);
}
const sameNums = (a: number[] | undefined, b: number[] | undefined): boolean => a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
/* 生成河的可选键只有 ws / mz（新抽的还没有 id，不比）：逐项比过再比键数，存档里多带或少带一个键的旧河也算不同、照换 */
const nKeys = (e: Edge): number => Object.keys(e).length - ("id" in e ? 1 : 0);
const sameGen = (a: Edge, b: Edge): boolean => a.widthM === b.widthM && sameNums(a.ws, b.ws) && sameNums(a.mz, b.mz) && nKeys(a) === nKeys(b)
  && !!a.pts && !!b.pts && a.pts.length === b.pts.length && a.pts.every((p, i) => p[0] === b.pts![i][0] && p[1] === b.pts![i][1]);
/** 生成的河换成 add：逐条按值相同就不动（返回 false＝没改，开图时与存档逐字同就零写入）；非生成的连线保持原序，生成的河排在最后，没变的那几条还是原来的对象 */
export function syncGenRivers(w: World, add: Edge[]): boolean {
  const cur = w.edges.filter(isGenRiver);
  if (cur.length === add.length && cur.every((e, i) => sameGen(e, add[i]))) return false;
  w.edges = w.edges.filter(e => !isGenRiver(e)).concat(add.map(e => cur.find(c => sameGen(c, e)) || { id: newId("e"), ...e }));
  return true;
}

/** 新增一条自由画线（pts 折线、无端点），返回新边 */
export function addFreeEdge(w: World, pts: [number, number][], type: Edge["type"]): Edge {
  const e: Edge = { id: newId("e"), type, pts };
  w.edges.push(e);
  return e;
}
/* —— 折线的点（连线与作战线同一套）：挪、添、删只在这三个函数，一律换新数组；河的逐点宽 ws 与曲流强度 mz 跟着 pts 一起增删 —— */
/** 折线上的一处：k＝第几个点，lo / hi＝它前后不跟着动的那两个点（到头了就是 k 自己），见 render/linehandles.LineHandle */
export interface LineSpot { k: number; lo: number; hi: number }
/** 动点之前：生成的河从此归用户（曲流一并去掉——它画出来就是直的）；要动首点的河先记下曲流的种子 */
function claimLine(w: World, line: Edge | Op, head: boolean): void {
  const e = line as Edge;
  if (e.gen) { muteGenRiver(w, e); delete e.gen; delete e.mz; }
  if (head && e.mz && e.mzs == null) e.mzs = meanderSeed(e.pts![0]);
}
const pt5 = (meta: Meta, lon: number, lat: number): [number, number] => [+dataLon(meta, lon).toFixed(5), +lat.toFixed(5)];
/** 从 a 到 b 差几度经、几度纬（球面跨 180° 走短边） */
const degGap = (meta: Meta, a: readonly [number, number], b: readonly [number, number]): [number, number] => [meta.worldModel === "flat" ? b[0] - a[0] : shortLon(b[0] - a[0]), b[1] - a[1]];
/** 把第 k 个点挪到 (lon, lat)。was＝起手时的全部点；lo 与 hi 之间的别的点按离它沿线多远跟着挪，两头的不动 */
export function dragLinePoint(w: World, line: Edge | Op, was: readonly [number, number][], { k, lo, hi }: LineSpot, lon: number, lat: number): void {
  claimLine(w, line, k === 0);
  const off = degGap(w.meta, was[k], [lon, lat]), pts = was.slice();
  pts[k] = pt5(w.meta, lon, lat);
  for (const end of [lo, hi]) {
    const step = Math.sign(k - end), far = [0];   // 自不动的那一头往 k 走，逐点累计走了多远
    for (let j = end; j !== k; j += step) far.push(far[far.length - 1] + Math.hypot(...degGap(w.meta, was[j], was[j + step])));
    for (let i = 1; i < far.length - 1; i++) { const p = was[end + step * i], f = far[i] / far[far.length - 1]; pts[end + step * i] = pt5(w.meta, p[0] + off[0] * f, p[1] + off[1] * f); }
  }
  line.pts = pts;
}
/** 在第 k 个点前面、那一段的正中添一个点 */
export function addLinePoint(w: World, line: Edge | Op, k: number): void {
  claimLine(w, line, false);
  const e = line as Edge, put = <T>(a: T[], v: T): T[] => [...a.slice(0, k), v, ...a.slice(k)], a = line.pts![k - 1], d = degGap(w.meta, a, line.pts![k]);
  line.pts = put(line.pts!, pt5(w.meta, a[0] + d[0] / 2, a[1] + d[1] / 2));
  if (e.ws) e.ws = put(e.ws, (e.ws[k - 1] + e.ws[k]) / 2);
  if (e.mz) e.mz = put(e.mz, Math.round((e.mz[k - 1] + e.mz[k]) / 2));
}
/** 删掉第 k 个点，连同 lo 与 hi 之间跟着它的那些。剩下不到两点＝不删，返回 false */
export function dropLinePoint(w: World, line: Edge | Op, { k, lo, hi }: LineSpot): boolean {
  const keep = <T>(a: T[]): T[] => a.filter((_, j) => j !== k && (j <= lo || j >= hi)), pts = keep(line.pts!);
  if (pts.length < 2) return false;
  claimLine(w, line, k === 0);
  const e = line as Edge;
  line.pts = pts;
  if (e.ws) e.ws = keep(e.ws);
  if (e.mz) e.mz = keep(e.mz);
  return true;
}
/** 按当前生成参数用宏观河网重画生成器的河（中尺度落地后 host 再换成中尺度的）：只换带 gen 标记的，用户改过（标记已删）的不动；
    不是 v2 自动生成的图只撤不画。clear＝地形参数换了、删改记录作废（格号对不上新地形） */
export function regenRivers(w: World, clear: boolean): { removed: number; added: number } {
  if (clear) delete w.genRiverOff;
  const add = genRiverEdges(w.meta, w.genRiverOff), removed = w.edges.filter(isGenRiver).length;
  syncGenRivers(w, add);
  return { removed, added: add.length };
}
/** 新增一条自由画河道：addFreeEdge 的河流便捷形（旧名保留） */
export function addRiver(w: World, pts: [number, number][]): Edge { return addFreeEdge(w, pts, "river"); }

/** 移动地点（拖动/微调/表单共用）：钳进图幅、经度折回、四位小数（placeLL） */
export function moveNode(w: World, id: string, lon: number, lat: number): void {
  const n = w.nodes.find(x => x.id === id);
  if (!n) return;
  [n.lon, n.lat] = placeLL(w.meta, lon, lat);
}

/** 表单里填的数。打不成有限数的（空串、文字、1e999）一律非数，各键照没填处理：无穷大存盘会变成 null */
const formNum = (s: string): number => { const x = parseFloat(s); return isFinite(x) ? x : NaN; };

/** 「键：值」多行文本 → 属性表：值留空的行（没填的模板行）不要 */
export function filledKV(text: string): Record<string, string> {
  return Object.fromEntries(Object.entries(parseKV(text)).filter(([, v]) => v));
}
/** 属性文本落键：缺席＝不动，一行都没填＝删键 */
function putKV(o: { 字段?: Record<string, string> }, text: string | undefined): void {
  if (text === undefined) return;
  const kv = filledKV(text);
  if (Object.keys(kv).length) o.字段 = kv; else delete o.字段;
}

/** 地点表单一次提交（四张表单同规）：空串＝清空（删键），缺席＝不动那个键（没动过的格、没渲染的行） */
export interface NodeFormValues {
  名称?: string; note?: string; link?: string;
  faction?: string;            // ""=中立；undefined=事件点（无此字段）
  radiusKm?: string; since?: string; until?: string;
  kv?: string;
  /* 战术图地点的视域（undefined＝无此栏＝不动；空串＝删键回落缺省） */
  ranges?: NodeRangeDraft[];   // 火力圈逐行
  vision?: string; eyeM?: string;
  radar?: string; radarM?: string; radarTgtM?: string;   // 现代图才有栏
  certainty?: string;          // 可靠性档位（""=确证删键；undefined=不动此键）
  year?: string; sides?: string; result?: string;   // 事件点专属
  fs?: string; pin?: string; mark?: string;   // 标注（type:"label"）专属：字号 px / 屏幕角（""=地图锚定）/ 战场记号（""=只有文字）
}
export function applyNodeForm(n: WorldNode, v: NodeFormValues): void {
  if (v.名称?.trim()) n.名称 = v.名称;
  if (v.note !== undefined) n.note = v.note;
  if (v.link !== undefined) { const lk = v.link.trim(); if (lk) n.link = lk; else delete n.link; }   // 缺键＝用当前名称（读端兜）
  if (v.faction !== undefined) n.faction = v.faction || null;
  if (v.radiusKm !== undefined) { const r = formNum(v.radiusKm); if (r > 0) n.radiusKm = r; else delete n.radiusKm; }
  putSpan(n, v);
  putKV(n, v.kv);
  if (v.ranges !== undefined) setNodeRanges(n, v.ranges);
  putPos(n, "vision", v.vision); putNonNeg(n, "eyeM", v.eyeM);
  putPos(n, "radar", v.radar); putNonNeg(n, "radarM", v.radarM); putNonNeg(n, "radarTgtM", v.radarTgtM);
  if (v.certainty !== undefined) setCertainty(n, v.certainty);
  if (n.type === "event") {
    if (v.year !== undefined) { const y = parseFloat(v.year); if (isFinite(y)) n.year = y; else delete n.year; }
    if (v.sides !== undefined) { const s = v.sides.trim(); if (s) n.sides = s; else delete n.sides; }
    if (v.result !== undefined) { const r = v.result.trim(); if (r) n.result = r; else delete n.result; }
  }
  if (n.type === "label") {
    const old = tget(NOTE_MARKS, n.mark);
    if (v.mark !== undefined) { if (tget(NOTE_MARKS, v.mark)) n.mark = v.mark as NoteMark; else delete n.mark; }
    if (v.fs !== undefined) { const f = formNum(v.fs); if (f > 0 && f !== 13) n.fs = f; else delete n.fs; }   // 13=缺省不落盘
    if (v.pin !== undefined) { if (v.pin) n.pin = v.pin; else delete n.pin; }
    if (n.mark && !n.pin) { if (v.名称 !== undefined) n.名称 = v.名称; }              // 画着记号的可以不写字
    else if (!n.名称) n.名称 = (tget(NOTE_MARKS, n.mark) || old)?.名 || "标注";   // 屏幕角上不画记号、去掉了记号：没有字就什么都不剩，落记号的名字
  }
}

/** 连线表单一次提交（旧 ee_save 语义；widthM=河流真宽米数，>0 存、空/非法删；
    reverse=工事齿面翻转（柱B），真存假删——缺省齿在画线方向左侧不落盘 */
export interface EdgeFormValues { 名称?: string; note?: string; kv?: string; since?: string; until?: string; widthM?: string; meander?: string; reverse?: boolean; faction?: string; certainty?: string }
/** 表单「曲流」的档位（值＝整条的 mz）；"auto"＝随地形，逐点不同的 mz 原样留着 */
export const MEANDER_LEVELS: readonly { v: string; 名: string }[] = [{ v: "0", 名: "无" }, { v: "5", 名: "弱" }, { v: "7", 名: "中" }, { v: "9", 名: "强" }];
/** 一条河当前的曲流档：生成的河（不画弯）、没有 mz 或全 0＝"0"；有弯的点强度都一样＝那个数；逐点不同＝"auto" */
export function meanderLevelOf(e: Edge): string {
  const z = !e.gen && Array.isArray(e.mz) ? e.mz.filter(v => v > 0) : [];
  if (!z.length) return "0";
  return z.every(v => v === z[0]) ? String(z[0]) : "auto";
}
/** 按表单档位写 mz："auto" 不动、"0" 删键；档位只改有弯的点（汇合处与陡段钉住的 0 留着），没有曲流的河整条给（首尾由渲染端钉住） */
export function setMeanderLevel(e: Edge, v: string): void {
  if (v === "auto" || !Array.isArray(e.pts)) return;
  const n = Math.round(+v);
  if (!(n >= 1)) { delete e.mz; return; }
  const k = Math.min(MZ_MAX, n), old = Array.isArray(e.mz) && e.mz.length === e.pts.length && e.mz.some(z => z > 0) ? e.mz : null;
  e.mz = e.pts.map((_, i) => old ? (old[i] > 0 ? k : 0) : k);
}
/** 表单保存：生成的河先记进删改记录（一存就归用户，重抽不再在旁边冒一条一样的），再落表单 */
export function saveEdgeForm(w: World, e: Edge, v: EdgeFormValues): void {
  muteGenRiver(w, e);
  applyEdgeForm(e, v);
}
export function applyEdgeForm(e: Edge, v: EdgeFormValues): void {
  delete e.gen;   // 改过的河归用户：重新生成时不再替换
  if (v.名称 !== undefined) { const s = v.名称.trim(); if (s) e.名称 = s; else delete e.名称; }
  if (v.note !== undefined) { const s = v.note.trim(); if (s) e.note = s; else delete e.note; }
  putKV(e, v.kv);
  putSpan(e, v);
  if (v.widthM !== undefined) {   // 河宽改了就删逐点宽（用户填的是整条一个宽）；曲流强度与宽无关，留着
    const w = formNum(v.widthM), nw = w > 0 ? w : undefined;
    if (nw !== e.widthM) delete e.ws;
    if (nw) e.widthM = nw; else delete e.widthM;
  }
  if (v.meander !== undefined) setMeanderLevel(e, v.meander);
  if (v.reverse !== undefined) { if (v.reverse) e.reverse = true; else delete e.reverse; }
  if (v.faction !== undefined) { if (v.faction) e.faction = v.faction; else delete e.faction; }
  if (v.certainty !== undefined) setCertainty(e, v.certainty);
}

/** 可靠性写入（地点/连线共用，柱B）：确证＝删键不落盘（旧档零迁移）；未知档位按确证处理 */
export function setCertainty(o: { certainty?: Certainty }, v: string): void {
  if (v && tget(CERTAINTY, v)) o.certainty = v as Certainty; else delete o.certainty;
}

/* —— 归属沿革（地点的 owners：归哪个派系；派系的 owners：宗主是谁）——
   不自动排序：ownerAt 按数组顺序取首个命中段，保持用户编排（良构数据不重叠时与顺序无关）。 */
type Owned = { owners?: Owner[] };
export function addOwner(n: Owned, sinceYear: number): void {
  const owners = n.owners || (n.owners = []);
  const o: Owner = { faction: null };
  if (isFinite(sinceYear)) o.since = sinceYear;   // 新段默认从当年起
  owners.push(o);
}
export function removeOwner(n: Owned, i: number): boolean {
  if (!n.owners || !(i >= 0 && i < n.owners.length)) return false;
  n.owners.splice(i, 1);
  if (!n.owners.length) delete n.owners;
  return true;
}
export interface OwnerPatch { faction?: string; since?: string; until?: string }
/** 改一段归属（faction 空=中立/自由；起/止 parseFloat 空删语义） */
export function updateOwner(n: Owned, i: number, patch: OwnerPatch): void {
  const o = n.owners && n.owners[i];
  if (!o) return;
  if (patch.faction !== undefined) o.faction = patch.faction || null;
  putSpan(o, patch);
}

/** 改类型（立即生效那一步）：转成事件点补 evtype/year（对齐旧 ef_type onchange） */
export function changeNodeType(n: WorldNode, type: string, yearNow: number, validEvtype: (t: unknown) => boolean): void {
  n.type = type;
  if (n.type === "event") {
    if (!validEvtype(n.evtype)) n.evtype = "battle";
    if (n.year == null) n.year = yearNow;
  }
}

/* —— 作战线：事件点的 ops[]（战略图画攻势线与防线）与 world.ops（战术图上独立的防线、轨迹与补给线）。evId＝null 指后者 —— */
/** 按 id 找一条作战线，连同它挂在哪个事件点上（独立的线＝null）；没有＝null */
export function findOp(w: World, id: string | null): { op: Op; ev: WorldNode | null } | null {
  if (id == null) return null;
  for (const ev of [null, ...w.nodes]) {
    const op = (ev ? ev.type === "event" && ev.ops : w.ops) || [], hit = op.find(o => o.id === id);
    if (hit) return { op: hit, ev };
  }
  return null;
}
/** 战术图里挂在事件点上的旧攻势线：照旧显示、能删，不能改（攻势线归战略图） */
export const opLocked = (meta: Meta | undefined, op: Op): boolean => (meta || {}).mapKind === "tactical" && op.kind === "attack";
/** 新画的线多粗：轨迹与补给线细（同 render/edges 的 TRAIL_W、SUPPLY_W），其余 3（同旧 push 默认） */
export const OP_W0: Record<Op["kind"], number> = { attack: 3, defense: 3, trail: 1.5, supply: 2, fire: 2.2 };
/** 开火线只留射手与目标两头：手画的抖动会让弹药拐着弯飞（画线预览同走它） */
export const opPts = (kind: Op["kind"], pts: [number, number][]): [number, number][] => kind === "fire" ? [pts[0], pts[pts.length - 1]] : pts;
/** 新增一条作战线：side/troop/label 空。evId＝null 加进 world.ops。返回新线的 id；事件点缺失或不是事件点＝null */
export function addOp(w: World, evId: string | null, kind: Op["kind"], pts: [number, number][]): string | null {
  let ops: Op[];
  if (evId == null) ops = w.ops || (w.ops = []);
  else {
    const ev = w.nodes.find(n => n.id === evId);
    if (!ev || ev.type !== "event") return null;
    ops = ev.ops || (ev.ops = []);
  }
  const id = newId("op");
  ops.push({ id, kind, pts: opPts(kind, pts), side: null, troop: "", label: "", w: OP_W0[kind] });
  return id;
}

/** 删一条作战线（空了删整键，同旧 opDel） */
export function removeOp(w: World, id: string): boolean {
  const hit = findOp(w, id);
  if (!hit) return false;
  const at: { ops?: Op[] } = hit.ev || w;
  at.ops = at.ops!.filter(o => o !== hit.op);
  if (!at.ops.length) delete at.ops;
  return true;
}

/* —— 地形涂改（terrainOverrides[]；对齐旧 paintAt）——
   圆盘笔刷（半径=size-1 格，dr²+dc²≤R²+0.5）逐格：先移除该格「当年生效且同粒度或更细」的旧涂改，
   再写入新涂改；橡皮不写新的（见 eraseTerrain）：单轴（地貌页 / 生态页）只擦那一轴，两轴一起擦＝整枚移除。lon/lat=笔刷中心（数据经度，已折回）。
   新壳不再直改 grid.cells（改完由外壳 rebuild 重建）；era=「⏳新对象时间段」（勾选则涂改带 since/until）。 */
/* 逐 dab 涂改索引（2026-08-10 精度批）：按「涂改中心所在格」分桶。280 密度重涂改图（长平级
   ＝1.6 万条）上，原「盘内逐格 × 全表 filter」每 move 上百万次比较＝拖笔即卡；分桶后每**笔迹路径**
   一次 O(N) 建桶 + 逐格 O(命中数)（2026-08-19 连续批把桶提到路径外——插值后一次 move 可有上百个盘心）。⚠ 桶只是**预筛**，候选仍过全谓词（|Δ|<tol 且 tol=0.4 格
   <半格 ⇒ 命中者必落在中心所在桶＝无漏），负坐标的键折叠也只会多扫、被全谓词拒掉＝语义逐位。 */
const cellKeyOf = (o: { lon: number; lat: number }, bb: BBox, step: number): number => Math.floor((o.lat - bb.latMin) / step) * 4096 + Math.floor((o.lon - bb.lonMin) / step);
const putBucket = <V>(m: Map<number, V[]>, k: number, v: V): void => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
const bucketByCell = <T extends { lon: number; lat: number }>(list: T[], bb: BBox, step: number): Map<number, T[]> => {
  const m = new Map<number, T[]>();
  for (const o of list) putBucket(m, cellKeyOf(o, bb, step), o);   // 桶内保持数组序＝find 首个命中语义可复现
  return m;
};

/* 高程笔的桶（格号 → 图章下标）跨 move 留着：每个 move 都对全部高程涂改重新分桶，涂改多的图（真高程几十万条）白付几十毫秒。
   按数组与长度认；这支笔换出新数组时把补好的桶一起移过去 */
type HeightBuckets = Map<number, number[]>;
const hovBkt = new WeakMap<HeightOverride[], { n: number; lonMin: number; latMin: number; step: number; m: HeightBuckets }>();
function heightBuckets(ovs: HeightOverride[], bb: BBox, step: number): HeightBuckets {
  const hit = hovBkt.get(ovs);
  if (hit && hit.n === ovs.length && hit.lonMin === bb.lonMin && hit.latMin === bb.latMin && hit.step === step) return hit.m;
  const m: HeightBuckets = new Map();
  ovs.forEach((o, j) => putBucket(m, cellKeyOf(o, bb, step), j));   // 桶内保持数组序＝找到的是头一个命中的
  return m;
}

/* 涂改要不要记自身块尺寸——判据自 2026-08-12 起**不再是「是不是战术图」**:缺 step 键＝按 1° 粗块
   解读(`grid.ts`/`erode.ts`/`elev.ts` 三处 `+(o.step) || step` 与 `core/tactical.ts` 烘焙的 `|| 1` 同规),
   故凡格细于 1° 都必须记。战略图一开网格密度就落在这一档,不记则烘焙成战术图时按 1° 粗块盖章
   ＝面积三十几倍。战术图恒记＝旧行为逐位(它的 step 本就 <1,这一支只是把老语义原样留着)。 */
const recordBlockStep = (w: World, step: number): boolean =>
  ((w.meta || {}) as { mapKind?: string }).mapKind === "tactical" || step < 1;

/* —— 手动档的侵蚀底图（world.baseOverrides，读端 core/erode.erodeBasis）—— */
/** 手动档下改三轴涂改之前调：这一轴还跟着现状走，就把改前那个数组钉成侵蚀看到的（三支笔都只换新数组与新记录，不原地改）。
    写入口漏调＝笔下的改动悄悄进了侵蚀输入：画面当时不变，下次整图重算（开图、撤销、换设置）地形自己变 */
function pinBase(w: World, axis: keyof BaseOverrides): void {
  if (erodeMode(w.meta) !== "base") return;
  const b = w.baseOverrides || (w.baseOverrides = { height: [], uplift: [] });   // 键缺＝没记过：高程与抬升不进侵蚀（erodeBasis 同读法）
  if (b[axis]) return;
  if (axis === "terrain") b.terrain = w.terrainOverrides || [];
  else if (axis === "height") b.height = w.heightOverrides || [];
  else b.uplift = w.upliftOverrides || [];
}
/** 「侵蚀」命令：把现在的三轴涂改整个收进侵蚀（只在手动档有东西可收时动）。返回动了没有 */
export function foldIntoErosion(w: World): boolean {
  if (!erodePending(w)) return false;
  w.baseOverrides = {};
  return true;
}
/** 换侵蚀计算档：进手动档＝现状整个算侵蚀过的（从自动档来画面不变）；离开手动档删记录，免得日后切回来读到过期的那份 */
export function setErodeMode(w: World, mode: ErodeMode): void {
  if (mode === erodeMode(w.meta)) return;
  if (mode === "all") delete w.meta.erode; else w.meta.erode = mode;
  if (mode === "base") w.baseOverrides = {}; else delete w.baseOverrides;
}

/** 各格上叠着哪些章（keys＝格号 r·4096 + c；按数组次序，后来的盖前面的），不看时段 */
function coverOf(list: readonly TerrainOverride[], grid: Grid, keys: Iterable<number>): Map<number, TerrainOverride[]> {
  const on = new Map<number, TerrainOverride[]>();
  let r0 = Infinity, r1 = -1, c0 = Infinity, c1 = -1;
  for (const k of keys) {
    const r = Math.floor(k / 4096), c = k % 4096;
    on.set(k, []);
    r0 = Math.min(r0, r); r1 = Math.max(r1, r); c0 = Math.min(c0, c); c1 = Math.max(c1, c);
  }
  for (const o of list) {
    const s = stampRect(o, grid);
    if (s) for (let r = Math.max(s.r0, r0); r <= Math.min(s.r1, r1); r++) for (let c = Math.max(s.c0, c0); c <= Math.min(s.c1, c1); c++) on.get(r * 4096 + c)?.push(o);
  }
  return on;
}
/** 一格最上面那枚章的值（只算 ok 的）；一枚没有＝底稿 base */
const topOf = (base: string, on: readonly TerrainOverride[], ok: (o: TerrainOverride) => boolean): string => { let t = base; for (const o of on) if (ok(o)) t = o.t; return t; };
/** 一格在 [a, b) 里逐段是什么（底稿 base 叠上 on 那几枚章，再过一遍 over）：值没变的相邻段并成一段 */
function spansOf(base: string, on: readonly TerrainOverride[], [a, b]: readonly [number, number], over: (t: string) => string): { since: number; until: number; t: string }[] {
  const cuts = [a];
  for (const o of on) for (const t of [o.since, o.until]) if (t != null && t > a && t < b) cuts.push(t);
  const out: { since: number; until: number; t: string }[] = [];
  for (const since of cuts.sort((x, y) => x - y)) {
    const t = over(topOf(base, on, o => activeAt(o, since))), last = out[out.length - 1];
    if (last && last.t === t) continue;
    if (last) last.until = since;
    out.push({ since, until: b, t });
  }
  return out;
}

/** 橡皮在一格上擦哪几枚（list＝这一格同粒度的章，按叠放次序）。勾着 ⏳：与时段有重叠的都擦。没勾：当刻最上面那一枚，连同压在它底下、时段一样的
    （从来露不出来）；copy 说一枚在要擦的那一轴上只是照抄底下的，它就不算一层，跟着底下那枚一起擦 */
function eraseHits<T extends Timed>(list: readonly T[], yearNow: number, span: readonly [number, number] | null, copy: (o: T) => boolean = () => false): T[] {
  if (span) return list.filter(o => cutSpan(o, span)[0] !== o);
  const live = list.filter(o => activeAt(o, yearNow)), hits: T[] = [];
  while (live.length) {
    const top = live.pop()!;
    hits.push(top);
    if (!copy(top)) return hits.concat(live.filter(o => (o.since ?? null) === (top.since ?? null) && (o.until ?? null) === (top.until ?? null)));
  }
  return hits;
}

/** 橡皮：擦 keys 这些格上 axis 那一轴（both＝整枚）。从底下往上一枚枚擦：那一轴退成它底下的值，退完与底下一样的那段不留；
    勾着 ⏳ 只动时段里那一截。只换新数组新章——手动档钉住的数组里就是这些对象 */
function eraseTerrain(w: World, grid: Grid, yearNow: number, keys: Iterable<number>, axis: "both" | "lf" | "eco", span: readonly [number, number] | null): boolean {
  const { bb, step } = grid, win = span ?? [-Infinity, Infinity] as const, live = (o: TerrainOverride): boolean => activeAt(o, yearNow);
  const base = baseCells(w.meta, grid, grid.meso, grid.snap), swap = new Map<TerrainOverride, TerrainOverride[]>();
  /** 章 o 的 axis 那一轴退成底下 under 的值 */
  const back = (o: TerrainOverride, under: string): string => {
    const [lf, eco] = parseComposite(o.t), [uLf, uEco] = parseComposite(under);
    return canonComposite(axis === "lf" ? uLf + "/" + eco : lf + "/" + uEco);
  };
  for (const [k, on] of coverOf(w.terrainOverrides, grid, keys)) {
    const r = Math.floor(k / 4096), c = k % 4096, b0 = base[r][c], clon = bb.lonMin + (c + 0.5) * step, clat = bb.latMin + (r + 0.5) * step;
    const hits = new Set(eraseHits(on.filter(o => sameCell(o, clon, clat, step)), yearNow, span, axis === "both" ? undefined : o => {
      const under = topOf(b0, on.slice(0, on.indexOf(o)), live), t = canonComposite(o.t);
      return t !== canonComposite(under) && back(o, under) === t;
    }));
    const below: TerrainOverride[] = [];   // 底下各枚擦过之后的样子
    for (const o of on) {
      const s = o.since ?? -Infinity, u = o.until ?? Infinity, t = canonComposite(o.t), a = Math.max(s, win[0]), b = Math.min(u, win[1]);
      const mid = !hits.has(o) || axis === "both" ? [] : spansOf(b0, below, [a, b], under => { const x = back(o, under); return x === canonComposite(under) ? "" : x; });
      if (!hits.has(o) || (mid.length === 1 && mid[0].t === t)) { below.push(o); continue; }
      const left = cutSpan(o, win).concat(mid.filter(m => m.t).map(m => ({ ...o, t: m.t, ...(m.since > s ? { since: m.since } : {}), ...(m.until < u ? { until: m.until } : {}) })));
      swap.set(o, left);
      below.push(...left);
    }
  }
  if (!swap.size) return false;
  pinBase(w, "terrain");
  w.terrainOverrides = w.terrainOverrides.flatMap(o => swap.get(o) ?? [o]);
  return true;
}

/* 笔下这一格的章：章心落在格心附近、同粒度或更细。尺寸判据的绝对项 +5.1e-5 吸收旧档 step 的 4 位量化（最多 +5e-5），
   被量化撑成「粗块」的同格旧章才擦得掉、盖得掉；重建端（grid / elev / erode）的同式判据锁着黄金基准，不能同改 */
const sameCell = (o: { lon: number; lat: number; step?: number }, clon: number, clat: number, step: number): boolean =>
  Math.abs(o.lon - clon) < step * 0.4 && Math.abs(o.lat - clat) < step * 0.4 && (+(o.step as number) || step) <= step * 1.001 + 5.1e-5;

/** 一串盘心（半径 size-1 格）盖住的图内各格（格号 r·4096 + c：c < cols ≤ 4096，唯一），按扫过的次序。skip＝这一笔已经擦过的格，盖到的顺手记进去 */
function brushCells(grid: Grid, path: readonly (readonly [number, number])[], size: number, skip?: Set<number>): Set<number> {
  const { bb, step, cols, rows } = grid, R = size - 1, out = new Set<number>();
  for (const [lon, lat] of path) {
    const c0 = Math.floor((lon - bb.lonMin) / step), r0 = Math.floor((lat - bb.latMin) / step);
    for (let dr = -R; dr <= R; dr++) for (let dc = -R; dc <= R; dc++) {
      const r = r0 + dr, c = c0 + dc, k = r * 4096 + c;
      if (dr * dr + dc * dc <= R * R + 0.5 && r >= 0 && r < rows && c >= 0 && c < cols && !skip?.has(k)) out.add(k);
    }
  }
  if (skip) for (const k of out) skip.add(k);
  return out;
}
/** 笔心走到哪儿了：last＝现在的位置（格为单位的列、行），R＝上一段的笔刷半径 */
interface Sweep { last: readonly [number, number]; R: number }
/** 雕刻、「擦回原样」与地貌笔复位手雕高程共用的落笔范围：接着这一笔的上一个落点，笔心沿直线逐格走，返回新盖到的图内各格。
    一笔盖着的＝笔心走过的每一格的圆盘之并，只看路径，与手速、一个事件跨多远、补插得多密都无关 */
function sweepCells(grid: Grid, path: readonly (readonly [number, number])[], size: number, stroke: TerrainStroke = { n: 0 }): Set<number> {
  const { bb, step, cols, rows } = grid, R = size - 1, out = new Set<number>();
  const half = Array.from({ length: 2 * R + 1 }, (_, i) => Math.floor(Math.sqrt(R * R + 0.5 - (i - R) ** 2)));   // 圆盘各行（各列同）的半宽
  const hit = (r: number, c: number): void => { if (r >= 0 && r < rows && c >= 0 && c < cols) out.add(r * 4096 + c); };
  for (const [lon, lat] of path) {
    /* 笔心错开格线不到百万分之一格：直线正好压着格线或穿过格角时，算哪一格全凭末位舍入，补插疏密一变就差出整条边 */
    const x = (lon - bb.lonMin) / step + 7.549e-7, y = (lat - bb.latMin) / step + 5.698e-7, c1 = Math.floor(x), r1 = Math.floor(y), was = stroke.at;
    const from = was && Math.abs(x - was.last[0]) * step < 180 ? was.last : null, [x0, y0] = from ?? [x, y];   // 跨过 180° 经线：经度折了回来，从新的位置起
    const sc = Math.sign(x - x0), sr = Math.sign(y - y0);
    let c = Math.floor(x0), r = Math.floor(y0);
    if (!from || was!.R !== R) for (let d = -R; d <= R; d++) for (let e = -half[d + R]; e <= half[d + R]; e++) hit(r + d, c + e);
    while (c !== c1 || r !== r1) {   // 先撞上竖格线就走列，否则走行；每走一格只报新盖到的那一弯
      if (r === r1 || c !== c1 && (c + +(sc > 0) - x0) * sc * Math.abs(y - y0) <= (r + +(sr > 0) - y0) * sr * Math.abs(x - x0)) { c += sc; for (let d = -R; d <= R; d++) hit(r + d, c + sc * half[d + R]); }
      else { r += sr; for (let d = -R; d <= R; d++) hit(r + sr * half[d + R], c + d); }
    }
    stroke.at = { last: [x, y], R };
  }
  return out;
}

/** 一笔地形的累计：n＝复位了几处手雕高程（收笔回执用）；done＝这一笔动过的格（雕刻、「擦回原样」与没勾 ⏳ 的橡皮）——
    一笔在一格上只加一次、只擦一层，来回拖不会越叠越高、一路擦到底；at＝笔心走到哪儿了（sweepCells 记） */
export interface TerrainStroke { n: number; done?: Set<number>; at?: Sweep }
/** 没勾 ⏳ 的橡皮跳过这一笔擦过的格；勾着时擦几遍都一样，不用记 */
const eraseCells = (grid: Grid, path: readonly (readonly [number, number])[], size: number, span: readonly [number, number] | null, stroke?: TerrainStroke): Set<number> =>
  brushCells(grid, path, size, span || !stroke ? undefined : stroke.done ??= new Set());

export function paintTerrainAt(w: World, grid: Grid, yearNow: number, lon: number, lat: number,
  t: string, size: number, erase: boolean, era?: EraNew | null,
  axis: "both" | "lf" | "eco" = "both"): boolean {   // t=复合串（两轴）；axis=单轴笔刷时只并入 / 只擦该轴、另一轴留旧格值
  return paintTerrainPath(w, grid, yearNow, [[lon, lat]], t, size, erase, era, axis);
}

/** 指定一片水是海是湖（auto＝撤掉指定）、改它的名字。一片里有好几条记录时一起改：各条说法不一，改一条看不出变化 */
export function setWater(w: World, q: WaterHit, p: { kind?: "sea" | "lake" | "auto"; name?: string }): boolean {
  const all = (w.meta.waters || []).map(x => ({ ...x })), mine = q.marks.map(k => all[k]);
  if (!mine.length) { const x: WaterMark = { lon: +q.lon.toFixed(6), lat: +q.lat.toFixed(6) }; all.push(x); mine.push(x); }
  if (p.kind) for (const x of mine) if (p.kind === "auto") delete x.kind; else x.kind = p.kind;
  if (p.name !== undefined) { const x = mine.find(y => y.名称) || mine[0]; if (p.name) x.名称 = p.name; else delete x.名称; }
  const left = all.filter(x => x.kind || x.名称);
  if (JSON.stringify(left) === JSON.stringify(w.meta.waters || [])) return false;
  if (left.length) w.meta.waters = left; else delete w.meta.waters;
  return true;
}
/** 地貌改过之后（grid＝改之前的网格，keys＝改过的格）：记着水的那一点成了陆地，而那片水还有剩的，就挪到剩下的里最近的一格——在湖心涂个岛，湖名与指定不该跟着没 */
function keepWaterMarks(w: World, grid: Grid, yearNow: number, keys: Set<number>): void {
  const { bb, step, cols, rows } = grid, at = (q: WaterMark): [number, number] => [Math.floor((q.lat - bb.latMin) / step), Math.floor((q.lon - bb.lonMin) / step)];
  if (!(w.meta.waters || []).some(q => { const [r, c] = at(q); return keys.has(r * 4096 + c); })) return;
  const now = waterMask(buildGridCells(w.meta, w.terrainOverrides, yearNow, grid.meso, grid.snap)), { lab } = waterTopo(waterMask(grid), cols, rows);
  w.meta.waters = w.meta.waters!.map(q => {
    const [r, c] = at(q), b = bodyAt(lab, grid, q.lon, q.lat);
    if (b < 0 || now[r * cols + c]) return q;
    let best = -1, bd = Infinity;
    for (let i = 0; i < lab.length; i++) if (lab[i] === b && now[i]) { const y = Math.floor(i / cols) - r, x = i % cols - c, d = x * x + y * y; if (d < bd) { bd = d; best = i; } }
    return best < 0 ? q : { ...q, lon: +(bb.lonMin + (best % cols + 0.5) * step).toFixed(6), lat: +(bb.latMin + (Math.floor(best / cols) + 0.5) * step).toFixed(6) };
  });
}

/* 一次落一串盘心（2026-08-19 笔画连续批：一次 pointermove 的插值路径）。逐点各调一次
   paintTerrainAt 也能画出连续笔迹，但有两处代价：① 每点重建一次 O(涂改数) 的桶；② **同一格被
   相邻两盘覆盖时会重复入库**（新写的涂改不在桶里，后一盘看不见它）——一笔下来能把同一格涂改
   翻两三倍。故收成路径版：桶只建一次，brushCells 保证同一格只处理一次（同一笔同一格的写入值恒等
   ——笔刷与基面格值在这一串里都不变，故跳过后来者与写两遍等价）。 */
export function paintTerrainPath(w: World, grid: Grid, yearNow: number,
  path: readonly (readonly [number, number])[],
  t: string, size: number, erase: boolean, era?: EraNew | null,
  axis: "both" | "lf" | "eco" = "both", stroke?: TerrainStroke): boolean {
  const { bb, step, cells } = grid, span = eraSpan(era);
  if (span && !(span[0] < span[1])) return false;   // 倒置的时段：哪一年都不出现
  if (erase && stroke) stroke.at = undefined;   // 橡皮不复位手雕高程：半途切回画笔，从那时的位置起
  if (erase) {
    const keys = eraseCells(grid, path, size, span, stroke), hit = eraseTerrain(w, grid, yearNow, keys, axis, span);
    if (hit) keepWaterMarks(w, grid, yearNow, keys);
    return hit;
  }
  const recStep = recordBlockStep(w, step);
  const prec = step >= 0.05 ? 2 : 4;
  const [brLf, brEco] = parseComposite(t);   // 笔刷复合的两轴分量（单轴模式各取其一并入现格）
  const ovs = w.terrainOverrides || [];
  /* 地貌笔＝重定基面：涂到的格子把**当刻生效的手雕高程一并复位**（同粒度或更细，同类型涂改
     移除之规）——雕痕存在独立的 heightOverrides 层，地貌笔不清它时「涂平原盖不掉雕出的山」，
     且雕痕下的格子往往本就是平原类型＝涂平原零改动、字面意义的「刷不动」（2026-08-08 用户实报）。
     只在**落笔**时清（橡皮各轴自守）；生态轴不清——林可以长在雕出的山上。 */
  const wipeHov = axis !== "eco";
  const hovs = w.heightOverrides;
  const bkt = bucketByCell(ovs, bb, step);
  const hbkt = wipeHov && hovs && hovs.length ? bucketByCell(hovs, bb, step) : null;
  /** 笔下这一格里归这一笔管的那几枚，各自剩下的几段（全撤＝空）。带时段的落笔只管自己的 [起, 止)，时段之外每一年都与落笔前一样：
      旧章只删整个落在时段里的（再也不会出现），别的由排在后面的新章盖住；手雕高程是相加的，盖不住，切掉时段里那一截 */
  const cut = <T extends TerrainOverride | HeightOverride>(list: readonly T[] | undefined, clon: number, clat: number): [T, T[]][] =>
    (list || []).filter(o => sameCell(o, clon, clat, step) && (span || activeAt(o, yearNow))).map(o => [o, span ? cutSpan(o, span) : []]);
  const deadT = new Set<TerrainOverride>(), cutH = new Map<HeightOverride, HeightOverride[]>();
  const added: TerrainOverride[] = [];
  const raised = axis === "eco" ? raisedKeys(ovs, bb, step) : null;   // 造山改的地貌还在底下：标记跟着新章走，「擦回原样」才退得回去
  const put = (r: number, c: number, cellT: string, e: EraNew | null | undefined): void => {
    const ov: TerrainOverride = { lon: +(bb.lonMin + (c + 0.5) * step).toFixed(prec), lat: +(bb.latMin + (r + 0.5) * step).toFixed(prec), t: cellT };
    /* step 记 7 位小数（原 4 位，对齐旧 paintAt 的存档格式，键语义不变）：4 位在细格上可向上量化
       超过 0.1%（0.000573→0.0006），重建被 1.001 容差判成粗块＝一格涂改扩成 2×2 且橡皮擦不掉；
       7 位误差 ≤5e-8，对合法最细格 0.0002° 恒在容差内。 */
    if (recStep) ov.step = +step.toFixed(7);   // 细格涂改记录自身块尺寸（与继承的 1° 粗块区分）
    if (raised && raised.has(r * 4096 + c)) ov.up = true;
    added.push(applyEra(ov, e));
  };
  /** 单轴笔刷：并进底下那个值的对应轴（地貌笔改地貌留生态、生态笔改生态留地貌） */
  const over = (under: string): string => {
    const [cLf, cEco] = parseComposite(under);
    return axis === "lf" ? canonComposite(brLf + (cEco === "none" ? "" : "/" + cEco)) : canonComposite(cLf + (brEco === "none" ? "" : "/" + brEco));
  };
  const keys = brushCells(grid, path, size);
  /* 带时段的单轴笔：另一轴在时段里可能变过，逐段照原样留着 */
  const on = span && axis !== "both" ? coverOf(ovs, grid, keys) : null, base = on && baseCells(w.meta, grid, grid.meso, grid.snap);
  for (const k of keys) {
    const r = Math.floor(k / 4096), c = k % 4096, clon = bb.lonMin + (c + 0.5) * step, clat = bb.latMin + (r + 0.5) * step;
    for (const [o, left] of cut(bkt.get(k), clon, clat)) if (!left.length) deadT.add(o);
    if (on) for (const s of spansOf(base![r][c], on.get(k)!, span!, over)) put(r, c, s.t, { on: true, since: s.since, until: s.until });
    else put(r, c, axis === "both" ? t : over(cells[r][c]), era);        // 现格=cells 已含旧涂改+初稿
  }
  /* 手雕高程按雕刻的落笔范围复位：它比上面几个圆盘之并密，只清圆盘盖到的，沿雕刻的原路盖过去会剩一圈边 */
  if (hbkt) for (const k of new Set([...keys, ...sweepCells(grid, path, size, stroke)]))
    for (const [o, left] of cut(hbkt.get(k), bb.lonMin + (k % 4096 + 0.5) * step, bb.latMin + (Math.floor(k / 4096) + 0.5) * step)) if (left[0] !== o) cutH.set(o, left);
  // 与旧逐格 filter+push 的产物同序：存活者按原序 + 新涂按盘序追加（新涂中心互异＝不会互相命中）
  if (!added.length && !cutH.size) return false;   // 整笔在图外
  if (added.length) { pinBase(w, "terrain"); w.terrainOverrides = (deadT.size ? ovs.filter(o => !deadT.has(o)) : ovs).concat(added); keepWaterMarks(w, grid, yearNow, keys); }
  if (cutH.size) { pinBase(w, "height"); w.heightOverrides = hovs!.flatMap(o => cutH.get(o) ?? [o]); }   // 只在真有改动时赋回（缺键不落盘之约）
  if (stroke) stroke.n += cutH.size;
  return true;
}

/* —— 高程涂改（heightOverrides[]；渲染层专用，不动地形类型/寻路）——
   圆盘笔刷逐格**加性**叠加 dh（抬升正/下切负）；同格、同粒度、同时段的图章合并累加，
   累加到恰 0 自动清除（涂上去再涂回来=无痕）。落笔范围见 sweepCells（半径 size-1 格）。
   精度 6 位小数（2026-08-10 米制分档批，原 4 位）：1m/笔 在自定义 elevUnitM（如 3000＝
   0.000333/笔）下 4 位会削去 10%＝雕 100 笔少 10m；清除阈值随之 1e-4→1e-6（0.2m 的旧阈值
   会把大 elevUnitM 下的整笔 1m 当零吞掉）。 */
export function paintHeightAt(w: World, grid: Grid, lon: number, lat: number,
  dh: number, size: number, era?: EraNew | null): boolean {
  return paintHeightPath(w, grid, [[lon, lat]], dh, size, era);
}

/** 路径版：一笔之内每格至多加一次 dh，来回涂、原地蹭都不再多加——中间的格一直盖着、边上的格反复进出，按进出加会蹭出一圈高墙 */
export function paintHeightPath(w: World, grid: Grid, path: readonly (readonly [number, number])[],
  dh: number, size: number, era?: EraNew | null, stroke: TerrainStroke = { n: 0 }): boolean {
  const { bb, step } = grid;
  const recStep = recordBlockStep(w, step);   // 同 paintTerrainAt：细格涂改记录块尺寸
  const prec = step >= 0.05 ? 2 : 4;
  const ovs = w.heightOverrides || [];
  const es = era && era.on && era.since != null && isFinite(era.since) ? era.since : null;
  const eu = era && era.on && era.until != null && isFinite(era.until) ? era.until : null;
  const bkt = heightBuckets(ovs, bb, step);   // 预筛，候选仍过全谓词
  const cap = DH_MAX_M / elevUnitM(w.meta);   // 写端与读端 dhOf 同一上限：笔下存不出读端会钳掉的值
  let out: HeightOverride[] | null = null;    // 头一处改动时抄出来的新数组：旧数组与旧记录不动（手动档的侵蚀底图、host 留的侵蚀原料就是它们）
  const dead = new Set<number>(), done = stroke.done ??= new Set<number>();
  for (const k of sweepCells(grid, path, size, stroke)) {
    if (done.has(k)) continue;
    done.add(k);
    const clon = +(bb.lonMin + (k % 4096 + 0.5) * step).toFixed(prec), clat = +(bb.latMin + (Math.floor(k / 4096) + 0.5) * step).toFixed(prec);
    const at = (bkt.get(k) || []).find(j => { const o = (out || ovs)[j]; return !dead.has(j) && sameCell(o, clon, clat, step) && (o.since ?? null) === es && (o.until ?? null) === eu; });
    const ex = at === undefined ? null : (out || ovs)[at];
    const nd = ex ? Math.max(-cap, Math.min(cap, +(ex.dh + dh).toFixed(6))) : +dh.toFixed(6);
    if (ex && nd === ex.dh) continue;             // 已到幅度上限：这一格不再叠
    const ov: HeightOverride = ex ? { ...ex, dh: nd } : { lon: clon, lat: clat, dh: nd };
    if (recStep) ov.step = +step.toFixed(7);      // 7 位防细格量化误判粗块（同 paintTerrainPath 之规）；并进旧章时顺手把它量化过的 step 校直
    out ||= ovs.slice();
    if (at !== undefined) { out[at] = ov; if (Math.abs(nd) < 1e-6) dead.add(at); }
    else { putBucket(bkt, cellKeyOf(ov, bb, step), out.length); out.push(applyEra(ov, era)); }
  }
  if (!out) return false;
  hovBkt.delete(ovs);
  pinBase(w, "height");
  if (dead.size) w.heightOverrides = out.filter((_, j) => !dead.has(j));
  else { w.heightOverrides = out; hovBkt.set(out, { n: out.length, lonMin: bb.lonMin, latMin: bb.latMin, step, m: bkt }); }
  return true;
}

/** 「擦回原样」：把笔下的手雕高程删掉（同粒度或更细，与地貌笔的复位同规），地势回到没雕过的样子。擦哪几枚同橡皮（eraseHits），
    勾着 ⏳ 只切掉时段里那一截。造山顺带改的地貌（TerrainOverride.up）一起退回去：只擦高程，剩下的是一格格山地的类型高度。没有可擦的＝返 false */
export function wipeHeightPath(w: World, grid: Grid, yearNow: number, path: readonly (readonly [number, number])[], size: number, era?: EraNew | null, stroke: TerrainStroke = { n: 0 }): boolean {
  const ovs = w.heightOverrides, { bb, step } = grid, span = eraSpan(era), done = stroke.done ??= new Set<number>();
  const keys = [...sweepCells(grid, path, size, stroke)].filter(k => !done.has(k));   // 没有可擦的也走一遍：笔心的位置要跟着
  const upK = raisedKeys(w.terrainOverrides, bb, step), back = keys.filter(k => upK.has(k));
  const undone = back.length > 0 && eraseTerrain(w, grid, yearNow, back, "lf", span);
  if (!ovs || !ovs.length) return undone;
  const bkt = heightBuckets(ovs, bb, step), swap = new Map<HeightOverride, HeightOverride[]>();
  for (const k of keys) {
    done.add(k);
    const clon = bb.lonMin + (k % 4096 + 0.5) * step, clat = bb.latMin + (Math.floor(k / 4096) + 0.5) * step;
    const list = (bkt.get(k) || []).map(j => ovs[j]).filter(o => sameCell(o, clon, clat, step));
    for (const o of eraseHits(list, yearNow, span)) swap.set(o, span ? cutSpan(o, span) : []);
  }
  if (!swap.size) return undone;
  pinBase(w, "height");
  w.heightOverrides = ovs.flatMap(o => swap.get(o) ?? [o]);   // 换新数组：桶按数组认
  return true;
}

const upKeys = new WeakMap<TerrainOverride[], Set<number>>();
/** 造山改过地貌的格（格号 r·4096 + c；按数组记忆） */
function raisedKeys(ovs: TerrainOverride[], bb: BBox, step: number): Set<number> {
  let s = upKeys.get(ovs);
  if (!s) { s = new Set(ovs.filter(o => o.up).map(o => cellKeyOf(o, bb, step))); upKeys.set(ovs, s); }
  return s;
}

/** 写回已应用的造山 / 造盆地目标：删空则删键（缺键不落盘） */
function setUplifts(w: World, list: UpliftOverride[]): void {
  if (list.length) w.upliftOverrides = list; else delete w.upliftOverrides;
}
const UP_KEYS = ["lon", "lat", "peakM", "floorM", "step", "since", "until"] as const;
/** 写回草稿：与已应用的那份逐条相同＝没有待应用的，删键（「应用」按钮据此置灰） */
function setDraft(w: World, list: UpliftOverride[]): void {
  const cur = w.upliftOverrides || [];
  if (list.length === cur.length && list.every((o, i) => UP_KEYS.every(k => (o[k] ?? null) === (cur[i][k] ?? null)))) delete w.upliftDraft;
  else w.upliftDraft = list;
}
/** 「应用」：草稿成为已应用的目标（host 据此重解中尺度）；手动档下顺带把抬升那一轴收进侵蚀，地貌与高程两轴不动。没有草稿＝不动 */
export function applyUplift(w: World): boolean {
  if (!w.upliftDraft) return false;
  setUplifts(w, w.upliftDraft);
  delete w.upliftDraft;
  if (erodeMode(w.meta) === "base") delete (w.baseOverrides || (w.baseOverrides = { height: [] })).uplift;   // 键缺＝没记过：高程照旧不进侵蚀
  return true;
}
/* —— 导入高程建的战略图上造山（core/raise）：点「应用」时把此刻看得见的目标算成山，写成高程涂改与地貌涂改 —— */
/** 求解的输入：此刻的地面、当年生效的目标、不许动的格（水面与挨着水的一圈——岸线与湖面因此不变）、画着的河经过的格。没有一格能涂的＝null */
export function raiseInput(w: World, grid: Grid, yearNow: number): RaiseIn | null {
  const { cols, rows, bb, step } = grid, A = upliftCells(w.meta, w.upliftDraft, grid, yearNow);
  if (!A || !A.idx.length) return null;
  const U = elevUnitM(w.meta), kmy = step * kmPerDeg(w.meta), peak = new Float32Array(cols * rows), fixed = new Uint8Array(cols * rows), water = waterMask(grid);
  A.idx.forEach((i, k) => { peak[i] = A.peakM[k]; });
  for (let i = 0; i < water.length; i++) {
    if (!water[i]) continue;
    const r = (i / cols) | 0, c = i - r * cols;
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) fixed[y * cols + x] = 1;
  }
  const river = new Uint8Array(cols * rows);
  for (const e of w.edges) if (e.type === "river" && activeAt(e, yearNow)) for (let k = 1; k < (e.pts || []).length; k++) {
    const [x0, y0] = e.pts![k - 1], [x1, y1] = e.pts![k], t = segClipRect(x0, y0, x1, y1, bb.lonMin, bb.latMin, bb.lonMax, bb.latMax);
    if (t) for (const i of riverCells(w.meta, [[x0 + (x1 - x0) * t[0], y0 + (y1 - y0) * t[0]], [x0 + (x1 - x0) * t[1], y0 + (y1 - y0) * t[1]]])) river[i] = 1;
  }
  return { cols, rows, kmy, peak, fixed, river, wrap: !!grid.wrap, z: buildSurface(w.meta, w.heightOverrides, grid, yearNow).field.map(e => e * U),
    kmx: Float32Array.from({ length: rows }, (_, r) => kmy * lonCos(w.meta, bb.latMin + (r + 0.5) * step)) };
}
/** 增高不到这么多米的格不写 */
const RAISE_MIN_M = 1;
/**
 * 把算好的增高写回：先按抬高之后的起伏把地貌往丘陵、山地、高山升（生态留着、不往低改），再补高程涂改，使屏上的地面恰是 原高程 + dz。
 * 每格的时段照它的目标。写完从草稿里去掉当年生效的目标，别的年份的留着。
 * @param inp 算 dz 用的那份输入：之后世界的地形、年份变过就不能再写（调用方查）
 * @returns 抬高了多少格
 */
export function applyRaise(w: World, grid: Grid, yearNow: number, inp: RaiseIn, dz: Float32Array): number {
  const { cols, rows, bb, step } = grid, U = elevUnitM(w.meta), rec = recordBlockStep(w, step), prec = step >= 0.05 ? 2 : 4, cells: number[] = [];
  for (let i = 0; i < dz.length; i++) if (dz[i] >= RAISE_MIN_M) cells.push(i);
  const goal = new Map<number, UpliftOverride>();   // 每格取峰高最大的那枚目标的时段（同 upliftCells 的取法）
  for (const o of w.upliftDraft || []) {
    const rc = (o.peakM as number) > 0 && activeAt(o, yearNow) ? stampRect(o, grid) : null;
    if (rc) for (let r = rc.r0; r <= rc.r1; r++) for (let c = rc.c0; c <= rc.c1; c++) { const g = goal.get(r * cols + c); if (!g || g.peakM! < o.peakM!) goal.set(r * cols + c, o); }
  }
  const stamp = <T extends object>(i: number, body: T): T & Timed & { lon: number; lat: number; step?: number } => {
    const r = (i / cols) | 0, c = i - r * cols, { since, until } = goal.get(i) || {};
    return applyEra({ lon: +(bb.lonMin + (c + 0.5) * step).toFixed(prec), lat: +(bb.latMin + (r + 0.5) * step).toFixed(prec), ...body, ...(rec ? { step: +step.toFixed(7) } : {}) } as T & Timed & { lon: number; lat: number; step?: number }, { on: true, since: since ?? null, until: until ?? null });
  };
  const up = inp.z.map((e, i) => e + dz[i]), z1 = (i: number): number => up[i], water = waterMask(grid), formOf = landformer({ cols, rows, z: up, kmy: inp.kmy, kmx: r => inp.kmx[r], skip: i => !!water[i] }), keyOf = (i: number): number => ((i / cols) | 0) * 4096 + i % cols;
  const tov = w.terrainOverrides || [], tb = bucketByCell(tov, bb, step), dead = new Set<TerrainOverride>(), lfs: TerrainOverride[] = [];
  for (const i of cells) {
    const r = (i / cols) | 0, c = i - r * cols;
    const [lf, eco] = parseComposite(grid.cells[r][c]), to = formOf(i);
    if (LANDFORM_ORDER.indexOf(to) <= LANDFORM_ORDER.indexOf(lf)) continue;
    const o: TerrainOverride = stamp(i, { t: canonComposite(to + (eco === "none" ? "" : "/" + eco)), up: true as const }), span = eraSpan({ on: true, since: o.since ?? null, until: o.until ?? null });
    for (const q of tb.get(keyOf(i)) || []) if (sameCell(q, bb.lonMin + (c + 0.5) * step, bb.latMin + (r + 0.5) * step, step) && (span ? !cutSpan(q, span).length : activeAt(q, yearNow))) dead.add(q);
    lfs.push(o);
  }
  if (lfs.length) { pinBase(w, "terrain"); w.terrainOverrides = (dead.size ? tov.filter(o => !dead.has(o)) : tov).concat(lfs); }
  /* 换了地貌的格不再取底稿的高程（core/elev.snapDh），差多少要照换过之后的地面算 */
  const now = buildSurface(w.meta, w.heightOverrides, lfs.length ? buildGridCells(w.meta, w.terrainOverrides, yearNow, grid.meso, grid.snap) : grid, yearNow).field;
  const hov = w.heightOverrides || [], hb = heightBuckets(hov, bb, step), out = hov.slice(), cap = DH_MAX_M / U;
  for (const i of cells) {
    const d = z1(i) / U - now[i];
    if (Math.abs(d) < 1e-6) continue;
    const o: HeightOverride = stamp(i, { dh: d });
    const at = (hb.get(keyOf(i)) || []).find(j => sameCell(out[j], o.lon, o.lat, step) && (out[j].since ?? null) === (o.since ?? null) && (out[j].until ?? null) === (o.until ?? null));
    if (at !== undefined) o.dh += out[at].dh;
    o.dh = Math.max(-cap, Math.min(cap, +o.dh.toFixed(6)));
    if (at === undefined) out.push(o); else out[at] = o;
  }
  if (cells.length) { pinBase(w, "height"); w.heightOverrides = out; }
  setDraft(w, (w.upliftDraft || []).filter(o => !activeAt(o, yearNow)));
  return cells.length;
}
/** 待应用的盆地里，有几片的目标盆底不低于现在的地面：下沉只往下压（core/gen2 的 sinkBasins 对整片已在目标以下的不动），应用之后那里不会变。
    按八邻连着的一片算；海里的格、与已应用的一样的片不算。f＝落定的规则场，没有就不报 */
export function idleBasins(w: World, T: number, f: RuleField | null): number {
  const g = gridGeom(w.meta), D = f && upliftCells(w.meta, w.upliftDraft, g, T);
  if (!f || !D || !D.fidx) return 0;
  const A = upliftCells(w.meta, w.upliftOverrides, g, T), was = new Map<number, number>(), left = new Map<number, number>();
  if (A && A.fidx) A.fidx.forEach((i, k) => was.set(i, A.floorM![k]));
  D.fidx.forEach((i, k) => left.set(i, D.floorM![k]));
  let n = 0;
  for (const s of D.fidx) {
    if (!left.has(s)) continue;
    let target = Infinity, low = Infinity, fresh = false;
    const stack = [s], take = (i: number): void => {
      const v = left.get(i)!, r = Math.floor(i / g.cols), c = i - r * g.cols;
      const e = elevSmooth(f.data, f, g.bb.lonMin + (c + 0.5) * g.step, g.bb.latMin + (r + 0.5) * g.step) * elevUnitM(w.meta);
      left.delete(i);
      if (e >= 0) { target = Math.min(target, v); low = Math.min(low, e); }
      if (was.get(i) !== v) fresh = true;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (c + dc >= 0 && c + dc < g.cols && left.has(i + dr * g.cols + dc)) stack.push(i + dr * g.cols + dc);
    };
    while (stack.length) { const i = stack.pop()!; if (left.has(i)) take(i); }
    if (fresh && low <= target && low < Infinity) n++;
  }
  return n;
}
/** 「放弃」：丢掉没应用的草稿 */
export function discardUplift(w: World): boolean {
  if (!w.upliftDraft) return false;
  delete w.upliftDraft;
  return true;
}

/** 画抬升一笔的目标：山＝峰高（米，> 0），盆地＝盆底（米，可为负） */
export type UpliftAim = { peakM: number } | { floorM: number };
/* —— 造山 / 造盆地的目标（v2 战略图高程页，core/elev.upliftOn）：笔只改草稿 upliftDraft（没有就从已应用的那份起），地形等点「应用」——
   圆盘逐格记目标峰高或盆底：同格、同粒度、同时段再涂＝覆盖（不累加，量是「要多高 / 多低」不是「再加多少」；山盆互相覆盖）；
   橡皮擦掉笔下当刻生效的目标（已应用的也擦，应用后那座山才消失）。改了就换新数组。 */
export function paintUpliftPath(w: World, grid: Grid, yearNow: number, path: readonly (readonly [number, number])[],
  aim: UpliftAim, size: number, erase: boolean, era?: EraNew | null): boolean {
  const { bb, step, cells } = grid;
  const recStep = recordBlockStep(w, step);
  const R = size - 1, prec = step >= 0.05 ? 2 : 4;
  const pk = "peakM" in aim ? Math.round(Math.min(DH_MAX_M, aim.peakM)) : NaN, fl = "floorM" in aim ? Math.round(Math.max(-DH_MAX_M, Math.min(DH_MAX_M, aim.floorM))) : NaN;
  if (!erase && !(pk > 0) && !isFinite(fl)) return false;
  const ups = w.upliftDraft || w.upliftOverrides || [];
  const es = era && era.on && era.since != null && isFinite(era.since) ? era.since : null;
  const eu = era && era.on && era.until != null && isFinite(era.until) ? era.until : null;
  const ubkt = bucketByCell(ups, bb, step);
  const deadU = new Set<UpliftOverride>(), added: UpliftOverride[] = [], seen = new Set<number>();
  for (const [lon, lat] of path) {
    const c0 = Math.floor((lon - bb.lonMin) / step), r0 = Math.floor((lat - bb.latMin) / step);
    for (let dr = -R; dr <= R; dr++) for (let dc = -R; dc <= R; dc++) {
      if (dr * dr + dc * dc > R * R + 0.5) continue;
      const r = r0 + dr, c = c0 + dc;
      if (!(cells[r] && cells[r][c] !== undefined)) continue;
      const k = r * 4096 + c;
      if (seen.has(k)) continue;
      seen.add(k);
      const clon = +(bb.lonMin + (c + 0.5) * step).toFixed(prec), clat = +(bb.latMin + (r + 0.5) * step).toFixed(prec);
      if (erase) {
        for (const o of ubkt.get(k) || []) if (!deadU.has(o) && sameCell(o, clon, clat, step) && activeAt(o, yearNow)) deadU.add(o);
        continue;
      }
      const ex = (ubkt.get(k) || []).find(o => !deadU.has(o) && sameCell(o, clon, clat, step) && (o.since ?? null) === es && (o.until ?? null) === eu);
      if (ex && (pk > 0 ? ex.peakM === pk : ex.floorM === fl) && (!recStep || ex.step === +step.toFixed(7))) continue;
      if (ex) deadU.add(ex);
      const ov: UpliftOverride = pk > 0 ? { lon: clon, lat: clat, peakM: pk } : { lon: clon, lat: clat, floorM: fl };
      if (recStep) ov.step = +step.toFixed(7);   // 7 位防细格量化误判粗块（同 paintTerrainPath 之规）
      added.push(applyEra(ov, era));
    }
  }
  if (deadU.size || added.length) setDraft(w, (deadU.size ? ups.filter(o => !deadU.has(o)) : ups).concat(added));
  return deadU.size + added.length > 0;
}

/** 气候分区一笔（路径版）：k＝CLIMATE_ORDER 序号 +1，0＝擦回未涂；R＝分区格半径。一格只属一档（涂 X 即抹掉它档）；
    改了就换新数组（分区栅格按数组引用记忆），擦空则删键。返回是否有变化。 */
export function paintClimatePath(w: World, path: readonly (readonly [number, number])[], k: number, R: number): boolean {
  if (w.meta && w.meta.mapKind === "tactical") return false;   // 战术图不用分区（继承母图那一档）
  const cur = paintedZones(w.meta, w.climateZones), geo = zoneGeom(w.meta);
  const g = { ...geo, z: cur ? cur.z.slice() : new Uint8Array(geo.cols * geo.rows) };
  let changed = false;
  for (const [lon, lat] of path) if (brushZones(g, lon, lat, R, k)) changed = true;
  if (!changed) return false;
  const enc = encodeZones(g);
  if (enc.length) w.climateZones = enc; else delete w.climateZones;
  return true;
}

/* 2026-08-13 冻结批：splitOverridesToStep 已删——它唯一的存在理由是「改图幅=改格边」的涂改
   迁移,而尺寸/密度自此创建后冻结（设置弹层不再改 bbox）,那条路不存在了。 */

/* —— 手绘布景（decor[]；对齐旧 placeDecor/decorEraseAt）—— */
/** 落一枚布景印章（placeLL） */
export function addDecor(w: World, lon: number, lat: number, kind: string, size: number): Decor {
  const [plon, plat] = placeLL(w.meta, lon, lat);
  const d: Decor = { id: newId("d"), lon: plon, lat: plat, kind, size };
  (w.decor || (w.decor = [])).push(d);
  return d;
}
/** 移一枚布景到新经纬（placeLL；单枚拖移与框选整组拖移共用） */
export function moveDecor(w: World, id: string, lon: number, lat: number): void {
  const d = (w.decor || []).find(x => x.id === id);
  if (!d) return;
  [d.lon, d.lat] = placeLL(w.meta, lon, lat);
}
/** 删一枚布景（按 id）。World.decor 恒为数组（normalizeWorld 保证），空了留空数组不删键 */
export function removeDecor(w: World, id: string): boolean {
  const before = (w.decor || []).length;
  w.decor = (w.decor || []).filter(d => d.id !== id);
  return w.decor.length !== before;
}

/** 这几枚布景在 [起, 止) 里撤下，时段之外照旧（中间挖掉一段＝前后各一枚） */
export function hideDecor(w: World, ids: ReadonlySet<string>, span: readonly [number, number]): void {
  w.decor = (w.decor || []).flatMap(d => ids.has(d.id) ? cutSpan(d, span).map((p, i) => i ? { ...p, id: newId("d") } : p) : [d]);
}

/** 内嵌一枚自定义印章资产（幂等：已存同 id 不重复；首次落章时补入，见 pointer decorDab） */
export function addAsset(w: World, a: Asset): void {
  const assets = w.assets || (w.assets = []);
  if (!assets.some(x => x.id === a.id)) assets.push({ id: a.id, name: a.name, src: a.src, w: a.w, h: a.h });
}
/** 删一枚自定义印章资产 + 连带删引用它的全部 decor（对齐 removeFaction 连带语义）；空了删 assets 键（旧档形状） */
export function removeAsset(w: World, id: string): boolean {
  const had = (w.assets || []).some(a => a.id === id);
  if (w.assets) { w.assets = w.assets.filter(a => a.id !== id); if (!w.assets.length) delete w.assets; }
  if (w.decor) w.decor = w.decor.filter(d => d.kind !== "img:" + id);
  return had;
}

/* —— 派系（对齐旧 newFaction/deleteFaction/ff_save）—— */
export const FAC_PALETTE = ["#c9a227", "#3aa675", "#8a5cd0", "#3d7bd0", "#c0392b", "#e07b3a", "#2a9d8f", "#b5651d", "#6d6875", "#457b9d"];

export function addFaction(w: World): Faction {
  const f: Faction = { id: newId("f"), 名称: "新派系", color: FAC_PALETTE[w.factions.length % FAC_PALETTE.length] };
  w.factions.push(f);
  return f;
}

/** 派系下拉里「＋ 新增派系…」那一项的值（派系 id 不会是它） */
export const NEW_FACTION = "::new";
/** 派系下拉的值 → 派系 id：选了「新增派系」就地建一个 */
export const factionPick = (w: World, v: string): string => v === NEW_FACTION ? addFaction(w).id : v;

/** 删派系 + 连带：地点归属与归属沿革里它的那几段变中立、附庸的那几段变独立（段留着：删段会倒回更早的归属）、作战线 side 清空、部队归属清空 */
export function removeFaction(w: World, id: string): boolean {
  const f = w.factions.find(x => x.id === id);
  if (!f) return false;
  w.factions = w.factions.filter(x => x !== f);
  w.nodes.forEach(n => {
    if (n.faction === id) n.faction = null;
  });
  [...w.nodes, ...w.factions].forEach(n => (n.owners || []).forEach(o => { if (o.faction === id) o.faction = null; }));
  w.nodes.forEach(n => { (n.ops || []).forEach(op => { if (op.side === id) op.side = null; }); });
  (w.ops || []).forEach(op => { if (op.side === id) op.side = null; });
  w.edges.forEach(e => { if (e.faction === id) delete e.faction; });
  (w.units || []).forEach(u => {   // 部队悬空归属：基线清空；航点上改属到它的那一处改成无所属（删键会让部队倒回上一个阵营）
    if (u.faction === id) u.faction = null;
    (u.track || []).forEach(q => { if (q.faction === id) q.faction = ""; });
  });
  return true;
}

export interface FactionFormValues { 名称?: string; color?: string; 阵营?: string; since?: string; until?: string; note?: string; link?: string; noName?: boolean }
export function applyFactionForm(f: Faction, v: FactionFormValues): void {
  const nm = v.名称?.trim(); if (nm) f.名称 = nm;   // 名称与颜色不能没有：清空＝留着原来的
  if (v.color) f.color = v.color;
  for (const k of ["阵营", "note", "link"] as const) {
    if (v[k] === undefined) continue;
    const s = v[k].trim(); if (s) f[k] = s; else delete f[k];
  }
  if (v.noName) f.noName = true; else if (v.noName === false) delete f.noName;
  putSpan(f, v);
}

/** 删涂域时段层（层空了整键删除，同旧） */
export function removePaintLayer(f: Faction, idx: number): boolean {
  if (!f.paint || !(idx >= 0 && idx < f.paint.length)) return false;
  f.paint.splice(idx, 1);
  if (!f.paint.length) delete f.paint;
  return true;
}

/* —— 兵棋部队（战术图 units[]；对齐旧 addUnitAt/deleteUnit/uf_save）——
   航点坐标取四位小数（经度见 lonDec）、不折回本初域（对齐旧实现：战术图为小范围战场，无环绕）。 */
export const newUnitId = (): string => newId("u");

/** 新建未入场部队（track 空＝不在图上）：军面板「＋ 新增部队」用——先入列表改名设属性，再从列表拖入地图落首航点 */
export function addUnitUnplaced(w: World, 名称: string, id = newUnitId()): Unit {
  const u: Unit = { id, 名称, faction: null, kind: isModern(w.meta) ? "mcomb" : "linf", arm: "land", track: [] };
  (w.units || (w.units = [])).push(u);
  return u;
}

/** 航点坐标钳进图幅（同 placeLL，但航点经度沿用旧约定不折回） */
const unitLL = (w: World, lon: number, lat: number): [number, number] => {
  const [lo, la] = clampToFrame(mapFrame(w.meta), +lon, +lat);
  return [+lo.toFixed(lonDec(w.meta)), +la.toFixed(4)];
};

/** 新建部队：默认步兵、track 首航点=当日 T（对齐旧 addUnitAt；名称由外壳 prompt 后传入） */
export function addUnit(w: World, 名称: string, lon: number, lat: number, T: number, id = newUnitId()): Unit {
  const [plon, plat] = unitLL(w, lon, lat);
  const u: Unit = { id, 名称, faction: null, kind: isModern(w.meta) ? "mcomb" : "linf", arm: "land",
    track: [{ t: +T, lon: plon, lat: plat }] };
  (w.units || (w.units = [])).push(u);
  return u;
}

export function removeUnit(w: World, id: string): boolean {
  const before = (w.units || []).length;
  w.units = (w.units || []).filter(u => u.id !== id);
  return w.units.length !== before;
}

/** 写/改某日航点（拖动部队记录当日位置；同日改写、异日插入按日排序，见 core.setUnitPoint） */
export function setUnitWaypoint(w: World, id: string, T: number, lon: number, lat: number): boolean {
  const u = (w.units || []).find(x => x.id === id);
  if (!u) return false;
  setUnitPoint(u, T, ...unitLL(w, lon, lat));
  return true;
}

/** 删某航点（对齐旧 data-tdel） */
export function deleteUnitWaypoint(w: World, id: string, i: number): boolean {
  const u = (w.units || []).find(x => x.id === id);
  if (!u || !u.track || !(i >= 0 && i < u.track.length)) return false;
  u.track.splice(i, 1);
  return true;
}

/* 动向列表的行内编辑一律按**行下标**定位（同 deleteUnitWaypoint）：按时刻 find 会在同刻两行时改到首行——
   第二行填 10、第一行变 10。图上拖动仍按时刻走 setUnitWaypoint（那是「当刻」的意图，取末一个同刻点）。 */
const trackRow = (w: World, id: string, i: number): TrackPt | null => {
  const u = (w.units || []).find(x => x.id === id);
  return u && u.track && i >= 0 && i < u.track.length ? u.track[i] : null;
};

/** 改第 i 行航点的坐标（整点展开，时刻不动故不必重排） */
export function setUnitWaypointAt(w: World, id: string, i: number, lon: number, lat: number): boolean {
  const u = (w.units || []).find(x => x.id === id);
  if (!u || !u.track || !trackRow(w, id, i)) return false;
  const [plon, plat] = unitLL(w, lon, lat);
  u.track[i] = { ...u.track[i], lon: plon, lat: plat };
  return true;
}

/** 改第 i 行航点的时刻，改完仍按时刻排。那一刻（按显示到的分钟认）已有别的航点＝不改、返回 false：合并会丢掉其中一个的状态与存量 */
export function setUnitWaypointTime(w: World, id: string, i: number, t: number): boolean {
  const tr = (w.units || []).find(x => x.id === id)?.track, cal = calOf(w.meta.calendar);
  if (!tr || !trackRow(w, id, i) || !isFinite(t) || tr.some((q, j) => j !== i && quantT(cal, q.t) === quantT(cal, t))) return false;
  tr[i] = { ...tr[i], t };
  tr.sort((a, b) => a.t - b.t);
  return true;
}

/** 设/清第 i 行航点的状态（st：UNIT_STATUS 键；空=常态删键）——自该航点起生效到下一航点 */
export function setUnitWaypointStatus(w: World, id: string, i: number, st: string): boolean {
  const p = trackRow(w, id, i);
  if (!p) return false;
  if (st) p.st = st; else delete p.st;
  return true;
}

/** 设/清第 i 行航点的朝向（度；空/非法=删键回落行进方向）——自该航点起生效到下一航点，同 st 之规 */
export function setUnitWaypointFacing(w: World, id: string, i: number, deg: string): boolean {
  const p = trackRow(w, id, i);
  if (!p) return false;
  const v = parseFloat(deg);
  if (isFinite(v)) p.facing = ((v % 360) + 360) % 360; else delete p.facing;
  return true;
}

/** 设/清第 i 行航点上朝向箭头的长短或粗细（倍数，钳进 ARR_L / ARR_W；空或非正＝删键回 1 倍）——自该航点起生效，同 facing 之规 */
export function setUnitWaypointArrow(w: World, id: string, i: number, key: "arrL" | "arrW", raw: string): boolean {
  const p = trackRow(w, id, i);
  if (!p) return false;
  const v = parseFloat(raw);
  if (v > 0 && isFinite(v)) p[key] = arrowMul(v, key === "arrL" ? ARR_L : ARR_W); else delete p[key];
  return true;
}

/** 设/清第 i 行航点的存量（兵力/装备/速度/士气/飞行高度，正面/纵深/火力/视野/雷达半径；空或非法=删键回落到上一次声明或部队级基线）。
    ⚠ 与 st/facing 不同，存量缺省＝「没变」而非「回默认」——回溯语义在 core 的 unitStrengthAt 一族里，
    这里只管落键：兵力/速度须 >0，士气收 0–100，其余 ≥0（0 都是有意义的值，不能当空处理：装备的 0＝一件不剩，后五样的 0＝明写成没有）。 */
export function setUnitWaypointNum(w: World, id: string, i: number, key: TrackKey, raw: string): boolean {
  const p = trackRow(w, id, i);
  if (!p) return false;
  const v = parseFloat(raw);
  if (!isFinite(v)) { delete p[key]; return true; }
  if (key === "morale") p.morale = Math.min(100, Math.max(0, Math.round(v)));
  else if (key === "strength") { const n = Math.round(v); if (n >= 1) p.strength = n; else delete p.strength; }   // 不足一人取整成 0，读端不认（TRACK_OK）：当没填
  else if (key === "gearN") { if (v >= 0) p.gearN = Math.round(v); else delete p.gearN; }
  else if (key === "speed") { if (v > 0) p.speed = v; else delete p.speed; }
  else if (TRACK_OK[key](v)) p[key] = v;
  else delete p[key];
  return true;
}

/** 设/清第 i 行航点上的上级或阵营：null＝删键（沿用上一次声明或基线）；空串＝明写成没有（脱离上级 / 无所属）。
    阵营只收本图有的派系 id，别的按删键。 */
export function setUnitWaypointText(w: World, id: string, i: number, key: TrackText, v: string | null): boolean {
  const p = trackRow(w, id, i);
  if (!p) return false;
  const s = v == null ? null : v.trim();
  if (s == null || (key === "faction" && s !== "" && !w.factions.some(f => f.id === s))) delete p[key]; else p[key] = s;
  return true;
}

/* —— 视野/火力圈半径（拖动手柄调节）——半径按量级取整（≥100km 整数、≥10 一位小数、再小两位）。 */
const roundKm = (km: number): number => km >= 100 ? Math.round(km) : km >= 10 ? +km.toFixed(1) : +km.toFixed(2);

/** 设部队视野/火力半径（两者同机制）：改的是 T 那一刻生效的值的出处——出自某个航点的声明就改那个航点，否则改基线。
    拖到近零（<0.05km）=清除该圈（航点上记 0＝明写成没有，基线上删键）。改错地方＝拖了圈不动 */
export function setUnitRing(w: World, id: string, key: "vision" | "range", km: number, T: number): boolean {
  const u = (w.units || []).find(x => x.id === id);
  if (!u || !isFinite(km)) return false;
  const v = roundKm(km), i = trackDeclAt(u, T, key);
  if (i >= 0) u.track[i] = { ...u.track[i], [key]: v >= 0.05 ? v : 0 };
  else if (v >= 0.05) u[key] = v; else delete u[key];
  return true;
}

/** 设朝向（度，0＝正北顺时针），给了 L 就连箭头长短（倍数）一起设：写**所处航段起点**那一航点——`unitFacingAt` 与
    `unitArrowAt` 读的正是它，于是拖一次只改当前这一段，后面几段各自保留。⚠ 整点展开（`{...旧点, facing}`）＝别的键不掉。 */
export function setUnitFacing(w: World, id: string, T: number, deg: number, L?: number): boolean {
  const u = (w.units || []).find(x => x.id === id);
  if (!u || !isFinite(deg)) return false;
  const i = idxAt(u, T);
  if (i < 0) return false;
  const tr = u.track || [], q: TrackPt = { ...tr[i], facing: ((Math.round(deg) % 360) + 360) % 360 };
  if (L != null && isFinite(L)) { const k = +arrowMul(L, ARR_L).toFixed(2); if (k === 1) delete q.arrL; else q.arrL = k; }
  tr[i] = q;
  return true;
}

/** 设地点视野半径（同部队视野：拖到近零＝清除该圈） */
export function setNodeVision(w: World, id: string, km: number): boolean {
  const n = w.nodes.find(x => x.id === id);
  if (!n || !isFinite(km)) return false;
  const v = roundKm(km);
  if (v >= 0.05) n.vision = v; else delete n.vision;
  return true;
}

/** 设地点第 i 个火力圈半径（钳制 ≥0.05km——误拖不删条目，删除走表单） */
export function setNodeRangeKm(w: World, id: string, i: number, km: number): boolean {
  const n = w.nodes.find(x => x.id === id);
  const r = n && n.ranges && n.ranges[i];
  if (!r || !isFinite(km)) return false;
  r.km = Math.max(0.05, roundKm(km));
  return true;
}

/** 地点火力圈的表单一行（受控输入的原文） */
export interface NodeRangeDraft { 名称: string; km: string; fire: "direct" | "arc"; arcDeg: string }
export function draftOfRange(r: NodeRange): NodeRangeDraft {
  return { 名称: r.名称 || "", km: +r.km > 0 ? String(r.km) : "", fire: r.fire === "direct" ? "direct" : "arc",
    arcDeg: +(r.arcDeg as number) > 0 && +(r.arcDeg as number) < 90 ? String(r.arcDeg) : "" };
}
/** 火力圈整份换成表单这几行：没有正数半径的行不成圈，一个都不剩＝删键 */
export function setNodeRanges(n: WorldNode, rows: readonly NodeRangeDraft[]): void {
  const rng = rows.map(rangeOfDraft).filter((r): r is NodeRange => r !== null);
  if (rng.length) n.ranges = rng; else delete n.ranges;
}
/** 表单一行 → 火力圈：半径 >0 才成圈；两档都落键（同部队）；射角只收 (0,90)、直射不带 */
function rangeOfDraft(d: NodeRangeDraft): NodeRange | null {
  const km = formNum(d.km);
  if (!(km > 0)) return null;
  const name = d.名称.trim(), a = parseFloat(d.arcDeg);
  return { ...(name ? { 名称: name } : {}), km, fire: d.fire === "direct" ? "direct" : "arc",
    ...(d.fire !== "direct" && a > 0 && a < 90 ? { arcDeg: a } : {}) };
}

/* 表单数值键（部队与地点共用）：缺席＝不动；putPos 只收正数、putNonNeg 收 0（伏地/贴地合法），其余删键回落缺省 */
function putPos<K extends string>(o: { [P in K]?: number }, key: K, s: string | undefined): void {
  if (s === undefined) return;
  const x = formNum(s);
  if (x > 0) o[key] = x; else delete o[key];
}
function putNonNeg<K extends string>(o: { [P in K]?: number }, key: K, s: string | undefined): void {
  if (s === undefined) return;
  const x = formNum(s);
  if (x >= 0) o[key] = x; else delete o[key];
}

/** 部队表单一次提交（旧 uf_save 语义：名称空则保留、速度>0 才设否则删；火力/视野同机制：>0 才设否则删。
    提交火力时一并清掉旧多圈 ranges（归一为单值 range；旧档只读回退在渲染层）。 */
export interface UnitFormValues { 名称?: string; faction?: string; kind?: string; arm?: string; strength?: string; strengthUnit?: string; full?: string; gear?: string; gearN?: string; gearFull?: string; lead?: string; shape?: string; color?: string; speed?: string; morale?: string; note?: string; range?: string; fire?: string; arcDeg?: string; vision?: string; eyeM?: string; radar?: string; radarM?: string; radarTgtM?: string; altM?: string; frontKm?: string; depthKm?: string; org?: string }
export function applyUnitForm(u: Unit, v: UnitFormValues): void {
  if (v.名称?.trim()) u.名称 = v.名称;
  if (v.faction !== undefined) u.faction = v.faction || null;
  if (v.org !== undefined) { const o = v.org.trim(); if (o) u.org = o; else delete u.org; }   // 上级：空＝删键（没有上级）
  const kinded = v.kind !== undefined;
  if (v.kind !== undefined) u.kind = v.kind;
  /* 移动方式（旧称军种）：只对「可选」兵种收表单值（后勤/运输/侦察/特殊/指挥——编制上真有陆运水运空运之分）；
     其余兵种的移动方式由本体决定，一律**删键**回落兵种默认（unitArm 以 u.arm 优先）——
     否则换成步兵后留着个够不着又与兵种矛盾的水行，同 noFire 清 range 之规。 */
  const kindArm = ((tget(ALL_KINDS, u.kind) || {}).arm || "land") as Arm;
  if (kinded || v.arm !== undefined) {
    if (armOptional(u.kind)) u.arm = (v.arm === "land" || v.arm === "water" || v.arm === "air") ? v.arm : kindArm;
    else delete u.arm;
  }
  /* 兵力＝「人」数值单值：输入 × 单位倍率（人/千/万）后取整（人数无小数），满一人才存否则删键 */
  const unit = Math.max(1, formNum(v.strengthUnit || "1") || 1), men = (s: string): number => { const x = Math.round(formNum(s) * unit); return x >= 1 && isFinite(x) ? x : 0; };   // 不足一人取整成 0：当没填
  if (v.strength !== undefined) { const sv = men(v.strength); if (sv) u.strength = sv; else delete u.strength; }
  /* 记号三栏（缺席＝不动）：满编同兵力的单位与取整、空删；方块与认不得的形状删键；颜色空＝跟派系 */
  if (v.full !== undefined) {
    const fv = men(v.full);
    if (fv) u.full = fv; else delete u.full;
  }
  /* 装备三栏：名字空＝删键（显示成「装备」），两个数取整、不足一件删键；以谁为主只有「gear」落键 */
  if (v.gear !== undefined) { const g = v.gear.trim(); if (g) u.gear = g; else delete u.gear; }
  for (const k of ["gearN", "gearFull"] as const) { const s = v[k]; if (s === undefined) continue; const x = Math.round(formNum(s)); if (x >= 1) u[k] = x; else delete u[k]; }
  if (v.lead !== undefined) { if (v.lead === "gear") u.lead = "gear"; else delete u.lead; }
  if (v.shape !== undefined) { if (v.shape === "ci" || v.shape === "tri") u.shape = v.shape; else delete u.shape; }
  if (v.color !== undefined) { if (HEX6.test(v.color)) u.color = v.color; else delete u.color; }
  putPos(u, "speed", v.speed);
  /* 士气 0–100：0＝崩溃是有意义的值，故判据是 isFinite 而非 >0；空/非法＝删键（未记录） */
  if (v.morale !== undefined) {
    const mv = parseFloat(v.morale);
    if (isFinite(mv)) u.morale = Math.min(100, Math.max(0, Math.round(mv))); else delete u.morale;
  }
  /* 火力：无投射能力的兵种连表单行都不出，换成它就清键——否则换成步兵后留着个够不着又不生效的半径 */
  if (kinded && (tget(ALL_KINDS, u.kind) || {}).noFire) { delete u.range; delete u.ranges; delete u.fire; delete u.arcDeg; }
  else if (v.range !== undefined) {
    const rk = formNum(v.range);
    if (rk > 0) u.range = rk; else delete u.range;
    delete u.ranges;   // 表单保存即归一（旧多圈并入单值）
  }
  /* 视域各键：缺席＝不动。两档都落键（缺键＝按兵种缺省，现代装甲缺键是直射）；射角只收 (0,90)，档外删键回落 45°；
     观察高度 / 天线高度 / 目标高度 0 合法，空/非法＝删键回落缺省；雷达半径 >0 才设 */
  if (v.fire !== undefined) { if (v.fire === "direct") u.fire = "direct"; else if (v.fire === "arc") u.fire = "arc"; else delete u.fire; }
  if (v.arcDeg !== undefined) { const a = parseFloat(v.arcDeg); if (a > 0 && a < 90) u.arcDeg = a; else delete u.arcDeg; }
  putPos(u, "vision", v.vision); putNonNeg(u, "eyeM", v.eyeM);
  putPos(u, "radar", v.radar); putNonNeg(u, "radarM", v.radarM); putNonNeg(u, "radarTgtM", v.radarTgtM);
  putNonNeg(u, "altM", v.altM);   // 飞行高度基线（海拔 0 合法）
  /* 阵形足印：>0 才存否则删键——无正面＝无足印＝只画记号 */
  putPos(u, "frontKm", v.frontKm); putPos(u, "depthKm", v.depthKm);
  if (v.note !== undefined) u.note = v.note;
}

/* —— 相位（战术图分帧命名时刻;meta.phases 纯书签,时间为基底）—— */

/** 记 T 时刻为相位（默认名「相位 N」,时间轴的相位浮层里改）；同刻已有（1e-9）不改档返回 null */
export function addPhaseAt(w: World, T: number): Phase | null {
  const m = w.meta || (w.meta = {});
  const list = Array.isArray(m.phases) ? m.phases : (m.phases = []);
  if (list.some(p => p && isFinite(+p.t) && Math.abs(+p.t - T) < 1e-9)) return null;
  const p: Phase = { t: +T, 名称: `相位 ${list.length + 1}` };
  const tOf = (q: Phase | null) => (q && +q.t) || 0;   // 成员可为 null（手编档）；新表排好再赋值＝中途抛错不留半截
  m.phases = [...list, p].sort((a, b) => tOf(a) - tOf(b));
  return p;
}

/** 删指定时刻的相位；无匹配=false（一字不改）。删空后整键不落盘（同 heightOverrides 之例） */
export function removePhaseAt(w: World, t: number): boolean {
  const list = (w.meta || {}).phases;
  if (!Array.isArray(list)) return false;
  const i = list.findIndex(p => p && Math.abs(+p.t - t) < 1e-9);
  if (i < 0) return false;
  list.splice(i, 1);
  if (!list.length) delete w.meta.phases;
  return true;
}

/** 改相位名；空名=回落无名（删 名称 键,显示端给缺省） */
export function renamePhase(w: World, t: number, name: string): boolean {
  const list = (w.meta || {}).phases;
  const p = Array.isArray(list) ? list.find(q => q && Math.abs(+q.t - t) < 1e-9) : null;
  if (!p) return false;
  const nm = String(name || "").trim();
  if (nm) p.名称 = nm; else delete p.名称;
  return true;
}
