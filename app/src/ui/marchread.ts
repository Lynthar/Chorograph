/* 行军读数的文案：动向、核对行军、量距面板、部队表单、设置里的口径切换同用。
   一份账、一条路线是哪种口径，看它自己带没带新口径的字段（pace / eff）：换过口径后新的到手之前，屏上还是旧的那份 */
import { fmtBrushKm } from "../core/brush.ts";
import { marchOf, SAME_T, VIA_NAME, fmtDur, fmtMarchKm, paceText, type MarchIssue, type MarchShift } from "../core/march.ts";
import { marchDayH, type Leg, type MarchLeg } from "../core/units.ts";
import { FORCED_COLOR } from "../render/units.ts";
import { dataLon, shownLon } from "../app/editops.ts";
import type { ComputedRoute, RoutePoint } from "../core/route.ts";
import type { Arm, Meta } from "../core/types.ts";

/** 强行军那几行的样子：左边一道黄，字照常——黄字在两套主题上都不够清楚 */
export const FORCED_BAR = { borderLeft: `3px solid ${FORCED_COLOR}`, paddingLeft: "5px" };
/** 走得到、但要强行军（旧口径没有这一档） */
export const isForced = (L: Leg): boolean => "pace" in L && L.pace === "forced";

/** 动向里一段行程的那句话。新口径：赶得到的写里程、给了多久、要多久，强行军与超速写成一句；旧口径的写法不变 */
export function legText(L: Leg | MarchLeg, arm: Arm, hpd: number): string {
  const span = `/${fmtDur(L.days, hpd)}` + (L.need == null ? "" : `·需${fmtDur(L.need, hpd)}`);
  if (!("pace" in L)) return `${Math.round(L.km)}km${L.route ? "" : "（直线）"}${span}${L.ok ? "" : " ⚠"}`;
  if (L.days === 0) return `⚠ ${SAME_T}`;
  const text = (L.ok ? "" : "⚠ ") + (paceText(L, arm, hpd) || fmtMarchKm(L) + span);
  /* 走的是直线、折合里程却比里程小：只可能是压着官道，不说就像算错了 */
  const why = !L.route ? "走不通，按直线记" : L.via === "line" && L.eff < L.km && fmtBrushKm(L.eff) !== fmtBrushKm(L.km) ? "直线压着官道" : "";
  return why ? `${text} · ${why}` : text;
}

/** 检查器顶上那几句：超速的与两个航点同一时刻的分开说。fix＝带上怎么改（只读的图不带） */
export function legAlerts(legs: readonly Leg[], fix: boolean): string[] {
  const same = legs.filter(L => L.days === 0).length, over = legs.filter(L => !L.ok && L.days !== 0).length;
  return [over && `${over} 段行程超出速度上限（图上标红）${fix ? "：拉长间隔、绕开险地或调整速度" : ""}`,
    same && `${same} 段行程的${SAME_T}${fix ? "：把其中一个的时刻改开" : ""}`].filter(x => x !== 0);
}

/** 核对结果分两堆数：强行军不算有问题；一段里还有别的毛病的两边都算 */
export const hasFault = (q: MarchIssue): boolean => q.faults.some(f => f.kind !== "forced");
export function issueCount(issues: MarchIssue[]): string {
  const bad = issues.filter(hasFault).length, forced = issues.filter(q => q.faults.some(f => f.kind === "forced")).length;
  return [bad && `${bad} 段行程有问题`, forced && `${forced} 段要强行军`].filter(Boolean).join("，");
}

/** 换口径会怎样：几段不再超速、几段变强行军、几段新判超速 */
export function shiftText(s: MarchShift): string {
  const out = [s.toOk && `${s.toOk} 段不再超速`, s.toForced && `${s.toForced} 段变成强行军`, s.toOver && `${s.toOver} 段新判超速`].filter(Boolean);
  return out.length ? `会有 ${out.join("、")}` : "没有一段会变色";
}

/** 日行程折成行军时速 */
export const marchKmh = (v: number, hpd: number): string => `≈ ${+(v / marchDayH(hpd)).toFixed(1)} km/时`;
export const dayNote = (hpd: number): string => `一天按行军${hpd === 24 ? " 8 小时" : "三分之一日"}计`;

/* —— 量距面板 —— */
/** 量测点的名字：地点用名称，空地用经纬度。整球图上越过 180° 点下的经度折回来（点本身不折，折了连线就绕地球一圈），经度压过的战术图写真实经度 */
export const pointName = (meta: Meta, p: RoutePoint): string =>
  p.node ? p.node.名称 || "" : `${+shownLon(meta, dataLon(meta, p.lon)).toFixed(4)}°,${p.lat}°`;
/** 里程、怎么走的、比直线长多少（两点重合时不报倍数） */
export function routeText(r: ComputedRoute): string {
  const d = r.dist ?? r.straight, m = marchOf(r);
  const how = r.arm === "air" ? "直飞" : m && m.via === "line" ? "直线" : d > 0 && r.straight > 0 ? `${m ? VIA_NAME[m.via] : ""}迂回 ×${(d / r.straight).toFixed(2)}` : "";
  return fmtBrushKm(d) + (how && ` · ${how}`);
}
/** 耗时拿什么算的（只陆行说：水行每格一样好走，飞行不看地形）。roads＝图上有没有路 */
export function costNote(r: ComputedRoute, roads: boolean): string {
  if (r.arm !== "land") return "";
  return marchOf(r) ? `耗时按折合里程算：难走的地多记${roads ? "，官道减半" : ""}` : `耗时只按里程算，地形${roads ? "与官道" : ""}只影响选路`;
}
