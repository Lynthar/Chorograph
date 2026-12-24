/* 地点记号 + 地名标签 + 标注（自 overlay.ts 原样拆出，行为不变）：
   记号形状按类型（★都城/◉主要/●○·聚落/▲要塞/═渡口/▽事件/◆资源/✦特殊，
   柱B 微地物：▣营垒/⋈隘口/∩桥梁/△制高点/⌂庄园/⊕考古点；视域地点：⊙炮台/⌓雷达站），描边色=当年归属；
   楷体标签四方位避让（重要地点先占位），撞满则不画（选中除外）；
   事件点未发生=淡显、当年=红圈；编辑模式全部地点可见（旧 nodeVisible 语义）。
   ⚠ nodeVisibleAt 是绘制与拾取（render/pick.ts）同源的可见门——改门先想两边；
   noteBox 同理是标注文本体的同源几何（画与点都由它出）。 */
import { NODE_STYLE, RANK_KM_PX, certaintyStyle } from "../core/constants.ts";
import { activeAt, evCurrentAt, evFutureAt, ownerAt } from "../core/time.ts";
import { project, type Camera } from "../core/projection.ts";
import { kmPerDeg, lonCos } from "../core/geo.ts";
import { hexA, tget } from "../core/util.ts";
import { drawRaid } from "./fire.ts";
import { drawNoteMark, NOTE_MARK_DX, NOTE_MARK_R, noteMarkOf } from "./notemarks.ts";
import type { LabelField } from "./labels.ts";
import type { Meta, World, WorldNode } from "../core/types.ts";
import type { OverlayOpts } from "./overlay.ts";

/* —— 标注（type:"label"，v0.15 净新）：名称即图面文本，可带一个战场记号（剪影在锚点上、文字在右边，见 render/notemarks）——
   多行（\n）/字号 fs（≥16 加粗视作标题）/派系色（无派系=墨色，同地名标签）；白描边同地图文字语言。
   地图锚定的注册进避让格局（placed：地名让标注、标注本身不让位——作者摆哪是哪）；
   选中=红虚线框。align：center=锚点居中（地图标注）；left/right=屏幕角堆叠（pin）。 */
const NOTE_FS = (n: WorldNode) => Math.max(9, Math.min(28, +(n.fs as number) || 13));
/** 标注字体串——度量与绘制必须同一串，故只此一处产生 */
export const noteFont = (n: WorldNode): string => (NOTE_FS(n) >= 16 ? "bold " : "") + NOTE_FS(n) + "px KaiTi,楷体,serif";
export type NoteAlign = "center" | "left" | "right";
/** 文本度量（drawNoteText 用画布 ctx、pickNode 用共享离屏 ctx；带 font 参数是为了防两侧字体串走样） */
export type NoteMeasure = (text: string, font: string) => number;
export interface NoteBox {
  /** 整块外框（左上角＋尺寸）：避让登记与选中虚线框 */
  x: number; y: number; w: number; h: number;
  /** 逐行左上角 x 与行宽（拾取按行判中，见 pickNode） */
  lines: { text: string; x: number; w: number }[];
  /** 行高（第 i 行占 y ∈ [box.y + lh*i, box.y + lh*(i+1))，字在带中） */
  lh: number;
}
/** 标注文本体的屏幕几何：drawNoteText 与 pick.ts 的文本体拾取**同源于此**——
    字号/行距/对齐改一处两边同步，不会再出现「画得下、点不中」。 */
