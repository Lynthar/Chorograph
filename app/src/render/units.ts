/* 部队渲染：记号（方块 / 圆 / 三角：填充＝兵力或装备，深浅＝士气）、阵位的前沿线、一摞与军级记号、朝向箭头、状态小图标、
   选中部队的全程路线、火力/视野/雷达圈与各手柄。日戳 T 即 yearNow。各绘制函数按单相机工作——由 overlay 的世界拷贝循环逐拷贝调用；
   摆位与拾取在 unitlayout，标签在 unitlabels。 */
import { project, projectSeq, visibleWorldCopies, type Camera } from "../core/projection.ts";
import { kmPerDeg, lonCos } from "../core/geo.ts";
import { isCmd, isModern, arcDegOf, nodeVisionKm, rangeDirect, unitArrowAt, unitFacingAt, unitFillAt, unitFactionAt, unitFireDirect, unitFireKmAt, unitForce, unitLegAt, unitMainAt, unitMoraleAt, unitPos, radarKmOf, unitRadarKmAt, unitsFillAt, unitsForce, unitShape, unitStateAt, unitVisionKmAt, unitWeightAt, type Leg } from "../core/units.ts";
import { maskCoverage, maskOutline, type Coverage } from "./maskraster.ts";
import { unionOutline, type Reach } from "./ringunion.ts";
import { segInView, simplifyLine, type Pt } from "../core/geometry.ts";
import { UNIT_STATUS } from "../core/constants.ts";
import { flamePath } from "./notemarks.ts";
import { activeAt, ownerAt } from "../core/time.ts";
import { hexA, hexRGB, tget } from "../core/util.ts";
import type { LabelField } from "./labels.ts";
import { darkOf, placeUnitLabels, type UnitLabel } from "./unitlabels.ts";
import { CI_K, MARK_GAP, footBox, layoutUnits, markAt, markFwd, markPoly, markTurn, spotBox, stackBox, stackStep, type Box, type UnitLayout, type UnitSpot, type UnitStack } from "./unitlayout.ts";
import { detectedBy, type VisMask, type VisMasks } from "../core/viewshed.ts";
import type { SightRes } from "../worker/routeProto.ts";
import type { MarkShape, Meta, Unit, World } from "../core/types.ts";

/** 部队色：自己设的优先，否则当刻所属派系的颜色（缺省暗红） */
function boxColor(world: World, u: Unit, T: number): string {
  if (typeof u.color === "string" && hexRGB(u.color)) return u.color;
  const fid = unitFactionAt(u, T), f = fid ? world.factions.find(x => x.id === fid) : null;
  return (f && f.color) || "#a03030";
}
/** 衬在线底下的纸色边 */
const PAPER_EDGE = "rgba(251,247,234,.85)";
/** 记号里没填到的部分 */
const PAPER = [251, 247, 234], PAPER_FILL = "rgba(251,247,234,.95)";
/** 短名：去掉全角括号里的注 */
const shortName = (u: Unit): string => { const n = u.名称 || "部队"; return n.replace(/（[^）]*）/g, "") || n; };

/* ── 兵力与士气怎么读成画法 ── */

/** 颜色的浓度：士气 100 最深、0 约两成，没填按最深 */
function moraleK(u: Unit, T: number): number {
  const m = unitMoraleAt(u, T);
  return m == null ? 1 : .2 + .8 * Math.min(100, Math.max(0, m)) / 100;
}
/** col 按浓度 k 调进纸色 */
function tint(col: string, k: number): string {
  const q = hexRGB(col) || [160, 48, 48];
  return `rgb(${q.map((v, i) => Math.round(PAPER[i] + (v - PAPER[i]) * k)).join(",")})`;
}

/* ── 状态：读法只经 core/units.unitStateAt（航点上写的优先；没写而正在走的算行进） ── */

/** 有小图标的状态（行进 / 防御 / 交战 / 溃退 / 起火）；旧档的对峙没有图标，写在标签的状态词上 */
const iconOf = (st: string | null | undefined): { 名: string; color: string } | null => { const sd = tget(UNIT_STATUS, st); return sd && !sd.old ? sd : null; };

/* ── 记号 ── */

/** 记号的路径（以记号中心为原点，调用方先平移、转好）；grow＝往外扩几像素 */
function markPath(ctx: CanvasRenderingContext2D, shape: MarkShape, r: number, grow = 0): void {
  ctx.beginPath();
  const p = markPoly(shape, r);
  if (!p) { ctx.arc(0, 0, r * CI_K + grow, 0, 7); return; }
  const cy = shape === "tri" ? r * .247 : 0, k = 1 + grow / (shape === "tri" ? r * .7 : r);
  p.forEach((q, i) => { const X = q[0] * k, Y = cy + (q[1] - cy) * k; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
  ctx.closePath();
}
/** 记号的前沿与后沿（以中心为原点，朝上为前） */
const markSpan = (shape: MarkShape, r: number): [number, number] =>
  shape === "sq" ? [-r, r] : shape === "ci" ? [-r * CI_K, r * CI_K] : [-r * 1.14, r * .94];
/** 自记号中心沿 d 到轮廓的距离（不转的记号） */
function markExt(shape: MarkShape, r: number, d: [number, number]): number {
  const p = markPoly(shape, r);
  if (!p) return r * CI_K;
  let best = r;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], ex = b[0] - a[0], ey = b[1] - a[1], den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = (a[0] * ey - a[1] * ex) / den, k = (a[0] * d[1] - a[1] * d[0]) / den;
    if (t > 0 && k >= 0 && k <= 1) best = t;
  }
  return best;
}

