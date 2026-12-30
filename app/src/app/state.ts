/* 应用共享状态（@preact/signals）：面板与画布外壳共同读写的低频全局态。
   刻意不进 signals 的：相机 view（拖拽每帧变化，rAF 直读普通对象）、网格 grid。
   本模块是纯 .ts（node:test 可测）；组件 .tsx 的正确性走截图目检——
   Node 的类型剥离不转 JSX，测试层只测状态逻辑，是既定分界。

   编辑管线：一切改动经 mutateWorld（先快照进撤销栈，改完浅拷贝换引用
   通知订阅者，editVer++ 驱动外壳自动保存与寻路上下文重发；grid 标记驱动网格重建）。 */
import { batch, computed, effect, signal } from "@preact/signals";
import { EDGE_STYLE, LAYERS, OP_KIND, PRESETS } from "../core/constants.ts";
import { calOf, fmtT, fmtWhenForm, fmtWhenRange, parseWhenForm, ymdOverflow, type CalendarSpec } from "../core/calendar.ts";
import { dragTo, fineTimesOf, phasesOf, playLand, playPlan, playTick, startsFine, stepTo, whenOver, yearRangeOf, type PlayPlan, type TimeSlots } from "../core/time.ts";
import { normalizeWorld, type SampleKind } from "../core/world.ts";
import { objectIssues, type ObjKind } from "../core/validate.ts";
import { createHistory, terrKey } from "./history.ts";
import { NEW_FACTION, addPhaseAt, factionPick, opsOf, removeAsset, removeDecor, removeEdgeAt, removeFaction, removeNode, removeOp, removePhaseAt, removeUnit, renamePhase } from "./editops.ts";
import { loadTemplates, type CalTemplate } from "../data/calstore.ts";
import type { Climate } from "../core/types.ts";
import type { GeoMapping, GeoNewMap, GeoScan } from "../core/geojson.ts";
import type { DemEstimate, DemFileInfo, DemImportReq, DemKind, DemProgress } from "../core/demimport.ts";
import type { ComputedRoute, RoutePoint } from "../core/route.ts";
import type { Leg } from "../core/units.ts";
import type { MarchIssue, MarchShift } from "../core/march.ts";
import { aimOn, upliftOn, type RuleField } from "../core/elev.ts";
import type { SpotTable } from "../core/spots.ts";
import { waterAt, type Waters } from "../core/waters.ts";
import type { ErodeMode } from "../core/erode.ts";
import { noMasks, type VisMasks } from "../core/viewshed.ts";
import type { SightRes } from "../worker/routeProto.ts";
import type { TerrainStyle } from "../render/renderer.ts";
import type { Arm, Decor, Edge, Faction, Meta, NoteMark, Op, TerrainId, TerrainOverride, Unit, World, WorldNode } from "../core/types.ts";
import { tget } from "../core/util.ts";

/** 新壳已实现的图层子集（未实现的不出现在面板上）。ranges/vision/radar 为战术图专属（tacOnly）；
    units 两种图都画（2026-07-31 起战略图可摆基础部队） */
export const IMPL_LAYERS = ["terrain", "contour", "spots", "decor", "graticule", "politics", "range", "road", "rail", "river", "trade", "wall", "nodes", "labels", "notes", "events", "arrows", "units", "ranges", "vision", "radar"];

export const worldSig = signal<World | null>(null);
export const yearSig = signal(3107);
export const hoverSig = signal<WorldNode | null>(null);
export const layersSig = signal<Record<string, boolean>>(
  Object.fromEntries(LAYERS.filter(l => IMPL_LAYERS.includes(l.id)).map(l => [l.id, l.on])));
/** 底图样式（会话态，同图层不入存档；深链 #base= 可直开）：shaded＝观感底图、flat＝推演底图（逐格平色，
    像素颜色＝光标读数与寻路读到的那一格；配等高线与公里网用）。语义见 render/renderer.TerrainStyle。 */
export const terrainStyleSig = signal<TerrainStyle>("shaded");
export function setTerrainStyle(s: TerrainStyle): void { terrainStyleSig.value = s; }

/* —— 选中：地点按 id（稳健）、连线按下标（删除后由清空兜底）、框选=地点/部队/布景 id 列表、部队/布景按 id —— */
export type Sel = { kind: "node"; id: string } | { kind: "edge"; idx: number }
  | { kind: "faction"; id: string } | { kind: "multi"; ids: string[]; unitIds?: string[]; decorIds?: string[] }
  | { kind: "unit"; id: string } | { kind: "decor"; id: string } | { kind: "water"; lon: number; lat: number } | null;   // 水按它最靠里的那格认
export const selSig = signal<Sel>(null);
export const selNode = (w: World | null, s: Sel): WorldNode | null =>
  (w && s && s.kind === "node" && w.nodes.find(n => n.id === s.id)) || null;
export const selEdge = (w: World | null, s: Sel): Edge | null =>
  (w && s && s.kind === "edge" && w.edges[s.idx]) || null;
export const selFaction = (w: World | null, s: Sel): Faction | null =>
  (w && s && s.kind === "faction" && w.factions.find(f => f.id === s.id)) || null;
export const selMulti = (w: World | null, s: Sel): WorldNode[] =>
  (w && s && s.kind === "multi") ? s.ids.map(id => w.nodes.find(n => n.id === id)).filter((n): n is WorldNode => !!n) : [];
export const selUnit = (w: World | null, s: Sel): Unit | null =>
  (w && s && s.kind === "unit" && (w.units || []).find(u => u.id === s.id)) || null;
export const selDecor = (w: World | null, s: Sel): Decor | null =>
  (w && s && s.kind === "decor" && (w.decor || []).find(d => d.id === s.id)) || null;
export const selMultiDecor = (w: World | null, s: Sel): Decor[] =>
  (w && s && s.kind === "multi" && s.decorIds) ? s.decorIds.map(id => (w.decor || []).find(d => d.id === id)).filter((d): d is Decor => !!d) : [];

/** 这次选中都包含谁——**整组成员集合的单一真源**（批删 / 方向键微调 / 整组拖移三处共用）。
    单选也按「一人成组」返回，好让三处不必各写一遍 kind 分支。
    ⚠ 三处原先各写一份并**真的漂移过**：微调那份漏了 `decorIds`，于是只圈了印章时方向键成死键
    （keydown 已 preventDefault 吃掉平移，既不微调也不平移），混选时则地点部队动了而印章留在原地
    ——一次精调就把刚拖齐的一组拆散。
    ⚠ 它只回答「谁在组里」，**不回答「谁能被这个操作动」**：方向键的门（仅 node/multi 可微调）
    留在调用点，别并进来。 */
export interface SelMembers { nodeIds: string[]; unitIds: string[]; decorIds: string[] }
export const selMembers = (s: Sel): SelMembers =>
  s == null ? { nodeIds: [], unitIds: [], decorIds: [] }
    : s.kind === "multi" ? { nodeIds: s.ids, unitIds: s.unitIds || [], decorIds: s.decorIds || [] }
    : s.kind === "node" ? { nodeIds: [s.id], unitIds: [], decorIds: [] }
    : s.kind === "unit" ? { nodeIds: [], unitIds: [s.id], decorIds: [] }
    : s.kind === "decor" ? { nodeIds: [], unitIds: [], decorIds: [s.id] }
    : { nodeIds: [], unitIds: [], decorIds: [] };   // edge / faction 不是图面对象组

/** 是否战术图（日戳时间轴 + 部队/射程层）——组件据此切换时间轴刻度、图层子集、编辑子工具 */
export const isTacSig = computed(() => (worldSig.value?.meta || {}).mapKind === "tactical");
/** 部队可达性预算缓存（外壳按网格/编辑版本重算填入；渲染层只读，帧内不算路）。键=部队 id */
export const unitLegsSig = signal<Map<string, Leg[]>>(new Map());
/** 核对行军（点了才算，shell/marchcheck 独写，换图清空）：run＝还在算，done / total 是部队支数。
    legs＝核对过的行程段数，failed＝没算出来的部队 id，ver＝开始核对时的 editVer（与当前不等＝图改过了） */
export interface MarchCheck { run: boolean; done: number; total: number; legs: number; failed: string[]; issues: MarchIssue[]; ver: number }
export const marchCheckSig = signal<MarchCheck | null>(null);
/** 核对行军请求桥（「军」面板→外壳）：置真即开始，外壳 effect 消费 */
export const marchReqSig = signal(false);
/** 旧图换行军耗时口径之前的比对（设置里点了才算，shell/marchcheck 逐支按两种口径各算一遍）：shift＝会有几段变状态，failed＝没算出来的部队 id。
    置 null＝取消或收起；图一改就作废 */
