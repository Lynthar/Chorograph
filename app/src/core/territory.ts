/* 势力涂域：格集合 → marching squares 提取边界 → 链成闭环 → Chaikin 平滑。
   提取数学与旧实现逐位一致（黄金基准锁定,pd=0.5 用例原样）；2026-08-13 尺度定形批改三件：
   ① **涂域格＝地形格**（paintStep=gridStepDeg,PAINT_MUL 已废）——涂域笔与地形笔完全同粒
     （用户拍板「和地形笔刷一样」）。×4 从来不是几何要求,是旧存档格式的经济学,见 ②。
   ② 存档**双表示、读旧写新**：旧 `cells=[lon,lat][]` 逐格心坐标对照读;新落笔/新烘焙的层写
     `runs` 行程编码（×1 后满涂 140km 图坐标对要 ~50MB,runs ~25KB）。runs 自记编码时的格边
     pd,解码按格心还原再落进当前网格＝与坐标对同一「跨密度自动重栅格化」性质。
     normalizeWorld **有意不转格式**（它有 golden）,旧层保持原样直到被重涂。
   ③ 提取内部走**位图直址**（×1 后满幅约 2M 格,字符串 Set 的四角查找每次提取 ~8M 次哈希,
     拖笔即卡;位图 ~5-15ms）。查询窗 i∈[-1..cols]、j∈[-1..rows] 与旧 Set 语义一致。 */
import { PD } from "./constants.ts";
import { gridStepDeg } from "./grid.ts";
import { chaikin, type Pt } from "./geometry.ts";
import { fitMask, inMask } from "./maskfit.ts";
import { DEFAULT_BBOX, type BBox, type Meta, type PaintRuns } from "./types.ts";

/** 涂域数据来源：裸坐标对（旧签名兼容/黄金用例）或层对象（cells/runs 双认） */
export type PaintSrc = [number, number][] | { cells?: [number, number][]; runs?: PaintRuns } | null | undefined;

/* 涂域格步长（2026-08-13 起＝地形格,×1）：涂域笔与地形笔同一张网、同一套 32 档、同一个 R。
   纯派生、不落盘（同 meta 恒得同步长;渲染/笔刷/存储共用此一处真源→天然一致）。 */
export function paintStep(meta: Meta | undefined): number {
  return gridStepDeg(meta);
}

/* 行列取整与 buildGridCells 同式（ceil−1e-9，2026-08 审查修正，原 round）：涂域格＝地形格后，
   round 会在「跨度÷步长」带分数时比地形网格少一行/列（如 801 列图纬向 417.19 行→涂域 417、
   地形 418）＝贴边那道地形格永远涂不上；黄金域（DEFAULT_BBOX÷0.5 恰为整数）两式同值＝逐位不变。 */
export function paintDims(bb: BBox | undefined, pd = PD): { bb: BBox; cols: number; rows: number } {
  const b = bb || DEFAULT_BBOX;
  return {
    bb: b,
    cols: Math.max(1, Math.ceil((b.lonMax - b.lonMin) / pd - 1e-9)),
    rows: Math.max(1, Math.ceil((b.latMax - b.latMin) / pd - 1e-9))
  };
}

/** 行程编码自报网格的边长上限（格）：地形网格封顶 1800 列，留一倍余量。超过＝该层按空处理。 */
export const MAX_RUN_DIM = 4096;
/** 一份 runs 的可信解码网格：pd 有限且不把 bbox 切成超过 MAX_RUN_DIM 格才可信，否则 null。
    iMax/jMax＝列/行号的开区间上界（与旧 `ceil(跨度/pd)+1` 同式）。 */
export function runsDims(R: PaintRuns | null | undefined, bb: BBox): { pd: number; iMax: number; jMax: number } | null {
  if (!R || typeof R !== "object" || !Array.isArray(R.d)) return null;
  const pd = +R.pd;
  if (!(isFinite(pd) && pd > 0)) return null;
  const cols = Math.ceil((bb.lonMax - bb.lonMin) / pd), rows = Math.ceil((bb.latMax - bb.latMin) / pd);
  if (!(cols <= MAX_RUN_DIM && rows <= MAX_RUN_DIM)) return null;
  return { pd, iMax: cols + 1, jMax: rows + 1 };
}

