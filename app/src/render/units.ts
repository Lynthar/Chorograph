/* 部队渲染：标准框（阵营色当底）、阵位条的前沿线、一摞与军级记号、行进箭头与兵力损耗条、尾迹、
   火力/视野/雷达圈与各手柄。日戳 T 即 yearNow。各绘制函数按单相机工作——由 overlay 的世界拷贝循环逐拷贝调用；
   摆位与拾取在 unitlayout，标签在 unitlabels。 */
import { project, projectSeq, visibleWorldCopies, type Camera } from "../core/projection.ts";
import { kmPerDeg, lonCos } from "../core/geo.ts";
import { fmtStrength, isCmd, isModern, arcDegOf, nodeVisionKm, rangeDirect, trailWindow, unitFireDirect, unitFireKm, unitKind, unitLegAt, unitLoss, unitPos, radarKmOf, unitStatusAt, unitStrengthAt, type Leg } from "../core/units.ts";
import { maskCoverage, maskOutline } from "./maskraster.ts";
import type { Pt } from "../core/geometry.ts";
import { simplifyLine } from "../core/geojson.ts";
import { UNIT_STATUS } from "../core/constants.ts";
import { activeAt, ownerAt } from "../core/time.ts";
import { hexA, hexRGB, tget } from "../core/util.ts";
import type { LabelField } from "./labels.ts";
import { placeUnitLabels, type BarGlyph, type UnitLabel } from "./unitlabels.ts";
import { STACK_H, STACK_W, footBox, spotBox, stackBox, unitSpots, type Box, type UnitLayout, type UnitSpot, type UnitStack } from "./unitlayout.ts";
import { detectedBy, type VisMask, type VisMasks } from "../core/viewshed.ts";
import type { SightRes } from "../worker/routeProto.ts";
import type { Meta, Unit, World } from "../core/types.ts";

/** 部队色=所属派系色（缺省暗红） */
function boxColor(world: World, u: Unit): string {
  const f = u.faction ? world.factions.find(x => x.id === u.faction) : null;
  return (f && f.color) || "#a03030";
}
/** 衬在线与短尾底下的纸色边 */
const PAPER_EDGE = "rgba(251,247,234,.85)";
/** 溃退的底色 */
export const ROUT_FILL = "rgba(246,243,234,.9)";
/** 压在底色 col 上的字与边：浅底用墨、深底用白 */
export function inkOn(col: string): string {
  const q = hexRGB(col);
  return q && (q[0] * .299 + q[1] * .587 + q[2] * .114) / 255 > .55 ? "#1a1c20" : "#ffffff";
}
const glyphOf = (u: Unit): string => { const k = unitKind(u); return k ? k.glyph : String(u.kind || "?").slice(0, 1); };
const strOf = (u: Unit, T: number): number => +(unitStrengthAt(u, T) as number) || 0;
/** 短名：去掉全角括号里的注 */
const shortName = (u: Unit): string => { const n = u.名称 || "部队"; return n.replace(/（[^）]*）/g, "") || n; };

/** 标准框：阵营色当底，字与边按底色深浅取黑白。状态画在记号本身——溃退＝白底虚边、交战＝外面一圈红框 */
function drawUnitSymbol(ctx: CanvasRenderingContext2D, x: number, y: number, col: string, u: Unit, selMe: boolean, st?: string | null): void {
  const W = 26, H = 17, rout = st === "rout", ink = inkOn(col);
  ctx.save();
  if (selMe) { ctx.shadowColor = "#d4b24a"; ctx.shadowBlur = 10; }
  ctx.fillStyle = rout ? ROUT_FILL : hexA(col, .95);
  ctx.strokeStyle = rout ? col : ink; ctx.lineWidth = rout ? 2 : 1.6;
  if (rout) ctx.setLineDash([4, 3]);
  ctx.fillRect(x - W / 2, y - H / 2, W, H); ctx.strokeRect(x - W / 2, y - H / 2, W, H);
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;
  if (st === "battle") {
    ctx.strokeStyle = hexA(UNIT_STATUS.battle.color, .85); ctx.lineWidth = 1.3;
    ctx.strokeRect(x - W / 2 - 2.5, y - H / 2 - 2.5, W + 5, H + 5);
  }
  ctx.fillStyle = rout ? col : ink; ctx.font = "bold 11px system-ui,sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(glyphOf(u), x, y + 0.5);
  ctx.restore();
}

