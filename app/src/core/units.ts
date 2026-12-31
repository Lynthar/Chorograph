/* 兵棋部队（v0.14 战术图）：位置插值、航点写入、行军可达性校验。
   自旧实现原样迁移并纯化——unitLegs 不再内建缓存（渲染帧不许触发 A*，
   缓存与失效由调用层管理，同旧版 state._legs 的角色）。 */
import { ARC_DEG, ARR_L, ARR_W, EYE_M, EYE_M_NODE, EYE_M_WATER, GEAR_TYPES, UNIT_KINDS, VANTAGE_M } from "./constants.ts";
import { tget } from "./util.ts";
import { distKm, kmPerDeg, lonCos, shortLon, toRad, wrapLon } from "./geo.ts";
import { astar, effortRoute, endToEnd, type RouteVia } from "./route.ts";
import type { Grid } from "./grid.ts";
import type { Arm, MarkShape, Meta, NodeRange, TrackPt, Unit, WorldNode } from "./types.ts";

export function unitKind(u: Unit) { return tget(UNIT_KINDS, u.kind) || null; }
export function unitArm(u: Unit): Arm { return (u.arm || unitKind(u)?.arm || "land") as Arm; }
/** 没填速度时按多少算（km/日）：陆行按兵种；水行与飞行没有缺省＝null，不核对行程 */
export function speedDefault(kind: string, arm: Arm): number | null { return arm === "land" ? tget(UNIT_KINDS, kind)?.v ?? 30 : null; }
/** 速度的基线（km/日）；null＝没填、也没有缺省 */
export function unitSpeed(u: Unit): number | null { return +(u.speed || 0) || speedDefault(u.kind, unitArm(u)); }

/* ── 逐航点存量（2026-07-30）：兵力/速度/士气随时间变。
   ⚠ 与 st 的「每航点各自声明、缺省＝常态」不同——这三样是**存量**，某航点没重新声明就意味着「没变」，
   绝不能悄悄弹回基线（打光的兵不会自己长回来）。故一律自当刻所在航点**向前回溯最近一次声明**。 ── */

/** 逐航点存量的键 */
export type TrackKey = "strength" | "gearN" | "speed" | "morale" | "altM" | "frontKm" | "depthKm" | "range" | "vision";
/** 逐航点可改的文本属性 */
export type TrackText = "org" | "faction";
/** 存量的合法值域（与 editops.setUnitWaypointNum 落键的判据同源）：兵力整人 ≥1、装备 ≥0（0＝一件不剩）、速度任意正数（0.5 km/日的
    慢速推进是合法声明，按 ≥1 读会静默跳过它）、士气 ≥0（0＝崩溃是有意义的值）、飞行高度 ≥0（海拔，低于地面按地面） */
const ge0 = (v: number): boolean => v >= 0;
export const TRACK_OK: Record<TrackKey, (v: number) => boolean> = { strength: v => v >= 1, gearN: ge0, speed: v => v > 0, morale: ge0, altM: ge0,
  frontKm: ge0, depthKm: ge0, range: ge0, vision: ge0 };   // 后四样的 0＝明写成没有
/** 回溯 idx 及其之前最近一次合法声明的数值 */
function trackNum(u: Unit, idx: number, key: TrackKey): number | null {
  const tr = u.track || [], ok = TRACK_OK[key];
  for (let i = Math.min(idx, tr.length - 1); i >= 0; i--) {
    const raw = tr[i][key], v = +(raw as number);
    if (raw != null && isFinite(v) && ok(v)) return v;
  }
  return null;
}
/** 当刻生效的那个数出自哪个航点（下标）；出自部队上的基线＝-1。拖圈手柄改的就是这一处 */
export function trackDeclAt(u: Unit, T: number, key: TrackKey): number {
  const tr = u.track || [], ok = TRACK_OK[key];
  for (let i = Math.min(idxAt(u, T), tr.length - 1); i >= 0; i--) { const raw = tr[i][key], v = +(raw as number); if (raw != null && isFinite(v) && ok(v)) return i; }
  return -1;
}
/** 回溯 idx 及其之前最近一次声明的文本；空串也是声明（明写成没有），没声明过＝null */
function trackText(u: Unit, idx: number, key: TrackText): string | null {
  const tr = u.track || [];
  for (let i = Math.min(idx, tr.length - 1); i >= 0; i--) { const v = tr[i][key]; if (typeof v === "string") return v.trim(); }
  return null;
}
/** 当刻所在航点的序号；未入场/已离场＝-1（回溯不到任何航点，读数落到部队级基线） */
export function idxAt(u: Unit, T: number): number {
  const tr = u.track || [];
  if (!tr.length || (u.until != null && T >= u.until) || (u.since != null && T < u.since) || T < tr[0].t) return -1;
  for (let i = tr.length - 1; i >= 0; i--) if (T >= tr[i].t) return i;
  return -1;
}