export interface MarchMove { run: boolean; done: number; total: number; failed: string[]; shift: MarchShift }
export const marchMoveSig = signal<MarchMove | null>(null);
/** 比对的请求桥（设置→外壳），同 marchReqSig */
export const marchMoveReqSig = signal(false);
/* —— 视域（视线掩膜；shell/viewshed 独写）：部队 / 地点各一张表，id → 各圈掩膜；无掩膜＝画整圆 —— */
export const visMaskSig = signal<VisMasks>(noMasks());
/** 飞行目标被谁看见（shell/viewshed 独写）：部队 id → 他派各观察圈的点对点视线结果 */
export const detectSig = signal<Map<string, SightRes[]>>(new Map());
/** 最近一轮视域计算失败（shell/viewshed 独写）：卡片据此把读数标成「未算出 / 沿用上次结果」，换图与撤销重做时清零 */
export const visFailSig = signal(false);
/** 视域还没跟上现在的时刻与世界（shell/viewshed 独写）：算完或算不出都回 false。分帧出图等它落定再合成 */
export const visPendSig = signal(false);

/** 战术图请求桥（组件→外壳）：InfoPanel 战役卡按钮设值，外壳 effect 消费做库链接/生成/导航
   （生成/打开涉及 IndexedDB/文件夹 IO，只能在外壳做；组件不碰库）。 */
export type TacReq = { type: "gen" | "open" | "parent"; evId?: string; dia?: number; erode?: ErodeMode } | null;
export const tacReqSig = signal<TacReq>(null);
/** 「在此地新增事件点」请求桥（组件→外壳）：值＝地点 id。落点按屏幕像素挪开，要用相机 */
export const eventReqSig = signal<string | null>(null);

/** 视角跳转请求桥（组件→外壳）：事件时间线/搜索点选后要求相机移动（相机不是信号，外壳 effect 消费）。
   degPerPx=目标缩放；ifAbove 给定时仅当当前更缩小（degPerPx 更大）才应用（对齐旧 gotoResult 语义） */
export interface FlyReq { lon: number; lat: number; degPerPx?: number; ifAbove?: number }
export const flyReqSig = signal<FlyReq | null>(null);

/* —— 开始界面 · 图库（组件化：显示走 libViewSig 视图模型，操作经 libActionsSig 回外壳做 IO）——
   库的打开/迁移/自动保存/文件夹句柄全留外壳；组件（HomePanel）只渲染视图 + dispatch 动作。
   open=开始界面 #home 可见（v0.14：默认启动即进，深链直达地图；⌂ 图库/Esc 切换）。 */
export interface LibCounts { nodes?: number; factions?: number; events?: number; tac?: number; units?: number }
export interface LibEntry { id: string; name: string; counts?: LibCounts; updatedAt?: number; thumb?: string | null }
export interface LibView {
  error: string | null;                  // 图库读不到的原因（浏览器库打不开，或文件夹失效）；null＝读得到
  open: boolean;                         // 开始界面可见
  source: "browser" | "folder";
  folderName: string | null;
  fsSupported: boolean;                  // File System Access 可用（决定「链接文件夹」按钮）
  mapId: string | null;                  // 当前图（决定「↩ 返回当前地图」）
  entries: LibEntry[];
}
export const libViewSig = signal<LibView>({ error: null, open: false, source: "browser", folderName: null, fsSupported: false, mapId: null, entries: [] });
/** 出图会得到什么：want＝选的倍数，k＝按本机画布上限钳过的实得倍数，whole＝整幅取景，w / h＝像素尺寸 */
export interface ExportPlan { want: number; k: number; whole: boolean; w: number; h: number }
export interface LibActions {
  toggle(): void; open(id: string): void; remove(id: string): void;
  importFiles(files: File[]): void; exportCurrent(): void; newFromSample(kind?: SampleKind): void;
  importGeoFile(file: File, from: "lib" | "map"): void;   // 「导入 GeoJSON」：扫描后开弹层定映射，再落成新图或并入当前图
  /* 「导入高程栅格」弹层：看文件（读目录）→ 估算 → 导入建新图并打开；读文件与建图都在 shell/demimport */
  demInspect(f: File): Promise<DemFileInfo>;            // 抛的错 message 给用户看
  demWater(f: File): Promise<number>;                   // 水体 GeoJSON 的面要素数
  demEstimate(dem: File, cover: File | null, kind: DemKind, radiusKm: number): DemEstimate | null;
  demImport(req: DemImportReq, onProgress: (p: DemProgress) => void, signal: AbortSignal): Promise<boolean>;
  createWorld(w: World, note?: string): void;           // 设置弹层「创建此地图」→ 入库并打开；note＝有框被收过时的说明，图开好了随回执说
  replaceCurrent(json: unknown, srcName: string): void; // 设置弹层「导入 JSON」→ 替换当前图内容（可撤销）
  exportPng(): void;                                    // 设置弹层「出图 PNG」
  exportPlan(): ExportPlan | null;                      // 按现在的清晰度与取景偏好出图会得到什么；渲染器还没到手＝null
  exportFrames(): void;                                 // 时间轴「相位」浮层的「分帧出图」：逐相位各一张 PNG（战术图）
  resetToSample(): void;                                // 设置弹层「重置为内置示例」
  copyShareLink(): void;                                // 设置弹层「复制只读链接」：整张图压进 hash
  exportShareHtml(): void;                              // 设置弹层「导出只读网页」：应用产物 + 内嵌数据
  adoptShared(): void;                                  // 只读态顶栏「存入我的图库」：接管成可编辑副本
  linkFolder(): void; backToBrowser(): void;
}
export const libActionsSig = signal<LibActions | null>(null);

/* —— 陈旧写入冲突（守卫判据在 data/guard.ts）：库里这张图已被别处改过，本标签的写入被拦下。
   动作放进信号里（同 toast 的 action 之规）——组件只渲染与派发，库 IO 全留外壳。
   置位期间自动保存不再尝试写入（否则每 600ms 撞一次库），底栏保持●未保存。 —— */
export interface SaveConflict {
  /** 图名（弹层正文用） */
  name: string;
  /** 本标签上次见到的版本（＝打开/上次落盘的时刻） */
  base: number;
  /** 库里现在的版本（＝别处那一版的写入时刻）；版本号即时间戳，弹层直接显示 */
  cur: number;
  /** 仍然覆盖：接受库里的版本号为新基准，守卫自然放行——不必给 save 开 force 旗标 */
  onOverwrite(): void;
  /** 另存为副本：把内存里这一份写成新图并切过去，两边改动都不丢 */
  onCopy(): void;
  /** 先导出 JSON 备份（辅助动作，不关闭弹层——导完仍要在上面两条里选一条） */
  onExport(): void;
}
export const saveConflictSig = signal<SaveConflict | null>(null);

/* —— 侵蚀计算相位（顶栏胶囊；host 独写）：work=工作档演算中 / ultra=工作档到手、精修或块还没到齐 /
   done=刚换上（host 2s 后自动归 idle）。工作档缓存命中不置 work——瞬时完成的事不值得一枚胶囊。 —— */
export const erodePhaseSig = signal<"idle" | "work" | "ultra" | "done">("idle");
/** 这一轮重算走到哪一步（host 独写，算完即 null）：meso＝等中尺度 · work＝工作档 · detail＝精修或块（total > 0 时 done / total 是块数）。加载页与顶栏胶囊同读 */
export const erodeProgSig = signal<{ step: "meso" | "work" | "detail"; done: number; total: number } | null>(null);
/** 地形渲染器的类别（host 接上渲染器时写一次）：null＝着色器还在后台编，加载页报「正在准备地形渲染…」 */
export const rendererSig = signal<"WebGL" | "CPU" | null>(null);
/** 分块精修停摆（host 独写）：车道复位后又失败、当前缩放用得上块而视口里有块不是当前那一份——胶囊空闲时报「精修不可用」 */
export const tilesDownSig = signal(false);
/** 侵蚀计算不可用（host 独写）：该算的没有结果、屏上停在上一份——中尺度或造山 / 造盆地的解复位车道一次后仍没有，或工作档那一单算不出。胶囊空闲时报，压过「精修不可用」 */
export const erodeDownSig = signal(false);
/** 落定的规则场（host 独写，换图时 setWorldState 清空）：门关＝粗格、门开＝工作档落地后的那份；演算中为 null。
    规则消费者只认它——ctx.ruleField 在等待窗里是过渡合成，视域算在上面就是「落笔即变、落地又变」。 */
export const ruleFieldSig = signal<RuleField | null>(null);
let ruleLanded: RuleField | null = null;
/** 最近落定的规则场：演算中（ruleFieldSig 为 null）沿用上一份；换图即清——上一张图的场给新图取等高距与高程数字，线和数字就对不上 */
export function landedRuleField(): RuleField | null {
  const f = ruleFieldSig.value;
  if (f) ruleLanded = f;
  return ruleLanded;
}
/** 类型网格的代号（host 独写）：发给寻路的网格换了 cells（换年、改地貌、v2 地类随中尺度重判）就加一——读地类的结果按它重算 */
export const cellsVerSig = signal(0);
/** 标高点峰表（shell/spots 独写）：落定规则场的全场峰表，演算中沿用上一份；换图清空 */
export const spotTableSig = signal<SpotTable | null>(null);
/** 标高点峰表还没跟上落定的规则场（shell/spots 独写）：算完、算不出、层关着都是 false。出图等它 */
export const spotPendSig = signal(false);
/** 屏上这一帧标没标出山顶（帧循环画完写，图例读）：放得下几个随缩放与避让变，从峰表推不出来 */
export const peaksShownSig = signal(false);

