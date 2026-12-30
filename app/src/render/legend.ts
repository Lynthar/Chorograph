/* 图例：屏上「层」面板那份与出图右下角那块同一份条目、同一套图样，只列图上这一刻真出现的——在场 × 该层真的画得出来。
   屏上的列得全；出图的只列派系、部队读法、战场记号与可靠性。图样一律调画图的那几支函数，别照着再画一遍。
   坐标系＝CSS 像素；纸底墨色恒定、不随界面主题变。 */
import { CERTAINTY, CERTAINTY_ORDER, EDGE_STYLE, hasTacMap, MARK_SHAPES, NODE_STYLE, NODE_TYPES, NOTE_MARKS, OP_KIND, UNIT_STATUS } from "../core/constants.ts";
import { activeAt, headsAt, opVisibleAt, ownerAt } from "../core/time.ts";
import { tget } from "../core/util.ts";
import { isModern, nodeVisionKm, radarKmOf, unitFacingAt, unitFactionAt, unitFireKmAt, unitFootKmAt, unitMainAt, idxAt, unitRadarKmAt, unitShape, unitStateAt, unitVisionKmAt } from "../core/units.ts";
import { detectedBy } from "../core/viewshed.ts";
import type { Camera } from "../core/projection.ts";
import { drawEdges, drawOp, edgeFaction } from "./edges.ts";
import { realmAt, realmFills } from "./factions.ts";
import { CONTOUR } from "./material.ts";
import { drawNodeMark, drawTacBadge, NODE_RANGE_DASH, nodeVisibleAt, pinnedAt, tacBadgeBox } from "./nodes.ts";
import { drawPeakMark } from "./spots.ts";
import { drawBarBody, drawMark, drawStateIcon, RING_DASH, type RingKind } from "./units.ts";
import { drawNoteMark, noteMarkOf } from "./notemarks.ts";
import { layerOn } from "./overlay.ts";
import type { SightRes } from "../worker/routeProto.ts";
import type { Edge, MarkShape, Meta, NoteMark, Op, Unit, World, WorldNode } from "../core/types.ts";

/** 一行的高、图样那一格的宽（px）：图样画在以格子左端中点为原点的 SW × ROW 里 */
export const ROW = 17, SW = 24;
/** 屏上图例一格的宽高与图样的落点（px）：四周留边，都城那样大的记号才不被切；y 在像素正中，落在像素缝上＝一倍屏上官道的双线糊成一条 */
export const CELL = { w: SW + 2, h: ROW + 5, x: 3, y: (ROW + 6) / 2 };
const PADX = 9, PADY = 8, MARGIN = 12;
const UNIT_GREY = "#6b6b6b", EVENT_RED = "#b0202a", INK = "#4a4238";

/** 光看世界数据看不出来的两样：哪些飞机被看见了、屏上这一帧标没标出山顶 */
export interface LegendSeen { detect?: ReadonlyMap<string, SightRes[]>; peaks?: boolean }

/** 图例条目（纯函数）：这一刻真出现的——当刻在场 × 该层画得出来（层门一律走 layerOn，含只在战术图上有的那几层）。不看缩放：放大才出的地点照列（山顶除外）。
    派系＝画出来的东西里有归它的或取了它颜色的，画不画、取谁的颜色都问画它的那几支函数；shapes＝约定了含义的形状，plain＝没约定的；可靠性：地点的虚描要地点层，连线的要该线型自己的层 */
