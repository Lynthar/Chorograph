/* 部队在屏上怎么摆：各支的位置（阵位条或标准框）、同处并成的一摞、同一上级并成的军级记号、
   同一上级挨着的阵位条圈成的一组。绘制与拾取共用这一份——点你看得见的那一个。 */
import { project, visibleWorldCopies, type Camera } from "../core/projection.ts";
import { footCornersLL, isCmd, unitFacingAt, unitFootKm, unitOrg, unitPos, unitStrengthAt, type UnitPos } from "../core/units.ts";
import { pointInPoly } from "../core/geometry.ts";
import type { Meta, Unit, World } from "../core/types.ts";

/** 足印够宽才改画阵位条：正面屏宽 ≤ 此值＝标准框 */
export const BAR_MIN_PX = 34;
/** 一摞的牌面（px） */
export const STACK_W = 36, STACK_H = 22;
/** 同阵营的标准框相距不到 STACK_R 并成一摞；同一上级的不到 ORG_R 并成军级记号；同一上级的阵位条外接盒间隔不到 GROUP_GAP 圈成一组 */
const STACK_R = 30, ORG_R = 64, GROUP_GAP = 40;
/** 军级记号的成员散到离记号这么远、且不少于三支才画轮廓 */
const HULL_FAR = 34;

export interface UnitSpot {
  u: Unit; p: UnitPos; x: number; y: number;
  /** 阵位条四角屏幕坐标（前左→前右→后右→后左）；null＝标准框态 */
  foot: [number, number][] | null;
}
/** 一摞：members 按兵力从大到小（点选轮换的次序）；org 非空＝军级记号，位置在成员的兵力加权中心 */
export interface UnitStack { members: UnitSpot[]; x: number; y: number; org: string; hull: [number, number][] | null }
export interface UnitGroup { members: UnitSpot[]; hull: [number, number][]; org: string }
export interface UnitLayout {
  /** 各自单画的：阵位条在真实位置，落单的标准框互相与一摞推开之后的位置 */
  singles: UnitSpot[];
  stacks: UnitStack[];
  groups: UnitGroup[];
  /** 圈进组里的部队 id */
  grouped: Set<string>;
  /** 选中的一摞成员：摞照旧，另在真实位置单画一个 */
  lifted: UnitSpot[];
}

/** 各在场部队的屏幕位（真实位置）。足印正面屏宽过 BAR_MIN_PX 的是阵位条，其余是标准框 */
export function unitSpots(cam: Camera, meta: Meta | undefined, world: World, T: number): UnitSpot[] {
  const spots: UnitSpot[] = [];
  for (const u of world.units || []) {
    const p = unitPos(u, T); if (!p) continue;
    const [x, y] = project(cam, p.lon, p.lat);
    const fk = unitFootKm(u);
    let foot: [number, number][] | null = null;
    if (fk) {
      const pts = footCornersLL(meta, p.lon, p.lat, fk.front, fk.depth, unitFacingAt(meta, u, T))
        .map(q => project(cam, q[0], q[1]) as [number, number]);
      if (Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) > BAR_MIN_PX) foot = pts;
    }
    spots.push({ u, p, x, y, foot });
  }
  return spots;
}

/** 选中的部队 id（点选的一支加框选的），没有＝null。叠加层与拾取都从这里拼：摆位随它变，两边拼得不一样＝画的和点的不是一回事 */
export function unitSelSet(selId: string | null | undefined, multiIds: readonly string[] | null | undefined): ReadonlySet<string> | null {
  const s = new Set<string>(multiIds || []);
  if (selId) s.add(selId);
  return s.size ? s : null;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }
export function footBox(foot: number[][]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of foot) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
  return { x0, y0, x1, y1 };
}
/** 记号的外接盒：阵位条取四角的，标准框 26×17 */
export const spotBox = (s: UnitSpot): Box => s.foot ? footBox(s.foot) : { x0: s.x - 13, y0: s.y - 8.5, x1: s.x + 13, y1: s.y + 8.5 };
/** 一摞的外接盒（牌面加右上露出的两层） */
export const stackBox = (k: UnitStack): Box => ({ x0: k.x - STACK_W / 2, y0: k.y - STACK_H / 2 - 6, x1: k.x + STACK_W / 2 + 6, y1: k.y + STACK_H / 2 });

