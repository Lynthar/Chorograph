/* 选中的折线（自由折线的连线、作战线）上的把手：折点一个圆点，够长的段正中一个小点（拖它添一个折点）。
   画与点同读 lineHandles：看得见哪几个，就只点得中哪几个。 */
import { projectSeq, visibleWorldCopies, type Camera } from "../core/projection.ts";
import type { Edge, Meta, Op } from "../core/types.ts";

/** 折点之间至少隔这么远才各出一个把手；段长过 MID_PX 才在正中出小点；点中的半径 */
const GAP_PX = 24, MID_PX = 48, HIT_PX = 8;

/** 一个把手。k＝管哪个折点（mid＝在它前面添一个）；lo / hi＝前后相邻两个把手各管的折点，到头了就是 k 自己。
    密的折线缩小看时只出一部分把手，lo 与 hi 之间没出把手的点跟着 k 走 */
export interface LineHandle { x: number; y: number; k: number; lo: number; hi: number; mid: boolean }

/** 这条线在这台相机下的全部把手，折点在前、小点在后；开火线恒是直的，只有两头 */
export function lineHandles(cam: Camera, line: Edge | Op): LineHandle[] {
  const p = projectSeq(cam, line.pts!), n = p.length, far = (i: number, j: number): number => Math.hypot(p[i][0] - p[j][0], p[i][1] - p[j][1]);
  const see = [0];
  for (let k = 1; k < n - 1; k++) if (far(k, see[see.length - 1]) >= GAP_PX && far(k, n - 1) >= GAP_PX) see.push(k);
  see.push(n - 1);
  const out: LineHandle[] = see.map((k, i) => ({ x: p[k][0], y: p[k][1], k, lo: see[i - 1] ?? k, hi: see[i + 1] ?? k, mid: false }));
  if ((line as Op).kind !== "fire") for (let k = 1; k < n; k++)
    if (far(k - 1, k) >= MID_PX) out.push({ x: (p[k - 1][0] + p[k][0]) / 2, y: (p[k - 1][1] + p[k][1]) / 2, k, lo: k - 1, hi: k, mid: true });
  return out;
}

/** 光标下的把手：折点先于小点，同类取近的 */
export function pickLineHandle(cam: Camera, meta: Meta | undefined, line: Edge | Op, x: number, y: number): LineHandle | null {
  let best: LineHandle | null = null, bd = HIT_PX;
  for (const lonShift of visibleWorldCopies(cam, meta)) for (const h of lineHandles({ ...cam, lonShift }, line)) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d < bd && !(h.mid && best && !best.mid)) { bd = d; best = h; }
  }
  return best;
}

/** 画一条线的全部把手。河画出来是柔化过的，折点不在河线上：另用淡虚线把折点连起来 */
export function drawLineHandles(ctx: CanvasRenderingContext2D, cam: Camera, line: Edge | Op): void {
  ctx.save();
  ctx.fillStyle = "#fbf7ea"; ctx.strokeStyle = "#3a2f22";
  if ((line as Edge).type === "river") {
    ctx.globalAlpha = 0.45; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    ctx.beginPath(); projectSeq(cam, line.pts!).forEach(([x, y], i) => { if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const h of lineHandles(cam, line).reverse()) {   // 折点压在小点上面
    ctx.globalAlpha = h.mid ? 0.75 : 1; ctx.lineWidth = h.mid ? 1 : 1.6;
    ctx.beginPath(); ctx.arc(h.x, h.y, h.mid ? 2.6 : 4, 0, 7); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}