/* —— 弹层：帮助 / 设置（v0.14 .ovl；设置分 app=改当前世界参数 / create=新建地图）—— */
export const helpOpenSig = signal(false);
/* 历法弹层与本机模板（2026-08-19）：模板是建图时的模具，存 localStorage，见 data/calstore 头注 */
export const calOverlaySig = signal(false);
export const calTemplatesSig = signal<CalTemplate[]>([]);
/** 历法弹层刚存下的那一份（每存一次换一个对象）：新建面板据此选上它 */
export const calSavedSig = signal<{ id: string } | null>(null);
/** 启动时把本机模板灌进信号（boot 调用一次） */
export function initCalTemplates(): void { calTemplatesSig.value = loadTemplates(); }
/** 界面偏好弹层（本机偏好，图库页与图内设置两处进）与图库页的导入弹层 */
export const prefsOpenSig = signal(false);
export const importOpenSig = signal(false);
/** 导入高程栅格弹层（图库页「📥 导入」的第三张卡） */
export const demImportSig = signal(false);
/** 高程正在导入（弹层写）：这时关弹层＝丢掉几分钟的活，只认弹层里的「取消导入」 */
export const demBusySig = signal(false);
/** 关高程导入弹层（✕、关闭、点遮罩、Esc 都走它）；导入中不关 */
export function closeDemImport(): void { if (!demBusySig.peek()) demImportSig.value = false; }
/* GeoJSON 导入弹层：扫描结果与字段映射在弹层里定，转换与入库全留外壳。
   外部历史地理数据多禁再分发——只在本机转换，一个字节都不进仓库。 */
export interface GeoImportReq {
  srcName: string;
  scan: GeoScan;
  canMerge: boolean;                 // 有打开的图、且不是只读态
  curName: string;
  defaultTarget: "new" | "merge";
  onApply(map: GeoMapping, into: "merge" | GeoNewMap): void;   // 并入当前图，或按给的半径与历法新建一张
}
export const geoImportSig = signal<GeoImportReq | null>(null);
export type SettingsMode = "app" | "create";
/** token 每次打开 +1：设置卡以其为 key 整体重挂，实现旧版 fillSettings 的「每次打开重灌表单」。
    from＝create 模式的预填参数（「以此参数新建」带当前图 meta 换到创建分支;2026-08-13 冻结批） */
export const settingsSig = signal<{ mode: SettingsMode; token: number; from?: Meta } | null>(null);
export function openSettings(mode: SettingsMode = "app"): void {
  settingsSig.value = { mode, token: ((settingsSig.peek() || { token: 0 }).token) + 1 };
}
export function closeSettings(): void {
  if (settingsSig.peek()) settingsSig.value = null;
}

/** 时间轴范围：随世界变化重算（year 用 peek——范围不因拖年份而变） */
export const rangeSig = computed(() => {
  const w = worldSig.value;
  if (!w) return { min: 2980, max: 3200 };
  const r = yearRangeOf(w, yearSig.peek());
  return { min: r.min, max: r.max };
});

/** 时间轴的细档开着没有（两种图共用）：战略图＝年｜月，战术图＝日｜时。开图时 setWorldState 按内容定 */
export const subDaySig = signal(false);
/** 时间轴现在的格子：时间轴改时刻一律拿它过 core/time 的 stepTo / dragTo */
export const slotsSig = computed<TimeSlots>(() => ({ cal: calOf((worldSig.value?.meta || {}).calendar), tac: isTacSig.value, fine: subDaySig.value }));
/** 图里落在粗格之间的时刻（粗档下「本年另有按月的动向」看它） */
export const fineTimesSig = computed(() => worldSig.value ? fineTimesOf(worldSig.value) : []);
/** 手动切过档的图（图 id → 细档开着没有），本次会话里再开照旧；grainId＝开着的那张 */
const grainPicks = new Map<string, boolean>();
let grainId: string | null = null;
/** 切粗细两档；切回粗档时时刻落到所在的那一年 / 那一日 */
export function setGrain(fine: boolean): void {
  if (grainId != null) grainPicks.set(grainId, fine);
  if (fine === subDaySig.peek()) return;
  batch(() => {
    subDaySig.value = fine;
    if (!fine) stepTime(0);
  });
}
/** 从所在的那一格走 n 格 */
export function stepTime(n: number): void { yearSig.value = stepTo(slotsSig.peek(), yearSig.peek(), n, rangeSig.peek()); }
/** 改时间轴的起止（写法同表单里的时刻）；null＝撤掉，回到缺省。没写就返回 false，原因当场报 */
export function setSpan(raw: { from: string; to: string } | null): boolean {
  const { cal, tac } = slotsSig.peek();
  let span: [number, number] | null = null;
  if (raw) {
    const [a, b] = [raw.from, raw.to].map(s => {
      const t = parseWhenInput(cal, tac, s, "");
      return t == null || tac ? t : dragTo({ cal, tac, fine: true }, t, { min: -Infinity, max: Infinity });   // 战略图键入的小数年落到月上
    });
    if (a == null || b == null || a >= b) {
      showToast("时间轴的起止没有改" + (!raw.from.trim() || !raw.to.trim() ? "：两格都要填" : a != null && b != null ? "：止要晚于起" : ""), { err: true });
      return false;
    }
    span = [a, b];
  } else if (!worldSig.peek()?.meta.span) return false;
  const done = batch(() => {
    if (!mutateWorld(w => { if (span) w.meta.span = span; else delete w.meta.span; })) return false;
    yearSig.value = yearRangeOf(worldSig.peek()!, yearSig.peek()).year;
    return true;
  });
  if (!done) return false;
  const { min, max } = rangeSig.peek(), real = fmtWhenRange(cal, tac, min, max);
  showToast(!span ? `时间轴的起止改回缺省：${real}`
    : min < span[0] || max > span[1] ? `时间轴的起止已改；图里有内容落在外面，撑开到 ${real}` : `时间轴的起止改为 ${real}`, { undo: true });
  return true;
}

/* —— 时间轴播放（到头自停；再按＝暂停）——
   战略图：300 ms 走一格（年 / 月）。
   战术图：逐帧连续推时刻，按相位走（core/time.playPlan）；日 / 时只管手动步进与刻度。 —— */
export const playingSig = signal(false);
let playTimer: ReturnType<typeof setInterval> | null = null;
/** 播放钟（毫秒，战术图在放时每推一次走一格；没在放＝null）：到相位停一拍时图上时刻不动，开火的动画靠它接着走 */
export const playClockSig = signal<number | null>(null);
/** 战术图在放的这一趟；t＝上一帧写下的时刻，与 yearSig 不等＝时刻被别处改过（点了事件、换了图） */
let playRun: { frame: number; plan: PlayPlan; t: number } | null = null;
/** 停止播放（换图/撤销/回库共用——否则计时器继续推新世界的年份，见审计）。 */
export function stopPlay(): void {
  if (playTimer != null) { clearInterval(playTimer); playTimer = null; }
  if (playRun) {
    const { frame, plan, t } = playRun;
    cancelAnimationFrame(frame); playRun = null;
    if (yearSig.peek() === t) yearSig.value = playLand(plan, slotsSig.peek().cal, t);
  }
  batch(() => { playingSig.value = false; playClockSig.value = null; });
}
export function togglePlay(): void {
  if (playingSig.peek()) { stopPlay(); return; }
  const w = worldSig.peek();
  if (w && isTacSig.peek()) { playTactical(w); return; }
  const { min, max } = rangeSig.peek();
  batch(() => {
    if (yearSig.peek() >= max) yearSig.value = min;
    playingSig.value = true;
  });
  playTimer = setInterval(() => {
    stepTime(1);
    if (yearSig.peek() >= rangeSig.peek().max) stopPlay();
  }, 300);
}
/** 播放推进的最短间隔：约 60 帧一秒。高刷屏逐帧推＝整张叠加层一秒重画两百多遍，垃圾回收成段地卡 */
const PLAY_FRAME_MS = 15;
/** 从当前时刻接着放；还没到头一个停点或已经到头＝从头一个停点放起 */
function playTactical(w: World): void {
  const plan = playPlan(w, rangeSig.peek()), S = plan.stops, y = yearSig.peek();
  const run = playRun = { frame: 0, plan, t: y < S[0] || y >= S[S.length - 1] - 1e-9 ? S[0] : y };
  let last = performance.now(), hold = 0;
  batch(() => { yearSig.value = run.t; playingSig.value = true; playClockSig.value = last; });
  const step = (now: number): void => {
    if (now - last < PLAY_FRAME_MS) { run.frame = requestAnimationFrame(step); return; }
    const cur = yearSig.peek(), n = playTick(plan, cur, cur === run.t ? hold : 0, now - last);
    last = now; hold = n.hold; run.t = n.t;
    batch(() => { yearSig.value = n.t; playClockSig.value = now; });
    if (playRun !== run) return;
    if (n.done) stopPlay(); else run.frame = requestAnimationFrame(step);
  };
  run.frame = requestAnimationFrame(step);
}

