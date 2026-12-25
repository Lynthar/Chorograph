/* 领域常量（自 v0.14 index.html 原样迁移；黄金基准测试与旧实现深度比对——
   改这里的任何数值都是行为变更，须先想清楚旧存档兼容）。 */
import { tget } from "./util.ts";
import type { Arm, Climate, Ecotype, Landform, MarkShape, NoteMark, Op, TerrainId, WorldNode } from "./types.ts";

/** 水陆判据：高程低于所在格水面 − WATER_EPS 即水（视线判定与侵蚀的陆地下限读它；着色器与 CPU 瓦片写的是字面 0.02，要改一起改） */
export const WATER_EPS = 0.02;
/** 水格床面封在水面 + SHORE_E 以下：渲染端「低于水面即水」的判据才成立 */
export const SHORE_E = -0.03;
/** 陆地的下限与侵蚀基准面（相对所在格水面）：落在水陆判据线上，抬 1e-4 免 Float32 舍入落到线下显示成水 */
export const SHORE_LAND = -WATER_EPS + 1e-4;
/** 没有水面（画的盆地里没有水邻的陆格）：「高程 < 水面 − WATER_EPS」恒不成立、陆地钳不到它；取有限值，Float32 与纹理照常装得下 */
export const NO_WATER = -1000;

/** 平滑阶：x 钳到 0..1 再取 3t² − 2t³。生成链的产出逐位靠它，换一种算法或次序＝已有的自动生成图地形全变 */
export const sstep = (x: number): number => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };

/* 8 种地形：显示名 / 陆军寻路代价 / 底色 */
export const TERRAIN: Record<TerrainId, { 名: string; land: number; color: string }> = {
  plain:    { 名: "平原", land: 1.0, color: "#d7e3b8" },
  coast:    { 名: "沿海", land: 1.1, color: "#cfe6cf" },
  hill:     { 名: "丘陵", land: 1.6, color: "#c9cf9a" },
  forest:   { 名: "森林", land: 1.8, color: "#9fbf8e" },
  desert:   { 名: "荒漠", land: 1.4, color: "#e6d9ad" },
  marsh:    { 名: "水泽", land: 2.4, color: "#a9ccc4" },
  mountain: { 名: "山地", land: 3.2, color: "#c2b199" },
  water:    { 名: "水域", land: 9.0, color: "#a9c7de" }
};
export const TERRAIN_ORDER: TerrainId[] = ["plain", "coast", "hill", "forest", "desert", "marsh", "mountain", "water"];

/* 手绘布景（Inkarnate 式点缀，与寻路网格无关，纯视觉） */
export const DECOR: Record<string, { 名: string }> = {
  peak: { 名: "雪峰" }, mount: { 名: "山峰" }, hillock: { 名: "丘陵" },
  tree: { 名: "乔木" }, pine: { 名: "松林" }, shrub: { 名: "灌丛" },
  reed: { 名: "沼草" }, dune: { 名: "沙丘" }, rock: { 名: "岩石" }
};
/* 各布景印章的基准像素尺寸（× d.size × 缩放；自 v0.14 DECOR_BASE 迁移） */
export const DECOR_BASE: Record<string, number> = {
  peak: 11, mount: 9, hillock: 5.5, tree: 5, pine: 5.5, shrub: 4, reed: 4.5, dune: 6, rock: 4
};
/** 自定义印章（kind:"img:<id>"）默认基准像素（长边 × size × 缩放；与内置雪峰相当） */
export const DECOR_BASE_IMG = 14;

/* 生态区配套：每种地形自动散布的点缀（确定性哈希，不会漂移）
   条目：k=印章 p=每格概率 s=基准大小 dx/dy=格内附加偏移 */
export const TERRAIN_ECO: Partial<Record<TerrainId, { k: string; p: number; s: number; dx?: number; dy?: number }[]>> = {
  mountain: [{ k: "peak", p: 0.55, s: 10 }, { k: "peak", p: 0.22, s: 6.5, dx: 0.34, dy: 0.12 }],
  hill:     [{ k: "mount", p: 0.4, s: 5.5 }, { k: "shrub", p: 0.1, s: 2.8, dx: -0.3, dy: 0.25 }],
  forest:   [{ k: "tree", p: 0.85, s: 4.6 }, { k: "tree", p: 0.55, s: 3.8, dx: 0.3, dy: -0.22 }, { k: "pine", p: 0.4, s: 5, dx: -0.32, dy: 0.18 }],
  desert:   [{ k: "dune", p: 0.34, s: 6 }, { k: "rock", p: 0.08, s: 3.5, dx: 0.3, dy: 0.3 }],
  marsh:    [{ k: "reed", p: 0.5, s: 4.5 }, { k: "reed", p: 0.28, s: 3.6, dx: 0.35, dy: 0.2 }],
  plain:    [{ k: "shrub", p: 0.06, s: 3.2 }, { k: "tree", p: 0.045, s: 4, dx: -0.3, dy: 0.2 }],
  coast:    [{ k: "shrub", p: 0.08, s: 3 }, { k: "rock", p: 0.04, s: 2.8, dx: 0.3, dy: -0.2 }]
};

