/* 连线与作战线（自 overlay.ts 原样拆出，行为不变）：
   河流三层描边（选中红晕/白衬底/河蓝；真宽过门槛的段由地形渲染器当水画，见 render/rivers）、官道双线、轨道黑白相间、商路紫点线、工事墨石齿线（2026-07 特化柱B）；
   作战线 攻势=末端实心箭头 / 防线=行进方向左侧齿线（reverse 翻面）。 */
import { EDGE_STYLE, RANK_KM_PX, certaintyStyle } from "../core/constants.ts";
import { tget } from "../core/util.ts";
import { activeAt, opVisibleAt } from "../core/time.ts";
import { project, projectSeq, viewCosK, type Camera } from "../core/projection.ts";
import { kmPerDeg } from "../core/geo.ts";
import { meander, segInView, strideTo } from "../core/geometry.ts";
import { RIVER_WATER_PX, riverGeom, riverSD, riverWidest, type RiverGeom, type TerrainRivers } from "./rivers.ts";
import { MEANDER_LAM_MAX, meanderFade, meanderLamM } from "./meander.ts";
import { FP_CORE, FP_KW, OP_W, RIV_WIDTH } from "../core/constants.ts";
import { waterMask } from "../core/elev.ts";
import type { Grid } from "../core/grid.ts";
import { drawFireLine, drawFireShot } from "./fire.ts";
import type { LabelField } from "./labels.ts";
import type { Edge, Meta, Op, World, WorldNode } from "../core/types.ts";

/* —— 河流描边（经典曲流河 + 自由画河共用）：三层描边（选中红晕/白衬底/河蓝） ——
   riverWpx：widthM 米→像素，放大自然变宽；真宽不足底宽时按底宽画（riverFloorPx），缩小的图上大河仍比支流粗；
   无 widthM 时三层宽度与旧值 9/5/2.6 逐位一致。导出供 pickEdge 拾取走廊同源。 */
export function riverWpx(meta: Meta | undefined, cam: Camera, e: Edge): number {
  const wm = +(e.widthM as number) || 0;
  if (!(wm > 0)) return 2.6;
  const kmpp = kmPerDeg(meta) * cam.degPerPx;
  return Math.max(riverFloorPx(wm, kmpp), wm / 1000 / kmpp);
}
/** 底宽开始随缩放收细、收到底的两档（km/像素）：地点中档隐去的那一档起，到只剩大城那一档止 */
export const RIVER_FAR_KM: readonly [number, number] = [RANK_KM_PX[2], RANK_KM_PX[1]];
/** 收到底之后最粗的河画多宽（px）· 细过多少的河段不画也不拾取（px） */
export const RIVER_FAR_PX = 1.6, RIVER_MIN_PX = 0.25;
const tierPx = (wm: number): number => 1 + 1.6 * Math.min(1, Math.max(0, Math.log10(wm / 10) / 2));
/** 底宽（px）：到 RIVER_FAR_KM[0] 为止按水面宽分档（10 m 以下 1 px、1000 m 以上 2.6 px，对数插值）；再缩小就改按河在屏上的真宽分档
    （千分之一像素以下 0、十分之一像素以上 RIVER_FAR_PX），两者按缩放的对数渐变——一个像素几十公里时还按两三个像素画，满图是上百公里宽的河 */
export function riverFloorPx(wm: number, kmpp: number): number {
  const near = tierPx(wm), [k0, k1] = RIVER_FAR_KM;
  if (!(kmpp > k0)) return near;
  const s = Math.min(1, Math.log(kmpp / k0) / Math.log(k1 / k0)), far = RIVER_FAR_PX * Math.min(1, Math.max(0, Math.log10(wm / kmpp) / 2));
  return near + s * (far - near);
}
/** 这么宽的河段画不画（绘制与拾取同判）：细过 RIVER_MIN_PX 的只剩抗锯齿的一点灰，看不见的东西不许点得中 */
export const riverDrawn = (px: number): boolean => px >= RIVER_MIN_PX;
/** 河头收尖的长度（px）：有逐点宽的河，上游那头不接别的河也不在水里的，线宽在这段里从零长到满（短河至多收一半长） */
export const RIVER_HEAD_PX = 32;
/** 自由折线河按画法柔化（与曲流）后的折线（rivers.riverGeom）与逐点的画宽、真宽（px）：绘制与拾取同用；g＝逐点判水面的真宽（度，与地形渲染器比同一个门槛）。
    真宽封顶在 widthM（它不计河口展宽）：只用来判线还是水面，展宽那一截推不过门槛 */
export function riverShape(meta: Meta | undefined, cam: Camera, e: Edge): { pts: [number, number][]; px: number[]; tp: number[]; g: number[] } {
  const wm = +(e.widthM as number) || 0, kmpp = kmPerDeg(meta) * cam.degPerPx, pm = 1 / 1000 / kmPerDeg(meta) / cam.degPerPx, wx = riverWidest(e);
  const G = riverGeom(meta, e, meanderFade(wx * pm) > 0 && nearView(cam, projectSeq(cam, e.pts!), meanderPad(wx, pm)));
  const S = G.m ? meanderView(meta, cam, G) : G, px: number[] = [], tp: number[] = [];
  for (let k = 0; k < S.pts.length; k++) {
    const w = S.w[k];
    tp.push(w > 0 ? Math.min(w, wm > 0 ? wm : w) * pm : 0); px.push(w > 0 ? Math.max(riverFloorPx(w, kmpp), w * pm) : 2.6);
  }
  return { pts: S.pts, px, tp, g: S.g };
}
/** 曲流离底线的最远处（px）：平底半宽封顶，外加最长的一个波长的余量（点距、柔化） */
const meanderPad = (wM: number, pm: number): number => (FP_CORE * FP_KW * wM / RIV_WIDTH * 1000 + MEANDER_LAM_MAX * meanderLamM(wM)) * pm + 16;
/** 折线外框外扩 pad 后碰不碰得到屏幕 */
function nearView(cam: Camera, pp: [number, number][], pad: number): boolean {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pp) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 + pad >= 0 && x0 - pad <= cam.w && y1 + pad >= 0 && y0 - pad <= cam.h;
}
/* 原始折线的外框，经度按与前一点的最短经差接成连续的（同 projectSeq）、记成相对首点的经差：[经差小, 经差大, 纬小, 纬大]。
   每次现算（一条河几十个点），不记忆——点列可以被原地改 */