/** turn＝转角（弧度，`unitlayout.markTurn`）；缺省不转 */
export interface MarkLook { shape: MarkShape; col: string; fill: number; k: number; st: string | null; sel: boolean; cmd?: boolean; turn?: number }
/** 一个记号：纸色底，自后往前（不转的就是自下往上）填到 fill，颜色浓度 k；外框压深的部队色。溃退＝虚线外框，交战＝外面一圈红框，指挥部中间一个白点 */
export function drawMark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, m: MarkLook): void {
  const dark = darkOf(m.col), [top, bot] = markSpan(m.shape, r), lv = bot - (bot - top) * m.fill, w = (bot - top) * .75;
  ctx.save();
  ctx.translate(x, y); if (m.turn) ctx.rotate(m.turn);
  if (m.sel) { ctx.shadowColor = "#d4b24a"; ctx.shadowBlur = 10; }
  markPath(ctx, m.shape, r); ctx.fillStyle = PAPER_FILL; ctx.fill();
  ctx.shadowBlur = 0;
  ctx.save(); ctx.clip();
  ctx.fillStyle = tint(m.col, m.k); ctx.fillRect(-w, lv, 2 * w, bot - lv + 1);
  if (m.fill > .02 && m.fill < .98) { ctx.strokeStyle = dark; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(-w, lv); ctx.lineTo(w, lv); ctx.stroke(); }
  ctx.restore();
  markPath(ctx, m.shape, r); ctx.lineJoin = "round"; ctx.strokeStyle = dark; ctx.lineWidth = m.st === "rout" ? 1.9 : 1.6;
  if (m.st === "rout") ctx.setLineDash([3.5, 2.6]);
  ctx.stroke(); ctx.setLineDash([]);
  if (m.st === "battle") { markPath(ctx, m.shape, r, Math.max(2.2, r * .32)); ctx.strokeStyle = hexA(UNIT_STATUS.battle.color, .9); ctx.lineWidth = 1.4; ctx.stroke(); }
  if (m.cmd) {
    ctx.beginPath(); ctx.arc(0, m.shape === "tri" ? r * .2 : 0, r * .36, 0, 7);
    ctx.fillStyle = "#ffffff"; ctx.fill(); ctx.strokeStyle = dark; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.restore();
}

/** 阵位的前沿线。战列（frontEdge）：前缘一道粗线、两端各折回一小段表示翼，纵深不画；溃退＝虚线，交战＝前缘外侧一道红线。
    现代图的防区是地段不是战列，画轮廓：三成填色（再乘记号同一个浓度 k）加描边，溃退虚边，交战外扩一圈红线。pts＝前左→前右→后右→后左 */
export function drawBarBody(ctx: CanvasRenderingContext2D, pts: [number, number][], col: string, st: string | null | undefined, selMe: boolean, frontEdge: boolean, k: number): void {
  const [a, b, c, d] = pts, rout = st === "rout", cx = (a[0] + c[0]) / 2, cy = (a[1] + c[1]) / 2;
  const red = hexA(UNIT_STATUS.battle.color, .9);
  ctx.save(); ctx.lineJoin = "round"; ctx.lineCap = "butt";
  if (selMe) { ctx.shadowColor = "#d4b24a"; ctx.shadowBlur = 10; }
  if (!frontEdge) {
    const trace = (grow: number): void => {
      ctx.beginPath();
      pts.forEach((q, i) => { const dx = q[0] - cx, dy = q[1] - cy, L = Math.hypot(dx, dy) || 1, x = q[0] + dx / L * grow, y = q[1] + dy / L * grow; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath();
    };
    trace(0); ctx.fillStyle = rout ? "rgba(246,243,234,.5)" : hexA(col, .3 * k); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = col; if (rout) ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
    ctx.shadowBlur = 0;
    if (st === "battle") { trace(3); ctx.lineWidth = 1.3; ctx.strokeStyle = red; ctx.stroke(); }
    ctx.restore();
    return;
  }
  const wing = (p: number[], q: number[]): [number, number] => { const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, t = Math.min(1, 9 / L); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
  const wa = wing(a, d), wb = wing(b, c);
  const front = (): void => { ctx.beginPath(); ctx.moveTo(wa[0], wa[1]); ctx.lineTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(wb[0], wb[1]); ctx.stroke(); };
  ctx.strokeStyle = PAPER_EDGE; ctx.lineWidth = 5.6; front();
  ctx.strokeStyle = col; ctx.lineWidth = 3.4; if (rout) ctx.setLineDash([6, 4]); front(); ctx.setLineDash([]);
  ctx.shadowBlur = 0;
  if (st === "battle") {
    const fx = (a[0] + b[0]) / 2 - cx, fy = (a[1] + b[1]) / 2 - cy, L = Math.hypot(fx, fy) || 1, ox = fx / L * 4.6, oy = fy / L * 4.6;
    ctx.strokeStyle = red; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.moveTo(a[0] + ox, a[1] + oy); ctx.lineTo(b[0] + ox, b[1] + oy); ctx.stroke();
  }
  ctx.restore();
}

/** 一摞里份量最大的那支不是指挥部的成员 */
const leadOf = (k: UnitStack): UnitSpot => k.members.find(s => !isCmd(s.u)) || k.members[0];
/** 一摞整体的状态：全员溃退＝溃退，有人交战＝交战，否则过半的那一种 */
function stackState(body: UnitSpot[], T: number): string | null {
  const sts = body.map(s => unitStateAt(s.u, T));
  if (sts.every(q => q === "rout")) return "rout";
  if (sts.includes("battle")) return "battle";
  const cnt = new Map<string, number>(); let best: string | null = null, n = 0;
  for (const q of sts) if (q) cnt.set(q, (cnt.get(q) || 0) + 1);
  for (const [q, v] of cnt) if (v > n) { best = q; n = v; }
  return best && n * 2 >= sts.length ? best : null;
}
/** 一摞：牌面是兵力最大那支的形状，右上露出两层，右下写 ×N（N 不计指挥部）。填充与浓度都按各支的份量加权 */
function drawStack(ctx: CanvasRenderingContext2D, k: UnitStack, col: string, T: number, st: string | null): void {
  const { x, y, r } = k, step = stackStep(k), body = k.members.filter(s => !isCmd(s.u)), shape = unitShape(leadOf(k).u), dark = darkOf(col);
  let kw = 0, w = 0;
  for (const s of body) { const wt = Math.max(unitWeightAt(s.u, T), 1); kw += moraleK(s.u, T) * wt; w += wt; }
  const mk = w > 0 ? kw / w : 1;
  ctx.save();
  for (const o of [2 * step, step]) {
    ctx.save(); ctx.translate(x + o, y - o);
    markPath(ctx, shape, r); ctx.fillStyle = tint(col, mk * .7); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
  drawMark(ctx, x, y, r, { shape, col, fill: unitsFillAt(body.map(s => s.u), T), k: mk, st, sel: false });
  ctx.save();
  ctx.font = "bold 11px system-ui,sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.92)"; ctx.strokeText(`×${body.length}`, x + r + 3, y + r - 2);
  ctx.fillStyle = dark; ctx.fillText(`×${body.length}`, x + r + 3, y + r - 2);
  ctx.restore();
}
/** 轮廓：军级记号的成员散得开时、同一上级的阵位圈成一组时，垫一圈淡色虚线 */
function drawHull(ctx: CanvasRenderingContext2D, hull: [number, number][], col: string): void {
  ctx.save();
  ctx.beginPath(); hull.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.closePath();
  ctx.fillStyle = hexA(col, .08); ctx.fill();
  ctx.lineJoin = "round"; ctx.lineWidth = 1.4; ctx.strokeStyle = hexA(col, .7); ctx.setLineDash([6, 4]); ctx.stroke();
  ctx.restore();
}

/** 折线（投影后按拷贝重投影）：透明度/线宽/虚线可配 */
function strokeSeq(ctx: CanvasRenderingContext2D, cam: Camera, pts: { lon: number; lat: number }[],
  color: string, w: number, alpha: number, dash?: number[]): void {
  const pp = projectSeq(cam, pts); if (pp.length < 2) return;
  ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = w;
  ctx.setLineDash(dash || []); ctx.lineJoin = "round";
  ctx.beginPath(); pp.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
  ctx.restore();
}

/** 强行军的黄：图上那一段与面板里那一条同色（取状态表里的琥珀，别另立一个黄） */
export const FORCED_COLOR = UNIT_STATUS.standoff.color;

/** 选中部队的全程路线，一律细虚线：走过的深、还没走的淡，每个走过的航点一个小点；超速的腿标红加 ⚠，要强行军的标黄（legs 为外部预算缓存，不在帧内算路） */
function drawTrail(ctx: CanvasRenderingContext2D, cam: Camera, col: string, u: Unit, T: number,
  p: { lon: number; lat: number }, legs: Leg[] | undefined): void {
  const tr = u.track || []; if (tr.length < 2) return;
  const dark = darkOf(col);
  const past = tr.filter(q => q.t <= T).map(q => ({ lon: q.lon, lat: q.lat }));
  past.push({ lon: p.lon, lat: p.lat });
  if (past.length > 1) { strokeSeq(ctx, cam, past, "#fbf7ea", 3, .7); strokeSeq(ctx, cam, past, dark, 1.4, .9, [5, 3.5]); }
  const fut = [{ lon: p.lon, lat: p.lat }, ...tr.filter(q => q.t > T).map(q => ({ lon: q.lon, lat: q.lat }))];
  if (fut.length > 1) strokeSeq(ctx, cam, fut, dark, 1.2, .45, [2, 4]);
  tr.forEach(q => {
    if (q.t > T) return;
    const [x, y] = project(cam, q.lon, q.lat);
    ctx.save(); ctx.beginPath(); ctx.arc(x, y, 1.8, 0, 7); ctx.fillStyle = dark; ctx.fill(); ctx.restore();
  });
  if (legs) legs.forEach(L => {
    if ("pace" in L && L.pace === "forced") {   // 黄线贴着山地的土色看不见，先垫一道纸色
      strokeSeq(ctx, cam, [L.a, L.b], "#fbf7ea", 4.4, .8); strokeSeq(ctx, cam, [L.a, L.b], FORCED_COLOR, 2.2, .95, [5, 3.5]);
      return;
    }
    if (L.ok) return;
    const a = project(cam, L.a.lon, L.a.lat), b = project(cam, L.b.lon, L.b.lat);
    ctx.save(); ctx.strokeStyle = "#c0392b"; ctx.lineWidth = 2.2; ctx.setLineDash([5, 3.5]); ctx.globalAlpha = .9;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.font = "bold 12px system-ui,sans-serif"; ctx.fillStyle = "#c0392b"; ctx.textAlign = "center";
    ctx.fillText("⚠", (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 4);
    ctx.restore();
  });
}

/* ── 朝向箭头 ── */

/** 一倍的箭头：长是记号半径的 ARROW_LEN 倍，杆宽是 ARROW_W 倍（不细过 ARROW_W_MIN） */
const ARROW_LEN = 1.8, ARROW_W = .22, ARROW_W_MIN = 1.5;
export interface FaceArrow {
  x0: number; y0: number; x1: number; y1: number; d: [number, number]; w: number;
  /** 记号半径 ÷ 10：箭头头部的尺寸跟着它 */ k: number;
  /** 记号中心、杆起点离它多远、一倍箭头多长（拖箭头尖改长短按它们折算） */ mx: number; my: number; ext: number; len1: number;
}
/** 一支部队的朝向箭头（绘制与拾取同源）：自记号边外 3 px 起沿朝向。指挥部只在走的时候有；朝向无从可取的没有，force 时按正北给 */
export function spotArrow(cam: Camera, meta: Meta | undefined, s: UnitSpot, T: number, force = false): FaceArrow | null {
  const u = s.u;
  if (isCmd(u) && !unitLegAt(u, T) && !force) return null;
  let d: [number, number];
  if (s.foot) {
    const fx = (s.foot[0][0] + s.foot[1][0]) / 2 - (s.foot[0][0] + s.foot[2][0]) / 2, fy = (s.foot[0][1] + s.foot[1][1]) / 2 - (s.foot[0][1] + s.foot[2][1]) / 2, L = Math.hypot(fx, fy) || 1;
    d = [fx / L, fy / L];
  } else {
    const deg = unitFacingAt(meta, u, T);
    if (deg == null && !force) return null;
    const a = (deg || 0) * Math.PI / 180, e = 1e-4, o = project(cam, s.p.lon, s.p.lat), q = project(cam, s.p.lon + Math.sin(a) * e / lonCos(meta, s.p.lat), s.p.lat + Math.cos(a) * e);
    const L = Math.hypot(q[0] - o[0], q[1] - o[1]) || 1;
    d = [(q[0] - o[0]) / L, (q[1] - o[1]) / L];
  }
  /* 有前沿线的自线外 3 px 起（记号贴在线后），其余自记号边外 3 px 起 */
  const [mx, my] = markAt(s), r = s.r, sc = unitArrowAt(u, T), ext = (s.foot ? markFwd(s) + MARK_GAP : markExt(unitShape(u), r, d)) + Math.max(2, r * .3), len1 = ARROW_LEN * r, len = len1 * sc.L;
  return { x0: mx + d[0] * ext, y0: my + d[1] * ext, x1: mx + d[0] * (ext + len), y1: my + d[1] * (ext + len), d, w: Math.max(ARROW_W_MIN, ARROW_W * r) * sc.W, k: r / 10, mx, my, ext, len1 };
}
/** 画朝向箭头。行进、交战与没有状态的＝实杆实头；防御＝杆头一道横挡；溃退＝虚杆白头。handle＝箭头尖外再画一个拖动用的小圆 */
function drawFaceArrow(ctx: CanvasRenderingContext2D, a: FaceArrow, col: string, st: string | null, f?: LabelField, handle = false): void {
  const { x0, y0, x1, y1, d, w, k } = a, nx = -d[1], ny = d[0];
  if (f) f.claim({ x: Math.min(x0, x1) - 5, y: Math.min(y0, y1) - 5, w: Math.abs(x1 - x0) + 10, h: Math.abs(y1 - y0) + 10 });
  ctx.save(); ctx.lineCap = "butt"; ctx.lineJoin = "round";
  const edge = "rgba(255,255,255,.92)";
  if (st === "hold") {
    const bl = Math.max(6.5 * k, w * 2.6);
    const shaft = (): void => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
    const bar = (): void => { ctx.beginPath(); ctx.moveTo(x1 + nx * bl, y1 + ny * bl); ctx.lineTo(x1 - nx * bl, y1 - ny * bl); ctx.stroke(); };
    ctx.strokeStyle = edge; ctx.lineWidth = w + 2.6; shaft(); ctx.lineWidth = w + 3.4; bar();
    ctx.strokeStyle = col; ctx.lineWidth = w; shaft(); ctx.lineWidth = w + .8; bar();
  } else {
    const hl = Math.max(8 * k, w * 3.3), hw = Math.max(4.6 * k, w * 2), bx = x1 - d[0] * hl, by = y1 - d[1] * hl;
    const shaft = (): void => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(bx, by); ctx.stroke(); };
    const head = (): void => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(bx + nx * hw, by + ny * hw); ctx.lineTo(bx - nx * hw, by - ny * hw); ctx.closePath(); };
    ctx.strokeStyle = edge; ctx.lineWidth = w + 2.6; shaft(); ctx.stroke(); ctx.lineWidth = 2.6; head(); ctx.stroke();
    ctx.strokeStyle = col; ctx.lineWidth = w; if (st === "rout") ctx.setLineDash([4, 3]); shaft(); ctx.setLineDash([]);
    head();
    if (st === "rout") { ctx.fillStyle = "#f6f3ea"; ctx.fill(); ctx.lineWidth = 1.5; ctx.stroke(); } else { ctx.fillStyle = col; ctx.fill(); }
  }
  if (handle) {
    ctx.beginPath(); ctx.arc(x1 + d[0] * FACE_HANDLE_PX, y1 + d[1] * FACE_HANDLE_PX, 4, 0, 7);
    ctx.fillStyle = "#fbf7ea"; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
  }
  ctx.restore();
}
/** 拖动手柄在箭头尖外多远（px） */
export const FACE_HANDLE_PX = 6;
/** 朝向手柄只在战术图出：战略图的动向列表没有朝向与箭头两格，拖出来的值清不掉 */
const faceHandleOn = (meta: Meta | undefined): boolean => (meta || {}).mapKind === "tactical";
/** 朝向手柄的屏幕位（绘制与拾取同源） */
export const facingHandlePx = (a: FaceArrow): [number, number] => [a.x1 + a.d[0] * FACE_HANDLE_PX, a.y1 + a.d[1] * FACE_HANDLE_PX];

/* ── 状态小图标 ── */

/** 图标圆片的半径：记号半径的八成，钳在 4.2–7.5 px */
const iconR = (r: number): number => Math.min(7.5, Math.max(4.2, r * .8));
/** 状态小图标：白底圆片、状态色描边，里面行进＝双折线、防御＝盾、交战＝交叉刀、溃退＝白旗、起火＝火苗。R＝圆片半径 */
export function drawStateIcon(ctx: CanvasRenderingContext2D, x: number, y: number, st: string, R: number): void {
  const sd = iconOf(st); if (!sd) return;
  const c = sd.color, k = R / 7.5;
  ctx.save(); ctx.translate(x, y); ctx.scale(k, k); ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.arc(0, 0, 7.5, 0, 7); ctx.fillStyle = "rgba(255,255,255,.96)"; ctx.fill(); ctx.strokeStyle = c; ctx.lineWidth = 1.3 / k; ctx.stroke();
  ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = Math.max(1.5, 1.2 / k);
  if (st === "march") {
    for (const o of [-2.9, 1]) { ctx.beginPath(); ctx.moveTo(o - 1.3, -3.2); ctx.lineTo(o + 1.9, 0); ctx.lineTo(o - 1.3, 3.2); ctx.stroke(); }
  } else if (st === "hold") {
    ctx.beginPath(); ctx.moveTo(-3.5, -3.8); ctx.lineTo(3.5, -3.8); ctx.lineTo(3.5, .2);
    ctx.quadraticCurveTo(3.3, 3.3, 0, 4.6); ctx.quadraticCurveTo(-3.3, 3.3, -3.5, .2); ctx.closePath(); ctx.fill();
  } else if (st === "battle") {
    for (const q of [1, -1]) {
      ctx.beginPath(); ctx.moveTo(-3.7 * q, 3.7); ctx.lineTo(3.7 * q, -3.7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-3.4 * q, .9); ctx.lineTo(-.9 * q, 3.4); ctx.stroke();
    }
  } else if (st === "burn") {
    ctx.scale(.66, .66); flamePath(ctx); ctx.fill();
  } else {
    ctx.beginPath(); ctx.moveTo(-2.9, -4.2); ctx.lineTo(-2.9, 4.4); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2.9, -4.2); ctx.lineTo(4, -2.5); ctx.lineTo(-2.9, -.3); ctx.closePath();
    ctx.fillStyle = "#ffffff"; ctx.fill(); ctx.lineWidth = Math.max(1.2, 1 / k); ctx.stroke();
  }
  ctx.restore();
}
/** 图标摆在记号的哪个角：四个角里离箭头方向最远的那个；一摞的右上露着两层，不摆那里 */
function iconAt(x: number, y: number, r: number, d: [number, number] | null, stack: boolean): [number, number] {
  let best: [number, number] = [-1, -1], bv = Infinity;
  for (const c of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [number, number][]) {
    if (stack && c[0] === 1 && c[1] === -1) continue;
    const v = d ? c[0] * d[0] + c[1] * d[1] : 0;
    if (v < bv - 1e-6) { bv = v; best = c; }
  }
  return [x + best[0] * (r + iconR(r) * .33), y + best[1] * (r + iconR(r) * .33)];
}

export interface UnitDrawOpts {
  handleUnit?: string | null;      // 编辑态选中部队 id → 它的朝向箭头尖外画拖动手柄（调用方已并编辑态门）
  labels?: boolean;                 // 地名标签层（部队名·兵力或装备）
  sel?: ReadonlySet<string> | null; // 选中与框选的部队 id（泥金光晕、全程路线、标签必出）；与摆位、拾取用的是同一个集合
  legs?: Map<string, Leg[]>;        // 可达性预算（外壳缓存；缺省=不标超速）
  labelField?: LabelField;          // 帧内标签避让场（与地名/标注共用）；缺省=不避让
  detect?: Map<string, SightRes[]>; // 飞行部队被他派看见（外壳算好）：看见的画探测圈
}

/** 垫在作战线与地名之下的一趟：军与组的轮廓、阵位的前沿线——字在上，线不挡字 */
export function drawUnitUnder(ctx: CanvasRenderingContext2D, _cam: Camera, meta: Meta | undefined, world: World, T: number, lay: UnitLayout, opts: UnitDrawOpts = {}): void {
  const isSel = (u: Unit): boolean => !!opts.sel && opts.sel.has(u.id);
  for (const g of lay.groups) drawHull(ctx, g.hull, boxColor(world, g.members[0].u, T));
  for (const k of lay.stacks) if (k.hull) drawHull(ctx, k.hull, boxColor(world, k.members[0].u, T));
  for (const s of lay.singles) if (s.foot) drawBarBody(ctx, s.foot, boxColor(world, s.u, T), unitStateAt(s.u, T), isSel(s.u), !isModern(meta), moraleK(s.u, T));
}

/** 前沿线沿线切成小段各占一块：斜着的长线整块外接盒占位会吃掉一大片空地。离视口 400 px 开外的不占——标签没有那么长 */
function claimEdge(f: LabelField, cam: Camera, a: number[], b: number[]): void {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 22)), t = segInView(a, b, cam, 400);
  if (t) for (let i = Math.floor(t[0] * n); i < Math.ceil(t[1] * n); i++) {
    const x0 = a[0] + (b[0] - a[0]) * i / n, y0 = a[1] + (b[1] - a[1]) * i / n, x1 = a[0] + (b[0] - a[0]) * (i + 1) / n, y1 = a[1] + (b[1] - a[1]) * (i + 1) / n;
    f.claim({ x: Math.min(x0, x1) - 3, y: Math.min(y0, y1) - 3, w: Math.abs(x1 - x0) + 6, h: Math.abs(y1 - y0) + 6 });
  }
}

/** 画部队的记号与标签（单相机；overlay 拷贝循环内、地名之后调）。记号压在地点之上，标签让地名：
    记号、朝向箭头与状态图标先占位，标签随后按份量大小依次放，放不下不画（选中的必出）。
    状态画在记号的外框、箭头的样式与记号角上的小图标上；旧档的对峙没有图标，写在标签的状态词上。 */
export function drawUnits(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, world: World, T: number, lay: UnitLayout, opts: UnitDrawOpts = {}): void {
  const f = opts.labelField, isSel = (u: Unit): boolean => !!opts.sel && opts.sel.has(u.id);
  const claim = (b: Box): void => { if (f) f.claim({ x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 }); };
  const tail = (...ts: string[]): string => { const t = ts.filter(Boolean).join(" · "); return t && " " + t; };
  /** 标签上的状态词：只给没有图标的旧状态 */
  const chipOf = (st: string | null | undefined): { t: string; c: string } | null => { const sd = tget(UNIT_STATUS, st); return sd && sd.old ? { t: sd.名, c: sd.color } : null; };
  const icon = (x: number, y: number, r: number, d: [number, number] | null, st: string | null, stack: boolean): void => {
    if (!iconOf(st)) return;
    const [ix, iy] = iconAt(x, y, r, d, stack), R = iconR(r);
    drawStateIcon(ctx, ix, iy, st!, R); claim({ x0: ix - R, y0: iy - R, x1: ix + R, y1: iy + R });
  };
  const halo = (u: Unit, x: number, y: number, foot: [number, number][] | null): void => {
    const seen = opts.detect ? detectedBy(opts.detect.get(u.id)) : [];
    if (seen.length) drawDetectHalo(ctx, x, y, foot, observerColor(world, T, seen.find(r => r.ring === "radar") || seen[0]), seen.some(r => r.ring === "radar"));
  };
  /** 一摞与组的标签：名字加合计；带装备的字长，放不下时只写名字 */
  const sumLabel = (名: string, ss: UnitSpot[]): Pick<UnitLabel, "text" | "short"> => { const { men, gear } = unitsForce(ss.map(s => s.u), T); return { text: 名 + tail(men, gear), ...(gear ? { short: 名 } : {}) }; };
  const labels: UnitLabel[] = [];
  /** 一支单画的部队：记号、朝向箭头、状态图标、探测圈，连同它的标签请求 */
  const one = (s: UnitSpot, lifted: boolean): void => {
    const u = s.u, selMe = isSel(u), st = unitStateAt(u, T), col = boxColor(world, u, T), [mx, my] = markAt(s), r = s.r;
    if (selMe && !lifted) drawTrail(ctx, cam, col, u, T, s.p, opts.legs && opts.legs.get(u.id));
    if (s.foot && f) claimEdge(f, cam, s.foot[0], s.foot[1]);
    const handle = u.id === opts.handleUnit && faceHandleOn(meta), a = spotArrow(cam, meta, s, T, handle);
    if (a) drawFaceArrow(ctx, a, col, st, f, handle);
    drawMark(ctx, mx, my, r, { shape: unitShape(u), col, fill: unitFillAt(u, T), k: moraleK(u, T), st, sel: selMe, cmd: isCmd(u), turn: markTurn(s) });
    claim(spotBox(s));
    icon(mx, my, r, a ? a.d : null, st, false);
    halo(u, mx, my, s.foot);
    const { men, gear } = unitForce(u, T, selMe), byGear = !!unitMainAt(u, T)?.gear;
    /* 单支只写为主的那个数，选中的两样都写；圈进组里的由组的标签写合计 */
    const nums = selMe ? byGear ? tail(gear, men) : tail(men, gear) : lay.grouped.has(u.id) ? "" : tail(byGear ? gear : men);
    labels.push({ text: shortName(u) + nums, chip: chipOf(st), col, pri: isCmd(u) ? 4e8 : unitWeightAt(u, T) || 4000, box: spotBox(s), force: selMe });
  };
  for (const s of lay.lifted) drawTrail(ctx, cam, boxColor(world, s.u, T), s.u, T, s.p, opts.legs && opts.legs.get(s.u.id));
  for (const s of lay.singles) one(s, false);
  for (const k of lay.stacks) {
    const lead = leadOf(k), col = boxColor(world, lead.u, T), body = k.members.filter(s => !isCmd(s.u)), bx = stackBox(k), st = stackState(body, T);
    /* 一摞的箭头取兵力最大那支的，只在它在走或设过朝向时画：静止的一摞按上一段方向画，会被读成整摞在动 */
    const la = unitLegAt(lead.u, T) || isFinite(+((lead.u.track || [])[lead.p.i] || {}).facing!) ? spotArrow(cam, meta, { ...lead, x: k.x, y: k.y, foot: null, r: k.r, sl: undefined }, T) : null;
    if (la) drawFaceArrow(ctx, la, col, st, f);
    drawStack(ctx, k, col, T, st); claim(bx);
    icon(k.x, k.y, k.r, la ? la.d : null, st, true);
    const seen = k.members.find(s => opts.detect && detectedBy(opts.detect.get(s.u.id)).length);
    if (seen) halo(seen.u, k.x, k.y, [[bx.x0, bx.y0], [bx.x1, bx.y0], [bx.x1, bx.y1], [bx.x0, bx.y1]]);
    labels.push({ ...sumLabel(k.org || `${shortName(body[0].u)} 等 ${body.length} 支`, k.members), chip: chipOf(st), col, pri: 5e8 + k.members.reduce((a, s) => a + unitWeightAt(s.u, T), 0), bold: !!k.org, far: true, box: bx });
  }
  for (const s of lay.lifted) one(s, true);
  if (!opts.labels) return;
  for (const g of lay.groups) labels.push({ ...sumLabel(g.org, g.members), chip: null, col: boxColor(world, g.members[0].u, T), pri: 1e9, box: footBox(g.hull), bold: true, far: true });
  placeUnitLabels(ctx, f, labels);
}

/** 观察者（部队或地点）的派系色：探测圈用看见它的那一方的颜色 */
function observerColor(world: World, T: number, r: SightRes): string {
  if (r.owner === "unit") { const u = (world.units || []).find(q => q.id === r.id); return u ? boxColor(world, u, T) : "#888"; }
  const n = world.nodes.find(q => q.id === r.id), fid = n ? ownerAt(n, T) : null;
  return (fid && world.factions.find(f => f.id === fid)?.color) || "#8a6a2a";
}
/** 探测圈：部队框（或阵位条外接盒）外一圈椭圆，虚线式样同看见它的圈（雷达点划、视野点线），色＝看见它的那一方 */
function drawDetectHalo(ctx: CanvasRenderingContext2D, x: number, y: number, foot: [number, number][] | null | undefined, col: string, radar: boolean): void {
  let cx = x, cy = y, hw = 13, hh = 8.5;
  if (foot) {
    const xs = foot.map(q => q[0]), ys = foot.map(q => q[1]);
    cx = (Math.min(...xs) + Math.max(...xs)) / 2; cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    hw = (Math.max(...xs) - Math.min(...xs)) / 2; hh = (Math.max(...ys) - Math.min(...ys)) / 2;
  }
  ctx.save();
  ctx.strokeStyle = hexA(col, .9); ctx.lineWidth = 1.6; ctx.setLineDash(RING_DASH[radar ? "radar" : "vision"]);
  ctx.beginPath(); ctx.ellipse(cx, cy, hw + 7, hh + 7, 0, 0, 7); ctx.stroke();
  ctx.restore();
}

/** 框选拾取：记号画在屏幕矩形内的部队 id，框到一摞或军级记号的牌面＝它的成员都算。摆位与绘制、点选同一份（sel 同 pickUnit）
    ——按真实位置判，框住一个军的记号只选中其中几支，接着整组拖就把它拆开 */
export function unitsInBox(cam: Camera, meta: Meta | undefined, world: World, T: number,
  x0: number, y0: number, x1: number, y1: number, sel?: ReadonlySet<string> | null): string[] {
  const xs = Math.min(x0, x1), xe = Math.max(x0, x1), ys = Math.min(y0, y1), ye = Math.max(y0, y1);
  const ids = new Set<string>();
  for (const shift of visibleWorldCopies(cam, meta)) {
    const lay = layoutUnits({ ...cam, lonShift: shift }, meta, world, T, sel);
    const inBox = (x: number, y: number): boolean => x >= xs && x <= xe && y >= ys && y <= ye;
    for (const s of [...lay.singles, ...lay.lifted]) if (inBox(...markAt(s))) ids.add(s.u.id);
    for (const k of lay.stacks) if (inBox(k.x, k.y)) for (const s of k.members) ids.add(s.u.id);
  }
  return [...ids];
}

/** 某圈在屏幕上的中心与半轴（km→像素，纬向/经向各自换算——与旧 drawRanges 逐式一致） */
function ringPx(cam: Camera, meta: Meta | undefined, lon: number, lat: number, km: number): [number, number, number, number] {
  const dLat = 1 / kmPerDeg(meta);            // 1km 对应的纬度跨度
  const cosn = lonCos(meta, lat);
  const [cx, cy] = project(cam, lon, lat);
  const rx = Math.abs(project(cam, lon + km * dLat / cosn, lat)[0] - cx);
  const ry = Math.abs(cy - project(cam, lon, lat + km * dLat)[1]);
  return [cx, cy, rx, ry];
}

/** 圈半径拖动手柄（编辑态·选中对象）：火力圈=右侧小方块、视野圈=左侧 */
function drawHandle(ctx: CanvasRenderingContext2D, x: number, y: number, col: string): void {
  ctx.save();
  ctx.fillStyle = "#fbf7ea"; ctx.strokeStyle = col; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.rect(x - 3.5, y - 3.5, 7, 7); ctx.fill(); ctx.stroke();
  ctx.restore();
}

export interface RangesOpts {
  fire?: boolean;                  // 火力射程圈（ranges 层；缺省开——兼容旧调用）
  vision?: boolean;                // 视野圈（vision 层）
  radar?: boolean;                 // 雷达覆盖圈（radar 层 × 现代图；调用方已并门）
  handleUnit?: string | null;      // 编辑态选中部队 id → 其圈上画拖动手柄
  handleNode?: string | null;      // 编辑态选中地点 id → 其火力圈与视野圈画手柄
  masks?: VisMasks;                // 视线掩膜：有掩膜的圈只填可达的格（圈线仍画名义半径）
  focus?: ReadonlySet<string>;     // 选中的部队 id：有则它们的可达区域斜纹加粗描边、其余只留描边（多队相邻靠点选分辨）
  focusNodes?: ReadonlySet<string>; // 选中的带火力圈的地点 id：同 focus（两者任一非空即进焦点态）
}

/* 掩膜的屏幕栅格（位图 + 可达区域的轮廓环），按 (掩膜, 缩放档, 派系色) 缓存：缩放档＝每格像素数取半倍频程阶梯，
   连续缩放不逐帧重建；≥1 一档＝逐格。派系色烙进位图、覆盖率进 alpha，透明度画时给。 */
interface MaskRaster { key: number; col: string; w: number; h: number; cv: Coverage; img: HTMLCanvasElement; rings: Pt[][]; thin: Map<number, Pt[][]>; paths: Map<Pt[][], Path2D> }
const RASTER = new WeakMap<VisMask, MaskRaster>();
const scaleKey = (s: number): number => s >= 1 ? 1 : Math.pow(2, Math.round(Math.log2(s) * 2) / 2);
function maskRaster(mask: VisMask, col: string, s: number): MaskRaster | null {
  const key = scaleKey(s), hit = RASTER.get(mask);
  if (hit && hit.key === key && hit.col === col) return hit;
  if (typeof document === "undefined") return null;
  const cv = maskCoverage(mask, key), rgb = hexRGB(col) || [136, 136, 136];
  const img = document.createElement("canvas");
  img.width = cv.w; img.height = cv.h;
  const g = img.getContext("2d");
  if (!g) return null;
  const id = g.createImageData(cv.w, cv.h), px = id.data;
  for (let i = 0; i < cv.cov.length; i++) {
    const o = i * 4;
    px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = Math.round(255 * cv.cov[i]);
  }
  g.putImageData(id, 0, 0);
  const rings = maskOutline(cv).map(p => { const q: Pt[] = []; for (let i = 0; i < p.length; i += 2) q.push([p[i], p[i + 1]]); return q; });
  const r: MaskRaster = { key, col, w: cv.w, h: cv.h, cv, img, rings, thin: new Map(), paths: new Map() };
  RASTER.set(mask, r);
  return r;
}
/* 轮廓按屏幕像素抽稀（容差 OUTLINE_TOL_PX，亚像素＝看不出）：顶点少了逐帧描边才跟手。逐格档（一格 ≥1 像素）的位图
   在屏上放大倍数不定，路径按放大倍数的半倍频程分档各存一份，容差折回位图像素。 */
const OUTLINE_TOL_PX = 0.5;
function outlineRings(ras: MaskRaster, pxPer: number): Pt[][] {
  const k = pxPer > 1 ? Math.pow(2, Math.round(Math.log2(pxPer) * 2) / 2) : 1;
  let q = ras.thin.get(k);
  if (!q) ras.thin.set(k, q = ras.rings.map(ring => simplifyLine(ring, OUTLINE_TOL_PX / k)));
  return q;
}
function outlinePath(ras: MaskRaster, pxPer: number): Path2D {
  const rings = outlineRings(ras, pxPer);
  let path = ras.paths.get(rings);
  if (path) return path;
  path = new Path2D();
  for (const q of rings) {
    path.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < q.length - 1; i++) path.lineTo(q[i][0], q[i][1]);
    path.closePath();
  }
  ras.paths.set(rings, path);
  return path;
}

