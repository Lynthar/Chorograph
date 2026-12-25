/* 部队在屏上怎么摆：各支的记号（方块 / 圆 / 三角）与前沿线、同处并成的一摞、同一上级并成的军级记号、
   同一上级挨着的前沿线圈成的一组。绘制与拾取共用这一份——点你看得见的那一个。 */
import { minDppFor, project, visibleWorldCopies, type Camera } from "../core/projection.ts";
import { footCornersLL, isCmd, unitFacingAt, unitFactionAt, unitFootKmAt, unitOrgAt, unitPos, unitShape, unitWeightAt, type UnitPos } from "../core/units.ts";
import { pointInPoly } from "../core/geometry.ts";
import type { MarkShape, Meta, Unit, World } from "../core/types.ts";

/** 足印够宽才另画前沿线：正面屏宽 ≤ 此值＝只有记号 */
export const BAR_MIN_PX = 34;
/** 自动时记号的半径（px）：放大到这张图的底取 MARK_R（直径 12），每缩远一倍收 MARK_STEP，收到 MARK_MIN（直径 9）为止——
    只为缩远了还看得见，不往大里放 */
export const MARK_R = 6, MARK_MIN = 4.5, MARK_STEP = .5;
/** 这一帧记号的半径。meta.markPx 有＝手动定值；缺键＝自动，按当前缩放相对这张图放大到底的那一档算（不随视口大小变） */
export function markRadius(cam: Camera, meta: Meta | undefined): number {
  const px = +((meta || {}).markPx as number);
  if (px > 0) return px / 2;
  const floor = minDppFor(meta, NaN), k = cam.degPerPx > 0 && floor > 0 ? Math.log2(cam.degPerPx / floor) : 0;
  return Math.max(MARK_MIN, Math.min(MARK_R, MARK_R - MARK_STEP * k));
}
/** 一摞的牌面比单支的记号大两成 */
const STACK_K = 1.2;
/** 以记号半径为单位：同阵营的记号相距不到 STACK_D 并成一摞；同一上级的不到 ORG_D 并成军级记号 */
const STACK_D = 3, ORG_D = 6.4;
/** 同一上级的前沿线外接盒间隔不到 GROUP_GAP 圈成一组 */
const GROUP_GAP = 40;
/** 军级记号的成员散到离记号这么远、且不少于三支才画轮廓 */
const HULL_FAR = 34;

export interface UnitSpot {
  u: Unit; p: UnitPos; x: number; y: number;
  /** 前沿线的四角屏幕坐标（前左→前右→后右→后左）；null＝不画前沿线 */
  foot: [number, number][] | null;
  /** 记号的半径（px） */
  r: number;
  /** 记号沿自己的前沿线挪了多少（前缘向量的倍数，让开别的记号）；没挪＝不带 */
  sl?: number;
}
/** 一摞：members 按份量（core/units.unitWeightAt）从大到小（点选轮换的次序）；org 非空＝军级记号，位置在成员按份量加权的中心 */
export interface UnitStack { members: UnitSpot[]; x: number; y: number; org: string; hull: [number, number][] | null; /** 牌面的半径 */ r: number }
export interface UnitGroup { members: UnitSpot[]; hull: [number, number][]; org: string }
export interface UnitLayout {
  /** 各自单画的：有前沿线的在真实位置，落单的记号互相与一摞推开之后的位置 */
  singles: UnitSpot[];
  stacks: UnitStack[];
  groups: UnitGroup[];
  /** 圈进组里的部队 id */
  grouped: Set<string>;
  /** 选中的一摞成员：摞照旧，另在真实位置单画一个 */
  lifted: UnitSpot[];
}