const BOX = new Float64Array(4);
function rawBox(pts: [number, number][], flat: boolean): Float64Array {
  let d = 0, d0 = 0, d1 = 0, y0 = pts[0][1], y1 = y0;
  for (let k = 1; k < pts.length; k++) {
    let s = pts[k][0] - pts[k - 1][0]; if (!flat) s = ((s + 180) % 360 + 360) % 360 - 180;
    d += s; if (d < d0) d0 = d; if (d > d1) d1 = d;
    const y = pts[k][1]; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  BOX[0] = d0; BOX[1] = d1; BOX[2] = y0; BOX[3] = y1;
  return BOX;
}
/** 自由折线河连同曲流的最远横移，再外扩 extra（px），碰不碰得到屏幕上的矩形 [x0, x1] × [y0, y1]。柔化后的底线落在原始折线的外框里，
    所以碰不到＝画出来的中线一定在矩形外：绘制与拾取先拿它裁，免得为看不见、点不到的河算一遍形状 */
export function riverNear(meta: Meta | undefined, cam: Camera, e: Edge, extra: number, x0: number, y0: number, x1: number, y1: number): boolean {
  const pts = e.pts!, B = rawBox(pts, cam.flat), k = 1 / cam.degPerPx, kx = k * viewCosK(cam), X = project(cam, pts[0][0], pts[0][1])[0];
  const pad = meanderPad(riverWidest(e), 1 / 1000 / kmPerDeg(meta) / cam.degPerPx) + 1 + extra, cy = cam.h / 2;
  return X + B[1] * kx + pad >= x0 && X + B[0] * kx - pad <= x1 && cy - (B[2] - cam.lat0) * k + pad >= y0 && cy - (B[3] - cam.lat0) * k - pad <= y1;
}
/** 曲流按本帧缩放渐入：逐点偏移乘 meanderFade(河的屏幕真宽)；整段不弯（含离屏幕超过最大横移的底线段）的点都在底线上，换回稀疏的底线点。
    宽到画成水面的点恒是满幅（MEANDER_FADE_WPX 的门），与地形渲染器读的满幅曲线是同一条 */
function meanderView(meta: Meta | undefined, cam: Camera, G: RiverGeom): { pts: [number, number][]; w: number[]; g: number[] } {
  const { base, bw, bg, M } = G.m!, kmpp = cam.degPerPx * kmPerDeg(meta), fOf = (w: number): number => meanderFade(w / 1000 / kmpp);
  const bp = projectSeq(cam, base), pad = meanderPad(M.wmax, 1 / 1000 / kmpp), on = new Uint8Array(base.length);
  for (let j = 0; j < base.length - 1; j++) on[j] = nearView(cam, [bp[j], bp[j + 1]], pad) ? 1 : 0;
  const n = M.pts.length, fAt = (i: number): number => on[M.seg[i]] ? fOf(M.w[i]) : 0;
  const pts: [number, number][] = [], w: number[] = [], g: number[] = [];
  for (let i = 0; i < n;) {
    const f = fAt(i);
    if (f > 0) {
      pts.push(f >= 1 ? M.pts[i] : [M.bx[i] + f * (M.pts[i][0] - M.bx[i]), M.by[i] + f * (M.pts[i][1] - M.by[i])]); w.push(M.w[i]); g.push(G.g[i]);
      i++; continue;
    }
    let b = i;
    while (b + 1 < n && !(fAt(b + 1) > 0)) b++;
    pts.push([M.bx[i], M.by[i]]); w.push(M.w[i]); g.push(G.g[i]);
    for (let j = M.seg[i] + 1; j <= M.seg[b]; j++) if (M.U[j] > M.u[i] && M.U[j] < M.u[b]) { pts.push(base[j]); w.push(bw[j]); g.push(bg[j]); }
    if (b > i) { pts.push([M.bx[b], M.by[b]]); w.push(M.w[b]); g.push(G.g[b]); }
    i = b + 1;
  }
  return { pts, w, g };
}
/** 折线 [a, b] 画成变宽带并进当前路径：每段一个梯形，内部顶点补圆（圆接头），capA / capB 时那一头也补圆。
    子路径一律顺时针，非零环绕下是并集：半透明的一次填满不叠深。梯形不 closePath（fill 隐式闭合）：
    Chromium 里逐个 closePath 的代价随整条路径变长，缺省图上每帧多出约 40 ms、空闲时每 250 ms 一个长任务 */
function addRibbon(ctx: CanvasRenderingContext2D, P: [number, number][], R: number[], a: number, b: number, capA: boolean, capB: boolean): void {
  for (let k = a; k < b; k++) {
    const [x0, y0] = P[k], [x1, y1] = P[k + 1], dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
    if (!(L > 0)) continue;
    const nx = -dy / L, ny = dx / L, r0 = R[k], r1 = R[k + 1];
    const ax = x0 + nx * r0, ay = y0 + ny * r0, bx = x1 + nx * r1, by = y1 + ny * r1, cx = x1 - nx * r1, cy = y1 - ny * r1, ex = x0 - nx * r0, ey = y0 - ny * r0;
    let area = 0;
    area += ax * by - bx * ay; area += bx * cy - cx * by; area += cx * ey - ex * cy; area += ex * ay - ax * ey;
    ctx.moveTo(ax, ay);
    if (area > 0) { ctx.lineTo(bx, by); ctx.lineTo(cx, cy); ctx.lineTo(ex, ey); } else { ctx.lineTo(ex, ey); ctx.lineTo(cx, cy); ctx.lineTo(bx, by); }
  }
  for (let k = a; k <= b; k++) {
    if ((k === a && !capA) || (k === b && !capB)) continue;
    const [x, y] = P[k]; ctx.moveTo(x + R[k], y); ctx.arc(x, y, R[k], 0, 2 * Math.PI);
  }
}
/** 选中的水面段 [a, b]：沿两岸各描一道红晕（水面在地形渲染器里，叠加层盖上去就把水染红了） */
function bankHalo(ctx: CanvasRenderingContext2D, P: [number, number][], px: number[], a: number, b: number): void {
  ctx.beginPath();
  for (const side of [1, -1]) for (let k = a; k <= b; k++) {
    const p0 = P[Math.max(a, k - 1)], p1 = P[Math.min(b, k + 1)], dx = p1[0] - p0[0], dy = p1[1] - p0[1], L = Math.hypot(dx, dy) || 1;
    const r = (px[k] / 2 + 1.6) * side, x = P[k][0] - dy / L * r, y = P[k][1] + dx / L * r;
    if (k === a) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.lineWidth = 3.2; ctx.strokeStyle = "rgba(192,57,43,.35)"; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
}
/** 渐隐段切成的小段长（px）：透明度逐小段一档 */
const FADE_STEP = 6;
/** 两点之间至多切成这么多小段，再长就只切落在渐隐、收尖里又看得见的那截 · 一条河一共至多切多少 · 那时视口外扩的上限（px）。
    折线两点的间距与河宽都来自存档：不封顶，一条坏河一帧要切几亿段 */
const FADE_MAX = 2048, FADE_TOTAL = 16384, FADE_PAD_MAX = 4096;
/** 带逐点宽、宽到画成水面、或首尾落在水里的河。wet[k]＝第 k 段由地形渲染器当水画（null＝一段都不是）：这里跳过，选中时沿两岸描红晕；
    其余段按逐点宽画线（选中红晕、白衬底、河蓝），挨着水面段的那一头不补圆头——线头压在水面上会露出一截白衬底。
    fh / ft 是首 / 尾渐隐的弧长（px，0＝不渐隐），这段里的线淡到 0；th / tt 是首 / 尾收尖的弧长，这段里线宽从 0 长到满 */
function drawRiverVar(ctx: CanvasRenderingContext2D, cam: Camera, P0: [number, number][], px0: number[], wet: boolean[] | null, fh: number, ft: number, th: number, tt: number, selected: boolean): void {
  /* 弧长、渐隐与收尖段细分、逐段透明度；par＝细分后的小段属于原折线的哪一段 */
  const S0 = [0];
  for (let k = 1; k < P0.length; k++) S0.push(S0[k - 1] + Math.hypot(P0[k][0] - P0[k - 1][0], P0[k][1] - P0[k - 1][1]));
  const L = S0[S0.length - 1], alpha = (s: number): number => Math.min(1, fh > 0 ? s / fh : 1, ft > 0 ? (L - s) / ft : 1);
  const taper = (s: number): number => riverTaper(s, L, th, tt);
  const P: [number, number][] = [P0[0]], px = [px0[0] * taper(0)], A: number[] = [], par: number[] = [];
  let left = FADE_TOTAL;
  for (let k = 0; k < P0.length - 1; k++) {
    const s0 = S0[k], s1 = S0[k + 1], fade = (fh > 0 && s0 < fh) || (ft > 0 && s1 > L - ft), cut = fade || (th > 0 && s0 < th) || (tt > 0 && s1 > L - tt);
    /* 接一小段，到这一段的 u 处为止；uh＝它的中点，取透明度 */
    const put = (u: number, uh: number): void => {
      P.push(u === 1 ? P0[k + 1] : [P0[k][0] + (P0[k + 1][0] - P0[k][0]) * u, P0[k][1] + (P0[k + 1][1] - P0[k][1]) * u]);
      px.push((px0[k] + (px0[k + 1] - px0[k]) * u) * taper(s0 + (s1 - s0) * u));
      A.push(fade ? Math.max(0, alpha(s0 + (s1 - s0) * uh)) : 1); par.push(k);
    };
    const m = cut ? Math.max(1, Math.ceil((s1 - s0) / FADE_STEP)) : 1;
    if (m <= Math.min(FADE_MAX, left)) { for (let t = 1; t <= m; t++) put(t / m, (t - 0.5) / m); if (cut) left -= m; continue; }
    const v = segInView(P0[k], P0[k + 1], cam, Math.min(FADE_PAD_MAX, 32 + Math.max(px0[k], px0[k + 1]))), at = (s: number): number => Math.max(0, Math.min(1, (s - s0) / (s1 - s0)));
    /* [a, b] 里看得见的那截照 FADE_STEP 切，两边看不见的各一段 */
    const span = (a: number, b: number): void => {
      const a1 = v ? Math.max(a, Math.min(b, v[0])) : b, b1 = v ? Math.max(a1, Math.min(b, v[1])) : b, q = Math.min(FADE_MAX, Math.max(1, left), Math.ceil((b1 - a1) * m));
      if (a1 > a) put(a1, (a + a1) / 2);
      for (let t = 1; t <= q; t++) put(t === q ? b1 : a1 + (b1 - a1) * t / q, a1 + (b1 - a1) * (t - 0.5) / q);
      if (b > b1) put(b, (b1 + b) / 2);
      left -= q;
    };
    const zh = at(Math.max(fh, th)), zt = at(L - Math.max(ft, tt));
    if (zh < zt) { span(0, zh); put(zt, (zh + zt) / 2); span(zt, 1); } else span(0, 1);   // 渐隐、收尖之外的中段不切
  }
  /* 跳过的小段：地形渲染器当水画的，与细到不画的（两端画宽的均值过不了 riverDrawn；拾取同判） */
  const n = P.length, wetAt = (j: number): boolean => !!wet && wet[par[j]], off = (j: number): boolean => wetAt(j) || !riverDrawn((px[j] + px[j + 1]) / 2);
  /* 三层的半宽（选中红晕、白衬底、河蓝）：整条河各算一次。逐小段现算＝每段把整条的宽数组再映射三遍，渐隐段多的河是平方的账 */
  const rSel = selected ? px.map(v => (v + 6.4) / 2) : null, rUnder = px.map(v => (v + Math.min(2.4, v)) / 2), rMain = px.map(v => v / 2);
  for (let a = 0; a < n - 1;) {
    let b = a + 1;
    const wt = wetAt(a), hid = off(a), whole = A[a] >= 1;
    while (b < n - 1 && wetAt(b) === wt && off(b) === hid && (A[b] >= 1) === whole) b++;
    if (wt) { if (selected) bankHalo(ctx, P, px, a, b); }
    else if (hid) { /* 细到不画 */ }
    else if (whole) {
      const capA = a === 0 || !off(a - 1), capB = b === n - 1 || !off(b);
      const fill = (R: number[], col: string): void => { ctx.beginPath(); addRibbon(ctx, P, R, a, b, capA, capB); ctx.fillStyle = col; ctx.fill("nonzero"); };
      if (rSel) fill(rSel, "rgba(192,57,43,.35)");
      fill(rUnder, "rgba(255,255,255,.5)");
      fill(rMain, "#3f7fc4");
    } else for (let k = a; k < b; k++) {   // 线状的渐隐段：逐小段按透明度画
      const piece = (R: number[], col: string, al: number): void => { ctx.beginPath(); addRibbon(ctx, P, R, k, k + 1, false, false); ctx.globalAlpha = al; ctx.fillStyle = col; ctx.fill("nonzero"); };
      const g0 = ctx.globalAlpha;
      if (rSel) piece(rSel, "rgba(192,57,43,.35)", g0 * A[k]);
      piece(rUnder, "rgba(255,255,255,.5)", g0 * A[k]);
      piece(rMain, "#3f7fc4", g0 * A[k]);
      ctx.globalAlpha = g0;
    }
    a = b;
  }
}
/** 收尖的宽度系数：离收尖那头的弧长 ÷ 收尖长，封顶 1；河短于两倍收尖长时只收到一半长 */
export function riverTaper(s: number, L: number, th: number, tt: number): number {
  const h = Math.min(th, L / 2), t = Math.min(tt, L / 2);
  return Math.min(1, h > 0 ? s / h : 1, t > 0 ? (L - s) / t : 1);
}
/** 每条河哪一头是河头（0＝首点、1＝末点、−1＝没有）：有逐点宽、两端宽不等的自由折线河，较窄那一端的坐标不与别的河的端点重合。
    edges 只传本帧画出来的连线：没画出来的河不该让别的河头不收尖 */
export function riverHeads(edges: Edge[]): Int8Array {
  const key = (p: [number, number]): string => p[0] + "," + p[1], ends = new Map<string, number>(), free = (e: Edge): boolean => e.type === "river" && Array.isArray(e.pts) && e.pts.length >= 2;
  for (const e of edges) if (free(e)) for (const p of [e.pts![0], e.pts![e.pts!.length - 1]]) ends.set(key(p), (ends.get(key(p)) || 0) + 1);
  return Int8Array.from(edges, e => {
    if (!free(e) || !Array.isArray(e.ws) || e.ws.length !== e.pts!.length) return -1;
    const m = e.pts!.length, a = e.ws[0], b = e.ws[m - 1];
    if (!(a !== b)) return -1;
    const up = a < b ? 0 : 1;
    return ends.get(key(e.pts![up ? m - 1 : 0])) === 1 ? up : -1;
  });
}
function strokeRiver(ctx: CanvasRenderingContext2D, pts: [number, number][], wpx: number, selected: boolean, dash?: number[] | null): void {
  const stroke = (w: number, col: string) => {
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.lineWidth = w; ctx.strokeStyle = col; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
  };
  if (selected) stroke(wpx + 6.4, "rgba(192,57,43,.35)");
  stroke(wpx + Math.min(2.4, wpx), "rgba(255,255,255,.5)");   // 细河的白衬底跟着收：一像素的线配满宽衬底只剩一道白边
  if (dash) ctx.setLineDash(dash);    // 可靠性：只断主线，衬底照画（柱B）
  stroke(wpx, "#3f7fc4");
  ctx.setLineDash([]);
}
/* —— 工事线（2026-07 特化柱B）：墨石主线+白衬底+单侧齿（雉堞刻）——壁垒/长城/堑壕/岸线同一线型。
   齿距 9px·齿长 4.5px；缺省齿在画线方向左侧，reverse 翻右（岸线惯例＝齿朝水）。
   渲染先行**寻路不吃**（route/grid 无 wall 分支，平价不动）；要吃只走战术分支另议。 —— */
export interface WallTooth { x: number; y: number; tx: number; ty: number }
/** 沿线布点时视口外扩的上限（px）：齿与方向标都比它短。外扩跟着存档里的线宽长，线宽写得极大时整条线都算看得见，布点的循环停不下来 */
const TICK_PAD_MAX = 64;
/** 齿位（纯几何，node:test 锁；工事线与作战线的防线共用）：起步 0.6×gap、跨段累计弧长、短段跳过；只给视口里（外扩齿长）看得见的 */
export function wallTeeth(pts: [number, number][], gap: number, len: number, view: { w: number; h: number }, rev?: boolean): WallTooth[] {
  const out: WallTooth[] = [];
  let acc = 0, next = gap * 0.6;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1];
    const seg = Math.hypot(bx - ax, by - ay); if (seg < 0.5) { acc += seg; continue; }
    const ux = (bx - ax) / seg, uy = (by - ay) / seg, s = rev ? -1 : 1, nx = s * uy, ny = -s * ux, t = segInView(pts[i - 1], pts[i], view, Math.min(TICK_PAD_MAX, len + 4));
    if (t && t[0] > 0) next = strideTo(next, gap, acc + seg * t[0]);
    while (t && next <= acc + seg * t[1]) {
      const px = ax + ux * (next - acc), py = ay + uy * (next - acc);
      out.push({ x: px, y: py, tx: px + nx * len, ty: py + ny * len });
      next += gap;
    }
    acc += seg; next = strideTo(next, gap, acc);
  }
  return out;
}
function strokeWall(ctx: CanvasRenderingContext2D, cam: Camera, pts: [number, number][], selected: boolean, rev: boolean, dash?: number[] | null): void {
  const st = EDGE_STYLE.wall;
  const trace = () => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); };
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  if (selected) { ctx.strokeStyle = "rgba(192,57,43,.35)"; ctx.lineWidth = st.w + 5; trace(); }
  ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.lineWidth = st.w + 2.2; trace();
  if (dash) ctx.setLineDash(dash);    // 可靠性：只断主线，衬底与齿照画（柱B）
  ctx.strokeStyle = st.color; ctx.lineWidth = st.w; trace();
  ctx.setLineDash([]);
  ctx.lineWidth = 1.6;
  for (const t of wallTeeth(pts, 9, 4.5, cam, rev)) { ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.tx, t.ty); ctx.stroke(); }
}