export function noteBox(m: NoteMeasure, n: WorldNode, x: number, y: number, align: NoteAlign): NoteBox {
  const font = noteFont(n), lh = NOTE_FS(n) + 3;
  const texts = String(n.名称 || "").split("\n");
  const ws = texts.map(t => m(t, font));
  const w = ws.reduce((a, b) => Math.max(a, b), 0), h = texts.length * lh;
  const left = (lw: number) => align === "center" ? x - lw / 2 : align === "right" ? x - lw : x;
  return {
    x: left(w), y: align === "center" ? y - h / 2 : y, w, h, lh,
    lines: texts.map((t, i) => ({ text: t, x: left(ws[i]), w: ws[i] }))
  };
}
/** 选中虚线框的外扩，兼作拾取余量——「点在你看到的那个框里就选得中」 */
export const NOTE_PAD_X = 4, NOTE_PAD_Y = 3;
/** 地图锚定标注的文本框：居中于锚点；带战场记号的排在记号右边、上下居中（画与点同走它） */
function mapNoteBox(m: NoteMeasure, n: WorldNode, x: number, y: number): NoteBox {
  if (!noteMarkOf(n)) return noteBox(m, n, x, y, "center");
  return noteBox(m, n, x + NOTE_MARK_DX, y - String(n.名称 || "").split("\n").length * (NOTE_FS(n) + 3) / 2, "left");
}
/** 点是否落在地图锚定标注的文本体上——pick.ts 的文本体拾取判据，与上面画的逐位同框。
    ⚠ 逐行判中而非整块外框：多行参差时外框会把行尾留白也算成标注，连带遮住底下的布景/连线。
    纵向带（行数×行高）不必度量即可算，先用它早退——满图标注时省掉绝大多数 measureText。 */
export function noteHit(m: NoteMeasure, n: WorldNode, ax: number, ay: number, x: number, y: number): boolean {
  const lh = NOTE_FS(n) + 3, rows = String(n.名称 || "").split("\n").length;
  const top = ay - rows * lh / 2;
  if (y < top - NOTE_PAD_Y || y > top + rows * lh + NOTE_PAD_Y) return false;
  const b = mapNoteBox(m, n, ax, ay);
  for (let i = 0; i < b.lines.length; i++) {
    const L = b.lines[i], ly = b.y + b.lh * i;
    if (x >= L.x - NOTE_PAD_X && x <= L.x + L.w + NOTE_PAD_X && y >= ly - NOTE_PAD_Y && y <= ly + b.lh + NOTE_PAD_Y) return true;
  }
  return false;
}
/* 拾取侧没有画布，共用一块离屏 ctx 度量（同一文档、同一字体串 → 与画布度量逐位一致；
   measureText 不受画布 CTM/DPR 影响）。node:test 无 document → null，调用方退回锚点判定。 */
let noteMC: CanvasRenderingContext2D | null | undefined;
export function noteMeasure(): NoteMeasure | null {
  if (noteMC === undefined) noteMC = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  const c = noteMC;
  return c ? (t, f) => { c.font = f; return c.measureText(t).width; } : null;
}
export function drawNoteText(
  ctx: CanvasRenderingContext2D, n: WorldNode, x: number, y: number,
  col: string, selected: boolean, field: LabelField | null,
  align?: NoteAlign   // 缺省＝地图锚定（mapNoteBox）
): void {
  ctx.save();
  ctx.font = noteFont(n);
  ctx.textBaseline = "middle";
  const m: NoteMeasure = (t, f) => { ctx.font = f; return ctx.measureText(t).width; }, b = align ? noteBox(m, n, x, y, align) : mapNoteBox(m, n, x, y);
  if (field) field.claim({ x: b.x, y: b.y, w: b.w, h: b.h });   // 标注不让位（作者摆哪是哪），只登记让后来者绕开
  for (let i = 0; i < b.lines.length; i++) {
    const L = b.lines[i], ly = b.y + b.lh * i + b.lh / 2;
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.strokeText(L.text, L.x, ly);
    ctx.fillStyle = col; ctx.fillText(L.text, L.x, ly);
  }
  if (selected) {
    ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = "#c0392b";
    ctx.strokeRect(b.x - NOTE_PAD_X, b.y - NOTE_PAD_Y, b.w + NOTE_PAD_X * 2, b.h + NOTE_PAD_Y * 2); ctx.setLineDash([]);
  }
  ctx.restore();
}

