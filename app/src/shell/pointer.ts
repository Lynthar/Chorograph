/* 指针/键盘/滚轮交互：
   浏览左拖/中键/Space+左拖=平移；编辑·选择空白拖=框选（Shift=强制框选）；
   按住地点/布景/部队=拖移；连线可点点或拖拽成线；其余工具空白按下只作点击。
   模块内闭持全部拖拽/笔迹瞬态；frame 经 PointerView 只读画线笔迹/框选/光标位。 */
import { effect } from "@preact/signals-core";
import { unproject, zoomAtView, panByView, viewCosK, type ViewState } from "../core/projection.ts";
import { frameRectsPx, inFrame, mapFrame } from "../core/frame.ts";
import { nodeTitle, ALL_KINDS, CERTAINTY, EDGE_STYLE, EVENT_TYPES, NODE_STYLE, UNIT_STATUS, DECOR_BASE, ECO, OP_KIND, canonComposite, parseComposite, terrainProps } from "../core/constants.ts";
import { paintStep } from "../core/territory.ts";
import { climateAt, zoneIndex, zoneStep } from "../core/climzone.ts";
import { BRUSH_NOTCHES, brushRadiusCells, brushDabStepDeg, interpolatePath } from "../core/brush.ts";
import { activeAt, adjacentPhaseT, ownerAt, phasesIn } from "../core/time.ts";
import { calOf, fmtWhen } from "../core/calendar.ts";
import { waterAt } from "../core/waters.ts";
import { bedDepth, elevUnitM, elevSmooth, heightStepM, hovCover } from "../core/elev.ts";
import { isGen2 } from "../core/gen2.ts";
import { distKm, geoLon } from "../core/geo.ts";
import { esc, fmtKm, tget } from "../core/util.ts";
import { edgeLenKm, polylineKm, simplifyLine } from "../core/geometry.ts";
import { pickEdge, pickNode, pickOp, nodesInBox, layerOn } from "../render/overlay.ts";
import { FACE_HANDLE_PX, pickFacingHandle, pickRangeHandle, unitsInBox, type RingHit } from "../render/units.ts";
import { pickUnit, unitSelSet, type UnitHit } from "../render/unitlayout.ts";
import { bearingDeg, isCmd, unitForce, unitMoraleAt, unitOrg, unitPos, unitsForce, unitStateAt, unitOrgAt, unitFactionAt } from "../core/units.ts";
import { pickDecor, decorIdsInRadius, decorsInBox, ecoForeignIdsInDisc } from "../render/decor.ts";
import { worldSig, yearSig, selSig, hoverSig, layersSig, selNode, selEdge, selUnit, selMembers,
  modeSig, editSubSig, linkTypeSig, linkFromSig, linkFreeNow, noteMarkSig, isTacSig, setRailTool, pickEditSub, showToast,
  inspEditSig, settingsSig, closeSettings, loadStageSig, helpOpenSig, calOverlaySig, geoImportSig, prefsOpenSig, importOpenSig, demImportSig, closeDemImport, saveConflictSig, togglePlay, stopPlay,
  opDrawSig, opSelSig, selectOp, clearOpSel, cancelOpDraw, routePtsSig,
  addTypeSig, paintFactionSig, paintLayerSig, paintTerrainSig, terrainAxisSig, terrainAxisOf, climPaintSig, decorKindSig, decorSizeSig,
  brushSizeSig, brushEraseSig, decorEraseSig, decorEraseRadiusPx, eraNewSig, heightStepMSig, heightWiping, upliftPeakMSig, upliftModeSig, upliftModeOf, basinFloorMSig,
  mutateWorld, mutateWorldLive, pushHistoryOnce, beginStroke, endStroke, cancelStep, undoWorld, redoWorld,
  deleteNodeAt, deleteUnitAt, deleteEdgeIdx, deleteDecorAt, deleteSelOp, rangeSig,
  type EditSub, type Sel, watersSig }
  from "../app/state.ts";
import { addNode, addEdge, addEvent, addFreeEdge, addLabel, addOp, addDecor, addAsset, applyEra, eraSpan, hideDecor, opsOf, removeNode,
  removeDecor, removeUnit, setUnitWaypoint, setUnitRing, setUnitFacing, setNodeRangeKm, setNodeVision, moveNode, moveDecor, dataLon, paintTerrainPath, paintHeightPath, wipeHeightPath, paintUpliftPath, paintClimatePath, type TerrainStroke }
  from "../app/editops.ts";
import { poolGet } from "../app/stamps.ts";
import { paintDims, maskFromLayer, brushMask, runsFromMask, ensurePaintLayer, type PaintMask } from "../app/paint.ts";
import { paintCellSet } from "../core/territory.ts";
import { $ } from "./dom.ts";
import type { ShellCtx } from "./ctx.ts";
import type { Host } from "./host.ts";
import type { LibraryIO } from "./library.ts";
import type { Decor, Edge, World, WorldNode } from "../core/types.ts";

/** 画的盆的结局在光标读数里的说法（下标同 core/gen2.BasinWaters 的 kind） */
const BASIN_KIND = ["外流湖", "咸湖", "盐滩", "被海灌进"] as const;

/* —— 拖拽/笔迹瞬态（每帧读写，不进 signals）—— */
/** x/y/lon0/lat0＝折算的起点；px/py 与 seen＝上一次移动到的位置与当时的视角；downX/downY＝按下处，click＝还没拖开（这时松手算点击） */
interface PanDrag { x: number; y: number; lon0: number; lat0: number; px: number; py: number; seen: ViewState; downX: number; downY: number; click: boolean }
interface OpStroke { pts: [number, number][]; lastX: number; lastY: number; free?: Edge["type"] }   // free=自由画连线笔迹（收笔入该型 pts 边），否则作战线
interface BoxSel { x0: number; y0: number; x1: number; y1: number; moved: boolean; decorOnly?: boolean }   // decorOnly=布景子工具的框选（只圈布景）
interface PaintStroke { mask: PaintMask; fid: string; idx: number; lastX: number; lastY: number }   // lastX/Y=上一个指针位置（插值锚点，见 strokePath）
interface DecorStroke { erase: boolean; lastX: number; lastY: number }   // lastX/Y=上一次真落章/扫除的位置（按间距节流的锚点）
/* 对象拖动的共同瞬态：x0/y0=按下点（画布 CSS px）、pushed=已越死区并记过一步撤销。
   死区见 ARM_PX / armDrag——点选带手抖不该算一次编辑。 */
interface ObjDrag { x0: number; y0: number; pushed: boolean }
/** 拖着走的对象（一个或框选的一组）：各记起手时的原位，按光标走过的经纬差平移——拿光标处当新位置会让抓着边角的对象先跳一截 */
interface MoveDrag extends ObjDrag { sx: number; sy: number; t: number;
  orig: { id: string; lon0: number; lat0: number }[];        // 地点
  uorig: { id: string; lon0: number; lat0: number }[];       // 部队在起手时刻的位置（拖动改写该时刻航点）
  dorig: { id: string; lon0: number; lat0: number }[];       // 布景
  next?: string }                                            // 按在一摞里选中的那支上：没拖就松手，轮到这一支
type RangeDrag = RingHit & ObjDrag;
/** 拖朝向箭头尖：旋转中心＝部队位置；记号中心、杆起点离它多远、一倍箭头多长（屏幕 px，按下那一刻的）用来把光标距离折成长短倍数 */
type FacingDrag = { id: string; lon: number; lat: number; mx: number; my: number; ext: number; len1: number } & ObjDrag;

/** frame 每帧只读的交互视图（画线预览/框选矩形/笔刷环定位共用） */
export interface PointerView {
  /** 最近一次指针在画布上的位置（CSS px；未动过=null） */
  readonly mxy: [number, number] | null;
  /** 作战线画线笔迹（画线态按住拖动中） */
  readonly opStroke: OpStroke | null;
  /** 框选矩形（拖动中） */
  readonly boxSel: BoxSel | null;
}

export interface PointerDeps {
  /** 「0」快捷键：回世界初始视角（boot 的顶栏「复位」同源） */
  resetView(): void;
  /** 焦点格里有没有还没存的字；不是检查器表单里的格＝undefined（ui/liveform 答） */
  fieldDraft(el: Element): boolean | undefined;
}