/* 图层定义 + 预设（tacOnly=战术图专属） */
export interface LayerDef { id: string; 名: string; on: boolean; tacOnly?: boolean }
export const LAYERS: LayerDef[] = [
  { id: "terrain", 名: "地形底图", on: true },
  { id: "contour", 名: "等高线", on: false },
  /* 标高点（2026-09-14，平价白名单）：规则场局部高点与内陆水面的高程数字——晕渲只承载坡度不承载高差 */
  { id: "spots", 名: "标高点", on: true },
  { id: "decor", 名: "布景(手绘点缀)", on: true },
  { id: "graticule", 名: "经纬网", on: false },
  { id: "politics", 名: "政治·派系范围", on: true },
  { id: "range", 名: "地点范围", on: true },
  { id: "road", 名: "道路", on: true },
  /* 轨道（2026-12-23，平价白名单）：铁路一类的线；只是标注，寻路不吃 */
  { id: "rail", 名: "轨道", on: true },
  { id: "river", 名: "河流", on: true },
  { id: "trade", 名: "商路·经济", on: true },
  /* 工事（2026-07 特化柱B，平价白名单）：壁垒/长城/堑壕/岸线线型——不设 tacOnly（长城属战略语汇） */
  { id: "wall", 名: "工事(壁垒·岸线)", on: true },
  { id: "nodes", 名: "地点", on: true },
  { id: "labels", 名: "地名标签", on: true },
  { id: "notes", 名: "标注(自由文本)", on: true },
  { id: "events", 名: "军事·战役(事件点)", on: true },
  { id: "arrows", 名: "军事·作战线(攻势/防线)", on: true },
  /* 部队层不设 tacOnly（2026-07-31）：战略图也可摆基础部队（名称/归属/兵种/兵力/速度＋逐年位置）——
     军团的多年推进属战略语汇。火力/视野仍是战术图专属＝战场尺度的账目。行军尾迹层已撤（轨迹改成手画的线，归作战线层） */
  { id: "units", 名: "军事·部队(兵棋)", on: true },
  { id: "ranges", 名: "军事·火力射程", on: true, tacOnly: true },
  /* 视野（v0.15 新增，平价白名单）：部队侦察/瞭望半径点线圈 */
  { id: "vision", 名: "军事·视野范围", on: true, tacOnly: true },
  /* 雷达覆盖（2026-09-09 视域第二批，平价白名单）：现代战术图（meta.period）才画、层面板才出行 */
  { id: "radar", 名: "军事·雷达覆盖", on: true, tacOnly: true }
];
export const PRESETS: Record<string, Record<string, 1>> = {
  "政治": { terrain: 1, politics: 1, range: 1, road: 1, rail: 1, nodes: 1, labels: 1, notes: 1 },
  "军事": { terrain: 1, politics: 1, range: 1, road: 1, rail: 1, river: 1, wall: 1, nodes: 1, labels: 1, notes: 1, events: 1, arrows: 1, units: 1, ranges: 1, vision: 1, radar: 1 },
  "经济": { terrain: 1, road: 1, rail: 1, river: 1, trade: 1, range: 1, nodes: 1, labels: 1, notes: 1 },
  "地理": { terrain: 1, contour: 1, spots: 1, decor: 1, graticule: 1, river: 1, range: 1, nodes: 1, labels: 1, notes: 1 },
  "战术": { terrain: 1, contour: 1, spots: 1, decor: 1, road: 1, rail: 1, river: 1, wall: 1, range: 1, nodes: 1, labels: 1, notes: 1, events: 1, arrows: 1, units: 1, ranges: 1, vision: 1, radar: 1 },   // contour: 战场地文=棱线/凹路,等高线即战术图的骨架（2026-07 特化 P0 白名单）；wall=柱B 同批白名单
  "全部": { terrain: 1, contour: 1, spots: 1, decor: 1, graticule: 1, politics: 1, range: 1, road: 1, rail: 1, river: 1, trade: 1, wall: 1, nodes: 1, labels: 1, notes: 1, events: 1, arrows: 1, units: 1, ranges: 1, vision: 1, radar: 1 }
};

/* 地点类型（11 类）→ 记号。rank 控制随缩放显隐：0=永远可见…4=贴近才见 */
export const NODE_STYLE: Record<string, { r: number; sym: string; 名: string; rank: number; shape: string }> = {
  capital:  { r: 8, sym: "★", 名: "都城", rank: 0, shape: "star" },
  major:    { r: 6.5, sym: "◉", 名: "主要城市", rank: 1, shape: "ring" },
  city:     { r: 5, sym: "●", 名: "城市", rank: 2, shape: "dot" },
  town:     { r: 4, sym: "○", 名: "城镇", rank: 3, shape: "dot" },
  village:  { r: 3, sym: "·", 名: "乡村", rank: 4, shape: "dot" },
  fortress: { r: 6, sym: "▲", 名: "要塞", rank: 1, shape: "tri" },
  port:     { r: 5, sym: "⚓", 名: "港口", rank: 2, shape: "dot" },
  ford:     { r: 4.5, sym: "═", 名: "渡口", rank: 3, shape: "rect" },
  event:    { r: 5.5, sym: "▽", 名: "事件点", rank: 2, shape: "triDown" },
  resource: { r: 5, sym: "◆", 名: "资源点", rank: 3, shape: "diamond" },
  special:  { r: 5.5, sym: "✦", 名: "特殊地点", rank: 1, shape: "spark" },
  /* 战场微地物（2026-07 特化柱B，additive 白名单）：战场测绘语汇——旧版打开回退 city 记号+导入提示 */
  camp:     { r: 5.5, sym: "▣", 名: "营垒", rank: 2, shape: "camp" },
  pass:     { r: 5, sym: "⋈", 名: "隘口", rank: 2, shape: "pass" },
  bridge:   { r: 4.5, sym: "∩", 名: "桥梁", rank: 3, shape: "bridge" },
  summit:   { r: 4.5, sym: "△", 名: "制高点", rank: 3, shape: "summit" },
  manor:    { r: 5, sym: "⌂", 名: "庄园", rank: 3, shape: "house" },
  site:     { r: 4.5, sym: "⊕", 名: "考古点", rank: 3, shape: "site" },
  /* 视域地点（2026-09-27，additive 白名单）：记号而已——视域各键任何战术图地点都可填 */
  battery:  { r: 5, sym: "⊙", 名: "炮台", rank: 2, shape: "battery" },
  radarsite: { r: 5, sym: "⌓", 名: "雷达站", rank: 2, shape: "radar" },
  /* 标注（v0.15 新增，旧版打开降级为 city 记号+文本标签）：无记号、名称即图面文本 */
  label:    { r: 4, sym: "🏷", 名: "标注", rank: 0, shape: "dot" }
};
export const NODE_TYPES = Object.keys(NODE_STYLE);
/* 旧类型迁移（旧存档/导入自动升级） */
export const LEGACY_TYPE: Record<string, string> = { vassalseat: "major", prefecture: "major", sect: "special", ruin: "special", region: "special" };

/* 地点四类（2026-07-30）：16 个可落点类型平铺成一排 chips 认不过来，改为「落点选类别 → 表单选具体型」。
   ⚠ 另立一张表而不给 NODE_STYLE 加字段——NODE_STYLE 是平价锁定的逐位比对对象。
   归类按本体：港口是有人住的城＝定居；隘口在中文语境里基本就是关隘＝军事；渡口是天然渡河点＝自然；
   桥梁是人造物且不属前三类＝特殊（「特殊」按定义就是兜底类）。事件点/标注不入四类：
   二者各有专属入口（表单「▽ 在此地新增事件点」/「注」子工具），身份不该在类型下拉里随手换掉。
   def=该类默认型（落点即用它；定居点=city 保住旧缺省行为逐位）。 */