/* —— 相位的三个动作（时间轴的「相位」浮层）：回执只在真写了之后发，只读态由写入闸来说 —— */
/** 把当刻记为一个相位 */
export function addPhaseHere(): void {
  stopPlay();   // 播放中新增：先停在整分上再记
  const t = yearSig.peek();
  if (phasesOf(worldSig.peek()?.meta).some(p => Math.abs(p.t - t) < 1e-9)) { showToast("该时刻已有相位", { err: true }); return; }
  if (mutateWorld(w => { addPhaseAt(w, t); })) showToast(`已新增相位 ${fmtT(slotsSig.peek().cal, t)}`, { undo: true });
}
export function namePhase(t: number, name: string): void {
  if (mutateWorld(w => { renamePhase(w, t, name); })) showToast("已保存相位名", { undo: true });
}
export function dropPhase(t: number): void {
  if (mutateWorld(w => { removePhaseAt(w, t); })) showToast("已删除相位", { undo: true });
}

/* —— 撤销/重做 + 变更版本 —— */
const hist = createHistory();
export const canUndoSig = signal(false);
export const canRedoSig = signal(false);
/** 每次世界改动 +1（外壳订阅：自动保存 touch + 寻路上下文重发） */
export const editVerSig = signal(0);
/** 需要重建地形网格的改动 +1（terrainOverrides/meta 地形参数；撤销重做按 terrKey 判定） */
export const gridVerSig = signal(0);
/** 屏上此刻的水（host 随粗格面一起换）：点选、检查器、水名、设置里「图幅外」的提示都读它；null＝还没开图 */
export const watersSig = signal<Waters | null>(null);
/** 选中的那片水；选着的地方已经不是水＝null */
export const selWaterSig = computed(() => {
  const s = selSig.value, w = worldSig.value, q = watersSig.value;
  return s && s.kind === "water" && w && q ? waterAt(w.meta, q, s.lon, s.lat) : null;
});

function syncHistFlags(): void {
  batch(() => {
    canUndoSig.value = hist.canUndo();
    canRedoSig.value = hist.canRedo();
  });
}

/* —— 多信号赋值段一律 batch()：中间态不触发 effect（同类时序 bug 的结构性杜绝——
   「图库重开全平原」即「先设年份、effect 拿旧世界重建」这类中间态惹的祸）。
   注意 batch 冲刷是「后通知的 effect 先跑」，兄弟 effect 之间没有可依赖的次序——
   顺序敏感的反应已合并进 boot 的编排 effect（meta 同步→网格重建→legs 依内部语句序）。 —— */

/* —— 只读态（分享链接 #ro=1&d= / 导出的只读网页 / 演示投屏）：分析全留，写入全禁。
   闸设在编辑管线的入口处而非各调用点——UI 门是主路径，这里是不变量：一旦哪个门漏了，
   数据也不会被改坏，而是当场给一句回执（read-only 却静默不改＝最难排查的那种失败）。 —— */
export const readOnlySig = signal(false);
/** 写入被只读态拦下＝真；顺带发回执（UI 门齐备时用户永远见不到它） */
function roBlocked(): boolean {
  if (!readOnlySig.peek()) return false;
  showToast("这是只读分享的地图，未作改动　可先「↓ 存入我的图库」再编辑");
  return true;
}

/** 一切编辑的总入口：快照 → 原地改 → 浅拷贝换引用广播。opts.grid=改了地形（须重建网格）；"ifChanged"＝按改前改后的 terrKey 判（同撤销重做：地形没变不重建）。
    fn 返回 false＝一个字没改：不留撤销步、不广播（同 mutateWorldLive）。fn 抛异常＝整步作废：不留撤销步，异常照抛给调用方；已改了一半的按快照回滚。
    返回 false＝没写（没开图、只读〔已经报过〕、fn 说没改）：「已保存」一类的回执只在返回 true 时发 */
export function mutateWorld(fn: (w: World) => void | boolean, opts: { grid?: boolean | "ifChanged" } = {}): boolean {
  const w = worldSig.peek();
  if (!w || roBlocked()) return false;
  if (playRun) stopPlay();   // 逐帧播放中改图：先停在整分上，fn 里现取的时刻才是看得见的那一刻
  const snap = hist.push(w);
  const tk0 = opts.grid === "ifChanged" ? terrKey(w) : "";
  let same: boolean;
  try {
    same = fn(w) === false;
  } catch (e) {
    const prev = snap ? hist.revert(w) : null;
    if (prev) applyRestored(w, prev); else syncHistFlags();
    throw e;
  }
  if (same) { if (snap) hist.dropLast(); syncHistFlags(); return false; }
  const regrid = opts.grid === "ifChanged" ? terrKey(w) !== tk0 : !!opts.grid;
  batch(() => {
    worldSig.value = { ...w };
    if (regrid) gridVerSig.value++;
    syncHistFlags();
    editVerSig.value++;
  });
  return true;
}

/* —— 单对象删除：即时删 + 可撤销 toast（低摩擦，替代逐次 confirm）。
   派系（连带涂域）与框选批量仍走 confirm——派系见下方 deleteFactionAt，框选见 pointer。
   清选中仅当当前选中就是被删对象（删工具点删非选中项时不误清选择）。 —— */
export function deleteNodeAt(id: string): void {
  const w = worldSig.peek();
  const n = w && w.nodes.find(x => x.id === id);
  if (!n) return;
  const 类 = n.type === "event" ? "事件点" : n.type === "label" ? "标注" : "地点";
  const nm = n.名称 || id;
  mutateWorld(x => removeNode(x, id));
  const s = selSig.peek();
  if (s && s.kind === "node" && s.id === id) { clearOpSel(); selSig.value = null; }
  showToast(`已删除${类}「${nm}」`, { undo: true });
}
export function deleteUnitAt(id: string): void {
  const w = worldSig.peek();
  const u = w && (w.units || []).find(x => x.id === id);
  if (!u) return;
  const nm = u.名称 || id;
  mutateWorld(x => removeUnit(x, id));
  const s = selSig.peek();
  if (s && s.kind === "unit" && s.id === id) selSig.value = null;
  showToast(`已删除部队「${nm}」`, { undo: true });
}
export function deleteDecorAt(id: string): void {
  const w = worldSig.peek();
  const d = w && (w.decor || []).find(x => x.id === id);
  if (!d) return;
  mutateWorld(x => removeDecor(x, id));
  const s = selSig.peek();
  if (s && s.kind === "decor" && s.id === id) selSig.value = null;
  showToast("已删除布景", { undo: true });
}
/** 删本图内嵌的一枚自定义印章，连同用它落下的布景；正选着的那几处一并撤下选中 */
export function deleteAssetAt(id: string): void {
  const w = worldSig.peek();
  const a = w && (w.assets || []).find(x => x.id === id);
  if (!a) return;
  const gone = new Set((w.decor || []).filter(d => d.kind === "img:" + id).map(d => d.id));
  mutateWorld(x => removeAsset(x, id));
  const s = selSig.peek();
  if (s && (s.kind === "decor" ? gone.has(s.id) : s.kind === "multi" && (s.decorIds || []).some(d => gone.has(d)))) selSig.value = null;
  showToast(`已从本图删除印章「${a.name || "印章"}」${gone.size ? `，连同图上 ${gone.size} 处` : ""}`, { undo: true });
}
export function deleteEdgeIdx(idx: number): void {
  const w = worldSig.peek();
  const e = w && w.edges[idx];
  if (!e) return;
  const 名 = (tget(EDGE_STYLE, e.type) || { 名: e.type }).名;
  mutateWorld(x => removeEdgeAt(x, idx));
  /* 连线选中模型用的是**下标**：删掉一条低下标的边会把后面的边整体前移，选中态若不跟着挪
     就悄悄指向了别的边（删工具删的是鼠标底下那条，与当前选中往往不是同一条——`#sub=delete`
     今天就能进这个工具）。删的是自己＝清选中；删的在自己之前＝下标减一。 */
  const s = selSig.peek();
  if (s && s.kind === "edge") {
    if (s.idx === idx) selSig.value = null;
    else if (s.idx > idx) reindexEdge(s.idx - 1);
  }
  showToast(`已删除${名}${e.名称 ? `「${e.名称}」` : ""}`, { undo: true });
}
/** 删选中的那条作战线（Delete 与悬浮框的「删此线」） */
export function deleteSelOp(): void {
  const w = worldSig.peek(), s = opSelSig.peek();
  const op = w && s && (opsOf(w, s.evId) || [])[s.i];
  if (!op) return;
  let done = false;
  mutateWorld(x => { done = removeOp(x, s.evId, s.i); });
  if (!done) return;   // 只读拦下了：回执已由闸给过（只读态也点得开悬浮框）
  clearOpSel();
  const nm = op.label || op.troop;
  showToast(`已删除${(tget(OP_KIND, op.kind) || OP_KIND.attack).名}${nm ? `「${nm}」` : ""}`, { undo: true });
}

/* 派系删除单独一门面：爆炸半径大（地点归属与沿革中立化、部队变无所属、作战线 side 清空、涂域连带没）
   故保留 confirm、且不发可撤销 toast——确认框本身即回执，后果与能撤销都写在里面。
   ask 可注入：node:test 无 confirm（缺省即视为确认），注入 () => false 可锁「取消＝一字不改」。 */
