/* 部队标签：不带纸底，压深的阵营色字加白描边，状态词用状态色。只贴身放；放不下就不画，悬停或选中才看得到。
   地名先占位，部队标签不挤地名。 */
import { hexRGB } from "../core/util.ts";
import type { LabelField } from "./labels.ts";
import type { Box } from "./unitlayout.ts";

export interface UnitLabel {
  text: string;
  /** 全文哪儿都放不下时改放这几个字；缺键＝放不下就不画 */
  short?: string;
  /** 状态词与它的颜色 */
  chip: { t: string; c: string } | null;
  col: string;
  /** 先后：大的先占位 */
  pri: number;
  /** 贴着谁放 */
  box: Box;
  bold?: boolean;
  /** 选中的：放不下也画在记号正下方 */
  force?: boolean;
  /** 军级与一摞的：可以多退一圈，退出去的带一小段引线 */
  far?: boolean;
}

/** 字色：阵营色压深 */
export function darkOf(col: string): string {
  const q = hexRGB(col);
  return q ? `rgb(${Math.round(q[0] * .55)},${Math.round(q[1] * .55)},${Math.round(q[2] * .55)})` : "#2c241b";
}
const fontOf = (r: UnitLabel, bold = !!r.bold): string => `${bold ? "bold " : ""}${r.bold ? 12 : 11}px KaiTi,楷体,serif`;
const DIRS: [number, number][] = [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]];
const RINGS = [3, 11], RINGS_FAR = [3, 12, 24];
const LINE_H = 14;

function sizeOf(ctx: CanvasRenderingContext2D, r: UnitLabel): number {
  ctx.save();
  ctx.font = fontOf(r); let w = ctx.measureText(r.text).width;
  if (r.chip) { ctx.font = fontOf(r, true); w += ctx.measureText(" " + r.chip.t).width; }
  ctx.restore();
  return w + 2;
}
function drawText(ctx: CanvasRenderingContext2D, r: UnitLabel, x: number, y: number): void {
  ctx.save(); ctx.font = fontOf(r); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  const ty = y + LINE_H / 2 + .5, tw = ctx.measureText(r.text).width;
  ctx.lineWidth = 3.2; ctx.strokeStyle = "rgba(255,255,255,.92)"; ctx.strokeText(r.text, x + 1, ty);
  ctx.fillStyle = darkOf(r.col); ctx.fillText(r.text, x + 1, ty);
  if (r.chip) { ctx.font = fontOf(r, true); ctx.strokeText(" " + r.chip.t, x + 1 + tw, ty); ctx.fillStyle = r.chip.c; ctx.fillText(" " + r.chip.t, x + 1 + tw, ty); }
  ctx.restore();
}
/** 放并画一批部队标签，返回画出来的那些（次序同放的次序）。f 缺省＝不避让。选中的先放，其余按 pri 从大到小贴身放 */
export function placeUnitLabels(ctx: CanvasRenderingContext2D, f: LabelField | undefined, reqs: UnitLabel[]): UnitLabel[] {
  const order = (a: UnitLabel, b: UnitLabel): number => +(!!b.force) - +(!!a.force) || b.pri - a.pri;
  const sorted = reqs.slice().sort(order), shown: UnitLabel[] = [];
  for (const q of sorted) {
    let r = q, w = sizeOf(ctx, r);
    const h = LINE_H, cx = (r.box.x0 + r.box.x1) / 2, cy = (r.box.y0 + r.box.y1) / 2, bw = r.box.x1 - r.box.x0, bh = r.box.y1 - r.box.y0;
    const rings = r.far ? RINGS_FAR : RINGS;
    const seek = (): { x: number; y: number; lead: boolean } | null => {
      for (let ri = 0; ri < rings.length; ri++) for (const [dx, dy] of DIRS) {
        const x = cx + dx * (bw / 2 + w / 2 + rings[ri]) - w / 2, y = cy + dy * (bh / 2 + h / 2 + rings[ri]) - h / 2;
        if (!f || f.tryPlace({ x, y, w, h })) return { x, y, lead: ri >= 1 };
      }
      return null;
    };
    let pos = seek();
    if (!pos && r.short) { r = { ...r, text: r.short }; w = sizeOf(ctx, r); pos = seek(); }
    if (!pos && r.force) { pos = { x: cx - w / 2, y: r.box.y1 + 3, lead: false }; if (f) f.claim({ x: pos.x, y: pos.y, w, h }); }
    if (!pos) continue;
    if (pos.lead && r.far) {
      const cl = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
      const lx = cl(cx, pos.x, pos.x + w), ly = cl(cy, pos.y, pos.y + h), sx = cl(lx, r.box.x0, r.box.x1), sy = cl(ly, r.box.y0, r.box.y1);
      ctx.save(); ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 2.8; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(lx, ly); ctx.stroke();
      ctx.strokeStyle = darkOf(r.col); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(lx, ly); ctx.stroke();
      ctx.restore();
    }
    drawText(ctx, r, pos.x, pos.y);
    shown.push(r);
  }
  return shown;
}