export function wireInteractions(ctx: ShellCtx, host: Host, libio: LibraryIO, deps: PointerDeps): PointerView {
  const { canvas } = ctx;
  const { cam, cssSize, cosk, rebuild, setView, dppRange } = host;
  const { hideHome } = libio;
  /** 缩放到光标（滚轮 / 双击 / ＋－）：两头钳在本图的缩放范围内 */
  const zoomAt = (x: number, y: number, f: number): void => {
    const [w, h] = cssSize(), z = dppRange();
    setView(zoomAtView(ctx.view, ctx.meta, w, h, x, y, f, z.max, z.min));
  };

  /* 悬停速览提示（v0.14 #tip）：部队/地点/作战线/连线 hover 出小卡；拖动/绘制时隐藏。
     次序与门同 hitAt（画在最上层者先答）：浮签说的就是点下去选中的那一个。返回出没出卡 */
  const tip = $("tip");
  const updateTip = (x: number, y: number, nd: WorldNode | null): boolean => {
    const world = worldSig.value;
    if (!world) { tip.style.display = "none"; return false; }
    const layers = layersSig.peek(), yearNow = yearSig.peek();
    const inside = onMap(x, y);
    const uh = inside ? unitAt(world, x, y) : null, un = uh && (uh.held || uh.u);
    const oh = inside && !un && !nd ? opAt(world, x, y) : null, op = oh && opsOf(world, oh.evId)![oh.i];
    const ed = inside && !un && !nd && !op ? pickEdge(cam(), ctx.meta, world, yearNow, x, y, layers) : null;
    /* 可靠性后缀（柱B）：确证不出字（缺省无须声明），推断/传说才标——同检查器卡片之规 */
    const certSuf = (v: unknown): string => { const c = tget(CERTAINTY, v); return c ? ` · ${esc(c.名)}` : ""; };
    let html = "";
    if (uh && uh.stack && !uh.held) {   // 悬停在一摞上：报它是谁、几支、合计多少，成员名列出来（图上放不下的名字在这里看）
      const ms = uh.stack.map(q => q.u), body = ms.filter(q => !isCmd(q)), org = body.every(q => unitOrgAt(q, yearNow) === unitOrgAt(body[0], yearNow)) ? unitOrgAt(body[0], yearNow) : "";
      const fid = unitFactionAt(body[0], yearNow), f = fid ? world.factions.find(q => q.id === fid) : null;
      const sum = unitsForce(ms, yearNow);
      html = `<b>${esc(org || "一摞")}</b> ×${body.length}${f ? ` · ${esc(f.名称 || f.id)}` : ""}${sum.men && ` · 兵力 ${esc(sum.men)}`}${sum.gear && ` · ${esc(sum.gear)}`}` +
        `<br>${ms.slice(0, 6).map(q => esc(q.名称 || q.id)).join("、")}${ms.length > 6 ? ` 等 ${ms.length} 支` : ""}<br>点一下选中一支，再点换下一支`;
    } else if (un) {
      const k = tget(ALL_KINDS, un.kind), fid = unitFactionAt(un, yearNow), f = fid ? world.factions.find(q => q.id === fid) : null;
      const st = tget(UNIT_STATUS, unitStateAt(un, yearNow) || "");
      const { men, gear } = unitForce(un, yearNow, true), str = (men && ` · 兵力 ${esc(men)}`) + (gear && ` · ${esc(gear)}`);
      const mo = unitMoraleAt(un, yearNow);
      html = `<b>${esc(un.名称 || un.id)}</b> ${k ? `${esc(k.glyph)} ${esc(k.名)}` : "部队"}` +
        `${f ? ` · ${esc(f.名称 || f.id)}` : ""}${str}${mo != null ? ` · 士气 ${mo}` : ""}${st ? ` · ${esc(st.名)}` : ""}`;
    } else if (nd) {
      const isEv = nd.type === "event";
      const et = tget(EVENT_TYPES, nd.evtype) || EVENT_TYPES.battle;
      const s = tget(NODE_STYLE, nd.type) || NODE_STYLE.city;
      const fid = ownerAt(nd, yearNow);
      const f = fid ? world.factions.find(q => q.id === fid) : null;
      const pop = (!isEv && nd.字段 && nd.字段.人口) ? ` · 人口 ${esc(nd.字段.人口)}` : "";
      html = `<b>${esc(nodeTitle(nd))}</b> ${isEv ? `${esc(et.sym)}${esc(et.名)}` : esc(s.名)}${isEv && nd.year != null ? ` · ${esc(fmtWhen(calOf(ctx.meta.calendar), ctx.meta.mapKind === "tactical", nd.year, true))}` : ""}` +
        `${f ? ` · ${esc(f.名称 || f.id)}` : (isEv ? "" : " · 中立")}${pop}${certSuf(nd.certainty)}${isEv && nd.result ? `<br>${esc(nd.result)}` : ""}`;
    } else if (op) {
      const 名 = (tget(OP_KIND, op.kind) || OP_KIND.attack).名, nm = [op.troop, op.label].filter(Boolean).join(" · "), f = op.side ? world.factions.find(q => q.id === op.side) : null;
      html = `<b>${esc(nm || 名)}</b>${nm ? ` · ${esc(名)}` : ""}${f ? ` · ${esc(f.名称 || f.id)}` : ""}`;
    } else if (ed) {
      const st = tget(EDGE_STYLE, ed.edge.type) || { 名: ed.edge.type };
      const a = world.nodes.find(q => q.id === ed.edge.from), b = world.nodes.find(q => q.id === ed.edge.to);
      const elen = Array.isArray(ed.edge.pts) && ed.edge.pts.length >= 2 ? polylineKm(ctx.meta, ed.edge.pts)
        : (a && b ? edgeLenKm(ctx.meta, a, b, ed.edge.type, (ed.edge.from || "") + (ed.edge.to || "")) : 0);
      html = `<b>${esc(ed.edge.名称 || st.名)}</b> · ${esc(st.名)} ≈${esc(fmtKm(elen))}${certSuf(ed.edge.certainty)}`;
    }
    const wq = html || !inside ? null : waterHit(x, y), q = wq && waterAt(ctx.meta, watersSig.peek()!, wq.lon, wq.lat);
    if (q && !q.sea) html = `<b>${esc(q.name || "湖")}</b>${q.name && " · 湖"} · 水面 ${Math.round(q.level * elevUnitM(ctx.meta))} m`;
    if (html) {
      tip.innerHTML = html;
      tip.style.left = Math.min(x + 14, cssSize()[0] - 200) + "px";
      tip.style.top = (y + 10) + "px";
      tip.style.display = "block";
    } else tip.style.display = "none";
    return !!html;
  };
  canvas.addEventListener("mouseleave", () => {
    /* 光标离开画布：连指针瞬态一起清——只藏浮签时，笔刷环/橡皮筋会停在最后位置继续画，
       hud 的悬停地名也一直挂着，看着像还停在图上。 */
    tip.style.display = "none";
    mxy = null;
    if (hoverSig.peek()) hoverSig.value = null;
  });

  let drag: PanDrag | null = null, moveDrag: MoveDrag | null = null,
    paintStroke: PaintStroke | null = null, opStroke: OpStroke | null = null,
    terrainStroke: { lastX: number; lastY: number; sum: TerrainStroke } | null = null, decorStroke: DecorStroke | null = null,
    boxSel: BoxSel | null = null, rangeDrag: RangeDrag | null = null, facingDrag: FacingDrag | null = null,
    mxy: [number, number] | null = null;
  let spaceHeld = false, linkDrag: { fromId: string; x: number; y: number; moved: boolean } | null = null,
    clickTrack: { x: number; y: number; moved: boolean } | null = null, nudgeT = 0,
    struck: [boolean, boolean] = [false, false],            // 最近两次按下各点中了对象没有（览态双击据此放不放大）
    ecoSprayLast: { x: number; y: number } | null = null,   // 生态笔播撒印章的上次落点（按间距节流，避免每帧堆章）
    ecoSweepLast: { x: number; y: number } | null = null;   // 生态笔异生态扫除的上次位置（O(布景数)/次，不能每个插值点都跑一遍）
  /* 起拖死区门（对象拖动共用）：位移不足 ARM_PX 就返回 false——不记撤销、不改数据，
     这一按下退化为纯点选。越过后 pushed 记忆，本次拖动不再判（否则拖回起点附近会二次入栈）。
     4px 与浏览态「左键位移<4=点击」同一个数；笔刷类（涂域/地形/布景印章）不设死区——
     单击落一笔正是笔刷语义。缺这道门时：点选部队的 1px 手抖会凭空插入一个当日航点。 */
  const ARM_PX = 4;
  const armDrag = (st: ObjDrag, e: PointerEvent): boolean => {
    if (st.pushed) return true;
    if (Math.hypot(e.offsetX - st.x0, e.offsetY - st.y0) < ARM_PX) return false;
    pushHistoryOnce();
    st.pushed = true;
    return true;
  };
  /* 拾取门（点选/悬停/框选与绘制同一套可见性）：图层显隐 + 编辑态全见/浏览态 rank 缩放门——
     关掉的层不再"隐形可选"；部队/布景拾取同规则在各调用点看 units/decor 层。 */
  const pickGate = () => ({ layers: layersSig.peek(), editing: modeSig.peek() === "edit", sel: new Set(selMembers(selSig.peek()).nodeIds) });
  /* 图廓外是纸：点击、悬停、落点在那里一律无效，只认平移。判据与遮罩同一个 core/frame.inFrame */
  const onMap = (x: number, y: number): boolean => {
    const ll = unproject(cam(), x, y);
    return inFrame(mapFrame(ctx.meta), ll[0], ll[1]);
  };
  const decorPickable = () => layersSig.peek().decor !== false;
  const decorStep = (): number => ctx.grid ? ctx.grid.step : 1;   // 印章尺度随格距，与叠加层给 drawDecor 的同一个
  /** 点到的布景：层关着＝点不到 */
  const decorAt = (world: World, x: number, y: number): Decor | null => decorPickable() ? pickDecor(cam(), ctx.meta, world, yearSig.peek(), x, y, decorStep()) : null;
  /* 部队可拾取＝与渲染同一道门（layerOn：开关 × tacOnly）。战略图 2026-07-31 起也画部队，
     故判据不再是「战术图 && 层开」——门在 LAYERS 标记上，改层属性即两边同步。 */
  const unitPickable = () => layerOn(layersSig.peek(), ctx.meta, "units");
  /* 选中的部队集合：与叠加层同一个拼法（摆位随它变） */
  const unitSel = (): ReadonlySet<string> | null => { const sv = selSig.peek(); return unitSelSet(sv && sv.kind === "unit" ? sv.id : null, sv && sv.kind === "multi" ? sv.unitIds : null); };
  /** 点到的作战线；选中的事件点上的线、选中的那条线不在时段里也画着，一并放行 */
  const opAt = (world: World, x: number, y: number): { evId: string | null; i: number } | null => {
    const s = selSig.peek();
    return pickOp(cam(), ctx.meta, world, yearSig.peek(), x, y, layersSig.peek(), s && s.kind === "node" ? s.id : null, opSelSig.peek());
  };
  /* 点到的部队：层关着＝点不到 */
  const unitAt = (world: World, x: number, y: number): UnitHit | null => unitPickable() ? pickUnit(cam(), ctx.meta, world, yearSig.peek(), x, y, unitSel()) : null;
  /** 点到的那片水。湖随时点得中；海铺满半张图，只有「选择」工具、又没选着别的时才点得中——否则点空处清选变成了选海 */
  const waterHit = (x: number, y: number): Extract<Sel, { kind: "water" }> | null => {
    const w = watersSig.peek(), [px, lat] = unproject(cam(), x, y), q = w && layersSig.peek().terrain !== false ? waterAt(ctx.meta, w, dataLon(ctx.meta, px), lat) : null;
    return q && (!q.sea || (modeSig.peek() === "edit" && editSubSig.peek() === "select" && !selSig.peek())) ? { kind: "water", lon: q.lon, lat: q.lat } : null;
  };
  /** 点下去会选中谁：画在最上层的先答（部队 > 地点 > 布景 > 作战线 > 连线 > 水），空处与图廓外＝null。布景只有「选择」工具点得中 */
  const hitAt = (world: World, x: number, y: number): Exclude<Sel, null> | { kind: "op"; evId: string | null; i: number } | null => {
    if (!onMap(x, y)) return null;
    const un = unitAt(world, x, y);   // 点在一摞上＝轮到的那一支
    if (un) return { kind: "unit", id: un.u.id };
    const nd = pickNode(cam(), ctx.meta, world, yearSig.peek(), x, y, pickGate());
    if (nd) return { kind: "node", id: nd.id };
    const dd = modeSig.peek() === "edit" && editSubSig.peek() === "select" ? decorAt(world, x, y) : null;
    if (dd) return { kind: "decor", id: dd.id };
    const op = opAt(world, x, y);
    if (op) return { kind: "op", ...op };
    const ed = pickEdge(cam(), ctx.meta, world, yearSig.peek(), x, y, layersSig.peek());
    return ed ? { kind: "edge", idx: ed.idx } : waterHit(x, y);
  };
  const selectHit = (h: ReturnType<typeof hitAt>): void => {
    if (h && h.kind === "op") selectOp(h.evId, h.i); else { clearOpSel(); selSig.value = h; }
  };
  /* 编辑态按在部队上。光标下是那一支自己的记号＝选中并起拖（框选成员＝整组拖）；只按在一摞的牌面上＝选中轮到的那支、不起拖
     ——牌面不在任何一支的真实位置上，拖它会把部队甩到光标处。返回是否吃掉这一按下 */
  const pressUnit = (world: World, e: PointerEvent): boolean => {
    const hit = unitAt(world, e.offsetX, e.offsetY);
    if (!hit) return false;
    const h = hit.held;
    if (h) startMoveDrag("unit", h.id, e, hit.stack && hit.u !== h ? hit.u.id : undefined);
    else selSig.value = { kind: "unit", id: hit.u.id };
    return true;
  };
  /** 起平移。click＝没拖开就松手算点击 */
  const startPan = (e: PointerEvent, click = false): void => {
    const x = e.clientX, y = e.clientY, seen = { ...ctx.view };
    drag = { x, y, lon0: seen.lon0, lat0: seen.lat0, px: x, py: y, seen, downX: x, downY: y, click };
    canvas.setPointerCapture(e.pointerId);
  };
  /* 圈手柄的门＝与 drawRanges 同一道 layerOn（含 tacOnly）而不是生开关：ranges/vision 都标了
     tacOnly，战略图上整体不画，用生开关就留下一圈看不见却拖得动的热区——按下即静默改写半径。
     按下与悬停两处曾各写一份（同 unitPickable 收口时漏下的那条），此处收口。 */
  const rangeGate = () => ({ fire: layerOn(layersSig.peek(), ctx.meta, "ranges"),
                             vision: layerOn(layersSig.peek(), ctx.meta, "vision") });
  /* 连线起点的唯一处置口：点到空处＝作废；无起点或点回起点自身＝设/保持起点；点到另一地点＝成线
     并收起起点。返回是否成了线（调用点据此决定要不要起拖拽）。
     ⚠ 这套状态机原先在三处各写一份并漂移过：点击-点击那份漏了成线后收起，于是 A→B 连成之后
     提示仍写着「起点：A」、橡皮筋继续从 A 拖着，再点 C 实得 A→C（面板文案写的是「依次点击两地」，
     没有连多条之说）。 */
  const stepLink = (hitId: string | null): boolean => {
    const from = linkFromSig.peek();
    if (!hitId) { linkFromSig.value = null; return false; }
    if (from && from !== hitId) { tryLink(from, hitId); linkFromSig.value = null; return true; }
    linkFromSig.value = hitId;
    return false;
  };
  /* 手画的道路 / 轨道 / 商路：起讫笔落在地点记号上就接到它的坐标上（只对齐、不绑定——挪了地点线不跟）；河流与工事不吸附 */
  const snapNode = (e: PointerEvent, tp: Edge["type"] = linkTypeSig.peek()): [number, number] | null => {
    const w = worldSig.peek();
    if (!w || tp === "river" || tp === "wall" || !onMap(e.offsetX, e.offsetY)) return null;
    const n = pickNode(cam(), ctx.meta, w, yearSig.peek(), e.offsetX, e.offsetY, pickGate());
    return n && n.type !== "label" ? [n.lon, n.lat] : null;
  };
  /* —— 笔画连续（2026-08-19，用户实报「涂域/地形笔刷幅度大或速度快时断成一个个不连续的点」）——
     病根两条，缺一条药都不成：① `pointermove` 只报**当前一点**，两点之间不插值，采样间距一旦超过
     笔刷直径就必然断开；② 每 dab 的开销是全图级的（涂域一次 runsFromMask 全幅扫描、地形一次
     rebuild），主线程越忙浏览器合并掉的 move 越多、采样越稀——于是「笔刷越大、拖得越快、断得越开」。
     故：先用 getCoalescedEvents 取回被合并掉的真实轨迹点，再在相邻点之间按 ≤stepPx 补齐。只做后者，
     主线程卡住那几十毫秒里的真实笔迹会被拉成直线；只做前者，补不回那段根本没产生的采样。
     ⚠ 合并事件只读 clientX/Y：它们未经派发，`offsetX/Y` 是相对 currentTarget 现算的，在合并事件上
     并不可靠（MDN 与 WICG 均有案）。同一元素上 offset 与 client 之差在一帧内是常数，借派发事件那
     一点换算即可，还免掉一次布局。无此 API 的浏览器自动退回纯插值。 */
  const MAX_DABS = 400;   // 单次 move 的落笔上限：60Hz 下已够 600px/帧 的位移，真实手速够不到；纯属护住主线程的兜底
  const strokePath = (e: PointerEvent, lastX: number, lastY: number, stepPx: number): [number, number][] => {
    const dx = e.offsetX - e.clientX, dy = e.offsetY - e.clientY;
    const co = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    const raw: [number, number][] = co.map(q => [q.clientX + dx, q.clientY + dy]);
    raw.push([e.offsetX, e.offsetY]);   // 末点恒取派发事件本身（与合并序列末项同点时 n=0，自然跳过）
    return interpolatePath(raw, lastX, lastY, stepPx, MAX_DABS);
  };
  /** 落点间距（像素）：几何在 core/brush.brushDabStepDeg 一处定，此处只作度→像素换算。
      ⚠ 按**横向**折算（球面图上 cos 纬度那一侧每像素跨的度数更大），否则高纬横拖会跳格。 */
  const dabStepPx = (cellDeg: number, R: number): number => {
    const c = cam();
    const cosK = viewCosK(c);
    return Math.max(0.05, brushDabStepDeg(cellDeg, R) * cosK / c.degPerPx);
  };
  const paintPath = (pts: readonly [number, number][]): void => {
    if (!paintStroke) return;
    // 档位→格半径 R 在 core/brush 一处折算（笔刷函数仍收 size=R+1 的格语义，几何与既有测试不动）
    const size = brushRadiusCells(ctx.meta, "paint", brushSizeSig.value) + 1;
    const { fid, idx, mask } = paintStroke;
    let hit = false;
    for (const [x, y] of pts) {
      const ll = unproject(cam(), x, y);
      if (brushMask(mask, dataLon(ctx.meta, ll[0]), ll[1], size, brushEraseSig.value)) hit = true;
    }
    if (!hit) return;   // 一格没改（涂在已涂处/图幅外）：不写库、不广播
    mutateWorldLive(w => {
      const f = w.factions.find(x2 => x2.id === fid);
      const L = f && f.paint && f.paint[idx];
      if (L) {   // L 真⇒f/f.paint 真；换层对象=overlay 环缓存自动失效；写 runs 删 cells＝「读旧写新」的写侧
        const nl: typeof L = { ...L, runs: runsFromMask(mask) };
        delete nl.cells;
        f!.paint![idx] = nl;
      }
    });
  };
  /* 连笔里的重建按上次耗时节流（地貌笔每笔重建整张网格与基底，河洛图实测 30 ms/move）：逐 move 重建会把指针事件
     排成队、笔迹越落越远；落笔仍逐 move 进世界（strokePath 的插值点一个不少），只是网格与场至多隔 max(REBUILD_GAP_MS, 2×上次耗时)
     重建一次，收笔（pointerup / abortDrags）时把欠的那次补上。 */
  const REBUILD_GAP_MS = 32;
  let rebuildAt = 0, rebuildMs = 0, rebuildTimer: ReturnType<typeof setTimeout> | undefined;
  const rebuildNow = (): void => {
    clearTimeout(rebuildTimer); rebuildTimer = undefined;
    const t = performance.now();
    rebuild();
    rebuildAt = performance.now(); rebuildMs = rebuildAt - t;
  };
  const rebuildSoon = (): void => {
    if (rebuildTimer !== undefined) return;
    const wait = rebuildAt + Math.max(REBUILD_GAP_MS, 2 * rebuildMs) - performance.now();
    if (wait <= 0) rebuildNow();
    else rebuildTimer = setTimeout(rebuildNow, wait);
  };
  const flushRebuild = (): void => { if (rebuildTimer !== undefined) rebuildNow(); };
  /** 收地形笔：补欠的重建、回收空笔；地貌笔清掉了手雕高程就报数（否则整片雕痕无声消失） */
  const endTerrainStroke = (): void => {
    const n = terrainStroke ? terrainStroke.sum.n : 0;
    terrainStroke = null; flushRebuild(); endStroke();
    if (n) showToast(`本笔复位了 ${n} 处手雕高程（${eraSpan(eraNewSig.peek()) ? "只在新画的时段里，时段之外原样" : "地貌笔会清掉笔下的高程涂改"}）`, { undo: true });
  };
  /** 高程页的造山 / 造盆地：只改草稿（地形等点「应用」） */
  const drafting = (): boolean => terrainAxisOf(terrainAxisSig.peek(), isTacSig.peek()) === "height" && upliftModeOf(upliftModeSig.peek(), ctx.meta) !== "sculpt";
  const terrainPath = (pts: readonly [number, number][]): void => {
    const grid = ctx.grid;
    if (!grid) return;
    let changed = false;
    // 返回 changed 给 mutateWorldLive：空笔（涂同地形/无变化）不广播、不 editVer++（不留空撤销、不空触发自动保存）
    const axis = terrainAxisOf(terrainAxisSig.peek(), isTacSig.peek());   // 四页：lf 地貌 / eco 生态(改地面) / height 高程 / clim 气候分区
    // 一笔给一格加的 dh＝所选米数 / elevUnitM
    const dhAbs = heightStepM(ctx.meta, heightStepMSig.peek()) / elevUnitM(ctx.meta);
    const R = brushRadiusCells(ctx.meta, "terrain", brushSizeSig.value);   // 同 paintPath：档位在 core/brush 折成格半径
    const path = pts.map(([x, y]) => {
      const ll = unproject(cam(), x, y);
      return [dataLon(ctx.meta, ll[0]), ll[1]] as [number, number];
    });
    if (axis === "clim") {   // 气候分区只进观感：不重建网格
      const Rz = brushRadiusCells(ctx.meta, "clim", brushSizeSig.value), k = brushEraseSig.peek() ? 0 : zoneIndex(climPaintSig.peek());
      mutateWorldLive(w => paintClimatePath(w, path, k, Rz));
      return;
    }
    const draft = drafting(), wipe = heightWiping();   // 改草稿不重建：重建在自动档下会白发一张侵蚀单
    mutateWorldLive(w => {
      changed = draft
        ? paintUpliftPath(w, grid, yearSig.peek(), path, upliftModeOf(upliftModeSig.peek(), ctx.meta) === "floor" ? { floorM: basinFloorMSig.peek() } : { peakM: upliftPeakMSig.peek() }, R + 1, brushEraseSig.peek(), eraNewSig.peek())
        : wipe ? wipeHeightPath(w, grid, yearSig.peek(), path, R + 1, eraNewSig.peek(), terrainStroke?.sum)
        : axis === "height"
        ? paintHeightPath(w, grid, path, brushEraseSig.peek() ? -dhAbs : dhAbs, R + 1, eraNewSig.peek(), terrainStroke?.sum)
        : paintTerrainPath(w, grid, yearSig.peek(), path, paintTerrainSig.value, R + 1, brushEraseSig.value, eraNewSig.peek(), axis, terrainStroke?.sum);
      return changed;
    });
    if (changed && !draft) rebuildSoon();   // overrides 变了→重建网格与高程场（undo 靠 terrKey 重建）；整条路径只重建一次、连笔按耗时节流
    if (axis !== "eco") return;
    /* 生态轴：改地面之外随笔落 / 撤印章。清扫是 O(布景数)/次，沿途按笔刷半径节流；
       末点必扫——笔停在哪儿，圈里就该已经干净。橡皮清掉全部生态散布，笔留下自家的 */
    const c = cam(), swR = Math.max(6, R * grid.step * viewCosK(c) / Math.max(1e-9, c.degPerPx));   // 横向折算：高纬一像素跨的度数多
    const erase = brushEraseSig.peek(), last = pts[pts.length - 1];
    const keep = new Set(erase ? [] : ECO[parseComposite(paintTerrainSig.peek())[1]].scatter.map(s => s.k));
    for (const p of pts) {
      const [x, y] = p;
      if (p === last || !ecoSweepLast || Math.hypot(x - ecoSweepLast.x, y - ecoSweepLast.y) >= swR) {
        ecoSweepLast = { x, y };
        ecoSweep(x, y, keep);
      }
      if (!erase) ecoStamp(x, y);   // 播撒自带间距节流（见 ecoStamp）
    }
  };
  /** 生态笔与生态橡皮的清扫盘：笔下生态散布的印章，除 keep 里的一并撤（勾着 ⏳ 只在时段里撤）。
      手放的山峰、丘与自定义印章不归它管，用布景工具的橡皮。半径外扩半格罩住盘缘格与播撒毛边。 */
  const ecoSweep = (x: number, y: number, keep: ReadonlySet<string>): void => {
    if (!decorPickable()) return;   // 布景层藏着不盲删（同橡皮之规）
    const w0 = worldSig.peek(), grid = ctx.grid;
    if (!w0 || !w0.decor || !w0.decor.length || !grid) return;
    const ll = unproject(cam(), x, y), span = eraSpan(eraNewSig.peek());
    dropDecor(ecoForeignIdsInDisc(cam(), ctx.meta, w0, yearSig.peek(), ll[0], ll[1],
      (brushRadiusCells(ctx.meta, "terrain", brushSizeSig.peek()) + 1.5) * grid.step, keep, span), span);
  };
  const dropDecor = (ids: readonly string[], span: readonly [number, number] | null): void => {
    if (ids.length) mutateWorldLive(w => { if (span) hideDecor(w, new Set(ids), span); else for (const id of ids) removeDecor(w, id); });
  };
  const decorPlace = (x: number, y: number): void => {
    if (!onMap(x, y)) return;   // 笔迹拖出图廓：跳过（钳到图廓上会沿边堆一排）
    const ll = unproject(cam(), x, y);
    const kind = decorKindSig.value;
    mutateWorldLive(w => {
      if (kind.startsWith("img:")) { const a = poolGet(kind.slice(4)); if (a) addAsset(w, a); }   // 首次落章内嵌资产（幂等）
      applyEra(addDecor(w, ll[0], ll[1], kind, decorSizeSig.value), eraNewSig.peek());
    });
  };
  const decorEraseSweep = (x: number, y: number): void => {
    const w0 = worldSig.peek();
    if (!w0 || !decorPickable()) return;   // 布景层隐藏＝不许盲擦看不见的章
    dropDecor(decorIdsInRadius(cam(), ctx.meta, w0, yearSig.peek(), x, y, decorEraseRadiusPx(), decorStep()), null);
  };
  /* 生态笔播撒：随笔在笔刷半径内随机落下当前生态的真实布景印章（与手绘印章完全同质——可单独拾取/选中/
     调整/删除，走同一 decor[] 层）。按间距节流（每约一笔刷宽落一簇）；尺寸由 ECO 散布规格 s 换算到
     decor.size（视觉与旧自动点缀相当）。生态=无 → 不落章（该笔只改/清地面色调与代价）。 */
  const ecoStamp = (x: number, y: number): void => {
    const grid = ctx.grid;
    if (!decorPickable() || !grid) return;                          // 布景层隐藏＝不盲落
    const spec = ECO[parseComposite(paintTerrainSig.peek())[1]].scatter;
    if (!spec.length) return;
    /* 播撒盘＝**看得见的那个笔刷环**（2026-08-12 随物理档位改）：原式 `5+6×档` 是屏幕 px 常数，
       与按世界度画的环随缩放可差一个量级——放大时撒不满环、缩小时撒到环外（同 ecoSweep
       「不用屏幕 px 圈」之训的另一半）。取环的纵向半径，横向按投影 cos 折算＝恰好铺满环内。 */
    const c = cam();
    const rDeg = (brushRadiusCells(ctx.meta, "terrain", brushSizeSig.peek()) + 0.5) * grid.step;
    const rPx = Math.max(3, rDeg / c.degPerPx);
    const cosK = viewCosK(c);
    const spacing = Math.max(10, 1.5 * rPx);                        // 每约一笔刷宽落一簇（旧 9×档 ÷ (5+6×档) 大档趋近 1.5，同比）
    if (ecoSprayLast && Math.hypot(x - ecoSprayLast.x, y - ecoSprayLast.y) < spacing) return;   // 未到间距不重落
    ecoSprayLast = { x, y };
    let any = false;
    const fr = mapFrame(ctx.meta);
    mutateWorldLive(w => {
      for (const it of spec) {
        if (Math.random() > Math.min(1, it.p * 1.15)) continue;     // 概率门（略提，画得密实些）
        const a = Math.random() * 6.2832, rr = Math.sqrt(Math.random()) * rPx;   // 盘内均匀散布
        const l2 = unproject(cam(), x + Math.cos(a) * rr * cosK, y + Math.sin(a) * rr);
        if (!inFrame(fr, l2[0], l2[1])) continue;                  // 撒到图廓外的跳过（同 decorPlace）
        const size = +(it.s / (tget(DECOR_BASE, it.k) || 5) * (0.85 + Math.random() * 0.4)).toFixed(2);   // ±20% 尺寸抖动
        applyEra(addDecor(w, l2[0], l2[1], it.k, size), eraNewSig.peek());
        any = true;
      }
      return any;
    });
  };
  /* Alt+点=取样（吸管，对齐 v0.14 sampleAt）：地形取该格 / 布景取印章种类+大小 / 涂域取该格所属派系与层 */
  const sampleAt = (x: number, y: number): void => {
    const world = worldSig.peek();
    const sub = editSubSig.peek();
    const ll = unproject(cam(), x, y);
    const lon = dataLon(ctx.meta, ll[0]);
    if (sub === "terrain" && world && terrainAxisOf(terrainAxisSig.peek(), isTacSig.peek()) === "clim") {   // 取样该点生效的气候档（涂的 > 派生 > 设置）
      const c = climateAt(world, lon, ll[1]);
      if (c) { climPaintSig.value = c; brushEraseSig.value = false; }
      return;
    }
    if (sub === "terrain" && ctx.grid) {
      const c = Math.floor((lon - ctx.grid.bb.lonMin) / ctx.grid.step), r = Math.floor((ll[1] - ctx.grid.bb.latMin) / ctx.grid.step);
      const t = ctx.grid.cells[r] && ctx.grid.cells[r][c];
      if (t) { paintTerrainSig.value = canonComposite(t); brushEraseSig.value = false; }   // 取样取复合（两轴笔；Alt+点取样该格地貌/生态）
      return;
    }
    if (sub === "decor" && world) {
      const d = decorAt(world, x, y);
      if (d) { decorKindSig.value = d.kind; decorSizeSig.value = d.size || 1; brushEraseSig.value = false; }
      return;
    }
    if (sub === "paint" && world) {
      const pd = paintStep(ctx.meta);
      const { bb } = paintDims(ctx.meta, pd);
      const key = Math.floor((lon - bb.lonMin) / pd) + "," + Math.floor((ll[1] - bb.latMin) / pd);
      /* 先在此刻画着的层里找，没有才退到别的时段：反过来会取到早已过期的旧主，接着涂进看不见的层 */
      const T = yearSig.peek();
      for (const now of [true, false]) for (const f of world.factions) {
        if (now && !activeAt(f, T)) continue;
        const i = (f.paint || []).findIndex(L => (!now || activeAt(L, T)) && paintCellSet(L, bb, pd).has(key));
        if (i < 0) continue;
        paintFactionSig.value = f.id; paintLayerSig.value = i; brushEraseSig.value = false;
        return;
      }
    }
  };
  /* 连线落库（点击-点击与拖拽两路径共用）：重复连线先查后报——addEdge 返 null 的静默 no-op
     曾连"已保存"都不说一声（2026-07-16 P3）；先查也避免 mutateWorld 空改动留一步幽灵撤销。 */
  const tryLink = (from: string, to: string): void => {
    const w0 = worldSig.peek();
    const tp = linkTypeSig.peek();
    if (w0 && w0.edges.some(ed => ed.type === tp && ((ed.from === from && ed.to === to) || (ed.from === to && ed.to === from)))) {
      showToast(`两地已有一条${(tget(EDGE_STYLE, tp) || { 名: tp }).名}，未重复新增`);
      return;
    }
    mutateWorld(w => { const ed = addEdge(w, from, to, tp); if (ed) applyEra(ed, eraNewSig.peek()); });
  };
  /* 方向键微调选中地点（对齐 v0.14 nudgeSel）：每按≈2 屏幕像素；1.2s 内连续按键合并为一步撤销 */
  const nudgeSel = (k: string): void => {
    const sel = selSig.peek();
    if (!worldSig.peek()) return;
    const { nodeIds, unitIds, decorIds } = selMembers(sel);   // 成员集合走单一真源（曾漏 decorIds，见 state.selMembers 头注）
    if (!nodeIds.length && !unitIds.length && !decorIds.length) return;
    const now = performance.now();
    if (now - nudgeT > 1200) pushHistoryOnce();
    nudgeT = now;
    const d = ctx.view.degPerPx * 2;
    const T = yearSig.peek();
    const dLon = (k === "ArrowLeft" ? -d : k === "ArrowRight" ? d : 0) / cosk();
    const dLat = k === "ArrowUp" ? d : k === "ArrowDown" ? -d : 0;
    mutateWorldLive(w => {
      for (const id of nodeIds) {
        const nd = w.nodes.find(x => x.id === id);
        if (nd) moveNode(w, id, nd.lon + dLon, nd.lat + dLat);
      }
      for (const id of unitIds) {          // 部队＝改写当前时刻航点（同单部队拖动 / 整组拖移语义）
        const u = (w.units || []).find(x => x.id === id);
        const p = u ? unitPos(ctx.meta, u, T) : null;
        if (p) setUnitWaypoint(w, id, T, p.lon + dLon, p.lat + dLat);
      }
      for (const id of decorIds) {         // 布景＝直接平移（同 startMultiDrag 的 dorig）
        const d = (w.decor || []).find(x => x.id === id);
        if (d) moveDecor(w, id, d.lon + dLon, d.lat + dLat);
      }
    });
  };
  /** 框选的一组里有没有这一个（id 在三类之间可能重名，按类比） */
  const inGroup = (kind: "node" | "unit" | "decor", id: string): boolean => {
    const s = selSig.peek();
    return !!s && s.kind === "multi" && selMembers(s)[`${kind}Ids`].includes(id);
  };
  /* 按住一个对象起拖：它在框选的一组里就拖整组，否则选中它、拖它一个。地点与布景平移，部队改写起手那一刻的航点 */
  const startMoveDrag = (kind: "node" | "unit" | "decor", id: string, e: PointerEvent, next?: string): void => {
    if (!inGroup(kind, id)) selSig.value = { kind, id };
    const { nodeIds, unitIds, decorIds } = selMembers(selSig.peek());   // 同批删与方向键微调共用一份成员集合
    if (unitIds.length) stopPlay();   // 播放中拖部队：冻结时刻，航点只落起手那一刻（否则逐 move 散作一串、回执报的时刻与写入不符）
    const world = worldSig.value!;
    const ll0 = unproject(cam(), e.offsetX, e.offsetY);
    const T = yearSig.peek();
    const alive = (o: { id: string; lon0: number; lat0: number } | null): o is { id: string; lon0: number; lat0: number } => !!o;
    moveDrag = { sx: ll0[0], sy: ll0[1], t: T, pushed: false, x0: e.offsetX, y0: e.offsetY, next,
      orig: nodeIds.map(id => { const nd = world.nodes.find(n => n.id === id); return nd ? { id, lon0: nd.lon, lat0: nd.lat } : null; }).filter(alive),
      uorig: unitIds.map(id => {
        const un = (world.units || []).find(x => x.id === id), p = un && unitPos(ctx.meta, un, T);
        return p ? { id, lon0: p.lon, lat0: p.lat } : null;
      }).filter(alive),
      dorig: decorIds.map(id => { const d = (world.decor || []).find(x => x.id === id); return d ? { id, lon0: d.lon, lat0: d.lat } : null; }).filter(alive) };
    canvas.style.cursor = "move";
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.addEventListener("pointerdown", e => {
    tip.style.display = "none";   // 拖动/绘制期间不出速览
    /* 检查器里正敲着的格先提交：浏览器要到这个事件之后才移走焦点，那时选中已换、表单已撤，或正插在笔画中途 */
    const typing = document.activeElement as HTMLElement | null;
    if (typing && /^(INPUT|TEXTAREA|SELECT)$/.test(typing.tagName)) typing.blur();
    const world = worldSig.value;
    // 中键=拖动地图（任何模式，v0.14）
    if (e.button === 1) {
      e.preventDefault();
      /* ⚠ 先收干净一切进行中的拖/笔态再起平移（同 pointercancel 语义：换视角＝收笔，已落笔迹保留）。
         缺这一句时链条是：中键按下不碰 paintStroke → 松开中键的 pointerup 撞上靠前的
         `if (paintStroke) { …; return; }` 把笔画替收了，而清 drag 的分支在整个 handler 最末、
         永远走不到 → 左键还按着，pointermove 里笔态已空、落进平移分支，**画布跟着鼠标漂**，
         直到松开左键才停（`buttons===0` 的悬挂自愈守卫此时也不触发，因为左键没松）。 */
      abortDrags();
      startPan(e);
      canvas.style.cursor = "grabbing";
      return;
    }
    if (e.button !== 0) return;   // 右键动作走 contextmenu
    struck = [struck[1], false];
    // Space+左键拖=平移（绘图软件惯例，任何模式，v0.14）
    if (spaceHeld) {
      e.preventDefault();
      startPan(e);
      canvas.style.cursor = "grabbing";
      return;
    }
    /* 按在图廓外：浏览态照常拖动平移（松手不算点击），其余工具一概不理。起笔在图内的线可以画出图廓，被遮罩裁掉 */
    if (!onMap(e.offsetX, e.offsetY)) {
      if (modeSig.value === "browse") {
        startPan(e);
      }
      return;
    }
    // 作战线绘制态（模态，覆盖任何编辑子工具）：按住拖一笔成线
    if (world && modeSig.value === "edit" && opDrawSig.value) {
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      opStroke = { pts: [[+dataLon(ctx.meta, ll[0]).toFixed(4), +ll[1].toFixed(4)]], lastX: e.offsetX, lastY: e.offsetY };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    // 自由画线：河流 / 工事，与「手画」的道路 / 轨道 / 商路，按住拖一笔成线（镜像作战线画线，不必锚地点）
    if (world && modeSig.value === "edit" && editSubSig.value === "link" && linkFreeNow()) {
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      opStroke = { pts: [snapNode(e) || [+dataLon(ctx.meta, ll[0]).toFixed(4), +ll[1].toFixed(4)]], lastX: e.offsetX, lastY: e.offsetY, free: linkTypeSig.value };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    // Alt+点=取样（吸管：地形/布景/涂域派系）
    if (world && modeSig.value === "edit" && e.altKey && ["paint", "terrain", "decor"].includes(editSubSig.value)) {
      e.preventDefault();
      sampleAt(e.offsetX, e.offsetY);
      return;
    }
    if (world && modeSig.value === "edit" && editSubSig.value === "paint") {
      const fid = paintFactionSig.value;
      if (!fid || !world.factions.some(f => f.id === fid)) return;
      beginStroke();                              // 一笔=一步撤销（收笔回收空笔）
      let idx = paintLayerSig.value;
      // 建首层才广播；钳制/原样返回=无实际改动（返回 false 保住收笔的空笔回收）
      mutateWorldLive(w => {
        const f = w.factions.find(x => x.id === fid);
        if (!f) return false;
        const n0 = (f.paint || []).length;
        idx = ensurePaintLayer(f, idx);
        return f.paint!.length !== n0;
      });
      paintLayerSig.value = idx;
      const pd = paintStep(ctx.meta);
      const f2 = worldSig.peek()!.factions.find(x => x.id === fid);
      paintStroke = { mask: maskFromLayer(ctx.meta, f2!.paint![idx], pd), fid, idx, lastX: e.offsetX, lastY: e.offsetY };
      canvas.setPointerCapture(e.pointerId);
      paintPath([[e.offsetX, e.offsetY]]);
      return;
    }
    if (world && modeSig.value === "edit" && editSubSig.value === "terrain") {
      beginStroke();                              // 一笔=一步撤销（undo 按 terrKey 重建网格；收笔回收空笔）
      terrainStroke = { lastX: e.offsetX, lastY: e.offsetY, sum: { n: 0 } };
      ecoSprayLast = ecoSweepLast = null;         // 新笔重置播撒/扫除节流，首落即撒即扫
      canvas.setPointerCapture(e.pointerId);
      terrainPath([[e.offsetX, e.offsetY]]);
      return;
    }
    if (world && modeSig.value === "edit" && editSubSig.value === "decor") {
      if (e.shiftKey) {   // Shift+拖=框选布景（只圈布景，与选择工具的全选框区分）
        boxSel = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY, moved: false, decorOnly: true };
        canvas.setPointerCapture(e.pointerId); return;
      }
      const dd = selSig.value?.kind === "multi" ? decorAt(world, e.offsetX, e.offsetY) : null;
      if (dd && inGroup("decor", dd.id)) { startMoveDrag("decor", dd.id, e); return; }   // 按住框选中的布景成员=整组拖移
      const erase = brushEraseSig.value, kind = decorKindSig.value;
      if (!erase && kind.startsWith("img:") && !poolGet(kind.slice(4)) && !(world.assets || []).some(a => a.id === kind.slice(4))) {   // 落下去也没有位图可画
        showToast("这枚自定义印章已不在「常用印章」里，另选一枚再落", { err: true });
        return;
      }
      beginStroke();                              // 一笔=一步撤销（收笔回收空笔，如橡皮扫空白）
      decorStroke = { erase, lastX: e.offsetX, lastY: e.offsetY };
      if (erase) decorEraseSweep(e.offsetX, e.offsetY); else decorPlace(e.offsetX, e.offsetY);
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    // 视野/火力圈半径手柄（编辑·选择/部队工具，仅选中对象的圈显示手柄）：按住拖=调半径，一次拖动=一步撤销
    if (world && modeSig.value === "edit" && ["select", "unit"].includes(editSubSig.value)) {
      const sv = selSig.value;
      const hu = sv && sv.kind === "unit" ? sv.id : null, hn = sv && sv.kind === "node" ? sv.id : null;
      if (hu || hn) {
        /* 朝向手柄先于半径手柄判：它小且贴着记号，半径手柄在圈的左右极点上，两者极少同处；
           真同处时该让更具体的那个赢。 */
        const fh = hu && unitPickable() ? pickFacingHandle(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, hu, unitSel()) : null;
        if (fh) {
          stopPlay();   // 播放中转向：冻结时刻，阵位不随播放漂移（同半径手柄之规）
          facingDrag = { id: fh.id, lon: fh.lon, lat: fh.lat, mx: fh.mx, my: fh.my, ext: fh.ext, len1: fh.len1, pushed: false, x0: e.offsetX, y0: e.offsetY };
          canvas.style.cursor = "grabbing"; canvas.setPointerCapture(e.pointerId);
          return;
        }
        const rh = pickRangeHandle(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, hu, hn, rangeGate());
        if (rh) {
          stopPlay();   // 播放中拖半径：冻结时刻，圈心不随播放漂移
          rangeDrag = { ...rh, pushed: false, x0: e.offsetX, y0: e.offsetY };
          canvas.style.cursor = "ew-resize"; canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
    }
    // 部队工具：按住部队拖动=记录/改写当前时刻位置；Shift+拖=框选；按住框选成员=整体拖移
    if (world && modeSig.value === "edit" && editSubSig.value === "unit") {
      if (e.shiftKey) {
        boxSel = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY, moved: false };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (pressUnit(world, e)) return;
    }
    if (world && modeSig.value === "edit" && editSubSig.value === "select") {
      // Shift+拖=强制框选（压过元素拾取，v0.14）
      if (e.shiftKey) {
        boxSel = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY, moved: false };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (pressUnit(world, e)) return;   // 部队优先于地点（框小、常压在地点上层）
      const hit = pickNode(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, pickGate());
      if (hit) { startMoveDrag("node", hit.id, e); return; }
      const dd = decorAt(world, e.offsetX, e.offsetY);
      if (dd) { startMoveDrag("decor", dd.id, e); return; }
      // 空白处拖动=框选（v0.14 编辑·选择默认；平移走 空格/中键/WASD）
      boxSel = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY, moved: false };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (world && modeSig.value === "edit" && editSubSig.value === "link") {
      const hit = pickNode(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, pickGate());
      if (hit) {
        if (stepLink(hit.id)) return;             // 第二点：成线并收起起点（点击-点击路径）
        linkDrag = { fromId: hit.id, x: e.clientX, y: e.clientY, moved: false };   // 起点：可拖到另一地点成线
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    if (modeSig.value === "browse") {
      if (world && e.shiftKey) {                  // Shift+拖=框选（浏览）
        boxSel = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY, moved: false };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      startPan(e, true);   // 左键拖=平移（网页地图惯例）
      return;
    }
    // 量距/行军/编辑其余工具：空白按下只作点击追踪（不平移，v0.14）
    clickTrack = { x: e.clientX, y: e.clientY, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", e => {
    mxy = [e.offsetX, e.offsetY];
    {   // 底栏经纬度（v0.14 fmtLon/coordDec：深放大 4 位小数）+ 光标高程（场双线性×标定——与渲染面/等高线同源）
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      const dec = ctx.view.degPerPx < 0.002 ? 4 : 2;
      let hTxt = "";
      if (ctx.grid) {
        const g = ctx.grid, f = ctx.ruleField, lonD = dataLon(ctx.meta, ll[0]);
        if (lonD >= g.bb.lonMin && lonD <= g.bb.lonMax && ll[1] >= g.bb.latMin && ll[1] <= g.bb.latMax) {
          const ri = Math.floor((ll[1] - g.bb.latMin) / g.step), ci = Math.floor((lonD - g.bb.lonMin) / g.step), gi = ri * g.cols + ci;
          const row = g.cells[ri], cell = row && row[ci];
          const wr = g.meso && g.meso.water, k = wr && row ? wr.at[gi] : -1;
          if (f) {   // 规则场（工作档；精修只进画面）——读数不随机器与时序变
            const U = elevUnitM(ctx.meta), e = elevSmooth(f.data, f, lonD, ll[1]);
            const ws = ctx.wsurf && cell && terrainProps(cell).lf === "water" && k < 0 ? ctx.wsurf[gi] : null;
            if (ws == null) hTxt = ` ｜ 高程≈${Math.round(e * U)}m`;
            else {   // 水上报水面；湖底与海底是数据给的（v2 生成、第四版快照存了床面、高程涂改）才报水深，类型表推出来的不报
              const w = worldSig.peek(), hov = w ? w.heightOverrides : undefined, T = yearSig.peek(), dug = !!hovCover(ctx.meta, hov, g, T)?.[gi];
              const real = bedDepth(ctx.meta, hov, g, T)?.[gi] ?? NaN;   // 场里的水不浅于 60 m（渲染端判水要这么深），浅水的真数只在快照里
              const d = real === real ? real : isGen2(ctx.meta) || dug ? (ws - e) * U : 0;
              hTxt = ` ｜ 水面 ${Math.round(ws * U)}m${d > 0 ? ` ｜ 水深≈${d < 10 ? +d.toFixed(1) : Math.round(d)}m` : ""}`;
            }
          }
          /* 光标处的地貌·生态（2026-08-19 用户点单，接在高程之后）：读**网格现值**＝初稿叠涂改，与画布
             所见同源；显示名一律走 terrainProps.名 单一真源（纯地貌／plain 基底取生态名／其余「地貌·生态」）。 */
          if (cell) hTxt += ` ｜ ${terrainProps(cell).名}`;
          if (wr && k >= 0) { const b = wr.list[k]; hTxt += ` ｜ ${BASIN_KIND[b.kind]} · ${b.kind === 2 ? "盆底" : "水面"} ${Math.round(b.surfM)}m · ${Math.round(b.areaKm2)} km²`; }   // 画的盆成了什么（水量平衡定）
        }
      }
      $("ftCoord").textContent = `经纬度 ${geoLon(ctx.meta, dataLon(ctx.meta, ll[0])).toFixed(dec)}°, ${ll[1].toFixed(dec)}°${hTxt}`;
    }
    /* 拖态悬挂自愈：拖拽中弹 confirm()/alert() 会吞掉 pointerup——按键已全松而拖态仍在时，
       按 pointercancel 语义中止（只清态不成交），免得松手后的悬停继续改写世界（2026-07-16 P3）。 */
    if (e.buttons === 0 && (drag || gestureOn())) abortDrags();
    if (opStroke) {
      if (Math.hypot(e.offsetX - opStroke.lastX, e.offsetY - opStroke.lastY) >= 7) {
        const ll = unproject(cam(), e.offsetX, e.offsetY);
        opStroke.pts.push([+dataLon(ctx.meta, ll[0]).toFixed(4), +ll[1].toFixed(4)]);
        opStroke.lastX = e.offsetX; opStroke.lastY = e.offsetY;
      }
      return;
    }
    if (paintStroke) {   // 三种笔刷一律沿**路径**落笔（见 strokePath 头注），不再只落当前一点
      const R = brushRadiusCells(ctx.meta, "paint", brushSizeSig.value);
      paintPath(strokePath(e, paintStroke.lastX, paintStroke.lastY, dabStepPx(paintStroke.mask.pd, R)));
      paintStroke.lastX = e.offsetX; paintStroke.lastY = e.offsetY;
      return;
    }
    if (terrainStroke) {
      const axis = terrainAxisOf(terrainAxisSig.peek(), isTacSig.peek()), clim = axis === "clim";
      const R = brushRadiusCells(ctx.meta, clim ? "clim" : "terrain", brushSizeSig.value);
      /* 雕刻与擦回原样自己沿直线走（editops.sweepCells），只要事件报的那几个点：补插有个数上限，小笔快拖会丢尾巴 */
      const gap = axis === "height" && !drafting() ? 1e9 : dabStepPx(clim ? zoneStep(ctx.meta) : ctx.grid ? ctx.grid.step : 1, R);
      terrainPath(strokePath(e, terrainStroke.lastX, terrainStroke.lastY, gap));
      terrainStroke.lastX = e.offsetX; terrainStroke.lastY = e.offsetY;
      return;
    }
    if (decorStroke) {
      /* 印章/橡皮沿路径按间距推进：lastX/Y 记的是上一次**真落章/真扫除**的位置，故快拖时
         一次 move 会补齐好几枚（原先每个 move 至多一枚＝拖快了就稀稀拉拉）。 */
      const sp = decorStroke.erase ? Math.max(6, decorEraseRadiusPx() * 0.9) : Math.max(16, 24 * decorSizeSig.value);
      for (const [x, y] of strokePath(e, decorStroke.lastX, decorStroke.lastY, sp)) {
        if (Math.hypot(x - decorStroke.lastX, y - decorStroke.lastY) < sp) continue;
        if (decorStroke.erase) decorEraseSweep(x, y); else decorPlace(x, y);
        decorStroke.lastX = x; decorStroke.lastY = y;
      }
      return;
    }
    if (boxSel) {
      boxSel.x1 = e.offsetX; boxSel.y1 = e.offsetY;
      if (Math.abs(boxSel.x1 - boxSel.x0) + Math.abs(boxSel.y1 - boxSel.y0) > 4) boxSel.moved = true;
      return;
    }
    if (moveDrag) {
      if (!armDrag(moveDrag, e)) return;   // 一次拖动=一步撤销；未越死区：这一按下退化为纯点选（点选部队不该改行军路线）
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      const dLon = ll[0] - moveDrag.sx, dLat = ll[1] - moveDrag.sy;
      const md = moveDrag;
      mutateWorldLive(w => {
        for (const o of md.orig) moveNode(w, o.id, o.lon0 + dLon, o.lat0 + dLat);
        for (const o of md.uorig) setUnitWaypoint(w, o.id, md.t, o.lon0 + dLon, o.lat0 + dLat);
        for (const o of md.dorig) moveDecor(w, o.id, o.lon0 + dLon, o.lat0 + dLat);
      });
      return;
    }
    if (facingDrag) {
      if (!armDrag(facingDrag, e)) return;   // 一次拖动=一步撤销（越死区才算拖动；点选阵位的手抖不该转向）
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      const fd = facingDrag;
      const deg = bearingDeg(ctx.meta, fd.lon, fd.lat, dataLon(ctx.meta, ll[0]), ll[1]);   // 朝向＝部队位置指向光标
      /* 长短＝光标离记号多远，扣掉杆起点与手柄在箭头尖外的那一截，按一倍箭头折成倍数（setUnitFacing 钳进 ARR_L） */
      const L = (Math.hypot(e.offsetX - fd.mx, e.offsetY - fd.my) - fd.ext - FACE_HANDLE_PX) / fd.len1;
      if (deg != null) mutateWorldLive(w => setUnitFacing(w, fd.id, yearSig.peek(), deg, L));
      return;
    }
    if (rangeDrag) {
      if (!armDrag(rangeDrag, e)) return;   // 一次拖动=一步撤销（越死区才算拖动）
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      const km = distKm(ctx.meta, rangeDrag.lon, rangeDrag.lat, dataLon(ctx.meta, ll[0]), ll[1]);   // 半径=圈心到光标的地理距离（球面周期化，跨拷贝安全）
      const rd = rangeDrag;
      mutateWorldLive(w => typeof rd.ring === "number"
        ? setNodeRangeKm(w, rd.id, rd.ring, km)   // 地点火力圈（钳底不删）
        : rd.owner === "node" ? setNodeVision(w, rd.id, km)   // 地点视野（拖近零清除）
        : setUnitRing(w, rd.id, rd.ring, km, yearSig.peek()));    // 部队视野/火力：改当刻生效的那一处（拖近零清除）
      return;
    }
    if (linkDrag) {   // 连线拖拽：橡皮筋在 rAF 里画（linkFromSig+mxy），这里只记位移
      if (Math.abs(e.clientX - linkDrag.x) + Math.abs(e.clientY - linkDrag.y) > 4) linkDrag.moved = true;
      return;
    }
    if (clickTrack) {   // 非平移工具的点击追踪：位移过阈值=不是点击
      if (Math.abs(e.clientX - clickTrack.x) + Math.abs(e.clientY - clickTrack.y) > 3) clickTrack.moved = true;
      return;
    }
    if (!drag) {
      const inside = onMap(e.offsetX, e.offsetY);
      let want = "";   // 光标形状：编辑态悬在选中对象的手柄上＝可拖，览态悬在点得中的东西上＝手型，其余交还样式表
      if (worldSig.value && modeSig.value === "edit" && ["select", "unit"].includes(editSubSig.value)) {
        const sv = selSig.value;
        const hu = sv && sv.kind === "unit" ? sv.id : null, hn = sv && sv.kind === "node" ? sv.id : null;
        const over = inside && (hu || hn) && pickRangeHandle(cam(), ctx.meta, worldSig.value, yearSig.value, e.offsetX, e.offsetY, hu, hn, rangeGate());
        const overF = inside && !over && hu && unitPickable() && pickFacingHandle(cam(), ctx.meta, worldSig.value, yearSig.value, e.offsetX, e.offsetY, hu, unitSel());
        want = over ? "ew-resize" : overF ? "grab" : "";
      }
      const h = worldSig.value && inside ? pickNode(cam(), ctx.meta, worldSig.value, yearSig.value, e.offsetX, e.offsetY, pickGate()) : null;
      hoverSig.value = h;
      if (spaceHeld) return;   // 按着空格是平移的手型，别抹掉
      const tipOn = updateTip(e.offsetX, e.offsetY, h);
      canvas.style.cursor = tipOn && modeSig.peek() === "browse" ? "pointer" : want;
      return;
    }
    /* 点选带的手抖不动图面：一动就按图幅取景，图幅有一截在检查器底下时那会把光标下的东西横移走 */
    if (drag.click) { if (Math.hypot(e.clientX - drag.downX, e.clientY - drag.downY) < ARM_PX) return; drag.click = false; }
    /* 拖着的时候视角被别处动过（滚轮、＋－、检查器正在滑开）：起点从上一处按新视角重记，否则按旧起点折算、画面跳一截 */
    const v = ctx.view, s = drag.seen;
    if (v.lon0 !== s.lon0 || v.lat0 !== s.lat0 || v.degPerPx !== s.degPerPx) Object.assign(drag, { x: drag.px, y: drag.py, lon0: v.lon0, lat0: v.lat0 });
    setView({ lon0: drag.lon0 - (e.clientX - drag.x) * v.degPerPx / cosk(),
              lat0: drag.lat0 + (e.clientY - drag.y) * v.degPerPx });
    drag.px = e.clientX; drag.py = e.clientY; drag.seen = { ...ctx.view };
  });
  canvas.addEventListener("pointerup", e => {
    const world = worldSig.value;
    if (opStroke) {   // 收笔：RDP 简化后入库并自动选中（<2 点=只点了一下，不成线/河）
      const raw = opStroke.pts, freeTp = opStroke.free; opStroke = null;
      const simp = raw.length >= 2 && world
        ? simplifyLine(raw, ctx.view.degPerPx * 2.5).map(p => [+p[0].toFixed(4), +p[1].toFixed(4)] as [number, number]) : [];
      if (simp.length >= 2 && freeTp) {            // 自由画线：入库为一条 pts 折线边（无端点），自动选中
        const end = snapNode(e, freeTp);
        if (raw[0]) simp[0] = raw[0];              // 起笔吸附的坐标不许被上面的取整挪开
        if (end) simp[simp.length - 1] = end;
        let idx = -1;
        mutateWorld(w => { const ed = addFreeEdge(w, simp, freeTp); applyEra(ed, eraNewSig.peek()); idx = w.edges.length - 1; });
        if (idx >= 0) selSig.value = { kind: "edge", idx };
      } else if (simp.length >= 2 && opDrawSig.value) {   // 作战线：原语义
        const dd = opDrawSig.value; let idx: number | null = null;
        mutateWorld(w => { idx = addOp(w, dd.evId, dd.kind, simp); });
        cancelOpDraw();
        if (idx != null) selectOp(dd.evId, idx);
      }
      return;
    }
    if (paintStroke) { paintStroke = null; endStroke(); return; }
    if (terrainStroke) { endTerrainStroke(); return; }
    if (decorStroke) { decorStroke = null; endStroke(); return; }
    if (moveDrag) {
      const md = moveDrag; moveDrag = null; canvas.style.cursor = "";
      if (md.pushed && md.uorig.length)   // 拖了部队：报所记时刻（时间坞忘对时的防呆）
        showToast(`已记录 ${fmtWhen(calOf(ctx.meta.calendar), ctx.meta.mapKind === "tactical", md.t)} 位置`, { undo: true });
      else if (!md.pushed && md.next) selSig.value = { kind: "unit", id: md.next };   // 一摞里没拖就松手＝再点一下：轮到下一支
      return;
    }
    if (facingDrag || rangeDrag) {   // 朝向与半径已随移动写入
      const { pushed } = (facingDrag || rangeDrag)!; facingDrag = null; rangeDrag = null; canvas.style.cursor = "";
      const h = !pushed && world ? hitAt(world, e.offsetX, e.offsetY) : null;   // 没拖开就松手＝点了手柄底下那个对象（手柄常压在一摞的牌面上）；底下是空处就当没点
      if (h) selectHit(h);
      return;
    }
    if (linkDrag) {   // 连线拖拽收笔：拖到另一地点=成线；拖到空处=取消起点；原地未动=保持起点（可再点第二点）
      const ld = linkDrag; linkDrag = null;
      const hit = world && onMap(e.offsetX, e.offsetY) ? pickNode(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, pickGate()) : null;
      /* 处置一律经 stepLink；调用点只决定「要不要处置」——原地未动＝保持起点是拖拽路径独有的 */
      if (hit && hit.id !== ld.fromId) stepLink(hit.id);
      else if (ld.moved) stepLink(null);
      return;
    }
    if (boxSel) {
      const b = boxSel; boxSel = null;
      if (!b.moved) {   // 只点未拖=点击（编辑·选择的空白拖框选与点选共用起点）
        if (world) clickAt(e);
        return;
      }
      /* 框终点钳进起点所在那块图幅：框进纸里的部分不许捞到图廓外看不见的对象 */
      const r = frameRectsPx(cam(), ctx.meta).find(q => b.x0 >= q.x0 && b.x0 <= q.x1 && b.y0 >= q.y0 && b.y0 <= q.y1);
      if (r) { b.x1 = Math.max(r.x0, Math.min(r.x1, b.x1)); b.y1 = Math.max(r.y0, Math.min(r.y1, b.y1)); }
      const decorIds = world && decorPickable() ? decorsInBox(cam(), ctx.meta, world, yearSig.value, b.x0, b.y0, b.x1, b.y1, decorStep()) : [];
      if (b.decorOnly) {   // 布景工具的框选：只圈布景
        selSig.value = decorIds.length ? { kind: "multi", ids: [], decorIds } : null;
        return;
      }
      const ids = world ? nodesInBox(cam(), ctx.meta, world, yearSig.value, b.x0, b.y0, b.x1, b.y1, pickGate()) : [];
      const unitIds = world && unitPickable()   // 部队层隐藏时不隔空捕获
        ? unitsInBox(cam(), ctx.meta, world, yearSig.value, b.x0, b.y0, b.x1, b.y1, unitSel()) : [];
      selSig.value = (ids.length || unitIds.length || decorIds.length)
        ? { kind: "multi", ids, ...(unitIds.length ? { unitIds } : {}), ...(decorIds.length ? { decorIds } : {}) } : null;
      return;
    }
    if (clickTrack) {   // 非平移工具：未位移=点击动作
      const ct = clickTrack; clickTrack = null;
      if (!ct.moved && world) clickAt(e);
      return;
    }
    if (drag) {
      const d = drag; drag = null;
      canvas.style.cursor = spaceHeld ? "grab" : "";
      if (d.click && !spaceHeld && world && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) < ARM_PX) clickAt(e);   // 浏览左键未拖动=点击选择
      return;
    }
  });
  /* 中止一切进行中拖态——只清态、不提交（成线/框选落选中这类「成交」动作只在 pointerup 发生）；
     笔刷类先 endStroke 回收空笔，已落下的笔迹保留（起笔时已入撤销栈一步）。
     pointercancel（触控滚动/笔离屏/系统手势）与拖态悬挂自愈共用。缺这条时拖态残留、下次按下双重起笔（2026-07-12 P2）。 */
  const abortDrags = (): void => {
    if (opStroke) opStroke = null;                    // 保持画线武装态可重画（同 <2 点收笔语义）
    if (paintStroke) { paintStroke = null; endStroke(); }
    if (terrainStroke) endTerrainStroke();
    if (decorStroke) { decorStroke = null; endStroke(); }
    boxSel = null; moveDrag = null; rangeDrag = null; facingDrag = null; linkDrag = null; clickTrack = null;
    drag = null;
    canvas.style.cursor = spaceHeld ? "grab" : "";
  };
  /** 有手势在进行：左键按着的拖、画、框选与点击。单纯平移不算——它不碰世界，快捷键照常 */
  const gestureOn = (): boolean => !!(moveDrag || rangeDrag || facingDrag || boxSel || linkDrag || clickTrack || paintStroke || terrainStroke || decorStroke || opStroke);
  /* 手势作罢（Esc / Ctrl+Z）：不成交，已经写进世界的连同起手压的那一步撤销一起退回 */
  const cancelGesture = (): void => {
    const wrote = !!(paintStroke || terrainStroke || decorStroke || (moveDrag || rangeDrag || facingDrag)?.pushed);
    if (linkDrag) linkFromSig.value = null;
    clearTimeout(rebuildTimer); rebuildTimer = undefined;   // 欠着的重建不补：世界退回去时按 terrKey 重建
    paintStroke = null; terrainStroke = null; decorStroke = null;   // 先于 abortDrags 清掉：它收笔会把画了一半的留下
    abortDrags();
    if (wrote) cancelStep();
  };
  canvas.addEventListener("pointercancel", abortDrags);
  /* 点击动作（对齐旧 handleClick）：按模式/子工具分发 */
  function clickAt(e: PointerEvent): void {
    const world = worldSig.value;
    if (world && onMap(e.offsetX, e.offsetY)) {
      const mode = modeSig.value;
      if (mode === "browse" || (mode === "edit" && (editSubSig.value === "select" || editSubSig.value === "unit"))) {   // 军工具点击＝选择；新增部队走军面板，按住列表项拖入地图
        const h = hitAt(world, e.offsetX, e.offsetY);
        struck[1] = !!h && h.kind !== "water";   // 水面上双击照样放大
        selectHit(h);
        return;
      }
      const hit = pickNode(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, pickGate());
      const ll = unproject(cam(), e.offsetX, e.offsetY);
      if (mode === "measure" || mode === "route") {
        const pt = hit ? { lon: hit.lon, lat: hit.lat, node: hit } : { lon: +ll[0].toFixed(4), lat: +ll[1].toFixed(4) };
        const pts = routePtsSig.value;
        if (mode === "route" && pts.length >= 2) routePtsSig.value = [pt];   // 第三次点击=重新开始
        else routePtsSig.value = [...pts, pt];
      } else if (mode === "edit" && editSubSig.value === "add") {
        if (hit) selSig.value = { kind: "node", id: hit.id };
        else {
          let nid: string | null = null;
          const tp = addTypeSig.peek();   // 类型 chips 预选（柱B）；默认名带类型便于检查器分辨。事件点按年份定位，不带 ⏳ 时段
          mutateWorld(w => {
            nid = (tp === "event" ? addEvent(w, "新事件", ll[0], ll[1], yearSig.peek())
              : applyEra(addNode(w, "新" + ((tget(NODE_STYLE, tp) || NODE_STYLE.city).名 || "地点"), ll[0], ll[1], tp), eraNewSig.peek())).id;
          });
          if (nid) selSig.value = { kind: "node", id: nid };   // 落默认名并选中→检查器改名（去 prompt）
        }
      } else if (mode === "edit" && editSubSig.value === "label") {
        if (hit) selSig.value = { kind: "node", id: hit.id };
        else {
          let nid: string | null = null;
          mutateWorld(w => { const mk = isTacSig.peek() ? noteMarkSig.peek() : "", n = addLabel(w, mk ? "" : "新标注", ll[0], ll[1]); if (mk) n.mark = mk; nid = applyEra(n, eraNewSig.peek()).id; });
          if (nid) selSig.value = { kind: "node", id: nid };   // 落默认文本并选中→检查器改多行/字号（去 prompt）
        }
      } else if (mode === "edit" && editSubSig.value === "link") {
        stepLink(hit ? hit.id : null);
      } else if (mode === "edit" && editSubSig.value === "delete") {
        if (hit) deleteNodeAt(hit.id);   // 删工具即时删 + 可撤销 toast（去 confirm）
        else {
          const ed = pickEdge(cam(), ctx.meta, world, yearSig.value, e.offsetX, e.offsetY, layersSig.value);
          if (ed) deleteEdgeIdx(ed.idx);
        }
      }
    }
  }
  /* 右键单击动作（对齐 v0.14 rightAction；始终屏蔽浏览器菜单）：
     退画线态 / 量距撤上一点 / 布景删单个 / 取消连线起点 */
  canvas.addEventListener("contextmenu", e => {
    e.preventDefault();
    const mode = modeSig.value;
    if (opStroke && opStroke.free) { opStroke = null; return; }          // 右键取消在画的自由线
    if (opDrawSig.value) { opStroke = null; cancelOpDraw(); return; }   // 右键取消画线
    if (mode === "measure") { routePtsSig.value = routePtsSig.value.slice(0, -1); return; }   // 右键撤上一点
    if (mode === "edit" && editSubSig.value === "decor") {   // 右键=删单个布景（层隐藏不许盲删）
      const world = worldSig.value;
      const d = world && onMap(e.offsetX, e.offsetY) ? decorAt(world, e.offsetX, e.offsetY) : null;
      if (d) deleteDecorAt(d.id);
      return;
    }
    if (mode === "edit" && editSubSig.value === "link") linkFromSig.value = null;   // 取消连线起点
  });
  addEventListener("keydown", e => {
    if (loadStageSig.peek()) return;   // 开图加载页盖着整屏：键盘不落到底下还没算完的图上
    /* ⌘K / Ctrl+K：聚焦顶栏搜索框。
       须在输入框守卫之前（正在打字也能召唤）；弹层/图库打开时让位（焦点别落进被盖住的顶栏）。 */
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "k" || e.key === "K")
      && !settingsSig.peek() && !helpOpenSig.peek() && !calOverlaySig.peek() && !geoImportSig.peek() && !prefsOpenSig.peek() && !importOpenSig.peek() && !demImportSig.peek() && !saveConflictSig.peek() && !ctx.libOpen) {
      e.preventDefault();
      const sb = document.getElementById("searchBox") as HTMLInputElement | null;
      if (sb) { sb.focus(); sb.select(); }
      return;
    }
    /* 输入法组字中：Esc 是「取消候选」，一律让给 IME（同搜索框下拉的组字守卫之规） */
    if (e.isComposing || e.keyCode === 229) return;
    /* 弹层优先（层级：冲突 60 > 设置 50 > 帮助 50 > 图库 45）：Esc 逐层退出。
       ⚠ 这一段必须排在下面的输入框守卫**之前**——排在后面时，设置弹层里点进任何输入框后 Esc
       就关不掉了（「刚打开时好使、打过字就失灵」）。Ctrl+K 正因为「打字时也要能召唤」而排在最前，
       这是同一个理由的另一面。弹层开着时本就整段吞掉按键，输入框内外并无分别。
       ⚠ 冲突弹层**有意不给 Esc**——待决断的数据完整性事件，关掉只会让人以为没事（见弹层头注）；
       但仍在此整段让位，免得快捷键穿透到被遮罩盖住的地图上。 */
    if (saveConflictSig.peek()) return;
    /* 叠放次序＝ui/mount 的挂载次序（后挂在上）：下面按逆序判，Esc 先关最上面那层 */
    if (demImportSig.peek()) { if (e.key === "Escape") closeDemImport(); return; }
    if (importOpenSig.peek()) { if (e.key === "Escape") importOpenSig.value = false; return; }
    if (prefsOpenSig.peek()) { if (e.key === "Escape") prefsOpenSig.value = false; return; }
    if (geoImportSig.peek()) { if (e.key === "Escape") geoImportSig.value = null; return; }
    if (calOverlaySig.peek()) { if (e.key === "Escape") calOverlaySig.value = false; return; }
    if (settingsSig.peek()) { if (e.key === "Escape") closeSettings(); return; }
    if (helpOpenSig.peek()) { if (e.key === "Escape" || e.key === "?") helpOpenSig.value = false; return; }
    if (ctx.libOpen) {   // 开始界面可见：屏蔽地图快捷键；Esc=回当前图（v0.14 homeVisible 分支）
      if (e.key === "Escape" && ctx.mapId) hideHome();
      return;
    }
    /* 手势进行中：Esc 与 Ctrl+Z＝作罢；笔刷大小、橡皮与空格照常，其余一概不理——撤销、换工具、拨时刻之后，这一拖或这一笔会接着往换过的世界里写 */
    if (gestureOn()) {
      const undo = (e.ctrlKey || e.metaKey) && !e.shiftKey && /^z$/i.test(e.key);
      if (undo || e.key === "Escape") {
        e.preventDefault();
        if (!undo) cancelOpDraw();   // Esc 连画线态一起退；Ctrl+Z 只作罢这一笔，还能接着重画
        cancelGesture();
        return;
      }
      if (!/^[[\]eE ]$/.test(e.key)) return;
    }
    /* 打字的框整个让位；滑杆、勾选框与下拉只让出它们自己用的键——拖完笔刷大小滑杆焦点还停在上面，整个让位就等于快捷键全失灵 */
    const el = e.target as HTMLInputElement | null, tag = (el && el.tagName) || "";
    const picker = tag === "SELECT" || (tag === "INPUT" && /^(range|checkbox|radio|color|file)$/.test(el!.type));
    /* 检查器表单里没有未存的字的那一格，撤销重做归世界：归了浏览器，框里回旧字、世界不动，离焦时旧字又当成一次改动存下 */
    const undoKey = (e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key);
    if (picker ? /^(Arrow|Page|Home$|End$|Enter$| $)/.test(e.key) : (tag === "INPUT" || tag === "TEXTAREA") && !(undoKey && deps.fieldDraft(el!) === false)) return;
    if (e.key === "?") { helpOpenSig.value = true; return; }
    if (e.key === "Escape") {
      if (opDrawSig.value) { cancelOpDraw(); return; }                    // 先退画线态
      if (opSelSig.value) { clearOpSel(); return; }                       // 再退作战线选中
      if (inspEditSig.peek()) { inspEditSig.value = false; return; }      // 再退「随时编辑」表单回卡片（两段式：不一步清掉选中）
      selSig.value = null; linkFromSig.value = null; return;
    }
    /* 模式与子工具快捷键：1/2/3/4=览/测/绘/军；
       P=播放；0=复位视角；编辑内 Shift+1..7=子工具（新序重映射） */
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "p" || e.key === "P")) { togglePlay(); return; }
    if (e.key === " ") {   // Space=平移修饰键（按住+左键拖，任何模式）
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "BUTTON" || t.getAttribute("role") === "button")) return;   // 聚焦按钮时 Space＝激活（键盘可达性），不抢作平移
      e.preventDefault();
      if (!spaceHeld) { spaceHeld = true; if (!drag) canvas.style.cursor = "grab"; }
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (/^[1-4]$/.test(e.key)) el?.closest?.<HTMLElement>(".rl")?.blur();   // 焦点还停在点过的工具轨钮上：一按键浏览器就亮出它的提示条，压着左栏不收
      if (e.key === "1") { setRailTool("browse"); return; }
      if (e.key === "2") { setRailTool("measure"); return; }
      if (e.key === "3") { setRailTool("draw"); return; }
      if (e.key === "4") { setRailTool("units"); return; }
      if (e.key === "0") { deps.resetView(); return; }
    }
    /* PgUp/PgDn＝上/下相位（战术图分帧导航；无相位或到头＝不动。战略图不拦默认行为） */
    if ((e.key === "PageUp" || e.key === "PageDown") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!isTacSig.peek()) return;
      e.preventDefault();
      const t = adjacentPhaseT(phasesIn(worldSig.peek()?.meta, rangeSig.peek()), yearSig.peek(), e.key === "PageUp" ? -1 : 1);
      if (t != null) { stopPlay(); yearSig.value = t; }
      return;
    }
    /* ＋/－=以画布中心缩放；方向键=编辑模式选中地点微调（否则平移）；WASD=平移（v0.14） */
    const mod = e.ctrlKey || e.metaKey || e.altKey;   // 带修饰键的是浏览器的（保存、收藏、后退、页面缩放），一概不理
    const zoomCenter = (f: number): void => { const [w, h] = cssSize(); zoomAt(w / 2, h / 2, f); };
    if (!mod && (e.key === "+" || e.key === "=")) { zoomCenter(0.8); return; }
    if (!mod && e.key === "-") { zoomCenter(1.25); return; }
    const panKey = ({ w: [0, -1], W: [0, -1], s: [0, 1], S: [0, 1], a: [-1, 0], A: [-1, 0], d: [1, 0], D: [1, 0],
      ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>)[e.key];
    if (panKey && !mod) {
      e.preventDefault();
      const sel = selSig.peek();
      if (/^Arrow/.test(e.key) && modeSig.peek() === "edit" && sel && (sel.kind === "node" || sel.kind === "multi")) {
        nudgeSel(e.key);   // 编辑模式选中地点(含框选集)：方向键=微调位置（WASD 仍是平移）
        return;
      }
      const p = panByView(ctx.view, ctx.meta, panKey[0], panKey[1]);
      setView({ lon0: p.lon0, lat0: p.lat0 });
      return;
    }
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && modeSig.value === "edit" && /^Digit[1-7]$/.test(e.code)) {
      /* 绘子工具新序＝地形/地点/连线/涂域/布景/标注；Shift+7=部队。
         与 stgrid 一致：再按当前子工具＝退回选择态（无「选择」子工具，null 态即选择）。 */
      const subs: EditSub[] = ["terrain", "add", "link", "paint", "decor", "label", "unit"];
      const s = subs[+e.code.slice(5) - 1];
      if (s) pickEditSub(s);   // 再按当前＝退回选择；连带清理（含 cancelOpDraw）见 state.pickEditSub
      return;
    }
    if (modeSig.value === "edit" && (editSubSig.value === "paint" || editSubSig.value === "terrain")) {
      if (e.key === "[") { brushSizeSig.value = Math.max(1, brushSizeSig.peek() - 1); return; }
      if (e.key === "]") { brushSizeSig.value = Math.min(BRUSH_NOTCHES, brushSizeSig.peek() + 1); return; }
      if (e.key === "e" || e.key === "E") { brushEraseSig.value = !brushEraseSig.peek(); return; }
    }
    if (modeSig.value === "edit" && editSubSig.value === "decor") {
      if (e.key === "[") { if (brushEraseSig.peek()) decorEraseSig.value = Math.max(1, decorEraseSig.peek() - 1); else decorSizeSig.value = Math.max(0.5, Math.round((decorSizeSig.peek() - 0.1) * 10) / 10); return; }
      if (e.key === "]") { if (brushEraseSig.peek()) decorEraseSig.value = Math.min(12, decorEraseSig.peek() + 1); else decorSizeSig.value = Math.min(2.5, Math.round((decorSizeSig.peek() + 0.1) * 10) / 10); return; }
      if (e.key === "e" || e.key === "E") { brushEraseSig.value = !brushEraseSig.peek(); return; }
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) { e.preventDefault(); if (e.shiftKey) redoWorld(); else undoWorld(); return; }
    if ((e.ctrlKey || e.metaKey) && (e.key === "y" || e.key === "Y")) { e.preventDefault(); redoWorld(); return; }
    /* 删除键仅编辑态生效（览/测=只读）：单对象删除已无 confirm 兜底（即时删+可撤销 toast），
       浏览时查看对象误触 Delete/Backspace 不应删图——门禁与方向键微调同规（军=edit+unit 不受影响） */
    if ((e.key === "Delete" || e.key === "Backspace") && worldSig.value && modeSig.value === "edit") {
      if (opSelSig.value) { deleteSelOp(); return; }
      const sel = selSig.value;
      if (sel && sel.kind === "multi") {   // 框选=批量删除（地点+部队+布景）
        const { nodeIds, unitIds: uids, decorIds: dids } = selMembers(sel);   // 同微调与整组拖移共用一份成员集合
        const what = [nodeIds.length ? `${nodeIds.length} 个地点及其连线与关联引用` : "",
          uids.length ? `${uids.length} 支部队及其全部动向` : "",
          dids.length ? `${dids.length} 枚布景` : ""].filter(Boolean).join("与");
        if (confirm(`删除框选的 ${what}？`)) {
          const ids = nodeIds.slice(), us = uids.slice(), ds = dids.slice();
          mutateWorld(w => { for (const id of ids) removeNode(w, id); for (const id of us) removeUnit(w, id); for (const id of ds) removeDecor(w, id); });
          selSig.value = null;
        }
        return;
      }
      if (sel && sel.kind === "unit") { deleteUnitAt(sel.id); return; }   // 选中部队=删（即时 + 可撤销 toast）
      if (sel && sel.kind === "decor") { deleteDecorAt(sel.id); return; }   // 选中布景=删（即时 + 可撤销 toast）
      const n = selNode(worldSig.value, sel);
      if (n) deleteNodeAt(n.id);
      else if (selEdge(worldSig.value, sel)) deleteEdgeIdx((sel as Extract<Sel, { kind: "edge" }>).idx);
    }
  });
  /* 军面板「＋ 新增部队」→ 按住列表项拖入地图放置（HTML5 DnD）：落点=当前时刻首航点。
     dragover 只对本类型放行——不碰文件拖入等其它拖放路径。 */
  canvas.addEventListener("dragover", e => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("text/unit-id")) e.preventDefault();
  });
  canvas.addEventListener("drop", e => {
    const id = e.dataTransfer ? e.dataTransfer.getData("text/unit-id") : "";
    if (!id) return;
    e.preventDefault();
    const w0 = worldSig.peek();
    if (!w0 || !(w0.units || []).some(u => u.id === id) || !onMap(e.offsetX, e.offsetY)) return;
    const ll = unproject(cam(), e.offsetX, e.offsetY);
    mutateWorld(w => { setUnitWaypoint(w, id, yearSig.peek(), ll[0], ll[1]); });
    selSig.value = { kind: "unit", id };
    /* ⚠ 时刻格式随图种（原硬编码 true＝战术日戳，战略图上会把年份当日戳读成乱纪年） */
    showToast(`已入场 ${fmtWhen(calOf(ctx.meta.calendar), isTacSig.peek(), yearSig.peek())}`, { undo: true });
  });
  /* 滚轮增量折成像素：触控板一次几像素、一串几十次，鼠标一格约 100（缩放过的屏上到 50 几），满 WHEEL_NOTCH_PX 即算一格 */
  const WHEEL_NOTCH_PX = 50, WHEEL_LINE_PX = 33;
  const wheelPx = (e: WheelEvent): number => e.deltaMode ? e.deltaY * (e.deltaMode === 1 ? WHEEL_LINE_PX : cssSize()[1]) : e.deltaY;
  let wheelAcc = 0;
  /** 按档走的（笔刷大小）：攒够一格走一档，1＝往上滚；不够＝0，掉头重攒 */
  const wheelNotch = (d: number): number => {
    wheelAcc = d * wheelAcc < 0 ? d : wheelAcc + d;
    if (Math.abs(wheelAcc) < WHEEL_NOTCH_PX) return 0;
    const dir = wheelAcc < 0 ? 1 : -1;
    wheelAcc = 0;
    return dir;
  };
  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    /* Alt+滚轮=笔刷/印章大小（对齐 v0.14 nudgeBrush：布景画笔态调印章，其余调笔刷半径） */
    const d = wheelPx(e);
    if (e.altKey && modeSig.peek() === "edit") {
      const sub = editSubSig.peek(), dir = wheelNotch(d);
      if (!dir && ["decor", "paint", "terrain"].includes(sub)) return;
      if (sub === "decor" && !brushEraseSig.peek()) {
        decorSizeSig.value = Math.max(0.5, Math.min(2.5, Math.round((decorSizeSig.peek() + dir * 0.1) * 10) / 10));
        return;
      }
      if (sub === "decor") {   // 此处必是橡皮态（画笔态已在上一分支返回）——布景橡皮自有档位
        decorEraseSig.value = Math.max(1, Math.min(12, decorEraseSig.peek() + dir));
        return;
      }
      if (sub === "paint" || sub === "terrain") {
        brushSizeSig.value = Math.max(1, Math.min(BRUSH_NOTCHES, brushSizeSig.peek() + dir));
        return;
      }
    }
    /* 滚了多少缩多少，封顶在鼠标一格（v0.14 缩放步进）；双指捏合浏览器报成 Ctrl+滚轮、增量＝100·ln 倍率，照它折回来 */
    if (d) zoomAt(e.offsetX, e.offsetY, e.ctrlKey ? Math.max(0.85, Math.min(1.18, Math.exp(d / 100))) : (d < 0 ? 0.85 : 1.18) ** Math.min(1, Math.abs(d) / WHEEL_NOTCH_PX));
  }, { passive: false });
  /* 双击空白处=放大（Shift+双击=缩小；仅浏览——工具模式下双击是两次点击，v0.14）。两下里有一下点中了对象就不缩放：连点一摞是在轮换；
     只看第二下不够——第一下选中后检查器滑开，图面可能已把对象挪走 */
  canvas.addEventListener("dblclick", e => {
    if (modeSig.peek() !== "browse" || struck[0] || struck[1]) return;
    zoomAt(e.offsetX, e.offsetY, e.shiftKey ? 1.5 : 0.62);
  });
  /* 换工具：上一个工具留下的光标形状当场收掉，不等下一次移动 */
  effect(() => { modeSig.value; editSubSig.value; if (!drag && !gestureOn()) canvas.style.cursor = spaceHeld ? "grab" : ""; });
  addEventListener("keyup", e => { if (e.key === " ") { spaceHeld = false; if (!drag) canvas.style.cursor = ""; } });
  addEventListener("blur", () => { spaceHeld = false; if (!drag) canvas.style.cursor = ""; });

  return {
    get mxy() { return mxy; },
    get opStroke() { return opStroke; },
    get boxSel() { return boxSel; }
  };
}