/* —— 屏幕角标注（label.pin=nw/ne/sw/se：帧标题/图注块）——
   拷贝循环外屏幕空间一次绘制，同角多条按数组序堆叠（底角从下往上）。
   ⚠ 四角让位约定：nw 让开图名、sw 让开比例尺、se 由出图图例反向让开（见 pinnedStackH）——
   新增任何画布 chrome 都要认领自己那一角，否则出图时与图注硬碰（2026-07-29 长平画图实证）。
   宣纸衬底同图名/比例尺/图例：屏幕角标注是图廓装饰而非图面内容，长图注压在地形上须自成一块。
   时限过滤同 nodeVisible（编辑模式亦按当刻，选中除外）；画布不可拾取，经搜索/地图锚点选中。 */
export type PinCorner = "nw" | "ne" | "sw" | "se";
const PINS: PinCorner[] = ["nw", "ne", "sw", "se"];
/** 各角首条标注距所在边缘的距离（nw 让开图名，底角让开比例尺一线） */
const PIN_BASE: Record<PinCorner, number> = { nw: 46, ne: 16, sw: 42, se: 42 };
const PIN_GAP = 8, PLATE_X = 8, PLATE_Y = 3;
/** 某角当刻可见的标注及其块高——drawPinnedNotes 与 pinnedStackH 同源（堆叠算法只此一处出） */
function pinnedAt(world: World, T: number, pin: PinCorner, selId?: string | null): { n: WorldNode; h: number }[] {
  return world.nodes
    .filter(n => n.type === "label" && String(n.pin) === pin && (activeAt(n, T) || n.id === selId))
    .map(n => ({ n, h: String(n.名称 || "").split("\n").length * (NOTE_FS(n) + 3) }));
}
/** 某角标注堆自所在边缘算起占去的高度（CSS 像素；该角无标注=0，故图例位置逐位不变）。
    出图图例据此让开 se——图例只进 PNG 不上画布，不让位就会压住画布上摆好的图注。 */
export function pinnedStackH(world: World, T: number, pin: PinCorner, selId?: string | null): number {
  const ns = pinnedAt(world, T, pin, selId);
  if (!ns.length) return 0;
  return PIN_BASE[pin] + ns.reduce((a, b) => a + b.h, 0) + PIN_GAP * (ns.length - 1) + PLATE_Y;
}
export function drawPinnedNotes(
  ctx: CanvasRenderingContext2D, cam: Camera, world: World, yearNow: number,
  opts: OverlayOpts, fcolor: (id: string | null) => string, box: { x0: number; y0: number; x1: number; y1: number } = { x0: 0, y0: 0, x1: cam.w, y1: cam.h }
) {
  const measure: NoteMeasure = (t, f) => { ctx.font = f; return ctx.measureText(t).width; };
  for (const pin of PINS) {
    const left = pin === "nw" || pin === "sw", bottom = pin === "sw" || pin === "se";
    let cur = bottom ? box.y1 - PIN_BASE[pin] : box.y0 + PIN_BASE[pin];
    for (const { n, h } of pinnedAt(world, yearNow, pin, opts.selId)) {
      const y0 = bottom ? cur - h : cur, x = left ? box.x0 + 14 : box.x1 - 14, align: NoteAlign = left ? "left" : "right";
      ctx.save();
      const b = noteBox(measure, n, x, y0, align);
      ctx.fillStyle = "rgba(246,239,220,.85)"; ctx.strokeStyle = "rgba(90,74,38,.5)"; ctx.lineWidth = 1;
      ctx.fillRect(b.x - PLATE_X, b.y - PLATE_Y, b.w + PLATE_X * 2, b.h + PLATE_Y * 2);
      ctx.strokeRect(b.x - PLATE_X, b.y - PLATE_Y, b.w + PLATE_X * 2, b.h + PLATE_Y * 2);
      ctx.restore();
      const fid = ownerAt(n, yearNow);
      drawNoteText(ctx, n, x, y0, fid ? fcolor(fid) : "#2c241b", n.id === opts.selId, null, align);
      cur = bottom ? y0 - PIN_GAP : y0 + h + PIN_GAP;
    }
  }
}