/** 阵位条的条身。战列（frontEdge）只画前沿线：前缘一道粗线、两端各折回一小段表示翼，纵深不画；溃退＝虚线，交战＝前缘外侧一道红线。
    现代图的防区是地段不是战列，画轮廓：三成填色加描边，溃退白底虚边，交战外扩一圈红线。pts＝前左→前右→后右→后左 */
function drawBarBody(ctx: CanvasRenderingContext2D, pts: [number, number][], col: string, st: string | null | undefined, selMe: boolean, frontEdge: boolean): void {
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
    trace(0); ctx.fillStyle = rout ? "rgba(246,243,234,.5)" : hexA(col, .3); ctx.fill();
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
/** 阵位条的兵种字：正立（不随条转），字号随纵深收，at 缺省条心 */
function drawBarGlyph(ctx: CanvasRenderingContext2D, pts: [number, number][], u: Unit, col: string, at?: [number, number]): void {
  const x = at ? at[0] : (pts[0][0] + pts[2][0]) / 2, y = at ? at[1] : (pts[0][1] + pts[2][1]) / 2;
  const dpx = Math.hypot(pts[0][0] - pts[3][0], pts[0][1] - pts[3][1]);
  ctx.save();
  ctx.font = `bold ${Math.max(7, Math.min(11, dpx * 0.8)).toFixed(1)}px system-ui,sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.strokeText(glyphOf(u), x, y);
  ctx.fillStyle = col; ctx.fillText(glyphOf(u), x, y);
  ctx.restore();
}

/** 一摞：牌面写 ×N（N 不计指挥部，有指挥部另写「帅」），右上露出两层。全员溃退＝白底虚边，有人交战＝外面一圈红框 */
function drawStack(ctx: CanvasRenderingContext2D, k: UnitStack, col: string, T: number): void {
  const W = STACK_W, H = STACK_H, { x, y } = k, body = k.members.filter(s => !isCmd(s.u)), sts = body.map(s => unitStatusAt(s.u, T));
  const rout = sts.every(q => q === "rout"), ink = inkOn(col);
  ctx.save();
  for (const o of [6, 3]) {
    ctx.fillStyle = hexA(col, .7); ctx.strokeStyle = ink; ctx.lineWidth = 1;
    ctx.fillRect(x - W / 2 + o, y - H / 2 - o, W, H); ctx.strokeRect(x - W / 2 + o, y - H / 2 - o, W, H);
  }
  ctx.fillStyle = rout ? ROUT_FILL : hexA(col, .95); ctx.strokeStyle = rout ? col : ink; ctx.lineWidth = rout ? 2.4 : 1.6;
  if (rout) ctx.setLineDash([4, 3]);
  ctx.fillRect(x - W / 2, y - H / 2, W, H); ctx.strokeRect(x - W / 2, y - H / 2, W, H);
  ctx.setLineDash([]);
  if (sts.includes("battle")) { ctx.strokeStyle = hexA(UNIT_STATUS.battle.color, .9); ctx.lineWidth = 1.4; ctx.strokeRect(x - W / 2 - 3, y - H / 2 - 3, W + 6, H + 6); }
  const cmd = body.length < k.members.length;
  ctx.fillStyle = rout ? col : ink; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = "bold 12.5px system-ui,sans-serif"; ctx.fillText(`×${body.length}`, x + (cmd ? 6 : 0), y + 0.5);
  if (cmd) { ctx.font = "bold 9.5px system-ui,sans-serif"; ctx.fillText("帅", x - 10, y + 0.5); }
  ctx.restore();
}
/** 轮廓：军级记号的成员散得开时、同一上级的阵位条圈成一组时，垫一圈淡色虚线 */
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

/** 选中部队的全程尾迹：已走过=实线+日刻度点；未来计划=虚线淡显；超行程的腿标红+⚠（legs 为外部预算缓存，不在帧内算路） */
function drawTrail(ctx: CanvasRenderingContext2D, cam: Camera, col: string, u: Unit, T: number,
  p: { lon: number; lat: number }, legs: Leg[] | undefined): void {
  const tr = u.track || []; if (tr.length < 2) return;
  const past = tr.filter(q => q.t <= T).map(q => ({ lon: q.lon, lat: q.lat }));
  past.push({ lon: p.lon, lat: p.lat });
  if (past.length > 1) strokeSeq(ctx, cam, past, col, 2, .75);
  const fut = [{ lon: p.lon, lat: p.lat }, ...tr.filter(q => q.t > T).map(q => ({ lon: q.lon, lat: q.lat }))];
  if (fut.length > 1) strokeSeq(ctx, cam, fut, col, 1.6, .38, [5, 4]);
  tr.forEach(q => {
    if (q.t > T) return;
    const [x, y] = project(cam, q.lon, q.lat);
    ctx.save(); ctx.beginPath(); ctx.arc(x, y, 2, 0, 7); ctx.fillStyle = hexA(col, .85); ctx.fill(); ctx.restore();
  });
  if (legs) legs.forEach(L => {
    if (L.ok) return;
    const a = project(cam, L.a.lon, L.a.lat), b = project(cam, L.b.lon, L.b.lat);
    ctx.save(); ctx.strokeStyle = "#c0392b"; ctx.lineWidth = 3; ctx.setLineDash([3, 3]); ctx.globalAlpha = .9;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.font = "bold 12px system-ui,sans-serif"; ctx.fillStyle = "#c0392b"; ctx.textAlign = "center";
    ctx.fillText("⚠", (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 4);
    ctx.restore();
  });
}
/** 短尾最长多少屏幕像素 */
const TAIL_PX = 110;
/** 没选中部队的尾迹：只留贴着部队的一截，最近 win 时间内走过的路、不过 TAIL_PX，越往后越细 */
function drawTail(ctx: CanvasRenderingContext2D, cam: Camera, col: string, u: Unit, T: number, p: { lon: number; lat: number }, win: number): void {
  const tr = u.track || []; if (tr.length < 2) return;
  const t0 = T - win, ll: { lon: number; lat: number }[] = [], p0 = unitPos(u, t0);
  if (p0) ll.push(p0);
  for (const q of tr) if (q.t > t0 && q.t <= T) ll.push(q);
  ll.push(p);
  const xy = projectSeq(cam, ll);
  if (xy.length !== ll.length || xy.length < 2) return;
  const rev = xy.reverse(), pts: [number, number, number][] = [[rev[0][0], rev[0][1], 0]];
  let s = 0;
  for (let i = 0; i + 1 < rev.length && s < TAIL_PX; i++) {
    const a = rev[i], b = rev[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1e-6) continue;
    const use = Math.min(L, TAIL_PX - s), n = Math.max(1, Math.ceil(use / 7));
    for (let k = 1; k <= n; k++) { const f = use * k / n / L; pts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, s + use * k / n]); }
    s += use;
  }
  if (pts.length < 2 || s < 10) return;
  const lf: [number, number][] = [], rt: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L, h = .35 + 2.3 * (1 - pts[i][2] / s);
    lf.push([pts[i][0] + nx * h, pts[i][1] + ny * h]); rt.push([pts[i][0] - nx * h, pts[i][1] - ny * h]);
  }
  ctx.save(); ctx.beginPath();
  lf.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]));
  for (let i = rt.length - 1; i >= 0; i--) ctx.lineTo(rt[i][0], rt[i][1]);
  ctx.closePath(); ctx.lineJoin = "round";
  ctx.strokeStyle = PAPER_EDGE; ctx.lineWidth = 2.4; ctx.stroke();
  ctx.fillStyle = hexA(col, .85); ctx.fill();
  ctx.restore();
}

/** 行进方向（屏幕单位向量）：在走、且所在航段在屏上不短于 6 px 才有 */
function moveDir(cam: Camera, u: Unit, T: number): [number, number] | null {
  const leg = unitLegAt(u, T); if (!leg) return null;
  const a = project(cam, leg[0].lon, leg[0].lat), b = project(cam, leg[1].lon, leg[1].lat);
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  return L >= 6 ? [dx / L, dy / L] : null;
}
const ARROW_LEN = 24;
/** 自盒心沿 d 到盒边的距离 */
const boxExt = (hw: number, hh: number, d: [number, number]): number => Math.min(hw / (Math.abs(d[0]) || 1e-6), hh / (Math.abs(d[1]) || 1e-6));
/** 自阵位条的条心沿 d 到条边的距离 */
function footExt(foot: [number, number][], cx: number, cy: number, d: [number, number]): number {
  let best = 0;
  for (let i = 0; i < 4; i++) {
    const p = foot[i], q = foot[(i + 1) % 4], ex = q[0] - p[0], ey = q[1] - p[1], den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((p[0] - cx) * ey - (p[1] - cy) * ex) / den, k = ((p[0] - cx) * d[1] - (p[1] - cy) * d[0]) / den;
    if (t > 0 && k >= 0 && k <= 1 && t > best) best = t;
  }
  return best;
}
/** 行进箭头：自记号边外 4 px 起、长 ARROW_LEN。交战的粗一档，溃退的虚杆白头。field 有则占位 */
function drawMoveArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, ext: number, d: [number, number], col: string, st: string | null | undefined, f?: LabelField): void {
  const x0 = cx + d[0] * (ext + 4), y0 = cy + d[1] * (ext + 4), x1 = x0 + d[0] * ARROW_LEN, y1 = y0 + d[1] * ARROW_LEN;
  const w = st === "battle" ? 3.6 : 2.2, hw = st === "battle" ? 7 : 5.5, bx = x1 - d[0] * 10, by = y1 - d[1] * 10, hx = -d[1], hy = d[0];
  const shaft = (): void => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(bx, by); };
  const head = (): void => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(bx + hx * hw, by + hy * hw); ctx.lineTo(bx - hx * hw, by - hy * hw); ctx.closePath(); };
  if (f) f.claim({ x: Math.min(x0, x1) - 5, y: Math.min(y0, y1) - 5, w: Math.abs(x1 - x0) + 10, h: Math.abs(y1 - y0) + 10 });
  ctx.save(); ctx.lineCap = "butt"; ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = w + 2.6; shaft(); ctx.stroke(); ctx.lineWidth = 2.6; head(); ctx.stroke();
  ctx.strokeStyle = col; ctx.lineWidth = w; if (st === "rout") ctx.setLineDash([4, 3]); shaft(); ctx.stroke(); ctx.setLineDash([]);
  head();
  if (st === "rout") { ctx.fillStyle = "#f6f3ea"; ctx.fill(); ctx.lineWidth = 1.5; ctx.stroke(); } else { ctx.fillStyle = col; ctx.fill(); }
  ctx.restore();
}
/** 兵力损耗条：标准框下方一道、阵位条沿后缘外侧一道，剩几成画几成（绿 / 黄 / 红） */
function drawLossBar(ctx: CanvasRenderingContext2D, s: UnitSpot, r: number): void {
  let ax: number, ay: number, ex: number, ey: number;
  if (s.foot) {
    const [a, , c, d] = s.foot, cx = (a[0] + c[0]) / 2, cy = (a[1] + c[1]) / 2, mx = (c[0] + d[0]) / 2, my = (c[1] + d[1]) / 2;
    const L = Math.hypot(mx - cx, my - cy) || 1, ox = (mx - cx) / L * 3.5, oy = (my - cy) / L * 3.5;
    ax = d[0] + ox; ay = d[1] + oy; ex = c[0] + ox; ey = c[1] + oy;
  } else { ax = s.x - 13; ay = s.y + 12; ex = s.x + 13; ey = ay; }
  const line = (k: number): void => { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + (ex - ax) * k, ay + (ey - ay) * k); ctx.stroke(); };
  ctx.save(); ctx.lineCap = "butt";
  ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 5; line(1);
  ctx.strokeStyle = "rgba(40,36,30,.55)"; ctx.lineWidth = 3; line(1);
  ctx.strokeStyle = r > .66 ? "#3f8a3a" : r > .33 ? "#c9962a" : "#c0392b"; line(r);
  ctx.restore();
}

export interface UnitDrawOpts {
  handleUnit?: string | null;      // 编辑态选中部队 id → 其阵位条画朝向拖动手柄（调用方已并编辑态门）
  trails?: boolean;                 // 行军尾迹层
  labels?: boolean;                 // 地名标签层（部队名·兵力）
  sel?: ReadonlySet<string> | null; // 选中与框选的部队 id（泥金光晕、全程尾迹、标签必出）；与摆位、拾取用的是同一个集合
  legs?: Map<string, Leg[]>;        // 可达性预算（外壳缓存；缺省=不标超速）
  labelField?: LabelField;          // 帧内标签避让场（与地名/标注共用）；缺省=不避让
  detect?: Map<string, SightRes[]>; // 飞行部队被他派看见（外壳算好）：看见的画探测圈
}

/** 朝向手柄离前缘的屏幕距（px）：够远才不压在条上、够近才还看得出属于这个阵位 */
const FACE_OUT_PX = 14;
/** 朝向手柄的屏幕位（绘制与拾取同源）：前缘中点沿「条心→前缘」方向外推。foot＝阵位条四角（前左→前右→后右→后左） */
export function facingHandlePx(foot: [number, number][]): [number, number] {
  const fx = (foot[0][0] + foot[1][0]) / 2, fy = (foot[0][1] + foot[1][1]) / 2;
  const cx = (foot[0][0] + foot[2][0]) / 2, cy = (foot[0][1] + foot[2][1]) / 2;
  const dx = fx - cx, dy = fy - cy, L = Math.hypot(dx, dy) || 1;
  return [fx + dx / L * FACE_OUT_PX, fy + dy / L * FACE_OUT_PX];
}

/** 垫在作战线与地名之下的一趟：没选中部队的短尾、军与组的轮廓、阵位条的条身——字在上，条不挡字 */
export function drawUnitUnder(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, world: World, T: number, lay: UnitLayout, opts: UnitDrawOpts = {}): void {
  const isSel = (u: Unit): boolean => !!opts.sel && opts.sel.has(u.id);
  if (opts.trails) {
    const win = trailWindow(world.units);
    for (const s of [...lay.singles, ...lay.stacks.flatMap(k => k.members)]) if (!isSel(s.u)) drawTail(ctx, cam, boxColor(world, s.u), s.u, T, s.p, win);
  }
  for (const g of lay.groups) drawHull(ctx, g.hull, boxColor(world, g.members[0].u));
  for (const k of lay.stacks) if (k.hull) drawHull(ctx, k.hull, boxColor(world, k.members[0].u));
  for (const s of lay.singles) if (s.foot) drawBarBody(ctx, s.foot, boxColor(world, s.u), unitStatusAt(s.u, T), isSel(s.u), !isModern(meta));
}

/** 画部队的记号与标签（单相机；overlay 拷贝循环内、地名之后调）。记号压在地点之上，标签让地名：
    紧凑的记号（标准框、一摞、行进箭头）先占位，标签随后按兵力大小依次放，放不下不画（选中的必出）。
    状态写在记号本身与标签的状态词上，在走的带行进箭头，减员的带损耗条。 */
export function drawUnits(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, world: World, T: number, lay: UnitLayout, opts: UnitDrawOpts = {}): void {
  const f = opts.labelField, isSel = (u: Unit): boolean => !!opts.sel && opts.sel.has(u.id);
  const claim = (b: Box): void => { if (f) f.claim({ x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 }); };
  const chipOf = (st: string | null | undefined): { t: string; c: string } | null => { const sd = tget(UNIT_STATUS, st); return sd ? { t: sd.名, c: sd.color } : null; };
  /** 过半成员同一个状态才写 */
  const majorChip = (ss: UnitSpot[]): { t: string; c: string } | null => {
    const cnt = new Map<string, number>(); let best: string | null = null, n = 0;
    for (const s of ss) { const st = unitStatusAt(s.u, T); if (st) cnt.set(st, (cnt.get(st) || 0) + 1); }
    for (const [k, v] of cnt) if (v > n) { best = k; n = v; }
    return best && n * 2 >= ss.length ? chipOf(best) : null;
  };
  const halo = (u: Unit, x: number, y: number, foot: [number, number][] | null): void => {
    const seen = opts.detect ? detectedBy(opts.detect.get(u.id)) : [];
    if (seen.length) drawDetectHalo(ctx, x, y, foot, observerColor(world, T, seen.find(r => r.ring === "radar") || seen[0]), seen.some(r => r.ring === "radar"));
  };
  const sumOf = (ss: UnitSpot[]): string => { const t = fmtStrength(ss.reduce((a, s) => a + strOf(s.u, T), 0)); return t ? ` ${t}` : ""; };
  const labels: UnitLabel[] = [], bars: BarGlyph[] = [];
  /** 一支单画的部队：记号、损耗条、行进箭头、探测圈，连同它的标签请求 */
  const one = (s: UnitSpot, lifted: boolean): void => {
    const u = s.u, selMe = isSel(u), st = unitStatusAt(u, T), col = boxColor(world, u), bx = spotBox(s), cx = (bx.x0 + bx.x1) / 2, cy = (bx.y0 + bx.y1) / 2;
    if (opts.trails && selMe && !lifted) drawTrail(ctx, cam, col, u, T, s.p, opts.legs && opts.legs.get(u.id));
    if (s.foot) {
      const foot = s.foot;
      bars.push({ foot, glyph: at => drawBarGlyph(ctx, foot, u, col, at) });
      if (u.id === opts.handleUnit) drawFacingHandle(ctx, foot, col);
    } else { drawUnitSymbol(ctx, s.x, s.y, col, u, selMe, st); claim(bx); }
    const loss = unitLoss(u, T), d = moveDir(cam, u, T);
    if (loss != null) drawLossBar(ctx, s, loss);
    if (d) drawMoveArrow(ctx, cx, cy, s.foot ? footExt(s.foot, cx, cy, d) : boxExt(13, 8.5, d), d, col, st, f);
    halo(u, s.x, s.y, s.foot);
    const inG = lay.grouped.has(u.id), str = fmtStrength(unitStrengthAt(u, T));
    labels.push({ text: shortName(u) + (str && !inG ? ` ${str}` : ""), chip: chipOf(st), col, pri: isCmd(u) ? 4e8 : strOf(u, T) || 4000, box: bx, foot: s.foot, force: selMe });
  };
  if (opts.trails) for (const s of lay.lifted) drawTrail(ctx, cam, boxColor(world, s.u), s.u, T, s.p, opts.legs && opts.legs.get(s.u.id));
  for (const s of lay.singles) one(s, false);
  for (const k of lay.stacks) {
    const col = boxColor(world, k.members[0].u), body = k.members.filter(s => !isCmd(s.u)), bx = stackBox(k);
    drawStack(ctx, k, col, T); claim(bx);
    const d = moveDir(cam, body[0].u, T);
    if (d) drawMoveArrow(ctx, k.x, k.y, boxExt(STACK_W / 2 + 6, STACK_H / 2 + 6, d), d, col, unitStatusAt(body[0].u, T), f);
    const seen = k.members.find(s => opts.detect && detectedBy(opts.detect.get(s.u.id)).length);
    if (seen) halo(seen.u, k.x, k.y, [[bx.x0, bx.y0], [bx.x1, bx.y0], [bx.x1, bx.y1], [bx.x0, bx.y1]]);
    labels.push({ text: (k.org || `${shortName(body[0].u)} 等 ${body.length} 支`) + sumOf(k.members), chip: majorChip(body), col, pri: 5e8 + k.members.reduce((a, s) => a + strOf(s.u, T), 0), bold: !!k.org, far: true, box: bx });
  }
  for (const s of lay.lifted) one(s, true);
  if (!opts.labels) { for (const b of bars) b.glyph(); return; }
  for (const g of lay.groups) labels.push({ text: g.org + sumOf(g.members), chip: null, col: boxColor(world, g.members[0].u), pri: 1e9, box: footBox(g.hull), bold: true, far: true });
  placeUnitLabels(ctx, f, labels, bars);
}

/** 观察者（部队或地点）的派系色：探测圈用看见它的那一方的颜色 */
function observerColor(world: World, T: number, r: SightRes): string {
  if (r.owner === "unit") { const u = (world.units || []).find(q => q.id === r.id); return u ? boxColor(world, u) : "#888"; }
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
  ctx.strokeStyle = hexA(col, .9); ctx.lineWidth = 1.6; ctx.setLineDash(DASH[radar ? "radar" : "vision"]);
  ctx.beginPath(); ctx.ellipse(cx, cy, hw + 7, hh + 7, 0, 0, 7); ctx.stroke();
  ctx.restore();
}

/** 框选拾取：当前时刻位置落在屏幕矩形内的部队 id（语义对齐 overlay.nodesInBox；未入场无位置不参与） */
export function unitsInBox(cam: Camera, meta: Meta | undefined, world: World, T: number,
  x0: number, y0: number, x1: number, y1: number): string[] {
  const xs = Math.min(x0, x1), xe = Math.max(x0, x1), ys = Math.min(y0, y1), ye = Math.max(y0, y1);
  const ids = new Set<string>();
  for (const shift of visibleWorldCopies(cam, meta)) {
    const c2: Camera = { ...cam, lonShift: shift };
    for (const u of world.units || []) {
      const p = unitPos(u, T); if (!p) continue;
      const [px, py] = project(c2, p.lon, p.lat);
      if (px >= xs && px <= xe && py >= ys && py <= ye) ids.add(u.id);
    }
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

/** 朝向拖动手柄（编辑态·选中部队）：前缘外一枚小圆 + 一段短柄——**圆区别于半径手柄的方块**，
    图上一眼看得出哪个是转向、哪个是调半径 */
function drawFacingHandle(ctx: CanvasRenderingContext2D, foot: [number, number][], col: string): void {
  const [hx, hy] = facingHandlePx(foot);
  const fx = (foot[0][0] + foot[1][0]) / 2, fy = (foot[0][1] + foot[1][1]) / 2;
  ctx.save();
  ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(hx, hy); ctx.stroke();
  ctx.beginPath(); ctx.arc(hx, hy, 4, 0, 7);
  ctx.fillStyle = "#fbf7ea"; ctx.fill(); ctx.stroke();
  ctx.restore();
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
interface MaskRaster { key: number; col: string; w: number; h: number; img: HTMLCanvasElement; rings: Pt[][]; paths: Map<number, Path2D> }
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
  const r = { key, col, w: cv.w, h: cv.h, img, rings, paths: new Map<number, Path2D>() };
  RASTER.set(mask, r);
  return r;
}
/* 轮廓按屏幕像素抽稀（容差 OUTLINE_TOL_PX，亚像素＝看不出）：顶点少了逐帧描边才跟手。逐格档（一格 ≥1 像素）的位图
   在屏上放大倍数不定，路径按放大倍数的半倍频程分档各存一份，容差折回位图像素。 */
const OUTLINE_TOL_PX = 0.5;
function outlinePath(ras: MaskRaster, pxPer: number): Path2D {
  const k = pxPer > 1 ? Math.pow(2, Math.round(Math.log2(pxPer) * 2) / 2) : 1;
  let path = ras.paths.get(k);
  if (path) return path;
  path = new Path2D();
  for (const ring of ras.rings) {
    const q = simplifyLine(ring, OUTLINE_TOL_PX / k);
    path.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < q.length - 1; i++) path.lineTo(q[i][0], q[i][1]);
    path.closePath();
  }
  ras.paths.set(k, path);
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

type RingKind = "fire" | "vision" | "radar";
/* 透明度：掩膜填按覆盖率再乘 FILL；整圆兜底（演算中/失败/飞行）DISC 更淡；等值线描边 LINE。圈线虚线式样按圈种区分。 */
const FILL: Record<RingKind, number> = { fire: .30, vision: .18, radar: .15 };
const DISC: Record<RingKind, number> = { fire: .18, vision: .07, radar: .06 };
const LINE: Record<RingKind, number> = { fire: .95, vision: .75, radar: .6 };
const DASH: Record<RingKind, number[]> = { fire: [5, 4], vision: [2, 3.5], radar: [6, 3, 1.5, 3] };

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
    ctx.lineWidth = role ? 1.2 : 1; ctx.strokeStyle = hexA(col, role ? .6 : role === false ? .35 : .45); ctx.setLineDash(DASH[kind]);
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
  let nFocus = 0;
  /* 斜纹只给**火力圈**（2026-09-10 用户拍板）：视野与雷达圈大得多（雷达 30 km），铺上斜纹既盖住地形又与火力圈抢眼。
     部队的圈没选中一律按陪衬画（只留描边）：几十支部队的圈全填色带标签，图面就只剩圈。 */
  (world.units || []).forEach(u => {
    const fk = unitFireKm(u), vk = +(u.vision as number) || 0, rk = radarKmOf(u);
    if (!((fire && fk > 0) || (vision && vk > 0) || (radar && rk > 0))) return;
    const p = unitPos(u, T); if (!p) return;
    const col = boxColor(world, u), withHandle = u.id === opts.handleUnit, mk = opts.masks && opts.masks.unit.get(u.id);
    const role = !!(focus && focus.has(u.id)), deg = role ? HATCH_DEG[nFocus++ % HATCH_DEG.length] : 0;
    if (radar && rk > 0) fillRing(p.lon, p.lat, rk, col, "radar", `雷达 ${rk}km`, false, mk && mk.radar);
    if (fire && fk > 0) {
      const m = mk && mk.fire && mk.fire[0];
      fillRing(p.lon, p.lat, fk, col, "fire", `火力 ${fk}km${readout(role, m, fireHow(unitFireDirect(u), arcDegOf(u)))}`, withHandle, m, role, deg);
    }
    if (vision && vk > 0) fillRing(p.lon, p.lat, vk, col, "vision", `视野 ${vk}km`, withHandle, mk && mk.vision, role ? null : false);
  });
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

/** 朝向手柄拾取（编辑态·选中部队）：命中返回旋转中心＝部队当日位置。自带世界拷贝循环（同 pickUnit）；
    走 unitSpots ＝与绘制同源（点你看得见的那一枚）。命中半径与圈手柄同为 7px。 */
export function pickFacingHandle(cam: Camera, meta: Meta | undefined, world: World, T: number,
  x: number, y: number, unitId: string | null): { id: string; lon: number; lat: number } | null {
  if (!unitId) return null;
  for (const shift of visibleWorldCopies(cam, meta)) {
    const c2: Camera = { ...cam, lonShift: shift };
    for (const s of unitSpots(c2, meta, world, T)) {
      if (s.u.id !== unitId || !s.foot) continue;
      const [hx, hy] = facingHandlePx(s.foot);
      if (Math.hypot(x - hx, y - hy) <= 7) return { id: s.u.id, lon: s.p.lon, lat: s.p.lat };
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
  for (const shift of visibleWorldCopies(cam, meta)) {
    const c2: Camera = { ...cam, lonShift: shift };
    if (unitId) {
      const u = (world.units || []).find(q => q.id === unitId);
      const p = u ? unitPos(u, T) : null;
      if (u && p) {
        const fk = unitFireKm(u);
        if (fire && fk > 0) {
          const [cx, cy, rx, ry] = ringPx(c2, meta, p.lon, p.lat, fk);
          if (!(rx < 3 && ry < 3) && Math.abs(x - (cx + rx)) <= HIT && Math.abs(y - cy) <= HIT) return { owner: "unit", id: u.id, ring: "range", lon: p.lon, lat: p.lat };
        }
        const vk = +(u.vision as number) || 0;
        if (vision && vk > 0) {
          const [cx, cy, rx, ry] = ringPx(c2, meta, p.lon, p.lat, vk);
          if (!(rx < 3 && ry < 3) && Math.abs(x - (cx - rx)) <= HIT && Math.abs(y - cy) <= HIT) return { owner: "unit", id: u.id, ring: "vision", lon: p.lon, lat: p.lat };
        }
      }
    }
    const n = nodeId ? world.nodes.find(q => q.id === nodeId) : null;
    if (n && activeAt(n, T)) {
      const rs = fire ? n.ranges || [] : [];
      for (let i = 0; i < rs.length; i++) {
        const km = +rs[i].km || 0; if (!(km > 0)) continue;
        const [cx, cy, rx, ry] = ringPx(c2, meta, n.lon, n.lat, km);
        if (rx < 3 && ry < 3) continue;
        if (Math.abs(x - (cx + rx)) <= HIT && Math.abs(y - cy) <= HIT) return { owner: "node", id: n.id, ring: i, lon: n.lon, lat: n.lat };
      }
      const vk = nodeVisionKm(n);
      if (vision && vk > 0) {
        const [cx, cy, rx, ry] = ringPx(c2, meta, n.lon, n.lat, vk);
        if (!(rx < 3 && ry < 3) && Math.abs(x - (cx - rx)) <= HIT && Math.abs(y - cy) <= HIT) return { owner: "node", id: n.id, ring: "vision", lon: n.lon, lat: n.lat };
      }
    }
  }
  return null;
}
