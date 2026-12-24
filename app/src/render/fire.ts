/* 开火线（Op.kind "fire"，战术图独立的线）与轰炸记号（标注的 mark "strike"）在播放时的动画。
   开火线：画线方向＝射击方向，线色＝射手的派系；播放时弹药飞过去、炸开一颗星芒，时段没完就接着打下一发；停着、编辑与出图时画成一条线加目标跟前的星芒。
   轰炸：锚点四周几处先后炸开星芒，一轮接一轮；停着时是标注上的炸弹剪影（render/notemarks）。 */
import { activeAt } from "../core/time.ts";
import type { Op, Timed } from "../core/types.ts";

type Pt = [number, number];
const PAPER = "rgba(251,247,234,.92)", FLASH = "#e8791a", FLASH_EDGE = "#8f3a0d";
/** 一发的时长（毫秒）：飞过去、炸开、歇一下再打下一发；同时开打的几条错开一点，不齐射 */
const FLY_MS = 480, BURST_MS = 360, GAP_MS = 420, STAGGER_MS = 110;
const SHOT_MS = FLY_MS + BURST_MS, CYCLE_MS = SHOT_MS + GAP_MS;

/** 轰炸一轮：星芒炸在锚点四周的哪里（px）、隔多久炸下一处 */
const BLASTS: readonly Pt[] = [[-17, 2], [13, -9], [4, 15]], NEXT_MS = 190;
export const RAID_MS = (BLASTS.length - 1) * NEXT_MS + BURST_MS, RAID_CYCLE_MS = RAID_MS + GAP_MS;

/** 正在放的开火线（或轰炸）→ 这一发从哪一刻算起（播放钟，毫秒） */
export type FireRun<K = Op> = Map<K, number>;
/** 推一帧：T＝图上时刻，now＝播放钟。返回要画动画的线与这一发走了多少毫秒（负＝还没打出去） */
export const fireTick = (run: FireRun, ops: readonly Op[], T: number, now: number): Map<Op, number> =>
  tick(run, ops, o => o.kind === "fire", T, now, SHOT_MS, CYCLE_MS);
/** 挑出 is 认的那些推一帧（开火线与 render/notemarks.strikeTick 共用）：shot＝一发多久，cycle＝隔多久再来。
    时段常常短过一发（播放里只亮几十毫秒），所以打出去的那一发走完才收 */
export function tick<K extends Timed>(run: FireRun<K>, items: readonly K[], is: (x: K) => boolean, T: number, now: number, shot: number, cycle: number): Map<K, number> {
  const out = new Map<K, number>();
  let k = 0;
  for (const op of items) {
    if (!is(op)) continue;
    const i = k++, live = activeAt(op, T);
    let t0 = run.get(op);
    if (t0 === undefined) { if (!live) continue; run.set(op, t0 = now + (i % 4) * STAGGER_MS); }
    if (!live && now - t0 >= shot) { run.delete(op); continue; }
    if (now - t0 >= cycle) run.set(op, t0 += Math.floor((now - t0) / cycle) * cycle);
    out.set(op, now - t0);
  }
  return out;
}

