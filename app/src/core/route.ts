/* A* 加权寻路与行军报告（自 v0.14 index.html 原样迁移，黄金基准平价锁定）。
   旧实现读 state.grid/state.world——这里全部显式传参：grid=buildGridCells 产物，
   roads=roadCellSet 产物（官道格 ×0.5 提速）。
   ⚠ 开集 2026-08-13 起是**保平手语义的二叉堆**：旧「Map 线性扫最小 f、平手保留先入者」的
   弹出序被 (f, 首入序) 字典序逐位复刻（证明见 astar 内注），黄金基准与随机夹具对照双锁——
   改堆序/tie-break 即改平手路径。 */
import { terrainProps, flattenTerrain } from "./constants.ts";
import { distKm, shortLon } from "./geo.ts";
import { activeAt } from "./time.ts";
import { roadCellSet, turnLon, type Grid } from "./grid.ts";
import type { Arm, Meta, World, WorldNode } from "./types.ts";

export type LL = [number, number];
export interface RouteResult { path: LL[]; dist: number }

/** 单格通行代价：水军只走 水域/沿海/沼泽（1.0）；陆军按地形，官道格减半；越界=∞。
    经 terrainProps 兼容复合地形（旧 8 类逐位精确）。 */
export function cellCost(grid: Grid, roads: Set<string> | undefined, r: number, c: number, arm: Arm): number {
  const t = grid.cells[r] && grid.cells[r][c];
  if (!t) return Infinity;
  const p = terrainProps(t);
  if (arm === "water") return p.water ? 1.0 : Infinity;
  let base = p.land;
  if (roads && roads.has(r + "," + c)) base *= 0.5;   // 官道提速
  return base;
}

/**
 * 吃水 draftM 米的船走不了的格（1＝不走）：水深不够的水格，连同能行船却不是水面的格（沼泽、沿海的地，没有水深可言）。
 * 没有水深数据的水格照走。
 * @param depth core/elev.bedDepth 给的水深；这张图没有水深数据＝null，此时返回 null（不设限）
 */
export function shoalCells(grid: Grid, depth: Float32Array | null, draftM: number): Uint8Array | null {
  if (!depth || !(draftM > 0)) return null;
  const { cols, rows } = grid, out = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, p = terrainProps(grid.cells[r][c]);
    if (p.lf === "water" ? depth[i] < draftM : p.water) out[i] = 1;
  }
  return out;
}
/** 把这些格换成陆地的网格，只给水行寻路用：里程、折合里程与沿途地形都照它算 */
export function withShoals(grid: Grid, shoal: Uint8Array): Grid {
  const { cols } = grid;
  return { ...grid, cells: grid.cells.map((row, r) => {
    const b = r * cols, k = shoal.subarray(b, b + cols);
    return k.includes(1) ? row.map((t, c) => (k[c] ? "plain" : t)) : row;
  }) };
}

export function cellCenter(grid: Grid, r: number, c: number): LL {
  return [grid.bb.lonMin + (c + 0.5) * grid.step, grid.bb.latMin + (r + 0.5) * grid.step];
}