const askConfirm = (msg: string) => typeof confirm !== "function" || confirm(msg);
export function deleteFactionAt(id: string, ask: (msg: string) => boolean = askConfirm): void {
  const w = worldSig.peek();
  const f = w && w.factions.find(x => x.id === id);
  if (!f) return;
  const nu = (w.units || []).filter(u => u.faction === id || (u.track || []).some(q => q.faction === id)).length;
  if (!ask(`删除派系「${f.名称 || id}」？\n名下地点与归属沿革里属于它的那几段变为中立，${nu ? `${nu} 支部队（含中途改属它的）变为无所属，` : ""}作战线与轨道去掉它的颜色，涂域随之删除。\n删错了可以撤销（Ctrl+Z）。`)) return;
  mutateWorld(x => { removeFaction(x, id); });
  batch(() => {
    if (paintFactionSig.peek() === id) { paintFactionSig.value = null; paintLayerSig.value = 0; }
    const s = selSig.peek();
    if (s && s.kind === "faction" && s.id === id) selSig.value = null;
  });
}

/** 拖动等连续操作：起手 pushHistoryOnce 记一步，随后每帧 mutateWorldLive（不进撤销栈） */
export function pushHistoryOnce(): void {
  const w = worldSig.peek();
  if (!w || roBlocked()) return;
  if (playRun) stopPlay();
  hist.push(w);
  syncHistFlags();
}
export function mutateWorldLive(fn: (w: World) => void | boolean): void {
  const w = worldSig.peek();
  // 只读在此静默早退：拖拽/笔刷每帧调它，起手的 pushHistoryOnce 已经给过回执
  if (!w || readOnlySig.peek()) return;
  if (fn(w) === false) return;   // fn 显式返回 false=本次无实际改动（空笔），不广播、不 editVer++（不触发自动保存）
  batch(() => {
    worldSig.value = { ...w };
    editVerSig.value++;
  });
}

/* —— 笔刷描画的空步回收：起笔即 push 一步撤销，若整笔零广播（涂已涂格/擦空白）则丢弃那步空快照 —— */
let strokeVer = -1;
/** 一笔正在画（beginStroke 之后、endStroke 之前）：这期间别的写入会让「空笔回收」误判（editVer 变了），宜收笔后再写 */
export const inStroke = (): boolean => strokeVer >= 0;
export function beginStroke(): void { pushHistoryOnce(); strokeVer = editVerSig.peek(); }
export function endStroke(): void {
  if (strokeVer >= 0 && editVerSig.peek() === strokeVer) { hist.dropLast(); syncHistFlags(); }
  strokeVer = -1;
}
/** 作罢一次已经压过撤销步的拖动或一笔：世界退回起手前，那一步一并收回。没压过步的别调——会收走上一步 */
export function cancelStep(): void {
  const cur = worldSig.peek();
  strokeVer = -1;
  if (!cur || readOnlySig.peek()) return;   // 只读时起手也没压步
  const prev = hist.revert(cur);
  if (!prev) { syncHistFlags(); return; }
  applyRestored(cur, prev);
}

/** 整份世界换掉时作废的会话态：选中、分析与视域的结果都指着换掉的那份。撤销重做、替换当前图、换图共用，在 batch 里调。
    keep / op＝换过之后还认得出的选中与作战线；线留着时下一次改动照样另记一步 */
function dropWorldRefs(keep: Sel = null, op: OpSel = null): void {
  stopPlay();   // 停播：计时器会接着推新世界的时刻
  selSig.value = keep;
  routePtsSig.value = []; routeResSig.value = null;
  linkFromSig.value = null;
  cancelOpDraw(); opSelSig.value = op; opDirty = false;
  unitLegsSig.value = new Map();
  visMaskSig.value = noMasks(); detectSig.value = new Map(); visFailSig.value = false;
}

/** 用另一份世界（已规范化）替换当前图的内容，算一步撤销。没开图或只读＝不动，返 false */
export function replaceWorld(next: World): boolean {
  let done = false;
  batch(() => {
    mutateWorld(w => {
      for (const k of Object.keys(w)) delete w[k];
      Object.assign(w, next);
      done = true;
    }, { grid: true });
    if (!done) return;
    dropWorldRefs();
    hoverSig.value = null; marchCheckSig.value = null;
    yearSig.value = yearRangeOf(next, yearSig.peek()).year;   // 两份的时基可能不同（日戳与年份），不钳＝时段过滤全空、一片白图
  });
  return done;
}

/** 没有 id 的一列（连线、作战线）从 was 换成 now 之后，第 i 条在哪儿：原样还在且只此一条，
    或同一位置上改的就是它（别的一条没变），才认；认不准＝-1 */
function indexAfter(was: readonly unknown[], now: readonly unknown[], i: number): number {
  const a = was.map(x => JSON.stringify(x)), b = now.map(x => JSON.stringify(x)), at = b.indexOf(a[i]);
  if (b[i] === a[i]) return i;
  if (at >= 0) return b.includes(a[i], at + 1) ? -1 : at;
  return a.length === b.length && a.every((x, j) => j === i || x === b[j]) ? i : -1;
}
/** 世界从 cur 退回（或重做到）next 之后还选着什么：有 id 的按 id 认，多选留下还在的，连线按 indexAfter 认；认不准＝不选 */
function selAfter(s: Sel, cur: World, next: World): Sel {
  if (!s) return null;
  const has = (list: readonly { id: string }[] | undefined) => (id: string): boolean => (list || []).some(x => x.id === id);
  if (s.kind === "edge") { const at = indexAfter(cur.edges, next.edges, s.idx); return at < 0 ? null : at === s.idx ? s : { kind: "edge", idx: at }; }
  if (s.kind === "multi") {
    const m = { ids: s.ids.filter(has(next.nodes)), unitIds: (s.unitIds || []).filter(has(next.units)), decorIds: (s.decorIds || []).filter(has(next.decor)) };
    return m.ids.length + m.unitIds.length + m.decorIds.length ? { ...s, ...m } : null;
  }
  if (s.kind === "water") return s;   // 那里还是不是水由 selWaterSig 答
  return has(s.kind === "node" ? next.nodes : s.kind === "unit" ? next.units : s.kind === "decor" ? next.decor : next.factions)(s.id) ? s : null;
}
/** 选中的作战线同此：挂在事件点上的要那个事件点还在 */
function opAfter(s: OpSel, cur: World, next: World): OpSel {
  if (!s) return null;
  const at = indexAfter(opsOf(cur, s.evId) || [], opsOf(next, s.evId) || [], s.i);
  return at < 0 ? null : at === s.i ? s : { ...s, i: at };
}
/** 换上快照里的世界（撤销、重做、作罢一步、改了一半抛错的回滚）；选着的对象与作战线还在就留着，表单与悬浮框跟着改回来的值走 */
function applyRestored(cur: World, snapshot: World): void {
  const restored = normalizeWorld(snapshot);
  /* 地貌涂改内容没变就沿用当前数组（现状与手动档下侵蚀看到的那份互相也认）：host 按引用认类型网格，
     JSON 还原的新数组会让它白建 Grid、丢掉手动档的早退支（撤销一笔＝精修下屏、侵蚀重发） */
  const pool = [cur.terrainOverrides, cur.baseOverrides?.terrain].filter(a => !!a).map(a => [a!, JSON.stringify(a)] as const);
  const kept = (a: TerrainOverride[]): TerrainOverride[] => { const s = JSON.stringify(a); return pool.find(p => p[1] === s)?.[0] ?? a; };
  restored.terrainOverrides = kept(restored.terrainOverrides);
  if (restored.baseOverrides?.terrain) restored.baseOverrides.terrain = kept(restored.baseOverrides.terrain);
  const gridChanged = terrKey(cur) !== terrKey(restored);   // 地形没变就不重建（撤销秒回）
  const keep = selAfter(selSig.peek(), cur, restored), op = opAfter(opSelSig.peek(), cur, restored);
  batch(() => {
    dropWorldRefs(keep, op);
    if (keep?.kind === "edge") reindexEdge(keep.idx);
    worldSig.value = restored;
    yearSig.value = yearRangeOf(restored, yearSig.peek()).year;
    if (gridChanged) gridVerSig.value++;
    syncHistFlags();
    editVerSig.value++;
  });
}
export function undoWorld(): void {
  const cur = worldSig.peek();
  if (!cur || roBlocked()) return;
  const s = hist.undo(cur);
  if (s) applyRestored(cur, s);
}
export function redoWorld(): void {
  const cur = worldSig.peek();
  if (!cur || roBlocked()) return;
  const s = hist.redo(cur);
  if (s) applyRestored(cur, s);
}

/** 换世界：赋值 + 年份按新世界范围钳制 + 时间轴定粗细档 + 清撤销栈/选中/分析态（对应旧 enterWorld）。id＝图库里的图号，手动切过的档按它记 */
export function setWorldState(w: World, id: string | null = null): void {
  batch(() => {
    dropWorldRefs();
    hist.clear();
    syncHistFlags();
    hoverSig.value = null; marchCheckSig.value = null; marchMoveSig.value = null;
    spotTableSig.value = null;
    watersSig.value = null;
    ruleFieldSig.value = null; ruleLanded = null;   // 新图的规则场还没落定：上一张图的场不留给新图的规则消费者
    worldSig.value = w;
    const r = yearRangeOf(w, yearSig.peek());
    yearSig.value = r.year;
    grainId = id;
    subDaySig.value = (id != null ? grainPicks.get(id) : undefined) ?? startsFine(fineTimesOf(w), r);
  });
}