/** 当刻兵力（人）：航点声明优先，回落部队级基线；无从可取＝null（不显示） */
export function unitStrengthAt(u: Unit, T: number): number | null {
  return trackNum(u, idxAt(u, T), "strength") ?? parseStrength(u.strength);
}
/** 当刻速度（km/日）：航点声明 → 部队级 → 兵种的缺省，三级回落；都没有＝null */
export function unitSpeedAt(u: Unit, T: number): number | null {
  return trackNum(u, idxAt(u, T), "speed") ?? unitSpeed(u);
}
/** 当刻士气（0–100）：航点声明优先，回落部队级基线；无从可取＝null（未记录，不显示） */
export function unitMoraleAt(u: Unit, T: number): number | null {
  return trackNum(u, idxAt(u, T), "morale") ?? baseNum(u, "morale");
}
/** 第 idx 个航点「若不声明则沿用的值」——只看它**之前**的航点，都没有才回落部队级基线。
    航点表单的占位符用它：所见即留空后的结果，「留空＝没变」这条语义才看得见。 */
export function unitInheritedAt(u: Unit, idx: number, key: TrackKey): number | null {
  const w = trackNum(u, idx - 1, key);
  if (w != null) return w;
  if (key === "strength" || key === "gearN") return parseStrength(u[key]);
  if (key === "speed") return unitSpeed(u);
  if (key === "morale" || key === "altM") return baseNum(u, key);
  if (key === "range") return unitFireKm(u) || null;
  if (key === "vision") return unitVisionKm(u) || null;
  const b = +(u[key] as number);
  return b > 0 ? b : null;
}
/** 第 idx 个航点不声明时沿用的上级或阵营（同 unitInheritedAt：只看它之前的航点，再回落基线）；没有＝"" */
export function unitInheritedText(u: Unit, idx: number, key: TrackText): string {
  return trackText(u, idx - 1, key) ?? (key === "org" ? unitOrg(u) : u.faction || "");
}
/** 士气与飞行高度的部队级基线：非负才算，否则 null（未记录） */
function baseNum(u: Unit, key: "morale" | "altM"): number | null {
  const b = +(u[key] as number);
  return isFinite(b) && b >= 0 ? b : null;
}
/** 航点 i 生效的飞行高度（回溯声明，再回落基线）；无＝null */
function altOfPt(u: Unit, i: number): number | null { return trackNum(u, i, "altM") ?? baseNum(u, "altM"); }
/** 当刻飞行高度（海拔 m）：航段内按两端生效值线性插值（爬升/下滑是连续的，同位置插值之规）；
    一端没有高度就取起点的值；未入场或无从可取＝null＝不判视线 */
export function unitAltAt(u: Unit, T: number): number | null {
  const i = idxAt(u, T);
  if (i < 0) return null;
  const tr = u.track || [], a = altOfPt(u, i), q = tr[i + 1];
  if (a == null || !q || q.t === tr[i].t) return a;
  const b = altOfPt(u, i + 1)!, k = Math.min(1, Math.max(0, (T - tr[i].t) / (q.t - tr[i].t)));
  return a + (b - a) * k;
}

