/* 寻路客户端（主线程侧）：Worker 可用→异步计算；建不出 Worker（file:// 等）→
   同步回退跑同一协议函数。ctx 始终同镜像到回退态——Worker 中途挂掉也能续算。
   Worker 经 `?worker&inline` 内联进主包（Vite）——单文件产物自包含、无外部 worker 文件。 */
import RouteWorker from "./routeWorker.ts?worker&inline";
import { createLane } from "./lane.ts";
import { handleRouteMsg, type MesoReply, type UpliftReply, type RouteCtx, type RouteReply, type RouteRequest, type SightReq, type SightRes, type VisReq, type VisRes } from "./routeProto.ts";
import type { ComputedRoute, MarchRoute, RoutePoint } from "../core/route.ts";
import type { Leg, MarchLeg } from "../core/units.ts";
import type { Grid } from "../core/grid.ts";
import type { CoarseCarve, ErodeInput } from "../core/erode.ts";
import type { ElevField, FieldGeom } from "../core/elev.ts";
import { mesoKey, type Gen2Sg, type UpliftCells } from "../core/gen2.ts";
import type { RaiseArea, RaiseIn } from "../core/raise.ts";
import type { ViewField } from "../core/viewshed.ts";
import type { PeakTable } from "../core/spots.ts";
import type { Arm, Edge, Meta, TerrainSnap, Unit, World } from "../core/types.ts";

export interface RouteContext { meta: Meta | undefined; grid: Grid; roads: Set<string>; world: World; yearNow: number }

