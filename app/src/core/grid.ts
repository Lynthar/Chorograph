/* 地形网格（游戏真源）：程序化初稿逐格分类 + 手绘涂改叠加 + 官道格标记。
   语义与旧实现逐位一致（黄金基准锁定，密度由夹具显式写死）：格边由 gridStepDeg 一处定，
   涂改可带时段（地形纪元）与块尺寸（战术图继承的战略图涂改=1°粗块盖章）。 */
import { seedTerrain } from "./terrain.ts";
import { gen2Fine, isGen2 } from "./gen2.ts";
import { allComposites, canonComposite } from "./constants.ts";
import { activeAt } from "./time.ts";
import { segClipRect } from "./geometry.ts";
import { kmPerDeg, shortLon } from "./geo.ts";
import { AUTO_COLS_MIN, gridCaps, SCALE_PROFILES, scaleProfile, type GridCaps } from "./scale.ts";
import type { FieldGeom } from "./elev.ts";
import type { Gen2MesoField } from "./gen2.ts";
import type { SnapField } from "./snap.ts";
import { DEFAULT_BBOX, type BBox, type Edge, type Meta, type TerrainOverride, type WorldNode } from "./types.ts";

/* cells 存**复合串**（"地貌" 或 "地貌/生态"；旧 8 类 id 是其兼容子集）。seedTerrain 产 canonical 复合、
   涂改经 canonComposite 归一；消费点一律走 core/constants 的 terrainProps/flatten（不再直接查旧表）。 */
export interface Grid { bb: BBox; step: number; cols: number; rows: number; cells: string[][];
  /** v2 图的中尺度场（core/gen2.gen2Meso，同一张图、同一几何）：有它，底稿地类、连续基底与起伏取它。
      只经 buildGridCells 挂上——cells 的底稿随它变，按 Grid 实例记忆的基底、水面与起伏也只认新实例 */
  meso?: Gen2MesoField;
  /** 母图快照在这张网格上的展开（core/snap.snapField）：有它，底稿地类取它、没改过地貌的陆格高程取它。同样只经 buildGridCells 挂上 */
  snap?: SnapField;
  /** 经度铺满一圈的球面图才有：最东与最西两列相接，寻路与道路标格跨得过图廓。只由 wrapsRound 判 */
  wrap?: true }

/** 经度折进这张网格的图幅（铺满一圈的图；别的图与本来就在图幅里的原样返回） */
export const turnLon = (g: Pick<Grid, "bb" | "wrap">, lon: number): number =>
  !g.wrap || (lon >= g.bb.lonMin && lon <= g.bb.lonMax) ? lon : g.bb.lonMin + ((lon - g.bb.lonMin) % 360 + 360) % 360;

/** 经度铺满一圈的球面图：最东与最西两列相接 */
export const wrapsRound = (m: Meta, g: Pick<FieldGeom, "step" | "cols">): boolean => m.worldModel !== "flat" && Math.abs(g.cols * g.step - 360) < 1e-6;
/** 列号折进网格（铺满一圈的图越过图廓的从另一边接着数；别的图原样） */
export const turnCol = (g: Pick<Grid, "cols" | "wrap">, c: number): number => g.wrap ? (c % g.cols + g.cols) % g.cols : c;
/** 折线的一段裁进图幅，回两端 [x0, y0, x1, y1]，整段在外＝null：点的坐标来自存档，伸到天边的线不裁就逐格走，停不下来。
    铺满一圈的图走短边（画出来就是那一边），越过图廓的经度接着数，列号用 turnCol 折回 */
export function segInGrid(g: Pick<Grid, "bb" | "wrap">, a: readonly [number, number], b: readonly [number, number]): [number, number, number, number] | null {
  const { bb } = g, W = g.wrap ? 360 : 0, x0 = turnLon(g, a[0]), x1 = g.wrap ? x0 + shortLon(b[0] - a[0]) : b[0], y0 = a[1], y1 = b[1];
  const t = segClipRect(x0, y0, x1, y1, bb.lonMin - W, bb.latMin, bb.lonMax + W, bb.latMax);
  return t && [x0 + (x1 - x0) * t[0], y0 + (y1 - y0) * t[0], x0 + (x1 - x0) * t[1], y0 + (y1 - y0) * t[1]];
}

