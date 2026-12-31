/* 核对行军的纯逻辑：一支部队的行程账（core/units 的 unitLegs，盖了版本章的图是 marchLegs）加直线检查，归并成有问题的行程。
   部队在图上走两航点间的直线，账可能按寻路算里程——直线压过走不了的地形时两者对不上，这里量出压了多长。 */
import { fmtBrushKm } from "./brush.ts";
import { ARM_NAME, terrainProps } from "./constants.ts";
import { distKm, kmPerDeg, shortLon } from "./geo.ts";
import { lonlatToCell, type ComputedRoute, type MarchRoute, type RouteVia } from "./route.ts";
import { forcedDayH, marchDayH, marchNeed, unitArm, type Leg, type MarchLeg } from "./units.ts";
import { tget } from "./util.ts";
import type { Grid } from "./grid.ts";
import type { Arm, Meta, TrackPt, Unit } from "./types.ts";

/** same＝两个航点同一时刻 · slow＝超速 · forced＝强行军（只有新口径报）· noroute＝走不通、按直线记账 · cross＝直线穿过走不了的地形 */
export interface MarchFault { kind: "same" | "slow" | "forced" | "noroute" | "cross"; text: string }
/** 一段有问题的行程：uid 那支部队的第 i 个航点到上一个航点之间，起讫时刻 t0–t1 */
export interface MarchIssue { uid: string; i: number; t0: number; t1: number; faults: MarchFault[] }

/** 寻路折线只走八个方向，绕得最狠也只比直线长 8.3%；里程超过这个倍数才说得上绕行 */
const DETOUR_MIN = 1.09;

/** 按折合里程算的那份；旧口径的＝null */
export const marchOf = (r: ComputedRoute): MarchRoute | null => "eff" in r ? r as MarchRoute : null;
/** 日行程 v 走完要多久（日）。旧口径照旧的行程账：不足一个日行程按行军时速，超过按日配额——同 marchNeed 里飞行的那一支 */
export function tierNeed(r: ComputedRoute, v: number): number {
  const m = marchOf(r);
  return m ? marchNeed(m.eff, v, m.arm) : marchNeed(r.dist ?? r.straight, v, "air");
}

/** 航段时长：满 1 日按日、不足 1 日按本历法的时（hpd＝每日时数），dg 位小数 */
export const fmtDur = (d: number, hpd: number, dg = 1): string => d >= 1 - 1e-9 ? `${+d.toFixed(dg)}日` : `${+(d * hpd).toFixed(dg)}时`;
/** 两个数成对写：一位小数看不出差别的多写一两位，免得印成「要 2日，只有 2日」 */
function apart(fmt: (x: number, dg: number) => string, a: number, b: number): [string, string] {
  let x = "", y = "";
  for (let dg = 1; dg <= 3 && x === y; dg++) { x = fmt(a, dg); y = fmt(b, dg); }
  return [x, y];
}
/** 要多久、只有多久 */
function needVsDays(need: number, days: number, hpd: number): string {
  const [n, d] = apart((x, dg) => fmtDur(x, hpd, dg), need, days);
  return `要 ${n}，只有 ${d}`;
}

/** 核对行军报「都对得上」时要带的前提：河是折线、不在地形格里，过河不加时间也不报 */
export const RIVER_FREE = "河不算障碍，过河不另加时间";

/** 两个航点同一时刻：账算不出来，只说这一句 */
export const SAME_T = "两个航点在同一时刻，中间没有时间走";

/** 新口径取的是哪条路线：直线与走不通的不写 */
export const VIA_NAME: Record<RouteVia, string> = { line: "", road: "沿路 ", detour: "绕行 ", none: "" };
/** 新口径里程的写法：不走直线的写明沿路还是绕行，折合里程与里程看得出差别才写 */
export function fmtMarchKm(L: Pick<MarchLeg, "via" | "km" | "eff">): string {
  const km = fmtBrushKm(L.km), eff = fmtBrushKm(L.eff);
  return VIA_NAME[L.via] + km + (eff === km ? "" : `（折合 ${eff}）`);
}
/** 强行军、超速的一段说一句话，赶得到的＝空串 */
export function paceText(L: MarchLeg, arm: Arm, hpd: number): string {
  if (L.pace === "ok" || L.rush == null) return "";
  if (L.pace === "over") return `超速：${fmtMarchKm(L)}，${arm === "land" ? "不歇也" : ""}${needVsDays(L.rush, L.days, hpd)}`;
  const [h, day] = apart((x, dg) => String(+x.toFixed(dg)), forcedDayH({ rush: L.rush, days: L.days }, hpd), marchDayH(hpd));
  return `强行军：${fmtMarchKm(L)}，${L.days < 1 ? "当天" : "每天"}要走 ${h}时才到，平日走满 ${day}时就歇`;
}

/** a 到 b 的直线落在走不了的格上的里程（km）：陆行数真水面（沿海与沼泽走得过去），水行数不能通航的格，飞行恒 0。
    按半格步长取样，结果准到约半格 */
