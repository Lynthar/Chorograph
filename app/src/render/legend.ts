/* 图例块（2026-07 特化·相位批）：只画进导出 PNG,不上画布。内容自动取图内**当刻**实际出现的——
   在场派系、在场部队的兵种与状态、图上用到的可靠性档位;全空=不画。
   ⚠ 四行同一口径「这一帧真出现的」(2026-07-29 收口:原兵种取全体部队、状态取全时段用过的,
   于是长平相位0 的图例里列着 t7 才入场的辎重)。代价=各帧图例高矮不一,如实即可。
   右下角锚、宣纸底衬同比例尺;色调恒定不随主题（同「出图垫纸色」裁决:产物不随主题变）。
   坐标系=CSS 像素（调用方先按 DPR scale,同 drawOverlay 之约）。 */
import { ALL_KINDS, CERTAINTY, CERTAINTY_ORDER, UNIT_STATUS } from "../core/constants.ts";
import { activeAt } from "../core/time.ts";
import { tget } from "../core/util.ts";
import { unitPos, unitStatusAt } from "../core/units.ts";
import { ROUT_FILL } from "./units.ts";
import { layerOn } from "./overlay.ts";
import type { Meta, World } from "../core/types.ts";

const ROW = 17, PADX = 9, PADY = 8, SW = 24, MARGIN = 12;
const UNIT_GREY = "#6b6b6b";

/** 图例条目（纯函数，可测）：**这一帧真出现的**——当刻在场 × 该层真的画得出来。
    ⚠ 「真出现」两个条件缺一不可：此前只判「当刻在场」，于是关掉部队层导出一张纯地形图，
    PNG 右下角照样列着兵种与状态行——与它自己立的口径自相矛盾。层门一律走 layerOn（含 tacOnly）。
    · 派系：涂域(politics)／地点归属色(nodes)／部队框色(units) 任一层开着就还看得见
    · 兵种·状态：units 层
    · 可靠性：地点记号虚描要 nodes 层，连线虚描要该线型自己的层 */
export function legendItems(world: World, T: number, layers?: Record<string, boolean>, meta?: Meta) {
  const on = (id: string) => layerOn(layers, meta, id);
  const facsVisible = on("politics") || on("nodes") || on("units");
  const facs = facsVisible ? (world.factions || []).filter(f => activeAt(f, T)) : [];
  const live = on("units") ? (world.units || []).filter(u => unitPos(u, T)) : [];   // 未入场/已离场的部队不进图例
  const kinds = [...new Set(live.map(u => u.kind))].filter(k => tget(ALL_KINDS, k));
  const stats = [...new Set(live.map(u => unitStatusAt(u, T) || ""))].filter(s => tget(UNIT_STATUS, s));
  const certs = CERTAINTY_ORDER.filter(k =>
    (on("nodes") && (world.nodes || []).some(n => n.certainty === k && activeAt(n, T))) ||
    (world.edges || []).some(e => e.certainty === k && activeAt(e, T) && on(e.type)));
  return { facs, kinds, stats, certs };
}

/** reserveBottom=右下角已被屏幕角标注占去的高度（pinnedStackH）——图例据此上抬让位。
    layers/meta 传当帧的图层态：图例只列真画得出来的东西（见 legendItems）。 */
export function drawLegend(g: CanvasRenderingContext2D, world: World, T: number, cssW: number, cssH: number,
  reserveBottom = 0, layers?: Record<string, boolean>, meta?: Meta): void {
  const { facs, kinds, stats, certs } = legendItems(world, T, layers, meta);
  const rows: { label: string; draw: (x: number, y: number) => void }[] = [];
  for (const f of facs) rows.push({ label: f.名称 || f.id, draw: (x, y) => {
    g.fillStyle = f.color || "#888"; g.fillRect(x, y - 5, 14, 10);
    g.strokeStyle = "rgba(60,48,30,.5)"; g.lineWidth = 1; g.strokeRect(x, y - 5, 14, 10);
  } });
  /** 迷你单位框（同部队标准框的形制；不属哪个派系＝灰底）。rout＝溃退的白底虚边 */
  const miniBox = (x: number, y: number, glyph: string, rout: boolean): void => {
    g.fillStyle = rout ? ROUT_FILL : UNIT_GREY; g.strokeStyle = rout ? UNIT_GREY : "#ffffff"; g.lineWidth = 1.2;
    if (rout) g.setLineDash([3, 2]);
    g.fillRect(x, y - 5.5, 16, 11); g.strokeRect(x, y - 5.5, 16, 11); g.setLineDash([]);
    g.fillStyle = rout ? UNIT_GREY : "#ffffff"; g.font = "bold 8px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(glyph, x + 8, y + 0.5);
  };
  for (const k of kinds) rows.push({ label: ALL_KINDS[k].名, draw: (x, y) => miniBox(x, y, ALL_KINDS[k].glyph, false) });
  /* 状态只列记号上有专门画法的：交战＝外面一圈红框（阵位条是前缘外一道红线）、溃退＝白底虚边；对峙只写在标签的状态词上，不用解码 */
  if (stats.includes("battle")) rows.push({ label: UNIT_STATUS.battle.名, draw: (x, y) => {
    miniBox(x + 2, y, "", false);
    g.strokeStyle = UNIT_STATUS.battle.color; g.lineWidth = 1.2; g.strokeRect(x, y - 7.5, 20, 15);
  } });
  if (stats.includes("rout")) rows.push({ label: UNIT_STATUS.rout.名, draw: (x, y) => miniBox(x, y, "", true) });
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