/* 地形网格的格边度数——**格边即最小笔刷**（笔刷只能整格地涂），也是涂改块与寻路格的粒度。
   缺 `meta.gridN` 走自动档（见下），写了就照写、只钳到各自域内。
   ⚠ 单一真源：笔刷尺度（core/brush）、涂域格（core/territory）、fprops 读数都要这个步长，
   而它们拿不到 ctx.grid——各自照抄一份「与 buildGridCells 同式」的注释就是漂移的起点。 */
export function gridStepDeg(meta: Meta | undefined): number {
  const m = meta || {};
  const bb = m.bbox || DEFAULT_BBOX;
  const P = scaleProfile(m), caps = gridCaps(m);
  const raw = Math.round(+(m.gridN as number)) || 0;
  const gn = raw > 0 ? Math.min(caps.gridNMax, Math.max(P.gridNMin, raw)) : autoGridN(m);
  /* 步长地板 0.0002°（≈22m@地球）：只防退化 bbox 把 step 压成 0，不再兼任成本闸——成本由列数
     上限管。⚠ 旧值 0.001°≈111m 会把「最小笔刷 100m」这条约定顶掉（更别提缺省 10000km 半径的
     世界，一格 175m），而列数上限已经把格数封住了，地板不必再管第二件事。
     ⚠ 纬跨/行数上限（2048；带底稿的战略图 4096）这一项是**覆盖保证**（2026-08 审查修正）：autoGridN 的行闸会被 60 列下限顶穿
     （0.01°×10° 的瘦高档 byRows=2 仍被抬到 60 列 → 5 万行），buildGridCells 的 2048 轴封顶随即
     把网格**静默截断**成只盖 4% 图幅——其余 96% 经 lonlatToCell 钳制复用边缘行＝地形/寻路全错
     还不报错。步长在源头抬粗到「2048 行装得下整个纬跨」，格粗而图幅完整；域内图 rows≤2000
     恒不触发＝逐位不变（经跨侧无此虞：gn 的上限恒小于行数上限）。 */
  return Math.max(0.0002, (bb.lonMax - bb.lonMin) / gn, (bb.latMax - bb.latMin) / caps.rowsMax);
}

/* 网格密度自动档(2026-08-12 立,2026-08-13 尺度定形批改战略锚定):
   **两个图种都不再有密度设置**,列数由本函数一处说了算,`meta.gridN` 是**创建时盖章的身份**
   (三个出生点 blankWorld/blankTacticalWorld/createTacticalWorld 都写;写了就照写,钳到各自域内)
   兼手编存档的逃生口;缺键(旧档)＝自动。盖章使旧图永远按建图当天的格边打开——本函数的常数
   此后演进只影响新图,「刷不动」类幽灵从根上绝迹。
   法则＝**盯着格边定列数、列数与总格数与行数再各封一道**:常规图幅拿到约定格边,超大图幅撞
   封顶后格自动放粗(大图密度低、小图密度高),而总格数恒有界。
   格边从**笔刷承诺反推**(32 档互异 ⇔ 格边 ≤ 相邻档差÷2;最小档恰值 ⇔ 最小档÷格边=奇数):
   战术 **100m/格**(=最小档恰 1 格;相邻档差 641.9m ⇒ 互异余量 3.2×);
   战略 **20⁄3≈6.67km/格**(=最小档恰 3 格=20km;相邻档差 15.48km ⇒ 余量 1.16×)。
   ⚠ 战略必须**公里锚定**不能锚度数:⅛° 在地球是 13.9km=超互异上限近一倍(48° 图实测 18/32 档),
   在出厂 10000km 星球是 3.47km=全球图 4 倍格数白花——承诺以公里计,格边就得以公里计。
   ⚠ **三道闸缺一不可**:列数上限管「又宽又扁」的图(360°×1° 照总格数能要出上万列);总格数
   上限管「又高又窄」的图(鄱阳湖 93×158km 只封列数实得 147 万格,实测揪出);行数项管极端瘦高
   档(护 buildGridCells 的 2048 轴封顶不被行向截断)。上限按**侵蚀/寻路/内存预算**定,不按网格
   重建成本(实测 80 万格重建仅 6ms)。战术方图边长 160 km 以内不撞闸(140 km=1400 列/196 万格),
   再大到上限 1000 km 撞列数封顶=格边放粗(1000 km 约 625 m);战略承诺域=解算格边 ≤7.74km(≈宽 1.39 万 km 且面积
   9000 万 km² 内),超域的导入/手编档同样放粗;放粗后 fprops 如实读数。
   ⚠ 缺键语义 2026-08-12 起有意改变(旧战术 140→自动、旧战略 1°→自动),作者裁定旧档皆测试
   产物;黄金基准不受影响——parity 把密度写进了夹具输入,冻的是数学不是默认策略。 */