export function straightBlockedKm(meta: Meta | undefined, grid: Grid, a: Pick<TrackPt, "lon" | "lat">, b: Pick<TrackPt, "lon" | "lat">, arm: Arm): number {
  if (arm === "air") return 0;
  const dx = grid.wrap ? shortLon(b.lon - a.lon) : b.lon - a.lon, cells = Math.hypot(dx, b.lat - a.lat) / grid.step;
  const n = Math.max(1, Math.min(Math.ceil(cells * 2), 2 * (grid.cols + grid.rows)));   // 图幅内的直线用不到这个上限；坏档的航点在天边时不许取上亿个样
  let hit = 0;
  for (let i = 0; i < n; i++) {
    const k = (i + 0.5) / n;
    const [r, c] = lonlatToCell(grid, a.lon + dx * k, a.lat + (b.lat - a.lat) * k);
    const p = terrainProps(grid.cells[r][c]);
    if (arm === "water" ? !p.water : p.lf === "water") hit++;
  }
  return distKm(meta, a.lon, a.lat, b.lon, b.lat) * hit / n;
}

function legFaults(meta: Meta | undefined, grid: Grid, arm: Arm, L: Leg, hpd: number): MarchFault[] {
  if (L.days === 0) return [{ kind: "same", text: SAME_T }];
  const out: MarchFault[] = [], km = fmtBrushKm(L.km);
  if (!L.ok && L.days > 0 && L.need != null) out.push({ kind: "slow", text: `超速：${km} ${needVsDays(L.need, L.days, hpd)}` });
  if (arm === "air" || (L.a.lon === L.b.lon && L.a.lat === L.b.lat)) return out;   // 飞行不看地形，原地不动没有路可走
  if (!L.route) out.push({ kind: "noroute", text: `${tget(ARM_NAME, arm) || ARM_NAME.land}走不通，按直线 ${km} 记账` });
  const detour = L.km > DETOUR_MIN * distKm(meta, L.a.lon, L.a.lat, L.b.lon, L.b.lat);
  return out.concat(crossFault(meta, grid, arm, L, `图上看着是直穿，账是按${detour ? "绕行" : "寻路"} ${km} 算的`));
}

/** 直线穿过走不了的地形，压着不到一格的不报。how＝走得通时账是怎么算的 */
function crossFault(meta: Meta | undefined, grid: Grid, arm: Arm, L: Leg, how: string): MarchFault[] {
  const over = straightBlockedKm(meta, grid, L.a, L.b, arm);
  if (over < grid.step * kmPerDeg(meta)) return [];
  let text = `直线有 ${fmtBrushKm(over)} 在${arm === "water" ? "水行走不了的格上" : "水面上"}`;
  if (L.route) text += "，" + how;
  if (arm === "water") text += "；沿河走的船也会这样报，河不在地形格里";
  return [{ kind: "cross", text }];
}

/** 新口径的一段：多一种强行军；陆行涉水比绕开省时间的，账就按直穿算 */
function marchFaults(meta: Meta | undefined, grid: Grid, arm: Arm, L: MarchLeg, hpd: number): MarchFault[] {
  if (L.days === 0) return [{ kind: "same", text: SAME_T }];
  const out: MarchFault[] = [], text = L.days > 0 ? paceText(L, arm, hpd) : "";
  if (text) out.push({ kind: L.pace === "forced" ? "forced" : "slow", text });
  if (arm === "air" || L.km === 0) return out;
  if (!L.route) out.push({ kind: "noroute", text: `${tget(ARM_NAME, arm) || ARM_NAME.land}走不通，按直线 ${fmtBrushKm(L.km)} 记账` });
  return out.concat(crossFault(meta, grid, arm, L, L.via === "line"
    ? `账就按涉水直穿算，水面 1 km 折合 ${terrainProps("water").land} km` : `图上看着是直穿，账是按${VIA_NAME[L.via]}${fmtBrushKm(L.km)} 算的`));
}

/** 一支部队里有问题的行程，按航点先后；一段行程的几种问题并在一条里。legs 是 unitLegs 或 marchLegs 在同一张 grid 上算出来的那份，按各自的口径报 */
export function marchIssues(meta: Meta | undefined, grid: Grid, u: Unit, legs: (Leg | MarchLeg)[], hpd: number): MarchIssue[] {
  const arm = unitArm(u);
  return legs.flatMap(L => {
    const faults = "pace" in L ? marchFaults(meta, grid, arm, L, hpd) : legFaults(meta, grid, arm, L, hpd);
    return faults.length ? [{ uid: u.id, i: L.i, t0: L.a.t, t1: L.b.t, faults }] : [];
  });
}

/** 旧图切到新口径会变状态的段数：toOk 不再超速 · toForced 变成强行军 · toOver 新判超速 */
export interface MarchShift { toOk: number; toForced: number; toOver: number }
/** 切之前报给用户的数。old 与 next 是同一批行程在两种口径下的账（同序；几支部队接起来也行），old 可以是没有强行军一档的旧账 */
export function marchShift(old: Leg[], next: MarchLeg[]): MarchShift {
  const n: MarchShift = { toOk: 0, toForced: 0, toOver: 0 };
  next.forEach((L, i) => {
    const was = (old[i] as MarchLeg).pace ?? (old[i].ok ? "ok" : "over");
    if (L.pace !== was) n[L.pace === "forced" ? "toForced" : L.pace === "ok" ? "toOk" : "toOver"]++;
  });
  return n;
}
