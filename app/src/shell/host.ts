/* 画布宿主：画布尺寸、相机取景、地形网格/高程场重建。
   全部经 ctx 共享态工作；rebuild 同步把寻路上下文送进 Worker（官道格按当年连线重算）。 */
import { effect } from "@preact/signals-core";
import { buildGridCells, gridGeom, roadCellSet, type Grid } from "../core/grid.ts";
import { isGen2, mesoKey, riverParams, type Gen2MesoField, type GenRiver, type UpliftCells } from "../core/gen2.ts";
import { snapField } from "../core/snap.ts";
import { snapInput, type SnapSource } from "../core/tactical.ts";
import { genRiverEdgesOf } from "../core/world.ts";
import { buildSurface, coarseField, edgeSeaCells, upliftCells, type ElevField, type RuleField, type Surface } from "../core/elev.ts";
import { erodeBasis, erodeGate, erodeInput, erodeKey, hovSig, ultraInput, upscaleOf, workNest, type ErodeInput, erodeMode } from "../core/erode.ts";
import { tilePlan, type TilePlan } from "../core/tiles.ts";
import type { NestBase, NestSrc } from "../core/nested.ts";
import { fieldCacheGet, fieldCachePut } from "../data/fieldcache.ts";
import { tileCacheGet, tileCachePut } from "../data/tilecache.ts";
import { mesoCacheGet, mesoCachePut } from "../data/mesocache.ts";
import { createFace, type Face, type Origin } from "./onscreen.ts";
import { createTileManager } from "./tiles.ts";
import { worldSig, yearSig, gridVerSig, edgeSeaSig, erodePhaseSig, erodeProgSig, rendererSig, ruleFieldSig, tilesDownSig, erodeDownSig, cellsVerSig, drawerOpenSig, inspOpenSig, inStroke, loadStageSig, mutateWorldLive, readOnlySig, reindexEdge, selDecor, selNode, selSig, selUnit, subDaySig } from "../app/state.ts";
import { syncGenRivers } from "../app/editops.ts";
import { terrMetaKey } from "../app/history.ts";
import { $ } from "./dom.ts";
import { singleFlight } from "./singleflight.ts";
import type { ShellCtx } from "./ctx.ts";
import type { TerrainRenderer } from "../render/renderer.ts";
import { clampView, minDppFor, project, viewCosK, visibleWorldCopies, type Camera } from "../core/projection.ts";
import { scaleProfile } from "../core/scale.ts";
import { lonCos } from "../core/geo.ts";
import { frameCenter, frameView, mapFrame } from "../core/frame.ts";
import { spanCrossed } from "../core/time.ts";
import { unitPos } from "../core/units.ts";
import type { BBox, HeightOverride, Meta, TerrainOverride, World } from "../core/types.ts";

/** 写相机时怎么取景，见 Host.setView */
export type Framing = "fit" | "center" | "hold";

export interface Host {
  /** 可见区或 DPR 变了就重画；后备存储只增不减（换屏/缩放后重读 devicePixelRatio 才整个重分配） */
  resize(): void;
  /** 可见区（canvasWrap）CSS 尺寸 [宽, 高]——取景与投影都按它，画布本身可以更大 */
  cssSize(): [number, number];
  /** 可见区物理像素 [宽, 高]＝cssSize × DPR：渲染器只画画布左上这一块 */
  pxSize(): [number, number];
  /** 当前视口的经纬度包围盒 */
  viewBB(): BBox;
  /** 纬度余弦（球面世界经度视觉压缩系数；平面恒 1＝与 projection.viewCosK 同判） */
  cosk(): number;
  /** 当前帧相机（投影/拾取共用参数包） */
  cam(): Camera;
  /** 写相机的唯一入口：clampView（坏值与球面折回）→ 图页取景（core/frame.frameView）。
      带 degPerPx＝设缩放，放大那头钳到 dppRange().min；缺＝只挪位置、不改缩放（可见区变了重新取景就走这一支）。
      how 缺＝接着现在的视角挪动、缩放：只挡不推，现在已经在取景范围外的不拉回来；"fit"＝只按图幅的范围钳，不看现在在哪（换了图、整幅出图）；
      "center"＝同 fit，图幅装得下的轴居中（没存过视角的开图、复位、改图幅）；"hold"＝不按图幅取景（面板开合、出图后还原） */
  setView(v: { lon0: number; lat0: number; degPerPx?: number }, how?: Framing): void;
  /** 跳到一个地方（缺 degPerPx＝不改缩放）。那里看得见就不挪图：在事件列表里一条条点过去，图面不该来回横移；看不见、贴着边或要改缩放才飞过去，落在可见区正中 */
  flyTo(lon: number, lat: number, degPerPx?: number): void;
  /** 回到这张图的缺省视角（档里的 meta.view，没有就是图幅正中）：图幅装得下就居中 */
  resetView(): void;
  /** 缩放两头（度/像素）：min＝放大到底（core/projection.minDppFor），max＝缩小到底（全图整屏留一成余量，且不低于本图的开图缩放） */
  dppRange(): { min: number; max: number };
  /** 重建地形网格与高程场并上传渲染器（无世界=程序化兜底参数） */
  rebuild(): void;
  /** 年份/换图/地形版本变化时才重建（builtFor 去重键） */
  rebuildIfNeeded(): void;
  /** 把当前视口与缩放交给分块精修（帧循环每帧调，没变就不动）：决定先算哪几块 */
  syncTiles(): void;
  /** 眼下这一轮重算（中尺度、工作档、精修、全图的块）换上屏、且渲染器已接上之后兑现；没有在算的只等渲染器。算不出的也兑现——停在当下那份，不悬着 */
  settled(): Promise<void>;
  /** 接上渲染器（boot 后台建，着色器冷缓存时要编十几秒）：地形照算不等它，接上时把屏上那份送过去。
      之前 ctx.R 为空，上传一律跳过 */
  attachRenderer(R: TerrainRenderer): void;
  /**
   * 生成战术图要的母图快照来源：战场范围按固定倍率做一遍嵌套解（走分块车道），连同屏上的网格与水面交回。
   * @returns "busy"＝这张图的地形还在算，等算完再要；null＝这张图给不出快照（不是 v2、侵蚀关着、中尺度不可用或车道没结果），调用方照旧物化地貌章
   */
  snapSource(ev: { lon: number; lat: number }, dia: number): Promise<SnapSource | null | "busy">;
}

