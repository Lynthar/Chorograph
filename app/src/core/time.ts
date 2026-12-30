/* 时间为基底：任意对象（地点/连线/布景/地形涂改/派系/涂域层）的存在时段判定。
   无 since/until = 全期存在（旧数据零迁移）。战略图 yr=年份，战术图 yr=日戳 T——同一套逻辑。 */
import { GRID_EPS, calOf, fmtWhen, fmtWhenRange, fromT, monthsOf, quantT, yearMonthT, yearSpanT, type CalendarSpec } from "./calendar.ts";
import { overMag } from "./util.ts";
import type { Faction, Meta, Owner, PaintLayer, Phase, Timed, World, WorldNode } from "./types.ts";

/** 存档里时刻（年份与日戳）的量级上限。历法至多 999 月 × 9999 日、表单的日期认六位年份，填得出的最大日戳约 9.99 万亿；
    定小了＝自己建的航点导回来被剔除，上到 2^53（约 9 千万亿）加一天就等于没加 */
export const TIME_MAX = 1e13;
/** 这个时刻的量级离谱（数字串同判；不是数的不归它管） */
export const timeOver = (t: unknown): boolean => overMag(t, TIME_MAX);
/** 表单里填的时刻收不收：战略图的年份连同后一年折成日数也要在上限之内，从它生成的战术图日戳就有那么大 */
export const whenOver = (cal: CalendarSpec, tac: boolean, t: number): boolean => timeOver(tac ? t : (Math.abs(t) + 2) * cal.dpy);

/** 对象在某时刻是否存在：[since, until) 区间，缺省 ±∞ */
export function activeAt(o: Timed, yr: number): boolean {
  const s = (o.since == null ? -Infinity : o.since), u = (o.until == null ? Infinity : o.until);
  return yr >= s && yr < u;
}
/** 从 a 拨到 b，这组对象里有没有哪个的存在与否可能变了：有 since / until 落在 (小, 大] 里（与 activeAt 的 [since, until) 同判）。
    返回 false＝两个时刻的存在集合相同 */
export function spanCrossed(arr: readonly Timed[] | null | undefined, a: number, b: number): boolean {
  if (!arr || a === b) return false;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  for (const o of arr) {
    const s = o.since, u = o.until;
    if ((s != null && s > lo && s <= hi) || (u != null && u > lo && u <= hi)) return true;
  }
  return false;
}

/** 归属沿革：节点在某年属谁。无 owners 则用固定 faction */
export function ownerAt(n: { owners?: Owner[]; faction?: string | null }, yr: number): string | null {
  if (n.owners && n.owners.length) {
    for (const o of n.owners as Owner[]) {
      const s = (o.since == null ? -Infinity : o.since), u = (o.until == null ? Infinity : o.until);
      if (yr >= s && yr < u) return o.faction || null;
    }
    return null;
  }
  return n.faction || null;
}

/** 宗主往上至多认几层 */
export const LORD_DEPTH = 16;
/** 各派系在某刻归到最上面是谁：派系 id → 最上层宗主的 id，没有宗主的＝自己。那一刻还没有、已经不在了的宗主不算；
    绕成一圈的、超过 LORD_DEPTH 层的当独立 */
export function headsAt(factions: readonly Faction[], yr: number): Map<string, string> {
  const live = new Set(factions.filter(f => activeAt(f, yr)).map(f => f.id)), lord = new Map<string, string>(), out = new Map<string, string>();
  for (const f of factions) { const up = ownerAt(f, yr); if (up && live.has(up)) lord.set(f.id, up); }
  for (const f of factions) {
    let at = f.id, up = lord.get(at);
    for (let n = 0; up && up !== f.id && n < LORD_DEPTH; n++) up = lord.get(at = up);
    out.set(f.id, up ? f.id : at);
  }
  return out;
}