export const STRAT_GRID_MAX = SCALE_PROFILES.strategic.gridNMax;
export function autoGridN(meta: Meta | undefined): number { return fitGridN(meta, scaleProfile(meta), 0); }
/** 目标格边在三道上限 caps 之内能开多少列；minCells＝照目标格边凑不满这么多格的图开到这么多格（0＝不管） */
export function fitGridN(meta: Meta | undefined, caps: GridCaps, minCells: number): number {
  const m = meta || {};
  const bb = m.bbox || DEFAULT_BBOX;
  const lon = Math.max(1e-9, bb.lonMax - bb.lonMin), lat = Math.max(1e-9, bb.latMax - bb.latMin);
  const P = scaleProfile(m);
  const want = Math.max(Math.round(lon * kmPerDeg(m) / P.cellKm), Math.round(Math.sqrt(minCells * lon / lat)));   // 照目标格边、照最少格数各要多少列
  const byCells = Math.floor(Math.sqrt(caps.cellCap * lon / lat));
  const byRows = Math.floor((caps.rowsMax - 48) * lon / lat);   // 行闸:rows=gn·lat/lon ≤2000（极端瘦高档 60 列下限仍可能顶穿,由 2048 轴护栏兜底截断）
  return Math.max(AUTO_COLS_MIN, Math.min(caps.gridNMax, want, byCells, byRows));
}

/* 程序化底稿 memo(2026-08-13 规模引擎批):seedTerrain 确定性纯函数,同几何同参数＝同底稿。
   实时笔刷每笔都全格重建(pointer 直调 rebuild),auto 模式逐格分类实测 ~276ns/格——百万格图
   每笔 293ms＝画不动;memo 命中改逐行拷贝(实测 106 万格 3.6ms,80×+)。单槽即可(一次只开一张
   图);存的是**未叠涂改的底稿**,发出去的恒是行拷贝(overrides 就地改格,不许写穿底稿)。
   键含 seedTerrain 读到的全部分量(几何定格心坐标、terrain/genSeed/genStyle 定分类),
   命中输出与不 memo 逐位一致(黄金基准即神谕)。 */
let seedMemo: { key: string; base: string[][] } | null = null;

/** 地形网格的几何（图幅、格边度数与行列数）：建格与生成器的河共用这一份，另算一份入海口就对不上岸线 */
export function gridGeom(meta: Meta | undefined): FieldGeom {
  const m = meta || {};
  const bb = m.bbox || DEFAULT_BBOX;
  const step = gridStepDeg(m), MAX = gridCaps(m).rowsMax;
  /* cols/rows 封顶 2048，带底稿的战略图 4096（合法图幅经三道闸均不及——逐位不变）：防超大/损坏 bbox 的 O(cols×rows) 分配 OOM。
     ⚠ ceil 前减 1e-9：方图的经跨与纬跨是两次不同的浮点减法（bbox 四位小数），140km 战场实测
     经跨 1.2591999999999928 / 纬跨 1.259200000000007 —— 后者 ÷step 得 1400.000000000016，
     ceil 出**整整一行**贴边细条（读数报 1400×1400 而实得 1400×1401，2026-08-13 CDP 揪出）。
     容差 1e-9 远大于千级格数的浮点误差（~5e-13）、又远小于任何真实的分数行。 */
  const cols = Math.min(MAX, Math.max(1, Math.ceil((bb.lonMax - bb.lonMin) / step - 1e-9))), rows = Math.min(MAX, Math.max(1, Math.ceil((bb.latMax - bb.latMin) / step - 1e-9)));
  return { bb, step, cols, rows };
}