/** 轨道：深色线（归了派系的是派系色）里嵌一段段纸色，描当前路径。可靠性虚线时深色线断开，每一段正中留一小截纸色，仍认得出是轨道 */
const RAIL_SEG = 7, RAIL_INK = "#fbf7ea";
function strokeRail(ctx: CanvasRenderingContext2D, st: { color: string; w: number }, selected: boolean, dash: number[] | null): void {
  if (selected) { ctx.strokeStyle = "rgba(192,57,43,.35)"; ctx.lineWidth = st.w + 5; ctx.stroke(); }
  const on = RAIL_SEG * 2, off = 6, core = RAIL_SEG - 1;
  if (dash) ctx.setLineDash([on, off]);
  ctx.strokeStyle = st.color; ctx.lineWidth = st.w; ctx.stroke();
  ctx.setLineDash(dash ? [core, on + off - core] : [RAIL_SEG, RAIL_SEG]); ctx.lineDashOffset = dash ? (core - on) / 2 : 0;
  ctx.strokeStyle = RAIL_INK; ctx.lineWidth = st.w * 0.48; ctx.stroke();
  ctx.setLineDash([]); ctx.lineDashOffset = 0;
}

/** 投影后折线整体在画布外＝跳过（自由折线的视口裁剪；经典边沿用端点裁剪） */
function offscreenPts(pp: [number, number][], cam: Camera): boolean {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const p of pp) { if (p[0] < minx) minx = p[0]; if (p[0] > maxx) maxx = p[0]; if (p[1] < miny) miny = p[1]; if (p[1] > maxy) maxy = p[1]; }
  return maxx < 0 || minx > cam.w || maxy < 0 || miny > cam.h;
}