export function lonlatToCell(grid: Grid, lon: number, lat: number): [number, number] {
  return [Math.max(0, Math.min(grid.rows - 1, Math.floor((lat - grid.bb.latMin) / grid.step))),
          Math.max(0, Math.min(grid.cols - 1, Math.floor((turnLon(grid, lon) - grid.bb.lonMin) / grid.step)))];
}
/** 相邻两点之间那一小段落在哪一格：取中点。铺满一圈的图上两点可能各在图廓一边，按短边取 */
function midCell(grid: Grid, p: LL, q: LL): [number, number] {
  return lonlatToCell(grid, grid.wrap ? p[0] + shortLon(q[0] - p[0]) / 2 : (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
}

/** A*：八向、代价=两格均值×大圆里程；返回途经格心折线与总里程，不可达=null。铺满一圈的图（grid.wrap）左右两列相邻 */
export function astar(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined,
  startLL: LL, goalLL: LL, arm: Arm): RouteResult | null {
  const [sr, sc] = lonlatToCell(grid, startLL[0], startLL[1]);
  const [gr, gc] = lonlatToCell(grid, goalLL[0], goalLL[1]);
  /* 起格通行门（2026-08-31 审查）：终格早有守卫——下方邻格代价门让不可通行的格永远进不了开放集；
     起格却是直接置 gScore=0 入集的，∞ 起格的首步代价是 ∞ 却仍满足 `!gScore.has(nk)` 被压进堆，
     一路 ∞ 松弛下去最终返回一条几何上存在、规则上非法的航路（水军自陆格起步可达相邻水域）。
     ⚠ 同时盖住「起终同格且该格不可通行」：那条路径连一次邻格判定都不经过，旧码返 dist:0 谎报可达。 */
  if (!isFinite(cellCost(grid, roads, sr, sc, arm))) return null;
  const key = (r: number, c: number) => r * grid.cols + c;
  /* 开集＝二叉堆＋懒删除（2026-08-13 规模引擎批）：旧实现每次弹出线性扫全 open 取最小 f
     （平手取 Map 插入序里最早者,严格小于）——4.6 万格图无感,196 万格图上长途一单分钟级。
     堆序取 **(f, 首入序) 字典序**,与旧弹出序**逐位相同**,证明：Map 迭代序=插入序,且已在集内
     的键 set() 更新值**不换位置**、弹出后再入才排队尾——故「扫描取首个严格更小者」恰=先比 f
     再比首入序;此处 seq 依同规发放（在集=保旧 seq,不在集=发新号）,字典序堆弹出即同一元。
     堆里的旧条目（同键被更新过 f）弹出时对不上 open 现值＝过期跳过,不计入 guard（guard 计的
     是与旧实现一致的**真实弹出数**）。 */
  const open = new Map<number, { r: number; c: number; f: number; seq: number }>(), came = new Map<number, number>(), gScore = new Map<number, number>();
  /* 启发式：裸大圆距离在官道 0.5× 之下会高估剩余代价（不可采纳）→ 可能绕过官道给出次优路径。
     **细网格（step<1）×0.5 恢复可采纳；1° 粗网格保持旧式**——粗网格那一支的 hK=1 明知不可采纳,
     留着纯为黄金基准（平手保留先入者=遍历顺序即语义，动了启发式即动平手路径）。
     ⚠ 判据是**格细不细**不是图种（2026-08-12 正名）：战略图开了网格密度也走 0.5 支＝拿到最优路,
     这是**有意**的（缺 gridN 的战略图 step 恒 1.0＝黄金基准原样）。 */
  const hK = grid.step < 1 ? 0.5 : 1;
  const h = (r: number, c: number) => {
    const [lo, la] = cellCenter(grid, r, c), [glo, gla] = cellCenter(grid, gr, gc);
    return distKm(meta, lo, la, glo, gla) * hK;
  };
  /* 并行数组小顶堆（f 主序、seq 次序）；hpush/hpop 是教科书二叉堆,无平衡魔法 */
  const hf: number[] = [], hs: number[] = [], hk: number[] = [];
  const less = (a: number, b: number) => hf[a] < hf[b] || (hf[a] === hf[b] && hs[a] < hs[b]);
  const hswap = (a: number, b: number) => {
    let t = hf[a]; hf[a] = hf[b]; hf[b] = t;
    t = hs[a]; hs[a] = hs[b]; hs[b] = t;
    t = hk[a]; hk[a] = hk[b]; hk[b] = t;
  };
  const hpush = (f: number, seq: number, k: number) => {
    let i = hf.length;
    hf.push(f); hs.push(seq); hk.push(k);
    while (i > 0) { const p = (i - 1) >> 1; if (less(i, p)) { hswap(i, p); i = p; } else break; }
  };
  const hpop = (): [number, number, number] => {
    const out: [number, number, number] = [hf[0], hs[0], hk[0]];
    const last = hf.length - 1;
    hswap(0, last); hf.pop(); hs.pop(); hk.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m2 = i;
      if (l < hf.length && less(l, m2)) m2 = l;
      if (r < hf.length && less(r, m2)) m2 = r;
      if (m2 === i) break;
      hswap(i, m2); i = m2;
    }
    return out;
  };
  let seqN = 0;
  gScore.set(key(sr, sc), 0); open.set(key(sr, sc), { r: sr, c: sc, f: h(sr, sc), seq: 0 });
  hpush(h(sr, sc), 0, key(sr, sc));
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
  /* guard：定数 20 万 → max(20 万, 2×格数)——20 万只覆盖 196 万格图的一成,山地长途会假报
     「不可达」（功能断裂不只是慢）;黄金域(1° 网格,6.5 万格)上限仍恰 20 万＝行为原样。
     2× 因 0.5× 启发式可采纳但不一致,格可被再松弛重弹,1× 不够。 */
  const guardMax = Math.max(200000, 2 * grid.cols * grid.rows);
  let guard = 0;
  while (hf.length) {
    const [ef, eseq, ek] = hpop();
    const cur = open.get(ek);
    if (!cur || cur.f !== ef || cur.seq !== eseq) continue;   // 过期堆条目（该键已更新/已弹出）＝跳过,不计 guard
    open.delete(ek);
    if (++guard > guardMax) break;
    if (cur.r === gr && cur.c === gc) {
      const path: LL[] = [];
      let k: number | undefined = ek;
      while (k !== undefined) { const r = Math.floor(k / grid.cols), c = k % grid.cols; path.push(cellCenter(grid, r, c)); k = came.get(k); }
      path.reverse();
      let dist = 0;
      for (let i = 1; i < path.length; i++) dist += distKm(meta, path[i - 1][0], path[i - 1][1], path[i][0], path[i][1]);
      return { path, dist };
    }
    for (const [dr, dc] of dirs) {
      const nr = cur.r + dr, nc = grid.wrap ? (cur.c + dc + grid.cols) % grid.cols : cur.c + dc;
      if (nr < 0 || nc < 0 || nr >= grid.rows || nc >= grid.cols) continue;
      const cost = cellCost(grid, roads, nr, nc, arm);
      if (!isFinite(cost)) continue;
      const [lo1, la1] = cellCenter(grid, cur.r, cur.c), [lo2, la2] = cellCenter(grid, nr, nc);
      const step = distKm(meta, lo1, la1, lo2, la2) * ((cellCost(grid, roads, cur.r, cur.c, arm) + cost) / 2);
      const nk = key(nr, nc), tentative = gScore.get(key(cur.r, cur.c))! + step;
      if (!gScore.has(nk) || tentative < gScore.get(nk)!) {
        came.set(nk, key(cur.r, cur.c)); gScore.set(nk, tentative);
        const nf = tentative + h(nr, nc);
        const ex = open.get(nk);
        const seq = ex ? ex.seq : ++seqN;   // 在集＝保位（首入序不变,同 Map set 不换位置）;不在集（新/曾弹出）＝排队尾
        open.set(nk, { r: nr, c: nc, f: nf, seq });
        hpush(nf, seq, nk);
      }
    }
  }
  return null;
}

/** 把 astar 的格心折线接上精确端点，返回完整折线与它的总长。**行军里程口径的单一真源。**
    ⚠ 格心折线漏掉两端「精确端点 → 自家格心」的连接段：端点靠近格边时算出的行程会**短过直线**
      （迂回率 <1，几何上不可能），而这个里程直接喂各速度档耗时与 unitLegs 的超速判定。
    ⚠ 起讫同格（astar 给不出第二个格心）＝端点直连：那一格内本就无路可绕，绕去格心是凭空多算。
    ⚠ 端点恰落在格心上时去重，免留零长段（下游 projectSeq 与 routeReport 都按段遍历）。 */
export function endToEnd(meta: Meta | undefined, res: RouteResult, A: LL, B: LL): RouteResult {
  const raw: LL[] = res.path.length >= 2 ? [A, ...res.path, B] : [A, B];
  const path: LL[] = [];
  for (const q of raw) {
    const last = path[path.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) path.push(q);
  }
  let dist = 0;
  for (let i = 1; i < path.length; i++) dist += distKm(meta, path[i - 1][0], path[i - 1][1], path[i][0], path[i][1]);
  return { path, dist };
}

/* ── 折合里程：平原上不走路 1 km 记 1 km，别处乘选路用的那份代价（cellCost，官道减半）——选路与耗时同一个量 ── */

/** 折线的折合里程（km）：每一小段的长度 × 两端格代价的均值，与 astar 的步代价同式 */
export function pathEffort(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined, path: LL[], arm: Arm): number {
  let eff = 0;
  for (let i = 1; i < path.length; i++) {
    const [p, q] = [path[i - 1], path[i]], [r1, c1] = lonlatToCell(grid, p[0], p[1]), [r2, c2] = lonlatToCell(grid, q[0], q[1]);
    eff += distKm(meta, p[0], p[1], q[0], q[1]) * (cellCost(grid, roads, r1, c1, arm) + cellCost(grid, roads, r2, c2, arm)) / 2;
  }
  return eff;
}

/** a 到 b 的直线在每条格线处切开，相邻两点之间恰在一格里（图幅外的部分并进进出图幅的那一格）。
    铺满一圈的图上直线走短边，跨过图廓的那截经度接着往外数（不折回来），返回的点因此是连续的。
    走格借官道标格那一套：roadCellSet 返回的集合按走到的先后排，相邻两格隔着的那条格线就是切点 */
function cutLine(grid: Grid, a: LL, b: LL): LL[] {
  const { bb, step, cols } = grid;
  if (grid.wrap) { const x = turnLon(grid, a[0]); b = [x + shortLon(b[0] - a[0]), b[1]]; a = [x, a[1]]; }
  const dx = b[0] - a[0], dy = b[1] - a[1], eps = 1e-9 * step / Math.hypot(dx, dy);
  const out: LL[] = [a];
  let last = 0, off = 0, p: number[] | null = null;
  for (const key of roadCellSet([], [{ type: "road", pts: [a, b] }], 0, grid)) {
    const q = key.split(",").map(Number);
    q[1] += off;
    if (p && grid.wrap && Math.abs(q[1] - p[1]) > cols / 2) { const s = q[1] < p[1] ? cols : -cols; off += s; q[1] += s; }   // 跨过图廓：列号接着数
    if (p) {
      const k = q[1] !== p[1] ? (bb.lonMin + Math.max(q[1], p[1]) * step - a[0]) / dx : (bb.latMin + Math.max(q[0], p[0]) * step - a[1]) / dy;
      if (k > last + eps && k < 1 - eps) { out.push([a[0] + dx * k, a[1] + dy * k]); last = k; }   // 只擦着格角的格不单独成段：它走不了也不算挡路
    }
    p = q;
  }
  out.push(b);
  return out;
}

/** 切开的直线（cutLine）的折合里程（km）：逐段长度 × 所在那一格的代价；压到走不了的格＝∞ */
function lineEffort(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined, line: LL[], arm: Arm): number {
  let eff = 0;
  for (let i = 1; i < line.length; i++) {
    const [p, q] = [line[i - 1], line[i]], [r, c] = midCell(grid, p, q);
    eff += distKm(meta, p[0], p[1], q[0], q[1]) * cellCost(grid, roads, r, c, arm);
  }
  return eff;
}

/** 取的哪条：line 图上那条直线 · road 沿路 · detour 绕行 · none 两条都走不通，按直线里程记 */
export type RouteVia = "line" | "road" | "detour" | "none";
/** 行程账取的那条路线：path 折线、dist 它的里程、eff 折合里程（km；飞行与走不通＝里程） */
export interface EffortRoute extends RouteResult { via: RouteVia; eff: number }

/** 图上的直线与寻路折线各算折合里程，取小的，平手取直线——平地上账面里程就是图上量得到的那一段。
    折线赢过直线的那部分多半省在官道减半上＝沿路，否则＝绕行（绕开水面或难走的地） */
export function effortRoute(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined, a: LL, b: LL, arm: Arm): EffortRoute {
  const km = distKm(meta, a[0], a[1], b[0], b[1]);
  if (arm === "air" || km === 0) return { via: "line", path: [a, b], dist: km, eff: km };   // 原地不动没有路可走：停在走不了的格上也不算走不通
  const line = cutLine(grid, a, b), lineEff = lineEffort(meta, grid, roads, line, arm);
  const found = astar(meta, grid, roads, a, b, arm), full = found && endToEnd(meta, found, a, b);
  const eff = full ? pathEffort(meta, grid, roads, full.path, arm) : Infinity;
  if (full && eff < lineEff * (1 - 1e-9)) {   // 只差浮点零头的算平手，否则平地上沿格心走的一段会记成绕行
    const byRoad = pathEffort(meta, grid, undefined, full.path, arm) - eff;
    return { ...full, eff, via: 2 * byRoad >= lineEff - eff ? "road" : "detour" };
  }
  return isFinite(lineEff) ? { via: "line", path: line, dist: km, eff: lineEff } : { via: "none", path: [a, b], dist: km, eff: km };
}

export interface RouteReport { terr: Record<string, number>; via: WorldNode[] }

/** 行军沿途报告：地形分段里程 + 途经地点（endIds=起讫点自身，不列入途经；只列当年存在的地点） */
export function routeReport(meta: Meta | undefined, grid: Grid, nodes: WorldNode[], yearNow: number,
  route: RouteResult | null, endIds?: Set<string>): RouteReport | null {
  const p = route && route.path;
  if (!p || p.length < 2) return null;
  const terr: Record<string, number> = {};
  for (let i = 1; i < p.length; i++) {
    const km = distKm(meta, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]);
    const [r, c] = midCell(grid, p[i - 1], p[i]);
    const t = grid.cells[r] && grid.cells[r][c];
    if (t) { const ft = flattenTerrain(t); terr[ft] = (terr[ft] || 0) + km; }   // 沿途报告按旧 8 类归并（P6 可改 terrainProps.名 显示）
  }
  const via: { n: WorldNode; idx: number }[] = [];
  /* 途经半径随格距：旧值 0.55 是 1° 战略格的「半格多一点」——战术细网格（井陉全宽 0.24°）
     照抄 0.55° 会把全图地点都判成途经；0.55×step 在战略 step=1 逐位等于旧值（平价锁定）。 */
  const near = 0.55 * grid.step;
  nodes.forEach(n => {
    if (endIds && endIds.has(n.id)) return;
    if (!activeAt(n, yearNow)) return;   // 途经报告只列当年存在的地点
    for (let i = 0; i < p.length; i++) {
      if (Math.abs(grid.wrap ? shortLon(n.lon - p[i][0]) : n.lon - p[i][0]) <= near && Math.abs(n.lat - p[i][1]) <= near) { via.push({ n, idx: i }); break; }
    }
  });
  via.sort((a, b) => a.idx - b.idx);
  return { terr, via: via.map(v => v.n) };
}

