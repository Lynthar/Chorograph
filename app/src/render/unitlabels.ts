/* 部队标签：不带纸底，压深的阵营色字加白描边，状态词用状态色。能写进阵位条里的写进条里（兵种字与名字连成一行），
   其余只贴身放；放不下就不画，悬停或选中才看得到。地名先占位，部队标签不挤地名。 */
import { pointInPoly } from "../core/geometry.ts";
import { hexRGB } from "../core/util.ts";
import type { LabelField } from "./labels.ts";
import type { Box } from "./unitlayout.ts";

export interface UnitLabel {
  text: string;
  /** 状态词与它的颜色 */
  chip: { t: string; c: string } | null;
  col: string;
  /** 先后：大的先占位 */
  pri: number;
  /** 贴着谁放 */
  box: Box;
  /** 阵位条四角：有则先试着写进条里 */
  foot?: [number, number][] | null;
  bold?: boolean;
  /** 选中的：放不下也画在记号正下方 */
  force?: boolean;
  /** 军级与一摞的：可以多退一圈，退出去的带一小段引线 */
  far?: boolean;
}
/** 一条阵位条：glyph(at) 把兵种字画在 at（缺省条心） */
export interface BarGlyph { foot: [number, number][]; glyph: (at?: [number, number]) => void }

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
/** 阵位条沿前缘切成小段各占一块：斜着的长条整块外接盒占位会吃掉一大片空地 */
function claimBar(f: LabelField, foot: [number, number][]): void {
  const [a, b, c, d] = foot, n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 22));
  const at = (p: number[], q: number[], t: number): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  for (let i = 0; i < n; i++) {
    const ps = [at(a, b, i / n), at(a, b, (i + 1) / n), at(d, c, (i + 1) / n), at(d, c, i / n)];
    const x0 = Math.min(...ps.map(q => q[0])), y0 = Math.min(...ps.map(q => q[1]));
    f.claim({ x: x0, y: y0, w: Math.max(...ps.map(q => q[0])) - x0, h: Math.max(...ps.map(q => q[1])) - y0 });
  }
}

/** 放并画一批部队标签，返回画出来的那些（次序同放的次序）。f 缺省＝不避让。
    次序：① 带 foot 的写进条里（条心放不下沿前缘左右各挪一次）；② 没写进去的条，兵种字摆条心，条身占位；③ 其余贴身放。 */
export function placeUnitLabels(ctx: CanvasRenderingContext2D, f: LabelField | undefined, reqs: UnitLabel[], bars: BarGlyph[]): UnitLabel[] {
  const order = (a: UnitLabel, b: UnitLabel): number => +(!!b.force) - +(!!a.force) || b.pri - a.pri;
  const sorted = reqs.slice().sort(order), done = new Set<UnitLabel>(), inked = new Set<BarGlyph>(), shown: UnitLabel[] = [];
  for (const r of sorted) {
    const ft = r.foot, bar = ft ? bars.find(b => b.foot === ft) : undefined;
    if (!ft || !bar) continue;
    const w = sizeOf(ctx, r) + 15, cx = (ft[0][0] + ft[2][0]) / 2, cy = (ft[0][1] + ft[2][1]) / 2, ax = ft[1][0] - ft[0][0], ay = ft[1][1] - ft[0][1];
    for (const t of [0, -.24, .24]) {
      const x = cx + ax * t - w / 2, y = cy + ay * t - LINE_H / 2;
      const fits = [[x - 2, y], [x + w + 2, y], [x + w + 2, y + LINE_H], [x - 2, y + LINE_H]].every(q => pointInPoly(q[0], q[1], ft));
      if (!fits || (f && !f.tryPlace({ x, y, w, h: LINE_H }))) continue;
      bar.glyph([x + 6.5, y + LINE_H / 2]); drawText(ctx, r, x + 14, y);
      done.add(r); inked.add(bar); shown.push(r);
      break;
    }
  }
  for (const b of bars) if (!inked.has(b)) {
    b.glyph();
    if (f) f.claim({ x: (b.foot[0][0] + b.foot[2][0]) / 2 - 8, y: (b.foot[0][1] + b.foot[2][1]) / 2 - 8, w: 16, h: 16 });
  }
  if (f) for (const b of bars) claimBar(f, b.foot);
  for (const r of sorted) {
    if (done.has(r)) continue;
    const w = sizeOf(ctx, r), h = LINE_H, cx = (r.box.x0 + r.box.x1) / 2, cy = (r.box.y0 + r.box.y1) / 2, bw = r.box.x1 - r.box.x0, bh = r.box.y1 - r.box.y0;
    const rings = r.far ? RINGS_FAR : RINGS;
    let pos: { x: number; y: number; lead: boolean } | null = null;
    for (let ri = 0; ri < rings.length && !pos; ri++) for (const [dx, dy] of DIRS) {
      const x = cx + dx * (bw / 2 + w / 2 + rings[ri]) - w / 2, y = cy + dy * (bh / 2 + h / 2 + rings[ri]) - h / 2;
      if (!f || f.tryPlace({ x, y, w, h })) { pos = { x, y, lead: ri >= 1 }; break; }
    }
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