/** 一条连线的本体绘制（drawEdges 逐边在 save/restore 内调用）。dash=可靠性虚线（null＝确证，逐位不变） */
function strokeEdge(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined,
  byId: Map<string, WorldNode>, e: Edge, st: { color: string; w: number }, selected: boolean, dash: number[] | null, wet: ((lon: number, lat: number) => boolean) | null, rv: TerrainRivers | undefined, head: number): void {
  if (e.type === "river" && Array.isArray(e.pts) && e.pts.length >= 2) {   // 自由画河：沿自身折线（Chaikin 柔化），无端点
    if (!riverNear(meta, cam, e, 0, 0, 0, cam.w, cam.h)) return;   // 先按原始折线的外框裁：下面的 offscreenPts 一定也判它离屏
    const sh = riverShape(meta, cam, e), pp = projectSeq(cam, sh.pts);
    if (offscreenPts(pp, cam)) return;
    /* 首尾落在水里的那一头（水格，或地形渲染器画成水面的别的河），原始折线的末段整段渐隐（画面岸线另有域扭曲与分块，不硬截） */
    const m = e.pts.length, q = projectSeq(cam, [e.pts[0], e.pts[1], e.pts[m - 2], e.pts[m - 1]]);
    const fh = wet && wet(e.pts[0][0], e.pts[0][1]) ? Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) : 0;
    const ft = wet && wet(e.pts[m - 1][0], e.pts[m - 1][1]) ? Math.hypot(q[3][0] - q[2][0], q[3][1] - q[2][1]) : 0;
    /* 地形渲染器当水画的段（确证的自由折线河，rivers.riverSet 同门）：与它比同一个门槛，两端较窄的那头过门槛才算 */
    const wseg = rv && !dash ? sh.g.slice(1).map((g, k) => Math.min(sh.g[k], g) >= rv.thr) : null;
    /* 没有逐点宽、窄于水面门槛、两头都不在水里的照旧三层描边（旧样式逐位不变）；有可靠性虚线的也照旧——水面与渐隐都表达不了虚线 */
    if (dash || (!Array.isArray(e.ws) && !fh && !ft && !sh.tp.some(v => v >= RIVER_WATER_PX))) { const wpx = riverWpx(meta, cam, e); if (riverDrawn(wpx)) strokeRiver(ctx, pp, wpx, selected, dash); }
    else drawRiverVar(ctx, cam, pp, sh.px, wseg && wseg.some(Boolean) ? wseg : null, fh, ft, head === 0 && !fh ? RIVER_HEAD_PX : 0, head === 1 && !ft ? RIVER_HEAD_PX : 0, selected);
    return;
  }
  if (e.type === "wall" && Array.isArray(e.pts) && e.pts.length >= 2) {    // 自由画工事：原样折线（防线有棱角，不柔化）
    const pp = projectSeq(cam, e.pts);
    if (!offscreenPts(pp, cam)) strokeWall(ctx, cam, pp, selected, !!e.reverse, dash);
    return;
  }
  let pp: [number, number][];
  if (Array.isArray(e.pts) && e.pts.length >= 2) {   // 自由折线的道路 / 轨道 / 商路
    pp = projectSeq(cam, e.pts);
    if (offscreenPts(pp, cam)) return;
    ctx.lineJoin = "round";
  } else {
    if (!e.from || !e.to) return;      // 连两个地点的边必有两端
    const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) return;
    const [x1, y1] = project(cam, a.lon, a.lat), [x2, y2] = project(cam, b.lon, b.lat);
    if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > cam.w || Math.max(y1, y2) < 0 || Math.min(y1, y2) > cam.h) return;
    if (e.type === "river") {          // 经典 from/to 河：确定性曲流（对齐旧 drawRivers：白衬底+河蓝，选中红晕）
      const wpx = riverWpx(meta, cam, e);
      if (riverDrawn(wpx)) strokeRiver(ctx, meander(a, b, e.from + e.to).map(p => project(cam, p[0], p[1])), wpx, selected, dash);
      return;
    }
    pp = [[x1, y1], [x2, y2]];
  }
  const path = (): void => { ctx.beginPath(); pp.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); };
  if (e.type === "wall") {           // 锚定工事（两端点直线；UI 只产自由画，此形态供手编数据）
    strokeWall(ctx, cam, pp, selected, !!e.reverse, dash);
  } else if (e.type === "rail") {
    path(); strokeRail(ctx, st, selected, dash);
  } else if (e.type === "road") {    // 官道双线（可靠性虚线两层同步，否则亮线从缺口透出）
    ctx.globalAlpha *= 0.9;
    path();
    if (selected) { ctx.strokeStyle = "rgba(192,57,43,.35)"; ctx.lineWidth = st.w + 5; ctx.stroke(); }
    if (dash) ctx.setLineDash(dash);
    ctx.strokeStyle = st.color; ctx.lineWidth = st.w * 0.85; ctx.stroke();
    ctx.strokeStyle = "#e9ddc2"; ctx.lineWidth = st.w * 0.3; ctx.stroke();
    ctx.setLineDash([]);
  } else {                           // 商路：紫点线（可靠性时换长虚，与本型点线可辨）
    ctx.globalAlpha *= 0.9;
    path();
    if (selected) { ctx.setLineDash([]); ctx.strokeStyle = "rgba(192,57,43,.35)"; ctx.lineWidth = st.w + 5; ctx.stroke(); }
    ctx.strokeStyle = st.color; ctx.lineWidth = st.w * 0.55; ctx.setLineDash(dash || [3, 4]); ctx.stroke(); ctx.setLineDash([]);
  }
}

