/* 时间坞纯逻辑：主轨事件标记布局（设计决议：事件间距 <10px 聚簇＝V2 逻辑并入主轨；
   标签贪心避让、当前时刻标签优先）、战术「时」细轨窗口（当前日 ±1）、读数的文字。
   纯函数无 DOM/信号——node:test 可测；组件 TimeDock.tsx 只做渲染与指针交互（截图目检）。
   时刻落在哪一格、范围到哪、走一步到哪都归 core/time，这里不算时刻。 */

import { fmtDayTime, fmtMD, fmtYear, fromT, monthLabel, quantT, yearMonthOf, type CalendarSpec } from "../core/calendar.ts";
import { evFutureAt, slotFloor, type TimeSlots } from "../core/time.ts";

export interface EvMark { t: number; label: string }

export interface TickMark { kind: "tick"; pct: number; t: number; fut: boolean; cur: boolean; label: string | null }
export interface ClusterMark { kind: "cluster"; pct: number; n: number; fut: boolean; cur: boolean }
export type TrackMark = TickMark | ClusterMark;

const GAP_PX = 10;    // 决议阈值：相邻事件刻度像素间距 < 10px 即聚簇
const CJK_PX = 13;    // 标签每字宽估算（--fs-xs 12px 字号 + .05em 字距；避让用，无需精确——改 .tlab 字号须同步）

/** 主轨标记布局：范围内事件 → 刻度/「×N」聚簇 + 标签避让。
    curOf=「当前时刻命中」判定（战略=同年、战术=同日）——生产传 core/time.evCurrentAt，
    与画布红圈/览面金显同一真源；widthPx≤0（未测得）时不聚簇不避让。 */
export function buildMarks(evs: EvMark[], min: number, max: number, now: number,
  widthPx: number, curOf: (t: number, now: number) => boolean): TrackMark[] {
  const span = max - min;
  if (!(span > 0)) return [];
  const sorted = evs.filter(e => isFinite(e.t) && e.t >= min && e.t <= max).sort((a, b) => a.t - b.t);
  const groups: EvMark[][] = [];
  for (const e of sorted) {
    const g = groups[groups.length - 1];
    if (widthPx > 0 && g && ((e.t - g[g.length - 1].t) / span) * widthPx < GAP_PX) g.push(e);
    else groups.push([e]);
  }
  const marks: TrackMark[] = groups.map(g => {
    const cur = g.some(e => curOf(e.t, now));
    const fut = !cur && g.every(e => evFutureAt(e.t, now));   // 与 curOf 同粒度＝两态互斥（原 e.t>now 仅因 !cur 兜着才等价）
    if (g.length > 1) {
      const mid = (g[0].t + g[g.length - 1].t) / 2;
      return { kind: "cluster", pct: ((mid - min) / span) * 100, n: g.length, fut, cur };
    }
    return { kind: "tick", pct: ((g[0].t - min) / span) * 100, t: g[0].t, fut, cur, label: g[0].label };
  });
  /* 标签避让：左→右贪心占位；撞位时当前时刻标签优先（挤掉先占位的普通标签），其余隐藏（刻度保留） */
  if (widthPx > 0) {
    let lastEnd = -Infinity, lastIdx = -1;
    marks.forEach((m, i) => {
      if (m.kind !== "tick" || !m.label) return;
      const w = m.label.length * CJK_PX + 4;
      const x0 = (m.pct / 100) * widthPx - w / 2;
      if (x0 >= lastEnd) { lastEnd = x0 + w; lastIdx = i; return; }
      const prev = lastIdx >= 0 ? marks[lastIdx] : null;
      if (m.cur && prev && prev.kind === "tick" && !prev.cur) { prev.label = null; lastEnd = x0 + w; lastIdx = i; }
      else m.label = null;
    });
  }
  return marks;
}

const HOUR_WIN_DAYS = 3;
/** 战术「时」细轨窗口：当前日 ±1（V1 双层坞），钳在时间范围内；跨度 ≤3 日（范围更短则全范围）。
    返回 [w0,w1]，w1=末窗日次日零点（含作可拖上界）。 */
export function hourWindow(now: number, min: number, max: number): { w0: number; w1: number } {
  const lo = Math.floor(min), hi = Math.floor(max) + 1;
  const span = Math.max(1, Math.min(HOUR_WIN_DAYS, hi - lo));
  let w0 = Math.floor(now) - 1;
  if (w0 > hi - span) w0 = hi - span;
  if (w0 < lo) w0 = lo;
  return { w0, w1: w0 + span };
}

/** 日戳的短写：几月几日，带钟点的加钟点。战役图里年份是常量，行内不写，全写法留给悬停提示 */
export function shortWhen(cal: CalendarSpec, T: number): string {
  const q = quantT(cal, T), p = fromT(cal, q), frac = q - Math.floor(q);
  return fmtMD(cal, p.m, p.d) + (frac ? " " + fmtDayTime(cal, frac) : "");
}

/** 时间轴的读数。大字＝所在的那一格（向下取整：下半年仍读这一年）；停在格子中间时小字报出来 */
export function dockRead(s: TimeSlots, t: number, playing: boolean): { main: string; sub: string } {
  const { cal, tac, fine } = s;
  if (tac) {
    const q = quantT(cal, t), p = fromT(cal, q), frac = q - Math.floor(q);
    return { main: fmtMD(cal, p.m, p.d), sub: fmtYear(cal, p.y, true) + (fine || playing || frac ? " · " + fmtDayTime(cal, frac) : "") };
  }
  const { y, m } = yearMonthOf(cal, slotFloor({ ...s, fine: true }, t)), year = fmtYear(cal, y, true);
  return fine ? { main: monthLabel(cal, m), sub: year } : { main: year, sub: (m > 1 ? `停在 ${monthLabel(cal, m)}` : "纪年") + " · 步进 1 年" };
}

export interface SubTick { pct: number; kind: "day" | "noon" | "hour"; label?: string }
/** 时轨刻度：整日大刻+日名标签、正午中刻+「午」、每 1/时数 日一道小刻。按日数数过去、至多三日：拿日戳自己加一走，时刻极大时停不下来。
    ⚠ 时数由历法给（缺省 24＝与旧式逐位同）；奇数时制没有正中那一刻，「午」自然不出。 */
export function subTicks(w0: number, w1: number, hpd: number, dayLabel: (d: number) => string): SubTick[] {
  const span = w1 - w0, out: SubTick[] = [];
  const noon = hpd % 2 === 0 ? hpd / 2 : -1, days = Math.min(HOUR_WIN_DAYS, Math.ceil(span));
  for (let i = 0; i < days; i++) {
    const d = w0 + i;
    out.push({ pct: ((d - w0) / span) * 100, kind: "day", label: dayLabel(d) });
    for (let k = 1; k < hpd; k++) {
      const pct = ((d + k / hpd - w0) / span) * 100;
      if (k === noon) out.push({ pct, kind: "noon", label: "午" });
      else out.push({ pct, kind: "hour" });
    }
  }
  return out;
}