export function legendItems(world: World, T: number, layers?: Record<string, boolean>, meta?: Meta, seen: LegendSeen = {}) {
  const on = (id: string) => layerOn(layers, meta, id);
  const nodes = (world.nodes || []).filter(n => activeAt(n, T)), edges = (world.edges || []).filter(e => activeAt(e, T) && on(e.type));
  const here = (world.units || []).filter(u => idxAt(u, T) >= 0), live = on("units") ? here : [];   // 未入场/已离场的部队不进图例
  const names = (meta || world.meta || {}).markNames || {};
  const used = (Object.keys(MARK_SHAPES) as MarkShape[]).filter(k => live.some(u => unitShape(u) === k));
  const stats = [...new Set(live.map(u => unitStateAt(u, T) || ""))].filter(s => { const d = tget(UNIT_STATUS, s); return d && !d.old; });
  const marked = nodes.filter(n => !(n.type === "label" && n.pin) && nodeVisibleAt(n, MINI, meta, T, { layers, editing: true }));   // editing＝不看缩放；屏幕角标注另画
  const noted = new Set(marked.map(noteMarkOf)), types = new Set(marked.map(n => tget(NODE_STYLE, n.type) ? n.type : "city"));
  const opsNow: Op[] = on("arrows") ? [...(world.ops || []).filter(o => activeAt(o, T)), ...(world.nodes || []).flatMap(n => n.type === "event" ? (n.ops || []).filter(o => opVisibleAt(n, o, T)) : [])] : [];
  const realms = on("politics") ? (world.factions || []).flatMap(f => { const r = realmAt(world, f, T); return r ? [{ f, r }] : []; }) : [];
  const ranged = on("range") ? nodes.filter(n => (n.radiusKm as number) > 0) : [];
  const ringed = (open: boolean, u: (u: Unit) => boolean, n: (n: WorldNode) => boolean) => open ? { units: here.filter(u), nodes: nodes.filter(n) } : { units: [], nodes: [] };
  const ring: Record<RingKind, { units: Unit[]; nodes: WorldNode[] }> = {
    fire: ringed(on("ranges"), u => unitFireKmAt(u, T) > 0, n => (n.ranges || []).some(r => +r.km > 0)),
    vision: ringed(on("vision"), u => unitVisionKmAt(u, T) > 0, n => nodeVisionKm(n) > 0),
    radar: ringed(on("radar") && isModern(meta), u => unitRadarKmAt(u, T) > 0, n => radarKmOf(n) > 0)
  };
  const rings = Object.values(ring), pinned = on("notes") ? nodes.filter(n => pinnedAt(n, T)) : [];
  const whose = new Set<string | null | undefined>([
    ...realms.map(x => x.f.id), ...edges.map(edgeFaction), ...opsNow.map(o => o.side),
    ...[...marked, ...pinned, ...ranged, ...rings.flatMap(r => r.nodes)].map(n => ownerAt(n, T)),
    ...[...live, ...rings.flatMap(r => r.units)].map(u => unitFactionAt(u, T))
  ]);
  const heads = headsAt(world.factions || [], T), nameOf = new Map((world.factions || []).map(f => [f.id, f.名称 || f.id])), fills = realmFills(world, T);
  for (const { f } of realms) whose.add(heads.get(f.id));   // 附庸的疆域填的是宗主的颜色：宗主自己图上没东西也要列
  return {
    facs: (world.factions || []).filter(f => whose.has(f.id)).map(f => ({ id: f.id, name: f.名称 || f.id, color: f.color || "#888", fill: fills.get(f.id)!, lord: heads.get(f.id) === f.id ? null : nameOf.get(heads.get(f.id)!)! })), units: live.length > 0, gear: live.some(u => unitMainAt(u, T)?.gear), stats,
    shapes: used.filter(k => names[k]).map(k => ({ shape: k, name: names[k]! })), plain: used.filter(k => !names[k]),
    marks: (Object.keys(NOTE_MARKS) as NoteMark[]).filter(k => noted.has(k)),
    certs: CERTAINTY_ORDER.filter(k => marked.some(n => n.certainty === k) || edges.some(e => e.certainty === k)),
    guess: (["hull", "reach"] as const).filter(k => realms.some(({ f, r }) => r.nodes && !!f.territory === (k === "reach"))),
    nodeTypes: NODE_TYPES.filter(t => t !== "label" && types.has(t)),
    tacEv: types.has("event") && nodes.some(hasTacMap),
    edges: Object.keys(EDGE_STYLE).filter(t => edges.some(e => e.type === t)),
    ops: (Object.keys(OP_KIND) as Op["kind"][]).filter(k => opsNow.some(o => o.kind === k)),
    foot: live.some(u => unitFootKmAt(u, T)) ? isModern(meta) ? "zone" as const : "line" as const : null,
    arrow: live.some(u => unitFacingAt(meta, u, T) != null),
    rings: (Object.keys(ring) as RingKind[]).filter(k => ring[k].units.length + ring[k].nodes.length),
    detect: live.some(u => detectedBy(seen.detect?.get(u.id)).length > 0),
    nodeRange: ranged.length > 0,
    contour: on("terrain") && on("contour"),
    peaks: on("spots") && !!seen.peaks
  };
}