/* 斜纹（焦点态）：屏幕空间 7 px 一道、1.3 px 粗，纹向按焦点序轮换（多选时分得开）；经掩膜位图
   source-in 只落在可达处。图案按 (色, 纹向) 缓存；临时画布一张复用，按视口相交部分与 DPR 建。 */
const HATCH_DEG = [45, 135, 0, 90], HATCH_PX = 7;
const PATTERNS = new Map<string, CanvasPattern>();
let hatchTmp: HTMLCanvasElement | null = null;
function hatchPattern(col: string, deg: number): CanvasPattern | null {
  const k = col + "@" + deg, hit = PATTERNS.get(k);
  if (hit) return hit;
  const p = document.createElement("canvas");
  p.width = HATCH_PX; p.height = HATCH_PX;
  const g = p.getContext("2d");
  if (!g) return null;
  g.strokeStyle = col; g.lineWidth = 1.3; g.lineCap = "square";
  g.translate(HATCH_PX / 2, HATCH_PX / 2); g.rotate(deg * Math.PI / 180); g.translate(-HATCH_PX / 2, -HATCH_PX / 2);
  g.beginPath();
  for (const o of [-HATCH_PX, 0, HATCH_PX]) { g.moveTo(-HATCH_PX, o + HATCH_PX / 2); g.lineTo(2 * HATCH_PX, o + HATCH_PX / 2); }
  g.stroke();
  const pat = g.createPattern(p, "repeat");
  if (pat) PATTERNS.set(k, pat);
  return pat;
}
function drawHatch(ctx: CanvasRenderingContext2D, ras: MaskRaster, x0: number, y0: number, x1: number, y1: number,
  smooth: boolean, col: string, deg: number, alpha: number): void {
  const pat = hatchPattern(col, deg);
  if (!pat) return;
  const k = ctx.getTransform().a || 1;
  const X0 = Math.max(0, x0), Y0 = Math.max(0, y0), X1 = Math.min(ctx.canvas.width / k, x1), Y1 = Math.min(ctx.canvas.height / k, y1);
  if (!(X1 > X0 && Y1 > Y0)) return;
  const t = hatchTmp || (hatchTmp = document.createElement("canvas"));
  t.width = Math.ceil((X1 - X0) * k); t.height = Math.ceil((Y1 - Y0) * k);   // 赋尺寸即清空
  const g = t.getContext("2d");
  if (!g) return;
  g.setTransform(k, 0, 0, k, -X0 * k, -Y0 * k);
  g.imageSmoothingEnabled = smooth;
  g.drawImage(ras.img, x0, y0, x1 - x0, y1 - y0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = pat;
  g.fillRect(X0, Y0, X1 - X0, Y1 - Y0);
  ctx.save(); ctx.globalAlpha = alpha; ctx.drawImage(t, X0, Y0, X1 - X0, Y1 - Y0); ctx.restore();
}

export type RingKind = "fire" | "vision" | "radar";
/* 透明度：掩膜填按覆盖率再乘 FILL；整圆兜底（演算中/失败/飞行）DISC 更淡；等值线描边 LINE。圈线虚线式样按圈种区分。 */
const FILL: Record<RingKind, number> = { fire: .30, vision: .18, radar: .15 };
const DISC: Record<RingKind, number> = { fire: .18, vision: .07, radar: .06 };
const LINE: Record<RingKind, number> = { fire: .95, vision: .75, radar: .6 };
export const RING_DASH: Record<RingKind, number[]> = { fire: [5, 4], vision: [2, 3.5], radar: [6, 3, 1.5, 3] };

/** 火力/视野/雷达圈：有掩膜的圈按可达区域画——按面积平均的填色（格比像素小时不丢格）+ 覆盖率 0.5 等值线
    描边（裁进名义圆内 2 px：圆周本身不描，它就是虚线圈）；虚线圈＝名义半径。掩膜未到/失败/飞行部队＝整圆淡填。
    焦点态（选中部队或带火力圈的地点）**只作用于火力圈**：可达区域斜纹加粗描边、标签带可达读数，其余的火力圈只留描边；视野与雷达圈不铺斜纹（圈大得多，铺纹会盖住地形）。
    部队的火力圈与视野圈缺省只留描边、不填不标，选中才填色带标签；地点的圈没有焦点时照常填。
    部队按当日位置——火力=单值 range（旧多圈回退首条）、视野=vision，两者同机制；地点＝ranges 多圈各按自己的射击方式，另有视野与雷达。
    标签火力在圈上、视野在圈下、雷达在圈右（相邻不打架）；雷达圈最大故垫最底。
    编辑态选中对象的圈带拖动手柄（火力=圈右、视野=圈左），配合外壳 pickRangeHandle 拖动调半径。 */
export function drawRanges(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, world: World, T: number, opts: RangesOpts = {}): void {
  const fire = opts.fire !== false, vision = !!opts.vision, radar = !!opts.radar;
  const focus = opts.focus, focusNodes = opts.focusNodes, anyFocus = !!(focus || focusNodes);
  /** role：null＝无焦点态；true＝焦点；false＝陪衬 */
  const fillRing = (lon: number, lat: number, km: number, col: string, kind: RingKind, label: string, handle: boolean,
    mask?: VisMask, role: boolean | null = null, hatchDeg = 0): void => {
    const [cx, cy, rx, ry] = ringPx(cam, meta, lon, lat, km);
    if (rx < 3 && ry < 3) return;
    ctx.save();
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, 7);
    let ras: MaskRaster | null = null, x0 = 0, y0 = 0, x1 = 0, y1 = 0, smooth = false;
    if (mask) {
      [x0, y0] = project(cam, mask.bb.lonMin, mask.bb.latMax); [x1, y1] = project(cam, mask.bb.lonMax, mask.bb.latMin);
      const s = Math.min((x1 - x0) / mask.cols, (y1 - y0) / mask.rows);
      smooth = s < 1;
      ras = maskRaster(mask, col, s);
    }
    if (ras) {
      if (role !== false) {
        ctx.save(); ctx.clip();
        ctx.globalAlpha = role ? FILL[kind] * .4 : FILL[kind]; ctx.imageSmoothingEnabled = smooth;
        ctx.drawImage(ras.img, x0, y0, x1 - x0, y1 - y0);
        ctx.globalAlpha = 1;
        if (role) drawHatch(ctx, ras, x0, y0, x1, y1, smooth, col, hatchDeg, .75);
        ctx.restore();
      }
      const p = new Path2D();
      p.addPath(outlinePath(ras, (x1 - x0) / ras.w), new DOMMatrix([(x1 - x0) / ras.w, 0, 0, (y1 - y0) / ras.h, x0, y0]));
      ctx.save();
      ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(1, rx - 2), Math.max(1, ry - 2), 0, 0, 7); ctx.clip();
      ctx.lineJoin = "bevel";   // 环都闭合、无线帽；圆角连接逐帧描边贵一截，细线上看不出差别
      ctx.lineWidth = role ? 1.6 : role === false ? 1 : kind === "fire" ? 1.3 : 1.1;
      ctx.strokeStyle = hexA(col, role ? 1 : role === false ? LINE[kind] * .6 : LINE[kind]);
      ctx.stroke(p);
      ctx.restore();
    } else if (role !== false) { ctx.fillStyle = hexA(col, DISC[kind]); ctx.fill(); }
    ctx.lineWidth = role ? 1.2 : 1; ctx.strokeStyle = hexA(col, role ? .6 : role === false ? .35 : .45); ctx.setLineDash(RING_DASH[kind]);
    ctx.stroke(); ctx.setLineDash([]);
    if (role !== false) {   // 陪衬部队不标半径：焦点标签更长，同半径相邻的圈会撞在同一行上
      ctx.font = "10px system-ui,sans-serif"; ctx.textAlign = "center"; ctx.fillStyle = hexA(col, kind === "fire" ? .85 : .7);
      if (kind === "fire") ctx.fillText(label, cx, cy - ry - 3);
      else if (kind === "vision") ctx.fillText(label, cx, cy + ry + 11);
      else { ctx.textAlign = "left"; ctx.fillText(label, cx + rx + 4, cy + 3); }
    }
    if (handle) drawHandle(ctx, kind === "fire" ? cx + rx : cx - rx, cy, col);
    ctx.restore();
  };
  const pctOf = (m: VisMask): string => m.nIn > 0 ? ` ${Math.round(100 * m.nVis / m.nIn)}%` : "";
  /** 焦点态才带读数 */
  const readout = (role: boolean | null, m: VisMask | undefined, 名: string): string => role && m ? ` · ${名}${pctOf(m)}` : "";
  const fireHow = (direct: boolean, arc: number): string => direct ? "直射 · 视线可达" : `曲射 ${arc}° · 弹道可达`;
  /* 没选中的部队：同一种圈、同一个颜色的并成一条外轮廓（挨着的十几支炮队各描各的圈＝叠成一团，读不出这一方打得到哪）；要看哪一支的，点它 */
  const crowd: Record<RingKind, Map<string, Reach[]>> = { fire: new Map(), vision: new Map(), radar: new Map() };
  const join = (kind: RingKind, col: string, lon: number, lat: number, km: number, mask: VisMask | undefined): void => {
    const [cx, cy, rx, ry] = ringPx(cam, meta, lon, lat, km), g = crowd[kind].get(col) || [];
    if ((rx < 3 && ry < 3) || cx + rx < 0 || cy + ry < 0 || cx - rx > cam.w || cy - ry > cam.h) return;
    const [x0, y0] = mask ? project(cam, mask.bb.lonMin, mask.bb.latMax) : [0, 0], [x1, y1] = mask ? project(cam, mask.bb.lonMax, mask.bb.latMin) : [0, 0];
    const ras = mask && maskRaster(mask, col, Math.min((x1 - x0) / mask.cols, (y1 - y0) / mask.rows));
    g.push({ cx, cy, rx, ry, mask: ras ? { cv: ras.cv, rings: outlineRings(ras, (x1 - x0) / ras.w), box: [x0, y0, x1, y1] } : undefined });
    crowd[kind].set(col, g);
  };
  let nFocus = 0;
  /* 斜纹只给**火力圈**（2026-09-10 用户拍板）：视野与雷达圈大得多（雷达 30 km），铺上斜纹既盖住地形又与火力圈抢眼。
     没选中的不填不标，并成一方一条轮廓（crowd）：几十支部队的圈全画出来，图面就只剩圈。 */
  (world.units || []).forEach(u => {
    const p = unitPos(meta, u, T); if (!p) return;
    const fk = unitFireKmAt(u, T), vk = unitVisionKmAt(u, T), rk = unitRadarKmAt(u, T);
    if (!((fire && fk > 0) || (vision && vk > 0) || (radar && rk > 0))) return;
    const col = boxColor(world, u, T), withHandle = u.id === opts.handleUnit, mk = opts.masks && opts.masks.unit.get(u.id);
    const role = !!(focus && focus.has(u.id)), deg = role ? HATCH_DEG[nFocus++ % HATCH_DEG.length] : 0;
    if (radar && rk > 0) fillRing(p.lon, p.lat, rk, col, "radar", `雷达 ${rk}km`, false, mk && mk.radar);
    if (fire && fk > 0 && !role) join("fire", col, p.lon, p.lat, fk, mk && mk.fire && mk.fire[0]);
    else if (fire && fk > 0) {
      const m = mk && mk.fire && mk.fire[0];
      fillRing(p.lon, p.lat, fk, col, "fire", `火力 ${fk}km${readout(role, m, fireHow(unitFireDirect(u), arcDegOf(u)))}`, withHandle, m, role, deg);
    }
    if (vision && vk > 0 && !role) join("vision", col, p.lon, p.lat, vk, mk && mk.vision);
    else if (vision && vk > 0) fillRing(p.lon, p.lat, vk, col, "vision", `视野 ${vk}km`, withHandle, mk && mk.vision, null);
  });
  ctx.save(); ctx.lineJoin = ctx.lineCap = "round";
  for (const kind of ["vision", "fire"] as const) for (const [col, g] of crowd[kind]) {
    ctx.beginPath();
    for (const p of unionOutline(g, cam.w, cam.h)) p.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.setLineDash(kind === "fire" ? [] : RING_DASH[kind]);
    ctx.lineWidth = 6; ctx.strokeStyle = hexA(col, LINE[kind] * .22); ctx.stroke();   // 两侧一道同色淡带：与单线的道路分得开
    ctx.lineWidth = 1.4; ctx.strokeStyle = hexA(col, LINE[kind] * .85); ctx.stroke();
  }
  ctx.restore();
  world.nodes.forEach(n => {
    const rs = n.ranges || [], vk = nodeVisionKm(n), rk = radarKmOf(n);
    if (!((fire && rs.length) || (vision && vk > 0) || (radar && rk > 0)) || !activeAt(n, T)) return;
    const fid = ownerAt(n, T);
    const f = fid ? world.factions.find(x => x.id === fid) : null;
    const col = (f && f.color) || "#8a6a2a", withHandle = n.id === opts.handleNode, mk = opts.masks && opts.masks.node.get(n.id);
    const role = anyFocus ? !!(focusNodes && focusNodes.has(n.id)) : null;
    if (radar && rk > 0) fillRing(n.lon, n.lat, rk, col, "radar", `雷达 ${rk}km`, false, mk && mk.radar);
    if (fire) rs.forEach((r, i) => {
      const km = +r.km || 0; if (!(km > 0)) return;
      const m = mk && mk.fire && mk.fire[i], deg = role ? HATCH_DEG[nFocus++ % HATCH_DEG.length] : 0;
      fillRing(n.lon, n.lat, km, col, "fire", `${r.名称 || "射程"} ${km}km${readout(role, m, fireHow(rangeDirect(r), arcDegOf(r)))}`, withHandle, m, role, deg);
    });
    if (vision && vk > 0) fillRing(n.lon, n.lat, vk, col, "vision", `视野 ${vk}km`, withHandle, mk && mk.vision);
  });
}

