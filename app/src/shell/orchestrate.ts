/* 编排 effect（自 boot.ts 原样抽出，行为不变；独立成模块以便 node 集成测试——boot 因挂载
   mount.tsx 进不了 node:test）：世界/年份/地形版本/选中/编辑改动 → 依序【同步 ctx.meta →
   按需重建网格 → 部队可达性预算】。合为一个 effect 是有意为之——多信号赋值段已 batch()，
   而 batch 冲刷按「后通知者先跑」，拆开的兄弟 effect 之间没有可依赖的次序；meta 同步
   （mutateWorld 原地改不换 meta 对象，世界整体更换时须重挂引用）、重建、legs 的先后
   只能靠 effect 内部语句顺序保证。orchestrate.test.ts 以 fake 渲染器计数锁
   「开图批末恰好重建一次」（builtFor 键 + batch 冲刷共同保证）。 */
import { batch, effect } from "@preact/signals-core";
import { worldSig, yearSig, selSig, hoverSig, editVerSig, gridVerSig, isTacSig, unitLegsSig, setWorldState,
  modeSig, armSig, draftSig, routePtsSig, routeResSig, routeBusySig, routeStaleSig, cellsVerSig } from "../app/state.ts";
import { pace } from "./pace.ts";
import { singleFlight } from "./singleflight.ts";
import { marchStamped, type Leg } from "../core/units.ts";
import { shoalCells, type ComputedRoute } from "../core/route.ts";
import { bedDepth } from "../core/elev.ts";
import type { Unit, World } from "../core/types.ts";
import type { ShellCtx } from "./ctx.ts";
import type { Host } from "./host.ts";

/** 寻路类的重算（腿账、行军面板）多久归并一次。播放时放稀：随年变的只有带时段的道路、地点与地形，又与视域同一个 Worker */
const ROUTE_MS = 80, ROUTE_PLAY_MS = 1000;

/** 开图落地（library.setWorld 与 orchestrate.test.ts 共用——测试若只镜像抄序，library 端丢 batch 测不出）：
    meta/mapId 就位、builtFor 置空＝强制按新档重建（同 id 重开时键可能相同而内容已变），单批落信号——
    批内编排 effect 冲刷时即按【最终】世界+年份重建一次；旧「先设年份、effect 拿旧世界白建全平原」的
    时序病根由 batch 杜绝。视角落地/兜底 rebuildIfNeeded 留在调用方（次序与旧行为一致）。 */
export function landWorld(ctx: ShellCtx, w: World, id: string | null, year: number | null | undefined): void {
  ctx.meta = w.meta || {};
  ctx.mapId = id;
  ctx.builtFor = null;
  batch(() => {
    selSig.value = null; hoverSig.value = null;
    if (year != null) yearSig.value = year;
    setWorldState(w, id);   // worldSig 赋值 + 年份按世界范围钳制
  });
}

/** 一支部队的行程账。两种口径在发单这里挑（meta.marchVer），读端按每一段带不带 pace 分 */
export const askLegs = (ctx: ShellCtx, u: Unit): Promise<Leg[] | null> => marchStamped(ctx.meta) ? ctx.routeClient.march(u) : ctx.routeClient.legs(u);

