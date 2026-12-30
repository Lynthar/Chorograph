/* 几个圈各自够得着的那片并成一片，取它的外轮廓（纯函数，屏幕像素）：十几支炮队挨着，一圈一圈各描各的叠成一团，
   读不出「这一方打得到哪」。逐段看外侧一点有没有被别的圈盖着，盖着的不要。 */
import type { Pt } from "../core/geometry.ts";
import type { Coverage } from "./maskraster.ts";

/** 一个圈够得着的那片：名义的椭圆，里头再按掩膜的覆盖率位图（没有＝整圆）；rings＝位图坐标里的轮廓环，box＝位图在屏上的 [左, 上, 右, 下] */
export interface Reach { cx: number; cy: number; rx: number; ry: number; mask?: { cv: Coverage; rings: readonly (readonly Pt[])[]; box: readonly [number, number, number, number] } }

/** 分段多长判一次、往外侧探多远（像素）；环的外框 长 < SPECK[0] 或 宽 < SPECK[1] 的不画：坡后一小条死角描出来只是碎屑 */
const STEP = 4, PROBE = 1.5, SPECK = [24, 8] as const;

/** 沿一段线（t0 → t1，弯不过 15°；a、b＝两头）逐截交给 each，一截不长过 STEP。在 w×h 的屏外的整段跳过：放到很大时一个圈有几百万像素长，从头走到尾停不下来 */
function walk(at: (t: number) => Pt, t0: number, t1: number, a: Pt, b: Pt, w: number, h: number, each: (a: Pt, b: Pt, t: number) => void, depth = 0): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, t = (t0 + t1) / 2, done = len <= STEP;
  if (!done && !(x > -len && y > -len && x < w + len && y < h + len)) return;   // 算成 NaN 的也在这里停
  if (done || depth > 40) { each(a, b, t); return; }
  const m = at(t);
  walk(at, t0, t, a, m, w, h, each, depth + 1); walk(at, t, t1, m, b, w, h, each, depth + 1);
}

/** 够不够得着：掩膜按相邻像素中心插值再过半，与轮廓环（maskOutline）是同一条界——逐像素取的话，格子放大后两者差出半格，轮廓断成一截一截 */
function covers(r: Reach, x: number, y: number): boolean {
  const u = (x - r.cx) / r.rx, v = (y - r.cy) / r.ry;
  if (u * u + v * v > 1) return false;
  if (!r.mask) return true;
  const { cv, box: b } = r.mask, fx = (x - b[0]) / (b[2] - b[0]) * cv.w - 0.5, fy = (y - b[1]) / (b[3] - b[1]) * cv.h - 0.5;
  const i = Math.floor(fx), j = Math.floor(fy), s = fx - i, t = fy - j;
  const at = (c: number, q: number): number => c >= 0 && q >= 0 && c < cv.w && q < cv.h ? cv.cov[q * cv.w + c] : 0;
  return (at(i, j) * (1 - s) + at(i + 1, j) * s) * (1 - t) + (at(i, j + 1) * (1 - s) + at(i + 1, j + 1) * s) * t >= 0.5;
}

/** 并起来那一片的边，折线集；只出 w×h 的屏上看得见的。落在别的圈里的段不要；几个圈的边恰好重在一起时照样留着 */
export function unionOutline(rs: readonly Reach[], w: number, h: number): Pt[][] {
  const out: Pt[][] = [];
  const put = (a: Pt, b: Pt): void => {
    const p = out.at(-1), q = p && p[p.length - 1];
    if (q && q[0] === a[0] && q[1] === a[1]) p!.push(b); else out.push([a, b]);
  };
  for (const r of rs) {
    const near = rs.filter(o => o !== r && Math.abs(o.cx - r.cx) < o.rx + r.rx + PROBE && Math.abs(o.cy - r.cy) < o.ry + r.ry + PROBE);
    const lone = (x: number, y: number): boolean => !near.some(o => covers(o, x, y));
    /* 圆周：里头紧挨着的够得着，那一段才是边 */
    const on = (a: number): Pt => [r.cx + r.rx * Math.cos(a), r.cy + r.ry * Math.sin(a)], K = 2 * Math.PI / 24;
    for (let k = 0; k < 24; k++) walk(on, k * K, (k + 1) * K, on(k * K), on((k + 1) * K), w, h, (a, b, t) => {
      const c = Math.cos(t), s = Math.sin(t);
      if (covers(r, r.cx + (r.rx - PROBE) * c, r.cy + (r.ry - PROBE) * s) && lone(r.cx + (r.rx + PROBE) * c, r.cy + (r.ry + PROBE) * s)) put(a, b);
    });
    if (!r.mask) continue;
    const { cv, rings, box: b } = r.mask, sx = (b[2] - b[0]) / cv.w, sy = (b[3] - b[1]) / cv.h;
    for (const ring of rings) {
      const p = ring.map(([x, y]): Pt => [b[0] + x * sx, b[1] + y * sy]), xs = p.map(q => q[0]), ys = p.map(q => q[1]);
      const lx = Math.max(...xs) - Math.min(...xs), ly = Math.max(...ys) - Math.min(...ys);
      if (Math.max(lx, ly) < SPECK[0] || Math.min(lx, ly) < SPECK[1]) continue;
      for (let i = 1; i < p.length; i++) {
        const [x0, y0] = p[i - 1], dx = p[i][0] - x0, dy = p[i][1] - y0, len = Math.hypot(dx, dy) || 1, nx = -dy / len * PROBE, ny = dx / len * PROBE;
        walk(t => [x0 + dx * t, y0 + dy * t], 0, 1, p[i - 1], p[i], w, h, (a, c, t) => {
          const x = x0 + dx * t, y = y0 + dy * t, u = (x - r.cx) / r.rx, v = (y - r.cy) / r.ry;
          if (u * u + v * v >= 1) return;   // 圆外的那截由上面那一圈代它
          const side = covers(r, x + nx, y + ny) ? -1 : 1;   // 外侧＝自己够不着的那一侧
          if (lone(x + side * nx, y + side * ny)) put(a, c);
        });
      }
    }
  }
  return out;
}
