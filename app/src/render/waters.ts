/* 水名，与选中那片水的描边。 */
import { EDGE_STYLE } from "../core/constants.ts";
import { simplifyLine, type Pt } from "../core/geometry.ts";
import { project, type Camera } from "../core/projection.ts";
import { namedWaters, type Waters } from "../core/waters.ts";
import type { Meta } from "../core/types.ts";
import type { LabelField } from "./labels.ts";
import { maskOutline } from "./maskraster.ts";

const NAME_FONT = "italic 14px KaiTi,楷体,serif", NAME_INK = EDGE_STYLE.river.color, NAME_EDGE = "rgba(255,255,255,.85)";
/** 屏上不到这么宽的水不写名字（px，按同面积的方块算） */
const NAME_MIN_PX = 24;
/** 名字写在标点格上方这么远（px）：正好让开那里的「水面 N」 */
const NAME_UP_PX = 16;

export function drawWaterNames(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, w: Waters, field: LabelField): void {
  if (!meta || !(meta.waters || []).length) return;
  ctx.save();
  ctx.font = NAME_FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round"; ctx.lineWidth = 3;
  ctx.strokeStyle = NAME_EDGE; ctx.fillStyle = NAME_INK;
  for (const q of namedWaters(meta, w)) {
    if (Math.sqrt(q.n) * w.grid.step / cam.degPerPx < NAME_MIN_PX) continue;
    const [x, y0] = project(cam, q.lon, q.lat), y = y0 - NAME_UP_PX, tw = ctx.measureText(q.name).width;
    if (x < -tw || y < -12 || x > cam.w + tw || y > cam.h + 12 || !field.tryPlace({ x: x - tw / 2, y: y - 7.5, w: tw, h: 15 })) continue;
    ctx.strokeText(q.name, x, y); ctx.fillText(q.name, x, y);
  }
  ctx.restore();
}

/** 选中的那片水：岸线上一道泥金光晕。描边按水体记一份，坐标是网格格数 */
let ring: { lab: Int32Array; b: number; path: Path2D } | null = null;
export function drawWaterSel(ctx: CanvasRenderingContext2D, cam: Camera, w: Waters, b: number): void {
  const { bb, step, cols, rows } = w.grid, lab = w.bodies.lab;
  if (!ring || ring.lab !== lab || ring.b !== b) {
    const path = new Path2D();
    for (const p of maskOutline({ w: cols, h: rows, cov: Float32Array.from(lab, v => (v === b ? 1 : 0)) })) {
      const pts: Pt[] = [];
      for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
      const q = simplifyLine(pts, 0.1);
      path.moveTo(q[0][0], q[0][1]);
      for (let i = 1; i < q.length - 1; i++) path.lineTo(q[i][0], q[i][1]);
      path.closePath();
    }
    ring = { lab, b, path };
  }
  const [x0, y0] = project(cam, bb.lonMin, bb.latMin), [x1, y1] = project(cam, bb.lonMin + cols * step, bb.latMin + rows * step), p = new Path2D();
  p.addPath(ring.path, new DOMMatrix([(x1 - x0) / cols, 0, 0, (y1 - y0) / rows, x0, y0]));
  ctx.save();
  ctx.strokeStyle = "rgba(202,164,90,.6)"; ctx.lineWidth = 5; ctx.lineJoin = "bevel";
  ctx.stroke(p);
  ctx.restore();
}