/** 图例的一行。id 认得出「同一行、同一个样子」（颜色也在里头），draw 把图样画在以 (x, y) 为左端中点的格子里 */
export interface LegendRow { id: string; label: string; draw: (g: CanvasRenderingContext2D, x: number, y: number) => void }
/** 只有一格图样大的画面，与一条横贯它的线：线型与作战线拿它走真正的画法 */
const MINI: Camera = { lon0: 0, lat0: 0, degPerPx: 1, w: SW, h: ROW, flat: true };
const mini = (g: CanvasRenderingContext2D, x: number, y: number, body: () => void): void => { g.save(); g.translate(x, y - ROW / 2); body(); g.restore(); };
const inMini = (o: Partial<World>): World => ({ meta: {}, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], ...o }) as World;

/** 条目 → 一行行。full＝屏上那份；出图的只列派系、部队读法、战场记号与可靠性 */
export function legendRows(it: ReturnType<typeof legendItems>, full: boolean): LegendRow[] {
  const rows: LegendRow[] = [];
  const add = (id: string, label: string, draw: LegendRow["draw"]): void => { rows.push({ id, label, draw }); };
  const mark = (g: CanvasRenderingContext2D, x: number, y: number, shape: MarkShape, fill = 1, k = 1, r = 5.5): void => drawMark(g, x, y, r, { shape, col: UNIT_GREY, fill, k, st: null, sel: false });
  for (const f of it.facs) add(`f:${f.id}:${f.color}:${f.fill}`, f.lord ? `${f.name}（附庸：${f.lord}）` : f.name, (g, x, y) => {
    g.fillStyle = f.fill; g.fillRect(x, y - 5, 14, 10);
    g.strokeStyle = f.lord ? f.color : "rgba(60,48,30,.5)"; g.lineWidth = f.lord ? 2.4 : 1; g.strokeRect(x, y - 5, 14, 10);
  });
  if (full) {
    for (const k of it.guess) add("g:" + k, k === "hull" ? "实线框：没涂疆域的派系，按地点围出来" : "虚线框：影响范围", (g, x, y) => {
      g.beginPath(); g.rect(x + 1, y - 5, 18, 10); g.fillStyle = "rgba(107,107,107,.15)"; g.fill();
      g.strokeStyle = UNIT_GREY; g.lineWidth = 2; g.setLineDash(k === "hull" ? [] : [6, 4]); g.stroke(); g.setLineDash([]);
    });
    for (const t of it.nodeTypes) add("n:" + t, NODE_STYLE[t].名 + (t === "event" ? "（红圈＝正在发生）" : t === "port" ? "（名字前带 ⚓）" : ""),
      (g, x, y) => drawNodeMark(g, t, x + 10, y, t === "event" ? EVENT_RED : UNIT_GREY));
    if (it.tacEv) add("tacEv", "事件点右下的小图纸：已有战术图", (g, x, y) => { const b = tacBadgeBox(0, 0); drawTacBadge(g, x + 10 - (b.x0 + b.x1) / 2, y - (b.y0 + b.y1) / 2, EVENT_RED); });
    for (const t of it.edges) add("e:" + t, EDGE_STYLE[t].名, (g, x, y) => mini(g, x, y, () =>
      drawEdges(g, MINI, {}, inMini({ edges: [{ type: t, pts: [[-10, 0], [9, 0]] } as Edge] }), 0, new Map(), {}, null, undefined)));
    for (const k of it.ops) add("o:" + k, OP_KIND[k].名 + (k === "defense" ? "（带齿的一侧是正面）" : k === "supply" ? "（小箭头＝补给流向）" : ""),
      (g, x, y) => mini(g, x, y, () => drawOp(g, MINI, { kind: k, pts: [[-10, 0], [k === "attack" ? 4 : 9, 0]] }, inMini({}))));
  }
  for (const s of it.shapes) add("s:" + s.shape, s.name, (g, x, y) => mark(g, x + 8, y, s.shape));
  if (full && it.plain.length) add("p:" + it.plain, "形状：含义在设置「部队记号」里约定", (g, x, y) => it.plain.forEach((k, i) => mark(g, x + 4 + i * 8, y, k, 1, 1, 3.4)));
  if (it.units) {
    add(it.gear ? "fillGear" : "fill", `填充：兵力${it.gear ? "或装备" : ""}（当前 ÷ 满编）`, (g, x, y) => mark(g, x + 8, y, "sq", .5));
    add("depth", "深浅：士气", (g, x, y) => { mark(g, x + 5, y, "sq", 1, 1, 4.5); mark(g, x + 17, y, "sq", 1, .35, 4.5); });
  }
  /* 状态按记号角上的小图标列（旧档的对峙没有图标，只写在标签的状态词上，不用解码） */
  for (const st of it.stats) add("st:" + st, UNIT_STATUS[st].名, (g, x, y) => drawStateIcon(g, x + 8, y, st, 6.5));
  if (full) {
    if (it.arrow) add("arrow", "箭头：朝向", (g, x, y) => mini(g, x, y, () => {
      g.strokeStyle = g.fillStyle = UNIT_GREY; g.lineWidth = 2; g.beginPath(); g.moveTo(3, ROW / 2); g.lineTo(13, ROW / 2); g.stroke();
      g.beginPath(); g.moveTo(20, ROW / 2); g.lineTo(12, ROW / 2 - 4.5); g.lineTo(12, ROW / 2 + 4.5); g.closePath(); g.fill();
    }));
    if (it.foot) add("foot:" + it.foot, it.foot === "zone" ? "方框：防区" : "粗线：阵形的正面", (g, x, y) =>
      drawBarBody(g, [[x + 1, y - 4], [x + 19, y - 4], [x + 19, y + 5], [x + 1, y + 5]], UNIT_GREY, null, false, it.foot === "line", 1));
  }
  for (const k of it.marks) add("m:" + k, NOTE_MARKS[k].名, (g, x, y) => drawNoteMark(g, k, x + 8, y, UNIT_GREY, 6.5));
  if (full) {
    const dashed = (g: CanvasRenderingContext2D, cx: number, y: number, dash: number[], fill = false): void => {
      g.beginPath(); g.arc(cx, y, 8, 0, 7); if (fill) { g.fillStyle = "rgba(107,107,107,.12)"; g.fill(); }
      g.strokeStyle = UNIT_GREY; g.lineWidth = 1.2; g.setLineDash(dash); g.stroke(); g.setLineDash([]);
    };
    /* 三种圈：虚线是半径，里头实线围着够得着的地方（被地形挡住的缺一角）；选中的火力圈在那里画斜纹 */
    const reach = (k: RingKind): LegendRow["draw"] => (g, x, y) => {
      const cx = x + 10;
      dashed(g, cx, y, RING_DASH[k]);
      g.save();
      g.beginPath(); g.moveTo(cx + 1, y); g.arc(cx, y, 5.2, .5, 5.3); g.closePath();
      g.fillStyle = "rgba(107,107,107,.2)"; g.fill(); g.lineWidth = 1; g.stroke();
      if (k === "fire") { g.clip(); g.beginPath(); for (let d = -9; d <= 9; d += 4.5) { g.moveTo(cx + d - 6, y - 6); g.lineTo(cx + d + 6, y + 6); } g.stroke(); }
      g.restore();
    };
    for (const k of it.rings) add("r:" + k, { fire: "火力圈（选中的画斜纹）", vision: "视野圈", radar: "雷达圈" }[k], reach(k));
    if (it.detect) add("detect", "探测圈：飞机被他派看见", (g, x, y) => { mark(g, x + 10, y, "tri", 1, 1, 3.6); dashed(g, x + 10, y, RING_DASH.vision); });
    if (it.nodeRange) add("range", "地点范围", (g, x, y) => dashed(g, x + 10, y, NODE_RANGE_DASH, true));
  }
  /** 可靠性的一行：线上的虚实与问号。确证＝实线，只在图上有别的档时才值得说 */
  const cert = (k: string, name: string, c: { alpha: number; edgeDash: number[]; query: boolean }): void => add("c:" + k, name, (g, x, y) => {
    g.save();
    g.globalAlpha = c.alpha;
    g.strokeStyle = INK; g.lineWidth = 1.6; g.setLineDash(c.edgeDash); g.lineCap = "butt";
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + 16, y); g.stroke(); g.setLineDash([]);
    if (c.query) {
      g.font = "bold 9px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = "#3a2f1d"; g.fillText("?", x + 8, y - 6);
    }
    g.restore();
  });
  if (full && it.certs.length) cert("sure", "确证", { alpha: 1, edgeDash: [], query: false });
  for (const k of it.certs) cert(k, CERTAINTY[k].名, CERTAINTY[k]);
  if (full && it.contour) add("contour", `等高线（每第 ${CONTOUR.index} 条加粗）`, (g, x, y) => {
    g.strokeStyle = `rgb(${CONTOUR.color})`;
    for (const [dy, w] of [[-5, .9], [0, 1.8], [5, .9]]) { g.lineWidth = w; g.beginPath(); g.moveTo(x + 1, y + dy); g.lineTo(x + 19, y + dy); g.stroke(); }
  });
  if (full && it.peaks) add("peaks", "高点（米）", (g, x, y) => drawPeakMark(g, x + 10, y));
  return rows;
}