export interface RingHit { owner: "unit" | "node"; id: string; ring: "vision" | "range" | number; lon: number; lat: number }

/** 朝向箭头尖的手柄拾取（战术图编辑态·选中部队）：命中返回旋转中心＝部队当日位置，连同记号中心与箭头的长短基准（拖动改长短按它折算）。
    自带世界拷贝循环；摆位走 layoutUnits 且传同一个选中集合＝与绘制同源（记号沿前沿线挪开过的也点得准）。命中半径与圈手柄同为 7px。 */
export function pickFacingHandle(cam: Camera, meta: Meta | undefined, world: World, T: number,
  x: number, y: number, unitId: string | null, sel?: ReadonlySet<string> | null): ({ id: string; lon: number; lat: number } & FaceArrow) | null {
  if (!unitId || !faceHandleOn(meta)) return null;
  for (const shift of visibleWorldCopies(cam, meta)) {
    const c2: Camera = { ...cam, lonShift: shift }, lay = layoutUnits(c2, meta, world, T, sel);
    for (const s of [...lay.singles, ...lay.lifted]) {
      if (s.u.id !== unitId) continue;
      const a = spotArrow(c2, meta, s, T, true);
      if (!a) continue;
      const [hx, hy] = facingHandlePx(a);
      if (Math.hypot(x - hx, y - hy) <= 7) return { id: s.u.id, lon: s.p.lon, lat: s.p.lat, ...a };
    }
  }
  return null;
}