function shapePath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, shape?: string) {
  ctx.beginPath();
  switch (shape) {
    case "star": for (let i = 0; i < 10; i++) {
      const R = i % 2 ? r * 0.45 : r, a = -Math.PI / 2 + i * Math.PI / 5;
      const px = x + R * Math.cos(a), py = y + R * Math.sin(a);
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    } ctx.closePath(); break;
    case "diamond": ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.8, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.8, y); ctx.closePath(); break;
    case "tri": ctx.moveTo(x, y - r); ctx.lineTo(x - r * 0.95, y + r * 0.8); ctx.lineTo(x + r * 0.95, y + r * 0.8); ctx.closePath(); break;
    case "triDown": ctx.moveTo(x, y + r); ctx.lineTo(x - r * 0.95, y - r * 0.8); ctx.lineTo(x + r * 0.95, y - r * 0.8); ctx.closePath(); break;
    case "penta": for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + i * 2 * Math.PI / 5;
      const px = x + r * Math.cos(a), py = y + r * Math.sin(a);
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    } ctx.closePath(); break;
    case "spark": ctx.moveTo(x, y - r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.quadraticCurveTo(x, y, x, y + r);
      ctx.quadraticCurveTo(x, y, x - r, y); ctx.quadraticCurveTo(x, y, x, y - r); ctx.closePath(); break;
    case "rect": ctx.rect(x - r, y - r * 0.45, r * 2, r * 0.9); break;
    /* 战场微地物（2026-07 特化柱B）：子路径统一走「白底填充→描边→30% 色调→中心点」现管线 */
    case "camp": ctx.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7); break;   // 方形围郭（中心点=中军）
    case "pass":                                                                   // 双三角夹峙（山峡收口）
      ctx.moveTo(x - r, y - r * 0.75); ctx.lineTo(x - r * 0.15, y); ctx.lineTo(x - r, y + r * 0.75); ctx.closePath();
      ctx.moveTo(x + r, y - r * 0.75); ctx.lineTo(x + r * 0.15, y); ctx.lineTo(x + r, y + r * 0.75); ctx.closePath(); break;
    case "bridge":                                                                 // 拱弧双墩
      ctx.moveTo(x - r, y + r * 0.3); ctx.quadraticCurveTo(x, y - r * 1.1, x + r, y + r * 0.3);
      ctx.moveTo(x - r, y + r * 0.3); ctx.lineTo(x - r, y + r * 0.85);
      ctx.moveTo(x + r, y + r * 0.3); ctx.lineTo(x + r, y + r * 0.85); break;
    case "summit":                                                                 // 测绘三角点：三角+出头基线（与要塞▲以基线·内点区分）
      ctx.moveTo(x, y - r); ctx.lineTo(x - r * 0.85, y + r * 0.7); ctx.lineTo(x + r * 0.85, y + r * 0.7); ctx.closePath();
      ctx.moveTo(x - r * 1.15, y + r * 0.7); ctx.lineTo(x + r * 1.15, y + r * 0.7); break;
    case "house":                                                                  // 方基人字顶（设防庄邸/坞堡）
      ctx.moveTo(x - r * 0.8, y + r * 0.8); ctx.lineTo(x - r * 0.8, y - r * 0.1); ctx.lineTo(x, y - r);
      ctx.lineTo(x + r * 0.8, y - r * 0.1); ctx.lineTo(x + r * 0.8, y + r * 0.8); ctx.closePath(); break;
    case "site":                                                                   // 圆内十字（考古测点惯例，十字出圆）
      ctx.arc(x, y, r * 0.8, 0, 7);
      ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); break;
    case "battery":                                                                // 圆形炮位 + 右上出头的炮管
      ctx.arc(x, y, r * 0.75, 0, 7);
      ctx.moveTo(x + r * 0.53, y - r * 0.53); ctx.lineTo(x + r * 1.15, y - r * 1.15); break;
    case "radar":                                                                  // 抛物面天线：碗口朝右上 + 馈源杆 + 底座
      ctx.arc(x, y, r * 0.9, Math.PI * 0.25, Math.PI * 1.25); ctx.closePath();
      ctx.moveTo(x, y); ctx.lineTo(x + r * 0.75, y - r * 0.75);
      ctx.moveTo(x - r * 0.8, y + r * 1.05); ctx.lineTo(x + r * 0.5, y + r * 1.05); break;
    default: ctx.arc(x, y, r, 0, 7);
  }
}
function drawNodeMark(ctx: CanvasRenderingContext2D, n: WorldNode, x: number, y: number, col: string, dash?: number[] | null) {
  const s = tget(NODE_STYLE, n.type) || NODE_STYLE.city;
  shapePath(ctx, x, y, s.r, s.shape); ctx.fillStyle = "#fff"; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = col;
  if (dash) ctx.setLineDash(dash);       // 可靠性：推断/传说＝描边转虚线（柱B）
  ctx.stroke();
  ctx.setLineDash([]);
  if (s.shape === "dot" || !s.shape) {
    ctx.beginPath(); ctx.arc(x, y, Math.max(1.5, s.r - 3), 0, 7); ctx.fillStyle = col; ctx.fill();
  } else if (s.shape === "ring") {
    ctx.beginPath(); ctx.arc(x, y, Math.max(1.2, s.r - 3.2), 0, 7); ctx.fillStyle = col; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, s.r + 2.2, 0, 7); ctx.lineWidth = 1; ctx.strokeStyle = col; ctx.stroke();
  } else {
    ctx.save(); ctx.globalAlpha = 0.3; shapePath(ctx, x, y, s.r, s.shape); ctx.fillStyle = col; ctx.fill(); ctx.restore();
    ctx.beginPath(); ctx.arc(x, y, 1.7, 0, 7); ctx.fillStyle = col; ctx.fill();
  }
}
/** 地点可见门（绘制与拾取同源，防"隐形可选"与"看得见点不中"）：nodes 总门 → 选中的恒见（sel）→ 时限 → events/notes 类型子门 →
    编辑全见 → rank 缩放门。pin 屏幕角标注不在此处理：绘制走 drawPinnedNotes、拾取一律排除。 */
