/* rAF 帧循环：地形渲染 + overlay/分析/编辑 HUD 逐帧重绘 + fps（30 帧滑窗）
   + 底栏「数据」与隐藏 #hud 调试文本（仅变化时写 DOM）。
   相机/网格/图库态直读 ctx；画线笔迹/框选/光标位经 PointerView 只读。 */
import { project, projectSeq, unproject, visibleWorldCopies, type Camera } from "../core/projection.ts";
import { EDGE_STYLE } from "../core/constants.ts";
import { calOf, fmtWhen } from "../core/calendar.ts";
import { hexA, errText } from "../core/util.ts";
import { drawOverlay, drawOp, type LoopBudget } from "../render/overlay.ts";
import { fireTick, type FireRun } from "../render/fire.ts";
import { strikeTick } from "../render/notemarks.ts";
import { contourStepOf, riverSet, terrainOpts } from "../render/renderer.ts";
import { drawAnalysis } from "../render/analysis.ts";
import { drawPaintCells, drawBrushRing, drawSelectBox, drawClimZones, drawUpliftDraft } from "../render/editHud.ts";
import { upliftDraftMarks, type UpliftMarks } from "../core/elev.ts";
import { paintStep } from "../core/territory.ts";
import { zoneField, zoneStep } from "../core/climzone.ts";
import { brushRadiusCells } from "../core/brush.ts";
import { OP_W0, opPts, dataLon } from "../app/editops.ts";
import { worldSig, yearSig, selSig, hoverSig, layersSig, selNode, selEdge, selUnit,
  modeSig, editSubSig, linkTypeSig, linkFromSig, opDrawSig, opSelSig, reshapeLine,
  paintFactionSig, paintLayerSig, brushSizeSig, brushEraseSig, brushSmoothSig, decorEraseSig, decorEraseRadiusPx, terrainAxisSig, terrainAxisOf, isTacSig, upliftModeSig, upliftModeOf, heightWipeSig, heightWiping,
  playingSig, playClockSig, routePtsSig, routeResSig, unitLegsSig, visMaskSig, detectSig, ruleFieldSig, landedRuleField, spotTableSig, visPendSig, spotPendSig, peaksShownSig, editVerSig, gridVerSig, saveConflictSig, erodePhaseSig, erodeProgSig, erodeDownSig, tilesDownSig, readOnlySig, uiPrefsSig, terrainStyleSig, selWaterSig, watersSig }
  from "../app/state.ts";
import { $ } from "./dom.ts";
import type { ShellCtx } from "./ctx.ts";
import type { Host } from "./host.ts";
import type { LibraryIO } from "./library.ts";
import type { PointerView } from "./pointer.ts";
import type { Meta, WorldNode } from "../core/types.ts";
import type { FrameRect } from "../core/frame.ts";