export interface RouteClient {
  readonly usingWorker: boolean;
  setContext(ctx: RouteContext): void;
  /** shoal＝吃水过不去的格（core/route.shoalCells）；不给＝不设限 */
  route(A: RoutePoint, B: RoutePoint, arm: Arm, shoal?: Uint8Array | null): Promise<ComputedRoute | null>;
  legs(unit: Unit): Promise<Leg[] | null>;
  /** 按折合里程算的行军与行程账（盖了 meta.marchVer 的图用这两样）；车道、上下文与收场同 route / legs */
  marchRoute(A: RoutePoint, B: RoutePoint, arm: Arm, shoal?: Uint8Array | null): Promise<MarchRoute | null>;
  /** @param ver 照这个版本章算；不写＝照图上的 */
  march(unit: Unit, ver?: number): Promise<MarchLeg[] | null>;
  /** 侵蚀重铸（自带输入不依赖 setContext；Worker 挂掉时返 null——调用方保持粗格） */
  erode(input: ErodeInput): Promise<ElevField | null>;
  /** 精修档（第三车道，懒建）：几十秒的精修单不许挤占工作档侵蚀车道。车道崩了这一单返 null，下一单懒建新的。
      ⚠ 建不出 Worker 一律返 null **绝不同步回退**——30s 的同步演算＝冻死主线程，宁可不精修 */
  erodeUltra(input: ErodeInput): Promise<ElevField | null>;
  /** 撤掉在飞的精修单：terminate 车道、单以 null 收场（新编辑来了，几十秒的单跑完也只会被令牌作废）；
      无单在飞不动车道。下一单懒建新车道。 */
  cancelUltra(): void;
  /** 分块精修的车道数（按 CPU 核数定，懒建；host 按它决定同时在飞几块） */
  readonly tileLanes: number;
  /** 粗级切割量（分块精修各块共用，走分块车道）。建不出 Worker 返 null，绝不同步回退——同 erodeUltra */
  erodeCarve(input: ErodeInput): Promise<CoarseCarve | null>;
  /** 一块的窗口侵蚀（挑在飞单最少的分块车道）。同上不回退；新编辑来了也不撤——结果按内容寻址，算完照样有用 */
  erodeTile(input: ErodeInput): Promise<ElevField | null>;
  /** 撤掉在飞的工作档侵蚀单：同 cancelUltra——新编辑来了，上一笔的单算完只会被令牌作废，还挡着新单排队（收笔后多等 1～4 s）；
      被撤的结果不进场缓存（撤销回那一步要重算，用户拍板接受）。崩溃判死与主动撤单分开：撤单后下一单懒建新车道，判死后退回主 worker。 */
  cancelErode(): void;
  /** v2 图的中尺度稳态（独立车道，懒建）：整幅要 6–30 s，只依赖生成参数与几何——编辑不撤它；sg＝缓存的解（给了就只派生）。
      建不出 Worker 或车道崩了返 null，绝不同步回退（同 erodeUltra）；崩了的车道下一单懒建新的，建不出的要等 cancelMeso 才再试 */
  meso(meta: Meta, geom: FieldGeom, sg: Gen2Sg | null): Promise<MesoReply | null>;
  /** 撤掉在飞的中尺度单（换了生成参数或几何，旧单算完也用不上当前图）：以 null 收场，下一单懒建新车道；无单在飞不动车道。
      也是复位口：清掉「建不出」的记号，下一单再试着建一次车道 */
  cancelMeso(): void;
  /** 中尺度车道手里留着这把 mesoKey 的 Sg（上一单就是这张图、车道没被撤）：画抬升单这时不必带 sg */
  mesoHolds(key: string): boolean;
  /** 在 Sg 上解画抬升（同一车道；车道按 mesoKey 留着求解图，每笔只跑标定链）。sg＝车道没留着时由调用方从缓存取来；
      都没有时车道现算 Sg（同一份解，只是慢）。建不出 Worker 或车道崩了返 null，绝不同步回退 */
  uplift(meta: Meta, geom: FieldGeom, cells: UpliftCells, sg: Gen2Sg | null): Promise<UpliftReply | null>;
  /** 视线判定与标高点共用的规则场：同 setContext 惰性推送（下一单之前才克隆）；与上一份同一组数组＝不重推 */
  setViewField(field: ViewField): void;
  /** 一批观察者的视线掩膜（寻路车道）；Worker 挂掉时返 null——调用方保持上一份 */
  viewshed(obs: VisReq[]): Promise<VisRes[] | null>;
  /** 观察者 × 飞行目标的点对点视线（同车道、同一份规则场）；Worker 挂掉时返 null */
  sight(reqs: SightReq[]): Promise<SightRes[] | null>;
  /** 已推规则场的标高点峰表（同车道）；Worker 挂掉时返 null */
  peaks(): Promise<PeakTable | null>;
  /** 按战场模板生成地形底稿与河（建图时一次；另起一条用完即收的车道，60 km 的图一两秒、140 km 十秒上下）。
      建不出 Worker 就同步算——只在建图那一刻跑；车道崩了或 meta 不是模板图返 null */
  template(meta: Meta, geom: FieldGeom): Promise<{ snap: TerrainSnap; edges: Edge[] } | null>;
  /** 导入图上的造山（core/raise）：点「应用」一次，同样走用完即收的车道；算不出返 null */
  raise(inp: RaiseIn): Promise<{ dz: Float32Array; areas: RaiseArea[] } | null>;
  dispose(): void;
}

/** 车道没了（null）与答非所问的回执都当没有 */
const as = <T extends RouteReply["t"]>(r: RouteReply | null, t: T): Extract<RouteReply, { t: T }> | null => (r && r.t === t ? r as Extract<RouteReply, { t: T }> : null);