/** riverHeads 里顶替没画出来的连线的占位（不是河，不占端点） */
const NO_EDGE: Edge = { type: "road" };
/** 这条线取哪个派系的颜色：归了派系的轨道（深色换成派系色），别的线型都是线型自己的颜色。画它与图例同读 */
export const edgeFaction = (e: Edge): string | null | undefined => e.type === "rail" ? e.faction : null;
/** 连线（道路/轨道/河流/商路/工事）；选中的一条垫红晕（对齐旧 isSelEdge）。单相机（overlay 拷贝循环内调用）。
    可靠性（柱B）：逐边 save/restore 施 alpha 与虚线——确证＝dash null + alpha 1 ＝旧渲染逐位。
    rv＝地形渲染器本帧当水画的河（renderer.terrainOpts 给的那一份；缺省＝没画，宽河也画成线） */
export function drawEdges(ctx: CanvasRenderingContext2D, cam: Camera, meta: Meta | undefined,
  world: World, yearNow: number, byId: Map<string, WorldNode>,
  layers: Record<string, boolean>, edgeSelIdx: number | null | undefined, grid: Grid | undefined, rv?: TerrainRivers): void {
  const on = (id: string) => layers[id] !== false;
  const wet = grid || rv ? (lon: number, lat: number): boolean => {   // 河的首尾落在水里（湖、海、画的盆里成的湖、画成水面的干流）：那一头渐隐
    const c = grid ? Math.floor((lon - grid.bb.lonMin) / grid.step) : -1, r = grid ? Math.floor((lat - grid.bb.latMin) / grid.step) : -1;
    if (grid && c >= 0 && r >= 0 && c < grid.cols && r < grid.rows && waterMask(grid)[r * grid.cols + c] === 1) return true;
    return !!rv && riverSD(rv.set, lon, lat, rv.thr) < 0;
  } : null;
  /* 未知线型不画——pickEdge 同门（拾取绘制同源） */
  const shown = (e: Edge): boolean => on(e.type) && activeAt(e, yearNow) && !!tget(EDGE_STYLE, e.type), heads = riverHeads(world.edges.map(e => shown(e) ? e : NO_EDGE));
  for (let idx = 0; idx < world.edges.length; idx++) {
    const e = world.edges[idx];
    if (!shown(e)) continue;
    const fid = edgeFaction(e), own = fid ? world.factions.find(f => f.id === fid)?.color : undefined;
    const base = tget(EDGE_STYLE, e.type)!, st = own ? { ...base, color: own } : base;
    const cs = certaintyStyle(e.certainty, "edge");
    ctx.save();
    ctx.globalAlpha *= cs.alpha;
    strokeEdge(ctx, cam, meta, byId, e, st, edgeSelIdx === idx, cs.dash, wet, rv, heads[idx]);
    ctx.restore();
  }
}

