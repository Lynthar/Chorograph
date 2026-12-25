/* 部队表单与动向要用的读数：表单填的是出场时的值，动向里改过之后此刻是另一个数；
   动向各格收什么、留空时占位符怎么写也在这里 */
import { UNIT_STATUS } from "../core/constants.ts";
import { TRACK_OK, fmtStrength, radarKmOf, unitAltAt, unitFactionAt, unitFireKm, unitFireKmAt, unitFootKm, unitFootKmAt, unitForce, unitGearAt, unitInheritedAt, unitMoraleAt, unitOrg, unitOrgAt,
  unitPos, unitRadarKmAt, unitSpeed, unitSpeedAt, unitStateAt, unitStrengthAt, unitVisionKm, unitVisionKmAt, type TrackKey } from "../core/units.ts";
import { tget } from "../core/util.ts";
import type { Unit } from "../core/types.ts";

/** 此刻与出场时不同的那几格 → 此刻的说法；一样的、还没入场或已离场的不出 */
export function unitNow(u: Unit, T: number, facName: (id: string) => string): Partial<Record<TrackKey | "org" | "faction", string>> {
  const out: ReturnType<typeof unitNow> = {};
  if (!unitPos(u, T)) return out;
  const put = <V>(k: keyof typeof out, now: V, base: V, say: (v: NonNullable<V>) => string, none: string): void => {
    if (now !== base) out[k] = now ? say(now as NonNullable<V>) : none;
  };
  const km = (v: number): string => `${+v.toFixed(2)} km`, a = unitFootKmAt(u, T), b = unitFootKm(u);
  put("faction", unitFactionAt(u, T), u.faction || "", facName, "无所属");
  put("org", unitOrgAt(u, T), unitOrg(u), s => s, "没有上级");
  put("strength", unitStrengthAt(u, T), unitInheritedAt(u, 0, "strength"), fmtStrength, "没记");
  put("gearN", unitGearAt(u, T), unitInheritedAt(u, 0, "gearN"), fmtStrength, "0");
  put("speed", unitSpeedAt(u, T), unitSpeed(u), v => `${v} km/日`, "没记");
  put("morale", unitMoraleAt(u, T), unitInheritedAt(u, 0, "morale"), String, "0");
  put("altM", unitAltAt(u, T), unitInheritedAt(u, 0, "altM"), v => `海拔 ${Math.round(v)} m`, "海拔 0 m");
  put("range", unitFireKmAt(u, T), unitFireKm(u), km, "没有火力");
  put("vision", unitVisionKmAt(u, T), unitVisionKm(u), km, "没有视野");
  put("radar", unitRadarKmAt(u, T), radarKmOf(u), km, "没有雷达");
  put("frontKm", a?.front ?? 0, b?.front ?? 0, () => `正面 ${km(a!.front)} · 纵深 ${km(a!.depth)}`, "收起阵形");
  if (a && a.front === b?.front) put("depthKm", a.depth, b.depth, () => `纵深 ${km(a.depth)}`, "");
  return out;
}

/** 此刻的一行摘要（兵力、装备、士气、状态，与卡片同一套读法）；没入场或已离场＝null */
export function unitNowLine(u: Unit, T: number): string | null {
  if (!unitPos(u, T)) return null;
  const { men, gear } = unitForce(u, T), m = unitMoraleAt(u, T), st = tget(UNIT_STATUS, unitStateAt(u, T));
  return [men && `兵力 ${men}`, gear, m != null && `士气 ${m}`, st ? st.名 : "驻止"].filter(Boolean).join(" · ");
}

/** 动向的数值格收不收 raw：收（含留空）＝null，不收＝为什么（接在格名后面说）。合法值域同 core/units.TRACK_OK */
export function trackNumIssue(key: TrackKey, raw: string, bad: boolean): string | null {
  if (bad) return "不是数值";
  if (!raw.trim()) return null;
  const v = parseFloat(raw), ok = TRACK_OK[key];
  const whole = key === "strength" || key === "gearN";   // 这两样存整数
  if (whole && v > 0 && Math.round(v) < 1) return key === "strength" ? "不足一人" : "不足一件";
  return ok(whole ? Math.round(v) : v) ? null : ok(0) ? "不能是负数" : "须为正数";
}
/** 动向里留空的格的占位符：沿用上一次声明（或出场时）的值 */
export const inheritPh = (v: number | string | null): string => v == null || v === "" ? "沿用" : `沿用 ${v}`;