/** 出图右下角那块。reserveBottom＝右下角已被屏幕角标注占去的高度（pinnedStackH），图例据此上抬让位；layers / meta 传当帧的图层态 */
export function drawLegend(g: CanvasRenderingContext2D, world: World, T: number, cssW: number, cssH: number,
  reserveBottom = 0, layers?: Record<string, boolean>, meta?: Meta): void {
  const rows = legendRows(legendItems(world, T, layers, meta), false);
  if (!rows.length) return;
  g.save();
  g.font = "11px system-ui,sans-serif";
  let wMax = 0;
  for (const r of rows) wMax = Math.max(wMax, g.measureText(r.label).width);
  const W = PADX * 2 + SW + wMax, H = PADY * 2 + rows.length * ROW;
  const x0 = cssW - W - MARGIN, y0 = Math.max(MARGIN, cssH - H - MARGIN - reserveBottom);
  g.fillStyle = "rgba(246,239,220,.85)"; g.fillRect(x0, y0, W, H);
  g.strokeStyle = "rgba(90,74,38,.5)"; g.lineWidth = 1; g.strokeRect(x0, y0, W, H);
  rows.forEach((r, i) => {
    const y = y0 + PADY + i * ROW + ROW / 2;
    r.draw(g, x0 + PADX, y);
    g.fillStyle = "#3a2f1d"; g.font = "11px system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";   // 行样绘制可能改字体/对齐——每行画标签前复位
    g.fillText(r.label, x0 + PADX + SW, y);
  });
  g.restore();
}