/** 图层预设一键切换（未实现图层忽略） */
export function applyPreset(name: string): void {
  const p = tget(PRESETS, name);   // name 可来自 #preset= —— 原型键取到 Object.prototype 是真值，早退兜不住
  if (!p) return;
  layersSig.value = Object.fromEntries(Object.keys(layersSig.peek()).map(id => [id, !!p[id]]));
}

export function toggleLayer(id: string, on: boolean): void {
  layersSig.value = { ...layersSig.peek(), [id]: on };
}

/* —— 模式（浏览/量距/行军/编辑）与编辑子工具 —— */
export type ShellMode = "browse" | "measure" | "route" | "edit";
export type EditSub = "select" | "add" | "link" | "paint" | "terrain" | "decor" | "label" | "unit" | "delete";
export const modeSig = signal<ShellMode>("browse");
export const editSubSig = signal<EditSub>("select");

/* —— 工具轨：览/测/绘/军 为 modeSig+editSubSig 的表现层映射，状态机语义不动 ——
   览→browse、测→measure|route（记住上次分析子工具）、绘→edit(非 unit 子工具)、军→edit+unit（仅战术图）。 */
export type RailTool = "browse" | "measure" | "draw" | "units";
/** 「测」记住上次用的分析子工具（对齐旧 modeBar 的 analysisSub 记忆；boot 的 effect 随 modeSig 同步） */
export const analysisSubSig = signal<"measure" | "route">("measure");
/** 抽屉「层」面开关（压过当前工具面；再点或切工具即回） */
export const layersOpenSig = signal(false);
/** 上下文抽屉展开/收起 */
export const drawerOpenSig = signal(true);
/** 检查器开着没有：有选中就开 */
export const inspOpenSig = computed(() => !!(worldSig.value && selSig.value && (selSig.value.kind !== "water" || selWaterSig.value)));
/** 当前模式/子工具对应的工具轨条目 */
export function railToolOf(m: ShellMode, sub: EditSub): RailTool {
  return m === "browse" ? "browse" : m === "edit" ? (sub === "unit" ? "units" : "draw") : "measure";
}
/** 点工具轨/按 1~4：切工具并关「层」、展开抽屉（对齐设计 setTool）。units 由调用方保证仅战术图。
    画线态（opDraw）是临时武装态：任何工具轨操作一律解除——绘↔军同为 edit 模式、setMode 早退不会代劳。 */
export function setRailTool(t: RailTool): void {
  if (readOnlySig.peek() && (t === "draw" || t === "units")) return;   // 与 ToolRail 只渲染览/测同源
  batch(() => {
    layersOpenSig.value = false;
    drawerOpenSig.value = true;
    cancelOpDraw();
    if (t === "browse") setMode("browse");
    else if (t === "measure") setMode(analysisSubSig.peek());
    else if (t === "draw") { setMode("edit"); if (editSubSig.peek() === "unit") { editSubSig.value = "select"; clearOpSel(); } revealLayersFor(editSubSig.peek()); }
    else { setMode("edit"); if (editSubSig.peek() !== "unit") { editSubSig.value = "unit"; clearOpSel(); } revealLayersFor("unit"); }
  });
}

/** 切换绘子工具（stgrid 点击 / Shift+1~7 共用）：再点当前＝退回选择态；
    连带清理连线起点、作战线画线态与选中线（子工具语义互斥，残留即模式泄漏）。 */
export function pickEditSub(s: EditSub): void {
  batch(() => {
    const next: EditSub = editSubSig.peek() === s ? "select" : s;
    editSubSig.value = next;
    linkFromSig.value = null;
    cancelOpDraw(); clearOpSel();
    revealLayersFor(next);
  });
}

/** 子工具 → 产出所落图层：切入时若对应图层隐藏则自动打开——否则放置成「看不见的幽灵编辑」
    （拾取/擦除已按层门控，此处补放置侧）。label 要过 nodes 总门+notes 子门，两层都保；
    连线按当前线型落（线型 id 与图层 id 同名）。 */
const SUB_LAYERS: Partial<Record<EditSub, string[]>> = {
  add: ["nodes"], paint: ["politics"], terrain: ["terrain", "decor"], decor: ["decor"],   // 地形含生态轴：落下的真实印章在 decor 层，须亮出
  label: ["nodes", "notes"], unit: ["units"],
};
export function revealLayersFor(s: EditSub): void {
  const ids = s === "link" ? [linkTypeSig.peek()] : s === "add" && addTypeSig.peek() === "event" ? ["nodes", "events"] : tget(SUB_LAYERS, s);   // s 可来自 #sub= —— 原型键取到的不是数组
  const cur = layersSig.peek();
  const off = (ids || []).filter(id => cur[id] === false);
  if (off.length) layersSig.value = { ...cur, ...Object.fromEntries(off.map(id => [id, true])) };
}

/** 落点类型切换：选了事件点就把事件层亮出来（与切子工具同一契约） */
export function pickAddType(tp: string): void { batch(() => { addTypeSig.value = tp; revealLayersFor("add"); }); }
/** 去放事件点：切到「绘 · 地点」并选好事件点 */
export function startAddEvent(): void {
  batch(() => { setRailTool("draw"); if (editSubSig.peek() !== "add") pickEditSub("add"); pickAddType("event"); });
}
/** 连线线型切换：换型即把该型图层亮出来（与切子工具同一契约） */
export function pickLinkType(tp: Edge["type"]): void {
  batch(() => { linkTypeSig.value = tp; if (linkFreeNow()) linkFromSig.value = null; revealLayersFor("link"); });
}
/** 道路 / 轨道 / 商路的画法：连两地（直线）或手画（折线） */
export function setLinkFree(on: boolean): void { batch(() => { linkFreeSig.value = on; linkFromSig.value = null; }); }
/** 当前线型是不是按住拖一笔画出来的：河流与工事恒是，其余看 linkFreeSig */
export function linkFreeNow(): boolean { const t = linkTypeSig.value; return t === "river" || t === "wall" || linkFreeSig.value; }

/* —— 界面偏好：主题（亮·素笺默认/暗·漆）×密度（浏览·松/兵棋·紧）两轴 + 出图图例开关
   + 出图清晰度（像素密度倍数 1–4，取景不变）+ 山影深浅（晕渲夸张倍率 RELIEF_STEPS，乘在
   material.shadeGain 之上；屏幕与出图同用）。本机 localStorage 持久化、不入存档；
   boot 读写存储并把 data-theme/data-den 落到 #app。 —— */
export const RELIEF_STEPS = [0.5, 1, 1.5, 2] as const;
/** exportFrame＝出图取景：false 当前视野、true 整幅（临时取景到恰好装下图廓，图名、比例尺与图例跟着图廓走） */
export interface UiPrefs { theme: "light" | "dark"; den: "loose" | "tight"; legend: boolean; exportScale: number; relief: number; exportFrame: boolean }
export const uiPrefsSig = signal<UiPrefs>({ theme: "light", den: "loose", legend: true, exportScale: 1, relief: 1, exportFrame: false });
export function setUiPrefs(p: Partial<UiPrefs>): void { uiPrefsSig.value = { ...uiPrefsSig.peek(), ...p }; }

/* —— toast：一次提交＝一步撤销的确认回执。错误一律朱、撤销键金（时间倒回语义）；
   停留 2.6s（Toast 组件计时），句子长又要读完再点钮的给 ms 停久些，hold 的那条不自己收（holdToast）；action=逃生门动作（如保存失败→立即导出）。
   step＝带撤销的回执说的那一步：它不在栈顶了（撤过、又改过、换了图），回执上的「撤销」就作废。 —— */