/* 中尺度底稿按类号数组记忆：同一份中尺度场重建（换年、改涂改）只拷行 */
const mesoCellsMemo = new WeakMap<Uint8Array, string[][]>();
function mesoCells(cls: Uint8Array, cols: number, rows: number): string[][] {
  let base = mesoCellsMemo.get(cls);
  if (base) return base;
  const names = allComposites();
  base = [];
  for (let r = 0; r < rows; r++) { const row: string[] = new Array(cols); for (let c = 0; c < cols; c++) row[c] = names[cls[r * cols + c]]; base.push(row); }
  mesoCellsMemo.set(cls, base);
  return base;
}

/** 快照对得上这张图的网格才算数 */
const snapOf = (m: Meta, g: Pick<FieldGeom, "cols" | "rows">, snap: SnapField | null | undefined): SnapField | undefined =>
  m.terrain === "snapshot" && snap && snap.cols === g.cols && snap.rows === g.rows ? snap : undefined;

/** 底稿各格的复合串（没叠涂改；meso / snap 的含义同 buildGridCells）。多处共用同一份，只读 */
export function baseCells(meta: Meta | undefined, geom: Pick<FieldGeom, "bb" | "step" | "cols" | "rows">, meso?: Gen2MesoField, snap?: SnapField | null): string[][] {
  const m = meta || {};
  const { bb, step, cols, rows } = geom;
  if (m.terrain === "snapshot") {
    const sn = snapOf(m, geom, snap);
    return sn ? sn.cells : Array.from({ length: rows }, () => new Array<string>(cols).fill("plain"));
  }
  if (meso && isGen2(m)) return mesoCells(meso.cls, cols, rows);
  const mk = `${bb.lonMin},${bb.latMin},${bb.lonMax},${bb.latMax}|${step}|${cols}x${rows}|${m.terrain || ""}|${(m.genSeed as number) ?? ""}|${m.genStyle || ""}|${m.genVer ?? ""}|${m.genLand ?? ""}|${m.genMtn ?? ""}|${m.genIsl ?? ""}|${m.worldModel || ""}|${m.planetRadiusKm ?? ""}|${m.kmPerDeg ?? ""}`;
  if (seedMemo && seedMemo.key === mk) return seedMemo.base;
  let base: string[][];
  if (isGen2(m)) base = gen2Fine(m, { bb, step, cols, rows }).cells;   // v2：流域是全局量，整场算完再逐格取
  else {
    base = [];
    for (let r = 0; r < rows; r++) {
      const row: string[] = [];
      for (let c = 0; c < cols; c++) row.push(seedTerrain(m, bb.lonMin + (c + 0.5) * step, bb.latMin + (r + 0.5) * step));
      base.push(row);
    }
  }
  seedMemo = { key: mk, base };
  return base;
}

/**
 * @param meso v2 图同一几何上的中尺度场：给了就以它重判的地类为底稿、并挂在返回的 Grid 上（非 v2 图忽略）
 * @param snap 母图快照在同一几何上的展开：meta.terrain === "snapshot" 的图以它为底稿并挂在返回的 Grid 上；这种图不给它＝整幅平原
 */
export function buildGridCells(meta: Meta | undefined, overrides: TerrainOverride[] | undefined, yearNow: number, meso?: Gen2MesoField, snap?: SnapField | null): Grid {
  const m = meta || {};
  const geom = gridGeom(m), { bb, step, cols, rows } = geom;
  const ms = meso && isGen2(m) ? meso : undefined, sn = snapOf(m, geom, snap);
  const cells = baseCells(m, geom, meso, snap).map(row => row.slice());
  (overrides || []).forEach(o => {
    if (!activeAt(o, yearNow)) return;          // 地形涂改可带时段（山川随时间变化）
    const ot = canonComposite(o.t);             // 归一为 canonical 复合串（旧 id→复合，与 seed 一致；新组合原样）
    const rc = stampRect(o, { bb, step, cols, rows });
    if (!rc) return;
    for (let r = rc.r0; r <= rc.r1; r++) for (let c = rc.c0; c <= rc.c1; c++) cells[r][c] = ot;
  });
  const g: Grid = sn ? { bb, step, cols, rows, cells, snap: sn } : ms ? { bb, step, cols, rows, cells, meso: ms } : { bb, step, cols, rows, cells };
  if (wrapsRound(m, geom)) g.wrap = true;
  return g;
}

