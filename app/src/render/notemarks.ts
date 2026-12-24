/* 战场记号：带 mark 键的标注（起火 / 沉没 / 阵亡 / 轰炸），剪影画在锚点上、文字在右边。画在 −8..8 的格子里。 */
import { NOTE_MARKS } from "../core/constants.ts";
import { tget } from "../core/util.ts";
import { bombPath, burst, RAID_CYCLE_MS, RAID_MS, tick, type FireRun } from "./fire.ts";
import type { NoteMark, WorldNode } from "../core/types.ts";

/** 记号的半径，与文字左缘离锚点的距离（px） */
export const NOTE_MARK_R = 8, NOTE_MARK_DX = 13;
export const FLAME = "#d9661c";
const PAPER = "#fbf7ea";

/** 标注带的记号；屏幕角标注不画记号，认不得的值当没有 */
export function noteMarkOf(n: WorldNode): NoteMark | null {
  return n.type === "label" && !n.pin && tget(NOTE_MARKS, n.mark) ? n.mark! : null;
}
/** 播放时推一帧轰炸记号（参数与返回同 render/fire.fireTick，毫秒数是这一轮的） */
export const strikeTick = (run: FireRun<WorldNode>, nodes: readonly WorldNode[], T: number, now: number): Map<WorldNode, number> =>
  tick(run, nodes, n => noteMarkOf(n) === "strike", T, now, RAID_MS, RAID_CYCLE_MS);
/** 火苗的外形（起火记号与部队「起火」状态的小图标同一份） */
export function flamePath(c: CanvasRenderingContext2D): void {
  c.beginPath(); c.moveTo(0.6, -7.8); c.bezierCurveTo(1.4, -4.2, 5.6, -2.4, 5.6, 2); c.bezierCurveTo(5.6, 5.6, 3, 7.4, 0, 7.4); c.bezierCurveTo(-3, 7.4, -5.6, 5.4, -5.6, 2);
  c.bezierCurveTo(-5.6, -0.6, -4, -2, -3.2, -4); c.bezierCurveTo(-2.4, -2.8, -1.8, -2.4, -1, -2.4); c.bezierCurveTo(-0.2, -4, -0.4, -6, 0.6, -7.8); c.closePath();
}
/** 描一遍剪影；edge＝外扩多少 px（纸色衬边那一遍用） */
function glyph(c: CanvasRenderingContext2D, k: NoteMark, col: string, edge: number): void {
  c.strokeStyle = c.fillStyle = col;
  const solid = (): void => { c.fill(); if (edge) { c.lineWidth = edge * 2; c.stroke(); } };
  const line = (w: number): void => { c.lineWidth = w + edge * 2; c.stroke(); };
  if (k === "fire") {
    flamePath(c); solid();
    if (!edge) { c.beginPath(); c.moveTo(0.2, 6.6); c.bezierCurveTo(-2.6, 6, -2.4, 3, 0.2, 0.8); c.bezierCurveTo(2.8, 3, 2.6, 6, 0.2, 6.6); c.closePath(); c.fillStyle = PAPER; c.fill(); }
  } else if (k === "sunk") {   // 翘起的船尾没进水里
    c.beginPath(); c.moveTo(-5.2, 2.4); c.lineTo(1.9, -7.6); c.lineTo(5.4, -2.9); c.lineTo(1.7, 2.4); c.closePath(); solid();
    for (const y of [3.4, 6.6]) {
      c.beginPath(); c.moveTo(-7.6, y);
      for (let x = -7.6; x < 7.5; x += 3.8) { c.quadraticCurveTo(x + 0.95, y - 2, x + 1.9, y); c.quadraticCurveTo(x + 2.85, y + 2, x + 3.8, y); }
      line(1.6);
    }
  } else if (k === "strike") {   // 正往左下落的炸弹（炸点的星芒在 drawNoteMark 里补）
    c.save(); c.translate(1.8, -2.4); c.rotate(0.55); c.scale(0.92, 0.92); bombPath(c); solid(); c.restore();
  } else {   // 斜插在土里的剑
    c.save(); c.translate(0.6, 5.4); c.rotate(0.3);
    c.beginPath(); c.moveTo(-1.5, -8.4); c.lineTo(1.5, -8.4); c.lineTo(0.9, 0.8); c.lineTo(-0.9, 0.8); c.closePath(); solid();
    c.beginPath(); c.moveTo(-3.6, -8.8); c.lineTo(3.6, -8.8); line(2);
    c.beginPath(); c.moveTo(0, -9); c.lineTo(0, -11.8); line(1.7);
    c.beginPath(); c.arc(0, -12.6, 1.35, 0, 7); solid(); c.restore();
    c.beginPath(); c.moveTo(-7, 7); c.quadraticCurveTo(-0.4, 2.8, 6.4, 7); c.closePath(); c.fill(); line(1.8);
  }
}
/** 在 (x, y) 画一个记号，半径 R；起火恒用火色，其余用 col */
export function drawNoteMark(ctx: CanvasRenderingContext2D, k: NoteMark, x: number, y: number, col: string, R = NOTE_MARK_R): void {
  ctx.save(); ctx.translate(x, y); ctx.scale(R / 8, R / 8); ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (k === "strike") burst(ctx, [-3.6, 5], 0.72);
  glyph(ctx, k, PAPER, 1.6); glyph(ctx, k, k === "fire" ? FLAME : col, 0);
  ctx.restore();
}