/** 屏幕折线上弧长占比 k 处的点 */
function alongAt(pts: [number, number][], k: number): [number, number] {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let want = total * k, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc + seg >= want) {
      const t = seg ? (want - acc) / seg : 0;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    }
    acc += seg;
  }
  return pts[0];
}
/** 作战线说明文字的落点（文字左端与基线）：先弧长中点，被别的说明文字占了就沿线往两头挪，每处先试线的右上、再试右下；
    都被占就回中点照画并占位——作者写的字不丢，地名与部队绕它。tw＝字宽；field 缺省＝中点、不占位（画线预览） */
export function opLabelPos(pts: [number, number][], tw: number, field?: LabelField | null): [number, number] {
  const m = alongAt(pts, .5), home: [number, number] = [m[0] + 5, m[1] - 5];
  if (!field) return home;
  for (const k of [.5, .35, .65, .2, .8]) {
    const p = alongAt(pts, k);
    for (const oy of [-5, 16]) if (field.tryPlace({ x: p[0] + 5, y: p[1] + oy - 11, w: tw, h: 13 })) return [p[0] + 5, p[1] + oy];
  }
  field.claim({ x: home[0], y: home[1] - 11, w: tw, h: 13 });
  return home;
}
/** 攻势线沿线的方向标：每 120 px 一个小箭头（离线头 40 px 以内不画），线头不在屏内也看得出往哪走 */
function opChevrons(ctx: CanvasRenderingContext2D, cam: Camera, pts: [number, number][], w: number, col: string): void {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const s = Math.max(6.5, w * 2), gap = 120;
  let acc = 60, run = 0;
  ctx.save(); ctx.lineJoin = "round";
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1e-6) continue;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, t = segInView(a, b, cam, Math.min(TICK_PAD_MAX, s + 4));
    if (t && t[0] > 0) acc = strideTo(acc, gap, L * t[0]);
    for (; t && acc < L && acc <= L * t[1]; acc += gap) {
      if (total - (run + acc) < 40) break;
      const x = a[0] + ux * acc, y = a[1] + uy * acc;
      ctx.beginPath(); ctx.moveTo(x + ux * s * .7, y + uy * s * .7);
      ctx.lineTo(x - ux * s * .5 + uy * s * .62, y - uy * s * .5 - ux * s * .62); ctx.lineTo(x - ux * s * .5 - uy * s * .62, y - uy * s * .5 + ux * s * .62); ctx.closePath();
      ctx.strokeStyle = OP_EDGE; ctx.lineWidth = 2.2; ctx.stroke(); ctx.fillStyle = col; ctx.fill();
    }
    acc = strideTo(acc, gap, L) - L; run += L;
  }
  ctx.restore();
}
/** 攻势线的纸色衬边：够宽够实，深色的线压在深底上也读得出是画上去的箭头、不是路 */
const OP_EDGE = "rgba(251,247,234,.92)";