/** 接线编排 effect；返回解除函数（生产不解除，供测试隔离用例） */
export function wireOrchestration(ctx: ShellCtx, host: Pick<Host, "rebuildIfNeeded">): () => void {
  /* 腿账下 Worker（2026-08 审查批）：unitLegs 原先在这个 effect 里**同步**跑 A*——尺度定形放开
     140km 战场（196 万格）后，选中多腿部队＝主线程冻数秒，且 editVer 依赖使**拖航点每个 move
     都重算全部腿**＝拖不动（routeClient.legs 的 Worker 通道当时已建成、无人调用）。
     并发形制：ROUTE_MS 防抖归并连发（拖拽 move 间隔 8~33ms）＋单飞行闸（shell/singleflight，与侵蚀 / 视域
     同一份）＋seq 令牌丢过期/丢换选后到货的结果。网格与官道格的新鲜性由信道次序担保：rebuild 与
     编辑后（boot 的 editVer effect）的 setContext 惰性推送恰在下一个 legs 请求前冲刷。
     ⚠ 无部队时**同步清空**（选中态一变立即撤旧账,不等防抖）；⚠ 已知代价：分帧出图不等腿账,
     出图帧里选中部队的超速⚠标记用的是最近一次算好的那份。 */
  let legsSeq = 0;
  const legsFlight = singleFlight((u: Unit) => {
    const my = ++legsSeq, uid = u.id;
    return askLegs(ctx, u).then(legs => {
      const cur = selSig.peek();
      if (legs && legsSeq === my && cur && cur.kind === "unit" && cur.id === uid)
        unitLegsSig.value = new Map([[uid, legs]]);
    }, e => console.warn("腿账计算失败（保持上一份读数）：", e));   // 拒绝也要落定——闸自会放闸并补发
  }, () => fireLegs());
  function fireLegs(): void {
    const w = worldSig.peek(), sel = selSig.peek();
    const u = (w && ctx.grid && isTacSig.peek() && sel && sel.kind === "unit") ? (w.units || []).find(x => x.id === sel.id) : null;
    if (u) legsFlight.fire(u);                          // 效应体已同步清过 sig；这里只管「还有没有活」
  }
  const due = pace(() => fireLegs(), ROUTE_MS, ROUTE_PLAY_MS);
  const dispose = effect(() => {
    const w = worldSig.value;
    if (w) ctx.meta = w.meta || {};
    yearSig.value; gridVerSig.value;
    host.rebuildIfNeeded();
    /* 战术图·可达性预算：为【选中部队】算行军 legs 填 unitLegsSig（对齐旧 renderUnitInfo：只算当前查看的部队）；
       必须在重建之后（ctx.grid 新鲜）。缓存**只保留当前选中部队**（换成 new Map，不累积）——否则换年/涂改地形后，
       之前选中过的部队仍以旧地形的 legs 画超速⚠/可达性表（审计：非选中部队陈旧、换年不重算、replaceCurrent 不清缓存）。
       ⚠ isTacSig 这道门不是遗漏：战略图（2026-07-31 起也可摆部队）的航点时刻是**年**，而 unitLegs 的
       days 是日数——年差直接当日数比，会把「一年行军千里」判成超速。战略图的速度只作记账（同士气之规）。 */
    const sel = selSig.value;
    editVerSig.value;                                       // 依赖：编辑改动（拖航点重算，经防抖归并）
    cellsVerSig.value;                                      // 依赖：类型网格换代——笔刷节流的重建不涨 gridVerSig，不订它账就停在旧网格上
    const u = (w && ctx.grid && isTacSig.peek() && sel && sel.kind === "unit") ? (w.units || []).find(x => x.id === sel.id) : null;
    if (!u) {
      due.cancel(); legsSeq++; legsFlight.clearDirty();   // 令牌作废＝换选/清选后到货的旧结果不落 sig，也不为它补发
      if (unitLegsSig.peek().size) unitLegsSig.value = new Map();
      return;
    }
    due.poke();
  });
  return () => { due.cancel(); legsSeq++; dispose(); };
}

/** 行军计算：换点、换移动方式、改吃水当场发单；拨年、改图、类型网格换代归并后重算——计时器落地时寻路上下文已经换成新的，直接在 effect 里发会按旧道路算。
    重算期间旧结果留在面板上标着（routeStaleSig）。返回解除函数 */
export function wireRoute(ctx: ShellCtx): () => void {
  let ticket = 0, changes = 0;   // ticket：换了点、换了移动方式、清空就加一，在飞的单对不上即丢，否则旧路线会写回；changes：世界变过几次
  const live = (): boolean => modeSig.peek() === "route" && routePtsSig.peek().length === 2;
  const again = (): void => { if (live()) flight.fire(); };
  const flight = singleFlight(() => {
    const my = ticket, at = changes, [A, B] = routePtsSig.peek(), arm = armSig.peek(), c = ctx.routeClient;
    const land = (res: ComputedRoute | null): void => {
      if (my !== ticket) return;
      batch(() => { routeResSig.value = res; routeBusySig.value = false; routeStaleSig.value = at !== changes; });
    };
    const draft = arm === "water" ? draftSig.peek() : 0, g = ctx.grid;
    const shoal = draft > 0 && g ? shoalCells(g, bedDepth(ctx.meta, worldSig.peek()?.heightOverrides, g, yearSig.peek()), draft) : null;
    const ask: Promise<ComputedRoute | null> = marchStamped(ctx.meta) ? c.marchRoute(A, B, arm, shoal) : c.route(A, B, arm, shoal);
    return ask.then(land, e => {   // 拒绝也要放闸——busy 卡 true＝面板永远「计算中…」
      if (my === ticket) console.warn("行军计算失败：", e);
      land(null);
    });
  }, again);
  const due = pace(again, ROUTE_MS, ROUTE_PLAY_MS);
  const offAsk = effect(() => {
    const ok = modeSig.value === "route" && routePtsSig.value.length === 2;
    armSig.value; draftSig.value;
    ticket++;
    batch(() => { routeBusySig.value = ok; routeStaleSig.value = false; if (!ok) routeResSig.value = null; });
    if (ok) flight.fire(); else { due.cancel(); flight.clearDirty(); }
  });
  const offWorld = effect(() => {
    yearSig.value; editVerSig.value; cellsVerSig.value;
    changes++;
    if (live()) { if (routeResSig.peek()) routeStaleSig.value = true; due.poke(); }
  });
  return () => { offAsk(); offWorld(); due.cancel(); ticket++; };
}