export const NODE_CATS: Record<string, { 名: string; def: string; types: string[] }> = {
  settle:   { 名: "定居点", def: "city", types: ["capital", "major", "city", "town", "village", "manor", "port"] },
  military: { 名: "军事地点", def: "fortress", types: ["fortress", "camp", "pass", "battery", "radarsite"] },
  nature:   { 名: "自然地点", def: "summit", types: ["summit", "ford", "resource"] },
  special:  { 名: "特殊地点", def: "special", types: ["special", "site", "bridge"] }
};
export const NODE_CAT_ORDER = ["settle", "military", "nature", "special"];
/** 类型反查类别；事件点/标注与未知类型返回 null（调用方据此回退到全量下拉） */
export function nodeCatOf(type: string | undefined): string | null {
  for (const k of NODE_CAT_ORDER) if (NODE_CATS[k].types.includes(String(type))) return k;
  return null;
}

/* 事件点子类型：只有"战役"带 对阵/结果/作战线 */
export const EVENT_TYPES: Record<string, { 名: string; sym: string }> = {
  battle:   { 名: "战役", sym: "⚔" },
  politics: { 名: "政事", sym: "🏛" },
  disaster: { 名: "灾异", sym: "🌋" },
  anomaly:  { 名: "异象", sym: "✨" },
  other:    { 名: "其他", sym: "▽" }
};

/* 各地点类型的属性模板（表单"属性"框：每行「键：值」） */
export const NODE_TMPL: Record<string, string> = {
  capital: "人口：\n地位：\n经济：\n驻军：\n特产：",
  major: "人口：\n地位：\n经济：\n驻军：\n特产：",
  city: "人口：\n经济：\n驻军：\n特产：",
  town: "人口：\n经济：\n特产：",
  village: "人口：\n生业：",
  fortress: "驻军：\n指挥官：\n防务：\n补给线：",
  port: "人口：\n吞吐：\n主要航线：\n驻泊水师：",
  ford: "通行方式：\n丰水期通行：\n枯水期通行：",
  resource: "资源类型：\n储量：\n产量：\n开采方：\n输往：",
  special: "类别：\n所属/主人：\n品阶：\n出入条件：\n传承/渊源：",
  camp: "驻军：\n主将：\n垒防：\n补给：",
  pass: "通行：\n险要：\n扼守方：",
  bridge: "跨度：\n形制：\n通行：",
  summit: "高程：\n瞰制：\n驻守：",
  manor: "形制：\n驻守：\n围防：",
  site: "年代：\n发现：\n出土：\n对应事件：",
  battery: "火炮：\n炮位：\n驻守：",
  radarsite: "型号：\n波段：\n值守：",
  event: "",
  label: ""
};
export const EVENT_TMPL: Record<string, string> = {
  battle: "攻方兵力：\n守方兵力：\n伤亡：",
  politics: "各方：\n决议/条约：\n影响：",
  disaster: "灾类：\n波及：\n伤亡损失：\n后续：",
  anomaly: "现象：\n波及：\n解读：\n后续：",
  other: ""
};

/* rank → degPerPx 上限（≤阈值才显示） */
/* 地点显隐的缩放门（2026-08-20 用户点单改公里锚定）：按 rank 给「多少公里每像素以内才画」。
   ⚠ 原为绝对度数 [∞,0.2,0.12,0.065,0.045] °/px——同一个阈值在不同星球半径上代表的地面距离并不
   相同（R=10000km 的世界比地球漂 57%），同「笔刷档位必须公里锚定」之训。新值＝旧值按地球口径
   （111.19 km/°）折算后取整到易读档，地球上的显隐时机偏移 ≤2.6%＝不足滚轮一档的 1/7。
   判据 km/px ＝ degPerPx × 每度公里，与画面左下比例尺读数同一口径（投影里两处 cos 正好抵消）。 */
export const RANK_KM_PX = [Infinity, 22, 13, 7.2, 5];

/* 连线样式：道路=双线、轨道=黑白相间、河流=蓝曲流、商路=紫点线；工事=墨石齿线（2026-07 特化柱B，additive——
   壁垒/长城/堑壕/岸线同一线型）。只有道路给寻路提速（core/grid.roadCellSet），别的都不进寻路 */
export const EDGE_STYLE: Record<string, { color: string; w: number; 名: string }> = {
  road: { color: "#6f5228", w: 3.6, 名: "道路" },
  rail: { color: "#3a3a40", w: 3.6, 名: "轨道" },
  river: { color: "#3f7fc4", w: 2.6, 名: "河流" },
  trade: { color: "#a03aa0", w: 2.4, 名: "商路" },
  wall: { color: "#55504a", w: 2.8, 名: "工事" }
};
export const RIVER_TMPL = "宽度：\n深度：\n流量：\n水质：\n丰水期：\n枯水期：";
export const WALL_TMPL = "形制：\n高度：\n守方：\n存废：";

/* ── 可靠性分级（2026-07 特化柱B）：真史复原的诚实性语汇——考据有据的画成实线，推断的说明是推断。
   **缺键（及未知值）＝确证＝现渲染逐位不变**，确证不落盘＝旧档零迁移；只落地点与连线两域
   （作战线的 dash 已含「复原推断」语义、部队位置本就是复原、标注是自由文本自己会说话）。
   三档起步（用户拍板）：视觉上稳定可辨的只有虚线·淡显·问号三簇，再分读图人记不住；
   「考古确切 vs 文献确切」这类细目写进属性模板的「依据：」行。 —— */