/** 各在场部队的屏幕位（真实位置）。足印正面屏宽过 BAR_MIN_PX 的另带前沿线（朝向无从可取按正北摆） */
export function unitSpots(cam: Camera, meta: Meta | undefined, world: World, T: number): UnitSpot[] {
  const spots: UnitSpot[] = [], r = markRadius(cam, meta);
  for (const u of world.units || []) {
    const p = unitPos(meta, u, T); if (!p) continue;
    const [x, y] = project(cam, p.lon, p.lat);
    const fk = unitFootKmAt(u, T);
    let foot: [number, number][] | null = null;
    if (fk) {
      const pts = footCornersLL(meta, p.lon, p.lat, fk.front, fk.depth, unitFacingAt(meta, u, T) ?? 0)
        .map(q => project(cam, q[0], q[1]) as [number, number]);
      if (Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) > BAR_MIN_PX) foot = pts;
    }
    spots.push({ u, p, x, y, foot, r });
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
/* ── 记号的几何（绘制、摆位、拾取同读） ── */

/** 圆的半径比方块的半边略大，三种形状看着一般大 */
export const CI_K = 1.1;
/** 记号的轮廓点：以记号中心为原点、朝上为前；圆＝null */
export function markPoly(shape: MarkShape, r: number): [number, number][] | null {
  if (shape === "sq") return [[-r, -r], [r, -r], [r, r], [-r, r]];
  if (shape === "tri") return [[0, -r * 1.14], [r * 1.24, r * .94], [-r * 1.24, r * .94]];
  return null;
}
/** 记号怎么转（弧度，画布上顺时针，0＝朝上）：有前沿线的让三角的一个角、方块的一条边正对着线，其余不转 */
export function markTurn(s: UnitSpot): number {
  if (!s.foot) return 0;
  const f = s.foot, fx = f[0][0] - f[3][0], fy = f[0][1] - f[3][1];
  return fx || fy ? Math.atan2(fx, -fy) : 0;
}
/** 记号中心到它朝前那一头的距离 */
export function markFwd(s: UnitSpot): number {
  const p = markPoly(unitShape(s.u), s.r);
  return p ? Math.max(...p.map(q => -q[1])) : s.r * CI_K;
}
/** 记号离前沿线留的缝（px） */
export const MARK_GAP = 2;
/** 记号画在哪：有前沿线的贴在线中点的后侧（两军接战时前沿线挨着，骑在线上的两个记号会叠在一起），其余在部队位置 */
export function markAt(s: UnitSpot): [number, number] {
  if (!s.foot) return [s.x, s.y];
  const f = s.foot, sl = s.sl || 0, fx = (f[0][0] + f[1][0]) / 2 + (f[1][0] - f[0][0]) * sl, fy = (f[0][1] + f[1][1]) / 2 + (f[1][1] - f[0][1]) * sl;
  const dx = f[3][0] - f[0][0], dy = f[3][1] - f[0][1], L = Math.hypot(dx, dy) || 1, k = (markFwd(s) + MARK_GAP) / L;
  return [fx + dx * k, fy + dy * k];
}
/** 记号的外接盒（外扩 2 px）：转过的按转后的轮廓取 */
export function spotBox(s: UnitSpot): Box {
  const [x, y] = markAt(s), p = s.foot ? markPoly(unitShape(s.u), s.r) : null;
  if (!p) { const r = s.r + 2; return { x0: x - r, y0: y - r, x1: x + r, y1: y + r }; }
  const a = markTurn(s), c = Math.cos(a), n = Math.sin(a);
  let hx = 0, hy = 0;
  for (const [u, v] of p) { hx = Math.max(hx, Math.abs(u * c - v * n)); hy = Math.max(hy, Math.abs(u * n + v * c)); }
  hx = Math.max(hx, s.r) + 2; hy = Math.max(hy, s.r) + 2;
  return { x0: x - hx, y0: y - hy, x1: x + hx, y1: y + hy };
}
/** 一摞右上露出的两层各错开多少 */
export const stackStep = (k: UnitStack): number => k.r / 4;
/** 一摞的外接盒（牌面加右上露出的两层） */
export const stackBox = (k: UnitStack): Box => { const r = k.r + 1, o = 2 * stackStep(k); return { x0: k.x - r, y0: k.y - r - o, x1: k.x + r + o, y1: k.y + r }; };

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
const sideKey = (u: Unit, T: number): string => unitFactionAt(u, T);

/** 摆位。sel＝选中的部队 id：它们若在一摞里，另在真实位置单画（lifted），摞本身不变——选中不让牌面与标签跳动。
    指挥部不起摞，一摞至少两支不是指挥部的。 */
export function layoutUnits(cam: Camera, meta: Meta | undefined, world: World, T: number, sel?: ReadonlySet<string> | null): UnitLayout {
  const spots = unitSpots(cam, meta, world, T), R = markRadius(cam, meta);
  const out: UnitLayout = { singles: [], stacks: [], groups: [], grouped: new Set(), lifted: [] };
  const n = new Map<UnitSpot, number>();
  for (const s of spots) n.set(s, unitWeightAt(s.u, T));
  const boxes = spots.filter(s => !s.foot).sort((a, b) => n.get(b)! - n.get(a)!);
  const used = new Set<UnitSpot>();
  const enough = (ms: UnitSpot[]): boolean => ms.filter(s => !isCmd(s.u)).length >= 2;
  const dist = (a: UnitSpot, b: UnitSpot): number => Math.hypot(a.x - b.x, a.y - b.y);
  /* 同一上级的先并成军级记号 */
  const byOrg = new Map<string, UnitSpot[]>();
  for (const s of boxes) {
    const org = unitOrgAt(s.u, T); if (!org) continue;
    const k = sideKey(s.u, T) + "|" + org, a = byOrg.get(k);
    if (a) a.push(s); else byOrg.set(k, [s]);
  }
  for (const ms of byOrg.values()) for (const idx of clusters(ms.length, (i, j) => dist(ms[i], ms[j]) < ORG_D * R)) {
    const mem = idx.map(i => ms[i]);
    if (!enough(mem)) continue;
    let sw = 0, sx = 0, sy = 0;
    for (const s of mem) { const w = Math.max(n.get(s)!, 1); sw += w; sx += s.x * w; sy += s.y * w; used.add(s); }
    const x = sx / sw, y = sy / sw, far = Math.max(...mem.map(s => Math.hypot(s.x - x, s.y - y)));
    out.stacks.push({ members: mem, x, y, org: unitOrgAt(mem[0].u, T), r: R * STACK_K,
      hull: far > HULL_FAR && mem.length >= 3 ? inflate(convexHull(mem.map(s => [s.x, s.y] as [number, number])), 13) : null });
  }
  /* 剩下的按距离并：兵力大的先当种子 */
  for (const seed of boxes) {
    if (used.has(seed) || isCmd(seed.u)) continue;
    const mem = boxes.filter(s => !used.has(s) && sideKey(s.u, T) === sideKey(seed.u, T) && dist(s, seed) < STACK_D * R);
    if (!enough(mem)) continue;
    mem.forEach(s => used.add(s));
    out.stacks.push({ members: mem, x: seed.x, y: seed.y, org: "", hull: null, r: R * STACK_K });
  }
  /* 落单的记号与一摞压在一起就沿较浅的一轴推开 */
  const lone = boxes.filter(s => !used.has(s)).map(s => ({ ...s }));
  const mv: { o: { x: number; y: number }; w: number; h: number }[] = [...out.stacks.map(o => ({ o, w: 2.5 * o.r + 2, h: 2.5 * o.r + 4 })), ...lone.map(o => ({ o, w: 2 * o.r + 4, h: 2 * o.r + 4 }))];
  for (let it = 0; it < 8; it++) for (let i = 0; i < mv.length; i++) for (let j = i + 1; j < mv.length; j++) {
    const a = mv[i], b = mv[j];
    const ox = (a.w + b.w) / 2 + 2 - Math.abs(a.o.x - b.o.x), oy = (a.h + b.h) / 2 + 2 - Math.abs(a.o.y - b.o.y);
    if (ox <= 0 || oy <= 0) continue;
    if (ox < oy) { const d = ox / 2 * (a.o.x <= b.o.x ? -1 : 1); a.o.x += d; b.o.x -= d; }
    else { const d = oy / 2 * (a.o.y <= b.o.y ? -1 : 1); a.o.y += d; b.o.y -= d; }
  }
  const bars = spots.filter(s => s.foot);
  out.singles = [...bars, ...lone];
  /* 有前沿线的：记号压着别的记号时沿自己的线往两头挪（兵力大的先占），不出线头；挪不开就留在中点 */
  const taken: Box[] = [...out.stacks.map(stackBox), ...lone.map(spotBox)];
  const hit = (b: Box): boolean => taken.some(q => b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0);
  for (const s of bars.slice().sort((a, b) => n.get(b)! - n.get(a)!)) {
    const f = s.foot!, L = Math.hypot(f[1][0] - f[0][0], f[1][1] - f[0][1]) || 1, room = Math.max(0, L / 2 - s.r - 2) / L;
    const k = [0, -.5, .5, -1, 1].map(t => t * room).find(q => { s.sl = q; return !hit(spotBox(s)); });
    s.sl = k || undefined;
    taken.push(spotBox(s));
  }
  if (sel && sel.size) for (const s of used) if (sel.has(s.u.id)) out.lifted.push(s);
  /* 同一上级、挨着的前沿线圈成一组 */
  const barOrg = new Map<string, UnitSpot[]>();
  for (const s of bars) {
    const org = unitOrgAt(s.u, T); if (!org) continue;
    const k = sideKey(s.u, T) + "|" + org, a = barOrg.get(k);
    if (a) a.push(s); else barOrg.set(k, [s]);
  }
  for (const ms of barOrg.values()) {
    const bs = ms.map(s => footBox(s.foot!));
    for (const idx of clusters(ms.length, (i, j) => Math.hypot(Math.max(0, bs[i].x0 - bs[j].x1, bs[j].x0 - bs[i].x1), Math.max(0, bs[i].y0 - bs[j].y1, bs[j].y0 - bs[i].y1)) < GROUP_GAP)) {
      if (idx.length < 2) continue;
      const mem = idx.map(i => ms[i]);
      out.groups.push({ members: mem, hull: inflate(convexHull(mem.flatMap(s => s.foot!)), 9), org: unitOrgAt(mem[0].u, T) });
      mem.forEach(s => out.grouped.add(s.u.id));
    }
  }
  return out;
}

/** 点到的部队。u＝这一下该选中谁；held＝光标下那一支自己的记号（按住可拖），只点在牌面上＝null；stack＝点在一摞上时它的成员 */
export interface UnitHit { u: Unit; held: Unit | null; stack: UnitSpot[] | null }

/** 拾取部队（x/y 为 CSS 像素，自带世界拷贝循环；摆位与绘制同一份）。
    记号＝落在记号外扩 2 px 的方盒里（太小的记号按 8 px 判），距离 0–7；有前沿线的另认四角围出的阵位，距离 7–12——
    点在记号上胜过旁边阵位的边缘。一摞＝点牌面：选中的若在这一摞里，轮到它的下一支，否则取兵力最大的那支。 */
export function pickUnit(cam: Camera, meta: Meta | undefined, world: World, T: number, x: number, y: number, sel?: ReadonlySet<string> | null): UnitHit | null {
  let held: Unit | null = null, hd = Infinity, stack: UnitSpot[] | null = null, sd = Infinity;
  for (const shift of visibleWorldCopies(cam, meta)) {
    const lay = layoutUnits({ ...cam, lonShift: shift }, meta, world, T, sel);
    for (const sp of [...lay.singles, ...lay.lifted]) {
      let d: number;
      const [mx, my] = markAt(sp), b = spotBox(sp), md = Math.max(Math.abs(x - mx), Math.abs(y - my)), reach = Math.max(8, (b.x1 - b.x0) / 2, (b.y1 - b.y0) / 2);
      if (md < reach) d = md / reach * 7;
      else if (sp.foot && pointInPoly(x, y, sp.foot)) {
        const cx = (sp.foot[0][0] + sp.foot[2][0]) / 2, cy = (sp.foot[0][1] + sp.foot[2][1]) / 2;
        const half = Math.hypot(sp.foot[0][0] - cx, sp.foot[0][1] - cy) || 1;
        d = Math.min(12, 7 + Math.hypot(x - cx, y - cy) / half * 5);
      } else continue;
      if (d < hd) { hd = d; held = sp.u; }
    }
    for (const k of lay.stacks) {
      const d = Math.max(Math.abs(x - k.x), Math.abs(y - k.y)) / (k.r + 3) * 12;
      if (d < 12 && d < sd) { sd = d; stack = k.members; }
    }
  }
  if (!stack) return held ? { u: held, held, stack: null } : null;
  const mine = !!held && stack.some(s => s.u === held);
  if (held && !mine && hd <= sd) return { u: held, held, stack: null };
  const i = sel ? stack.findIndex(s => sel.has(s.u.id)) : -1;
  return { u: stack[(i + 1) % stack.length].u, held: mine ? held : null, stack };
}