/** 上级的基线（部队表单用；图上与卡片读 unitOrgAt）：非文本与空白＝没有 */
export function unitOrg(u: Unit): string { return typeof u.org === "string" ? u.org.trim() : ""; }
/** 当刻的上级：同阵营同名即一组（图上并成军级记号、圈成一组）；没有＝"" */
export function unitOrgAt(u: Unit, T: number): string { return trackText(u, idxAt(u, T), "org") ?? unitOrg(u); }
/** 当刻的阵营（派系 id）；无所属＝"" */
export function unitFactionAt(u: Unit, T: number): string { return trackText(u, idxAt(u, T), "faction") ?? (u.faction || ""); }
/** 指挥部：不起一摞、不计入一摞的支数 */
export function isCmd(u: Unit): boolean { return u.kind === "hq"; }
/** 当刻所在的航段，两端不在同一点才算在走；驻止、未入场＝null */
export function unitLegAt(u: Unit, T: number): [TrackPt, TrackPt] | null {
  const i = idxAt(u, T), tr = u.track || [];
  if (i < 0 || i + 1 >= tr.length) return null;
  const a = tr[i], b = tr[i + 1];
  return a.lon === b.lon && a.lat === b.lat ? null : [a, b];
}
/** 记号形状：没设或认不得＝方块 */
export function unitShape(u: Unit): MarkShape { return u.shape === "ci" || u.shape === "tri" ? u.shape : "sq"; }
/** 满编（人）：自己填的优先，否则取兵力基线，再否则取入场时的兵力；无从可取＝null */
export function unitFull(u: Unit): number | null {
  const tr = u.track || [];
  return parseStrength(u.full) ?? parseStrength(u.strength) ?? (tr.length ? unitStrengthAt(u, tr[0].t) : null);
}

/* ── 装备：人数之外的一项数（坦克、船、飞机……）。两样各记各的、从不相加，合计里装备再按类型分开 ── */

/** 装备型号；没填＝"" */
export function gearModel(u: Unit): string { return typeof u.gear === "string" ? u.gear.trim() : ""; }
/** 装备类型的名字；没选＝"" */
export function gearType(u: Unit): string { return tget(GEAR_TYPES, u.gearT) || ""; }
/** 装备在图上与读数里的叫法：型号优先，没填型号的叫类型，都没有＝「装备」 */
export function unitGear(u: Unit): string { return gearModel(u) || gearType(u) || "装备"; }
/** 这支部队记没记装备：选了类型、填了型号，或哪一处填了数量 */
export function hasGear(u: Unit): boolean { return !!(gearType(u) || gearModel(u)) || u.gearN != null || (u.track || []).some(q => q.gearN != null); }
/** 当刻的装备数：航点声明优先（0＝一件不剩），回落基线；没记＝null */
export function unitGearAt(u: Unit, T: number): number | null { return trackNum(u, idxAt(u, T), "gearN") ?? parseStrength(u.gearN); }
/** 装备满编：自己填的优先，否则取数量基线，再否则取入场时的；无从可取＝null */
export function unitGearFull(u: Unit): number | null {
  const tr = u.track || [];
  return parseStrength(u.gearFull) ?? parseStrength(u.gearN) ?? (tr.length ? unitGearAt(u, tr[0].t) : null);
}
/** 当刻以哪个数为主（记号的填充与单支的标签读它）：设了以装备为主取装备，否则取人数；要取的那样没记就取另一样，都没记＝null */
export function unitMainAt(u: Unit, T: number): { gear: boolean; cur: number; full: number } | null {
  const men = unitStrengthAt(u, T), n = unitGearAt(u, T);
  if (n != null && (u.lead === "gear" || men == null)) return { gear: true, cur: n, full: unitGearFull(u) || 0 };
  return men == null ? null : { gear: false, cur: men, full: unitFull(u) || 0 };
}
/** 一件装备抵多少人：只拿来排先后与加权，不许进任何读数（现代装甲部队每辆坦克合 60–70 人） */
const GEAR_MEN = 65;
/** 当刻的份量（标签谁先占位、一摞谁当牌面、重心落在哪）：有人数取人数，只记了装备的折算；都没记＝0 */
export function unitWeightAt(u: Unit, T: number): number { return unitStrengthAt(u, T) ?? (unitGearAt(u, T) ?? 0) * GEAR_MEN; }
/** 几支合起来填到几成：各支为主的那个数按份量加权的 当前 ÷ 满编，超过按满；都无从可取＝满 */
export function unitsFillAt(us: readonly Unit[], T: number): number {
  let cur = 0, full = 0;
  for (const u of us) {
    const m = unitMainAt(u, T);
    if (!m || !(m.full > 0)) continue;
    const k = m.gear ? GEAR_MEN : 1;
    cur += Math.min(m.cur, m.full) * k; full += m.full * k;
  }
  return full > 0 ? cur / full : 1;
}
/** 记号填到几成：为主的那个数 当前 ÷ 满编，超过按满；无从可取＝满 */
export function unitFillAt(u: Unit, T: number): number { return unitsFillAt([u], T); }
/** 当刻状态：航点上写的优先（旧档的对峙照读）；没写而正在走的＝行进；都不是＝null */
export function unitStateAt(u: Unit, T: number): string | null {
  return unitStatusAt(u, T) || (unitLegAt(u, T) ? "march" : null);
}
/** 当刻朝向箭头的长短与粗细（倍数）：取所处航段起点那一航点上记的（同 facing），没记或未入场＝1 */
export function unitArrowAt(u: Unit, T: number): { L: number; W: number } {
  const q = (u.track || [])[idxAt(u, T)];
  return { L: arrowMul(q && q.arrL, ARR_L), W: arrowMul(q && q.arrW, ARR_W) };
}
/** 箭头倍数的读法（清洗与表单同钳）：正数钳进 [lo, hi]，其余＝1 */
export function arrowMul(v: unknown, [lo, hi]: readonly [number, number]): number {
  const x = +(v as number);
  return x > 0 && isFinite(x) ? Math.min(hi, Math.max(lo, x)) : 1;
}

