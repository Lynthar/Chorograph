/* 政治层（自 overlay.ts 原样拆出，行为不变）：涂域边界环（marching squares，
   缓存按层对象+平滑档）→ 实线填充；无涂域时按当年归属节点凸包推导（≥3 点）；
   显式 territory 多边形＝虚线影响范围。 */
import { activeAt, headsAt, ownerAt, paintLayersAt } from "../core/time.ts";
import { project, viewCosK, type Camera } from "../core/projection.ts";
import { territoryLoops, paintStep } from "../core/territory.ts";
import { convexHull, type Pt } from "../core/geometry.ts";
import { hexA } from "../core/util.ts";
import type { LabelField, LabelRect } from "./labels.ts";
import type { Faction, Meta, PaintLayer, World, WorldNode } from "../core/types.ts";

/* 每层的边界环按平铺数组记（[经, 纬, 经, 纬…]）连同各环的外框 [经小, 纬小, 经大, 纬大]：整国涂域的图上环有几十万个点，
   逐帧逐点 project() 再攒成数组是叠加层里最重的一项。投影在画的地方就地算，式子与 core/projection.project 逐字相同 */
interface LoopSet { smooth: number; flat: Float64Array[]; box: Float64Array[] }
const LOOP_CACHE = new WeakMap<object, LoopSet>();
function loopSet(loops: Pt[][], smooth: number): LoopSet {
  const flat: Float64Array[] = [], box: Float64Array[] = [];
  for (const lp of loops) {
    const a = new Float64Array(lp.length * 2);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < lp.length; i++) {
      const x = lp[i][0], y = lp[i][1];
      a[i * 2] = x; a[i * 2 + 1] = y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    flat.push(a); box.push(Float64Array.of(x0, y0, x1, y1));
  }
  return { smooth, flat, box };
}
/** 整环离屏多远就不进路径（px）：描边半宽 1.2 再留一点抗锯齿的余量 */
const LOOP_PAD = 3;
/** 判「贴着图廓经度」的容差（度）：环在图廓上的点就是图廓经度本身，平滑只在两个同为图廓经度的点间取加权和 */
const SEAM_EPS = 1e-6;
/** 涂域环首算的逐帧额度：每层首算要扫整张地图格网，层多的外来档一帧算完会冻住页面。
    spent 累计本帧首算耗时、done 计本帧算了几层，达 ms 后余下未缓存的层留到下一帧（skipped 计数，调用方据此续画）；
    至少算完一层才判额度＝每帧必前进（地形先吃掉整帧时间也不会饿死）。ms＝Infinity 即一次算全（出图要完整）。 */
export interface LoopBudget { ms: number; spent: number; done: number; skipped: number }
/** 一个派系的名字想写在哪：x / y＝疆域最大那一块（或据点围出的范围）的中心，box＝它在屏上的外框 [左, 上, 右, 下]，size＝它的屏上面积（px²）；
    dots＝只有一两个据点，范围是示意的圆斑、不拿它的大小筛名字 */
export interface FactionLabel { f: Faction; x: number; y: number; box: [number, number, number, number]; size: number; dots?: true }
/** 名字一行占的高（px）与基线以上的部分 */
const NAME_H = 17, NAME_UP = 13;
/**
 * 写派系名：楷体描白。疆域大的先挑地方，中心被占了就在自己疆域的外框之内挪一两行，都占着、或疆域在屏上还没有名字大就不写。
 * 地名与部队标签已经占过位（field），地点与部队的记号另记在 marks 里：名字不压它们。
 * 派系自己说了不写的（noName）不写，选中也一样。
 * @param selId 选中的派系：放不下也写
 */