/** 遍历一份涂域数据的每个格心（经纬）：cells 与 runs 双认（读旧写新之约）。
    runs 的格按行优先、列递增回调，每格至多一次（见 eachRunCover）——pd 自报 1e-20、起列 1e16（i+1===i）、
    上百万条重叠段都不能让工作量超出解码网格。 */
export function eachPaintCenter(src: PaintSrc, bb: BBox, cb: (lon: number, lat: number) => void): void {
  if (!src) return;
  const L = Array.isArray(src) ? { cells: src, runs: undefined as PaintRuns | undefined } : src;
  for (const c of L.cells || []) { if (Array.isArray(c)) cb(+c[0], +c[1]); }
  const dims = runsDims(L.runs, bb);
  if (!dims) return;
  const { pd } = dims;
  eachRunCover(L.runs!.d, dims.iMax, dims.jMax, (j, i0, iEnd) => {
    const lat = bb.latMin + (j + 0.5) * pd;
    for (let i = i0; i < iEnd; i++) cb(bb.lonMin + (i + 0.5) * pd, lat);
  });
}

/** runs 三元组钳进解码网格（行列 [-2, 上界)）后按行求并：回调每段互不相交的覆盖区间 [i0, iEnd)，行递增、行内列递增。
    工作量 ≤ 三元组数 + 有段的行数 × 网格宽，与段长及重叠次数无关——按段展开时，重复段让一层几十 MB 的档解出几十亿格。 */
function eachRunCover(d: readonly number[], iMax: number, jMax: number, run: (j: number, i0: number, iEnd: number) => void): void {
  const n = Math.floor(d.length / 3), J = new Int32Array(n), A = new Int32Array(n), B = new Int32Array(n);
  const R = jMax + 2, W = iMax + 2, head = new Int32Array(R + 1);   // 行、列都偏移 +2 存（下界 -2）
  let m = 0;
  for (let k = 0; k + 2 < d.length; k += 3) {
    const j = Math.floor(+d[k]), i0 = Math.max(-2, Math.floor(+d[k + 1])), len = Math.floor(+d[k + 2]);
    if (!(j >= -2 && j < jMax) || !isFinite(i0) || !(len > 0)) continue;
    const iEnd = Math.min(i0 + len, iMax);
    if (!(iEnd > i0)) continue;
    J[m] = j + 2; A[m] = i0 + 2; B[m] = iEnd + 2; head[j + 3]++; m++;
  }
  for (let r = 0; r < R; r++) head[r + 1] += head[r];
  const order = new Int32Array(m), at = head.slice(0, R);
  for (let t = 0; t < m; t++) order[at[J[t]]++] = t;
  const diff = new Int32Array(W + 1);
  for (let r = 0; r < R; r++) {
    if (head[r] === head[r + 1]) continue;
    diff.fill(0);
    for (let q = head[r]; q < head[r + 1]; q++) { diff[A[order[q]]]++; diff[B[order[q]]]--; }
    let c = 0, s = -1;
    for (let x = 0; x < W; x++) {
      c += diff[x];
      if (c > 0) { if (s < 0) s = x; } else if (s >= 0) { run(r - 2, s - 2, x - 2); s = -1; }
    }
    if (s >= 0) run(r - 2, s - 2, W - 2);
  }
}

/** 一层涂域有多少格（重叠的只算一次） */
export function paintCount(src: PaintSrc, bbox: BBox | undefined): number {
  const bb = bbox || DEFAULT_BBOX, L = Array.isArray(src) ? { cells: src, runs: undefined as PaintRuns | undefined } : src, dims = runsDims(L?.runs, bb);
  let n = (L?.cells || []).length;
  if (dims) eachRunCover(L!.runs!.d, dims.iMax, dims.jMax, (_, i0, iEnd) => { n += iEnd - i0; });
  return n;
}

/** 涂域数据 → 当前 pd 网格的 "i,j" 格键集合（与旧版 layerSet 同构;首参自 2026-08-13 起双认层对象） */
export function paintCellSet(src: PaintSrc, bb: BBox | undefined, pd = PD): Set<string> {
  const b = bb || DEFAULT_BBOX;
  const s = new Set<string>();
  eachPaintCenter(src, b, (lon, lat) => {
    const i = Math.round((lon - b.lonMin) / pd - 0.5), j = Math.round((lat - b.latMin) / pd - 0.5);
    s.add(i + "," + j);
  });
  return s;
}