/** 兵力落库归一：只认纯数字（或纯数字串），返回「人」数；空/文本/非正数一律 null＝不设此键。
    严格到不容「8000骑」这类半数值——parseFloat 会悄悄取走 8000 丢掉「骑」，那正是要根除的静默变形。 */
export function parseStrength(v: unknown): number | null {
  const n = typeof v === "number" ? v : (typeof v === "string" && /^\s*\d+(\.\d+)?\s*$/.test(v) ? +v : NaN);
  return isFinite(n) && n > 0 ? n : null;
}

/** 兵力显示（存底恒为「人」的纯数字）：≥1 万折成「45万」「2.5万」，以下原样——
    兵棋标签/列表/浮签就在图面上，六位数读不动。折算只在显示层，数据一律是人数单值。
    ⚠ 字符串入参＝未经 normalizeWorld 的原始数据（旧档非数值兵力），原样返回不吞内容。 */
export function fmtStrength(v: unknown): string {
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return "";
    if (!/^\d+(\.\d+)?$/.test(s)) return s;
    v = +s;
  }
  const n = typeof v === "number" && isFinite(v) ? v : 0;
  if (n <= 0) return "";
  return n >= 10000 ? `${+(n / 10000).toFixed(2)}万` : String(+n.toFixed(2));
}
const fmtCount = (n: number): string => fmtStrength(n) || "0";
/** 一支部队当刻的兵力与装备各怎么写（「1.41万」「坦克 81」）；没记的那样＝空串。ofFull＝不满 98% 时写成「当前 / 满编」 */
export function unitForce(u: Unit, T: number, ofFull = false): { men: string; gear: string } {
  const say = (v: number, full: number | null): string => fmtCount(v) + (ofFull && full && v < full * .98 ? ` / ${fmtCount(full)}` : "");
  const men = unitStrengthAt(u, T), n = unitGearAt(u, T);
  return { men: men == null ? "" : say(men, unitFull(u)), gear: n == null ? "" : `${unitGear(u)} ${say(n, unitGearFull(u))}` };
}
/** 几支合起来的写法：人数归人数，装备同一类型的加在一起（没选类型的按型号分）、多的在前；一堆里型号都一样就写型号，不一样写类型。没记的不写 */
export function unitsForce(us: readonly Unit[], T: number): { men: string; gear: string } {
  let men = 0;
  const gear = new Map<string, { 名: string; n: number }>();
  for (const u of us) {
    men += unitStrengthAt(u, T) ?? 0;
    const n = unitGearAt(u, T), type = gearType(u), 名 = unitGear(u), key = type ? "t:" + type : 名;
    if (n == null) continue;
    const g = gear.get(key);
    gear.set(key, g ? { 名: g.名 === 名 ? 名 : type, n: g.n + n } : { 名, n });
  }
  return { men: fmtStrength(men), gear: [...gear.values()].sort((a, b) => b.n - a.n).map(({ 名, n }) => `${名} ${fmtCount(n)}`).join(" · ") };
}
/** 部队火力半径（km）：单值 range 优先；旧多圈 ranges（v0.14 遗留）只读回退取首条（表单保存时归一） */
export function unitFireKm(u: Unit): number {
  const rk = +(u.range as number) || 0;
  if (rk > 0) return rk;
  const legacy = +((u.ranges || [])[0] || {}).km || 0;
  return legacy > 0 ? legacy : 0;
}