export const CERTAINTY: Record<string, { 名: string; alpha: number; query: boolean; nodeDash: [number, number]; edgeDash: [number, number] }> = {
  inferred: { 名: "推断", alpha: 1, query: false, nodeDash: [3, 2.5], edgeDash: [7, 5] },
  legend: { 名: "传说", alpha: 0.6, query: true, nodeDash: [3, 2.5], edgeDash: [7, 5] }
};
export const CERTAINTY_ORDER = ["inferred", "legend"];
export interface CertaintyStyle { dash: number[] | null; alpha: number; query: boolean; 名: string | null }
/** 确证态（缺键/未知值）：dash=null 即「不改描边」，alpha=1、无问号——现渲染逐位 */
const CERT_SURE: CertaintyStyle = { dash: null, alpha: 1, query: false, 名: null };
/* 逐档预建（渲染热路径每对象一次调用，不在帧内分配对象） */
const CERT_STYLES: Record<"node" | "edge", Record<string, CertaintyStyle>> = { node: {}, edge: {} };
for (const k of CERTAINTY_ORDER) {
  const c = CERTAINTY[k];
  CERT_STYLES.node[k] = { dash: c.nodeDash, alpha: c.alpha, query: c.query, 名: c.名 };
  CERT_STYLES.edge[k] = { dash: c.edgeDash, alpha: c.alpha, query: c.query, 名: c.名 };
}
/** 可靠性 → 渲染样式（纯映射，绘制与图例同源）。地点与连线虚线节奏不同（记号小、线长） */
export function certaintyStyle(v: unknown, kind: "node" | "edge"): CertaintyStyle {
  return tget(CERT_STYLES[kind], v) || CERT_SURE;
}

/* 行军速度(km/日)——按移动方式给速度档（通用默认值） */
export const SPEEDS: Record<Arm, { 名: string; v: number }[]> = {
  land: [{ 名: "大军(辎重)", v: 20 }, { 名: "步兵", v: 30 }, { 名: "急行军", v: 45 }, { 名: "骑兵", v: 60 }],
  water: [{ 名: "漕船(载重/逆流)", v: 35 }, { 名: "帆船(顺风)", v: 70 }],
  air: [{ 名: "飞舟", v: 200 }]
};

/* 部队状态：航点可带 st——自该航点起生效到下一航点；没设而正在走的读作行进（core/units.unitStateAt）。
   old＝旧档里的值：照读、标签上写词，状态下拉只在当前就是它时列出（数据不改写） */
export const UNIT_STATUS: Record<string, { 名: string; color: string; old?: true }> = {
  march:    { 名: "行进", color: "#2f6f8f" },
  hold:     { 名: "防御", color: "#4d6b2f" },
  battle:   { 名: "交战", color: "#c0392b" },
  rout:     { 名: "溃退", color: "#556270" },
  burn:     { 名: "起火", color: "#c8561a" },
  standoff: { 名: "对峙", color: "#a8741a", old: true }
};
/** 作战线几种的记号与名字（面板、悬浮框、画线提示与删除回执同读） */
export const OP_KIND: Record<Op["kind"], { icon: string; 名: string }> = {
  attack: { icon: "⚔", 名: "攻势线" }, defense: { icon: "🛡", 名: "防线" }, trail: { icon: "〰", 名: "轨迹" }, supply: { icon: "📦", 名: "补给线" }, fire: { icon: "💥", 名: "开火线" }
};
/** 战场记号（标注的 mark 键）：留在地上的事，与挂在部队角上、跟着部队走的状态分开。modern＝只在现代图的清单里出 */
export const NOTE_MARKS: Record<NoteMark, { 名: string; modern?: true }> = { fire: { 名: "起火" }, sunk: { 名: "沉没" }, death: { 名: "阵亡" }, strike: { 名: "轰炸", modern: true } };
/** 清单里列哪些记号；当前就是它（cur）时照列，否则「什么都不改就保存」会把它换掉 */
export const noteMarkChoices = (modern: boolean, cur?: string | null): [NoteMark, string][] =>
  (Object.keys(NOTE_MARKS) as NoteMark[]).filter(k => !NOTE_MARKS[k].modern || modern || k === cur).map(k => [k, NOTE_MARKS[k].名]);
/** 地点在卡片、搜索与提示里的称呼：没写字的战场记号报记号名 */
export const nodeTitle = (n: WorldNode): string => n.名称 || tget(NOTE_MARKS, n.mark)?.名 || n.id;
/** 事件点已经有自己的战术图：记号上的角标、卡片与表单同读 */
export const hasTacMap = (n: WorldNode): boolean => n.type === "event" && !!n.tacmap;
/** 部队记号的形状名（含义由用户在设置里约定，存 meta.markNames） */
export const MARK_SHAPES: Record<MarkShape, string> = { sq: "方块", ci: "圆", tri: "三角" };
/** 手动的记号大小（直径 px）可取的范围 */
export const MARK_PX: readonly [number, number] = [8, 24];
/** 朝向箭头的长短与粗细（倍数）可取的范围：清洗、表单、拖动同钳 */
export const ARR_L: readonly [number, number] = [0.5, 3], ARR_W: readonly [number, number] = [1, 3];
/** 作战线的粗细（px）：悬浮框滑杆的两端。存档里粗过上端的收到上端，比下端细的照收（轨迹常写 0.8） */
export const OP_W: readonly [number, number] = [1, 8];

/* 兵棋部队兵种预设（符号/默认速度/默认移动方式）。
   2026-07-30 整表换代为通用十三类，2026-07-31 加「运输」＝十四类。表的次序即表单下拉次序：
   陆战主力（轻重步/轻重骑）→ 远程 → 后勤 → 运输 → 非陆行（舰船/飞行）→ 侦察 → 重型装备 →
   兜底三档（合成/特殊/指挥）。字形沿北约兵棋式几何符号、轻重成对（✕⊠、╱╳）；「帅」用汉字是既定理由：
   单位框字形走 system-ui 粗体，汉字跨平台恒定、不入 emoji 表现摇摆。
   ⚠ arm 只是**默认移动方式**——Unit.arm 可显式覆写且优先（unitArm），但表单只对 armOptional 的兵种
   给这一行（骑兵肯定陆行、舰船肯定水行）。
   `noFire` = 该兵种无远程投射能力（步/骑/后勤/侦察），火力圈对它们一律不成立：判据收在 unitFireKm
   一处，渲染/拾取/手柄/图例/表单全部随之，别在消费端各写一份。 */
