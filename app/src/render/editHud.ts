/* 编辑态视觉层：涂域编辑格底纹（所见即所涂）+ 笔刷光圈。
   在 drawOverlay/drawAnalysis 之后同一 ctx 上绘制（CSS 像素坐标系）。 */
import { CLIMATE_ORDER, PD } from "../core/constants.ts";
import { runsDims } from "../core/territory.ts";
import { project, viewCosK, type Camera } from "../core/projection.ts";
import { hexA } from "../core/util.ts";
import { DEFAULT_BBOX } from "../core/types.ts";
import { CLIMATE_SWATCH, zoneClimate, type ZoneField } from "../core/climzone.ts";
import type { UpliftMarks } from "../core/elev.ts";
import type { BBox, PaintLayer } from "../core/types.ts";

/** 当前编辑层的格底纹（对齐旧 drawPolitics 编辑态分支）。cells=逐格方块（旧档）;
    runs=按行程整条画（×1 后满涂层逐格画每帧几十万矩形画不动,行程数只随边界复杂度）。
    bb=图幅原点（runs 的行列相对它;2026-08-13 加参,frame 传 meta.bbox）。 */
export function drawPaintCells(ctx: CanvasRenderingContext2D, cam: Camera, layer: PaintLayer, color: string, dpr: number, pd = PD, bb: BBox = DEFAULT_BBOX, alpha = 0.15): void {
  const cells = layer.cells || [];
  const R = layer.runs;
  if (!cells.length && !R) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = hexA(color, alpha);
  for (const [lon, lat] of cells) {
    const a = project(cam, lon - pd / 2, lat + pd / 2), b = project(cam, lon + pd / 2, lat - pd / 2);
    ctx.fillRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
  }
  const dims = runsDims(R, bb);   // 解码网格与 eachPaintCenter 同一份（值也是用户数据：pd/起列/长度都要钳）
  if (dims) {
    const { pd: p, iMax, jMax } = dims, d = R!.d;
    for (let k = 0; k + 2 < d.length; k += 3) {
      const j = Math.floor(+d[k]), i0 = Math.max(-2, Math.floor(+d[k + 1])), len = Math.floor(+d[k + 2]);
      if (!(j >= -2 && j < jMax) || !isFinite(i0) || !(len > 0)) continue;
      const iEnd = Math.min(i0 + len, iMax);
      if (iEnd <= i0) continue;
      const a = project(cam, bb.lonMin + i0 * p, bb.latMin + (j + 1) * p), b = project(cam, bb.lonMin + iEnd * p, bb.latMin + j * p);
      ctx.fillRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
    }
  }
  ctx.restore();
}

/* 分区示意的行程层按 ZoneField 记忆：涂的与派生的各一组（每档一层） */
const zoneLayerMemo = new WeakMap<ZoneField, { color: string; L: PaintLayer; painted: boolean }[]>();
function zoneLayers(f: ZoneField): { color: string; L: PaintLayer; painted: boolean }[] {
  const hit = zoneLayerMemo.get(f);
  if (hit) return hit;
  const out: { color: string; L: PaintLayer; painted: boolean }[] = [], P = f.painted ? f.painted.z : null, D = f.derivedLand;
  for (const painted of [false, true]) for (let k = 1; k <= CLIMATE_ORDER.length; k++) {
    const d: number[] = [];
    for (let j = 0; j < f.rows; j++) {
      let run = -1;
      for (let i = 0; i <= f.cols; i++) {
        const q = j * f.cols + i, own = P ? !!P[q] : false;
        const on = i < f.cols && f.z[q] === k && own === painted && (painted || !D || !!D[q]);   // 派生只画陆上
        if (on && run < 0) run = i; else if (!on && run >= 0) { d.push(j, run, i - run); run = -1; }
      }
    }
    if (d.length) out.push({ color: CLIMATE_SWATCH[zoneClimate(k)!], L: { runs: { pd: f.pd, d } }, painted });
  }
  zoneLayerMemo.set(f, out);
  return out;
}
/** 气候分区示意（地形工具「气候」页）：涂的分区色重、派生的初稿色浅（只画陆上），未涂处不画 */
export function drawClimZones(ctx: CanvasRenderingContext2D, cam: Camera, f: ZoneField, dpr: number): void {
  for (const z of zoneLayers(f)) drawPaintCells(ctx, cam, z.L, z.color, dpr, f.pd, f.bb, z.painted ? 0.32 : 0.14);
}