/** 当刻的火力半径（km）：航点声明优先（0＝没有火力），否则基线 */
export function unitFireKmAt(u: Unit, T: number): number {
  return trackNum(u, idxAt(u, T), "range") ?? unitFireKm(u);
}
/** 视野半径的基线（km）；无＝0 */
export function unitVisionKm(u: Unit): number { const v = +(u.vision as number); return v > 0 ? v : 0; }
/** 当刻的视野半径（km）；无＝0 */
export function unitVisionKmAt(u: Unit, T: number): number { return trackNum(u, idxAt(u, T), "vision") ?? unitVisionKm(u); }

/** 直射（按视线裁）还是曲射（按射角弹道裁）：飞行部队恒直射（从飞行高度按视线判），别的缺键＝曲射（判据只此一处） */
export function unitFireDirect(u: Unit): boolean { return unitArm(u) === "air" || u.fire === "direct"; }
/** 没填观察高度时按多少算（米） */
export function eyeDefault(arm: Arm): number { return arm === "water" ? EYE_M_WATER : EYE_M; }
/** 观察高度（米）：显式值优先（0 合法＝伏地），否则按移动方式 */
export function unitEyeM(u: Unit): number {
  const v = +(u.eyeM as number);
  return isFinite(v) && v >= 0 ? v : eyeDefault(unitArm(u));
}
/** 当刻眼位可挑的驻地半径（米）：有阵形足印按其长边的一半，否则 VANTAGE_M——视线类圈从驻地最高处判（判据只此一处） */
export function unitVantageM(u: Unit, T: number): number {
  const ft = unitFootKmAt(u, T);
  return ft ? 500 * Math.max(ft.front, ft.depth) : VANTAGE_M;
}
/* 以下两项部队与地点同义（键同名，值来自存档故逐项防御） */
/** 曲射射角（度）：档外/缺键＝ARC_DEG */
export function arcDegOf(x: { arcDeg?: unknown }): number {
  const a = +(x.arcDeg as number);
  return a > 0 && a < 90 ? a : ARC_DEG;
}
/** 视野看的目标离地多高（米）；没填＝null，按地面上的人算（core/viewshed.TARGET_M） */
export function tgtMOf(x: { tgtM?: unknown }): number | null { const v = +(x.tgtM as number); return x.tgtM != null && isFinite(v) && v >= 0 ? v : null; }

/** 地点的观察高度（米）：显式值优先（0 合法），否则按类型缺省 */
export function nodeEyeM(n: WorldNode): number {
  const v = +(n.eyeM as number);
  return isFinite(v) && v >= 0 ? v : (tget(EYE_M_NODE, n.type) ?? EYE_M);
}
/** 地点火力圈是否直射：缺键＝曲射（旧档据点圈自此按 45° 弹道裁，同部队 2026-09-09 之规） */
export function rangeDirect(r: NodeRange): boolean { return r.fire === "direct"; }
/** 地点视野半径 km；无＝0 */
export function nodeVisionKm(n: WorldNode): number { const v = +(n.vision as number); return v > 0 ? v : 0; }
/** 填了正面的部队画成防区（方框）还是前沿线（判据只此一处） */
export function zoneFront(meta: Meta | undefined): boolean { return (meta || {}).frontStyle === "zone"; }

export interface UnitPos { lon: number; lat: number; i: number }

/** 部队在日戳 T 的位置：首航点前=未入场(null)；航点间=线性插值；末航点后=停驻；until 后=离场。
    球面图上两个航点隔着 ±180° 经线的走短边，同画出来的轨迹 */
export function unitPos(meta: Meta | undefined, u: Unit, T: number): UnitPos | null {
  const tr = u.track || [], i = idxAt(u, T);
  if (i < 0) return null;
  const a = tr[i], b = tr[i + 1];
  if (!b || b.t === a.t) return { lon: a.lon, lat: a.lat, i };
  const k = (T - a.t) / (b.t - a.t), d = b.lon - a.lon, lat = a.lat + (b.lat - a.lat) * k;
  if (Math.abs(d) > 180 && (meta || {}).worldModel !== "flat") return { lon: wrapLon(a.lon + shortLon(d) * k, false), lat, i };
  return { lon: a.lon + d * k, lat, i };
}