export const UNIT_KINDS: Record<string, { 名: string; glyph: string; v: number; arm: Arm; noFire?: boolean }> = {
  linf:  { 名: "轻步兵", glyph: "✕", v: 30, arm: "land", noFire: true },
  hinf:  { 名: "重步兵", glyph: "⊠", v: 24, arm: "land", noFire: true },
  lcav:  { 名: "轻骑兵", glyph: "╱", v: 60, arm: "land", noFire: true },
  hcav:  { 名: "重骑兵", glyph: "╳", v: 45, arm: "land", noFire: true },
  rng:   { 名: "远程部队", glyph: "⌒", v: 30, arm: "land" },
  log:   { 名: "后勤部队", glyph: "▭", v: 20, arm: "land", noFire: true },
  trans: { 名: "运输", glyph: "▤", v: 20, arm: "land", noFire: true },
  navy:  { 名: "舰船", glyph: "≈", v: 35, arm: "water" },
  air:   { 名: "飞行部队", glyph: "▲", v: 200, arm: "air" },
  scout: { 名: "侦察", glyph: "◇", v: 75, arm: "land", noFire: true },
  siege: { 名: "重型装备", glyph: "◎", v: 15, arm: "land" },
  comb:  { 名: "合成部队", glyph: "⊕", v: 24, arm: "land" },
  spec:  { 名: "特殊", glyph: "✦", v: 30, arm: "land" },
  cmd:   { 名: "指挥", glyph: "帅", v: 60, arm: "land" }
};

/* 现代兵种（2026-09-10 用户给的清单；`meta.period==="modern"` 的战术图用这张表）。
   ⚠ **另立一张表，古代 UNIT_KINDS 被平价基线逐位锁着，一个字都不许动**；两表键不相交，
   查表一律走合表 ALL_KINDS（按 id 解析，与时代无关）——时代只决定表单下拉给哪张清单。
   `v` 是行军速度 km/日（舰船按 15~20 节折算、航空器按一次出动的转场量级）；`noFire` 同古代表之义。 */
export const MODERN_KINDS: Record<string, { 名: string; glyph: string; v: number; arm: Arm; noFire?: boolean }> = {
  /* 陆军 */
  mcomb:  { 名: "合成部队",     glyph: "合", v: 100, arm: "land" },
  minf:   { 名: "轻步兵",       glyph: "步", v: 40,  arm: "land" },
  mmech:  { 名: "机械化步兵",   glyph: "机", v: 150, arm: "land" },
  marmor: { 名: "装甲部队",     glyph: "甲", v: 150, arm: "land" },
  mart:   { 名: "火炮部队",     glyph: "炮", v: 100, arm: "land" },
  maa:    { 名: "防空部队",     glyph: "防", v: 100, arm: "land" },
  mavn:   { 名: "陆军航空兵",   glyph: "旋", v: 600, arm: "air" },
  mmsl:   { 名: "导弹部队",     glyph: "弹", v: 80,  arm: "land" },
  meng:   { 名: "工兵部队",     glyph: "工", v: 80,  arm: "land", noFire: true },
  /* 空军 */
  mftr:   { 名: "战斗机",       glyph: "歼", v: 1500, arm: "air" },
  mbmb:   { 名: "轰炸机",       glyph: "轰", v: 2000, arm: "air" },
  mawc:   { 名: "预警机",       glyph: "警", v: 1200, arm: "air", noFire: true },
  mtkr:   { 名: "加油机",       glyph: "油", v: 1200, arm: "air", noFire: true },
  muav:   { 名: "无人机",       glyph: "无", v: 1000, arm: "air" },
  /* 海军 */
  mcv:    { 名: "航空母舰",     glyph: "航", v: 700, arm: "water" },
  mddg:   { 名: "驱逐舰",       glyph: "驱", v: 800, arm: "water" },
  mbb:    { 名: "战列舰",       glyph: "列", v: 600, arm: "water" },
  mcg:    { 名: "巡洋舰",       glyph: "巡", v: 750, arm: "water" },
  mffg:   { 名: "护卫舰",       glyph: "护", v: 700, arm: "water" },
  mpgg:   { 名: "导弹艇",       glyph: "艇", v: 900, arm: "water" },
  mpat:   { 名: "巡逻舰",       glyph: "逻", v: 700, arm: "water" },
  mssbn:  { 名: "战略核潜艇",   glyph: "核", v: 600, arm: "water" },
  mssn:   { 名: "攻击核潜艇",   glyph: "攻", v: 750, arm: "water" },
  mssk:   { 名: "常规潜艇",     glyph: "潜", v: 400, arm: "water" },
  mlha:   { 名: "两栖攻击舰",   glyph: "栖", v: 600, arm: "water" },
  mlst:   { 名: "登陆舰",       glyph: "登", v: 500, arm: "water" },
  msup:   { 名: "补给舰",       glyph: "补", v: 550, arm: "water", noFire: true },
  moil:   { 名: "油船",         glyph: "燃", v: 500, arm: "water", noFire: true },
  mhosp:  { 名: "医疗船",       glyph: "医", v: 500, arm: "water", noFire: true },
  mmcm:   { 名: "扫雷舰",       glyph: "扫", v: 350, arm: "water" }
};
/** 合表：兵种查表的唯一入口（两表键不相交，按 id 解析与时代无关）。时代只决定表单下拉给哪张清单，
    否则把地图改回古代就会让现代部队的符号、速度、移动方式集体失效。 */
export const ALL_KINDS: Record<string, { 名: string; glyph: string; v: number; arm: Arm; noFire?: boolean }> =
  { ...UNIT_KINDS, ...MODERN_KINDS };

/* 火力缺省按兵种（2026-09-10）：缺 `Unit.fire` 时查这里——在表内＝直射（视线），不在＝曲射（弹道）。
   古代兵种一个都不在表内＝缺键仍是曲射，旧档逐位不变（2026-09-09 拍板未破）。⚠ 另立一张表，
   不给平价逐位比对的 UNIT_KINDS 加字段；判据只在 core/units.unitFireDirect 一处。 */
export const FIRE_DIRECT_KIND = new Set(["minf", "mmech", "marmor", "maa", "mavn", "mftr", "muav", "mpat", "mlst", "mmcm"]);

/* 观察高度缺省（米）：兵种未列者取 EYE_M（站立的人）；舰船按桅顶／舰桥瞭望，装甲与防空按车顶。另立一张表，
   不给平价逐位比对的 UNIT_KINDS 加字段（同 ARM_OPT_KINDS 之规）；判据只在 core/units.unitEyeM 一处。 */
export const EYE_M = 2;
export const EYE_M_KIND: Record<string, number> = {
  navy: 15,
  mmech: 2.5, marmor: 2.5, maa: 3,
  mcv: 40, mddg: 20, mbb: 25, mcg: 22, mffg: 18, mpgg: 8, mpat: 10,
  mssbn: 8, mssn: 8, mssk: 8, mlha: 30, mlst: 12, msup: 18, moil: 18, mhosp: 18, mmcm: 10
};
/* 地点的观察高度缺省（米）：城楼、望楼、炮台胸墙；未列者取 EYE_M。另立一张表，不给平价锁定的 NODE_STYLE
   加字段；判据只在 core/units.nodeEyeM 一处。 */