/* —— 事件三态（当刻/未发生/已过去）的**唯一判据**（2026-08-02）——
   粒度恒为**粗档单位**：战略图＝同年、战术图＝同日，与时间轴当前是粗档还是细档无关。
   ⚠ 这不是新语义，是把时间坞 `sameSlot` 早就写对的那一行抽出来收口：细粒度时间轴上
   「精确相等」必然落空——战略图开月档后整年事件的红圈与无时段作战线全灭；反向更硬，
   带月事件在年档下恒判「未发生」淡显，而切回粗档会 Math.floor 时刻，时间轴**再也回不到**
   那个小数年＝该事件永久是灰的。战术图「时」档同构地坏着（这不是月粒度引入的，是「时」
   档引入时就有的），故判据不分图种——floor 在战略图上就是年、在战术图上就是日，同
   `activeAt` 那套「同一套逻辑」之规，于是全链一个签名都不必改。
   ⚠ 两者**必须成对使用**：只改「当刻」不改「未发生」，年内靠后的事件会同时满足两边
   ＝红圈亮着又淡显着的矛盾态（时间坞的 `fut = !cur && …` 保护正是为此）。
   ⚠ 整年/整日数据上 `Math.floor(a)===Math.floor(b)` 与 `a===b` 逐位等价，故旧档零迁移。 */

/** 事件当刻：战略图＝同年（月粒度下年内任意月都算当年）、战术图＝同日。无 year＝恒否 */
export function evCurrentAt(evYear: number | undefined, yr: number): boolean {
  return evYear != null && Math.floor(evYear) === Math.floor(yr);
}

/** 事件尚未发生：严格晚于当前所在的年/日；同年/同日一律不算未发生（与 evCurrentAt 互斥） */
export function evFutureAt(evYear: number | undefined, yr: number): boolean {
  return evYear != null && Math.floor(evYear) > Math.floor(yr);
}

/** 作战线显隐：带时段=[since,until) 判定（分相位箭头，独立于事件时刻）；
    无时段=事件当刻（同年/同日，见上）。渲染与拾取共用同一规则 */
export function opVisibleAt(ev: { year?: number }, op: Timed, yr: number): boolean {
  return (op.since != null || op.until != null) ? activeAt(op, yr) : evCurrentAt(ev.year, yr);
}

/** 势力涂域：某年生效的涂绘层（可分时段/多层） */
export function paintLayersAt(f: { paint?: PaintLayer[] }, yr: number): PaintLayer[] {
  return (f.paint || []).filter(L => {
    const s = (L.since == null ? -Infinity : L.since), u = (L.until == null ? Infinity : L.until);
    return yr >= s && yr < u;
  });
}

/* —— 时间轴的格子：粗档一格＝年 / 日，细档一格＝月 / 一时 ——
   时间轴自己定的时刻（拖动、步进、战略图播放、切回粗档）都出自这里：另写一套算式，差的最后一位会进存档，那一年的事件与时段晚一步才到。 */
export interface TimeSlots { cal: CalendarSpec; tac: boolean; fine: boolean }
interface Ends { min: number; max: number }

/** 一年 / 一日分成几格 */
const perCell = (s: TimeSlots): number => !s.fine ? 1 : s.tac ? s.cal.hpd : monthsOf(s.cal);
/** t 从 0 数起是第几格，带小数；差最后几位没到格头的算到了 */
function slotPos(s: TimeSlots, t: number): number {
  const n = perCell(s), q = (s.tac ? quantT(s.cal, t) : t) + GRID_EPS, c = Math.floor(q);
  return c * n + (q - c) * n;
}
/** 第 k 格的格头：月走年月编码、时走历法的整分，与表单里键入的是同一个数 */
function slotT(s: TimeSlots, k: number): number {
  const n = perCell(s), c = Math.floor(k / n), i = k - c * n;
  return s.tac ? quantT(s.cal, c + i / n) : yearMonthT(s.cal, c, i + 1);
}
const within = (t: number, r: Ends): number => Math.min(r.max, Math.max(r.min, t));

/** t 所在那一格的格头（读数用） */
export const slotFloor = (s: TimeSlots, t: number): number => slotT(s, Math.floor(slotPos(s, t)));
/** 从 t 所在的那一格数起走 n 格，钳在范围里（范围的两头是内容或用户定的时刻，不必在格上） */
export const stepTo = (s: TimeSlots, t: number, n: number, r: Ends): number => within(slotT(s, Math.floor(slotPos(s, t)) + n), r);
/** 拖到 t：落在最近的一格，钳在范围里 */
export const dragTo = (s: TimeSlots, t: number, r: Ends): number => within(slotT(s, Math.round(slotPos(s, t))), r);

/* —— 相位（战术图分帧命名时刻,2026-07 特化）—— */