/* 涂域跨图重采样为行程编码（战术烘焙用）：源格视为色块重栅格化到目标网格——目标格心落在任一
   源格块内即着色（源粗→目标细＝整块铺满;源细→目标粗＝格心采样），出目标 bbox 剔除。
   mapLon＝目标空间经度→源空间经度（平面烘焙的切平面逆投影 lon_src=心+(lon−心)/cosφ;缺省恒等,
   语义保持故可缺省——旧「逐格坐标对」返回值已废,烘焙自此直接写 runs）。空涂域返 null。 */
export function resamplePaintRuns(
  src: PaintSrc,
  srcBB: BBox | undefined, srcPd: number,
  dstBB: BBox, dstPd: number,
  mapLon: (lon: number) => number = l => l
): PaintRuns | null {
  const sb = srcBB || DEFAULT_BBOX;
  const s = paintCellSet(src, srcBB, srcPd);
  if (!s.size) return null;
  const { cols, rows } = paintDims(dstBB, dstPd);
  const d: number[] = [];
  for (let j = 0; j < rows; j++) {
    const cy = dstBB.latMin + (j + 0.5) * dstPd;
    const sj = Math.floor((cy - sb.latMin) / srcPd);
    let run = -1;
    for (let i = 0; i < cols; i++) {
      const cx = mapLon(dstBB.lonMin + (i + 0.5) * dstPd);
      const hit = s.has(Math.floor((cx - sb.lonMin) / srcPd) + "," + sj);
      if (hit && run < 0) run = i;
      else if (!hit && run >= 0) { d.push(j, run, i - run); run = -1; }
    }
    if (run >= 0) d.push(j, run, cols - run);
  }
  return d.length ? { pd: dstPd, d } : null;
}

/**
 * 涂域搬到细得多的网格上，边界磨圆（core/maskfit）：母图格边几公里、子图一两百米时用它，照抄源格的 resamplePaintRuns 会留下一级一级的台阶。
 * 各处用同一套磨法，所以沿海岸涂的疆域与同样磨出来的岸线对得上。空涂域返 null。
 * @param at 目标格心经纬 → 源网格坐标（格心＝整数；源网格＝srcBB 按 srcPd 切）
 */
export function smoothPaintRuns(src: PaintSrc, srcBB: BBox | undefined, srcPd: number, dstBB: BBox, dstPd: number, at: (lon: number, lat: number) => [number, number]): PaintRuns | null {
  const s = paintCellSet(src, srcBB, srcPd);
  if (!s.size) return null;
  const { cols, rows } = paintDims(dstBB, dstPd), g = paintDims(srcBB, srcPd), W = dstBB.lonMin + cols * dstPd, N = dstBB.latMin + rows * dstPd;
  const cs = [at(dstBB.lonMin, dstBB.latMin), at(W, dstBB.latMin), at(dstBB.lonMin, N), at(W, N)], xs = cs.map(p => p[0]), ys = cs.map(p => p[1]);
  const c0 = Math.max(0, Math.floor(Math.min(...xs)) - FIT_PAD), c1 = Math.min(g.cols - 1, Math.ceil(Math.max(...xs)) + FIT_PAD);
  const r0 = Math.max(0, Math.floor(Math.min(...ys)) - FIT_PAD), r1 = Math.min(g.rows - 1, Math.ceil(Math.max(...ys)) + FIT_PAD);
  if (c1 < c0 || r1 < r0) return null;
  const f = fitMask((c, r) => s.has(c + "," + r), c0, r0, c1 - c0 + 1, r1 - r0 + 1), d: number[] = [];
  for (let j = 0; j < rows; j++) {
    const lat = dstBB.latMin + (j + 0.5) * dstPd;
    let run = -1;
    for (let i = 0; i < cols; i++) {
      const [x, y] = at(dstBB.lonMin + (i + 0.5) * dstPd, lat), hit = inMask(f, x, y);
      if (hit && run < 0) run = i;
      else if (!hit && run >= 0) { d.push(j, run, i - run); run = -1; }
    }
    if (run >= 0) d.push(j, run, cols - run);
  }
  return d.length ? { pd: dstPd, d } : null;
}
/** 拟合的窗比用得到的范围每边多留的源格数：样条的支撑与磨平、按回格心都要看邻格，岸线与疆域各取各的窗也得算出同一条边 */
export const FIT_PAD = 8;