export interface RoutePoint { lon: number; lat: number; node?: WorldNode | null }

export interface MeasureResult { legs: { km: number }[]; total: number }

/** 量距：多点折线逐段里程 + 合计（球面=大圆/平面=直线，随 meta.worldModel） */
export function measureLegs(meta: Meta | undefined, pts: RoutePoint[]): MeasureResult {
  const legs: { km: number }[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const km = distKm(meta, pts[i - 1].lon, pts[i - 1].lat, pts[i].lon, pts[i].lat);
    legs.push({ km });
    total += km;
  }
  return { legs, total };
}
export interface ComputedRoute {
  path: LL[] | null; dist: number | null; straight: number; arm: Arm;
  report?: RouteReport | null; fail?: boolean;
}

/** 行军计算总入口（对应旧 computeRoute，纯化）：飞行=直线；陆/水军 A*，附沿途报告与迂回率素材 */
export function computeRoute(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined,
  world: Pick<World, "nodes">, yearNow: number, A: RoutePoint, B: RoutePoint, arm: Arm): ComputedRoute {
  if (arm === "air") {
    const dist = distKm(meta, A.lon, A.lat, B.lon, B.lat);
    return { dist, straight: dist, path: null, arm: "air" };
  }
  const res = astar(meta, grid, roads, [A.lon, A.lat], [B.lon, B.lat], arm);
  const straight = distKm(meta, A.lon, A.lat, B.lon, B.lat);
  if (res) {
    const endIds = new Set([A, B].filter(p => p.node).map(p => p.node!.id));
    // 端到端口径（见 endToEnd 头注）；修在消费层不修 astar——格心折线的总长本就是 astar 的契约
    const full = endToEnd(meta, res, [A.lon, A.lat], [B.lon, B.lat]);
    return { ...full, straight, arm, report: routeReport(meta, grid, world.nodes, yearNow, full, endIds) };
  }
  return { path: null, dist: null, straight, arm, fail: true };
}

/** 量距面板「行军」按折合里程算的那份：path 为 null＝飞行或走不通（同 computeRoute） */
export interface MarchRoute extends ComputedRoute { via: RouteVia; eff: number }

/** 新口径的行军计算：路线取法与行程账同一处（effortRoute），附沿途报告 */
export function computeMarch(meta: Meta | undefined, grid: Grid, roads: Set<string> | undefined,
  world: Pick<World, "nodes">, yearNow: number, A: RoutePoint, B: RoutePoint, arm: Arm): MarchRoute {
  const { via, path, dist, eff } = effortRoute(meta, grid, roads, [A.lon, A.lat], [B.lon, B.lat], arm);
  const straight = distKm(meta, A.lon, A.lat, B.lon, B.lat);
  if (via === "none") return { path: null, dist: null, straight, arm, fail: true, via, eff };
  if (arm === "air") return { path: null, dist, straight, arm, via, eff };
  const endIds = new Set([A, B].flatMap(p => p.node ? [p.node.id] : []));
  return { path, dist, straight, arm, via, eff, report: routeReport(meta, grid, world.nodes, yearNow, { path, dist }, endIds) };
}