/** 相位的时刻：数，或写成文本的数；别的（含空串与量级离谱的）＝NaN */
export function phaseT(p: unknown): number {
  const t = p && typeof p === "object" ? (p as Record<string, unknown>).t : null, v = typeof t === "number" ? t : typeof t === "string" && t.trim() ? +t : NaN;
  return isFinite(v) && !timeOver(v) ? v : NaN;
}
/** 相位表：过滤坏项（非对象/t 非数）+ 按时刻升序。旧档/手编档 phases 可为任意垃圾——防御在此,
    消费端（时间坞的标记与相位浮层/分帧出图/PgUp·PgDn）一律经此读取。 */
export function phasesOf(meta: Meta | undefined): Phase[] {
  const raw: unknown[] = meta && Array.isArray(meta.phases) ? meta.phases : [];
  return raw.flatMap(p => { const t = phaseT(p); return isFinite(t) ? [(p as Phase).t === t ? p as Phase : { ...(p as Phase), t }] : []; })
    .sort((a, b) => a.t - b.t);
}

/** 时间轴范围内的相位：时间轴上的记号、播放的停点、分帧出图用的是同一批 */
export const phasesIn = (meta: Meta | undefined, r: Ends): Phase[] => phasesOf(meta).filter(p => p.t >= r.min && p.t <= r.max);

/** 当前所在相位下标：最后一个 t ≤ T 的（段语义 [t, 下一相位)——同 owners）；早于首相位=-1 */
export function phaseIndexAt(ph: Phase[], T: number): number {
  let idx = -1;
  for (let i = 0; i < ph.length; i++) { if (ph[i].t <= T + 1e-9) idx = i; else break; }
  return idx;
}

/** 相邻相位时刻：dir=-1 上一（严格早于 T）/ +1 下一（严格晚于 T）；无=null。
    1e-9 容差防「正站在相位上」被浮点当作可再跳。 */
export function adjacentPhaseT(ph: Phase[], T: number, dir: -1 | 1): number | null {
  if (dir < 0) { for (let i = ph.length - 1; i >= 0; i--) { if (ph[i].t < T - 1e-9) return ph[i].t; } return null; }
  for (const p of ph) { if (p.t > T + 1e-9) return p.t; }
  return null;
}

/** 战术图上有时刻的内容：事件点与部队航点的日戳 */
function tacTimes(w: World): number[] {
  return [...(w.nodes || []).filter(n => n.type === "event" && isFinite(n.year as number)).map(n => n.year as number),
          ...(w.units || []).flatMap(u => (u.track || []).map(q => q.t))].filter(t => isFinite(t));
}

/* —— 战术图的播放：在停点之间匀速推时刻，每段同长，到停点停一拍（驱动在 app/state）—— */
const PLAY_SEG_MS = 3000, PLAY_HOLD_MS = 700, PLAY_FREE_MS = 20000;
const PLAY_DT_MS = 100;   // 一帧至多推这么久：页面被遮住再回来接着放，不跳段

export interface PlayPlan { stops: number[]; segMs: number }
export interface PlayPos { t: number; hold: number; done: boolean }

/** 停点＝范围内的相位，末尾添上最后一个航点或事件。凑不出两个停点（没有相位，或只有一个、又在最后）＝从头一个有时刻的内容到最后一个，匀速一段放完。
    终点不取时间轴的末端：它在最后一处内容之后还留着余量，后面是空的；整条放只在图里没有前后两个时刻时才用。 */