const trace = (ctx: CanvasRenderingContext2D, p: Pt[]): void => { ctx.beginPath(); p.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); };
/** 折线上从起点量 a 到 b（px）的那一段 */
function cut(pts: Pt[], a: number, b: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 1, run = 0; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]], L = Math.hypot(q[0] - p[0], q[1] - p[1]), at = (d: number): Pt => [p[0] + (q[0] - p[0]) * (d - run) / L, p[1] + (q[1] - p[1]) * (d - run) / L];
    if (L > 1e-6 && run + L >= a && run <= b) { if (!out.length) out.push(at(Math.max(a, run))); out.push(at(Math.min(b, run + L))); }
    run += L;
  }
  return out;
}
/** 命中处的星芒（轰炸记号的剪影里也用）：k＝大小倍数。描边用深橙，不用线色——派系色描在小星芒上会把橙色压灰 */
export function burst(ctx: CanvasRenderingContext2D, [x, y]: Pt, k: number): void {
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const r = k * (i % 2 ? 2.8 : i % 4 ? 5.4 : 7.4), a = i * Math.PI / 8 + 0.2;
    if (i) ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a)); else ctx.moveTo(x + r * Math.cos(a), y + r * Math.sin(a));
  }
  ctx.closePath(); ctx.strokeStyle = PAPER; ctx.lineWidth = 2.6; ctx.stroke();
  ctx.fillStyle = FLASH; ctx.fill(); ctx.strokeStyle = FLASH_EDGE; ctx.lineWidth = 1; ctx.stroke();
}
const lengthOf = (p: Pt[]): number => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; };
/** 停着时星芒离目标点的距离（px）：目标多半是一支部队，记号画在线之上，星芒压在目标点上就被盖住了 */
const STAR_BACK = 13;
/** 线身（垫在部队之下，pts＝投影后的折线，射手在前）：停着＝实线加目标跟前的星芒；在放＝一道淡线，看得出谁在打谁 */
export function drawFireLine(ctx: CanvasRenderingContext2D, pts: Pt[], col: string, selected: boolean, playing: boolean): void {
  ctx.lineJoin = "round"; ctx.lineCap = "butt";
  if (selected) { trace(ctx, pts); ctx.strokeStyle = "rgba(202,164,90,.5)"; ctx.lineWidth = 11; ctx.stroke(); }
  if (playing) { const a0 = ctx.globalAlpha; ctx.globalAlpha = a0 * 0.4; trace(ctx, pts); ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.stroke(); ctx.globalAlpha = a0; return; }
  const total = lengthOf(pts), body = cut(pts, 0, total - Math.min(STAR_BACK, total * 0.3)), p = body.length > 1 ? body : pts;
  trace(ctx, p); ctx.strokeStyle = PAPER; ctx.lineWidth = 4.4; ctx.stroke(); ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.stroke();
  burst(ctx, p[p.length - 1], 1);
}
/** 飞着的弹药与命中的一炸（画在部队之上）：ms＝这一发的第几毫秒 */
export function drawFireShot(ctx: CanvasRenderingContext2D, pts: Pt[], col: string, ms: number): void {
  if (ms < 0 || ms >= SHOT_MS) return;
  const a0 = ctx.globalAlpha;
  ctx.lineJoin = "round"; ctx.lineCap = "butt";
  if (ms >= FLY_MS) {
    const p = (ms - FLY_MS) / BURST_MS;
    ctx.globalAlpha = a0 * (1 - p * p); burst(ctx, pts[pts.length - 1], 0.7 + 1.4 * (1 - (1 - p) ** 2)); ctx.globalAlpha = a0;
    return;
  }
  const total = lengthOf(pts), d = total * ms / FLY_MS, seg = cut(pts, Math.max(0, d - Math.min(44, total * 0.45)), d), h = seg[seg.length - 1] || pts[0];
  if (seg.length > 1) for (const [c, w, a] of [[PAPER, 5, 0.75], [col, 2.8, 1]] as [string, number, number][]) { ctx.globalAlpha = a0 * a; trace(ctx, seg); ctx.strokeStyle = c; ctx.lineWidth = w; ctx.stroke(); }
  ctx.globalAlpha = a0;
  ctx.beginPath(); ctx.arc(h[0], h[1], 3.6, 0, 7); ctx.strokeStyle = PAPER; ctx.lineWidth = 2.6; ctx.stroke(); ctx.fillStyle = FLASH; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.stroke();
}
/** 炸弹的外形：弹头朝 +y，原点在弹身正中，长约 13（停着时的记号剪影用） */
export function bombPath(c: CanvasRenderingContext2D): void {
  c.beginPath(); c.moveTo(0, 6.4); c.bezierCurveTo(2.4, 4.6, 3, 2.4, 2.8, 0); c.lineTo(1.3, -3.4); c.lineTo(3.2, -6.6); c.lineTo(-3.2, -6.6); c.lineTo(-1.3, -3.4); c.lineTo(-2.8, 0);
  c.bezierCurveTo(-3, 2.4, -2.4, 4.6, 0, 6.4); c.closePath();
}
/** 轰炸这一轮（画在部队之上）：ms＝第几毫秒，(x, y)＝锚点 */
export function drawRaid(ctx: CanvasRenderingContext2D, x: number, y: number, ms: number): void {
  const a0 = ctx.globalAlpha;
  ctx.lineJoin = "round";
  BLASTS.forEach(([dx, dy], i) => {
    const t = ms - i * NEXT_MS;
    if (t < 0 || t >= BURST_MS) return;
    const p = t / BURST_MS;
    ctx.globalAlpha = a0 * (1 - p * p);
    burst(ctx, [x + dx, y + dy], 0.9 + 1.5 * (1 - (1 - p) ** 2));
  });
  ctx.globalAlpha = a0;
}