export function startFrameLoop(ctx: ShellCtx, host: Host, libio: LibraryIO, ptr: PointerView): void {
  const { ov } = ctx;
  const { cam, viewBB, cssSize, pxSize } = host;
  const { autosave } = libio;
  const times: number[] = [];
  let fps = "—", lastFtData = "";
  let draftMemo: { a: unknown; d: unknown; g: unknown; y: number; m: UpliftMarks | null } | null = null;   // 待应用目标的示意按（已应用, 草稿, 网格, 年份）记
  /* 涂域环首算每帧限时：至少 TERR_FRAME_MS（低于 50 ms 长任务线），本帧其余绘制更慢时按它放大——首算最多占一帧的一半，
     否则边界极繁的图每帧重画已算的层就要几百 ms、每帧只进一层，画全要拖成一次算完的数倍。
     有层没算完就 terrPass+1，它进指纹＝下一帧接着画；常规地图一帧算得完，与不限时逐位同 */
  const TERR_FRAME_MS = 40;
  let terrPass = 0, terrMs = TERR_FRAME_MS, terrLeft = false;   // terrLeft＝最近这一帧还有疆域没画上
  /** 视口里每份世界拷贝一台相机（同叠加层的拷贝循环）：锚在图上的示意与预览逐份画，只画本初那一份＝视野移过 ±180° 就落到屏外 */
  const copies = (): Camera[] => { const c = cam(); return visibleWorldCopies(c, ctx.meta).map(lonShift => ({ ...c, lonShift })); };
  /* 画一帧（地形+叠加层+工具预览）：rAF 循环逐帧调用；host.resize 设完画布尺寸后同步补画共用——
     设 canvas 宽高即清屏，若等下一帧 rAF 补画，空白帧会先被合成上屏（检查器滑开/收起的 0.22s 过渡
     经 ResizeObserver 逐帧触发 resize，空白帧与画面帧交替＝整屏闪烁）。 */
  const fireRun: FireRun = new Map(), strikeRun: FireRun<WorldNode> = new Map();   // 播放中的开火线与轰炸各自打到哪了（render/fire）
  const paint = (full = false, chrome?: FrameRect): void => {
    const tp = performance.now();
    const layers = layersSig.value, world = worldSig.value, yearNow = yearSig.value;
    const ruleLanded = landedRuleField(), shown = ctx.shown, tab = spotTableSig.value;   // ruleLanded＝落定的规则场，演算中沿用上一份：等高距按它取
    /* 峰表在 Worker 里算，比换屏晚到：不是按屏上这份地形算的就不画山顶，只有落笔叠上去的涂改沿用上一份（每笔都收一下＝闪）；出图不沿用 */
    const spotTable = tab && shown && (full ? tab.f === shown.rule : shown.kin.has(tab.f)) ? tab : null;
    host.syncTiles();   // 分块精修：按本帧视口排先算哪几块（上屏由 host 在全图的块到齐时一起做）
    const cstep = layers.terrain ? contourStepOf(ctx.meta, ctx.view.degPerPx, ctx.grid, ctx.wsurf, ruleLanded, ctx.ruleField, viewBB(), !chrome).v : 0;   // 等距：渲染器与注记同吃一档；chrome 只有整幅出图的临时取景才给
    const to = layers.terrain ? terrainOpts(ctx.meta, ctx.view.degPerPx, layers, uiPrefsSig.value.relief, terrainStyleSig.value, ctx.DPR, pxSize(), cstep, zoneField(world), riverSet(ctx.meta, world, yearNow, ctx.view.degPerPx)) : null;
    if (to) ctx.R?.render(viewBB(), to);   // 渲染器没接上（着色器还在后台编）就只画叠加层
    if (world) {
      const octx = ov.getContext("2d")!;
      const selIdForOps = (selSig.value && selSig.value.kind === "node") ? selSig.value.id : null;
      const multiIds = (selSig.value && selSig.value.kind === "multi") ? selSig.value.ids : null;
      const multiUnitIds = (selSig.value && selSig.value.kind === "multi") ? selSig.value.unitIds || null : null;
      const unitSelId = (selSig.value && selSig.value.kind === "unit") ? selSig.value.id : null;
      const edgeSelId = (selSig.value && selSig.value.kind === "edge") ? selSig.value.id : null;
      const facSelId = (selSig.value && selSig.value.kind === "faction") ? selSig.value.id : null;
      const decorSelId = (selSig.value && selSig.value.kind === "decor") ? selSig.value.id : null;
      const waterSel = selWaterSig.value ? selWaterSig.value.b : null;
      const decorMultiIds = (selSig.value && selSig.value.kind === "multi") ? selSig.value.decorIds || null : null;
      const loopBudget: LoopBudget = { ms: full ? Infinity : terrMs, spent: 0, done: 0, skipped: 0 };
      const clock = playClockSig.value;
      if (clock == null) { fireRun.clear(); strikeRun.clear(); }
      const fire = clock != null && !full ? fireTick(fireRun, world.ops || [], yearNow, clock) : undefined;   // 出图恒画停着的样子
      const strike = clock != null && !full ? strikeTick(strikeRun, world.nodes, yearNow, clock) : undefined;
      const seen = drawOverlay(octx, cam(), ctx.meta, world, yearNow, ctx.DPR, { layers, waters: watersSig.value, waterSel, selId: selIdForOps, opSelId: opSelSig.value, grid: ctx.grid || undefined, shown, multiIds, multiUnitIds, unitSelId, unitLegs: unitLegsSig.value, visMasks: visMaskSig.value, detect: detectSig.value, spotTable, contourStep: cstep, fire, strike, smooth: brushSmoothSig.value, edgeSelId, facSelId, rivers: to ? to.rivers : undefined, editing: modeSig.value === "edit", reshape: full ? null : reshapeLine(), decorSelId, decorMultiIds, loopBudget, chrome });
      if (!full) peaksShownSig.value = seen.peaks;   // 出图的临时取景不算
      terrLeft = loopBudget.skipped > 0;
      if (terrLeft) terrPass++;
      terrMs = Math.max(TERR_FRAME_MS, performance.now() - tp - loopBudget.spent);
      const m = modeSig.value;
      if (m === "measure" || m === "route") for (const c of copies()) drawAnalysis(octx, c, ctx.meta, m, routePtsSig.value, routeResSig.value, ctx.DPR);
      if (m === "edit" && editSubSig.value === "paint") {
        const pf = paintFactionSig.value;
        const f = pf ? world.factions.find(x => x.id === pf) : null;
        const L = f && f.paint && f.paint[paintLayerSig.value];
        if (L) for (const c of copies()) drawPaintCells(octx, c, L, f!.color || "#888", ctx.DPR, paintStep(ctx.meta), ctx.meta.bbox);
        if (ptr.mxy) drawBrushRing(octx, cam(), ptr.mxy[0], ptr.mxy[1],
          (brushRadiusCells(ctx.meta, "paint", brushSizeSig.value) + 0.5) * paintStep(ctx.meta), brushEraseSig.value, ctx.DPR);
      }
      const climAxis = terrainAxisOf(terrainAxisSig.value, isTacSig.value) === "clim";
      if (m === "edit" && editSubSig.value === "terrain" && climAxis) {   // 气候页：分区示意（涂的与派生的）
        const zf = zoneField(world);
        if (zf) for (const c of copies()) drawClimZones(octx, c, zf, ctx.DPR);
      }
      /* 造山 / 造盆地两态：涂了还没应用的目标画成色块（地形在点「应用」之前不动，这层示意是唯一的回执） */
      if (m === "edit" && editSubSig.value === "terrain" && terrainAxisSig.value === "height" && upliftModeOf(upliftModeSig.value, ctx.meta) !== "sculpt" && ctx.grid && world.upliftDraft) {
        const g = ctx.grid, a = world.upliftOverrides, d = world.upliftDraft;
        if (!draftMemo || draftMemo.a !== a || draftMemo.d !== d || draftMemo.g !== g || draftMemo.y !== yearNow) draftMemo = { a, d, g, y: yearNow, m: upliftDraftMarks(ctx.meta, a, d, g, yearNow) };
        if (draftMemo.m) for (const c of copies()) drawUpliftDraft(octx, c, draftMemo.m, g, ctx.DPR);
      }
      if (m === "edit" && editSubSig.value === "terrain" && ptr.mxy && ctx.grid) {   // 地形笔刷环（按 grid.step 定径；气候页按分区格）
        drawBrushRing(octx, cam(), ptr.mxy[0], ptr.mxy[1], climAxis ? (brushRadiusCells(ctx.meta, "clim", brushSizeSig.value) + 0.5) * zoneStep(ctx.meta)
          : (brushRadiusCells(ctx.meta, "terrain", brushSizeSig.value) + 0.5) * ctx.grid.step, brushEraseSig.value || heightWiping(), ctx.DPR);
      }
      const od = opDrawSig.value;
      if (m === "edit" && od && ptr.opStroke && ptr.opStroke.pts.length) {   // 画线预览：已采点 + 橡皮筋到光标
        const pts = ptr.opStroke.pts.slice();
        if (ptr.mxy) { const ll = unproject(cam(), ptr.mxy[0], ptr.mxy[1]); pts.push([dataLon(ctx.meta, ll[0]), ll[1]]); }
        if (pts.length >= 2) {
          octx.save(); octx.globalAlpha = 0.85; octx.scale(ctx.DPR, ctx.DPR);
          for (const c of copies()) drawOp(octx, c, { kind: od.kind, pts: opPts(od.kind, pts), w: OP_W0[od.kind] }, world, false);
          octx.restore();
        }
      }
      if (m === "edit" && ptr.opStroke && ptr.opStroke.free && ptr.opStroke.pts.length) {   // 自由画线预览：型色线 + 橡皮筋到光标
        const pts = ptr.opStroke.pts.slice();
        if (ptr.mxy) { const ll = unproject(cam(), ptr.mxy[0], ptr.mxy[1]); pts.push([dataLon(ctx.meta, ll[0]), ll[1]]); }
        if (pts.length >= 2) {
          const est = EDGE_STYLE[ptr.opStroke.free];
          octx.save(); octx.globalAlpha = 0.7; octx.scale(ctx.DPR, ctx.DPR);
          octx.beginPath();
          for (const c of copies()) projectSeq(c, pts).forEach((p, i) => i ? octx.lineTo(p[0], p[1]) : octx.moveTo(p[0], p[1]));
          octx.lineWidth = est.w; octx.strokeStyle = est.color; octx.lineJoin = "round"; octx.lineCap = "round"; octx.stroke();
          octx.restore();
        }
      }
      if (m === "edit" && editSubSig.value === "decor" && brushEraseSig.value && ptr.mxy) {   // 布景橡皮半径环
        octx.save(); octx.scale(ctx.DPR, ctx.DPR);
        octx.beginPath(); octx.arc(ptr.mxy[0], ptr.mxy[1], decorEraseRadiusPx(), 0, 7);
        octx.lineWidth = 1.4; octx.strokeStyle = "rgba(192,57,43,.9)"; octx.setLineDash([4, 3]); octx.stroke(); octx.setLineDash([]);
        octx.restore();
      }
      if (m === "edit" && editSubSig.value === "link" && linkFromSig.value && ptr.mxy) {   // 连线橡皮筋（起点→鼠标，v0.14）
        const fn = world.nodes.find(n => n.id === linkFromSig.value);
        if (fn) {
          const st = EDGE_STYLE[linkTypeSig.value] || EDGE_STYLE.road;
          let p: [number, number] | null = null, bd = Infinity;
          for (const c of copies()) {   // 多拷贝取离光标最近的一份投影
            const q = project(c, fn.lon, fn.lat);
            const dd = Math.hypot(q[0] - ptr.mxy[0], q[1] - ptr.mxy[1]);
            if (dd < bd) { bd = dd; p = q; }
          }
          if (p) {
            octx.save(); octx.scale(ctx.DPR, ctx.DPR);
            octx.beginPath(); octx.moveTo(p[0], p[1]); octx.lineTo(ptr.mxy[0], ptr.mxy[1]);
            octx.lineWidth = 2; octx.strokeStyle = hexA(st.color, 0.85); octx.setLineDash([6, 5]); octx.stroke(); octx.setLineDash([]);
            octx.beginPath(); octx.arc(p[0], p[1], 10, 0, 7);
            octx.lineWidth = 2; octx.strokeStyle = "#caa45a"; octx.stroke();
            octx.restore();
          }
        }
      }
      if (ptr.boxSel && ptr.boxSel.moved) drawSelectBox(octx, ptr.boxSel.x0, ptr.boxSel.y0, ptr.boxSel.x1, ptr.boxSel.y1, ctx.DPR);   // 框选矩形
    }
  };
  ctx.repaint = paint;

  /* 空闲降频（2026-07-26）：帧循环照旧每帧醒来，但先比一份便宜的状态指纹——没变就整帧跳过。
     变化后 IDLE_MS 内保持满帧（覆盖 CSS 过渡、飞行动画这类连续变化的尾巴；播放中不留尾巴，时刻推一次画一次）；
     再往后落到 IDLE_PAINT_MS 一帧的**保底频率**——兜住指纹没盯住的变化
     （布景图片资产 onload、字体度量就位等都不经 signal），代价只是最多晚一拍上屏。
     ⚠ 这正是不做全量脏标记的理由：ctx.view 是普通对象、ptr 瞬态与资产加载都不是 signal，
     漏一个就成「画面静止不更新」的静默 bug；保底频率把漏判从"永不"降级成"晚 250ms"。
     ⚠ 新增任何进 paint()／hud 文本的读取源，记得同步进 stamp()（frame-loop.test 逐帧记读取、漏了就红）。 */
  const IDLE_MS = 1000, IDLE_PAINT_MS = 250;
  let sig: unknown[] = [], lastChange = 0, lastPaint = 0;
  const stamp = (): unknown[] => {
    const clock = playClockSig.value;
    const v = ctx.view, os = ptr.opStroke, bs = ptr.boxSel, m = ptr.mxy, [cw, ch] = cssSize();
    return [
      // 数据与图层（worldSig 换引用广播；原地改由 editVer 兜、网格重建由 gridVer 兜）
      worldSig.value, editVerSig.value, gridVerSig.value, yearSig.value, layersSig.value,
      fireRun.size || strikeRun.size ? clock : clock != null,   // 有开火线或轰炸在放才跟着播放钟画：停在相位上的那一拍也要动，没有就别白画
      // 选中/悬停/工具态
      selSig.value, hoverSig.value, modeSig.value, editSubSig.value, opSelSig.value,
      opDrawSig.value, linkTypeSig.value, linkFromSig.value,
      paintFactionSig.value, paintLayerSig.value, terrainAxisSig.value, upliftModeSig.value,
      brushSizeSig.value, brushEraseSig.value, heightWipeSig.value, brushSmoothSig.value, decorEraseSig.value,
      routePtsSig.value, routeResSig.value, unitLegsSig.value, visMaskSig.value, detectSig.value, ruleFieldSig.value, spotTableSig.value, watersSig.value,
      // 外壳可变态（非 signal，只能逐帧比）；elevField/ruleField=侵蚀细化异步换入（引用比较有效；推演底图画规则场）
      ctx.grid, ctx.wsurf, ctx.shown, ctx.elevField, ctx.ruleField, ctx.tileLayer, ctx.R, ctx.DPR, ctx.canvas.width, ctx.canvas.height, cw, ch,
      v.lon0, v.lat0, v.degPerPx,
      // 指针瞬态（画线笔迹/框选/光标位）
      m ? m[0] : -1, m ? m[1] : -1,
      os ? os.pts.length : -1, os ? os.free : false,
      bs ? bs.x1 : -1, bs ? bs.y1 : -1, bs ? bs.moved : false,
      // 顶栏保存态文案与 #hud 文本的来源（同样不是 signal，漏了就会「已保存」迟迟不上屏）
      autosave.pending, ctx.savedAt, ctx.saveErr, ctx.bootNote, ctx.mapId, ctx.source, ctx.lib, ctx.folderDir, ctx.routeClient.usingWorker,
      saveConflictSig.value, erodePhaseSig.value, erodeProgSig.value, erodeDownSig.value, tilesDownSig.value, readOnlySig.value,
      visPendSig.value, spotPendSig.value,   // 「还没画齐什么」（见 markPend）
      uiPrefsSig.value.relief,   // 山影深浅（本机偏好）进晕渲增益：改了必须重画
      terrainStyleSig.value,     // 底图样式（观感/推演）
      terrPass                   // 涂域环分帧首算未完（见 TERR_FRAME_MS）
    ];
  };
  const changed = (a: unknown[], b: unknown[]): boolean => a.length !== b.length || a.some((x, i) => x !== b[i]);

  /** 屏上这一帧还缺什么，写进 #hud 的 data-pend，空串＝画齐了；命令行出图（cli/shot）等它变空才截，
      所以新加一样晚几帧才上屏的东西要并进来，漏了＝截图里悄悄少一样 */
  let pend: string | null = null;
  const markPend = (): void => {
    const s = [terrLeft && "疆域", visPendSig.peek() && ruleFieldSig.peek() && "视域", spotPendSig.peek() && "高点"].filter(x => x).join("、");
    if (s !== pend) $("hud").dataset.pend = pend = s;
  };

  let frameErr = false;   // 上一帧是否由本循环写了红条（只有自己写的才由自己撤，见 catch 旁注）
  (function frame() {
    try {   // 帧内异常：上报 #err、放弃本帧——续排在 finally，一帧出错不冻死画布（2026-07-12 P2）
    const t0 = performance.now();
    const now = stamp();
    const same = !changed(now, sig);
    if (!same) { sig = now; lastChange = t0; }
    if (same && (playingSig.peek() || t0 - lastChange > IDLE_MS) && t0 - lastPaint < IDLE_PAINT_MS) return;   // 空闲且未到保底节拍：整帧跳过
    lastPaint = t0;
    paint();
    markPend();
    const world = worldSig.value, yearNow = yearSig.value;
    times.push(performance.now() - t0);
    if (times.length > 30) times.shift();
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    fps = avg < 0.01 ? "<0.01" : avg.toFixed(2);
    const src = !ctx.lib ? "无图库（只读）" : ctx.source === "folder" ? `📁 ${ctx.folderDir!.name}` : "💾 浏览器图库";
    /* 顶栏保存态 savest（底栏退役：原 ftData 短化——保存态为主文案，来源/图名进 title；
       启动提示 ☂（文件夹重授权/旧档迁移）仍随文案可见）；仅变化时写 DOM。
       可见文案不再写图名（面包屑相邻已有、画布图幅标题第三遍——2026-07-16 审阅③双写），只报来源；图名细节留 title */
    const srcLabel = !ctx.lib ? "内置示例（只读）" : ctx.source === "folder" ? `文件「${ctx.mapId || "—"}」` : `地图「${(ctx.meta || ({} as Meta)).名称 || "未命名"}」`;
    const srcShort = !ctx.lib ? "内置示例（只读）" : ctx.source === "folder" ? "📁 文件夹图库" : "💾 浏览器图库";
    /* 侵蚀计算相位胶囊（可读性三件套之一）：命名的、可见的过程不被读成 bug——
       落定后的换场自此有预告。告警态（冲突/保存失败）在场时让位，警报优先。 */
    const ep = erodePhaseSig.value, pg = erodeProgSig.value;
    const epTxt = saveConflictSig.value || ctx.saveErr ? ""
      : ep === "work" ? "⛰ 侵蚀计算中… · " : ep === "ultra" ? "⛰ 侵蚀精修中" + (pg && pg.total ? " " + pg.done + "/" + pg.total : "") + "… · " : ep === "done" ? "✓ 侵蚀已完成 · " : erodeDownSig.value ? "⚠ 侵蚀计算不可用 · " : tilesDownSig.value ? "⚠ 侵蚀精修不可用 · " : "";
    /* ⚠ 冲突自成一档，不能并进「自动保存失败」那句——那句尾巴写着「随下次改动重试」，
       而冲突态恰恰**不会**重试（守卫短路着，等用户在弹层里决断），并进去就是在说假话。 */
    const ftTxt = epTxt + (readOnlySig.value
      // 只读态压过一切保存文案：这张图不入库，说「已自动保存」或「未保存」都是答非所问
      ? "👁 只读分享 · 不写入图库"
      : saveConflictSig.value
      ? "⚠ 保存已暂停——这张图在别处被改过，请在弹层中选择处置"
      : ctx.saveErr
      /* ⚠ 走 errText 而非直读 .message：真配额下 QuotaExceededError 的 message 是空串，
         直读会退成「存储异常」这句无信息的兜底（2026-08-07 CDP 实测撞出） */
      ? `⚠ 自动保存失败（${errText(ctx.saveErr)}——未落盘，随下次改动重试）`
      : autosave.pending ? "未保存"
      : ctx.savedAt ? `已自动保存 ${String(ctx.savedAt.getHours()).padStart(2, "0")}:${String(ctx.savedAt.getMinutes()).padStart(2, "0")}`
      : srcShort)
      + (ctx.bootNote ? ` · ☂ ${ctx.bootNote}` : "");
    if (ftTxt !== lastFtData) {
      lastFtData = ftTxt;
      $("ftData").textContent = ftTxt;
      $("savest").classList.toggle("dirty", !readOnlySig.value && !!(ctx.saveErr || autosave.pending));
      $("savest").title = readOnlySig.value ? "数据：别人分享来的只读地图（可「↓ 存入我的图库」后编辑）" : `数据：${srcLabel}`;
    }
    const sel = selSig.value, hover = hoverSig.value;
    const selN = selNode(world, sel), selE = selEdge(world, sel), selU = selUnit(world, sel);
    const saveTxt = autosave.pending ? (ctx.saveErr ? "●未保存·上次失败" : "●未保存") : ctx.savedAt ? `已存 ${String(ctx.savedAt.getHours()).padStart(2, "0")}:${String(ctx.savedAt.getMinutes()).padStart(2, "0")}` : "";
    $("hud").textContent =
      `舆图 Chorograph${import.meta.env?.DEV ? " · dev" : ""}\n渲染 ${fps} ms/帧 ｜ 视角 ${ctx.view.lon0.toFixed(2)},${ctx.view.lat0.toFixed(2)} ｜ ${ctx.view.degPerPx.toFixed(4)}°/px ｜ ${world ? fmtWhen(calOf(ctx.meta.calendar), ctx.meta.mapKind === "tactical", yearNow) : "SE" + yearNow}\n` +
      `${world ? `「${ctx.meta.名称 || "世界"}」 ${world.nodes.length} 地点 / ${world.edges.length} 连线 ｜ ` : ""}${src} ｜ ` +
      `${$("hud").dataset.grid || ""} ｜ ${ctx.R ? ctx.R.rendererName() : "渲染器准备中"} ｜ 寻路 ${ctx.routeClient.usingWorker ? "Worker" : "同步回退"}` +
      (saveTxt ? ` ｜ ${saveTxt}` : "") +
      (selN ? `\n★ 选中 ${selN.名称 || selN.id}（Esc 取消）` : selE ? `\n★ 选中连线 ${selE.名称 || selE.from + "→" + selE.to}（Esc 取消）` : selU ? `\n⚔ 选中部队 ${selU.名称 || selU.id}（Esc 取消）` : "") +
      (hover ? `\n▸ ${hover.名称 || hover.id}` : "") +
      (ctx.bootNote ? `\n☂ ${ctx.bootNote}` : "");
      /* 这一帧画成了：把上一帧留下的红条撤掉。⚠ 只撤**自己**写的那条——`#err` 也承载
         启动失败与全局未处理异常，那些不该被一帧成功抹掉（错误条原先只写不清，一次瞬时的
         帧内异常会把红条永久留在界面上，无任何路径清空）。 */
      if (frameErr) { frameErr = false; try { const el = $("err"); if (el) el.textContent = ""; } catch {} }
    } catch (e) {
      frameErr = true;
      try { const el = $("err"); if (el) el.textContent = "⚠ 渲染帧异常：" + String((e as Error).message || e); } catch {}
    } finally {
      requestAnimationFrame(frame);
    }
  })();
}