/** 涂改章覆盖的格矩形（闭区间、已裁进图幅；一格都罩不住＝null）。`step` 缺省＝本图格边＝单格章（点所在格），
    更粗的是继承自战略图的粗块章（lon/lat＝块心，铺满覆盖格）。类型格 / 高程场 / 侵蚀门 / 侵蚀输入四个消费者
    必须同一几何，各抄一份就会「门开了却无格可涂」；单格判据 `bs <= step * 1.001` 被黄金里差 1 ULP 的样本锁着，不许动。 */
export interface StampRect { c0: number; c1: number; r0: number; r1: number }
export function stampRect(o: { lon: number; lat: number; step?: number }, g: Pick<Grid, "bb" | "step" | "cols" | "rows">): StampRect | null {
  const { bb, step, cols, rows } = g;
  const bs = +(o.step as number) || step;
  if (bs <= step * 1.001) {
    const c = Math.floor((o.lon - bb.lonMin) / step), r = Math.floor((o.lat - bb.latMin) / step);
    return r >= 0 && r < rows && c >= 0 && c < cols ? { c0: c, c1: c, r0: r, r1: r } : null;
  }
  // 上沿退 1e-9：块边恰压在格线上时不把邻格算进来
  const c0 = Math.max(0, Math.floor((o.lon - bs / 2 - bb.lonMin) / step)), c1 = Math.min(cols - 1, Math.floor((o.lon + bs / 2 - bb.lonMin - 1e-9) / step));
  const r0 = Math.max(0, Math.floor((o.lat - bs / 2 - bb.latMin) / step)), r1 = Math.min(rows - 1, Math.floor((o.lat + bs / 2 - bb.latMin - 1e-9) / step));
  return c1 >= c0 && r1 >= r0 ? { c0, c1, r0, r1 } : null;
}

/** 两份地貌涂改各自盖出的格类型在哪些格上不同（1＝不同）：只看当年生效的涂改本身，不看底稿——
    分清「地貌是被涂改换掉的」还是「底稿自己换了判法」（中尺度场换了一份）时用 */
export function overrideDiff(a: TerrainOverride[] | undefined, b: TerrainOverride[] | undefined, g: Pick<Grid, "bb" | "step" | "cols" | "rows">, yearNow: number): Uint8Array {
  const n = g.cols * g.rows, ids = new Map<string, number>();
  const stamp = (list: TerrainOverride[] | undefined): Int32Array => {
    const s = new Int32Array(n);
    for (const o of list || []) {
      if (!activeAt(o, yearNow)) continue;
      const t = canonComposite(o.t), rc = stampRect(o, g);
      if (!rc) continue;
      let id = ids.get(t);
      if (!id) ids.set(t, id = ids.size + 1);
      for (let r = rc.r0; r <= rc.r1; r++) for (let c = rc.c0; c <= rc.c1; c++) s[r * g.cols + c] = id;
    }
    return s;
  };
  const sa = stamp(a), sb = stamp(b), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (sa[i] !== sb[i]) out[i] = 1;
  return out;
}