export function drawFactionLabels(ctx: CanvasRenderingContext2D, labels: readonly FactionLabel[], field: LabelField, marks: LabelField, selId?: string | null): void {
  if (!labels.length) return;
  ctx.font = "bold 15px KaiTi,楷体,serif"; ctx.textAlign = "center";
  for (const l of labels.filter(q => (q.f.名称 || "").trim() && q.f.noName !== true).sort((a, b) => b.size - a.size)) {
    const name = l.f.名称!, w = ctx.measureText(name).width, d = w / 2 + 14, picked = l.f.id === selId;
    if (!picked && !l.dots && l.size < w * NAME_H) continue;
    const rect = (x: number, y: number): LabelRect => ({ x: x - w / 2, y: y - NAME_UP, w, h: NAME_H });
    let at: [number, number] | null = null;
    for (const [dx, dy] of [[0, 0], [0, -20], [0, 20], [-d, 0], [d, 0], [0, -40], [0, 40], [-d, -20], [d, -20], [-d, 20], [d, 20]]) {
      const x = l.x + dx, y = l.y + dy;
      if ((dx || dy) && (x < l.box[0] || x > l.box[2] || y - NAME_UP < l.box[1] || y > l.box[3])) continue;
      if (marks.free(rect(x, y)) && field.tryPlace(rect(x, y))) { at = [x, y]; break; }
    }
    if (!at && picked) { at = [l.x, l.y]; field.claim(rect(l.x, l.y)); }
    if (!at) continue;
    ctx.lineWidth = 4; ctx.strokeStyle = "rgba(255,255,255,.78)"; ctx.strokeText(name, at[0], at[1]);
    ctx.fillStyle = hexA(l.f.color || "#888", 0.95); ctx.fillText(name, at[0], at[1]);
  }
  ctx.textAlign = "start";
}
/** 没涂疆域的派系，范围由哪些地点围出来：指定了影响范围的按那份清单，否则是当刻归它的地点 */
export function rangeNodes(world: World, f: Faction, T: number): WorldNode[] {
  return (f.territory
    ? (f.territory as string[]).map(id => world.nodes.find(n => n.id === id)).filter((n): n is WorldNode => !!n)
    : world.nodes.filter(n => n.type !== "event" && ownerAt(n, T) === f.id)
  ).filter(n => activeAt(n, T));
}
/** 派系当刻在疆域层上画成什么：涂了疆域的是当年生效的各层，没涂的是围出范围的那些地点；什么都不画＝null。画它与图例同读 */
export function realmAt(world: World, f: Faction, T: number): { paint: PaintLayer[]; nodes?: undefined } | { nodes: WorldNode[]; paint?: undefined } | null {
  if (!activeAt(f, T)) return null;
  if (f.paint && f.paint.length) {   // 有涂域的势力：当年无生效层（或层里一格没涂）＝当年无疆域
    const paint = paintLayersAt(f, T).filter(L => (L.cells && L.cells.length) || (L.runs && L.runs.d && L.runs.d.length));
    return paint.length ? { paint } : null;
  }
  const nodes = rangeNodes(world, f, T);
  return nodes.length ? { nodes } : null;
}
/** 各派系的疆域当刻填什么颜色：附庸填最上层宗主的（一眼看出谁和谁是一家），边界与名字照旧用自己的。画它与图例同读 */
export function realmFills(world: World, T: number): Map<string, string> {
  const heads = headsAt(world.factions, T), own = new Map(world.factions.map(f => [f.id, f.color || "#888"]));
  return new Map([...heads].map(([id, head]) => [id, own.get(head)!]));
}
/** 画各派系的疆域（填色与边界）；名字不在这里写，返回给 drawFactionLabels，等地名与部队占完位再写 */
export function drawFactions(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined, world: World, yearNow: number, smooth = 2, budget?: LoopBudget): FactionLabel[] {
  const names: FactionLabel[] = [], fills = realmFills(world, yearNow);
  for (const f of world.factions) {
    const realm = realmAt(world, f, yearNow), col = f.color || "#888", fill = fills.get(f.id) || col;
    if (!realm) continue;
    if (realm.paint) {
      /* 涂绘疆域：全部层的环并进一条路径 evenodd 填充（内环成洞），标签落在最大环质心（对齐旧 drawPolitics） */
      let big: Float64Array | null = null, labMax = -1;
      const k = 1 / cam.degPerPx, cosk = viewCosK(cam), cx = cam.w / 2, cy = cam.h / 2, sh = cam.lonShift || 0;
      const bbx = (meta || {}).bbox, seam = !!bbx && (meta || {}).worldModel !== "flat" && bbx.lonMax - bbx.lonMin >= 360 - SEAM_EPS;
      const vis: Float64Array[] = [];
      let touch = false;
      ctx.beginPath();
      for (const L of realm.paint) {
        let c = LOOP_CACHE.get(L);
        if (!c || c.smooth !== smooth) {
          if (budget && budget.done && budget.spent >= budget.ms) { budget.skipped++; if (!c) continue; }   // 额度用完：旧平滑档的先画着，没有的下一帧补
          else {
            const t0 = budget ? performance.now() : 0;
            c = loopSet(territoryLoops(L, (meta || {}).bbox, smooth, paintStep(meta)), smooth); LOOP_CACHE.set(L, c);   // 层整体传入＝cells/runs 双认（读旧写新）
            if (budget) { budget.spent += performance.now() - t0; budget.done++; }
          }
        }
        for (let li = 0; li < c.flat.length; li++) {
          const a = c.flat[li], b = c.box[li];
          if (a.length / 2 > labMax) { labMax = a.length / 2; big = a; }   // 标签认最大的环，在不在屏上都算
          /* 整环在屏外：不进路径。闭合的环框不住屏幕就填不到屏上，描边也够不着 */
          if (cx + (b[2] + sh - cam.lon0) * k * cosk < -LOOP_PAD || cx + (b[0] + sh - cam.lon0) * k * cosk > cam.w + LOOP_PAD
            || cy - (b[1] - cam.lat0) * k < -LOOP_PAD || cy - (b[3] - cam.lat0) * k > cam.h + LOOP_PAD) continue;
          ctx.moveTo(cx + (a[0] + sh - cam.lon0) * k * cosk, cy - (a[1] - cam.lat0) * k);
          for (let i = 2; i < a.length; i += 2) ctx.lineTo(cx + (a[i] + sh - cam.lon0) * k * cosk, cy - (a[i + 1] - cam.lat0) * k);
          ctx.closePath();
          vis.push(a);
          if (seam && (b[0] <= bbx!.lonMin + SEAM_EPS || b[2] >= bbx!.lonMax - SEAM_EPS)) touch = true;
        }
      }
      ctx.fillStyle = hexA(fill, 0.18); ctx.fill("evenodd");
      if (touch) {   // 整球图：环贴着 ±180° 图廓走的段是图幅接缝、不是边界，描边跳过（填充照旧）
        const onSeam = (x: number) => Math.abs(x - bbx!.lonMin) < SEAM_EPS || Math.abs(x - bbx!.lonMax) < SEAM_EPS;
        ctx.beginPath();
        for (const a of vis) {
          const n = a.length / 2;
          ctx.moveTo(cx + (a[0] + sh - cam.lon0) * k * cosk, cy - (a[1] - cam.lat0) * k);
          for (let q = 1; q <= n; q++) {
            const i = (q % n) * 2, x = cx + (a[i] + sh - cam.lon0) * k * cosk, y = cy - (a[i + 1] - cam.lat0) * k;
            if (onSeam(a[i]) && onSeam(a[((q - 1) % n) * 2])) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
        }
      }
      ctx.lineWidth = 2.4; ctx.strokeStyle = hexA(col, 0.85); ctx.stroke();
      if (big) {   // 标签落在最大环的质心（投影后各点的平均）
        let sx = 0, sy = 0, a2 = 0, px = cx + (big[big.length - 2] + sh - cam.lon0) * k * cosk, py = cy - (big[big.length - 1] - cam.lat0) * k;
        const box: FactionLabel["box"] = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = 0; i < big.length; i += 2) {
          const x = cx + (big[i] + sh - cam.lon0) * k * cosk, y = cy - (big[i + 1] - cam.lat0) * k;
          sx += x; sy += y; a2 += px * y - x * py; px = x; py = y;
          if (x < box[0]) box[0] = x; if (x > box[2]) box[2] = x; if (y < box[1]) box[1] = y; if (y > box[3]) box[3] = y;
        }
        names.push({ f, x: sx / labMax, y: sy / labMax, box, size: Math.abs(a2) / 2 });
      }
      continue;
    }
    /* 无涂域：据点凸包近似；影响范围（territory）虚线淡显 */
    const pts = realm.nodes.map(n => project(cam, n.lon, n.lat));
    const influence = !!f.territory;
    let cx = 0, cy = 0;
    if (pts.length >= 3) {
      const hull = convexHull(pts as Pt[]);
      ctx.beginPath(); hull.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath();
      ctx.fillStyle = hexA(fill, influence ? 0.10 : 0.18); ctx.fill();
      ctx.lineWidth = influence ? 2 : 2.6; ctx.strokeStyle = hexA(col, influence ? 0.55 : 0.8);
      if (influence) ctx.setLineDash([6, 4]);
      ctx.stroke(); ctx.setLineDash([]);
      hull.forEach(p => { cx += p[0]; cy += p[1]; }); cx /= hull.length; cy /= hull.length;
      const xs = hull.map(p => p[0]), ys = hull.map(p => p[1]);
      names.push({ f, x: cx, y: cy, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        size: Math.abs(hull.reduce((s, p, i) => { const q = hull[(i + 1) % hull.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2 });
    } else {
      /* 1–2 个据点：画圆斑示意（对齐旧退化分支），标签抬高 30px */
      for (const p of pts) {
        ctx.beginPath(); ctx.arc(p[0], p[1], 26, 0, 7);
        ctx.fillStyle = hexA(fill, 0.16); ctx.fill();
        ctx.lineWidth = 1.6; ctx.strokeStyle = hexA(col, 0.5); ctx.stroke();
      }
      cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      cy = pts.reduce((s, p) => s + p[1], 0) / pts.length - 30;
      names.push({ f, x: cx, y: cy, box: [cx - 60, cy - 60, cx + 60, cy + 60], size: Math.PI * 26 * 26, dots: true });
    }
  }
  return names;
}