export function playPlan(w: World, r: Ends): PlayPlan {
  const ph = phasesIn(w.meta, r).map(p => p.t);
  let lo = ph.length ? ph[0] : Infinity, hi = ph.length ? ph[ph.length - 1] : -Infinity;
  for (const t of tacTimes(w)) { if (t < lo) lo = t; if (t > hi) hi = t; }
  const stops = [...ph, hi].filter((t, i, all) => i === 0 || t > all[i - 1] + 1e-9);
  if (stops.length > 1) return { stops, segMs: PLAY_SEG_MS };
  return { stops: hi > lo + 1e-9 ? [lo, hi] : [r.min, r.max], segMs: PLAY_FREE_MS };
}
/** 所在段：最后一个 ≤ t 的停点下标；早于头一个＝-1 */
function playSeg(stops: number[], t: number): number {
  let i = stops.length - 1;
  while (i >= 0 && stops[i] > t + 1e-9) i--;
  return i;
}
/** 推一帧：dt＝距上一帧的毫秒数，hold＝还要停多久。到停点恰好落在它上面（每个相位都会被停到），多出来的时间不带进下一段 */
export function playTick(p: PlayPlan, t: number, hold: number, dt: number): PlayPos {
  const d = Math.min(PLAY_DT_MS, Math.max(0, dt)), S = p.stops, i = playSeg(S, t);
  if (i >= S.length - 1) return { t, hold: 0, done: true };
  if (i < 0) return { t: S[0], hold: 0, done: false };
  if (hold > 0) return { t, hold: hold - d, done: false };
  const next = t + (S[i + 1] - S[i]) * d / p.segMs;
  if (next < S[i + 1] - 1e-9) return { t: next, hold: 0, done: false };
  return { t: S[i + 1], hold: PLAY_HOLD_MS, done: i + 2 === S.length };
}
/** 停在半路时落到整分（接着拖部队，记下的就是这一刻），不越过两头的停点；正停在停点上不动 */
export function playLand(p: PlayPlan, cal: CalendarSpec, t: number): number {
  const S = p.stops, i = playSeg(S, t);
  if (i < 0 || i >= S.length - 1 || t - S[i] < 1e-9) return t;
  return Math.min(S[i + 1], Math.max(S[i], quantT(cal, t)));
}

/** 战略图 until 的「至今」哨兵：≥ 此值＝不设终点（UI 三处 `until >= 9999` 的同一约定）。
    ⚠ 不计入上界——否则任何一条「至今」时段都会把时间轴撑到近万年。 */
const FOREVER = 9999;

/** 时段两格旁边的说明：各表单同一句 */
export const SPAN_NOTE = "止不含，留空＝远古 / 至今";
/** 时段的写法（对象的存在、归属沿革、涂域层、作战线共用）。止那一年 / 那一日已经不在了，写明不含；带钟点的止就是那一刻，不写 */
export function fmtPeriod(cal: CalendarSpec, tac: boolean, o: Timed): string {
  const a = o.since, b = o.until == null || (!tac && o.until >= FOREVER) ? null : o.until;
  const text = a != null && b != null ? fmtWhenRange(cal, tac, a, b) : `${a == null ? "远古" : fmtWhen(cal, tac, a)}–${b == null ? "至今" : fmtWhen(cal, tac, b)}`;
  return b == null || (tac && quantT(cal, b) % 1) ? text : text + "（不含）";
}

/** 图里每一处时刻都过一遍 put（until＝时段的止）。漏一种来源＝只用它记时间的图，时间轴拨不到那些年。
    terrain＝连同地形涂改与抬升的时段 */
function eachTime(world: World, put: (t: number, until: boolean) => void, terrain: boolean): void {
  const at = (v: unknown, until = false): void => { if (typeof v === "number" && isFinite(v)) put(v, until); };   // 0 与负年也算（0＝公元前 1 年）
  const span = (o: Timed | null | undefined): void => { if (o) { at(o.since); at(o.until, true); } };
  for (const n of world.nodes || []) {
    span(n);
    if (n.type === "event") at(n.year);
    for (const ow of n.owners || []) span(ow);
    for (const op of n.ops || []) span(op);
  }
  for (const op of world.ops || []) span(op);
  for (const e of world.edges || []) span(e);
  for (const f of world.factions || []) {
    span(f);
    for (const ow of f.owners || []) span(ow);
    for (const L of f.paint || []) span(L);
  }
  for (const u of world.units || []) {
    span(u);
    for (const q of u.track || []) at(q.t);
  }
  for (const d of world.decor || []) span(d);
  if (terrain) for (const a of [world.terrainOverrides, world.heightOverrides, world.upliftOverrides]) for (const o of a || []) span(o);
}

/** 战略图上全部时刻的首尾；一处都没有＝null。last＝最晚的一个「起」或「发生」的时刻（只有止时取 hi）：
    时段的止那一刻对象已经不在了，拿它当开图的落脚点，第一眼会是一张空图 */