/** 拾取圈半径手柄（编辑态·仅选中对象）：火力圈手柄在圈右、视野圈在圈左；命中返回圈心数据坐标。
    部队火力=单值 "range"（含旧多圈回退）、视野="vision"；地点火力圈=下标、视野="vision"。
    x/y=CSS 像素，自带世界拷贝循环（同 pickUnit）；fire/vision 对应图层开关（关了的层不可拖）。 */
export function pickRangeHandle(cam: Camera, meta: Meta | undefined, world: World, T: number, x: number, y: number,
  unitId: string | null, nodeId: string | null, opts: { fire?: boolean; vision?: boolean } = {}): RingHit | null {
  const fire = opts.fire !== false, vision = !!opts.vision, HIT = 7;   // 缺省与 drawRanges 同源（火力缺省开、视野缺省关），免两边各记一套
  const rings: { hit: RingHit; km: number; side: 1 | -1 }[] = [];
  const u = unitId ? (world.units || []).find(q => q.id === unitId) : null, p = u && unitPos(meta, u, T);
  if (u && p) {
    const at = { owner: "unit" as const, id: u.id, lon: p.lon, lat: p.lat };
    if (fire) rings.push({ hit: { ...at, ring: "range" }, km: unitFireKmAt(u, T), side: 1 });
    if (vision) rings.push({ hit: { ...at, ring: "vision" }, km: unitVisionKmAt(u, T), side: -1 });
  }
  const n = nodeId ? world.nodes.find(q => q.id === nodeId) : null;
  if (n && activeAt(n, T)) {
    const at = { owner: "node" as const, id: n.id, lon: n.lon, lat: n.lat };
    if (fire) (n.ranges || []).forEach((r, i) => rings.push({ hit: { ...at, ring: i }, km: +r.km || 0, side: 1 }));
    if (vision) rings.push({ hit: { ...at, ring: "vision" }, km: nodeVisionKm(n), side: -1 });
  }
  for (const shift of visibleWorldCopies(cam, meta)) for (const { hit, km, side } of rings) {
    if (!(km > 0)) continue;
    const [cx, cy, rx, ry] = ringPx({ ...cam, lonShift: shift }, meta, hit.lon, hit.lat, km);
    if (!(rx < 3 && ry < 3) && Math.abs(x - (cx + side * rx)) <= HIT && Math.abs(y - cy) <= HIT) return hit;
  }
  return null;
}