export interface NodeGateOpts { layers?: Record<string, boolean>; editing?: boolean; sel?: ReadonlySet<string> }
export function nodeVisibleAt(n: WorldNode, cam: Camera, meta: Meta | undefined, yearNow: number, opts: NodeGateOpts): boolean {
  const L = opts.layers || {};
  if (L.nodes === false) return false;
  if (opts.sel && opts.sel.has(n.id)) return true;
  if (!activeAt(n, yearNow)) return false;
  if (n.type === "event" && L.events === false) return false;
  if (n.type === "label" && L.notes === false) return false;
  if (opts.editing) return true;                       // 编辑也按当年世界编辑，但全部地点可见
  const s = tget(NODE_STYLE, n.type) || NODE_STYLE.city;
  return cam.degPerPx * kmPerDeg(meta) <= RANK_KM_PX[s.rank == null ? 2 : s.rank];
}
/** 屏外地点的余量（px）：记号连同它的名字整个落在视口外扩这么宽之外才不画——贴边的地名要让开屏外紧挨着的，
    剪得太紧＝平移时屏边的地名来回换位 */
const NODE_PAD_PX = 240;
/** 名字的宽高都按「字数 × 字号」往大里估，不必量字。坐标缺了（NaN）不算屏外，照旧交给画布忽略 */
function offscreenNode(cam: Camera, n: WorldNode): boolean {
  const [x, y] = project(cam, n.lon, n.lat), fs = n.type === "label" ? NOTE_FS(n) : 13;
  const m = (String(n.名称 || "").length + 1) * (fs + 3) + 24 + NODE_PAD_PX;
  return x + m < 0 || x - m > cam.w || y + m < 0 || y - m > cam.h;
}
export function drawNodes(
  ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, world: World, yearNow: number,
  opts: OverlayOpts, multiSet: Set<string>, fcolor: (id: string | null) => string,
  field: LabelField
) {
  const on = (id: string) => (opts.layers || {})[id] !== false;
  const sel = new Set(multiSet);
  if (opts.selId) sel.add(opts.selId);
  const gate: NodeGateOpts = { layers: opts.layers, editing: opts.editing, sel };
  /* 占位次序＝让位次序：标注最先（不让位）→ 当日事件（战场焦点，2026-07 提级）→ 地名按 rank；
     部队标签在 drawUnits（同场、更后）——部队让地名（用户拍板：地点语义上固定不动，标签该稳）。 */
  const keyOf = (n: WorldNode): number => n.type === "label" ? -2
    : (n.type === "event" && evCurrentAt(n.year, yearNow) ? -1 : ((tget(NODE_STYLE, n.type) || NODE_STYLE.city).rank || 0));
  const order = world.nodes.filter(n => !offscreenNode(cam, n) && nodeVisibleAt(n, cam, meta, yearNow, gate)).sort((a, b) => keyOf(a) - keyOf(b));
  for (const n of order) {
    const selected = sel.has(n.id);
    if (n.type === "label") {                            // 标注：最先画＝先占避让格局
      if (n.pin) continue;                               // 屏幕角标注在拷贝循环外画（drawPinnedNotes）
      const [lx, ly] = project(cam, n.lon, n.lat);
      const lf = ownerAt(n, yearNow), lc = lf ? fcolor(lf) : "#2c241b", mk = noteMarkOf(n), R = NOTE_MARK_R;
      if (mk) {
        const a0 = ctx.globalAlpha;
        if (opts.strike?.has(n)) ctx.globalAlpha = a0 * 0.35;   // 轰炸在放：剪影退成底影，炸点由 drawRaids 画在部队之上
        drawNoteMark(ctx, mk, lx, ly, lc); ctx.globalAlpha = a0; field.claim({ x: lx - R - 1, y: ly - R - 1, w: 2 * R + 2, h: 2 * R + 2 });
        if (selected) { ctx.beginPath(); ctx.arc(lx, ly, R + 5, 0, 7); ctx.lineWidth = 2; ctx.strokeStyle = "#c0392b"; ctx.stroke(); }
      }
      if (!mk || String(n.名称 || "").trim()) drawNoteText(ctx, n, lx, ly, lc, selected, field);
      continue;
    }
    const [x, y] = project(cam, n.lon, n.lat);
    const s = tget(NODE_STYLE, n.type) || NODE_STYLE.city;
    const isEv = n.type === "event";
    if (isEv && evFutureAt(n.year, yearNow)) ctx.globalAlpha = 0.35;   // 未发生的事件淡显（与下方红圈同粒度＝互斥，勿改成精确比较）
    const cs = certaintyStyle(n.certainty, "node");   // 可靠性（柱B）：虚描/淡显/问号；确证＝逐位不变
    ctx.globalAlpha *= cs.alpha;                      // 记号与标签同淡（本轮迭代末统一复位 1）
    const fid = ownerAt(n, yearNow);
    const col = fid ? fcolor(fid) : (isEv ? "#b0202a" : "#555");
    drawNodeMark(ctx, n, x, y, col, cs.dash);
    if (cs.query) {                                   // 传说＝记号右上「?」浮标（白衬底，同图面文字语言）
      ctx.save(); ctx.font = "bold 9px system-ui,sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.strokeText("?", x + s.r + 3, y - s.r - 2);
      ctx.fillStyle = "#2c241b"; ctx.fillText("?", x + s.r + 3, y - s.r - 2); ctx.restore();
    }
    if (isEv && evCurrentAt(n.year, yearNow)) { ctx.beginPath(); ctx.arc(x, y, s.r + 4, 0, 7); ctx.lineWidth = 2; ctx.strokeStyle = "#b0202a"; ctx.stroke(); }
    if (selected) { ctx.beginPath(); ctx.arc(x, y, s.r + 5, 0, 7); ctx.lineWidth = 2.5; ctx.strokeStyle = "#c0392b"; ctx.stroke(); }
    if (on("labels")) {
      ctx.font = (n.type === "capital" ? "bold 14px" : "13px") + " KaiTi,楷体,serif"; ctx.textBaseline = "middle";
      const lbl = (n.type === "port" ? "⚓" : "") + (n.名称 || "");
      const w = ctx.measureText(lbl).width, h = 15;
      // 候选位：右、左、下、上；全撞则（选中除外）不画标签
      const cands = [
        { x: x + s.r + 4, y },
        { x: x - s.r - 4 - w, y },
        { x: x - w / 2, y: y + s.r + 10 },
        { x: x - w / 2, y: y - s.r - 10 }
      ];
      let pos: { x: number; y: number } | null = null;
      for (const c of cands) {
        if (field.tryPlace({ x: c.x, y: c.y - h / 2, w, h })) { pos = c; break; }
      }
      if (!pos && selected) { pos = cands[0]; field.claim({ x: pos.x, y: pos.y - h / 2, w, h }); }   // 选中恒显＋登记（后来者绕开）
      if (pos && lbl) {
        ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.strokeText(lbl, pos.x, pos.y);
        ctx.fillStyle = "#2c241b"; ctx.fillText(lbl, pos.x, pos.y);
      }
      ctx.textBaseline = "alphabetic";
    }
    ctx.globalAlpha = 1;
  }
}

