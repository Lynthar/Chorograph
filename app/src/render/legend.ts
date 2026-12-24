/* 图例块（2026-07 特化·相位批）：只画进导出 PNG,不上画布。内容自动取图内**当刻**实际出现的——
   在场派系、在场部队的形状（约定了含义的）、读法与状态、图上用到的可靠性档位;全空=不画。
   ⚠ 四行同一口径「这一帧真出现的」(2026-07-29 收口:原兵种取全体部队、状态取全时段用过的,
   于是长平相位0 的图例里列着 t7 才入场的辎重)。代价=各帧图例高矮不一,如实即可。
   右下角锚、宣纸底衬同比例尺;色调恒定不随主题（同「出图垫纸色」裁决:产物不随主题变）。
   坐标系=CSS 像素（调用方先按 DPR scale,同 drawOverlay 之约）。 */
import { CERTAINTY, CERTAINTY_ORDER, MARK_SHAPES, NOTE_MARKS, UNIT_STATUS } from "../core/constants.ts";
import { activeAt } from "../core/time.ts";
import { tget } from "../core/util.ts";
import { unitPos, unitShape, unitStateAt } from "../core/units.ts";
import { drawMark, drawStateIcon } from "./units.ts";
import { drawNoteMark, noteMarkOf } from "./notemarks.ts";
import { layerOn } from "./overlay.ts";
import type { MarkShape, Meta, NoteMark, World } from "../core/types.ts";

const ROW = 17, PADX = 9, PADY = 8, SW = 24, MARGIN = 12;
const UNIT_GREY = "#6b6b6b";

/** 图例条目（纯函数，可测）：**这一帧真出现的**——当刻在场 × 该层真的画得出来。
    ⚠ 「真出现」两个条件缺一不可：此前只判「当刻在场」，于是关掉部队层导出一张纯地形图，
    PNG 右下角照样列着兵种与状态行——与它自己立的口径自相矛盾。层门一律走 layerOn（含 tacOnly）。
    · 派系：涂域(politics)／地点归属色(nodes)／部队记号色(units) 任一层开着就还看得见
    · 形状：在场部队用到的、且在设置里约定了含义的（没约定的不知道该写什么）；units 层
    · 读法（填充＝兵力、深浅＝士气）：有在场部队就列；状态：有小图标的几档；units 层
    · 战场记号：在场标注带的；nodes 总门与 notes 子门
    · 可靠性：地点记号虚描要 nodes 层，连线虚描要该线型自己的层 */
export function legendItems(world: World, T: number, layers?: Record<string, boolean>, meta?: Meta) {
  const on = (id: string) => layerOn(layers, meta, id);
  const facsVisible = on("politics") || on("nodes") || on("units");
  const facs = facsVisible ? (world.factions || []).filter(f => activeAt(f, T)) : [];
  const live = on("units") ? (world.units || []).filter(u => unitPos(u, T)) : [];   // 未入场/已离场的部队不进图例
  const names = (meta || world.meta || {}).markNames || {};
  const used = new Set(live.map(unitShape));
  const shapes = (Object.keys(MARK_SHAPES) as MarkShape[]).filter(k => used.has(k) && names[k]).map(k => ({ shape: k, name: names[k]! }));
  const stats = [...new Set(live.map(u => unitStateAt(u, T) || ""))].filter(s => { const d = tget(UNIT_STATUS, s); return d && !d.old; });
  const seen = new Set(on("nodes") && on("notes") ? (world.nodes || []).filter(n => activeAt(n, T)).map(noteMarkOf) : []);
  const marks = (Object.keys(NOTE_MARKS) as NoteMark[]).filter(k => seen.has(k));
  const certs = CERTAINTY_ORDER.filter(k =>
    (on("nodes") && (world.nodes || []).some(n => n.certainty === k && activeAt(n, T))) ||
    (world.edges || []).some(e => e.certainty === k && activeAt(e, T) && on(e.type)));
  return { facs, shapes, units: live.length > 0, stats, marks, certs };
}

/** reserveBottom=右下角已被屏幕角标注占去的高度（pinnedStackH）——图例据此上抬让位。
    layers/meta 传当帧的图层态：图例只列真画得出来的东西（见 legendItems）。 */
export function drawLegend(g: CanvasRenderingContext2D, world: World, T: number, cssW: number, cssH: number,
  reserveBottom = 0, layers?: Record<string, boolean>, meta?: Meta): void {
  const { facs, shapes, units, stats, marks, certs } = legendItems(world, T, layers, meta);
  const rows: { label: string; draw: (x: number, y: number) => void }[] = [];
  for (const f of facs) rows.push({ label: f.名称 || f.id, draw: (x, y) => {
    g.fillStyle = f.color || "#888"; g.fillRect(x, y - 5, 14, 10);
    g.strokeStyle = "rgba(60,48,30,.5)"; g.lineWidth = 1; g.strokeRect(x, y - 5, 14, 10);
  } });
  /** 迷你记号（同部队记号的画法；不属哪个派系＝灰） */
  const mini = (x: number, y: number, shape: MarkShape, fill = 1, k = 1, r = 5.5): void => drawMark(g, x, y, r, { shape, col: UNIT_GREY, fill, k, st: null, sel: false });
  for (const s of shapes) rows.push({ label: s.name, draw: (x, y) => mini(x + 8, y, s.shape) });
  if (units) {
    rows.push({ label: "填充：兵力（当前 ÷ 满编）", draw: (x, y) => mini(x + 8, y, "sq", .5) });
    rows.push({ label: "深浅：士气", draw: (x, y) => { mini(x + 5, y, "sq", 1, 1, 4.5); mini(x + 17, y, "sq", 1, .35, 4.5); } });
  }
  /* 状态按记号角上的小图标列（旧档的对峙没有图标，只写在标签的状态词上，不用解码） */
  for (const st of stats) rows.push({ label: UNIT_STATUS[st].名, draw: (x, y) => drawStateIcon(g, x + 8, y, st, 6.5) });
  for (const k of marks) rows.push({ label: NOTE_MARKS[k].名, draw: (x, y) => drawNoteMark(g, k, x + 8, y, UNIT_GREY, 6.5) });
  /* 可靠性（柱B）：图内真出现的档位才列——「诚实性」要在图上说得出，读图人才知道虚线不是别的意思 */
  for (const k of certs) rows.push({ label: CERTAINTY[k].名, draw: (x, y) => {
    g.save();
    g.globalAlpha = CERTAINTY[k].alpha;
    g.strokeStyle = "#4a4238"; g.lineWidth = 1.6; g.setLineDash(CERTAINTY[k].edgeDash); g.lineCap = "butt";
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + 16, y); g.stroke(); g.setLineDash([]);
    if (CERTAINTY[k].query) {
      g.font = "bold 9px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = "#3a2f1d"; g.fillText("?", x + 8, y - 6);
    }
    g.restore();
  } });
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
    r.draw(x0 + PADX, y);
    g.fillStyle = "#3a2f1d"; g.font = "11px system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";   // 行样绘制可能改字体/对齐——每行画标签前复位
    g.fillText(r.label, x0 + PADX + SW, y);
  });
  g.restore();
}