/* 作战线（战役事件点的 ops[] 与战术图上独立的 world.ops）：攻势=纸色衬边、沿线方向标、末端实心箭头，防线=行进方向左侧齿线
   （reverse 翻面），轨迹=细虚线（不带箭头、齿与方向标），补给线=细点划线加沿线小箭头（画线方向＝补给流向）；
   线色=所属派系（缺省红）。折线经 projectSeq 投影（跨 ±180° 不横穿全屏）。 */
/** 线色＝所属派系（缺省红） */
const opColor = (world: World, op: Op): string => (op.side && world.factions.find(f => f.id === op.side)?.color) || "#b0202a";
/** 飞着的弹药与命中的一炸：部队画完之后再画，否则打在部队身上的正好被它的记号盖住 */
export function drawShots(ctx: CanvasRenderingContext2D, cam: Camera, world: World, fire: ReadonlyMap<Op, number>): void {
  ctx.save(); ctx.globalAlpha = 0.95;
  for (const [op, ms] of fire) { const p = projectSeq(cam, op.pts); if (p.length > 1) drawFireShot(ctx, op.reverse ? p.slice().reverse() : p, opColor(world, op), ms); }
  ctx.restore();
}
/** 画一条作战线（叠加层与画线预览共用；ctx 已按 dpr 缩放、CSS 像素坐标系）。
    selected=true 在主描边下垫一圈泥金光晕表示选中。
    field：troop·label 注记经它互相避让并占位（落点见 opLabelPos）；预览调用不传。firing：开火线正在放（线身画淡，弹药另由 drawShots 画） */
export function drawOp(ctx: CanvasRenderingContext2D, cam: Camera, op: Op, world: World, selected = false, field?: LabelField | null, firing = false): void {
  const pts = projectSeq(cam, op.pts);
  if (pts.length < 2) return;
  const col = opColor(world, op);
  const trail = op.kind === "trail", supply = op.kind === "supply";
  const w = trail ? Math.min(op.w || TRAIL_W, TRAIL_W_MAX) : supply ? Math.min(op.w || SUPPLY_W, SUPPLY_W_MAX) : Math.min(op.w || 3, OP_W[1]);
  ctx.lineJoin = "round"; ctx.lineCap = trail || supply ? "butt" : "round";
  const trace = () => { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke(); };
  if (op.kind === "fire") drawFireLine(ctx, op.reverse ? pts.slice().reverse() : pts, col, selected, firing);
  else if (trail || supply) {   // 轨迹＝细虚线、补给线＝细点划线，都垫一道纸色边
    if (selected) { ctx.strokeStyle = "rgba(202,164,90,.5)"; ctx.lineWidth = w + 9; trace(); }
    ctx.strokeStyle = "rgba(251,247,234,.8)"; ctx.lineWidth = w + 2; trace();
    ctx.setLineDash(supply ? SUPPLY_DASH : [5, 3.5]); ctx.strokeStyle = col; ctx.lineWidth = w; trace(); ctx.setLineDash([]);
    if (supply) supplyArrows(ctx, cam, op.reverse ? pts.slice().reverse() : pts, w, col);   // reverse＝掉头（同防线的翻面）
  } else drawOpBody(ctx, cam, pts, op, col, w, selected, trace);
  const txt = [op.troop, op.label].filter(Boolean).join("·");
  if (txt) {
    ctx.font = "11px KaiTi,楷体,serif"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.88)";
    const [tx, ty] = opLabelPos(pts, ctx.measureText(txt).width, field);
    ctx.strokeText(txt, tx, ty); ctx.fillStyle = col; ctx.fillText(txt, tx, ty);
  }
}
/** 轨迹的缺省粗细与上限（px）：它是细虚线，粗了就成了路 */
export const TRAIL_W = 1.5, TRAIL_W_MAX = 2.2;
/** 补给线的缺省粗细与上限（px）与点划（px）：比轨迹略粗，点划与轨迹的等长虚线一眼分得开 */
export const SUPPLY_W = 2, SUPPLY_W_MAX = 2.6;
const SUPPLY_DASH = [10, 3, 2.5, 3];
/** 补给线小箭头的间距与离两头的最小距离（px） */
const SUPPLY_GAP = 70, SUPPLY_END = 24;
/** 箭头落在视口外这么远以内的照给（px）：箭头自己有宽度 */
const SUPPLY_VIEW_PAD = 16;
/** 补给线沿线小箭头的落点（屏幕 px）与朝向（单位向量，＝画线方向）：两头各让 SUPPLY_END、其间均匀，
    短得放不下两头的也在正中给一个——方向就是这条线要说的事，不能因为短就不画。只给视口里看得见的 */