/* 地点范围（radiusKm 虚线圈，对齐旧 drawNodeRanges）：按真实地理尺度画椭圆、随当年归属换色；
   视距太远（<3px）不画、放大自现；选中的地点即便当年不在场/降级隐藏也画（加深显示）。 */
export function drawNodeRanges(
  ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined,
  world: World, yearNow: number, selId?: string | null
) {
  const kpd = kmPerDeg(meta);
  for (const n of world.nodes) {
    if (!(typeof n.radiusKm === "number" && n.radiusKm > 0)) continue;
    const selected = n.id === selId;
    const st = tget(NODE_STYLE, n.type) || NODE_STYLE.city;
    const visible = activeAt(n, yearNow) && cam.degPerPx * kpd <= (RANK_KM_PX[st.rank] ?? Infinity);
    if (!visible && !selected) continue;
    const dLat = n.radiusKm / kpd;
    const cosn = lonCos(meta, n.lat);
    const [cx, cy] = project(cam, n.lon, n.lat);
    const rx = Math.abs(project(cam, n.lon + dLat / cosn, n.lat)[0] - cx);
    const ry = Math.abs(cy - project(cam, n.lon, n.lat + dLat)[1]);
    if (rx < 3 && ry < 3) continue;
    const f = ownerAt(n, yearNow) ? world.factions.find(x => x.id === ownerAt(n, yearNow)) : null;
    const col = (f && f.color) || "#667788";
    ctx.save();
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, 7);
    ctx.fillStyle = hexA(col, selected ? 0.14 : 0.08); ctx.fill();
    ctx.lineWidth = selected ? 2 : 1.4; ctx.strokeStyle = hexA(col, selected ? 0.75 : 0.45);
    ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]);
    ctx.restore();
  }
}
/** 轰炸的炸点：部队画完之后再画，否则正好被挨炸的部队盖住 */
export function drawRaids(ctx: CanvasRenderingContext2D, cam: Camera, strike: ReadonlyMap<WorldNode, number>): void {
  ctx.save(); ctx.globalAlpha = 0.95;
  for (const [n, ms] of strike) { const [x, y] = project(cam, n.lon, n.lat); drawRaid(ctx, x, y, ms); }
  ctx.restore();
}