const LUT: Record<number, [string, string][]> = {
  1: [["L", "B"]], 2: [["B", "R"]], 3: [["L", "R"]], 4: [["T", "R"]], 5: [["T", "L"], ["B", "R"]],
  6: [["T", "B"]], 7: [["T", "L"]], 8: [["T", "L"]], 9: [["T", "B"]], 10: [["T", "R"], ["B", "L"]],
  11: [["T", "R"]], 12: [["L", "R"]], 13: [["B", "R"]], 14: [["L", "B"]]
};

/** 涂域层 → 平滑闭环（经纬度坐标）；smooth=Chaikin 轮数（旧版取 state.brush.smooth，默认 2）。
    首参双认（裸 cells＝黄金用例原样;层对象＝渲染端直接传 L）。 */
export function territoryLoops(src: PaintSrc, bbox: BBox | undefined, smooth: number, pd = PD): Pt[][] {
  const { bb, cols, rows } = paintDims(bbox, pd);
  /* 位图直址（规模引擎批）：查询窗 i∈[-1..cols]、j∈[-1..rows]偏移 +1 存进 (cols+2)×(rows+2)；
     窗外格（旧数据的越界坐标）本就查不到＝行为同旧字符串 Set。 */
  const W = cols + 2, mask = new Uint8Array(W * (rows + 2));
  let i0 = cols, i1 = -2, j0 = rows, j1 = -2;   // 涂到的格的外框：只扫这一块，整球图上一国只占一角
  eachPaintCenter(src, bb, (lon, lat) => {
    const i = Math.round((lon - bb.lonMin) / pd - 0.5), j = Math.round((lat - bb.latMin) / pd - 0.5);
    if (!(i >= -1 && i <= cols && j >= -1 && j <= rows)) return;
    mask[(j + 1) * W + (i + 1)] = 1;
    if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j;
  });
  const val = (i: number, j: number) => mask[(j + 1) * W + (i + 1)];
  const segs: [Pt, Pt][] = [];
  for (let j = Math.max(-1, j0 - 1); j < Math.min(rows, j1 + 1); j++) for (let i = Math.max(-1, i0 - 1); i < Math.min(cols, i1 + 1); i++) {
    const A = val(i, j + 1), B = val(i + 1, j + 1), C = val(i + 1, j), D = val(i, j);
    const idx = (A ? 8 : 0) | (B ? 4 : 0) | (C ? 2 : 0) | (D ? 1 : 0);
    if (idx === 0 || idx === 15) continue;
    const P: Record<string, Pt> = { T: [i + 0.5, j + 1], R: [i + 1, j + 0.5], B: [i + 0.5, j], L: [i, j + 0.5] };
    (LUT[idx] || []).forEach(sg => segs.push([P[sg[0]], P[sg[1]]]));
  }
  const key = (p: Pt) => (p[0] * 2) + "|" + (p[1] * 2);
  const bykey = new Map<string, [Pt, Pt][]>();
  segs.forEach(sg => ([0, 1] as const).forEach(e => {
    const k = key(sg[e]); if (!bykey.has(k)) bykey.set(k, []); bykey.get(k)!.push(sg);
  }));
  const used = new Set<[Pt, Pt]>(), loops: Pt[][] = [];
  segs.forEach(sg0 => {
    if (used.has(sg0)) return;
    const loop: Pt[] = [sg0[0], sg0[1]]; used.add(sg0);
    let cur = sg0[1];
    for (let g = 0; g < segs.length * 2; g++) {
      const nxt = (bykey.get(key(cur)) || []).find(sg => !used.has(sg));
      if (!nxt) break;
      used.add(nxt);
      cur = (key(nxt[0]) === key(cur)) ? nxt[1] : nxt[0];
      if (key(cur) === key(loop[0])) break;   // 闭合
      loop.push(cur);
    }
    if (loop.length >= 3) loops.push(loop);
  });
  return loops.map(lp => chaikin(lp.map(p => [bb.lonMin + (p[0] + 0.5) * pd, bb.latMin + (p[1] + 0.5) * pd] as Pt), smooth));
}