function convexHull(pts: [number, number][]): [number, number][] {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
/** 凸包自形心往外推 d */
function inflate(h: [number, number][], d: number): [number, number][] {
  const cx = h.reduce((s, q) => s + q[0], 0) / h.length, cy = h.reduce((s, q) => s + q[1], 0) / h.length;
  return h.map(q => { const L = Math.hypot(q[0] - cx, q[1] - cy) || 1; return [q[0] + (q[0] - cx) / L * d, q[1] + (q[1] - cy) / L * d]; });
}
/** 按 near(i, j) 连通分簇，返回各簇的下标 */
function clusters(n: number, near: (i: number, j: number) => boolean): number[][] {
  const par = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => par[i] === i ? i : (par[i] = find(par[i]));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (near(i, j)) par[find(i)] = find(j);
  const by = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = find(i), a = by.get(r); if (a) a.push(i); else by.set(r, [i]); }
  return [...by.values()];
}
const sideKey = (u: Unit): string => u.faction || "";

/** 摆位。sel＝选中的部队 id：它们若在一摞里，另在真实位置单画（lifted），摞本身不变——选中不让牌面与标签跳动。
    指挥部不起摞，一摞至少两支不是指挥部的。 */
export function layoutUnits(cam: Camera, meta: Meta | undefined, world: World, T: number, sel?: ReadonlySet<string> | null): UnitLayout {
  const spots = unitSpots(cam, meta, world, T);
  const out: UnitLayout = { singles: [], stacks: [], groups: [], grouped: new Set(), lifted: [] };
  const n = new Map<UnitSpot, number>();
  for (const s of spots) n.set(s, +(unitStrengthAt(s.u, T) as number) || 0);
  const boxes = spots.filter(s => !s.foot).sort((a, b) => n.get(b)! - n.get(a)!);
  const used = new Set<UnitSpot>();
  const enough = (ms: UnitSpot[]): boolean => ms.filter(s => !isCmd(s.u)).length >= 2;
  const dist = (a: UnitSpot, b: UnitSpot): number => Math.hypot(a.x - b.x, a.y - b.y);
  /* 同一上级的先并成军级记号 */
  const byOrg = new Map<string, UnitSpot[]>();
  for (const s of boxes) {
    const org = unitOrg(s.u); if (!org) continue;
    const k = sideKey(s.u) + "|" + org, a = byOrg.get(k);
    if (a) a.push(s); else byOrg.set(k, [s]);
  }
  for (const ms of byOrg.values()) for (const idx of clusters(ms.length, (i, j) => dist(ms[i], ms[j]) < ORG_R)) {
    const mem = idx.map(i => ms[i]);
    if (!enough(mem)) continue;
    let sw = 0, sx = 0, sy = 0;
    for (const s of mem) { const w = Math.max(n.get(s)!, 1); sw += w; sx += s.x * w; sy += s.y * w; used.add(s); }
    const x = sx / sw, y = sy / sw, far = Math.max(...mem.map(s => Math.hypot(s.x - x, s.y - y)));
    out.stacks.push({ members: mem, x, y, org: unitOrg(mem[0].u),
      hull: far > HULL_FAR && mem.length >= 3 ? inflate(convexHull(mem.map(s => [s.x, s.y] as [number, number])), 13) : null });
  }
  /* 剩下的按距离并：兵力大的先当种子 */
  for (const seed of boxes) {
    if (used.has(seed) || isCmd(seed.u)) continue;
    const mem = boxes.filter(s => !used.has(s) && sideKey(s.u) === sideKey(seed.u) && dist(s, seed) < STACK_R);
    if (!enough(mem)) continue;
    mem.forEach(s => used.add(s));
    out.stacks.push({ members: mem, x: seed.x, y: seed.y, org: "", hull: null });
  }
  /* 落单的标准框与一摞压在一起就沿较浅的一轴推开 */
  const lone = boxes.filter(s => !used.has(s)).map(s => ({ ...s }));
  const mv: { o: { x: number; y: number }; w: number; h: number }[] = [...out.stacks.map(o => ({ o, w: STACK_W + 6, h: STACK_H + 8 })), ...lone.map(o => ({ o, w: 28, h: 19 }))];
  for (let it = 0; it < 8; it++) for (let i = 0; i < mv.length; i++) for (let j = i + 1; j < mv.length; j++) {
    const a = mv[i], b = mv[j];
    const ox = (a.w + b.w) / 2 + 2 - Math.abs(a.o.x - b.o.x), oy = (a.h + b.h) / 2 + 2 - Math.abs(a.o.y - b.o.y);
    if (ox <= 0 || oy <= 0) continue;
    if (ox < oy) { const d = ox / 2 * (a.o.x <= b.o.x ? -1 : 1); a.o.x += d; b.o.x -= d; }
    else { const d = oy / 2 * (a.o.y <= b.o.y ? -1 : 1); a.o.y += d; b.o.y -= d; }
  }
  const bars = spots.filter(s => s.foot);
  out.singles = [...bars, ...lone];
  if (sel && sel.size) for (const s of used) if (sel.has(s.u.id)) out.lifted.push(s);
  /* 同一上级、挨着的阵位条圈成一组 */
  const barOrg = new Map<string, UnitSpot[]>();
  for (const s of bars) {
    const org = unitOrg(s.u); if (!org) continue;
    const k = sideKey(s.u) + "|" + org, a = barOrg.get(k);
    if (a) a.push(s); else barOrg.set(k, [s]);
  }
  for (const ms of barOrg.values()) {
    const bs = ms.map(s => footBox(s.foot!));
    for (const idx of clusters(ms.length, (i, j) => Math.hypot(Math.max(0, bs[i].x0 - bs[j].x1, bs[j].x0 - bs[i].x1), Math.max(0, bs[i].y0 - bs[j].y1, bs[j].y0 - bs[i].y1)) < GROUP_GAP)) {
      if (idx.length < 2) continue;
      const mem = idx.map(i => ms[i]);
      out.groups.push({ members: mem, hull: inflate(convexHull(mem.flatMap(s => s.foot!)), 9), org: unitOrg(mem[0].u) });
      mem.forEach(s => out.grouped.add(s.u.id));
    }
  }
  return out;
}