export const EYE_M_NODE: Record<string, number> = { fortress: 10, camp: 3, battery: 5, radarsite: 10 };
/** 眼位可挑的驻地半径（米）：无阵形足印时视线从这么大范围内最高的格心判——33 m 格的 DEM 削平脊线、眼位又在格心，
    站在「脊上」其实站在脊下一点 */
export const VANTAGE_M = 100;
/** 挪眼位的最小抬升（米）：亚米级起伏是侵蚀场的细节噪声不是高地，为它挪几百米＝掠射几何整个换一遍、
    实测净亏（琉森湖平原上为 0.22 m 挪 495 m，可达格 +188 −246） */
export const VANTAGE_GAIN_M = 1;
/** 曲射缺省射角（度）：最大射程射角，弹道最高点＝射程的四分之一 */
export const ARC_DEG = 45;
/** 雷达缺省：天线高度 / 假定目标高度（米，低空） */
export const RADAR_M = 10;
export const RADAR_TGT_M = 100;
/** 时代显示名（设置项「时代」；数据键 meta.period 缺键＝古代） */
export const PERIOD_NAME = { ancient: "古代", modern: "现代" } as const;
/* 移动方式（旧称「军种」，数据键仍是 Arm/u.arm＝存档兼容）显示名：检查器卡片与部队表单同源，免两处漂移 */
export const ARM_NAME: Record<Arm, string> = { land: "陆行", water: "水行", air: "飞行" };

/* 移动方式可选的兵种（2026-07-31 用户点单）：步/骑/远程/合成/重型/舰船/飞行的移动方式由本体决定
   （骑兵肯定陆行、舰船肯定水行），给个选项只是噪音；只有编制上真有陆运/水运/空运之分的
   后勤·运输·侦察·特殊·指挥才出这一行。⚠ 另立一张表，不给平价逐位比对的 UNIT_KINDS 加字段
   （同 NODE_CATS 之规）；判据只此一处，表单显隐与 applyUnitForm 的删键同走它。 */
export const ARM_OPT_KINDS = ["log", "trans", "scout", "spec", "cmd"];
export function armOptional(kind: string): boolean { return ARM_OPT_KINDS.includes(kind); }

/* 旧兵种迁移（旧存档/导入自动升级，同 LEGACY_TYPE 之例）：navy/scout/siege/cmd/**air** 五键原样存活
   （air 旧名「飞舟」，新表的「飞行部队」同键同字形同速度同军种＝旧档逐位不变），其余在此改嫁。
   ⚠ 记下旧速度档与旧军种：新键的 v/arm 与旧值不同者（mage 150·飞行），由 normalizeWorld 就地落成显式
   speed/arm——否则旧档的行军账房会因换表凭空变快变慢，而账房是本工具的立身之本。 */
export const LEGACY_KIND: Record<string, { to: string; v: number; arm: Arm }> = {
  inf:  { to: "linf", v: 30, arm: "land" },
  cav:  { to: "lcav", v: 60, arm: "land" },
  bow:  { to: "rng", v: 30, arm: "land" },
  sup:  { to: "log", v: 20, arm: "land" },
  mage: { to: "spec", v: 150, arm: "air" }
};

/* 地形 → 示意高程 / 自然色阶（渲染层）。
   ⚠ forest/desert 取平原值＝两轴模型下**生态不带高程**（同见 ECO.elevBias）：分类器里森林/荒漠
   与平原同属「低地·中地按湿度分」的同一高度带（terrain.ts），旧值 0.28/0.22 是单轴时代把二者
   当地类排在平原–丘陵之间的残留，涂一笔森林即凭空隆起一片台地。沼泽 0.03 仍保留低洼（真低地，
   亦是高程钳制的设计低地）。此为对黄金基准的 sanctioned 偏离，parity.test「TERRAIN 系列」立白名单。 */
export const ELEV: Record<TerrainId, number> = {
  water: -0.35, marsh: 0.03, coast: 0.06, plain: 0.16,
  desert: 0.16, forest: 0.16, hill: 0.5, mountain: 0.9
};
export const TINT: Partial<Record<TerrainId, [number, number, number]>> = {
  coast: [214, 203, 150], plain: [176, 196, 120], desert: [224, 206, 150],
  forest: [110, 150, 96], hill: [178, 168, 110], marsh: [150, 186, 170], mountain: [168, 150, 128]
};

/* ── 两轴地形（重构 A）：地貌 LANDFORM × 生态 ECO；设计见 docs/设计/地形重构-设计.md ──
   核心不变式：8 个 canonical 旧复合串经 terrainProps **回退上面的旧四表取值＝逐位精确**
   （保 cellCost/黄金基准）；新组合（hill/forest、plain/grassland… 仅手绘产出）走此二表计算。 */
export type EcoScatter = { k: string; p: number; s: number; dx?: number; dy?: number };
/** 地貌（eco=none 时复合即旧同名类，逐位复现）：陆军代价/底色/生态色调/示意高程 */
export const LANDFORM: Record<Landform, { 名: string; land: number; color: string; tint: [number, number, number] | null; elev: number }> = {
  plain:    { 名: "平原", land: 1.0, color: "#d7e3b8", tint: [176, 196, 120], elev: 0.16 },
  coast:    { 名: "沿海", land: 1.1, color: "#cfe6cf", tint: [214, 203, 150], elev: 0.06 },
  hill:     { 名: "丘陵", land: 1.6, color: "#c9cf9a", tint: [178, 168, 110], elev: 0.5 },
  mountain: { 名: "山地", land: 3.2, color: "#c2b199", tint: [168, 150, 128], elev: 0.9 },
  alpine:   { 名: "高山", land: 5.0, color: "#d3cdc6", tint: [182, 178, 174], elev: 1.5 },
  water:    { 名: "水域", land: 9.0, color: "#a9c7de", tint: null,            elev: -0.35 }
};
/** 生态（eco≠none 覆盖 tint/scatter、平色叠在地貌色上（flatColor），并施 costMul/elevBias；none 时全回退地貌）。
    高程只由地貌轴给，生态不抬不降——唯沼泽例外（低洼是其地貌含义）；森林/荒漠 elevBias=0 与上面 ELEV 同源。 */