/** 写/改某日航点：同日=只改坐标（其余键全保留），异日=插入并按日排序（夹在两点中间的接着前一点的状态与朝向）（原地修改；调用层负责失效 legs 缓存）。
    ⚠ 同日改写必须整点展开——原先只捎带 st，2026-07 之后航点长出的 facing/strength/speed/morale
    在「选中当日再拖一下位置」这条最常走的路上被静默抹掉（2026-08 审查坐实的数据损坏）。 */
export function setUnitPoint(u: Unit, T: number, lon: number, lat: number): void {
  u.track = u.track || [];
  const p: TrackPt = { t: +T, lon: +(+lon).toFixed(4), lat: +(+lat).toFixed(4) };
  /* 取**末**一个同日航点：unitPos 反向扫描返回的正是它，用 findIndex 取首个则「选中当日拖一下」
     改的是看不见的那一点＝画面纹丝不动（绘制与拾取同源之规）。lib=ES2022 无 findLastIndex。 */
  let i = -1;
  for (let k = u.track.length - 1; k >= 0; k--) if (u.track[k].t === +T) { i = k; break; }
  if (i >= 0) { u.track[i] = { ...u.track[i], ...p }; return; }
  /* 插在两个航点中间：状态、朝向与箭头只管到下一个航点，不抄给新点＝后半段变回缺省。存量会自己往回找，不必抄 */
  const nx = u.track.findIndex(q => q.t > +T), a = nx > 0 ? u.track[nx - 1] : null;
  if (a) for (const k of ["st", "facing", "arrL", "arrW"] as const) if (k in a) Object.assign(p, { [k]: a[k] });
  u.track.push(p); u.track.sort((x, y) => x.t - y.t);
}

/** 部队在日戳 T 的状态（UNIT_STATUS 键）：取所处航段起点航点的 st；未入场/无状态=null */
export function unitStatusAt(u: Unit, T: number): string | null {
  const q = (u.track || [])[idxAt(u, T)];
  return (q && q.st) || null;
}

/* ── 阵形足印（2026-07 特化柱B）：正面×纵深×朝向——万人步阵与二千轻骑不再同框等大。
   全部可选：无 frontKm ＝ 无足印 ＝ 只画记号、没有前沿线。 ── */

/** 未显式给纵深时的正面:纵深比——战列的常见观感（2km 正面配 0.33km 纵深） */
export const DEPTH_RATIO = 6;

/** 阵形尺寸的基线（km，部队表单用；图上读 unitFootKmAt）：无正面＝null＝只画记号；纵深缺省由正面派生 */
export function unitFootKm(u: Unit): { front: number; depth: number } | null { return footOf(+(u.frontKm as number) || 0, +(u.depthKm as number) || 0); }
const footOf = (f: number, d: number): { front: number; depth: number } | null => f > 0 ? { front: f, depth: d > 0 ? d : f / DEPTH_RATIO } : null;
/** 当刻的阵形尺寸（km）：正面与纵深各自回溯航点上的声明（正面 0＝收起阵形），没声明过取基线 */
export function unitFootKmAt(u: Unit, T: number): { front: number; depth: number } | null {
  const i = idxAt(u, T);
  return footOf(trackNum(u, i, "frontKm") ?? (+(u.frontKm as number) || 0), trackNum(u, i, "depthKm") ?? (+(u.depthKm as number) || 0));
}

/** 经纬向的 km 换算基（同 ringPx/笔刷环之规：经向再除 lonCos） */
function kmScale(meta: Meta | undefined, lat: number): { kpd: number; cosn: number } {
  return { kpd: kmPerDeg(meta), cosn: lonCos(meta, lat) };
}

/** 两点间方位角（度，0=正北顺时针）：经差按 cos 纬度折算＝与图面观感同向；零长返回 null */
export function bearingDeg(meta: Meta | undefined, lon1: number, lat1: number, lon2: number, lat2: number): number | null {
  const { cosn } = kmScale(meta, (lat1 + lat2) / 2);
  const d = lon2 - lon1, e = ((meta || {}).worldModel === "flat" ? d : shortLon(d)) * cosn, n = lat2 - lat1;
  if (Math.abs(e) < 1e-12 && Math.abs(n) < 1e-12) return null;
  return ((Math.atan2(e, n) * 180 / Math.PI) % 360 + 360) % 360;
}