export function strategicExtent(world: World): { lo: number; hi: number; last: number } | null {
  let lo = Infinity, hi = -Infinity, last = -Infinity;
  eachTime(world, (t, until) => { if (until && t >= FOREVER) return; if (t < lo) lo = t; if (t > hi) hi = t; if (!until && t > last) last = t; }, true);
  return hi >= lo ? { lo, hi, last: last > -Infinity ? last : hi } : null;
}

/** 用户在时间轴上设的起止（meta.span）成不成形：两个有限数、量级不离谱、起早于止。不成形的按没设 */
export const spanOk = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(t => typeof t === "number" && isFinite(t) && !timeOver(t)) && v[0] < v[1];

export interface YearRange extends Ends { year: number }

/** 时间轴的范围，两种图同一条规则：用户设的起止，再被图里的内容撑开。没设时战略图取内容的首尾、留出余量，
    一处时刻都没有＝3000–3100；战术图取 tacSpan，它若只是出生时写的那一整年，有了前后两个时刻就收到内容上。
    year＝现在的时刻收进范围：出界时战略图回到最晚有东西起头的那一刻，战术图回到起点 */
export function yearRangeOf(world: World, yearNow: number): YearRange {
  const m = world.meta || {}, set = spanOk(m.span) ? m.span : null;
  const out = (min: number, max: number, home: number): YearRange => ({ min, max, year: yearNow >= min && yearNow <= max ? yearNow : home });
  if (m.mapKind === "tactical") {
    const c = calOf(m.calendar);
    const y = isFinite(m.battleYear as number) ? (m.battleYear as number) : fromT(c, yearNow || 0).y;
    const span = yearSpanT(c, y);   // 自该年（带月则自该月首日）起一整年的日戳范围
    let lo = set ? set[0] : Array.isArray(m.tacSpan) && isFinite(m.tacSpan[0]) ? m.tacSpan[0] : span[0];
    let hi = set ? set[1] : Array.isArray(m.tacSpan) && isFinite(m.tacSpan[1]) ? m.tacSpan[1] : span[1];
    let a = Infinity, b = -Infinity;   // 循环取极值（避免 spread 大数组栈溢出）
    for (const t of tacTimes(world)) { if (t < a) a = t; if (t > b) b = t; }
    if (!set && lo === span[0] && hi === span[1]) {   // 出生时写的那一整年不是谁定的：内容有了前后两个时刻就收到内容上，前后各留一日好接着往外拨
      let p = a, q = b;
      for (const x of phasesOf(m)) { if (x.t < p) p = x.t; if (x.t > q) q = x.t; }
      if (q > p) { lo = Math.floor(p) - 1; hi = Math.floor(q) + 2; }
    }
    return out(Math.min(lo, a), Math.max(hi, b), Math.min(lo, a));
  }
  const ex = strategicExtent(world);
  if (set) {
    const max = Math.max(set[1], ex ? ex.hi : -Infinity);
    return out(Math.min(set[0], ex ? ex.lo : Infinity), max, ex ? ex.last : max);
  }
  const { lo, hi, last } = ex || { lo: 3000, hi: 3100, last: 3100 };
  return out(Math.floor((lo - 20) / 10) * 10, Math.ceil(hi) + 7, last);
}

/* —— 粗细两档：缺省开哪一档、粗档底下还有没有东西 —— */

/** 落在粗格之间的时刻（战略图带月、战术图带钟点），升序去重。战术图的地形涂改不看：动辄几十万条，每一笔都要重过一遍 */
export function fineTimesOf(world: World): number[] {
  const tac = (world.meta || {}).mapKind === "tactical", out = new Set<number>();
  const put = (t: number): void => { if (Math.abs(t - Math.round(t)) > GRID_EPS) out.add(t); };
  eachTime(world, put, !tac);
  if (tac) for (const p of phasesOf(world.meta)) put(p.t);
  return [...out].sort((a, b) => a - b);
}
/** 开图时用不用细档：有落在粗格之间的时刻，或者范围不足三个粗格（一天打完的仗在日档下只有两头可停） */
export const startsFine = (fine: readonly number[], r: Ends): boolean => fine.length > 0 || r.max - r.min < 3;
/** t 所在的那一年 / 那一日里最早的细时刻；没有＝null */
export function fineInCell(fine: readonly number[], t: number): number | null {
  const c = Math.floor(t + GRID_EPS);
  return fine.find(f => f > c && f < c + 1) ?? null;
}