/** 官道降低沿途寻路代价：当年生效的道路连线（连两个地点的直线，或自由折线逐段）标记所经的图幅内的格（"r,c"） */
export function roadCellSet(nodes: WorldNode[], edges: Edge[], yearNow: number, grid: Grid): Set<string> {
  /* ⚠ 建索引而非 `nodes.find`：本函数在**每次网格重建、拨年与编辑**后都跑（host 与 boot 两个调用点），
     原先每条 road 边查两次、每次 O(N)——几千地点 + 上千官道即每次拨年千万次字符串比较，拖时间轴直接卡住。
     ⚠ **必须首个命中优先**（`has` 后才 `set`）：`nodes.find` 取的是第一个同 id 者，而 `new Map(nodes.map(…))`
     是后者覆盖前者——重复 id 的档上两者结果不同，这里是平价锁定模块，不能换语义。 */
  const idx = new Map<string, WorldNode>();
  for (const n of nodes) if (!idx.has(n.id)) idx.set(n.id, n);
  const byId = (id: string) => idx.get(id);
  const s = new Set<string>(), { bb, cols, rows } = grid, seen = new Uint8Array(cols * rows);
  /* 图幅外的格没有人查，不记；先认位图再进集合，同一段路重复多少条都便宜 */
  const put = (r: number, c0: number): void => {
    const c = turnCol(grid, c0);
    if (!(r >= 0 && c >= 0 && r < rows && c < cols) || seen[r * cols + c]) return;
    seen[r * cols + c] = 1; s.add(r + "," + c);
  };
  const mark = (a: { lon: number; lat: number }, b: { lon: number; lat: number }): void => {
    if (grid.wrap) {   // 画出来的路走短边（projectSeq），标的格也走短边：越过图廓的那截由 put 折回来
      const lon = turnLon(grid, +a.lon), d = shortLon(b.lon - a.lon);
      a = { lon, lat: a.lat }; b = { lon: lon + d, lat: b.lat };
    }
    if (grid.step >= 1) {
      /* 1° 及更粗的网格：40 段定数采样（黄金基准逐位不变）。⚠ 判据是**格粗不粗**不是图种
         （2026-08-12 正名）——战略图开了网格密度即走下面的精确走格，那正是对的：40 段在细网格上
         同样漏格，与「战术」二字无关。缺 gridN 的战略图 step 恒 1.0＝仍走这一支。 */
      const N = 40;
      for (let i = 0; i <= N; i++) {
        const lon = a.lon + (b.lon - a.lon) * i / N, lat = a.lat + (b.lat - a.lat) * i / N;
        put(Math.floor((lat - bb.latMin) / grid.step), Math.floor((lon - bb.lonMin) / grid.step));
      }
      return;
    }
    /* 地点的坐标来自存档，一端在天边的线逐格走停不下来：先裁进四边各外扩一幅的范围。端点离图幅不到一幅的不动，落格逐位照旧 */
    const W = bb.lonMax - bb.lonMin, H = bb.latMax - bb.latMin, x0 = +a.lon, y0 = +a.lat, x1 = +b.lon, y1 = +b.lat;
    const t = segClipRect(x0, y0, x1, y1, bb.lonMin - W, bb.latMin - H, bb.lonMax + W, bb.latMax + H);
    if (!t) return;
    const at = (k: number): [number, number] => [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
    const [ax, ay] = t[0] > 0 ? at(t[0]) : [x0, y0], [bx, by] = t[1] < 1 ? at(t[1]) : [x1, y1];
    /* 细网格（2026-07 特化 P0，当时只有战术图会走到）：定数采样步距达 3 格/段＝官道减速带断续、A* 不认路,
       且对角线在格内的弦可任意短（近角掠过）,加密倍率关不死漏格——改精确走格
       （Amanatides-Woo：按与格线的交点次序逐格推进,含起讫格;角上取整偏向恒定,无漏无飞格）。 */
    const ux0 = (ax - bb.lonMin) / grid.step, uy0 = (ay - bb.latMin) / grid.step;
    const ux1 = (bx - bb.lonMin) / grid.step, uy1 = (by - bb.latMin) / grid.step;
    let cx = Math.floor(ux0), cy = Math.floor(uy0);
    const gx = Math.floor(ux1), gy = Math.floor(uy1);
    const dx = ux1 - ux0, dy = uy1 - uy0;
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
    const tdx = dx === 0 ? Infinity : Math.abs(1 / dx), tdy = dy === 0 ? Infinity : Math.abs(1 / dy);
    let tmx = dx === 0 ? Infinity : (dx > 0 ? cx + 1 - ux0 : ux0 - cx) * tdx;
    let tmy = dy === 0 ? Infinity : (dy > 0 ? cy + 1 - uy0 : uy0 - cy) * tdy;
    put(cy, cx);
    for (let i = Math.abs(gx - cx) + Math.abs(gy - cy); i > 0 && (cx !== gx || cy !== gy); i--) {
      if (tmx < tmy) { cx += sx; tmx += tdx; } else { cy += sy; tmy += tdy; }
      put(cy, cx);
    }
    put(gy, gx);   // 端点恰落格线时浮点可致提前收尾——终点格（乙地所在格）恒补
  };
  for (const e of edges) {
    if (e.type !== "road" || !activeAt(e, yearNow)) continue;
    if (Array.isArray(e.pts) && e.pts.length >= 2) {
      for (let i = 1; i < e.pts.length; i++) {
        const s = segInGrid(grid, e.pts[i - 1], e.pts[i]);
        if (s) mark({ lon: s[0], lat: s[1] }, { lon: s[2], lat: s[3] });
      }
      continue;
    }
    if (!e.from || !e.to) continue;
    const a = byId(e.from), b = byId(e.to);
    if (a && b) mark(a, b);
  }
  return s;
}