/** 部队在 T 的朝向（度）：所处航段起点的显式 facing 优先（同 st「自该航点起生效」之规），
    否则取行进方向——行军纵队本就朝行进向；驻止（末航点后）沿用上一段方向；未入场或无从可取（没设过、也没走过）＝null。
    要一个方位画阵位的调用方自己兜正北；朝向箭头见 null 就不画 */
export function unitFacingAt(meta: Meta | undefined, u: Unit, T: number): number | null {
  const i = idxAt(u, T);
  if (i < 0) return null;
  const tr = u.track || [];
  const f = +(tr[i] || {}).facing!;
  if (isFinite(f)) return ((f % 360) + 360) % 360;
  const nxt = tr[i + 1];
  const fwd = nxt ? bearingDeg(meta, tr[i].lon, tr[i].lat, nxt.lon, nxt.lat) : null;
  if (fwd != null) return fwd;
  return i > 0 ? bearingDeg(meta, tr[i - 1].lon, tr[i - 1].lat, tr[i].lon, tr[i].lat) : null;
}

/** 阵位条四角的经纬（绘制与拾取同源）：在地面 km 空间按朝向转出再折回度——
    正面＝垂直于朝向的边、纵深＝沿朝向的边，部队位置＝阵形中心。
    顺序＝前左 → 前右 → 后右 → 后左（前缘即 [0]–[1]，画粗一道即见朝向）。 */
export function footCornersLL(meta: Meta | undefined, lon: number, lat: number,
  front: number, depth: number, facing: number): [number, number][] {
  const { kpd, cosn } = kmScale(meta, lat);
  const a = toRad(facing), s = Math.sin(a), c = Math.cos(a);
  const hw = front / 2, hd = depth / 2;
  /* du＝沿正面（朝向的右手为正）、dv＝沿朝向（向前为正） */
  return ([[-hw, hd], [hw, hd], [hw, -hd], [-hw, -hd]] as [number, number][]).map(([du, dv]) => {
    const kmE = du * c + dv * s, kmN = -du * s + dv * c;
    return [lon + kmE / (kpd * cosn), lat + kmN / kpd] as [number, number];
  });
}

export interface Leg {
  i: number; a: TrackPt; b: TrackPt;
  km: number; days: number; ok: boolean; route: boolean;
  /** 要多久（日）；null＝没有速度，这一段不判赶不赶得到（ok 恒真） */
  need: number | null;
}

/* 一日行军约几小时：速度 v(km/日)是「含宿营休整的整日配额」,不是 24 小时匀速——
   亚日航段(小时级战役分帧)按 v/MARCH_H 的小时行军速率折算,否则 2 小时突击 5km
   在 30km/日 之下会被 24 小时摊薄算成超速(井陉成图实测误报)。 */
const MARCH_H = 8;

/** 行军可达性：逐腿校验 A*里程(按兵种) vs 速度×间隔天数；飞行=直线。工具当账房，胜负由你。
    耗时 need(日)分两域：km>一日配额 v ＝ km/v(跨日,旧语义逐位——黄金腿全为整日间隔);
    km≤v ＝ km/(v×24/MARCH_H)(纯行军时数,一日配额内的短途冲刺不吃宿营摊薄)。
    两域与容量模型自洽:一日内至多行军 MARCH_H 小时、至多走完配额 v。 */
export function unitLegs(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined, u: Unit): Leg[] {
  const tr = u.track || [];
  const arm = unitArm(u), base = unitSpeed(u), legs: Leg[] = [];
  for (let i = 1; i < tr.length; i++) {
    const a = tr[i - 1], b = tr[i], days = b.t - a.t;
    /* 逐腿速度：这一腿走的是**出发航点**当时生效的速度（存量回溯，同 unitSpeedAt 之规）。
       旧档航点上没有 speed，回溯必空、恒落到部队级基线＝旧腿账逐位不变。 */
    const v = trackNum(u, i - 1, "speed") ?? base;
    let km = distKm(meta, a.lon, a.lat, b.lon, b.lat), route = false;
    if (arm !== "air") {
      const r = astar(meta, grid, roads, [a.lon, a.lat], [b.lon, b.lat], arm);
      // 端到端口径与量距面同一处（core/route.endToEnd）：格心里程漏掉两端连接段，会把腿账记短
      if (r && isFinite(r.dist)) { km = endToEnd(meta, r, [a.lon, a.lat], [b.lon, b.lat]).dist; route = true; }
    }
    const need = v == null ? null : km > v ? km / v : km / (v * 24 / MARCH_H);
    legs.push({ i, a, b, km, days, need, ok: need == null || (days > 0 && need <= days + 1e-9), route });
  }
  return legs;
}