export interface ToastMsg { text: string; err?: boolean; hold?: boolean; undo?: boolean; step?: object | null; action?: { label: string; run(): void }; ms?: number; token: number }
export const toastSig = signal<ToastMsg | null>(null);
let toastToken = 0;
export function showToast(text: string, opts: { err?: boolean; hold?: boolean; undo?: boolean; action?: { label: string; run(): void }; ms?: number } = {}): void {
  const n = takeWhenNotes();   // 表单时刻回执搭车（见 parseWhenInput）：同一次提交里的警告并进这条回执
  if (low?.msg) low = low.msg === toastUp() ? { say: low.say, msg: null } : null;   // 顶掉了正显示着的让路回执＝它回去等
  onScreen = toastSig.value = { text: n ? `${text}　${n.text}` : text, ...opts, step: opts.undo ? hist.top() : null, err: opts.err || (n ? n.err : false), token: ++toastToken };
}
/* 让路的回执：屏上有别的就等它收起再说，正显示着被顶掉也回头再说一遍——两条各带动作钮时谁也不顶谁。只留最近一条 */
let onScreen: ToastMsg | null = null;   // 弹出来还没收起的那条
let low: { say: () => void; msg: ToastMsg | null } | null = null;   // msg＝正显示着的它；null＝在等
const toastUp = (): ToastMsg | null => onScreen === toastSig.peek() ? onScreen : null;
/** say 轮到时才跑，里面照常 showToast；过期了（换了图）由它自己判，不说就算了 */
export function toastLow(say: () => void): void {
  low = { say, msg: null };
  if (!toastUp()) sayLow();
}
function sayLow(): void {
  const was = toastSig.peek(), say = low?.say;
  low = null;
  say?.();
  if (say && toastSig.peek() !== was) low = { say, msg: toastSig.peek() };
}
/** 回执收起了（点了钮或到时，Toast 组件报）：有让路等着的就轮到它。已经被别的顶掉的那条不算 */
export function toastDone(m: ToastMsg): void {
  if (m !== toastUp()) return;
  onScreen = null;
  if (low?.msg) low = null;   // 收起的就是它：说过了
  else sayLow();
  if (held && !toastUp()) showToast(held, { hold: true });
}
/* 还没完的事的回执：一直留着，被别的顶掉、那条收起之后再回来。返回的函数＝事情完了，收掉它（紧接着多半弹一条说结果的） */
let held: string | null = null;
export function holdToast(text: string): () => void {
  held = text;
  showToast(text, { hold: true });
  return () => {
    held = null;
    const m = toastUp();
    if (!m?.hold) return;
    toastDone(m);
    if (toastSig.peek() === m) toastSig.value = null;
  };
}
/** 回执上的「撤销」还对得上自己那一步 */
export const toastUndoable = (m: ToastMsg): boolean => !!m.step && m.step === hist.top();
/** 点回执上的「撤销」：只撤它那一步，对不上就不动 */
export function undoToast(m: ToastMsg): void { if (toastUndoable(m)) undoWorld(); }

/* —— 表单时刻输入的回执缓冲 ——
   toastSig 是**单条**信号，后一条顶掉前一条：同一次提交里先弹的警告会被末尾那条回执抹掉。
   故警告先入缓冲，由同一次提交末尾的回执捎走；这次提交没有回执（检查器的即存、OpBox），微任务后自己单独弹。 */
let whenNotes: { text: string; err: boolean }[] = [];
let whenTimer: ReturnType<typeof setTimeout> | null = null;
function takeWhenNotes(): { text: string; err: boolean } | null {
  if (!whenNotes.length) return null;
  const text = whenNotes.map(n => n.text).join("　"), err = whenNotes.some(n => n.err);
  whenNotes = [];
  return { text, err };
}
/** 表单静默变形回执（通用出口）：与 parseWhenInput 共用同一条缓冲，由本次提交末尾那条回执捎走。
    数值字段（兵力/速度）打不进合法值时，空删语义会把原值抹掉——同「只报不改」之规，说出来即可。 */
export function noteFormWarn(text: string): void { noteWhen(text, true); }
/** 数值输入框的静默变形回执：type=number 打不进合法值时 .value 恒为空串（badInput 才知道用户敲了什么），非正/负数另报。
    只报不改；元素不在版面上＝不报 */
export function warnNumInput(el: HTMLInputElement | null | undefined, 名: string, tail: string, allowZero = false): void {
  if (!el) return;
  if (el.validity?.badInput) noteFormWarn(`${名}不是数值　${tail}`);
  else if (el.value.trim() && !(parseFloat(el.value) >= (allowZero ? 0 : 1e-9))) noteFormWarn(`${名}须为${allowZero ? "非负数" : "正数"}　${tail}`);
}

/** 改一个对象，并把这次改出来的新问题记进回执缓冲（noteFormWarn）：改前改后各查一遍，只报多出来的——旧档带来的问题
    不每次保存都念。坏值照样留下。用在 mutateWorld / opEdit 的回调里，且只挂提交点：逐键、逐帧的改动别走它 */
export function editObject<T extends object>(w: World, kind: ObjKind, o: T, fn: (o: T) => void): void {
  const cal = calOf(w.meta.calendar), tac = w.meta.mapKind === "tactical";
  const issues = () => objectIssues(w, kind, o, t => fmtWhenForm(cal, tac, t));
  const old = issues();
  fn(o);
  for (const msg of issues()) { const i = old.indexOf(msg); if (i < 0) noteFormWarn(msg); else old.splice(i, 1); }
}

/** 检查器表单提交一格：找到对象、改（问题照 editObject 报），一步可撤销。改完与改前逐字相同＝不占撤销步。返回改没改 */
export function commitEdit<T extends object>(kind: ObjKind, find: (w: World) => T | null | undefined, fn: (o: T, w: World) => void): boolean {
  let done = false;
  mutateWorld(w => {
    const o = find(w);
    if (!o) return false;
    const was = JSON.stringify(o);
    editObject(w, kind, o, x => fn(x, w));
    return done = JSON.stringify(o) !== was;
  });
  return done;
}

/** 派系下拉选定的值落成派系 id：选了「＋ 新增派系…」就在这一步里建一个，并说去哪改名字与颜色。用在 mutateWorld / commitEdit / opEdit 的回调里 */
export function pickFaction(w: World, v: string): string {
  const id = factionPick(w, v);
  if (v === NEW_FACTION) showToast("已新增派系「新派系」　名称与颜色在它的检查器里改", { undo: true, action: { label: "去改", run: () => { selSig.value = { kind: "faction", id }; inspEditSig.value = true; } } });
  return id;
}

function noteWhen(text: string, err: boolean): void {
  whenNotes.push({ text, err });
  if (whenTimer) clearTimeout(whenTimer);
  whenTimer = setTimeout(() => { whenTimer = null; const n = takeWhenNotes(); if (n) showToast(n.text, { err: n.err }); }, 0);
}

/** 读一格时刻：t＝读出来的（空着、读不出、记不下＝null），bad＝读不出或记不下的原因（没有＝空串） */
export function readWhen(cal: CalendarSpec, tac: boolean, str: string): { t: number | null; bad: string } {
  const t = parseWhenForm(cal, tac, str);
  if (t == null) return { t, bad: str && `日期无法识别：${str}` };   // 主动清空＝合法操作，不打扰
  return whenOver(cal, tac, t) ? { t: null, bad: `时刻太大，记不下：${str}` } : { t, bad: "" };
}
/* —— 表单时刻输入：解析 + 把两类**静默变形**说出来（各表单的提交点用它替 parseWhenForm）——
   ① 越界进位：`3107-99-99` 会静默变成 SE3115·六月初九（差 8 年）。core 不能拒——进位是 v0.14
      既有语义且被黄金基准逐位锁定（见 calendar.ymdOverflow 注释），只能在这一层回执。
   ② 非空却解析不出：各 apply*Form 的空删语义会把**原有的时段直接删掉**（`else delete n.since`），
      一个手误就静音抹掉已填的年代。这里同样只报不改——空删语义本身是有意的。
   ⚠ 只用在「提交」处（onChange / ui/liveform），别挂到逐键 onInput 上——那会边打字边弹。 */
export function parseWhenInput(cal: CalendarSpec, tac: boolean, raw: unknown, lost = "　该项已清空" /* 认不出时这一格会怎样 */): number | null {
  const str = String(raw == null ? "" : raw).trim(), { t: v, bad } = readWhen(cal, tac, str);
  if (bad) noteWhen(bad + lost, true);
  if (v == null) return v;
  if (tac) { const norm = ymdOverflow(cal, str); if (norm) noteWhen(`日期越界，已归一为 ${norm}`, false); }
  return v;
}

/* —— 图库开图加载舞台：朱印+图名+金进度+步骤行。library 开图流程步进
   0 读取存档→1 侵蚀计算（等到地形全部算完）→2 时段过滤→3 泥金落款；null=关（LoadStage 组件自带淡出）。 —— */
export interface LoadStageState { name: string; step: number; /** 有它就出「返回图库」：不等地形算完，回图库（后台照算） */ back?: () => void;
  /** 第 0 步不是读存档时它的名字（新建模板图时是「生成地形」） */ first?: string }
export const loadStageSig = signal<LoadStageState | null>(null);

/* —— 检查器「随时编辑」：卡片「编辑」钮随时开表单，不再锁编辑模式
   （编辑模式下仍恒开表单=旧语义保留）；选中变化即退回卡片视图。 —— */
export const inspEditSig = signal(false);
/** 换选过几次：检查器按它滚回顶、连线表单按它重挂（连线没有 id，下标会挪） */
export const selTurnSig = signal(0);
/** 「选中变化」按语义比较：同目标重赋值（点同一地点、selectOp 保持事件选中）不算变，正在编辑的表单不收 */
const selKeyOf = (s: Sel): string =>
  !s ? "" : s.kind === "edge" ? "edge:" + s.idx : s.kind === "multi" ? "multi:" + s.ids.join("|") + (s.unitIds && s.unitIds.length ? "|u:" + s.unitIds.join("|") : "") + (s.decorIds && s.decorIds.length ? "|d:" + s.decorIds.join("|") : "") : s.kind === "water" ? `water:${s.lon},${s.lat}` : s.kind + ":" + s.id;