export function supplyTicks(pts: [number, number][], view: { w: number; h: number }): { x: number; y: number; ux: number; uy: number }[] {
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) { const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(L); total += L; }
  if (!(total > 1e-6)) return [];
  const span = total - 2 * SUPPLY_END, n = span > 0 ? Math.floor(span / SUPPLY_GAP) + 1 : 1;
  const out: { x: number; y: number; ux: number; uy: number }[] = [];
  for (let k = 0, i = 0, run = 0; k < n; k++) {
    const d = span > 0 ? SUPPLY_END + span * (k + 0.5) / n : total / 2;
    while (i < seg.length - 1 && (run + seg[i] < d || seg[i] < 1e-6)) run += seg[i++];
    const a = pts[i], b = pts[i + 1], L = seg[i] || 1, t = Math.min(1, Math.max(0, (d - run) / L)), v = segInView(a, b, view, SUPPLY_VIEW_PAD);
    if (!v || t < v[0] || t > v[1]) {   // 看不见：跳到这一段看得见的那头，没有就跳到段尾
      if (n > 1) k = Math.max(k, Math.ceil((run + L * (v && t < v[0] ? v[0] : 1) - SUPPLY_END) * n / span - 0.5) - 1);
      continue;
    }
    out.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, ux: (b[0] - a[0]) / L, uy: (b[1] - a[1]) / L });
  }
  return out;
}
/** 补给线的沿线小箭头：开口「›」，尖朝画线方向，垫纸色 */
function supplyArrows(ctx: CanvasRenderingContext2D, cam: Camera, pts: [number, number][], w: number, col: string): void {
  const s = 3.5 + w * 1.2;
  ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (const t of supplyTicks(pts, cam)) {
    const chev = () => {
      ctx.beginPath(); ctx.moveTo(t.x - t.ux * s - t.uy * s * 0.8, t.y - t.uy * s + t.ux * s * 0.8);
      ctx.lineTo(t.x, t.y); ctx.lineTo(t.x - t.ux * s + t.uy * s * 0.8, t.y - t.uy * s - t.ux * s * 0.8); ctx.stroke();
    };
    ctx.strokeStyle = OP_EDGE; ctx.lineWidth = 3.6; chev();
    ctx.strokeStyle = col; ctx.lineWidth = 1.6; chev();
  }
  ctx.restore();
}
/** 攻势线与防线的线身（衬边、主线、箭头或齿） */
function drawOpBody(ctx: CanvasRenderingContext2D, cam: Camera, pts: [number, number][], op: Op, col: string, w: number, selected: boolean, trace: () => void): void {
  if (op.dash) ctx.setLineDash([Math.max(7, w * 2.2), Math.max(5, w * 1.8)]);   // 虚线（佯动/隐蔽/撤退）；箭头与防线齿保持实画
  if (selected) { ctx.strokeStyle = "rgba(202,164,90,.5)"; ctx.lineWidth = w + 9; trace(); }   // 泥金光晕
  const attack = op.kind === "attack";
  ctx.strokeStyle = attack ? OP_EDGE : "rgba(255,255,255,.55)"; ctx.lineWidth = attack ? w + 4.4 : w + 3; trace();   // 衬底
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = w; trace();
  if (op.dash) ctx.setLineDash([]);
  if (attack) {
    opChevrons(ctx, cam, pts, w, col);
    // 攻势线末端箭头（沿最后一段方向，对齐旧参数）
    const n1 = pts[pts.length - 2], n2 = pts[pts.length - 1];
    const dx = n2[0] - n1[0], dy = n2[1] - n1[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
    const s = Math.max(8, w * 2.6);
    ctx.beginPath(); ctx.moveTo(n2[0] + ux * s * 0.6, n2[1] + uy * s * 0.6);
    ctx.lineTo(n2[0] - ux * s - (-uy) * s * 0.55, n2[1] - uy * s - ux * s * 0.55);
    ctx.lineTo(n2[0] - ux * s + (-uy) * s * 0.55, n2[1] - uy * s + ux * s * 0.55);
    ctx.closePath(); ctx.fill();
  } else {
    // 防线齿：正面在画线方向左侧，reverse 翻面
    ctx.lineWidth = Math.max(1.4, w * 0.6);
    for (const t of wallTeeth(pts, 14, Math.max(5, w * 2), cam, op.reverse)) { ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.tx, t.ty); ctx.stroke(); }
  }
}
/** 画全部作战线：事件点上的按 opVisibleAt（选中事件＝回看它的全部线、淡一档），独立的线按自己的时段（缺省一直显示） */
export function drawOps(ctx: CanvasRenderingContext2D, cam: Camera, world: World, yearNow: number,
  selId?: string | null, opSel?: { evId: string | null; i: number } | null, field?: LabelField | null, fire?: ReadonlyMap<Op, number>) {
  (world.ops || []).forEach((op, i) => {
    const firing = !!fire && fire.has(op), on = activeAt(op, yearNow) || firing, selMe = !!opSel && opSel.evId == null && opSel.i === i;   // 打出去的那一发在时段外也放完
    if (!on && !selMe) return;                   // 选中的＝不在时段里也画（列表里点了要看得见）
    ctx.save(); ctx.globalAlpha = on ? 0.95 : 0.8;
    drawOp(ctx, cam, op, world, selMe, field, firing);
    ctx.restore();
  });
  for (const ev of world.nodes) {
    if (ev.type !== "event" || !ev.ops) continue;
    const selEv = ev.id === selId;
    ev.ops.forEach((op, i) => {
      const on = opVisibleAt(ev, op, yearNow);   // 带时段=分相位；无时段=事件当年（旧语义）
      if (!on && !selEv) return;                 // 选中事件=回看其全部作战线（任意时刻）
      ctx.save();
      ctx.globalAlpha = on ? 0.95 : 0.8;         // 非当时（选中回看）淡一档，对齐旧 drawOps
      drawOp(ctx, cam, op, world, !!opSel && opSel.evId === ev.id && opSel.i === i, field);
      ctx.restore();
    });
  }
}