export function createHost(ctx: ShellCtx): Host {
  const { canvas, ov } = ctx;
  const wrap = $("canvasWrap");
  /** 选中的对象被开着的面板盖住时，挪到离可见区边沿这么远（CSS px） */
  const COVER_PAD_PX = 48;
  /** 跳转时离可见区边沿不到这么远的算看不见（CSS px）；比缩到底时图幅四边的空白窄，图廓上的地点才算看得见 */
  const FLY_PAD_PX = 24;
  let seen = { l: 0, t: 0, w: 0, h: 0, win: "" };   // 上次 resize 见到的可见区（页面坐标与 CSS 尺寸）与窗口尺寸
  /** 图面看不见：帧循环还没起（深链正在选对象、展开时轨），或加载页、图库页盖着 */
  const hidden = (): boolean => !ctx.repaint || !!loadStageSig.peek() || ctx.libOpen;
  /* 检查器、抽屉、时轨最近一次开合时图面看不见＝版面是开图过程自己铺开的。记在开合那一刻，不能等到可见区变了才判：
     面板要滑 0.2 s，量到新尺寸时图面多半已经露出来，按那时判会把深链给的位置挤到一边 */
  let settling = true;
  effect(() => { inspOpenSig.value; drawerOpenSig.value; subDaySig.value; settling = hidden(); });
  /* 画布后备存储只增不减，CSS 盒随存储（style 宽高＝存储÷DPR），可见区（canvasWrap，overflow:hidden）裁掉多出的部分：
     改画布宽高＝同步重分配 GPU 缓冲，核显上每次 15～45 ms，检查器滑开/滑拢的 0.22 s 过渡逐帧触发十来次就是一串卡顿；
     可见区缩小只换视口与取景（渲染器按 pxSize 只画左上一块），不碰缓冲。DPR 变了才整个重分配。 */
  function resize(): void {
    const dpr = Math.max(1, devicePixelRatio || 1);   // 重读：缩放/换屏后 devicePixelRatio 变，帧内各处每帧读 ctx 自动跟新
    const [cw, ch] = cssSize();
    if (dpr === ctx.DPR && cw === seen.w && ch === seen.h) return;
    const box = wrap.getBoundingClientRect(), was = seen;
    seen = { l: box.left, t: box.top, w: cw, h: ch, win: innerWidth + "x" + innerHeight };
    /* 窗口没变、可见区变了＝面板开合。图面看不见时照旧保持视中心：开新图时上一张图的检查器正在收起 */
    const win = was.win !== seen.win, opening = !was.w || hidden(), panel = !win && !settling && !opening;
    const w = Math.round(cw * dpr), h = Math.round(ch * dpr);
    if (dpr !== ctx.DPR || w > canvas.width || h > canvas.height) {
      const W = dpr !== ctx.DPR ? w : Math.max(w, canvas.width), H = dpr !== ctx.DPR ? h : Math.max(h, canvas.height);
      ctx.DPR = dpr;
      canvas.width = W; canvas.height = H;
      ov.width = W; ov.height = H;
      canvas.style.width = ov.style.width = `${W / dpr}px`;
      canvas.style.height = ov.style.height = `${H / dpr}px`;
    }
    /* 开着图时窗口变大变小，视中心不动、不重新取景。开图的版面还在铺开（图面看不见，或面板是那时开合的）才按新的可见区钳一次；
       开图前不钳：ctx.meta 还是占位图幅，深链写进 ctx.view 的坐标会被拉到占位图幅上，等 setWorld 按真图幅取景。
       只递位置不递缩放：放大上限里的小图护栏随可见区变，递了＝检查器一滑开画面自己退一档 */
    if (worldSig.peek()) { if (panel) holdView(was); else if (opening || !win) setView({ lon0: ctx.view.lon0, lat0: ctx.view.lat0 }, "fit"); }
    /* 立即同步补画：ResizeObserver 回调跑在当帧 rAF 之后——重分配后的空画布若等下一帧才画，空白帧会先被合成上屏；
       没重分配时取景也已随可见区变，同帧画上免得地图慢一拍才跟上。 */
    if (ctx.repaint) ctx.repaint();
  }
  /* 面板（检查器、抽屉、时间坞的细轨）开合：图面在屏幕上不动，视中心按可见区左上角与尺寸的变化平移过去——保持视中心的话检查器一滑开
     图面就在光标下横移半个检查器宽，原地再点就点空。选中的那一个对象要被盖住时，图面只跟着面板挪到它露出来为止 */
  function holdView(was: typeof seen): void {
    const k = ctx.view.degPerPx, dl = seen.l - was.l, dr = dl + seen.w - was.w;
    setView({ lon0: ctx.view.lon0 + (dl + dr) / 2 * k / cosk(), lat0: ctx.view.lat0 - (seen.t - was.t + (seen.h - was.h) / 2) * k }, "hold");
    const p = selPoint();
    if (!p) return;
    const r = seen.w - COVER_PAD_PX;
    for (const lonShift of visibleWorldCopies(cam(), ctx.meta)) {
      const x = project({ ...cam(), lonShift }, p.lon, p.lat)[0], x0 = x + dl;   // x0＝它在原来的可见区里的位置
      const over = x0 < 0 || x0 > was.w ? 0 : dr < 0 && x > r ? x - r : dl > 0 && x < COVER_PAD_PX ? x - COVER_PAD_PX : 0;
      if (over) { setView({ lon0: ctx.view.lon0 + over * k / cosk(), lat0: ctx.view.lat0 }, "hold"); return; }
    }
  }
  /** 选中的那一个对象在哪；连线、派系与框选的一组没有单个位置＝null */
  function selPoint(): { lon: number; lat: number } | null {
    const w = worldSig.peek(), s = selSig.peek(), u = selUnit(w, s);
    return u ? unitPos(ctx.meta, u, yearSig.peek()) : selNode(w, s) || selDecor(w, s);
  }
  function cssSize(): [number, number] { return [wrap.clientWidth, wrap.clientHeight]; }
  function pxSize(): [number, number] { const [w, h] = cssSize(); return [Math.round(w * ctx.DPR), Math.round(h * ctx.DPR)]; }
  function viewBB(): BBox {
    const [w, h] = cssSize();
    return { lonMin: ctx.view.lon0 - w / 2 * ctx.view.degPerPx / cosk(), lonMax: ctx.view.lon0 + w / 2 * ctx.view.degPerPx / cosk(),
             latMin: ctx.view.lat0 - h / 2 * ctx.view.degPerPx, latMax: ctx.view.lat0 + h / 2 * ctx.view.degPerPx };
  }
  /* ⚠ 平面世界必须取 1（2026-08 审查修正）：viewBB 是地形栅格的渲染视口（frame/composeFrame
     直喂 R.render），而对象层走 projection.viewCosK（平面=1）——此处曾无条件 cos(lat0)，
     平面战术图（恒真实纬度，尺度定形批起）上地形与地点/部队横向错位 1/cosφ（38° 处 +27%），
     拖拽平移与方向键微调（pointer 两处经此函数）同病。球面分支逐位不变。 */
  const cosk = (): number => viewCosK({ flat: ctx.meta.worldModel === "flat", lat0: ctx.view.lat0 });

  /* 侵蚀单的并发闸：60 ms 防抖（连笔与连续拨年只算最后一份）+ 同一时刻至多一单在 Worker 里，飞行中再来重建只记「还有活」，回来后补一单。
     过期判据是这一轮的对象身份（round）：每次全路径重建换一个新的，旧单落地对不上就作废——地貌笔连笔之间图 id、年份、地形版本一字不变，按它们判会让旧单盖掉刚画的内容。 */
  let erodeTimer: ReturnType<typeof setTimeout> | undefined;
  /** 组装好的侵蚀单：工作档、它的内容键、精修档（同一份输入只换预算三键）或块计划（两样至多有一样）、嵌套解的外层 */
  interface Job { inp: ErodeInput; ck: string; uinp: ErodeInput | null; plan: TilePlan | null; ns: NestSrc | null }
  /** 一轮重算：全路径重建同拍记下的原料。早退支不换它——侵蚀看到的没变 */
  interface Round {
    o: Origin; sf: Surface;                     // 侵蚀看到的输入 · 它的粗格面（o.base 就是 sf.field）
    hovs: HeightOverride[] | undefined; year: number;
    key: string; gate: boolean;                 // 几何键 · 侵蚀门（与组装同判，core/erode.erodeGate）
    live: boolean;                              // 单排上了或在飞；等中尺度没发出去、或算不出即置否——手动档的早退支只替还在路上的单等
    job?: Job | null;                           // 用到时才组装（jobOf）；null＝组装不出
    mf: Gen2MesoField | undefined;              // 换上屏时屏上该带的中尺度场（换之前可以还带着上一份）
  }
  let round: Round | null = null;
  /* 屏上那份＝一份解 + 粗格面。解：工作档（规则场兼等待窗合成的基座，跨同几何的重建存活）、与它同进同出的精修（战术图，只进画面）、出自的输入、几何键。
     粗格面每次重建都换；合成只经 face.show（shell/onscreen） */
  let work: { f: RuleField; u: ElevField | null; o: Origin; key: string } | null = null, face: Face | null = null;
  /** 屏上两份场照现在的解与粗格面重出一遍：没有解就是粗格场（开图、门关、换图 / 改图幅） */
  const compose = (): void => {
    ctx.ruleField = work ? face!.show(work.f, work.o) : coarseField(face!.grid, face!.sf.field);
    ctx.elevField = work && work.u ? face!.show(work.u, work.o) : ctx.ruleField;
  };
  /** 屏上的粗格面换成带这份中尺度场的，地貌与高程涂改取上次重建时的那两份（rebuild 每次给新的） */
  let dress: (mf: Gen2MesoField | undefined) => void = () => {};
  /* 落地分两拍：工作档到手先攒着，战术图紧跟着要精修、战略图把块交给分块编排，都齐了才在同一帧换上（commit）——一次重算只让画面变一次。
     攒着的那份随任何一次全路径重建作废；期间屏上是上一份解叠涂改增量。 */
  interface Pend { r: Round; f: RuleField;
    computed: boolean;                     // 这一份里有真算出来的（全是缓存命中则静默、不闪「已完成」）
    ultra: ElevField | null | undefined;   // undefined＝还在等；null＝本图不精修或没算出
    tiles: boolean }                       // 块到齐了（本图不分块恒真）
  let pend: Pend | null = null;
  /* 「算完了」的闩（Host.settled）：全路径重建起了演算就合上，换上屏或算不出时打开；渲染器没接上之前不兑现 */
  let unsettled = false, waiters: (() => void)[] = [];
  const wake = (): void => { if (!unsettled && ctx.R && waiters.length) { const ws = waiters; waiters = []; for (const r of ws) r(); } };
  const setSettled = (v: boolean): void => { unsettled = !v; wake(); };
  /* 类型网格按（meta 键+年份+图 id, 地貌涂改数组引用, 中尺度场）留着：在屏的、侵蚀用的（手动档下可以是另一份）、只带 Sg 的。键换了整批作废 */
  let gridKey = "", grids: { ov: TerrainOverride[] | null; g: Grid }[] = [];
  let sentCells: string[][] | null = null;   // 上次随寻路上下文发出的类型格（换了就递增 cellsVerSig）
  let ehRef: HeightOverride[] | undefined, ehSig = "";   // 高程涂改的指纹按数组引用记（手动档才算）：涂改的数组只换不改
  let lastBuiltKey = "";   // 上次重建的几何键（换几何＝免防抖立即发单）
  let lastDraft = "";      // 上次重建的底图键
  let lastFrame = "";      // 上次重建的图幅
  /** 底图从哪来：地形初稿与生成参数。它换了＝整张地形换了，屏上的旧解叠增量只会叠出一张谁也不是的图 */
  const draftKey = (m: Meta): string => JSON.stringify([m.terrain, m.genSeed, m.genStyle, m.genVer, m.genLand, m.genMtn, m.genIsl]);
  let builtYear = NaN;   // 上次重建的年份（离散换场查最近落地只在年份没变时）
  let builtTag = "";     // 上次重建的「图 id @ 地形版本」：没变而年份变了＝这一次只拨了年
  /* 拨年跨过带时段的涂改、新地形又不在手里：屏上先不动，这一轮到齐（commit）或算不出（giveUp）才换，期间不传过渡合成。
     落笔、换设置的重建当场收掉它（输入的同一帧可以变）；中尺度或抬升的解到了的内部重建不收 */
  let holding = false, heldTiles = false;
  /** 收掉「屏上先不动」，憋着没传的块层补传 */
  const endHold = (): void => { holding = false; if (heldTiles) { heldTiles = false; ctx.R?.uploadTiles(ctx.tileLayer); } };
  /* 精修档（战术图；分块的战略图不精修，放大后的细节归块）：工作档到手后紧跟着在第三车道按精修预算重算，与工作档同一帧换上。
     只进画面：预算随本机内存分档，规则场与读数恒为工作档。低内存机（deviceMemory<8）与测不出的（Firefox / Safari 没有这个 API）
     用低档——满预算的场在低内存机上会把标签页顶爆。 */
  const dm = typeof navigator !== "undefined" ? (navigator as { deviceMemory?: number }).deviceMemory : undefined;
  const ULTRA_CAP = (dm ?? 0) >= 8 ? 10_500_000 : 5_250_000;
  /* 相位胶囊（app/state.erodePhaseSig，本模块独写）：只在真演算时亮，工作档缓存命中静默；done 2s 自动归位。走到哪一步另写 erodeProgSig */
  let doneTimer: ReturnType<typeof setTimeout> | undefined;
  const setPhase = (p: "idle" | "work" | "ultra" | "done"): void => {
    erodePhaseSig.value = p;
    if (p === "done") {
      clearTimeout(doneTimer);
      doneTimer = setTimeout(() => { if (erodePhaseSig.peek() === "done") erodePhaseSig.value = "idle"; }, 2000);
    }
  };
  const dropPhase = (): void => { if (erodePhaseSig.peek() === "work" || erodePhaseSig.peek() === "ultra") erodePhaseSig.value = "idle"; };
  const setProg = (step: "meso" | "work" | "detail" | null, done = 0, total = 0): void => {
    const p = erodeProgSig.peek();
    if (!step) { if (p) erodeProgSig.value = null; }
    else if (!p || p.step !== step || p.done !== done || p.total !== total) erodeProgSig.value = { step, done, total };
  };
  /* —— 分块精修（战略图，core/tiles）：工作档到手后按块算 TILE 倍的画面细节，只进画面；全图的块到齐了才与工作档同一帧换上。
     预算按本机内存分档（同 ULTRA_CAP），定的是块倍率，不碰规则场。 —— */
  const TILE_BUDGET = (dm ?? 0) >= 8 ? 48_000_000 : 20_000_000;
  let hush = false;
  /** 换块层而不当场重画：重画留给同一拍末尾那一次 */
  const quiet = (fn: () => void): void => { hush = true; try { fn(); } finally { hush = false; } };
  const tiles = createTileManager({
    client: ctx.routeClient, cacheGet: tileCacheGet, cachePut: (k, a) => { void tileCachePut(k, a); },
    face: () => face,
    onLayer: L => { ctx.tileLayer = L; if (holding) { heldTiles = true; return; } ctx.R?.uploadTiles(L); if (!hush && ctx.repaint) ctx.repaint(); },
    onProgress: (done, total) => { if (pend && !pend.tiles) setProg("detail", done, total); },
    /* 车道停摆（!ok）也算到头：照现有的块换上，胶囊另报「侵蚀精修不可用」（onDown） */
    onReady: (_ok, computed) => {
      const p = pend;
      if (!p || p.tiles) return;
      p.tiles = true;
      if (computed) p.computed = true;
      tryCommit(p);
    },
    onDown: dn => { tilesDownSig.value = dn; }
  }, TILE_BUDGET * 4 * 1.3);
  const tilesOn = (): boolean => scaleProfile(ctx.meta).tiles && ctx.routeClient.tileLanes > 0;
  /* —— 中尺度（v2 图，core/gen2.gen2Meso）：稳态解只依赖生成参数与几何，独立车道上算、解存进 IDB。到了之前不发侵蚀单（先侵蚀宏观底再换形＝多一次可见换场），
     到了就换一个带它的新 Grid 重建。没有结果先复位车道再要一次，仍没有＝这张图照旧用宏观底、报不可用（erodeDownSig）；开图或换了键才再试。 —— */
  /** 中尺度场抽出的河与抽它用的滑杆键（riverParams）：滑杆换了要重抽，场不变 */
  interface RivSet { rk: string; rivers: GenRiver[] }
  const rkOf = (m: Meta): string => JSON.stringify(riverParams(m));
  let meso: { key: string; f: Gen2MesoField; riv: RivSet; nb: NestBase } | null = null;   // 当前图的那份（单槽）；nb＝块层嵌套解的静态场
  /** 中尺度场（中尺度单或画抬升的解）→ 它给块层嵌套解的那份：不挂在 Grid 上——Grid 换实例就整份克隆给寻路车道 */
  const nestOf = new WeakMap<Gen2MesoField, NestSrc>();
  let mesoWant = "", mesoBad = "";   // 在飞单的键 · 复位后仍没有结果的键（不再要、侵蚀不再等）
  let mesoReset = "", mesoSeen = ""; // 已复位过一次车道的键 · 上次重建的键（开图或换了键，这两条失败记录作废）
  let mesoHold = false;              // 这一轮的侵蚀单要等中尺度（rebuild 同拍定）
  let solveLost = false, workLost = false;   // 中尺度或抬升的解复位后仍没有 · 这一轮的工作档算不出：有一样就报不可用
  const sayDown = (): void => { erodeDownSig.value = solveLost || workLost; };
  let upWait = false;                // 胶囊亮着只因为早退支在等抬升的解（没有侵蚀单替它收场）
  function requestMeso(key: string): void {
    if (mesoWant === key) return;
    mesoWant = key;
    const meta = ctx.meta, geom = gridGeom(meta);
    const done = (m: { f: Gen2MesoField; riv: RivSet; nb: NestBase } | null, e?: unknown): void => {
      if (mesoWant !== key) return;   // 换了键：这一单撤了或用不上
      mesoWant = "";
      if (!m && mesoReset !== key) {   // 头一回没有结果：复位车道（崩了的懒建新的、建不出的再试一次）再要，侵蚀照旧等
        console.warn("中尺度稳态没有结果（复位车道再试一次）：", e ?? "车道不可用");
        mesoReset = key;
        ctx.routeClient.cancelMeso();
        requestMeso(key);
        return;
      }
      if (m) meso = { key, ...m }; else { mesoBad = key; console.warn("中尺度稳态没有结果（这张图照旧用宏观底）：", e ?? "车道不可用"); }
      if (ctx.grid) rebuild(false, true);
    };
    void mesoCacheGet(key).then(sg => ctx.routeClient.meso(meta, geom, sg)).then(r => {
      if (r?.sg) void mesoCachePut(key, r.sg);   // 现算的解都入缓存：过期的对它的键仍恒真
      if (!r) { done(null); return; }
      const f: Gen2MesoField = { base: r.base, env: r.env, cls: r.cls, basin: r.basin, water: r.water };
      nestOf.set(f, r.nest);
      done({ f, riv: { rk: rkOf(meta), rivers: r.rivers }, nb: r.nest.base });
    }, e => done(null, e));
  }
  /* —— 画抬升（v2 战略图，core/gen2.gen2Uplift）：在 Sg 上解，同一车道、单飞行闸（飞行中只记最新那份，落地后补发）；
     解按（mesoKey, 逐格目标）内容留最近几份——撤销、重做直接换上。解回来之前屏上沿用上一份、侵蚀不发单；解到了也先不换，等侵蚀到齐一起（rebuild 的 wait）。 —— */
  const UP_KEEP = 4;
  interface UpSol { key: string; cells: UpliftCells; f: Gen2MesoField; riv: RivSet }
  let upDone: UpSol[] = [];
  let upKeep: UpSol | null = null;   // 侵蚀看到的那份抬升的解：手动档下它可以不是屏上那份，不许随 upDone 轮换掉（掉了＝侵蚀每隔几笔重等一次解）
  let upWant: { key: string; cells: UpliftCells } | null = null;   // 眼下要解的那份（rebuild 同拍记；侵蚀等的那份排在屏上那份之前）
  let upReset: { key: string; cells: UpliftCells } | null = null;  // 头一回没解出、为它复位过车道的那份
  let upBad: { key: string; cells: UpliftCells }[] = [];           // 复位后仍解不出的（至多屏上的与侵蚀看到的两份）：同一份不再等、不再发，报不可用；开图才再试
  let upFly = "";                                                  // 在飞那单的 mesoKey（换图时撤车道）
  const sameCells = (a: UpliftCells, b: UpliftCells): boolean => {
    if (a === b) return true;
    if (a.idx.length !== b.idx.length) return false;
    for (let i = 0; i < a.idx.length; i++) if (a.idx[i] !== b.idx[i] || a.peakM[i] !== b.peakM[i]) return false;
    const fa = a.fidx, fb = b.fidx;
    if (!fa || !fb) return !fa === !fb;
    if (fa.length !== fb.length) return false;
    for (let i = 0; i < fa.length; i++) if (fa[i] !== fb[i] || a.floorM![i] !== b.floorM![i]) return false;
    return true;
  };
  const upAll = (): UpSol[] => upKeep ? [upKeep, ...upDone] : upDone;
  const upEntry = (key: string, cells: UpliftCells): UpSol | undefined => upAll().find(e => e.key === key && sameCells(e.cells, cells));
  const upFind = (key: string, cells: UpliftCells): Gen2MesoField | undefined => upEntry(key, cells)?.f;
  const upFlight = singleFlight(() => {
    const want = upWant;
    if (!want || upFind(want.key, want.cells)) return Promise.resolve();
    const meta = ctx.meta, geom = gridGeom(meta);
    upFly = want.key;
    const fail = (e?: unknown): void => {
      if (upFly !== want.key) return;   // 换图撤了车道：不是这张图的事
      upFly = "";
      if (!(upReset && upReset.key === want.key && sameCells(upReset.cells, want.cells))) {
        console.warn("造山 / 造盆地没有解出（复位车道再试一次）：", e ?? "车道不可用");
        upReset = want;
        ctx.routeClient.cancelMeso();
        upFlight.fire();   // 这一单还没收场：闸记下，放闸后补发
        return;
      }
      upBad = [want, ...upBad].slice(0, 2);
      console.warn("造山 / 造盆地没有解出（屏上沿用上一份地形）：", e ?? "车道不可用");
      if (ctx.grid) rebuild(false, true);
    };
    return (ctx.routeClient.mesoHolds(want.key) ? Promise.resolve(null) : mesoCacheGet(want.key))
      .then(sg => ctx.routeClient.uplift(meta, geom, want.cells, sg))
      .then(r => {
        if (!r) { fail(); return; }
        upFly = "";
        const f: Gen2MesoField = { base: r.base, env: r.env, cls: r.cls, basin: r.basin, water: r.water };
        if (meso && meso.key === want.key) nestOf.set(f, { base: meso.nb, sol: r.nest });
        upDone = [{ key: want.key, cells: want.cells, f, riv: { rk: rkOf(meta), rivers: r.rivers } }, ...upDone].slice(0, UP_KEEP);
        if (ctx.grid) rebuild(false, true);   // 还要的就是它＝换上；已不是最新＝重建记下新的那份、闸放开后补发
      }, fail);
  }, () => upFlight.fire());
  /* —— 生成的河跟着屏上的中尺度场走：场换了、两个河流滑杆或删改记录变了就换带 gen 标记的河（editops.syncGenRivers，逐条相同零写入）。
     不推撤销（河是场的函数：撤销换回旧场，河跟着换回）、只读态不写；笔画中途不写（会让空笔回收误判），收笔后再来。
     屏上不是该在的那份场（还在算、等侵蚀到齐、算不出）时留着存档里的河：拿别的场抽的河顶替＝存档随车道快慢好坏来回改写。 —— */
  const NO_CELLS: UpliftCells = { idx: new Int32Array(0), peakM: new Float64Array(0) };
  let rivLast: unknown[] = [], rivQueued = false, wantF: Gen2MesoField | undefined;   // wantF＝存档里的抬升对应的那份场（上次重建时定；还没解到、解不出＝undefined）
  const rivEntry = (mf: Gen2MesoField): { cells?: UpliftCells; riv: RivSet } | undefined => meso && meso.f === mf ? meso : upAll().find(e => e.f === mf);
  function syncRiversSoon(): void {
    if (rivQueued) return;
    rivQueued = true;
    queueMicrotask(() => { rivQueued = false; syncRivers(); });   // 不在重建或编排 effect 里写 worldSig
  }
  function syncRivers(): void {
    const w = worldSig.peek(), g = ctx.grid;
    if (!w || !g || readOnlySig.peek() || !isGen2(ctx.meta)) return;
    if (inStroke()) { setTimeout(syncRiversSoon, 250); return; }
    const rk = rkOf(ctx.meta), mf = g.meso, e = mf ? rivEntry(mf) : undefined;
    if (!mf || !e || mf !== wantF) return;
    if (e.riv.rk !== rk) { rivFlight.fire(); return; }
    const now = [mf, rk, w.genRiverOff, w.edges];
    if (now.every((v, i) => v === rivLast[i])) return;
    const add = genRiverEdgesOf(ctx.meta, e.riv.rivers, w.genRiverOff);
    const sel = selSig.peek(), selE = sel && sel.kind === "edge" ? w.edges[sel.idx] : null;
    mutateWorldLive(x => syncGenRivers(x, add));
    const w2 = worldSig.peek()!;
    rivLast = [mf, rk, w2.genRiverOff, w2.edges];
    if (selE && sel && sel.kind === "edge") {   // 连线按下标选中：按对象身份找回新下标，换掉的生成河就清选中
      const k = w2.edges.indexOf(selE);
      if (k < 0) selSig.value = null; else if (k !== sel.idx) reindexEdge(k);
    }
  }
  /** 滑杆换了：在屏的场用同一份格子再要一单（零个区＝gen2Meso 逐位同；车道留着求解状态时只跑收尾），只换它带的河 */
  const rivFlight = singleFlight(() => {
    const mf = ctx.grid && ctx.grid.meso, e = mf ? rivEntry(mf) : undefined, meta = ctx.meta, rk = rkOf(meta);
    if (!mf || !e || e.riv.rk === rk) return Promise.resolve();
    const geom = gridGeom(meta), key = mesoKey(meta, geom);
    return (ctx.routeClient.mesoHolds(key) ? Promise.resolve(null) : mesoCacheGet(key))
      .then(sg => ctx.routeClient.uplift(meta, geom, e.cells || NO_CELLS, sg))
      .then(r => { if (r) { e.riv = { rk, rivers: r.rivers }; syncRiversSoon(); } },
        err => console.warn("按新滑杆重抽河没有结果（沿用原来的河）：", err));
  }, () => rivFlight.fire());
  /** 规则场落定（ruleFieldSig 独写点）：门关的粗格、落地的工作档、算不出时当下那份；rebuild 起演算即置 null */
  const settleRule = (): void => { ruleFieldSig.value = ctx.ruleField; };
  const geomKey = (g: Grid): string =>
    `${ctx.mapId}@${g.bb.lonMin},${g.bb.latMin},${g.bb.lonMax},${g.bb.latMax}@${g.step}@${g.cols}x${g.rows}`;
  function requestErode(): void {
    clearTimeout(erodeTimer);
    /* 60ms（2026-08-09 提速批，原 150）：防抖唯一职责是归并连发（笔刷 move/拨年/播放帧间隔
       8~33ms，60 足以吞并），收笔到重算启动的纯等待随之 -90ms；中途误发的单按这一轮的身份
       作废＝语义不变，只是侵蚀 worker 白算（它已独占一线，不再堵路由/腿账） */
    erodeTimer = setTimeout(fireErode, 60);
  }
  /* 上传口收一处：画面场与规则场一起送（推演底图画规则场），水面取与屏上粗格场同一次算出的那份（ctx.wsurf）。
     漏传水面内陆湖会静默沉回海平面，故不留第二条上传路径。
     pen＝图、时刻、设置与侵蚀的解都没换，只有涂改在变，而且这一份当场就是终态 */
  const upload = (pen = false): void => {
    const rule = ctx.ruleField!, was = ctx.shown;
    ctx.shown = { grid: ctx.grid!, wsurf: ctx.wsurf!, rule, kin: (was && (pen || was.rule === rule) ? was.kin : new WeakSet<RuleField>()).add(rule) };
    ctx.R?.uploadGrid(ctx.grid!, ctx.wsurf!, ctx.elevField!, ctx.ruleField!);
  };
  /* 先问缓存（data/fieldcache 按 erodeKey 内容寻址；侵蚀是确定性纯函数＝命中即逐位同重算结果）：开图、撤销、拨回看过的年份免重算。
     工作档与精修各问各的键；到手的都只攒着，齐了才换上（stage / commit）。 */
  /** 这一轮的侵蚀单，用到时才组装、只组装一次：一份要 13 字节/格，连笔每个 move 都组装就是一场垃圾回收风暴 */
  function jobOf(r: Round): Job | null {
    if (r.job !== undefined) return r.job;
    /* 带中尺度的 v2 图（细分 ≥ 2 倍）工作档走嵌套解（core/erode.workNest）：读数与等高线跟块层同一套谷网；不精修（ultraInput 对它返 null） */
    const { eg } = r.o, inp0 = erodeInput(ctx.meta, r.hovs, eg, r.year), ns = (eg.meso && nestOf.get(eg.meso)) || null, inp = inp0 && ns ? workNest(inp0, ns) : inp0;
    if (!inp) return r.job = null;
    /* 块计划按工作档的倍率定：有块的图不精修（放大后的细节归块，中景停在工作档）；没有块的才按精修预算再细一档 */
    const plan = tilesOn() ? tilePlan(inp, TILE_BUDGET, upscaleOf(inp.cols, inp.rows, inp.cap, inp.axisMax)) : null;
    return r.job = { inp, ck: erodeKey(inp), plan, uinp: plan ? null : ultraInput(inp, ULTRA_CAP * scaleProfile(ctx.meta).ultraCapK), ns };
  }
  /** 工作档车道交出来的场才是规则场：标记只在这一处打（缓存命中与现算两个到货点），精修与块的车道不打 */
  const asWork = (f: ElevField): RuleField => ({ ...f, src: "work" });
  /* 工作档单走单飞行闸（飞行中再来只记 dirty，落地后再过一遍 fireErode 的门）；组装放在闸内：放到闸外＝飞行期每个 move 白组装一份 */
  const erodeFlight = singleFlight(() => {
    const r = round!, job = jobOf(r);
    if (!job) { giveUp(); return Promise.resolve(); }   // 门与组装理论上同判（erodeGate 锁）；防御留一手
    return fieldCacheGet(job.ck).then(hit => {
      if (round !== r || !ctx.grid) return;   // 其间已重建＝这单作废（新单已在防抖/dirty 里）
      if (hit) { stage(r, job, asWork(hit), false); return; }
      setPhase("work"); setProg("work");
      return ctx.routeClient.erode(job.inp).then(f => {
        if (f) void fieldCachePut(job.ck, f);   // 过期结果也入缓存——内容寻址＝对它的输入恒真，撤销/重做正好吃到
        if (f && round === r && ctx.grid) stage(r, job, asWork(f), true);   // 其间无任何重建才用（有＝结果过期作废，新重建已另发单）
        else if (round === r) giveUp();   // 算不出；过期（含被撤）＝新单接管相位与落定，胶囊不闪
      }, e => {   // 拒绝也要落定（闸自会放闸并补发）——否则胶囊悬在「侵蚀计算中」、读数无人落定
        if (round === r) giveUp(); else dropPhase();
        console.warn("侵蚀计算失败（保持粗格）：", e);
      });
    });
  }, () => fireErode());
  /** 屏上的面换成这一轮该带的中尺度场；@returns 换了没有（已经是它＝没动） */
  function putOn(r: Round): boolean {
    if (ctx.grid!.meso === r.mf) return false;
    dress(r.mf);
    syncRiversSoon();
    return true;
  }
  /** 这一轮算不出：停在当下那份（读数也读它），下次重建重发单。等着它一起换的（拨年、抬升）这时换上，叠在旧解上 */
  function giveUp(): void {
    const swap = !!round && putOn(round);
    if (round) round.live = false;
    workLost = true; sayDown();
    if (swap) { quiet(tiles.refresh); compose(); sendCtx(worldSig.peek()); }
    dropPhase(); setProg(null); settleRule();
    if (holding || swap) { endHold(); upload(); if (ctx.repaint) ctx.repaint(); }
    setSettled(true);
  }
  function fireErode(): void {
    if (!ctx.grid || !round || !round.gate) { dropPhase(); return; }   // 门关＝「relief=0 且无涂改」旧粗格路径逐位不变
    if (mesoHold) { round.live = false; setPhase("work"); return; }   // 中尺度到了会重建、再发单
    erodeFlight.fire();
  }
  /** 工作档到手（现算、缓存命中或撤销回最近那几份）：攒着，起精修或块；都在手里（同一份工作档的精修沿用、块全在内存）就在本调用内换上。
      computed＝工作档是真算出来的 */
  function stage(r: Round, job: Job, f: RuleField, computed: boolean): void {
    const { inp, ck, uinp, plan, ns } = job;
    const kept = work && work.f === f && work.u ? work.u : recent.find(e => e.f === f && e.ck === ck)?.u;   // 在屏的、最近落地过的那份带着它的精修：拨回去过的时段、撤销，同一帧换上
    const p: Pend = pend = { r, f, computed, ultra: uinp ? kept ?? undefined : null, tiles: !plan };
    if (plan) tiles.setInput(inp, plan, r.o, ck, ns && inp.nest ? { ...ns, work: { data: f.data, sx: inp.nest.sx } } : ns);   // 工作档是嵌套解时块的目标面取它（同一份输入的场）
    if (pend !== p) return;   // 块全在手里：setInput 里已到齐并换上
    if (p.ultra === undefined) askUltra(p, uinp!);
    tryCommit(p);
    if (pend === p) { setPhase("ultra"); if (erodeProgSig.peek()?.step !== "detail") setProg("detail"); }   // 块的进度由分块编排报；切割量回来之前只报在补细节
  }
  /** 精修：先问缓存，没有才在第三车道算；算不出＝这一轮不带精修（建不出车道时 erodeUltra 返 null，绝不同步回退） */
  function askUltra(p: Pend, uinp: ErodeInput): void {
    const uk = erodeKey(uinp);
    const got = (f: ElevField | null, computed: boolean): void => {
      if (pend !== p) return;
      p.ultra = f;
      if (f && computed) p.computed = true;
      tryCommit(p);
    };
    fieldCacheGet(uk).then(hit => {
      if (pend !== p) return;
      if (hit) { got(hit, false); return; }
      return ctx.routeClient.erodeUltra(uinp).then(f => {
        if (f) void fieldCachePut(uk, f);   // 过期的精修对它的输入仍恒真（撤销即命中）
        got(f, true);
      });
    }).catch(e => { console.warn("精修没有算出（这一轮只换工作档）：", e); got(null, false); });
  }
  const tryCommit = (p: Pend): void => { if (pend === p && p.ultra !== undefined && p.tiles) commit(p); };
  /** 换上屏：工作档、精修、块与它们那份中尺度场在同一帧；规则场同拍落定（读数、等高线与画面是同一份解） */
  function commit(p: Pend): void {
    const { r, f } = p, u = p.ultra ?? null, job = r.job!;
    pend = null; r.live = false;
    work = { f, u, o: r.o, key: r.key };
    keep({ key: r.key, base: r.o.base, f, ck: job.ck, u });
    const swap = putOn(r);
    compose();
    if (swap) sendCtx(worldSig.peek());
    quiet(() => { if (job.plan) tiles.commit(); else if (tilesOn()) tiles.reset(); });
    endHold();
    settleRule();
    upload();
    if (ctx.repaint) ctx.repaint();
    setProg(null);
    if (p.computed) setPhase("done"); else dropPhase();
    setSettled(true);
  }
  /* 撤销 / 重做这类同年的离散换场常回到刚落地过的地形：最近几份工作档留在内存，内容键对上就同步换上，
     不走等待窗合成——合成＝定形场减去未侵蚀的满高增量，撤一笔大幅雕刻会合成出一圈坑和土垒 */
  const RECENT = 4, RECENT_U = 2;   // 精修场大（战术图一份可到 42 MB），只跟最近两份
  interface Recent { key: string; base: Float32Array; f: RuleField; ck: string; u?: ElevField | null }
  let recent: Recent[] = [];
  function keep(e: Recent): void {
    recent = [e, ...recent.filter(x => x.key === e.key && x.ck !== e.ck)].slice(0, RECENT);   // 只留当前几何的
    for (let i = RECENT_U; i < recent.length; i++) recent[i].u = undefined;
  }
  const sameArr = (a: Float32Array, b: Float32Array): boolean => {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  /** 粗格基准相同的才组装侵蚀单比内容键（组装与求键要几十毫秒，只在候选上付） */
  function recall(r: Round): RuleField | null {
    const cand = recent.filter(e => e.key === r.key && sameArr(e.base, r.o.base)), job = cand.length ? jobOf(r) : null;
    return (job && cand.find(e => e.ck === job.ck)?.f) || null;
  }

  /** 寻路上下文随屏上的网格同步进 Worker（官道格按当年连线重算） */
  function sendCtx(w: World | null): void {
    if (!w) return;
    ctx.routeClient.setContext({ meta: ctx.meta, grid: ctx.grid!, roads: roadCellSet(w.nodes, w.edges, yearSig.value, ctx.grid!), world: w, yearNow: yearSig.value });
    if (ctx.grid!.cells !== sentCells) { sentCells = ctx.grid!.cells; cellsVerSig.value++; }
  }
  /** 重建的收尾（两条路径共用）：去重键、hud 探针、寻路上下文 */
  function settleBuild(t0: number, w: World | null): void {
    const ms = performance.now() - t0;
    ctx.builtFor = ctx.mapId + "@" + yearSig.value + "@" + gridVerSig.value;
    $("hud").dataset.grid = `${ctx.grid!.cols}×${ctx.grid!.rows} 网格 ${ms.toFixed(0)} ms`;
    sendCtx(w);
  }
  /** recallOk＝离散换场（经 rebuildIfNeeded）：年份没变、或拨年跨过了带时段的涂改时，先查最近落地过的工作档；笔刷每个 move 不查。
      solved＝中尺度或抬升的解到了的内部重建 */
  function rebuild(recallOk = false, solved = false): void {
    const w = worldSig.value, meta = ctx.meta, year = yearSig.value;
    const t0 = performance.now();
    const sameYear = year === builtYear;
    /* 只拨了年（同一张图、地形版本没动）：地形随年变只经带时段的三轴涂改。没有哪个的存在与否变了＝地形一字不变，
       格、在飞的单、屏上的场都不碰，只换寻路上下文——每步都重建会撤掉在飞的侵蚀单，播放跨过分界之后那一单永远算不完 */
    const tag = ctx.mapId + "@" + gridVerSig.value, yearOnly = recallOk && !sameYear && ctx.builtFor !== null && tag === builtTag;
    const bo = w ? w.baseOverrides : undefined;
    const cross = yearOnly && !!w && [w.terrainOverrides, w.heightOverrides, w.upliftOverrides, bo && bo.terrain, bo && bo.height, bo && bo.uplift].some(a => spanCrossed(a, builtYear, year));
    const gk = `${ctx.mapId}|${year}|${terrMetaKey(meta)}`;
    builtYear = year; builtTag = tag;
    if (yearOnly && !cross && ctx.grid) { gridKey = gk; settleBuild(t0, w); return; }   // 手里的类型网格照旧是这一年的
    if (cross) holding = true; else if (!solved) endHold();
    /* 无世界（程序化预览）时的 genSeed/genStyle 直接用 ctx.meta——它有出厂默认
       （createShellCtx: auto/1234/continent），深链 #seed=/#style= 也已落在同一处。 */
    /* 类型网格按实例复用：只动 heightOverrides 的重建（高程笔每个 move）传同一个 Grid，基底与水面、起伏场、
       类型纹理、水面标高全按 Grid 实例记忆＝一并免算；键外任一项变了就换新实例，记忆整批作废。
       地貌笔改涂改必换数组（paintTerrainPath 只 filter/concat），撤销换世界＝换引用，故引用比较够用。 */
    const ov = w ? w.terrainOverrides : null, geom = gridGeom(meta);
    const mk = isGen2(meta) ? mesoKey(meta, geom) : "", sgF = meso && meso.key === mk ? meso.f : undefined;
    const sameKey = gk === gridKey;
    if (!sameKey) { grids = []; gridKey = gk; }
    /** 这份地貌涂改配这份中尺度场的类型网格：留着的直接取（同一实例＝按实例记忆的派生量全免算），没有才建 */
    const snf = w ? snapField(w.terrainSnap, geom) : null;   // 母图快照的展开（按快照对象与几何记忆）：没有或坏的＝null
    const gridOf = (o: TerrainOverride[] | null, f: Gen2MesoField | undefined): Grid => {
      let e = grids.find(x => x.ov === o && x.g.meso === f && (x.g.snap || null) === (meta.terrain === "snapshot" ? snf : null));
      if (!e) grids.push(e = { ov: o, g: buildGridCells(meta, o || [], year, f, snf) });
      return e.g;
    };
    /* 侵蚀看到的三轴涂改（core/erode.erodeBasis）：手动档＝上次侵蚀时的那份，其余档就是现状（下面带 E 的量与屏上的同一份） */
    const bas = w ? erodeBasis(w) : null;
    /* 开图（landWorld 清空了 builtFor）或换了生成参数：算不出的记录作废、允许再试；屏上与侵蚀手里的中尺度场不是这一份参数的，不沿用 */
    const fresh = ctx.builtFor === null || mk !== mesoSeen;
    if (fresh) { mesoBad = mesoReset = ""; upBad = []; upReset = null; mesoSeen = mk; }
    const held = fresh || !ctx.grid ? undefined : ctx.grid.meso, heldE = fresh || !round ? undefined : round.o.eg.meso;
    /* 画抬升：当年生效的逐格目标与它的解（没画过＝Sg 本身；还没解到、解不出＝undefined）。带 E 的是侵蚀看到的那份，内容相同就当同一份（撤销回来的新数组） */
    const cells = sgF && w ? upliftCells(meta, w.upliftOverrides, geom, year) : null;
    const cellsB = !bas || bas.uplift === w!.upliftOverrides ? cells : sgF ? upliftCells(meta, bas.uplift, geom, year) : null;
    const cellsE = cells && cellsB && sameCells(cells, cellsB) ? cells : cellsB;
    const solve = (c: UpliftCells | null): Gen2MesoField | undefined => c ? upFind(mk, c) : sgF;
    const want = solve(cells), wantE = cellsE === cells ? want : solve(cellsE);
    /* 解没到、解不出就沿用手里那份：侵蚀一侧沿用上一轮的，屏上沿用正在屏上的 */
    const mfE = wantE ?? heldE ?? sgF, goal = cellsE === cells ? mfE : want ?? held ?? sgF;
    const eg = gridOf(bas ? bas.terrain : ov, mfE);
    wantF = want;
    upKeep = cellsE && wantE ? upEntry(mk, cellsE) ?? null : null;
    if ((mesoWant && mesoWant !== mk) || (upFly && upFly !== mk)) { ctx.routeClient.cancelMeso(); mesoWant = ""; upFly = ""; }
    const isBad = (c: UpliftCells | null): boolean => !!c && upBad.some(b => b.key === mk && sameCells(b.cells, c));
    const bad = isBad(cells), badE = cellsE === cells ? bad : isBad(cellsE);
    upWant = cellsE && !wantE && !badE ? { key: mk, cells: cellsE } : cells && !want && !bad ? { key: mk, cells } : null;
    mesoHold = !!mk && mk !== mesoBad && (!sgF || !!upWant);
    solveLost = !!mk && (mk === mesoBad || bad || badE);
    if (!sgF) { if (mesoHold) requestMeso(mk); }
    else if (upWant) upFlight.fire();
    syncRiversSoon();
    const hovs = w ? w.heightOverrides : undefined, mode = erodeMode(meta);
    const eh = bas ? bas.height : undefined;   // 侵蚀看到的高程涂改（自动档就是 hovs）
    if (mode !== "base") { ehRef = undefined; ehSig = ""; }
    else if (eh !== ehRef) { ehRef = eh; ehSig = hovSig(eh); }
    const workHere = !!work && work.o.eg === eg && work.o.eh === ehSig;   // 屏上的解就是这份输入的
    /* 手动档下侵蚀看到的一样没换＝不撤单、不发单、不换解，只把之后的涂改增量叠回已定形的场（精修在屏也留着）——「笔落即最终」的落点就在这里。
       关闭档从无工作档，走不到这一支。屏上的解不是这份输入的时，只在本轮的单还在路上才走这里：画面照常跟笔，落定等那一单（先落定合成场＝落地又变一次）。 */
    const early = mode !== "all" && !!work && !!round && round.o.eg === eg && round.o.eh === ehSig && (workHere || round.live);
    if (!early) {
      const sfE = buildSurface(meta, eh, eg, year);   // 侵蚀基座与增量基准
      const gate = erodeGate(meta, eh, eg, year);
      round = { o: { eg, ov: bas ? bas.terrain : ov, eh: ehSig, base: sfE.field }, sf: sfE, hovs: eh, year, key: geomKey(eg), gate, live: gate, mf: goal };   // 换一个对象＝在飞的单全部过期
      pend = null;   // 攒着还没换上的那一份同样作废；屏上那份（解与块）留着叠增量，等新的到齐
      ctx.routeClient.cancelUltra();   // 在飞的精修单也撤：几十秒的单跑完只会被作废，白占一核
      ctx.routeClient.cancelErode();   // 在飞的工作档单同撤：算完只会作废，还挡着新单排队（收笔后多等 1～4 s）
      workLost = false;   // 换了一轮：重新算
    }
    sayDown();
    const r = round!;
    r.mf = goal;
    /* 屏上的粗格面：侵蚀看到的就是现状（自动档）时与侵蚀基座是同一份——同一个数组，解不必叠增量 */
    dress = f => {
      const g = gridOf(ov, f), sf = g === r.o.eg && hovs === r.hovs ? r.sf : buildSurface(meta, hovs, g, year), n = edgeSeaCells(meta, g, sf.wsurf);
      face = createFace(meta, g, ov, sf, year);
      ctx.grid = g; ctx.wsurf = sf.wsurf;
      if (n !== edgeSeaSig.peek()) edgeSeaSig.value = n;
    };
    /* 中尺度场换了（应用、撤销造山造盆地）而侵蚀的解还没跟上：屏上照旧带着换之前的那份，等 commit 与解同一帧换——先换场再换解就是一次命令变两回画面 */
    const wait = goal !== held && !!held && !!work && r.gate && !workHere;
    dress(wait ? held : goal);
    grids = grids.filter(x => x.g === ctx.grid || x.g === eg || (!!sgF && x.ov === ov && x.g.meso === sgF));   // 只带 Sg 的那份留着：擦掉抬升、撤销时直接换回
    if (early) {
      tiles.refresh(); compose();
      if (workHere) settleRule();
      /* 点了「应用」、解还没回来：侵蚀输入暂时没变所以走到这里，胶囊照样亮；解到了若仍走这一支（侵蚀不看这份抬升），由这里收掉 */
      if (upWant) { upWait = true; setPhase("work"); } else if (upWait) { upWait = false; if (!r.live) dropPhase(); }
      if (!holding || workHere) { endHold(); upload(workHere); }   // 屏上先不动的那一轮：等的单还在路上就不传
      settleBuild(t0, w);
      return;
    }
    upWait = false;   // 全路径：相位归侵蚀单管
    const { key, gate } = r;
    if (!gate || key !== lastBuiltKey || ctx.builtFor === null || !tilesOn()) tiles.reset();   // 开图、换几何、门关或换成战术图＝旧块作废（停摆的车道也重新试）；同几何的编辑留着旧块叠增量
    const bare = !gate && !work;   // 换之前、换之后屏上都没有侵蚀的解
    if (!gate || work?.key !== key) work = null;
    tiles.refresh();
    setSettled(!(gate || mesoHold));
    setProg(mesoHold ? "meso" : gate ? "work" : null);
    if (holding && !gate && !mesoHold) endHold();   // 没有东西要算：粗格就是终态，当场换
    /* 改图幅、换底图：算完之前屏上没有能看的东西，报给外壳盖加载页。开图有开图流程自己的加载页（builtFor 为空），这里只报开着的图；
       撤销当场换得上最近那份的（下面 back 一支）不报 */
    const draft = draftKey(ctx.meta), reframe = ctx.builtFor !== null && !!lastBuiltKey && (key !== lastBuiltKey || draft !== lastDraft) && (gate || mesoHold);
    lastDraft = draft;
    /* 开着的图换了图幅：装得下的在新图幅上居中，装不下的留在原地、钳进新图幅。开图的取景归 setWorld */
    const frame = JSON.stringify(mapFrame(ctx.meta));
    if (ctx.builtFor !== null && frame !== lastFrame) setView({ lon0: ctx.view.lon0, lat0: ctx.view.lat0 }, "center");
    lastFrame = frame;
    const back = (recallOk || solved) && (sameYear || cross) && gate && !mesoHold && key === lastBuiltKey ? recall(r) : null;
    if (back) {   // 内容对上＝这就是该换上的工作档，不发单；精修沿用或取缓存、块全在内存时本调用内换上（撤销、重做同一帧见效）
      clearTimeout(erodeTimer);
      settleBuild(t0, w);
      stage(r, r.job!, back, false);
      if (!pend) return;
    }
    if (reframe) ctx.onReframe?.();
    /* 等待窗显示：屏上那份解在手＝叠粗格增量（远处纹丝不动、笔下即时起落）；否则粗格场（开图、门关的旧契约路径、换图 / 改图幅）。 */
    compose();
    ruleFieldSig.value = gate ? null : ctx.ruleField;   // 门开＝换上之前是过渡合成，规则消费者沿用上一份；门关＝粗格即终态
    if (!holding) upload(bare && sameKey);
    if (back) return;
    settleBuild(t0, w);
    /* 几何刚换（开图 / 改图幅）＝这一单不欠防抖债，立即发；60 ms 防抖只为连笔与连续拨年归并（同几何的后续重建走它）。 */
    if (key !== lastBuiltKey) {
      lastBuiltKey = key;
      clearTimeout(erodeTimer);
      fireErode();
    } else requestErode();
  }
  function rebuildIfNeeded(): void {
    if (ctx.mapId + "@" + yearSig.value + "@" + gridVerSig.value !== ctx.builtFor) rebuild(true);
    else syncRiversSoon();   // 世界变了、地形没变（删河、撤销删河、挪河流滑杆）：河照样核一遍
  }
  function cam(): Camera {
    const [w, h] = cssSize();
    return { lon0: ctx.view.lon0, lat0: ctx.view.lat0, degPerPx: ctx.view.degPerPx, w, h, flat: ctx.meta.worldModel === "flat" };
  }
  /* 缩小到底＝全图恰好整屏 × 1.1（没有图幅或可见区时退回 0.5）；放大到底喂的是这个纯 fit，不含存档里的 degPerPx0 */
  function dppRange(): { min: number; max: number } {
    const bb = ctx.meta.bbox, [w, h] = cssSize();
    const fit = bb && w > 0 && h > 0
      ? Math.max((bb.lonMax - bb.lonMin) * lonCos(ctx.meta, (bb.latMin + bb.latMax) / 2) / w, (bb.latMax - bb.latMin) / h) * 1.1 : 0.5;
    return { min: minDppFor(ctx.meta, fit), max: Math.max(fit, ctx.meta.view?.degPerPx0 || 0) };
  }
  function setView(v: { lon0: number; lat0: number; degPerPx?: number }, how?: Framing): void {
    const [w, h] = cssSize();
    const degPerPx = v.degPerPx == null ? ctx.view.degPerPx : Math.max(v.degPerPx, dppRange().min);
    const p = clampView(v, ctx.meta), c = how === "hold" ? p : frameView({ ...p, degPerPx }, ctx.meta, w, h, { now: how ? undefined : ctx.view, center: how === "center" });
    ctx.view.lon0 = c.lon0; ctx.view.lat0 = c.lat0; ctx.view.degPerPx = degPerPx;
  }
  function flyTo(lon: number, lat: number, degPerPx?: number): void {
    const c = cam(), P = FLY_PAD_PX, shown = (lonShift: number): boolean => { const [x, y] = project({ ...c, lonShift }, lon, lat); return x >= P && x <= c.w - P && y >= P && y <= c.h - P; };
    if (degPerPx == null && visibleWorldCopies(c, ctx.meta).some(shown)) return;
    setView({ lon0: lon, lat0: lat, degPerPx });
  }
  function resetView(): void {
    const v = ctx.meta.view || { ...frameCenter(ctx.meta), degPerPx0: undefined };
    // 档内 view 不可信（NaN/超界，setView 先过 clampView）；缩放同 openplan.posDpp：负数能通过 `|| 0.06`，复位会把镜像拉伸的视角原样复位回去
    setView({ lon0: v.lon0, lat0: v.lat0,
      degPerPx: (typeof v.degPerPx0 === "number" && isFinite(v.degPerPx0) && v.degPerPx0 > 0) ? v.degPerPx0 : 0.06 }, "center");
  }
  function syncTiles(): void { tiles.setView(viewBB(), ctx.view.degPerPx); }
  const settled = (): Promise<void> => unsettled || !ctx.R ? new Promise(r => { waiters.push(r); }) : Promise.resolve();
  /* 憋着的（「屏上先不动」）照旧憋着：到 commit / giveUp 才传 */
  function attachRenderer(R: TerrainRenderer): void {
    ctx.R = R;
    rendererSig.value = R.kind === "cpu" ? "CPU" : "WebGL";
    if (ctx.grid && !holding) upload();
    if (holding) heldTiles = true; else R.uploadTiles(ctx.tileLayer);
    wake();
  }
  async function snapSource(ev: { lon: number; lat: number }, dia: number): Promise<SnapSource | null | "busy"> {
    if (!ctx.grid || !isGen2(ctx.meta)) return null;
    if (unsettled || upWant) return "busy";
    const r = round, job = r && r.job;
    if (!r || !work || work.o !== r.o || !job || !job.ns) return null;
    const { inp, ns } = job;
    const f = await ctx.routeClient.erodeTile(snapInput(ctx.meta, inp, inp.nest ? { ...ns, work: { data: work.f.data, sx: inp.nest.sx } } : ns, ev, dia));
    if (round !== r) return "busy";   // 等的这一会儿图又变了
    return f && { field: face!.show(f, r.o), grid: face!.grid, wsurf: face!.sf.wsurf };
  }
  return { resize, cssSize, pxSize, viewBB, cosk, cam, setView, flyTo, resetView, dppRange, rebuild: () => rebuild(), rebuildIfNeeded, syncTiles, settled, attachRenderer, snapSource };
}