let lastSelKey = "";
effect(() => {
  const k = selKeyOf(selSig.value);
  if (k !== lastSelKey) {
    lastSelKey = k;
    selTurnSig.value = selTurnSig.peek() + 1;
    if (inspEditSig.peek()) inspEditSig.value = false;
  }
});
/** 选着的连线下标挪了、还是同一条（前面删了一条、生成的河重排）：不算换选 */
export function reindexEdge(idx: number): void {
  lastSelKey = selKeyOf({ kind: "edge", idx });
  selSig.value = { kind: "edge", idx };
}
export const linkTypeSig = signal<Edge["type"]>("road");
export const linkFromSig = signal<string | null>(null);   // 连线工具：已选起点地点 id
export const linkFreeSig = signal(false);                 // 连线工具：道路 / 轨道 / 商路手画折线（缺省连两地）；读它走 linkFreeNow
export const armSig = signal<Arm>("land");
/** 量测面板水行的吃水（米；0＝不限）：只在存了水底的图上有用，不进存档 */
export const draftSig = signal(0);
/* —— 派系涂域画笔 —— */
export const paintFactionSig = signal<string | null>(null);   // 涂给谁
export const paintLayerSig = signal(0);                       // 涂进第几个时段层
/* 笔刷档位 1–32（2026-08-12 起是**物理尺度档**不是格数，档表与折算全在 core/brush；涂域/地形共用）。
   缺省 4＝战术 700m（7 格,与旧缺省 742m 手感同级）——2026-08-26 低端分段后第 2 档变 300m,
   缺省随之挪档；战略缺省随之 35.5→66.4km（战略低端一档≈ΔR1,粗一档无碍）。 */
export const brushSizeSig = signal(4);
export const brushEraseSig = signal(false);
/** 雕刻态的「擦回原样」：压过抬升 / 下切（读它走 heightWiping）。换到抬升或下切（E、按钮）就收 */
export const heightWipeSig = signal(false);
effect(() => { void brushEraseSig.value; heightWipeSig.value = false; });
/** 正在用的是不是「擦回原样」：高程页的雕刻态才有（造山 / 造盆地的橡皮擦的是目标） */
export const heightWiping = (): boolean => heightWipeSig.value && editSubSig.value === "terrain" && terrainAxisSig.value === "height"
  && upliftModeOf(upliftModeSig.value, worldSig.value?.meta) === "sculpt";
export const brushSmoothSig = signal(2);                      // 涂域边界平滑（Chaikin 轮数 0–3；笔刷框调）
/** 「⏳ 新对象时间段」（编辑左栏）：勾选后新画的地点/连线/布景/地形涂改带 since/until（对齐旧 eraNew） */
export const eraNewSig = signal<{ on: boolean; since: number | null; until: number | null }>({ on: false, since: null, until: null });
/** 「⏳」的起取时间轴现在的时刻，止不动 */
export function eraSinceNow(): void {
  stopPlay();   // 播放中先停在整分上，取到的才是看得见的那一刻
  eraNewSig.value = { ...eraNewSig.peek(), since: yearSig.peek() };
}
export const paintTerrainSig = signal<string>("water");       // 地形涂改：当前笔刷复合串（"地貌"/"地貌/生态"；两轴）
export type TerrainAxis = "lf" | "eco" | "height" | "clim";
export const terrainAxisSig = signal<TerrainAxis>("lf");   // 地形子工具四页：地貌 / 生态(改地面+落真实印章) / 高程起伏 / 气候分区
/** 生效的地形页：气候分区只在战略图，战术图上停在「气候」页时按地貌页处理 */
export const terrainAxisOf = (a: TerrainAxis, tac: boolean): TerrainAxis => a === "clim" && tac ? "lf" : a;
export const climPaintSig = signal<Climate>("temperate");      // 气候笔：当前档
export const heightStepMSig = signal(0);                      // 高程笔幅度 米/笔；0=自动（战术 10/战略 50），生效值走 core/elev.heightStepM
export const upliftPeakMSig = signal(3000);                   // 画抬升（v2 战略图的高程笔）：目标峰高（米）
export const upliftModeSig = signal<"sculpt" | "peak" | "floor">("sculpt");   // v2 战略图高程页三态：雕刻（直接改高低）/ 造山 / 造盆地（涂目标，点应用才长）
/** 高程页这张图上真正生效的一态：不能造山的图恒为雕刻，导入高程建的图没有造盆地 */
export const upliftModeOf = (m: "sculpt" | "peak" | "floor", meta: Meta | undefined): "sculpt" | "peak" | "floor" =>
  !aimOn(meta) ? "sculpt" : m === "floor" && !upliftOn(meta) ? "peak" : m;
/** 导入图上点了造山的「应用」：shell/raise 收下、算完一次写回；raisingSig＝正在算 */
export const raiseReqSig = signal(false), raisingSig = signal(false);
export const basinFloorMSig = signal(300);                    // 画盆地：目标盆底（米，可为负）
export const noteMarkSig = signal<NoteMark | "">("");           // 标注：落点预选的战场记号（""＝只有文字；只在战术图用）
export const addTypeSig = signal<string>("city");             // 地点：落点预选类型（柱B——同布景选印章之例；缺省城市=旧行为；"event"＝事件点）
export const decorKindSig = signal<string>("tree");           // 布景：当前印章种类
export const decorSizeSig = signal(1);                        // 布景印章尺寸（0.5–2.5）
/* 布景橡皮半径档 1–12（屏幕 px：6+5×档，v0.14 decorEraseAt 原式）。⚠ 与 brushSizeSig 分家（2026-08-12）：
   笔刷档位改成 1–32 的物理尺度后，再共用一个数就会把「第 30 档」串成 156px 的巨型橡皮；
   分开之后布景橡皮的取值域与手感逐位不变。 */
export const decorEraseSig = signal(3);
/** 布景橡皮半径（CSS px）：扫除判据与帧里的半径环同读这一份 */
export const decorEraseRadiusPx = (): number => 6 + 5 * decorEraseSig.value;
export const routePtsSig = signal<RoutePoint[]>([]);
export const routeResSig = signal<ComputedRoute | null>(null);
export const routeBusySig = signal(false);
/** 面板上的路线是拨年或改图之前算的，新的还没到（shell/orchestrate.wireRoute 独写） */
export const routeStaleSig = signal(false);
/* —— 作战线（战役事件点 ops[] 与战术图上独立的 world.ops；evId＝null 指后者）：绘制态 + 选中态 —— */
export const opDrawSig = signal<{ evId: string | null; kind: Op["kind"] } | null>(null);   // 画线态：地图上按住拖一笔成线
type OpSel = { evId: string | null; i: number } | null;
export const opSelSig = signal<OpSel>(null);           // 选中的作战线（悬浮框编辑）

/** 切换模式：清空分析拾取点与连线起点（外壳据 modeSig 切换点击语义与光标） */
export function setMode(m: ShellMode): void {
  if (modeSig.peek() === m) return;
  batch(() => {
    modeSig.value = m;
    routePtsSig.value = [];
    routeResSig.value = null;
    linkFromSig.value = null;
    cancelOpDraw(); clearOpSel();   // 离开编辑=退出画线/选中态
  });
}

/* —— 作战线编辑（对齐旧 startOpDraw/selectOp/clearOpSel/opEdit）——
   选中一条线时同时把其事件设为选中（selSig），线在非当年也随之可见（overlay 的 selId）；
   一次选中期间的多次改动合并为一步撤销（opDirty），与拖动同为 pushHistoryOnce + mutateWorldLive。 */
let opDirty = false;
/** 进入画线态（事件点表单「画攻势线 / 画防线」与「军」面板「线」一节的按钮触发）：清掉当前选中 */
export function startOpDraw(evId: string | null, kind: Op["kind"]): void {
  clearOpSel();
  opDrawSig.value = { evId, kind };
}
export function cancelOpDraw(): void {
  if (opDrawSig.peek()) opDrawSig.value = null;
}
/** 选中一条作战线：开悬浮框，挂在事件点上的连事件一起选中（线跨年可见），独立的线清掉别的选中 */
export function selectOp(evId: string | null, i: number): void {
  batch(() => {
    opDrawSig.value = null;
    opSelSig.value = { evId, i };
    selSig.value = evId != null ? { kind: "node", id: evId } : null;
  });
  opDirty = false;
}
export function clearOpSel(): void {
  if (opSelSig.peek()) opSelSig.value = null;
  opDirty = false;
}
/* 作战线与别的对象同一时刻只选中一个：selSig 换了对象而选中的线没跟着换（selectOp 两样一起写）＝线的选中作废。
   漏了＝Delete 与悬浮框还指着那条线，删掉的不是刚选的 */
let lastSel: Sel = null, lastOpSel = opSelSig.peek();
effect(() => {
  const s = selSig.value, o = opSelSig.value;
  if (s && o && s !== lastSel && o === lastOpSel) clearOpSel();
  lastSel = s; lastOpSel = opSelSig.peek();
});
/** 编辑选中线的一个字段：首次改动记一步撤销，随后同一选中期间的改动实时广播但不再入栈 */
export function opEdit(fn: (op: Op, w: World) => void): void {
  const sel = opSelSig.peek();
  if (!sel || !worldSig.peek()) return;
  if (!opDirty) { pushHistoryOnce(); opDirty = true; }
  mutateWorldLive(w => {
    const op = (opsOf(w, sel.evId) || [])[sel.i];
    if (op) fn(op, w);
  });
}
