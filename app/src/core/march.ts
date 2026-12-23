/* 核对行军的纯逻辑：一支部队的行程账（core/units.unitLegs）加直线检查，归并成有问题的行程。
   部队在图上走两航点间的直线，账按寻路算里程——直线压过走不了的地形时两者对不上，这里量出压了多长。 */
import { fmtBrushKm } from "./brush.ts";
import { ARM_NAME, terrainProps } from "./constants.ts";
import { distKm, kmPerDeg } from "./geo.ts";
import { lonlatToCell } from "./route.ts";
import { unitArm, type Leg } from "./units.ts";
import { tget } from "./util.ts";
import type { Grid } from "./grid.ts";
import type { Arm, Meta, TrackPt, Unit } from "./types.ts";

/** same＝两个航点同一时刻 · slow＝超速 · noroute＝走不通、按直线记账 · cross＝直线穿过走不了的地形 */
export interface MarchFault { kind: "same" | "slow" | "noroute" | "cross"; text: string }
/** 一段有问题的行程：uid 那支部队的第 i 个航点到上一个航点之间，起讫时刻 t0–t1 */
export interface MarchIssue { uid: string; i: number; t0: number; t1: number; faults: MarchFault[] }

/** 寻路折线只走八个方向，绕得最狠也只比直线长 8.3%；里程超过这个倍数才说得上绕行 */
const DETOUR_MIN = 1.09;

/** 航段时长：满 1 日按日、不足 1 日按本历法的时（hpd＝每日时数），dg 位小数 */
export const fmtDur = (d: number, hpd: number, dg = 1): string => d >= 1 - 1e-9 ? `${+d.toFixed(dg)}日` : `${+(d * hpd).toFixed(dg)}时`;
/** 要多久、只有多久：一位小数看不出差别的多写一两位，免得印成「要 2日，只有 2日」 */
function needVsDays(L: Leg, hpd: number): string {
  let need = "", days = "";
  for (let dg = 1; dg <= 3 && need === days; dg++) { need = fmtDur(L.need, hpd, dg); days = fmtDur(L.days, hpd, dg); }
  return `要 ${need}，只有 ${days}`;
}

/** a 到 b 的直线落在走不了的格上的里程（km）：陆行数真水面（沿海与沼泽走得过去），水行数不能通航的格，飞行恒 0。
    按半格步长取样，结果准到约半格 */
export function straightBlockedKm(meta: Meta | undefined, grid: Grid, a: Pick<TrackPt, "lon" | "lat">, b: Pick<TrackPt, "lon" | "lat">, arm: Arm): number {
  if (arm === "air") return 0;
  const cells = Math.hypot(b.lon - a.lon, b.lat - a.lat) / grid.step;
  const n = Math.max(1, Math.min(Math.ceil(cells * 2), 2 * (grid.cols + grid.rows)));   // 图幅内的直线用不到这个上限；坏档的航点在天边时不许取上亿个样
  let hit = 0;
  for (let i = 0; i < n; i++) {
    const k = (i + 0.5) / n;
    const [r, c] = lonlatToCell(grid, a.lon + (b.lon - a.lon) * k, a.lat + (b.lat - a.lat) * k);
    const p = terrainProps(grid.cells[r][c]);
    if (arm === "water" ? !p.water : p.lf === "water") hit++;
  }
  return distKm(meta, a.lon, a.lat, b.lon, b.lat) * hit / n;
}

function legFaults(meta: Meta | undefined, grid: Grid, arm: Arm, L: Leg, hpd: number): MarchFault[] {
  if (L.days === 0) return [{ kind: "same", text: "两个航点在同一时刻，中间没有时间走" }];
  const out: MarchFault[] = [], km = fmtBrushKm(L.km);
  if (!L.ok && L.days > 0) out.push({ kind: "slow", text: `超速：${km} ${needVsDays(L, hpd)}` });
  if (arm === "air" || (L.a.lon === L.b.lon && L.a.lat === L.b.lat)) return out;   // 飞行不看地形，原地不动没有路可走
  if (!L.route) out.push({ kind: "noroute", text: `${tget(ARM_NAME, arm) || ARM_NAME.land}走不通，按直线 ${km} 记账` });
  const over = straightBlockedKm(meta, grid, L.a, L.b, arm);
  if (over >= grid.step * kmPerDeg(meta)) {
    let text = `直线有 ${fmtBrushKm(over)} 在${arm === "water" ? "水行走不了的格上" : "水面上"}`;
    if (L.route) {
      const detour = L.km > DETOUR_MIN * distKm(meta, L.a.lon, L.a.lat, L.b.lon, L.b.lat);
      text += `，图上看着是直穿，账是按${detour ? "绕行" : "寻路"} ${km} 算的`;
    }
    if (arm === "water") text += "；沿河走的船也会这样报，河不在地形格里";
    out.push({ kind: "cross", text });
  }
  return out;
}

/** 一支部队里有问题的行程，按航点先后；一段行程的几种问题并在一条里。legs 是 unitLegs 在同一张 grid 上算出来的那份 */
export function marchIssues(meta: Meta | undefined, grid: Grid, u: Unit, legs: Leg[], hpd: number): MarchIssue[] {
  const arm = unitArm(u);
  return legs.flatMap(L => {
    const faults = legFaults(meta, grid, arm, L, hpd);
    return faults.length ? [{ uid: u.id, i: L.i, t0: L.a.t, t1: L.b.t, faults }] : [];
  });
}