/* ── 新口径的行程账：耗时按折合里程（core/route.effortRoute），陆行多一档强行军 ── */

/** 行程账的版本章（meta.marchVer）：新图出生时盖。盖了章的图按 marchLegs 算，2 与 3 只差绕弯的折线拉不拉直（core/route.effortRoute）；
    缺键与认不得的值＝没盖章的旧图，照旧口径（unitLegs）算。算法再改要换新的值，否则已有的图标红跟着变 */
export const MARCH_STAMP = 3;
/** 认得的版本章 */
export function marchKnown(v: unknown): boolean { return v === 2 || v === MARCH_STAMP; }
/** 这张图的行程账按不按折合里程算，判据只此一处 */
export function marchStamped(meta: Meta | undefined): boolean { return marchKnown((meta || {}).marchVer); }

/** 一天行军多久，按本历法的时计（可以是小数）：恒是三分之一日，与一日分成几时无关。日行程 ÷ 它＝行军时速 */
export function marchDayH(hpd: number): number { return hpd * MARCH_H / 24; }

/** 折合 eff km 要多久（日），v＝日行程（km/日）。陆行每天从动身起走满三分之一日就歇；
    水行与飞行的判法同 unitLegs：满一个日行程按日配额，不足按行军时速 */
export function marchNeed(eff: number, v: number, arm: Arm): number {
  if (arm !== "land") return eff > v ? eff / v : eff / (v * 24 / MARCH_H);
  const days = eff / v, full = Math.max(0, Math.ceil(days - 1e-9) - 1);   // 走满又歇过的整天；到的那天走完就到，不算歇
  return full + (days - full) * MARCH_H / 24;
}

/** 新口径的一段行程。km＝取中的那条路线的里程；ok＝没超速（强行军也算），route＝走得通 */
export interface MarchLeg extends Leg {
  via: RouteVia;
  /** 折合里程 km */
  eff: number;
  /** 不歇要多久（日）；水行与飞行没有强行军一档，同 need */
  rush: number | null;
  /** ok 照平日的走法赶得到 · forced 强行军，当天得多走几小时 · over 超速，不歇也到不了 */
  pace: "ok" | "forced" | "over";
}

/** 逐段行程账（新口径，只在战术图上成立：航点时刻是日戳）。速度取出发航点当时生效的值，同 unitLegs */
export function marchLegs(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined, u: Unit): MarchLeg[] {
  const tr = u.track || [], arm = unitArm(u), base = unitSpeed(u);
  return tr.slice(1).map((b, j) => {
    const a = tr[j], days = b.t - a.t, v = trackNum(u, j, "speed") ?? base;
    const { via, dist: km, eff } = effortRoute(meta, grid, roads, [a.lon, a.lat], [b.lon, b.lat], arm);
    const need = v == null ? null : marchNeed(eff, v, arm), rush = v != null && arm === "land" ? eff / v * MARCH_H / 24 : need;
    const fits = (d: number | null): boolean => d == null || (days > 0 && d <= days + 1e-9);
    const pace = fits(need) ? "ok" : fits(rush) ? "forced" : "over";
    return { i: j + 1, a, b, km, days, need, ok: pace !== "over", route: via !== "none", via, eff, rush, pace };
  });
}

/** 强行军的一段一天得走几小时：每天从动身起先走这么多再歇，最后不满一天的零头里能走多少算多少 */
export function forcedDayH(L: { rush: number; days: number }, hpd: number): number {
  const h = L.rush * hpd, n = Math.floor(L.days), rest = (L.days - n) * hpd;
  return Math.min(hpd, !n || h <= rest * (n + 1) ? h / (n + 1) : (h - rest) / n);
}