export const ECO: Record<Ecotype, { 名: string; color: string | null; tint: [number, number, number] | null; costMul: number; elevBias: number; scatter: EcoScatter[] }> = {
  none:      { 名: "无",   color: null,      tint: null,            costMul: 1.0,  elevBias: 0,     scatter: [] },
  forest:    { 名: "森林", color: "#9fbf8e", tint: [110, 150, 96],  costMul: 1.8,  elevBias: 0,     scatter: [{ k: "tree", p: 0.85, s: 4.6 }, { k: "tree", p: 0.55, s: 3.8, dx: 0.3, dy: -0.22 }, { k: "pine", p: 0.4, s: 5, dx: -0.32, dy: 0.18 }] },
  grassland: { 名: "草原", color: "#d2d69a", tint: [190, 190, 118], costMul: 1.05, elevBias: 0,     scatter: [{ k: "shrub", p: 0.14, s: 2.4 }, { k: "shrub", p: 0.07, s: 2.0, dx: 0.3, dy: -0.2 }] },
  marsh:     { 名: "沼泽", color: "#a9ccc4", tint: [150, 186, 170], costMul: 2.4,  elevBias: -0.13, scatter: [{ k: "reed", p: 0.5, s: 4.5 }, { k: "reed", p: 0.28, s: 3.6, dx: 0.35, dy: 0.2 }] },
  desert:    { 名: "荒漠", color: "#e6d9ad", tint: [224, 206, 150], costMul: 1.4,  elevBias: 0,     scatter: [{ k: "dune", p: 0.34, s: 6 }, { k: "rock", p: 0.08, s: 3.5, dx: 0.3, dy: 0.3 }] },
  salt:      { 名: "盐滩", color: "#ece8dc", tint: [232, 228, 214], costMul: 1.1,  elevBias: 0,     scatter: [] }
};
/** 旧 TerrainId → canonical 复合串（分类器重贴标签 + 旧档迁移用） */
export const LEGACY_TO_COMPOSITE: Record<TerrainId, string> = {
  plain: "plain", coast: "coast", hill: "hill", mountain: "mountain", water: "water",
  forest: "plain/forest", desert: "plain/desert", marsh: "plain/marsh"
};
const LEGACY_COMPOSITES = new Set<string>(Object.values(LEGACY_TO_COMPOSITE));

/** 复合串 → [地貌, 生态]（生态缺省 none；非法地貌→plain、非法生态→none）。
    旧 TerrainId（如 "forest"）先归一到其 canonical 复合串（"plain/forest"）再拆。 */
export function parseComposite(cell: string): [Landform, Ecotype] {
  const c = tget(LEGACY_TO_COMPOSITE, cell) ?? (cell || "plain");
  const parts = c.split("/");
  const lf = tget(LANDFORM, parts[0]) ? parts[0] : "plain";
  const eco = tget(ECO, parts[1]) ? parts[1] : "none";
  return [lf as Landform, eco as Ecotype];
}
/** 规范化为 canonical 复合串（eco=none 省略；旧 id 亦归一） */
export function canonComposite(cell: string): string {
  const [lf, eco] = parseComposite(cell);
  return eco === "none" ? lf : lf + "/" + eco;
}
/** 复合串 → 旧 8 类（渲染诊断 / 平价 flatten：生态优先取旧同名，否则取地貌） */
export function flattenTerrain(cell: string): TerrainId {
  const [lf, eco] = parseComposite(cell);
  if (eco === "forest" || eco === "desert" || eco === "marsh") return eco;
  return (tget(TERRAIN, lf) ? lf : "plain") as TerrainId;
}

/** 复合的平色（推演底图）：地貌色加上「生态色 − 平原色」——地貌与生态各占一份，换哪一样颜色都变。
    平原上恰是生态色本身，与旧四表同值；两轴只取其一＝另一轴在推演底图上看不见 */
function flatColor(lf: Landform, eco: Ecotype): string {
  const L = LANDFORM[lf].color, E = ECO[eco].color, P = LANDFORM.plain.color;
  if (!E) return L;
  const ch = (h: string, i: number): number => parseInt(h.slice(i, i + 2), 16);
  return "#" + [1, 3, 5].map(i => Math.max(0, Math.min(255, ch(L, i) + ch(E, i) - ch(P, i))).toString(16).padStart(2, "0")).join("");
}
export interface TerrainProps { lf: Landform; eco: Ecotype; 名: string; land: number; color: string; tint: [number, number, number] | null; elev: number; water: boolean; scatter: EcoScatter[] }
const PROPS_CACHE = new Map<string, TerrainProps>();   // 按 cell 串记忆（distinct cell 极少；渲染/高程/寻路热路径免逐格分配）
/** 解析复合地形的有效属性（记忆化，返回对象请只读）。**8 个 canonical 旧复合串回退旧四表＝逐位精确**
    （cellCost/golden 全保）；其余（新组合）由 LANDFORM×ECO 计算。旧 TerrainId 直接传入亦可（内部归一）。 */
export function terrainProps(cell: string): TerrainProps {
  let p = PROPS_CACHE.get(cell);
  if (p) return p;
  const [lf, eco] = parseComposite(cell);
  /* 显示名：纯地貌=地貌名；plain 基底的生态=生态名（"森林"/"沼泽"/"草原"，承旧单轴命名，含水泽→沼泽）；
     非 plain 基底的组合=「地貌·生态」（如 丘陵·森林、水域·沼泽）。名为显示用、不入平价。 */
  const 名 = eco === "none" ? LANDFORM[lf].名 : lf === "plain" ? ECO[eco].名 : LANDFORM[lf].名 + "·" + ECO[eco].名;
  const canon = eco === "none" ? lf : lf + "/" + eco;
  if (LEGACY_COMPOSITES.has(canon)) {
    const t = flattenTerrain(canon);
    p = { lf, eco, 名, land: TERRAIN[t].land, color: TERRAIN[t].color,
      tint: TINT[t] || null, elev: ELEV[t],
      water: t === "water" || t === "marsh" || t === "coast", scatter: TERRAIN_ECO[t] || [] };
  } else {
    const L = LANDFORM[lf], E = ECO[eco];
    p = { lf, eco, 名, land: L.land * E.costMul,
      color: flatColor(lf, eco), tint: E.tint ?? L.tint, elev: L.elev + E.elevBias,
      water: lf === "water" || lf === "coast" || eco === "marsh",
      scatter: eco === "none" ? (TERRAIN_ECO[lf as TerrainId] || []) : E.scatter };
  }
  PROPS_CACHE.set(cell, p);
  return p;
}