/* 造山 / 造盆地涂了还没应用的目标（core/elev.upliftDraftMarks）：山暖色、盆地冷色、被擦掉的已应用目标灰色。数据色，不走界面令牌 */
const UPLIFT_MARK: Record<"peak" | "floor" | "erase", { color: string; alpha: number }> = {
  peak: { color: "#c2571b", alpha: 0.42 }, floor: { color: "#1f6fb5", alpha: 0.42 }, erase: { color: "#3a3a3a", alpha: 0.34 }
};
/** 待应用目标的示意：三类格半透明色块，每片连通区在块心标目标米数（▲ 峰高 / ▽ 盆底 / 擦）。只在高程页的造山 / 造盆地两态下由帧循环调 */
export function drawUpliftDraft(ctx: CanvasRenderingContext2D, cam: Camera, marks: UpliftMarks, grid: { bb: BBox; step: number }, dpr: number): void {
  for (const k of ["erase", "floor", "peak"] as const)
    if (marks.runs[k].length) drawPaintCells(ctx, cam, { runs: { pd: grid.step, d: marks.runs[k] } }, UPLIFT_MARK[k].color, dpr, grid.step, grid.bb, UPLIFT_MARK[k].alpha);
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.font = '700 12px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  for (const L of marks.labels) {
    const [x, y] = project(cam, L.lon, L.lat);
    if (x < -40 || y < -20 || x > cam.w + 40 || y > cam.h + 20) continue;
    const t = L.kind === "peak" ? `▲ ${Math.round(L.m)} m` : L.kind === "floor" ? `▽ ${Math.round(L.m)} m` : "擦";
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(252,250,244,.92)"; ctx.strokeText(t, x, y);
    ctx.fillStyle = L.kind === "erase" ? "#2b2620" : UPLIFT_MARK[L.kind].color; ctx.fillText(t, x, y);
  }
  ctx.restore();
}

/** 笔刷光圈：rDeg=盘半径（度）＝(R+0.5)×格边度数，由调用方经 core/brush 折算（2026-08-12 起
    档位是物理尺度不是格数，故环、涂改盘、播撒盘、读数四处一律从同一个 R 派生，免各自换算漂移） */
export function drawBrushRing(ctx: CanvasRenderingContext2D, cam: Camera, x: number, y: number,
  rDeg: number, erase: boolean, dpr: number): void {
  /* 作用区=度空间正圆（brushCells 按格计圆），投影纵横比差 1/cos——环画椭圆如实标示：
     横=r·cos、纵=r（旧正圆取横向半径，高纬纵向低估 cos 倍，lat38° 约差 21%）。
     环是纯预览：小于屏幕下限时整体放大到可辨（保持椭圆比例），**实际涂宽不变**——
     真值看 fprops 读数；深色实描衬底让浅色虚线在繁杂地形上仍可辨（2026-08-26 R4-#9①）。 */
  const cosK = viewCosK(cam);
  let rx = rDeg / cam.degPerPx * cosK, ry = rDeg / cam.degPerPx;
  const MIN_R = 6;   // 屏幕半径下限（CSS px）：总览下 3px 的环落在地形上等于盲画
  if (ry < MIN_R) { rx *= MIN_R / ry; ry = MIN_R; }
  rx = Math.max(3, rx);
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, 7);
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(28,32,40,.45)";
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = erase ? "rgba(192,57,43,.9)" : "rgba(220,230,240,.8)";
  ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

/** 框选矩形（对齐旧 drawBoxSelect）；坐标为 CSS 像素 */
export function drawSelectBox(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, dpr: number): void {
  ctx.save();
  ctx.scale(dpr, dpr);
  const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  ctx.fillStyle = "rgba(202,164,90,.12)"; ctx.fillRect(x, y, w, h);
  ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(160,120,40,.9)";
  ctx.setLineDash([5, 4]); ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
  ctx.restore();
}