/** 点到的部队。u＝这一下该选中谁；held＝光标下那一支自己的记号（按住可拖），只点在牌面上＝null；stack＝点在一摞上时它的成员 */
export interface UnitHit { u: Unit; held: Unit | null; stack: UnitSpot[] | null }

/** 拾取部队（x/y 为 CSS 像素，自带世界拷贝循环；摆位与绘制同一份）。
    阵位条＝落在四角围出的条内，距离折成与标准框同一量纲（条心 0 → 条边 12），点在条心胜过旁边框的边缘。
    一摞＝点牌面：选中的若在这一摞里，轮到它的下一支，否则取兵力最大的那支。 */
export function pickUnit(cam: Camera, meta: Meta | undefined, world: World, T: number, x: number, y: number, sel?: ReadonlySet<string> | null): UnitHit | null {
  let held: Unit | null = null, hd = Infinity, stack: UnitSpot[] | null = null, sd = Infinity;
  for (const shift of visibleWorldCopies(cam, meta)) {
    const lay = layoutUnits({ ...cam, lonShift: shift }, meta, world, T, sel);
    for (const sp of [...lay.singles, ...lay.lifted]) {
      let d: number;
      if (sp.foot) {
        if (!pointInPoly(x, y, sp.foot)) continue;
        const cx = (sp.foot[0][0] + sp.foot[2][0]) / 2, cy = (sp.foot[0][1] + sp.foot[2][1]) / 2;
        const half = Math.hypot(sp.foot[0][0] - cx, sp.foot[0][1] - cy) || 1;
        d = Math.min(12, Math.hypot(x - cx, y - cy) / half * 12);
      } else {
        d = Math.max(Math.abs(x - sp.x) / 1.5, Math.abs(y - sp.y));
        if (d >= 12) continue;
      }
      if (d < hd) { hd = d; held = sp.u; }
    }
    for (const k of lay.stacks) {
      const d = Math.max(Math.abs(x - k.x) / (STACK_W / 2 + 2), Math.abs(y - k.y) / (STACK_H / 2 + 2)) * 12;
      if (d < 12 && d < sd) { sd = d; stack = k.members; }
    }
  }
  if (!stack) return held ? { u: held, held, stack: null } : null;
  const mine = !!held && stack.some(s => s.u === held);
  if (held && !mine && hd <= sd) return { u: held, held, stack: null };
  const i = sel ? stack.findIndex(s => sel.has(s.u.id)) : -1;
  return { u: stack[(i + 1) % stack.length].u, held: mine ? held : null, stack };
}