/* GPU G 通道编码：复合 → 整数索引 地貌序 × 生态数 + 生态序，shader 据此查 uTColor/uTint（共 COMPOSITE_COUNT 项）。 */
export const LANDFORM_ORDER: Landform[] = ["plain", "coast", "hill", "mountain", "alpine", "water"];
export const ECO_ORDER: Ecotype[] = ["none", "forest", "grassland", "marsh", "desert", "salt"];

/** 地球气候雪线随 |纬度| 的参考曲线（米，分段线性）：赤道约 4800、副热带干旱带隆到 5200、45° 约 2900（阿尔卑斯）、
    60° 约 1200（北欧）、极地贴海平面。球面图观感的雪线、林线与气候色阶随纬度的改正都读这一条 */
export const SNOW_LAT_M: readonly (readonly [number, number])[] = [[0, 4800], [20, 5200], [30, 4600], [45, 2900], [60, 1200], [70, 600], [80, 200], [90, 0]];
export function snowLatM(absLat: number): number {
  const K = SNOW_LAT_M, n = K.length - 1;
  if (absLat <= K[0][0]) return K[0][1];
  for (let i = 0; i < n; i++) { const a = K[i], b = K[i + 1]; if (absLat <= b[0]) return a[1] + (absLat - a[0]) / (b[0] - a[0]) * (b[1] - a[1]); }
  return K[n][1];
}
/** 气候档 → 林线 treeM 与雪线 snowM（米，图幅中心纬度处；只进观感，不进规则；treeM null＝无林）。取地球各带实测量级：
    瑞典北部林线 650 / 冰川平衡线 1400～1500、阿尔卑斯 2200 / 不到 3000、南北纬 30°～20° 林线 3500～4000、尼泊尔南坡雪线约 5000、
    内热带雪线 4500～4800、干旱安第斯雪线 5800 以上、大盆地林线约 3500。缺键＝出厂 2050 雪线、无林线、不随纬度。 */
export const CLIMATE: Record<Climate, { 名: string; treeM: number | null; snowM: number }> = {
  polar:       { 名: "极地",   treeM: null, snowM: 300 },
  boreal:      { 名: "寒带",   treeM: 700,  snowM: 1400 },
  temperate:   { 名: "温带",   treeM: 2200, snowM: 2900 },
  subtropical: { 名: "亚热带", treeM: 3800, snowM: 5000 },
  tropical:    { 名: "热带",   treeM: 3800, snowM: 4800 },
  arid:        { 名: "干旱",   treeM: 3500, snowM: 5700 },
  ice:         { 名: "冰盖",   treeM: null, snowM: 0 }      // 陆地全白、水面结冰（render/material.iceK）：不看高度也不随纬度
};
/** 次序即分区栅格里的序号（−1）与权重贴图的通道：只许往后加；两张 RGBA8 装未涂 + 七档，已满 */
export const CLIMATE_ORDER: Climate[] = ["polar", "boreal", "temperate", "subtropical", "tropical", "arid", "ice"];
/** 每张图的晕渲夸张（meta.exag）的合法域：域外与缺键都按格边自动（render/material.shadeGain） */
export const EXAG_RANGE = [0.5, 256] as const;
/** 侵蚀的版本章（meta.erodeVer）：新图出生时盖，读端只认这个值；缺键与别的值＝没盖章的旧图，侵蚀逐位照旧。
    2＝填洼的排水坡只给路由、不写回高程（core/erode 的 ErodeInput.flatFill）。旧值的读法不许改：改了，已有的图地形跟着变 */
export const ERODE_STAMP = 2;

/** 生成河的水力几何：水面宽（米）＝RIV_WIDTH·√水量；冲积平原平底半宽（km）＝FP_CORE·FP_KW·√水量。生成器刻谷、渲染端曲流封顶同读 */
export const RIV_WIDTH = 6, FP_KW = 0.16, FP_CORE = 0.7;
/** 逐点曲流强度 mz 的满档（整数 0..MZ_MAX，0＝不弯）：生成器写、规范化与校验钳、渲染端按它折成幅度 */
export const MZ_MAX = 9;

/** 全部生态散布 kind 的并集（生态笔替换语义的清扫范围：刷别的生态时扫掉这些；
    手放的山峰/丘/自定义图章不在并集里＝永不被生态笔扫掉）。派生量、不动平价表。 */
export const ECO_SCATTER_KINDS: ReadonlySet<string> = new Set(Object.values(ECO).flatMap(e => e.scatter.map(s => s.k)));
export const COMPOSITE_COUNT = LANDFORM_ORDER.length * ECO_ORDER.length;   // 36
const CIDX_CACHE = new Map<string, number>();   // 逐格上传时按串查（同 terrainProps 的 PROPS_CACHE）：不缓存＝196 万格每次重传解析 80ms
export function compositeIndex(cell: string): number {
  let i = CIDX_CACHE.get(cell);
  if (i === undefined) {
    const [lf, eco] = parseComposite(cell);
    CIDX_CACHE.set(cell, i = LANDFORM_ORDER.indexOf(lf) * ECO_ORDER.length + ECO_ORDER.indexOf(eco));
  }
  return i;
}
/** 按 G 索引顺序枚举全部复合串（renderer 填 uniform 数组用；顺序与 compositeIndex 对齐） */
export function allComposites(): string[] {
  const out: string[] = [];
  for (const lf of LANDFORM_ORDER) for (const eco of ECO_ORDER) out.push(eco === "none" ? lf : lf + "/" + eco);
  return out;
}
/** 复合串是否合法（validate 白名单）：旧 8 类，或 "地貌"/"地貌/生态"（各部分在 LANDFORM/ECO 表内） */
export function isValidTerrain(cell: string): boolean {
  if (tget(LEGACY_TO_COMPOSITE, cell)) return true;
  const parts = cell.split("/");
  if (!tget(LANDFORM, parts[0])) return false;
  return parts.length === 1 || (parts.length === 2 && !!tget(ECO, parts[1]));
}

/* 势力涂域格尺寸（0.5°） */
export const PD = 0.5;