export function createRouteClient(): RouteClient {
  const spawn = (): Worker => new RouteWorker();   // 几条车道同一份内联 bundle，各自实例化＝零体积成本
  /* 主车道：崩了就不再建，之后的单同步算 */
  const main = createLane(spawn, true);
  /* 侵蚀车道：与寻路、腿账分开排队——收笔后 hover 查路不用等侵蚀，侵蚀也不用等腿账；侵蚀单自带全部输入，不吃 setContext。
     崩了就不再建，退回主车道 */
  const ero = createLane(spawn, true);
  /* 精修车道（用到才建）：一单几十秒，与侵蚀车道分开＝精修期间新笔的工作档侵蚀不排队 */
  const ultra = createLane(spawn, false);
  /* 中尺度车道（用到才建）：几十秒的单不挤侵蚀与精修车道，编辑时也不撤 */
  const mes = createLane(spawn, false);
  let held: { w: Worker; key: string } | null = null;   // 中尺度车道哪条 Worker 留着哪把 mesoKey 的 Sg（单落地才记；换了 Worker 就不算）
  /* 分块精修车道（用到才建）：首次开图要算一百多块、每块半秒到一秒，两条并行把等待减半；核少的机器只开一条，免得挤占交互 */
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 0 : 0;
  const tl = Array.from({ length: hc >= 6 ? 2 : 1 }, () => createLane(spawn, false));
  const askTile = (msg: RouteRequest & { id: number }): Promise<RouteReply | null> => tl.reduce((a, b) => (b.busy < a.busy ? b : a)).ask(msg);
  let seq = 0;
  const fallback: RouteCtx = {};
  main.ensure();
  ero.ensure();   // 主车道与侵蚀车道开局就建（常驻）；侵蚀车道撤单后由下一单懒建
  /** 发给中尺度车道的一单（两种单同一条车道）；落地即记下车道留着谁的 Sg */
  const askMeso = async <T extends "meso" | "uplift">(msg: RouteRequest & { id: number; t: T; meta: Meta; geom: FieldGeom; sg: Gen2Sg | null }): Promise<Extract<RouteReply, { t: T }> | null> => {
    const to = mes.ensure(), { meta, geom, sg } = msg;
    const r = as(await mes.ask(msg, sg ? [sg.h.buffer, sg.rcv.buffer] : []), msg.t);
    if (r && to && mes.w === to) held = { w: to, key: mesoKey(meta, geom) };
    return r;
  };

  /* 上下文惰性推送（2026-08-13 规模引擎批）：rebuild 每笔都 setContext,而 postMessage 要
     结构化克隆整个 grid.cells——196 万格字符串数组一次克隆上百 ms,连笔＝每 move 白扔一次。
     故 setContext 只同步镜像到回退态（存引用,零克隆）并**记下待送件**,真正 postMessage 推迟到
     下一个寻路或行程账请求之前（flushCtx）——查询永远先于自己看到最新上下文（同信道保序），
     没有查询的连笔一次都不用克隆。视域、标高点这些单只读规则场，不为它们送上下文：
     规则场每笔落定的图上标高点每个 move 要一单，跟着送＝每个 move 克隆一遍。
     世界只送 Worker 读的那一点（路线报告读地点）：整个世界带着全部涂改，几十万条时克隆一次几十毫秒。
     网格是不可变实例：与 Worker 手里那份同一实例就不随 ctx 再送（1400² 一次序列化主线程约 65 ms）。 */
  let ctxMsg: (RouteRequest & { t: "ctx" }) | null = null, vfMsg: RouteRequest | null = null, vfCur: ViewField | null = null;
  let sentGrid: Grid | undefined;
  const flushCtx = (w: Worker, t: RouteRequest["t"]) => {
    if (ctxMsg && (t === "route" || t === "legs" || t === "marchRoute" || t === "march")) {
      const { grid, ...rest } = ctxMsg;
      w.postMessage(grid === sentGrid ? rest : ctxMsg);
      sentGrid = grid; ctxMsg = null;
    }
    if (vfMsg && (t === "viewshed" || t === "sight" || t === "peaks")) { w.postMessage(vfMsg); vfMsg = null; }
  };
  function ask(msg: RouteRequest & { id: number }): Promise<RouteReply | null> {
    if (main.w) { flushCtx(main.w, msg.t); return main.ask(msg); }
    return Promise.resolve(handleRouteMsg(fallback, msg));
  }

  /** 另起一条车道只跑这一单，用完即收；建不出 Worker 就同步算 */
  const once = async (msg: RouteRequest & { id: number }): Promise<RouteReply | null> => {
    const lane = createLane(spawn, true);
    if (lane.ensure()) { const r = await lane.ask(msg); lane.kill(); return r; }
    try { return handleRouteMsg({}, msg); } catch { return null; }
  };

  return {
    get usingWorker() { return !!main.w; },
    setContext(ctx) {
      const msg = { t: "ctx" as const, meta: ctx.meta, grid: ctx.grid, roads: ctx.roads, world: { nodes: ctx.world.nodes }, yearNow: ctx.yearNow };
      handleRouteMsg(fallback, msg);          // 镜像到回退态（引用赋值,便宜;Worker 侧见 flushCtx）
      if (main.w) ctxMsg = msg;
    },
    async route(A, B, arm, shoal) {
      return as(await ask({ t: "route", id: ++seq, A, B, arm, shoal }), "route")?.res ?? null;
    },
    async legs(unit) {
      return as(await ask({ t: "legs", id: ++seq, unit }), "legs")?.legs ?? null;
    },
    async marchRoute(A, B, arm, shoal) {
      return as(await ask({ t: "marchRoute", id: ++seq, A, B, arm, shoal }), "marchRoute")?.res ?? null;
    },
    async march(unit, ver) {
      return as(await ask({ t: "march", id: ++seq, unit, ver }), "march")?.legs ?? null;
    },
    setViewField(field) {
      if (vfCur && vfCur.data === field.data && vfCur.wsurf === field.wsurf && vfCur.unitM === field.unitM
        && vfCur.kmx === field.kmx && vfCur.kmy === field.kmy && vfCur.curvKm === field.curvKm) return;   // 视域与标高点两路各推一次同一份场＝白克隆几兆
      vfCur = field;
      const msg: RouteRequest = { t: "vfield", field };
      handleRouteMsg(fallback, msg);
      if (main.w) vfMsg = msg;
    },
    async viewshed(obs) {
      return as(await ask({ t: "viewshed", id: ++seq, obs }), "viewshed")?.res ?? null;
    },
    async sight(reqs) {
      return as(await ask({ t: "sight", id: ++seq, reqs }), "sight")?.res ?? null;
    },
    async peaks() {
      return as(await ask({ t: "peaks", id: ++seq }), "peaks")?.res ?? null;
    },
    async template(meta, geom) {
      const t = as(await once({ t: "tpl", id: ++seq, meta, geom }), "tpl");
      return t && t.snap ? { snap: t.snap, edges: t.edges } : null;
    },
    async raise(inp) {
      const r = as(await once({ t: "raise", id: ++seq, inp }), "raise");
      return r && { dz: r.dz, areas: r.areas };
    },
    /* 优先走侵蚀车道；它崩了退回主车道或同步算 */
    async erode(input) {
      const msg = { t: "erode" as const, id: ++seq, ...input };
      return as(await (ero.ensure() ? ero.ask(msg) : ask(msg)), "erode")?.f ?? null;
    },
    async erodeUltra(input) {
      return as(await ultra.ask({ t: "erode", id: ++seq, ...input }), "erode")?.f ?? null;
    },
    tileLanes: tl.length,
    async erodeCarve(input) {
      return as(await askTile({ t: "carve", id: ++seq, ...input }), "carve")?.carve ?? null;
    },
    async erodeTile(input) {
      return as(await askTile({ t: "erode", id: ++seq, ...input }), "erode")?.f ?? null;
    },
    cancelUltra() { if (ultra.busy) ultra.kill(); },
    meso: (meta, geom, sg) => askMeso({ t: "meso", id: ++seq, meta, geom, sg }),
    mesoHolds: key => !!key && !!held && held.w === mes.w && held.key === key,
    uplift: (meta, geom, cells, sg) => askMeso({ t: "uplift", id: ++seq, meta, geom, sg, cells }),
    cancelMeso() {
      if (mes.busy) mes.kill();   // 无单在飞不动车道：它留着的 Sg 下一单还用得上
      mes.revive();
    },
    cancelErode() { if (ero.busy) ero.kill(); },
    dispose() { for (const L of [main, ero, ultra, mes, ...tl]) L.kill(); }
  };
}
