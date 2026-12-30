/* 平面几何小件：射线法点在多边形内 / Andrew 单调链凸包 / Chaikin 折线平滑 / 河流曲流。
   坐标一律 [x,y]（经纬度或屏幕像素均可）。 */
import { distKm } from "./geo.ts";
import type { Meta } from "./types.ts";

export type Pt = [number, number];

/* —— 河流曲流（对齐旧 hashSeed/meander/edgeLenKm）：两端点间 14 段、垂向正弦振幅的确定性弯曲——
   渲染画折线、信息卡量沿线长共用同一条曲线，seed=from+to 保证同一条河永远同形。 */
export function hashSeed(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return h;
}
export function meander(a: { lon: number; lat: number }, b: { lon: number; lat: number }, seed: string): Pt[] {
  const N = 14, pts: Pt[] = [];
  const dx = b.lon - a.lon, dy = b.lat - a.lat, len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len, ph = hashSeed(seed);
  for (let i = 0; i <= N; i++) {
    const t = i / N, amp = Math.sin(t * Math.PI) * len * 0.14 * Math.sin(t * 6 + ph);
    pts.push([a.lon + dx * t + nx * amp, a.lat + dy * t + ny * amp]);
  }
  return pts;
}
/** 连线沿线长 km：河流按曲流折线累加（含曲流），其余按两端直线 */
export function edgeLenKm(
  meta: Meta | undefined,
  a: { lon: number; lat: number }, b: { lon: number; lat: number },
  type: string, seed: string
): number {
  if (type === "river") return polylineKm(meta, meander(a, b, seed));
  return distKm(meta, a.lon, a.lat, b.lon, b.lat);
}
/** 折线沿线长 km（自由画河道等自由折线）：逐段累加大圆里程 */
export function polylineKm(meta: Meta | undefined, pts: [number, number][]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += distKm(meta, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
  return s;
}

/** 线段落在轴对齐矩形里的那一段（Liang-Barsky 的参数区间 [t0, t1]，端点在内、贴边相切都算）；不相交＝null */
export function segClipRect(x0: number, y0: number, x1: number, y1: number,
  xMin: number, yMin: number, xMax: number, yMax: number): [number, number] | null {
  if (!isFinite(x0 + y0 + x1 + y1)) return null;   // 值也是用户数据：NaN 会让下面的比较全假=空放行
  const dx = x1 - x0, dy = y1 - y0;
  let t0 = 0, t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, x0 - xMin) && clip(dx, xMax - x0) && clip(-dy, y0 - yMin) && clip(dy, yMax - y0) ? [t0, t1] : null;
}
/** 线段与轴对齐矩形是否相交。战术烘焙「折线穿越战场即带入」用——「任一顶点在框内」会漏掉两端都在框外的横贯线
    （RDP 把长直河道简化到只剩框外顶点，2026-08 审查坐实）。 */
export function segIntersectsRect(x0: number, y0: number, x1: number, y1: number,
  xMin: number, yMin: number, xMax: number, yMax: number): boolean {
  return segClipRect(x0, y0, x1, y1, xMin, yMin, xMax, yMax) !== null;
}

/** 屏幕线段看得见的那一截（参数区间；视口外扩 pad，看不见＝null）。沿线等距布点、分段的循环一律只走这一截：
    端点坐标来自存档，一头在天边的线从头走到尾停不下来 */
export const segInView = (a: ArrayLike<number>, b: ArrayLike<number>, view: { w: number; h: number }, pad: number): [number, number] | null =>
  segClipRect(a[0], a[1], b[0], b[1], -pad, -pad, view.w + pad, view.h + pad);
/** 从 next 起每步 gap，跳到第一个不小于 to 的那一步（已经不小于＝不动）：跳过看不见的那截，相位不变 */
export const strideTo = (next: number, gap: number, to: number): number => next < to ? next + Math.ceil((to - next) / gap) * gap : next;

/** 射线法：点是否在多边形内（向右的射线每穿一条边翻转一次） */
export function pointInPoly(x: number, y: number, pts: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Andrew 单调链凸包（<3 点原样返回副本） */
export function convexHull(pts: Pt[]): Pt[] {
  if (pts.length < 3) return pts.slice();
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Pt[] = [];
  for (const pt of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], pt) <= 0) lo.pop(); lo.push(pt); }
  const up: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) { const pt = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], pt) <= 0) up.pop(); up.push(pt); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

/** 抽稀平均每个点最多比几次：正常的折线几十次；一路变窄的锯齿每次只切下一个点，不设限就随点数平方涨 */
const SIMPLIFY_WORK = 200;
/**
 * Douglas–Peucker 抽稀（迭代式，不递归——真实河网单条能有几万点，递归会爆栈）。
 * 比较次数用完了，剩下的段改成「离上一个留下的点超过容差才留」：点留得多些，偏差仍在容差之内。
 * @param pts 折线点列
 * @param tol 容差（与点同单位：导入时是度，掩膜轮廓是位图像素）；≤0 原样返回
 */
export function simplifyLine(pts: Pt[], tol: number): Pt[] {
  const n = pts.length;
  if (n < 3 || !(tol > 0)) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const t2 = tol * tol;
  const stack: number[] = [0, n - 1];
  let left = SIMPLIFY_WORK * n;
  while (stack.length) {
    const b = stack.pop()!, a = stack.pop()!;
    if (b - a < 2) continue;
    if ((left -= b - a) < 0) {
      for (let i = a + 1, k = a; i < b; i++) { const ex = pts[i][0] - pts[k][0], ey = pts[i][1] - pts[k][1]; if (ex * ex + ey * ey > t2) { keep[i] = 1; k = i; } }
      continue;
    }
    const ax = pts[a][0], ay = pts[a][1], dx = pts[b][0] - ax, dy = pts[b][1] - ay, dd = dx * dx + dy * dy;
    let best = -1, bd = 0;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax, py = pts[i][1] - ay;
      let d2: number;
      if (dd > 0) {
        let t = (px * dx + py * dy) / dd;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - t * dx, ey = py - t * dy;
        d2 = ex * ex + ey * ey;
      } else d2 = px * px + py * py;
      if (d2 > bd) { bd = d2; best = i; }
    }
    if (bd > t2 && best > 0) { keep[best] = 1; stack.push(a, best, best, b); }
  }
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** Chaikin 闭环平滑：每轮把每条边切成 1/4–3/4 两点 */
export function chaikin(loop: Pt[], it: number): Pt[] {
  for (; it > 0; it--) {
    const out: Pt[] = [];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
               [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    loop = out;
  }
  return loop;
}

/** Chaikin 开折线平滑（端点固定、不闭合）：河道等开放折线用；<3 点原样返回（无内部转角可切） */
export function chaikinOpen(pts: Pt[], it: number): Pt[] {
  for (; it > 0 && pts.length >= 3; it--) {
    const out: Pt[] = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25],
               [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}
