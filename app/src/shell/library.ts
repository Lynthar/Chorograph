/* 图库 IO：IndexedDB/文件夹两来源的开图·入库·删除·快照回写、自动保存、
   启动流程（迁移→文件夹重连→深链/开始界面分流）、战术图生成与父子导航、
   图库动作桥（HomePanel/SettingsOverlay 组件经 libActionsSig 调用；库 IO 全在外壳）。 */
import { effect, signal } from "@preact/signals-core";
import { createAutosave, type Autosave } from "../data/autosave.ts";
import { createTabSync, tabMapKey } from "../data/tabsync.ts";
import { openLibrary } from "../data/library.ts";
import { migrateFromLocalStorage, migrateFolderHandle } from "../data/migrate.ts";
import { fsSupported, folderList, folderReadWorldAt, folderWriteWorld, folderCreate, folderRemove, folderMtime, fcachePatch, fcacheRemove }
  from "../data/folder.ts";
import { isStaleError, staleError, type StaleInfo } from "../data/guard.ts";
import { blankWorld, clampWorldBBox, countsOf, normalizeWorld, sampleWorld } from "../core/world.ts";
import { convertGeoJSON, GEO_CAPS, padBBox, scanGeoJSON, type GeoMapping, type GeoNewMap, type GeoResult, type GeoScan } from "../core/geojson.ts";
import { paintStep } from "../core/territory.ts";
import { frameBoxPx, frameFitView, frameView, mapFrame, type FrameRect } from "../core/frame.ts";
import { FAC_PALETTE, outsideCount, pullIntoFrame } from "../app/editops.ts";
import { phasesIn, phasesOf } from "../core/time.ts";
import { validateWorld, formatIssues, spanIssue, worldCap, type Issue, type ValidateResult } from "../core/validate.ts";
import { createTacticalWorld, tacCarried } from "../core/tactical.ts";
import { demActions } from "./demimport.ts";
import { tplOf } from "../core/battlefield.ts";
import { gridGeom } from "../core/grid.ts";
import type { ErodeMode } from "../core/erode.ts";
import { PAPER } from "../render/material.ts";
import { safeName, errText, newId } from "../core/util.ts";
import { exportScaleFit, pngSetDpi } from "../core/png.ts";
import { LINK_MAX, SHARED_TAG_ID, embedShareHtml, packShare, shareHash, unpackShare } from "../core/share.ts";
import { drawLegend } from "../render/legend.ts";
import { layerOn, noteMeasure, pinnedStackH } from "../render/overlay.ts";
import { mayPeak } from "../render/spots.ts";
import { pickBootEntry, planOpen, wantsDeepStart, type OpenSnap } from "./openplan.ts";
import { landWorld } from "./orchestrate.ts";
import { calOf, fmtT, fmtWhen } from "../core/calendar.ts";
import { worldSig, yearSig, selSig, layersSig, libViewSig, libActionsSig,
  playingSig, togglePlay, stopPlay, closeSettings, mutateWorld, replaceWorld, uiPrefsSig,
  showToast, holdToast, toastLow, spotPendSig, spotTableSig, loadStageSig, saveConflictSig, setRailTool, readOnlySig, geoImportSig, ruleFieldSig, erodeDownSig, tilesDownSig, settingsSig, rangeSig, visFailSig, visPendSig, type ExportPlan, type LibActions }
  from "../app/state.ts";
import type { ShellCtx, FolderHandle } from "./ctx.ts";
import { exclusive } from "./singleflight.ts";
import type { DeepLink } from "./deeplink.ts";
import type { Host } from "./host.ts";
import type { TerrainRenderer } from "../render/renderer.ts";
import type { BBox, Meta, World, WorldNode } from "../core/types.ts";
import type { MapEntry } from "../data/library.ts";
import type { FolderMapEntry } from "../data/folder.ts";

declare global {
  /** File System Access API 目录选择器（调用前先 fsSupported() 探测） */
  function showDirectoryPicker(opts?: { mode?: "read" | "readwrite"; id?: string }): Promise<FolderHandle>;
}

/** 仓库根样例世界的未校验 JSON（入库/normalizeWorld 前的原料） */
type SampleWorld = { meta?: Meta } & Record<string, unknown>;

const today = (): string => new Date().toISOString().slice(0, 10);

/** 往链接的文件夹里新建一张没写成时弹的话 */
const folderFailed = (e: unknown): string => `写入文件夹失败：${errText(e)}\n（多半是文件夹的授权失效了，或者磁盘满了）`;

/** 外来数据进图之前的那道闸，每条入口共用：致命项弹框（cant 起头）、返回 null＝不许进；
    提示进控制台（found 起头）并返回——要不要另出轻提示由调用方定 */
function admit(w: unknown, cant: string, found: (n: number) => string): Issue[] | null {
  let v: ValidateResult;
  try { v = validateWorld(w); } catch (e) { alert(`${cant}：\n文件里的数据坏了（${errText(e)}）`); return null; }
  const n = v.warnings.length;
  if (!v.ok) { alert(`${cant}：\n` + formatIssues(v.fatal)); return null; }
  if (n) console.warn(`${found(n)}：\n` + formatIssues(v.warnings));
  return v.warnings;
}
/** 轻提示上的「查看」：多行的数据提示一条条列在弹框里。没有可列的＝不出这个钮 */
const viewList = (blocks: { name: string; lines: string }[]) => {
  const text = blocks.filter(b => b.lines).map(b => `「${b.name}」\n${b.lines}`).join("\n\n");
  return text ? { action: { label: "查看", run: () => alert(text) } } : {};
};

export interface LibraryIO {
  autosave: Autosave;
  /** 启动：开库→迁移→文件夹重连→（#sample 夹具｜dev 播种）→深链直达或开始界面 */
  boot(): Promise<void>;
  /** 挂图库动作桥 + 关页/切后台落盘钩子 */
  bindLib(): void;
  /** 顶栏 ⌂：停播放、落盘当前图（含缩略图/视角/纪年），回图库 */
  goHome(): Promise<void>;
  hideHome(): void;
  refreshLib(): Promise<void>;
  openParentMap(): Promise<boolean>;
  openTacmap(ev: WorldNode): Promise<boolean>;
  genTactical(ev: WorldNode, dia?: number | null, erode?: ErodeMode): Promise<boolean>;
}

export function createLibraryIO(ctx: ShellCtx, dl: DeepLink, host: Host): LibraryIO {
  const { canvas, ov } = ctx;
  /* 多标签提醒：同一张图被两个标签开着时互相告知（协议在 data/tabsync.ts）。
     只提醒不拦截——图库写入仍是整份覆盖，两边各自保存依旧会互相吃掉改动。 */
  const bc = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("yutu-tabs");
  const tabs = createTabSync(
    newId("t"),
    m => { if (bc) bc.postMessage(m); },
    t => showToast(t, { err: true })
  );
  if (bc) bc.onmessage = e => tabs.receive(e.data);
  /* 还有改动没落盘时离开页面（关标签、跳走、刷新）先拦一下，浏览器弹自带的确认框，框开着时页面停住。
     写在弹框之前交出去（leaveWrite），点了离开旧页剩下的那点时间也够它落盘；走不了那条就照旧先读后写。
     只在脏的时候挂着：常挂的 beforeunload 会让有的浏览器不把页面收进往返缓存 */
  const leaveGuard = (e: BeforeUnloadEvent): void => { if (!leaveWrite()) void autosave.flush(); e.preventDefault(); e.returnValue = true; };
  const viewSnap = () => ({ view: { lon0: ctx.view.lon0, lat0: ctx.view.lat0, degPerPx: ctx.view.degPerPx }, year: yearSig.peek() });
  /* 离页那一刻不读版本号就写（lib.saveNow）：页面停住之后，先读后写的回调等不到。不读就不知道别处写没写过，
     所以收到过别的标签存这张图的广播、冲突未决、写失败过、只读、文件夹图库都不走这条。返回 false＝没写 */
  function leaveWrite(): boolean {
    const w = worldSig.peek(), lib = ctx.lib;
    if (!w || !lib || !ctx.mapId || ctx.source !== "browser" || readOnlySig.peek() || saveConflictSig.peek() || ctx.saveErr
        || tabs.savedElsewhere() || !autosave.pending) return false;
    const p = lib.saveNow(ctx.mapId, w, viewSnap());
    if (!p) return false;
    tabs.saved();   // 这一刻就广播：等写完再发，页面可能已经没了，别的标签离页时就会拿旧的一份盖上来
    autosave.adopt(p.then(ver => { ctx.baseVer = ver; ctx.savedAt = new Date(); ctx.saveErr = null; }));
    return true;
  }
  const autosave = createAutosave(async () => {
    const w = worldSig.peek();
    /* 这三种本就没有落盘一说，返回不算谎报：没开图＝无事可存；图库打不开与只读分享图
       都从不置 savedAt，底栏落到来源名（「内置示例（只读）」/「👁 只读分享」）而非「已自动保存」。 */
    if (!w || !ctx.lib || readOnlySig.peek()) return;
    /* 孤图：切库或删掉当前图后 mapId 作废，而这张图还在内存里。⚠ 同下面冲突分支之规，
       只能抛不能 return——return＝pending 归零＝底栏回落旧「已自动保存」，且 leaveCurrent 只认
       pending，会把之后的改动当没脏一并换掉。现下被图库面板关住而看不见，但不变量得先立着。 */
    if (!ctx.mapId) throw new Error("这张地图已不在当前图库里");
    /* 未决冲突：不再撞库（每 600ms 白跑一次往返没意义）。⚠ 只能抛不能 return——
       return＝pending 归零＝顶栏谎报「已自动保存」，而改动其实还困在内存里。 */
    const pend = saveConflictSig.peek();
    if (pend) throw staleError({ base: pend.base, cur: pend.cur });
    const snapV = viewSnap();
    if (ctx.source === "folder" && ctx.folderDir) {
      // 写失败不再静默：抛给 autosave 的失败路径→底栏红字+保持●未保存（审计「假已保存」修复）
      const mtime = await folderWriteWorld(ctx.folderDir, ctx.mapId, w, ctx.baseVer);
      ctx.baseVer = mtime;   // 不更新基准＝下次守卫拿旧 mtime 比新文件，会自己拦自己
      fcachePatch(ctx.fcache, ctx.folderDir.name, ctx.mapId, { name: (w.meta || ({} as Meta)).名称 || ctx.mapId, counts: countsOf(w), mtime: mtime ?? Date.now(), ...snapV });
      ctx.lib.kvSet("foldercache", ctx.fcache).catch(() => {});
      ctx.savedAt = new Date(); ctx.saveErr = null;
    } else {
      ctx.baseVer = await ctx.lib.save(ctx.mapId, w, snapV, undefined, ctx.baseVer);
      ctx.savedAt = new Date(); ctx.saveErr = null;
    }
    tabs.saved();   // 落盘成功才广播（失败路径在上面就抛了）
  }, 600, e => {
    if (isStaleError(e)) { noteConflict(e.stale); return; }   // 守卫拦下≠存储故障，走冲突弹层
    /* 首次失败给 toast 逃生门（导出 JSON）；持续失败只保持顶栏 savest 朱点，不刷屏 */
    const first = !ctx.saveErr;
    ctx.saveErr = e as { message?: unknown };
    if (first) showToast("自动保存失败——改动仍在内存，建议立即导出 JSON 备份", {
      err: true, action: { label: "导出 JSON", run: () => libActions.exportCurrent() }
    });
  }, dirty => { if (dirty) addEventListener("beforeunload", leaveGuard); else removeEventListener("beforeunload", leaveGuard); });

  /* 离图闸（2026-08 审查修正）：save 的失败被 autosave 吞成 pending（flush 永不 reject，契约见
     data/autosave 头注），而换图/切库原先无条件继续换世界＝把「自动保存失败」静默升级成「丢改动」。
     判据一条：flush 之后仍 pending＝上一次写失败（在途与 600ms 内的新触碰都被 flush 内联写掉）。 */
  async function leaveCurrent(): Promise<boolean> {
    await autosave.flush();
    if (!autosave.pending || !ctx.mapId || !worldSig.peek()) return true;
    return confirm("当前地图还有未保存的改动，且自动保存失败（存储可能已满或文件夹权限失效）。\n仍要离开并丢弃这些改动吗？\n（可先点「取消」，用 ⚙ 设置 →「💾 导出 JSON」抢救一份。）");
  }

  /* 守卫拦下写入：弹冲突弹层让用户决断。底栏同时保持●未保存＋红字——改动确实还在内存里，
     不许显示成已保存。弹层置位期间自动保存不再尝试写入（见上面的短路）。 */
  function noteConflict(info: StaleInfo): void {
    ctx.saveErr = { message: "与另一处的改动冲突——保存已暂停" };
    if (saveConflictSig.peek()) return;   // 已在待决：不重复弹（同 tabsync「每张图只提醒一次」之规）
    const w = worldSig.peek();
    saveConflictSig.value = {
      name: (w && (w.meta || ({} as Meta)).名称) || "未命名",
      base: info.base, cur: info.cur,
      onOverwrite() {
        /* 「仍然覆盖」＝接受库里现在的版本号作为本标签的新基准，守卫自然放行。
           不给 save 开 force 旗标：少一个特例，也少一条能被误用的路径。 */
        ctx.baseVer = info.cur;
        saveConflictSig.value = null; ctx.saveErr = null;
        autosave.flush();
      },
      onCopy() { saveAsCopy(); },
      onExport() { libActions.exportCurrent(); }
    };
  }

  /* 「另存为副本」：把内存里这一份写成新图并切过去——两边改动都不丢，是这个局面里唯一零损失的出口。
     正因为是唯一的零损失出口，它的失败路径要比别处更实：**建副本之前一律不动内存**（改名只改到
     交给 create 的浅拷贝上），于是任何一步失败时内存一字未动——不留幽灵撤销步，也不会让随后的
     「仍然覆盖」把一个改过名的世界写回原图（冲突未决时 pointer 的 keydown 整段让位，Ctrl+Z
     根本撤不掉那次改名，遮罩也盖住了顶栏撤销钮）。
     副本建成之后才改内存名，好让 openMapById 开头那次 flush 落在副本上时内容与库里逐字一致。 */
  let copying = false;   // 重入闸：弹层按钮无 disabled 态，在一个「卡住了」的不可关闭弹层上双击很常见
  async function saveAsCopy(): Promise<void> {
    const w0 = worldSig.peek();
    if (!w0 || !ctx.lib || copying) return;
    copying = true;
    const 副本名 = ((w0.meta || ({} as Meta)).名称 || "未命名") + "（副本）";
    const named = { ...w0, meta: { ...(w0.meta || ({} as Meta)), 名称: 副本名 } } as World;
    let id: string | null = null, ver: number | null = null;
    try {   // ── 第一段：建副本。到这一段结束为止，失败＝内存与两张图都原封不动 ──
      if (ctx.source === "folder" && ctx.folderDir) {
        const fn = await folderCreate(ctx.folderDir, named, (f, p) => { fcachePatch(ctx.fcache, ctx.folderDir!.name, f, p); });
        ctx.lib.kvSet("foldercache", ctx.fcache).catch(() => {});
        id = fn; ver = await folderMtime(ctx.folderDir, fn);
      } else {
        const en = await ctx.lib.create(named);
        id = en.id; ver = en.updatedAt;
      }
    } catch (e) {
      // 配额超限 / structured-clone 失败 / 事务中止各是一回事，归成一句无信息的「失败」等于没说
      showToast("另存副本失败：" + errText(e), { err: true });
      return;
    } finally { copying = false; }
    /* ── 第二段：切图。副本**已经建成**，用户的数据从这里起就是安全的——这一段再出错也不许
       报「另存副本失败」（那是假话），而且弹层已关、三选一的界面回不去了。 ── */
    mutateWorld(w => { w.meta.名称 = 副本名; });   // 内存跟上副本名（可撤销；此时冲突已可清）
    ctx.mapId = id; ctx.baseVer = ver;
    saveConflictSig.value = null; ctx.saveErr = null;
    const ok = await openMapById(id).catch(() => false);
    showToast(ok ? "已另存为副本　对方的改动原样留在原图"
                 : "副本已建好，但打开失败——请从图库里打开它", { err: !ok });
  }

  /* ================= 只读分享 ================= */
  /* 两条入口同一道闸：导出的只读网页把整份 JSON 内嵌在 #sharedWorld 里（无长度限制），
     分享链接把它压进 #d=（core/share）。两者都是**别人给的数据**，与存档同级不可信。 */
  async function readShared(): Promise<unknown | null> {
    const tag = typeof document === "undefined" ? null : document.getElementById(SHARED_TAG_ID);
    const inline = tag && tag.textContent;
    if (inline) {
      try { return JSON.parse(inline); }
      catch (e) { alert("这份只读网页里的地图数据已损坏：" + errText(e)); return null; }
    }
    if (!dl.wantData) return null;
    try { return JSON.parse(await unpackShare(dl.wantData)); }
    catch (e) {
      // 失败要响：不说话的话，用户只会看见「点开分享链接却进了自己的图库」
      alert(`这条只读分享链接打不开：${errText(e)}\n（链接可能被聊天软件截断——请让对方改发「只读网页」文件）`);
      return null;
    }
  }
  /** 只读分享直达：校验通过即开图并落只读态（不入库、不自动保存）。返回 false＝按常规启动继续 */
  async function bootShared(): Promise<boolean> {
    const raw = await readShared();
    if (!raw) return false;
    /* 提示不出轻提示：只读页的读者改不了数据 */
    if (admit(raw, "这份只读分享的数据无法载入", n => `只读分享有 ${n} 条数据提示`) == null) return false;
    await openDirect(raw, () => { readOnlySig.value = true; });
    return true;
  }

  /** 取 #sample= 指的那份并过闸；取不到或进不得＝null。提示不出轻提示：示例入口载的多是旧档，每次开图弹一遍是噪音 */
  async function fetchSample(file: string): Promise<SampleWorld | null> {
    let s: SampleWorld | null = null;
    try { const r = await fetch("../" + file, { cache: "no-store" }); if (r.ok) s = await r.json() as SampleWorld; } catch (e) { /* file:// 等 */ }
    return s && admit(s, `「${file}」无法载入`, n => `载入「${file}」有 ${n} 条提示`) != null ? s : null;
  }
  /* #sample=<file>：从仓库根取指定世界 json，按名称去重（已存在则开，否则建后开）——战术夹具/演示用 */
  async function bootSample(file: string): Promise<boolean> {
    const s = await fetchSample(file);
    if (!s) return false;
    const nm = ((s.meta || ({} as Meta)).名称) || "";
    const es = await listMaps();
    const ex = nm && es.find(e => e.name === nm);
    if (ex) return openMapById(ex.id);
    if (ctx.source === "folder" && ctx.folderDir) {
      let fn: string;
      try { fn = await folderCreate(ctx.folderDir, s, (f, p) => { fcachePatch(ctx.fcache, ctx.folderDir!.name, f, p); }); }
      catch (err) { alert(folderFailed(err)); return false; }
      ctx.lib!.kvSet("foldercache", ctx.fcache).catch(() => {});
      return openFolderMap(fn);
    }
    /* ⚠ 同 importWorld / genTactical 之规，这是同族的第四个入口。原先这条 await 裸奔：配额满时
       它把 boot() 一起掀翻，由 main.ts 的兜底 try 接住——界面停在「启动中…」、红条只有一句
       DOMException 原文、连图库都进不去（2026-08-07 CDP 实测）。返回 false 即优雅降级：
       boot 自会往下走到 listMaps → showHome()，用户至少落回图库。 */
    let e: Awaited<ReturnType<NonNullable<typeof ctx.lib>["create"]>>;
    try { e = await ctx.lib!.create(s); }
    catch (err) {
      alert(`「${file}」入库失败：${errText(err)}\n（浏览器存储可能已满——可先删掉几张地图，或改用「📁 链接文件夹」）`);
      return false;
    }
    return openBrowserMap(e.id);
  }
  function setWorld(w: unknown, id: string | null, snap: OpenSnap | null | undefined): void {
    const p = planOpen(w, snap, dl);   // 年份/视角决策全在纯函数（openplan.test.ts 锁语义），此处只落地
    landWorld(ctx, p.world, id, p.year);   // 批落地（orchestrate.ts；重建计数护栏与此共用同一函数）
    /* 换图＝旧基准作废。真值由各开图路径在本函数**之后**写入；漏写就退化成 null＝守卫放行，
       失败方向落在「不拦」这一侧（误拦会把用户锁在存不进去的死局里，比漏拦更伤）。 */
    ctx.baseVer = null;
    /* 保存态同理：留着＝新图报上一张的「已自动保存 HH:MM」或保存失败；丢弃离开的那笔也不再算没落盘 */
    ctx.savedAt = null; ctx.saveErr = null; autosave.dispose();
    const foot = document.getElementById("ftCoord");   // 底栏的光标读数同理：光标再动之前没有读数
    if (foot) foot.textContent = "经纬度 —";
    /* 冲突同属「上一张图的事」：待决的 onOverwrite 闭包里记的是**旧图**的版本号，留到新图上
       就会把它写进新图的基准。今天没有在冲突未决时切图的路径，但这条与清基准是同一个道理。 */
    saveConflictSig.value = null;
    tabs.setMap(tabMapKey(ctx.source, ctx.mapId));   // 向别的标签打招呼（同图即互相提醒）
    /* 缩放恒带上（没给就取当前的：深链写的或上一张图的），好钳到这张图的放大上限 */
    const v = p.view;
    host.setView({ lon0: v.lon0, lat0: v.lat0, degPerPx: v.degPerPx ?? ctx.view.degPerPx }, v.home ? "center" : "fit");
    dl.urlView = dl.urlYear = false;      // URL 直达只压制首次打开
    host.rebuildIfNeeded(); refreshLib();   // 兜底（正常已在批末建过、键相符＝零开销）
    outside = p.world.meta;
  }
  /* 与刚打开的这张图有关的回执，都等它显示出来（加载页撤掉）再说：先是开图的人自己的（导入汇总、数据提示），后是图廓外的
     点对象这一条——它等加载页撤掉、也不在图库页上，再让出一拍给前者。outside＝还没说过的那张图 */
  let outside: Meta | null = null;
  const shown = (): boolean => !loadStageSig.peek() && !ctx.libOpen;
  function noteOutside(): void {
    const m = outside;
    if (!m || !shown()) return;
    outside = null;
    setTimeout(() => toastLow(() => {
      const cur = worldSig.peek();
      if (!cur || cur.meta !== m || readOnlySig.peek()) return;   // 等的时候换了图就不说；只读的读者改不了
      if (!shown()) { outside = m; return; }                      // 又回了图库：再回到图上时说
      const n = outsideCount(cur);
      if (n) showToast(`${n} 个对象在图幅外，被图廓外的纸盖住、也点不到`,
        { action: { label: "移到图廓边上", run: () => mutateWorld(pullIntoFrame) } });
    }), 0);
  }
  loadStageSig.subscribe(noteOutside);
  /* 切图/离开前把视角与纪年快照回写（浏览器库→条目；文件夹库→foldercache）。只读演示（#ro=1）不写图库 */
  function snapView(): void {
    if (!ctx.lib || !ctx.mapId || readOnlySig.peek()) return;
    const snap = viewSnap();
    if (ctx.source === "folder" && ctx.folderDir) {
      fcachePatch(ctx.fcache, ctx.folderDir.name, ctx.mapId, snap);
      ctx.lib.kvSet("foldercache", ctx.fcache).catch(() => {});
    } else if (ctx.source === "browser") {
      ctx.lib.patchEntry(ctx.mapId, snap, false).catch(() => {});
    }
  }
  /* —— 开图加载舞台：步进 0 读取存档→1 侵蚀计算（等到地形全部算完，terrainReady）→2 显示。
     paintFrame=让浏览器真画一帧（双 rAF），保证舞台先上屏再进同步重活（setWorld 里的网格重建）；
     后台标签 rAF 不跑（深链在后台标签启动时），setTimeout 兜底防开图悬死。总时长不足则补到
     ~450ms（一闪而过比没有更糟，防闪烁语义）；失败/成功一律 finally 收场（组件自带淡出）。 */
  const paintFrame = (): Promise<void> => new Promise(r => {
    let done = false;
    const fin = (): void => { if (!done) { done = true; r(); } };
    requestAnimationFrame(() => requestAnimationFrame(() => fin()));
    setTimeout(fin, 120);
  });
  const stageStep = (step: number, name?: string): void => {
    const cur = loadStageSig.peek();
    loadStageSig.value = { name: name || (cur ? cur.name : "…"), step };
  };
  /* 开图之后等地形全部算完、渲染器也到手（host.settled：中尺度、工作档、精修、全图的块、着色器）再撤加载页——进图即终态。
     back＝加载页上出「返回图库」：点了就不等，图已载入、后台照算。返回 false＝用户点了返回 */
  let unfinished = false;   // 点了返回、地形还没算完：再从图库回到图上要重新盖上加载页（backToMap）
  function terrainReady(back: boolean): Promise<boolean> {
    return new Promise(res => {
      let done = false;
      const fin = (ok: boolean): void => { if (!done) { done = true; res(ok); } };
      const cur = loadStageSig.peek();
      if (back && cur) loadStageSig.value = { ...cur, back: () => { unfinished = true; fin(false); } };
      void host.settled().then(() => { unfinished = false; fin(true); });
    });
  }
  /** 不经图库的开图（只读分享、没有图库时的示例）：同样等算完才撤加载页；没有图库可回，不出返回钮。after 紧跟 setWorld 同步跑 */
  async function openDirect(w: unknown, after?: () => void): Promise<void> {
    const t0 = performance.now();
    stageStep(1, ((w as { meta?: Meta } | null)?.meta || ({} as Meta)).名称 || "未命名");
    try {
      await paintFrame();
      setWorld(w, null, null);
      after?.();
      await terrainReady(false);
      await stageFinish(t0);
    } finally { loadStageSig.value = null; }
  }
  /** 盖上加载页等当前这张图算完（改图幅由 host 经 ctx.onReframe 报来，回到没算完的图见 backToMap），点「返回图库」就不等。
      加载页已经盖着（开图流程里）就不另起 */
  async function reframeStage(): Promise<void> {
    if (loadStageSig.peek()) return;
    const t0 = performance.now();
    stageStep(1, ctx.meta.名称 || "未命名");
    try {
      if (!(await terrainReady(true))) { showHome(); return; }
      await stageFinish(t0);
    } finally { loadStageSig.value = null; }
  }
  async function stageFinish(t0: number): Promise<void> {
    stageStep(2);
    await paintFrame();                        // 帧循环按新世界/纪年画一帧（时段过滤生效）
    const dt = performance.now() - t0;
    if (dt < 450) await new Promise(r => setTimeout(r, 450 - dt));
  }
  async function openBrowserMap(id: string): Promise<boolean> {
    const t0 = performance.now();
    const ent = libViewSig.peek().entries.find(e => e.id === id);
    stageStep(0, (ent && ent.name) || "读取中");
    try {
      if (!(await leaveCurrent())) return false;
      /* ⚠ 世界与版本必须一趟读出（getWorldAt 同事务）：先读内容、再单独读版本，中间隔着
         paintFrame 的一帧——另一处若恰在这段窗口里落盘，基准就比快照新，此后每次保存都过守卫，
         把基于旧快照的内容整份写回去。偏差方向恒定落在「漏拦」这侧，正是守卫要拦的那类。 */
      const got = await ctx.lib!.getWorldAt(id);
      const w = got.world;
      if (!w) { alert("这张地图的数据无法读取（可能已损坏）。"); return false; }
      stageStep(1, (w.meta || ({} as Meta)).名称 || (ent && ent.name) || "未命名");
      await paintFrame();
      snapView();
      setWorld(w, id, got.entry);
      ctx.baseVer = got.entry ? got.entry.updatedAt : null;   // 与内容同源（须在 setWorld 之后，它会清空基准）
      ctx.lib!.kvSet("lastMap", id).catch(() => {});
      hideHome();
      if (!(await terrainReady(true))) { showHome(); return true; }
      await stageFinish(t0);
      return true;
    } finally { loadStageSig.value = null; }
  }
  async function openFolderMap(fn: string): Promise<boolean> {
    const t0 = performance.now();
    stageStep(0, fn);
    try {
      if (!(await leaveCurrent())) return false;
      const got = await folderReadWorldAt(ctx.folderDir!, fn);   // 同一个 File 出内容与 mtime（同上之由）
      const w = got.world;
      if (!w) { alert("无法读取该地图文件（可能已被移动、改名或损坏）。"); return false; }
      /* 文件夹里的文件可被外部软件或同步替换，与导入同一道闸；提示不出轻提示：开图不是写手在改 */
      if (admit(w, `「${fn}」无法打开`, n => `打开「${fn}」有 ${n} 条提示`) == null) return false;
      stageStep(1, (w.meta || ({} as Meta)).名称 || fn);
      await paintFrame();
      snapView();
      setWorld(w, fn, (ctx.fcache[ctx.folderDir!.name] || {})[fn]);
      ctx.baseVer = got.mtime;   // 与内容同源（须在 setWorld 之后，它会清空基准）
      hideHome();
      if (!(await terrainReady(true))) { showHome(); return true; }
      await stageFinish(t0);
      return true;
    } finally { loadStageSig.value = null; }
  }
  /* 开始界面显隐（v0.14 showHome/hideHome）：开=刷新列表，关=回当前图 */
  function showHome(): void { ctx.libOpen = true; refreshLib(); }
  function hideHome(): void { if (ctx.libOpen) { ctx.libOpen = false; refreshLib(); } }
  /** 从图库回到当前这张图（「返回当前地图」与 Esc）：它还没算完就重新盖上加载页——进图即终态 */
  function backToMap(): void { hideHome(); if (unfinished) void reframeStage(); noteOutside(); }
  const openMapById = (id: string): Promise<boolean> => (ctx.source === "folder" ? openFolderMap(id) : openBrowserMap(id));
  let listErr: string | null = null;   // 文件夹这次没列完的原因（listMaps 写）；null＝列完了
  async function listMaps(): Promise<(MapEntry | FolderMapEntry)[]> {
    listErr = null;
    if (ctx.source === "folder" && ctx.folderDir) {
      const { maps, err } = await folderList(ctx.folderDir, ctx.fcache[ctx.folderDir.name] || {}, (fn, p) => {
        fcachePatch(ctx.fcache, ctx.folderDir!.name, fn, p);
        ctx.lib!.kvSet("foldercache", ctx.fcache).catch(() => {});
      });
      if (err != null) listErr = errText(err);
      return maps;
    }
    return ctx.lib ? ctx.lib.list() : [];
  }
  /* 图库视图刷新：把外壳库状态灌进 libViewSig，Preact 图库组件据此渲染
     （取代旧 renderLib 的 innerHTML 拼装；库列表条目/来源/当前图高亮全走信号）。 */
  async function refreshLib(): Promise<void> {
    const entries = ctx.lib ? await listMaps() : [];
    libViewSig.value = { error: libErr ?? listErr, open: ctx.libOpen, source: ctx.source, folderName: ctx.folderDir ? ctx.folderDir.name : null,
      fsSupported: fsSupported(), mapId: ctx.mapId, entries };
  }
  let libErr: string | null = null;   // 图库打不开的原因（boot 写）
  /** 图库打不开时建图与导入都存不进去：说出原因、返 false */
  function libReady(): boolean {
    if (!ctx.lib) alert(`图库打不开，新建和导入都存不进去：${libErr}`);
    return !!ctx.lib;
  }
  /** 校验 → 入库，不打开。返回新图的 id 与校验提示；没入库＝null，已 alert */
  async function storeWorld(w: unknown, srcName: string): Promise<{ id: string; odd: Issue[] } | null> {
    if (!libReady()) return null;
    const odd = admit(w, `「${srcName}」无法导入`, n => `导入「${srcName}」有 ${n} 条提示`);
    if (odd == null) return null;
    if (ctx.source === "folder") {
      let fn: string;
      try { fn = await folderCreate(ctx.folderDir!, w, (f, p) => { fcachePatch(ctx.fcache, ctx.folderDir!.name, f, p); }); }
      catch (e) { alert(folderFailed(e)); return null; }
      ctx.lib!.kvSet("foldercache", ctx.fcache).catch(() => {});
      return { id: fn, odd };
    } else {
      /* ⚠ 入库失败必须说话：此前直接 await create()，配额满时这条 promise 无人接——点「创建此地图」
         或示例按钮界面纹丝不动、零反馈，终结为一条 unhandledrejection；而文件夹分支同一
         动作是有 alert 的。同一个动作在两个来源下响与不响不该不对称。 */
      try { return { id: (await ctx.lib!.create(w)).id, odd }; }
      catch (e) { alert(`「${srcName}」入库失败：${errText(e)}\n（浏览器存储可能已满——可先删掉几张地图，或改用「📁 链接文件夹」）`); return null; }
    }
  }
  /** 打开刚入库的那张。打开的过程出错时图已经在图库里：说的是打不开，不能说成没导入 */
  async function openStored(id: string, srcName: string): Promise<boolean> {
    let ok = false;
    try { ok = await openMapById(id); }
    catch (e) { alert(`「${srcName}」已经存进图库，但打开失败：${errText(e)}\n可以在图库页再打开它。`); }
    if (!ok) refreshLib();   // 没切过去（出错，或不肯丢下当前图没存上的改动）：图库页也要列出新的这张
    return ok;
  }
  /** 校验 → 入库 → 打开。返回新图的 id（没入库＝null，已 alert）；打开是否成功由调用方看 ctx.mapId */
  async function importWorld(w: unknown, srcName: string): Promise<string | null> {
    const got = await storeWorld(w, srcName);
    if (!got) return null;
    await openStored(got.id, srcName);
    if (got.odd.length) showToast(`「${srcName}」有 ${got.odd.length} 条数据提示`, viewList([{ name: srcName, lines: formatIssues(got.odd) }]));
    return got.id;
  }

  /** 新建：入库并打开。战场模板图先把地形底稿生成出来再入库（Worker 里算，加载页盖着）；没生成成功就不建这张图——
      带着模板键而没有底稿的图打开是整幅平原，设置里却写着模板。没成功时按刚填的参数重开新建面板（点创建时面板已关）。
      note＝面板上有框被收过时的说明：没离焦就点创建的，那句话随面板一起关掉，得在这里说 */
  async function createNew(w: World, note?: string): Promise<void> {
    const again = (): void => { settingsSig.value = { mode: "create", token: (settingsSig.peek() || { token: 0 }).token + 1, from: w.meta }; };
    if (!libReady()) { again(); return; }
    const name = (w.meta || ({} as Meta)).名称 || "新地图";
    const store = async (): Promise<void> => { if (!(await importWorld(w, name))) again(); else if (note) showToast(`已创建「${name}」　⚠ ${note}`); };
    if (!tplOf(w.meta) || w.terrainSnap) { await store(); return; }
    loadStageSig.value = { name, step: 0, first: "生成地形" };
    try {
      await paintFrame();
      const r = await ctx.routeClient.template(w.meta, gridGeom(w.meta));
      if (!r) {
        alert("按模板生成地形没有成功，这张图没有创建。\n可以换一颗种子再试，或把地形初稿改成「空白平原」。");
        again();
        return;
      }
      w.terrainSnap = r.snap; w.edges = r.edges;
      await store();
    } finally { loadStageSig.value = null; }
  }

  /* ================= GeoJSON 导入 ================= */
  /* 点→地点 · 线→连线 · 面→涂域与/或边界折线。扫描完先开弹层定字段映射，
     再按落点分两条路：新建一张图走 importWorld，并入当前图走 mutateWorld＝一步撤销。
     ⚠ 数据只在本机转换——外部历史地理数据多禁再分发，一个字节都不进图库以外的地方。 */
  function applyGeo(w: World, r: GeoResult): void {
    // 逐个 push 不用展开传参：六万个要素铺成实参会撞调用栈上限
    for (const n of r.nodes) w.nodes.push(n);
    for (const e of r.edges) w.edges.push(e);
    for (const f of r.newFactions) w.factions.push(f);
    for (const p of r.paintAdd) {
      const f = w.factions.find(x => String(x.id) === p.fid);
      if (f) f.paint = (f.paint || []).concat(p.layers);
    }
  }
  /* 回执要报实得数量：静默导进去零个，比报错更难查。odd＝这一批过闸时的提示，与转换的提示一起进「查看」。
     起讫相同在外部数据里常见（只存在一年的写成起讫同年），导进来永远看不见，故这一句直接进回执 */
  function geoReceipt(r: GeoResult, srcName: string, odd: Issue[]): void {
    const paint = r.paintAdd.flatMap(p => p.layers), layers = paint.length;
    const never = [...r.nodes, ...r.edges, ...paint].filter(o => spanIssue(o, String)).length, hints = Math.max(never, odd.length) + r.notes.length;   // 清单到五十条就折叠，条数得另数
    const view = viewList([{ name: srcName, lines: [formatIssues(odd), ...r.notes].filter(Boolean).join("\n") }]);
    const parts: string[] = [];
    if (r.nodes.length) parts.push(`${r.nodes.length} 个地点`);
    if (r.edges.length) parts.push(`${r.edges.length} 条连线`);
    if (layers) parts.push(`${layers} 层涂域`);
    if (r.notes.length) console.warn(`导入「${srcName}」的提示：\n` + r.notes.join("\n"));
    if (!parts.length) { showToast(`「${srcName}」没有导入任何内容`, { err: true, ...view }); return; }
    showToast(`已导入 ${parts.join("、")}` + (hints ? `　⚠ ${never ? `其中 ${never} 项起讫相同或倒置，任何时刻都不会出现　` : ""}共 ${hints} 条提示` : ""), view);
  }

  async function newMapFromGeo(scan: GeoScan, map: GeoMapping, neu: GeoNewMap, srcName: string): Promise<void> {
    /* 只认文件里的坐标越线：四周加的余量过了 180° 只是收回来，要素还在图里 */
    const { lonMin, lonMax } = scan.bbox!, over = 1e-6;
    if (lonMin < -180 - over || lonMax > 180 + over) {
      alert(`「${srcName}」没有导入：文件里的经度是 ${+lonMin.toFixed(2)} ~ ${+lonMax.toFixed(2)}，球面图只收 -180 ~ 180，跨 180° 经线的图幅不支持。\n`
        + "先在 GIS 软件里把经度换成 -180 ~ 180、只留经线一侧的要素，再导入；坐标是米的投影坐标要先换成经纬度。");
      return;
    }
    /* 地形留白（不是 auto）：真实地理数据底下再摇一张程序化大陆，两套地形谁也不认谁 */
    const bb: BBox = clampWorldBBox("sphere", padBBox(scan.bbox!, 0.05));
    const w = blankWorld({ 名称: srcName.replace(/\.(geo)?json$/i, "") || "导入的地图", worldModel: "sphere", planetRadiusKm: neu.radiusKm, calendar: neu.calendar, terrain: "plain", bbox: bb },
      new Date().toISOString().slice(0, 10));
    w.meta.说明 = `由 ${srcName} 导入`;
    const r = convertGeoJSON(scan, map, {
      meta: w.meta, frame: mapFrame(w.meta), pd: paintStep(w.meta), palette: FAC_PALETTE,
      existingIds: new Set<string>(), factionByName: new Map<string, string>(), caps: GEO_CAPS
    });
    applyGeo(w, r);
    const got = await storeWorld(w, srcName);
    if (!got) return;   // 没建成（它自己报过错）：不能再报「已导入」
    await openStored(got.id, srcName);
    geoReceipt(r, srcName, got.odd);
  }

  async function mergeGeo(scan: GeoScan, map: GeoMapping, srcName: string): Promise<void> {
    const cur = worldSig.peek();
    if (!cur) { alert("当前没有打开的地图。"); return; }
    if (readOnlySig.peek()) { showToast("这是只读分享的地图，未作改动　可先「↓ 存入我的图库」再编辑"); return; }
    const ids = new Set<string>(), byName = new Map<string, string>();
    for (const f of cur.factions) { ids.add(String(f.id)); if (f.名称) byName.set(String(f.名称), String(f.id)); }
    for (const n of cur.nodes) ids.add(String(n.id));
    for (const e of cur.edges) ids.add(String(e.id));
    for (const u of cur.units || []) ids.add(String(u.id));
    for (const d of cur.decor || []) ids.add(String(d.id));
    /* 先算完再改世界：栅格化若在 mutateWorld 里抛，撤销栈会留下一步半成品 */
    const r = convertGeoJSON(scan, map, {
      meta: cur.meta, frame: mapFrame(cur.meta), pd: paintStep(cur.meta), palette: FAC_PALETTE,
      existingIds: ids, factionByName: byName, caps: GEO_CAPS
    });
    /* 并入前按**最终产物**过导入闸的量级上限：GEO_CAPS 只管单次转换的输入，与库里已有的加起来超过 validateWorld
       的上限，就会存出一张自己再也导不回来的图（20 万零 1 个地点实测） */
    const over = ([["nodes", cur.nodes.length + r.nodes.length], ["edges", cur.edges.length + r.edges.length],
      ["factions", cur.factions.length + r.newFactions.length]] as const).find(([k, n]) => n > worldCap(k));
    if (over) { alert(`并入后 ${over[0]} 将有 ${over[1]} 项，超出单张图 ${worldCap(over[0])} 项的上限——这批数据请「新建一张图」或分批并入。`); return; }
    /* 带进来的这一批当一份小存档过同一道闸：只看这一批，不念当前图原有的问题 */
    const odd = admit({ meta: { bbox: mapFrame(cur.meta) }, nodes: r.nodes, edges: r.edges, factions: r.paintAdd.map(p => ({ id: p.fid, paint: p.layers })) },
      `「${srcName}」无法并入`, n => `并入「${srcName}」有 ${n} 条提示`);
    if (odd == null) return;
    mutateWorld(w => applyGeo(w, r));
    geoReceipt(r, srcName, odd);
  }

  async function openGeoImport(file: File, from: "lib" | "map"): Promise<void> {
    let raw: unknown;
    try { raw = JSON.parse(await file.text()); }
    catch (e) { alert(`「${file.name}」不是有效 JSON：${errText(e)}`); return; }
    const scan = scanGeoJSON(raw, GEO_CAPS);
    if (!scan.features.length || !scan.bbox) {
      alert(`「${file.name}」里没有可用的 GeoJSON 要素。\n认 FeatureCollection、单个 Feature、裸几何三种写法。`);
      return;
    }
    const cur = worldSig.peek();
    geoImportSig.value = {
      srcName: file.name, scan,
      canMerge: !!cur && !readOnlySig.peek(),
      curName: (cur && cur.meta.名称) || "当前地图",
      defaultTarget: from === "map" ? "merge" : "new",
      onApply(m, into) {
        (into === "merge" ? mergeGeo(scan, m, file.name) : newMapFromGeo(scan, m, into, file.name))
          .catch(e => alert(`「${file.name}」导入失败：${errText(e)}`));
      }
    };
  }

  /* ================= 战术图：生成 / 打开 / 父子导航================= */
  /* 从战役事件点烘焙一张战术图，入库、在父图事件写双向链接、打开它。dia=战场直径 km */
  /** 生成要先等母图那一块的嵌套解（大图十几秒）：加载页先盖上，其间再点一次直接作罢，否则建出第二张同名的图 */
  const genOnce = exclusive(async (lib: NonNullable<ShellCtx["lib"]>, ev: WorldNode, dia?: number | null, erode?: ErodeMode): Promise<boolean> => {
    loadStageSig.value = { name: ev.名称 || "战术图", step: 0, first: "生成地形" };
    try {
      await paintFrame();
      return await bakeTactical(lib, ev, dia, erode);
    } finally { loadStageSig.value = null; }
  }, false);
  async function genTactical(ev: WorldNode, dia?: number | null, erode?: ErodeMode): Promise<boolean> {
    if (!ctx.lib) { alert("图库不可用，无法生成战术图。"); return false; }
    /* 只读闸放在库级创建之前：子图先 create 再回写父图，只挡后一步＝#ro=1&gentac= 的链接一点开就往读者图库塞图 */
    if (readOnlySig.peek()) { showToast("这是只读分享的地图，不能从它生成战术图　可先「↓ 存入我的图库」"); return false; }
    return genOnce(ctx.lib, ev, dia, erode);
  }
  async function bakeTactical(lib: NonNullable<ShellCtx["lib"]>, ev: WorldNode, dia?: number | null, erode?: ErodeMode): Promise<boolean> {
    /* v2 母图：先向 host 要战场那一块的嵌套解，出母图快照；给不出（侵蚀关着、中尺度不可用）就照旧物化地貌章 */
    const snap = await host.snapSource(ev, dia || 60);
    if (snap === "busy") { showToast("这张图的侵蚀计算还没完成，等它算完再生成战术图"); return false; }
    const world = createTacticalWorld(worldSig.peek()!, ev, dia || 60,
      { parentMapId: ctx.mapId, yearNow: yearSig.peek(), today: today(), erode, meso: ctx.grid?.meso, snap });
    let newId: string | null = null, link: NonNullable<WorldNode["tacmap"]> | null = null;
    if (ctx.source === "folder" && ctx.folderDir) {
      let fn: string;
      try { fn = await folderCreate(ctx.folderDir, world, (f, p) => { fcachePatch(ctx.fcache, ctx.folderDir!.name, f, p); }); }
      catch (err) { alert(folderFailed(err)); return false; }
      lib.kvSet("foldercache", ctx.fcache).catch(() => {});
      newId = fn; link = { file: fn, name: world.meta.名称 };
    } else {
      /* ⚠ 入库失败必须说话（同 importWorld 之规）：此前这条 await 裸奔，配额满时 promise 无人接——
         点「⚔ 生成战术图」界面纹丝不动、零反馈。而同一函数的文件夹分支上面就有 alert，
         同一个动作在两个来源下响与不响不该不对称。全局 unhandledrejection 网虽兜得住，
         但它只报得出原始 DOMException 措辞，给不出「删几张图或改用文件夹」这种可操作的出路。 */
      let e: Awaited<ReturnType<typeof lib.create>>;
      try { e = await lib.create(world); }
      catch (err) {
        alert(`战术图入库失败：${errText(err)}\n（浏览器存储可能已满——可先删掉几张地图，或改用「📁 链接文件夹」）`);
        return false;
      }
      newId = e.id; link = { id: e.id, name: world.meta.名称 };
    }
    // 双向链接写在父图的事件点（随父图自动保存；openMapById 会先 flush 落盘再切图）
    mutateWorld(w => { const nd = w.nodes.find(n => n.id === ev.id); if (nd) nd.tacmap = link!; });
    if (!(await openMapById(newId!))) return false;
    showToast(`已生成「${world.meta.名称}」，带过来：${tacCarried(world)}。部队要自己摆`, { ms: 8000, action: { label: "去「军」面板", run: () => { backToMap(); setRailTool("units"); } } });   // 加载页上点了返回图库的，先回到图上
    return true;
  }
  /* 打开事件点链接的战术图：file/id 优先，丢失按名称找；都找不到=提议重新生成 */
  async function openTacmap(ev: WorldNode): Promise<boolean> {
    const t: NonNullable<WorldNode["tacmap"]> = ev.tacmap || {};
    const es = await listMaps();
    let id: string | null = null;
    if (ctx.source === "folder") { if (t.file && es.some(x => x.id === t.file)) id = t.file; }
    else if (t.id && es.some(x => x.id === t.id)) id = t.id;
    if (!id && t.name) { const hit = es.find(x => x.name === t.name); if (hit) id = hit.id; }
    if (id) return openMapById(id);
    if (confirm("找不到已链接的战术图（可能已删除，或图库来源已切换）。\n以默认参数重新生成一张？")) return genTactical(ev, 60);
    return false;
  }
  /* 战术图→上级战略图（meta.parent：id/文件名→名称 双重回退） */
  async function openParentMap(): Promise<boolean> {
    const p = (ctx.meta || ({} as Meta)).parent || {};
    const es = await listMaps();
    let id = (p.map && es.some(x => x.id === p.map)) ? p.map : null;
    if (!id && p.mapName) { const hit = es.find(x => x.name === p.mapName); if (hit) id = hit.id; }
    if (id) return openMapById(id);
    alert("找不到上级战略图（可能已删除、改名或图库来源已切换）。可从图库手动打开。");
    return false;
  }
  /* 出图钳制：合成用 2D 画布的稳妥边长上限与总像素预算（放大期间画布×3 张的内存账） */
  const EXPORT_DIM_CAP = 16384, EXPORT_AREA_CAP = 64_000_000;
  /** 整幅出图：取景时图廓离可见区边留多少、裁图时图廓外留多少（CSS px；后者罩住外细线 3.5 px 与一线纸边，须小于前者） */
  const EXPORT_FIT_PAD = 16, EXPORT_EDGE = 10;
  /** 出图最多等峰表这么久（毫秒）：平常不到半秒，过了就当算不出 */
  const SPOT_WAIT_MS = 10_000;
  /** 出图实得倍数：偏好档按渲染器上限与像素预算钳 */
  function exportScaleOf(R: TerrainRenderer): number {
    const [vw, vh] = host.pxSize();
    return exportScaleFit(vw, vh, uiPrefsSig.peek().exportScale, Math.min(R.maxDim(), EXPORT_DIM_CAP), EXPORT_AREA_CAP);
  }
  /** 同上，钳了给 ⚠ 回执（静默降档＝「选了 ×4 却糊」没法排查）。
      渲染器还没到手（开图时点了「返回图库」又回到图上，着色器仍在编）＝出不了图，报一声 */
  function exportScaleNow(): number | null {
    if (!ctx.R) { showToast("地形渲染还在准备，稍等再出图", { err: true }); return null; }
    const want = uiPrefsSig.peek().exportScale, k = exportScaleOf(ctx.R);
    if (k < want) showToast(`⚠ 超出本机画布上限，清晰度按 ×${timesTxt(k)} 出图（偏好 ×${want}）`);
    return k;
  }
  const timesTxt = (k: number): number => Math.round(k * 10) / 10;
  const scaleSuffix = (k: number): string => k === 1 ? "" : `_×${timesTxt(k)}`;
  /** 出图取哪一块：整幅＝图廓外扩 EXPORT_EDGE（带上双线图廓与一线纸边），box 为 null＝整个可见区。
      cx0 / cy0＝这一块的左上角（CSS px），其余是密度 D 下的画布像素 */
  function exportCrop(box: FrameRect | null, D: number): { cx0: number; cy0: number; sx: number; sy: number; sw: number; sh: number } {
    const [cw, ch] = host.cssSize(), vw = Math.round(cw * D), vh = Math.round(ch * D);
    if (!box) return { cx0: 0, cy0: 0, sx: 0, sy: 0, sw: vw, sh: vh };
    const cx0 = Math.max(0, box.x0 - EXPORT_EDGE), cy0 = Math.max(0, box.y0 - EXPORT_EDGE);
    const sx = Math.round(cx0 * D), sy = Math.round(cy0 * D);
    return { cx0, cy0, sx, sy, sw: Math.min(vw, Math.round(Math.min(cw, box.x1 + EXPORT_EDGE) * D)) - sx, sh: Math.min(vh, Math.round(Math.min(ch, box.y1 + EXPORT_EDGE) * D)) - sy };
  }
  /** 现在出图会得到什么（设置里「出图」一节与回执）。整幅的相机照 host.setView 的算法另算一份：这里不许动屏上的视角 */
  function exportPlan(): ExportPlan | null {
    if (!ctx.R || !worldSig.peek()) return null;
    const { exportScale: want, exportFrame: whole } = uiPrefsSig.peek(), k = exportScaleOf(ctx.R), [cw, ch] = host.cssSize();
    let box: FrameRect | null = null;
    if (whole) {
      const fit = frameFitView(ctx.meta, cw, ch, EXPORT_FIT_PAD), v = { ...fit, degPerPx: Math.max(fit.degPerPx, host.dppRange().min) };
      box = frameBoxPx({ ...host.cam(), ...v, ...frameView(v, ctx.meta, cw, ch) }, ctx.meta);
    }
    const { sw: w, sh: h } = exportCrop(box, ctx.DPR * k);
    return { want, k: timesTxt(k), whole, w, h };
  }
  /* 物理密度标记（所见即所得语义）：打印尺寸恒＝屏上 CSS 尺寸，清晰度只提密度。
     标记失败不拦出图——像素已完好，降级为无标记并留痕。 */
  async function stampDpi(b: Blob | null, dpi: number): Promise<Blob | null> {
    if (!b) return b;
    try { return new Blob([pngSetDpi(new Uint8Array(await b.arrayBuffer()), dpi)], { type: "image/png" }); }
    catch (e) { console.warn("PNG 物理密度标记失败（按无标记导出）：", e); return b; }
  }
  /* 合成当前时刻一帧（地形+叠加层;战术图按偏好附图例）——「出图 PNG」与「分帧出图」共用。
     地形层开＝取刚画好的地形画布;关＝垫恒定纸色底（产物不随主题变,既定裁决）。
     scale>1＝高清：CSS 尺寸不动（取景逐位一致），临时把 DPR 与画布像素放大重画、合成完
     同任务还原——浏览器在任务结束才合成上屏，屏上无闪烁；这是 host.resize 之外唯一的改尺寸点。
     出图取景「整幅」：同一任务里临时取景到恰好装下图廓、按图幅排图名与比例尺，合成后裁到图廓外扩 EXPORT_EDGE，收尾还原相机。 */
  function composeFrame(scale: number): Promise<Blob | null> {
    const DPR0 = ctx.DPR, w0 = canvas.width, h0 = canvas.height, whole = uiPrefsSig.peek().exportFrame, view0 = { ...ctx.view };
    try {
      if (whole) { const [cw, ch] = host.cssSize(); host.setView(frameFitView(ctx.meta, cw, ch, EXPORT_FIT_PAD), "fit"); }
      if (scale !== 1) {
        ctx.DPR = DPR0 * scale;
        const [w, h] = host.pxSize();   // 可见区 × 新 DPR：存储临时改成恰好出图尺寸（可见区仍由 canvasWrap 定，取景不变）
        canvas.width = w; canvas.height = h;
        ov.width = w; ov.height = h;
      }
      const box = whole ? frameBoxPx(host.cam(), ctx.meta) : null;
      if (ctx.repaint) ctx.repaint(true, box ?? undefined);   // 地形与叠加层一次画齐（同一档等高距），涂域一次算全——屏上那帧可能还在分帧首算
      const D = ctx.DPR, [cw, ch] = host.cssSize(), R = layersSig.peek().terrain ? ctx.R : null;
      const { cx0, cy0, sx, sy, sw, sh } = exportCrop(box, D);
      const off = document.createElement("canvas");
      off.width = sw; off.height = sh;
      const g2 = off.getContext("2d")!;
      if (R) g2.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);   // 只取可见区（画布可更大）
      else { g2.fillStyle = PAPER; g2.fillRect(0, 0, off.width, off.height); }
      g2.drawImage(ov, sx, sy, sw, sh, 0, 0, sw, sh);
      /* 图例块（战术·本机偏好可关）：内容自动取图内当刻实际出现的;按 DPR 折回 CSS 像素画右下角（整幅时画在图廓里）。
         让开 se 屏幕角标注（图例不上画布，不让位就会压住画布上摆好的图注）——标注层关掉则无须让。 */
      if (ctx.meta.mapKind === "tactical" && uiPrefsSig.peek().legend !== false) {
        const w = worldSig.peek(), T = yearSig.peek(), s = selSig.peek();
        if (w) {
          const m = noteMeasure(), reserve = layersSig.peek().notes !== false   // 折行的宽取图名、角标注排进的那个框（同 ctx.repaint 给叠加层的）
            ? pinnedStackH(w, T, "se", s && s.kind === "node" ? s.id : null, m ? { m, w: box ? box.x1 - box.x0 : cw } : undefined) : 0;
          g2.save(); g2.scale(D, D);
          if (box) { g2.translate(box.x0 - cx0, box.y0 - cy0); drawLegend(g2, w, T, Math.min(box.x1, cw) - box.x0, Math.min(box.y1, ch) - box.y0, reserve, layersSig.peek(), ctx.meta); }
          else drawLegend(g2, w, T, off.width / D, off.height / D, reserve, layersSig.peek(), ctx.meta);
          g2.restore();
        }
      }
      const dpi = 96 * off.width / (box ? sw / D : cw);
      return new Promise<Blob | null>(res => off.toBlob(b => res(b), "image/png")).then(b => stampDpi(b, dpi));
    } finally {
      /* toBlob 在调用当刻已取走位图快照，这里还原不影响编码中的产物 */
      if (scale !== 1) {
        ctx.DPR = DPR0;
        canvas.width = w0; canvas.height = h0; ov.width = w0; ov.height = h0;
      }
      if (whole) host.setView(view0, "hold");   // 原样放回：检查器开着时视角可以不在图幅取景的位置上
      if ((scale !== 1 || whole) && ctx.repaint) ctx.repaint();
    }
  }
  /** 等 ok 成立；给了 ms 就至多等这么久 */
  async function until(ok: () => boolean, ms?: number): Promise<void> {
    let off = (): void => {}, t: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>(res => { off = effect(() => { if (ok()) res(); }); if (ms != null) t = setTimeout(res, ms); });
    clearTimeout(t); off();
  }
  /** 该标的山顶高点还没有这份地形的峰表：层开着、地势也够得着门槛 */
  function peaksOwed(): boolean {
    const f = ruleFieldSig.peek();
    return !!f && layerOn(layersSig.peek(), ctx.meta, "spots") && spotTableSig.peek()?.f !== f && mayPeak(f, ctx.meta);
  }
  /** 出图之前等画面跟上：地形换上屏，再等视域与峰表算完。算不出、没有规则场也算等到头，由调用方看 visPendSig / visFailSig 与 peaksOwed。
      still（读信号的 .value）不成立了就不再等：换了图、动了时间轴 */
  async function caughtUp(still: () => boolean): Promise<void> {
    const done = signal(false);
    const wait = async (): Promise<void> => {
      await host.settled();
      await until(() => !visPendSig.value || !ruleFieldSig.value);
      if (peaksOwed()) await until(() => !spotPendSig.value, SPOT_WAIT_MS);
    };
    void wait().finally(() => { done.value = true; });
    await until(() => done.value || !still());
  }
  function downloadBlob(name: string, b: Blob): void {
    const url = URL.createObjectURL(b);
    const a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  }
  /* 图库动作桥（HomePanel 组件经 libActionsSig 调用；库 IO 全在外壳）。 */
  const libActions: LibActions = {
    ...demActions({ importWorld, today, toast: showToast }),
    toggle() { if (ctx.libOpen) backToMap(); else showHome(); },
    open(id) { openMapById(id); },              // openMapById→setWorld→refreshLib；成功即 hideHome
    async remove(id) {
      const ent = libViewSig.peek().entries.find(e => e.id === id);
      const nm = (ent && ent.name) || id;
      if (!confirm(ctx.source === "folder"
        ? `从文件夹删除「${nm}」？\n将删除文件 ${id}（能否找回取决于系统回收站设置）。`
        : `删除地图「${nm}」？\n此操作不可恢复（如需备份，请先打开它并「导出 JSON」）。`)) return;
      if (ctx.source === "folder") {
        /* 删失败（权限收回等）必须停手——继续清缓存/列表＝界面消失而文件还在的「假删除」 */
        if (!(await folderRemove(ctx.folderDir!, id))) { alert(`删除失败：文件夹访问权限可能已失效，「${nm}」仍在磁盘上。`); return; }
        fcacheRemove(ctx.fcache, ctx.folderDir!.name, id); ctx.lib!.kvSet("foldercache", ctx.fcache).catch(() => {});
      }
      else await ctx.lib!.remove(id);
      if (ctx.mapId === id) ctx.mapId = null;
      refreshLib();
    },
    /* 设置弹层「✔ 创建此地图」：blankWorld 由组件按表单生成，这里只负责入库并打开 */
    createWorld(w, note) { createNew(w, note).catch(e => alert("创建失败：" + errText(e))); },
    /* 设置弹层「📂 导入 JSON」：替换当前图内容（可撤销；对齐旧 importMode="current"） */
    replaceCurrent(json, srcName) {
      if (!worldSig.peek()) { alert("当前没有打开的地图。"); return; }
      const odd = admit(json, `「${srcName}」无法导入`, n => `导入「${srcName}」有 ${n} 条提示`), w = odd && normalizeWorld(json);
      if (!odd || !w || !replaceWorld(w)) return;   // 只读：闸里已经说过
      showToast(`已导入「${srcName}」替换当前图${odd.length ? `，有 ${odd.length} 条数据提示` : ""}`, { undo: true, ...viewList([{ name: srcName, lines: formatIssues(odd) }]) });
      outside = w.meta;
      noteOutside();
    },
    /* 设置弹层「📷 出图 PNG」：等画面跟上再合成一张全分辨率 PNG 下载（合成细节见 composeFrame）；取景与时刻照合成那一刻的 */
    exportPng: exclusive(async (): Promise<void> => {
      if (!worldSig.peek()) return;
      closeSettings();
      if (exportScaleNow() == null) return;
      stopPlay();
      const id = ctx.mapId;
      let unhold = (): void => {};
      const late = setTimeout(() => { unhold = holdToast("等地形算完再出图…"); }, 400);   // 片刻就好的（只差峰表、视域）不说
      try {
        await caughtUp(() => !!worldSig.value && ctx.mapId === id);
        clearTimeout(late);
        const plan = exportPlan();
        if (ctx.mapId !== id || !plan || !ctx.R) { showToast("等的时候换了图，没有出图", { err: true }); return; }
        const k = exportScaleOf(ctx.R), short = [erodeDownSig.peek() ? "侵蚀计算不可用，按屏上现在的地形出的图" : tilesDownSig.peek() ? "侵蚀精修不可用，放大处的细节没补齐" : "",
          visPendSig.peek() || visFailSig.peek() ? "视域圈没算出来，画的是之前那一份" : "", peaksOwed() ? "高点没算出来，图上没标" : ""].filter(x => x);
        const name = `${ctx.meta.名称 || "舆图"}_${fmtWhen(calOf(ctx.meta.calendar), ctx.meta.mapKind === "tactical", yearSig.peek())}${scaleSuffix(k)}.png`;
        const b = await composeFrame(k);
        if (!b) { showToast("出图没有成功：浏览器没能合成这张图片。把清晰度调低一档再试", { err: true }); return; }
        downloadBlob(name, b);
        showToast(`已导出 PNG：清晰度 ×${plan.k}${k < plan.want ? `（超出本机画布上限，没到 ×${plan.want}）` : ""} · ${plan.whole ? "整幅" : "当前视野"} · ${[`${plan.w} × ${plan.h} 像素`, ...short].join("；")}`, { err: short.length > 0 });
      } finally { clearTimeout(late); unhold(); }
    }, undefined),
    exportPlan,
    /* 「🎞 分帧出图」：逐相位拨时间轴，等画面跟上再合成，每个相位一张 PNG（浏览器对连续多文件下载会请求一次授权），末了拨回原时刻。
       等的时候时间轴或图被人动了就停：接着出会和人抢时间轴，也不把时刻拨回去 */
    exportFrames: exclusive(async (): Promise<void> => {
      const meta = worldSig.peek()?.meta;
      if (!meta || meta.mapKind !== "tactical") return;
      const all = phasesOf(meta), ph = phasesIn(meta, rangeSig.peek()), n = ph.length;
      if (!n) { showToast(all.length ? "相位都在时间轴的起止之外，没有可出的帧" : "还没有相位——先在时间轴的「相位」里记几个时刻", { err: true }); return; }
      const k = exportScaleNow();
      if (k == null) return;
      stopPlay();
      const nm = meta.名称 || "舆图", cal = calOf(meta.calendar), T0 = yearSig.peek();
      const rough: number[] = [], stale: number[] = [], noPeak: number[] = [], bad: number[] = [];
      let at = 0, t = T0, unhold = (): void => {};
      const mine = (): boolean => worldSig.value?.meta === meta && yearSig.value === t;
      try {
        for (; at < n && mine(); at++) {
          const p = ph[at], no = at + 1;
          yearSig.value = t = p.t;
          unhold = holdToast(`分帧出图 ${no} / ${n}`);
          await caughtUp(mine);
          if (!mine()) break;
          if (erodeDownSig.peek()) rough.push(no);
          if (visPendSig.peek() || visFailSig.peek()) stale.push(no);
          if (peaksOwed()) noPeak.push(no);
          const b = await composeFrame(k);
          if (b) downloadBlob(`${nm}_帧${no}_${safeName(p.名称 || `相位${no}`)}_${safeName(fmtT(cal, p.t))}${scaleSuffix(k)}.png`, b);
          else bad.push(no);
        }
      } finally {
        unhold();
        if (mine()) { yearSig.value = T0; if (ctx.repaint) ctx.repaint(); }
      }
      const which = (a: number[]): string => `第 ${a.join("、")} 帧`;
      const notes = [at < n ? `时间轴或地图被动过，后面 ${n - at} 帧没出` : "", bad.length ? `${which(bad)}没合成出来` : "",
        rough.length ? `${which(rough)}的侵蚀没算出来，按屏上当时的地形出的图` : "", stale.length ? `${which(stale)}的视域圈没算出来，画的是之前那一份` : "", noPeak.length ? `${which(noPeak)}的高点没算出来，图上没标` : "", k < uiPrefsSig.peek().exportScale ? `超出本机画布上限，清晰度按 ×${Math.round(k * 10) / 10}` : "",
        n < all.length ? `${all.length - n} 个相位在时间轴的起止之外，跳过了` : ""].filter(x => x);
      showToast([`已导出 ${at - bad.length} 帧`, ...notes].join("；"), { err: at < n || bad.length + rough.length + stale.length + noPeak.length > 0 });
    }, undefined),
    /* 设置弹层「↺ 重置为内置示例」：重置为内置示例大陆（单块那张） */
    async resetToSample() {
      if (!confirm("把当前地图的内容重置为内置示例数据？\n可用 Ctrl+Z 撤销；其他地图不受影响。")) return;
      closeSettings();
      libActions.replaceCurrent(sampleWorld("mono", today()), "内置示例数据");
    },
    importGeoFile(file, from) {
      openGeoImport(file, from).catch(e => alert(`「${file.name}」读取失败：${errText(e)}`));
    },
    async importFiles(files) {
      if (!libReady()) return;
      const got: { id: string; odd: Issue[]; name: string }[] = [];
      for (const f of files) {
        let raw: unknown;
        try { raw = JSON.parse(await f.text()); }
        catch (e) { alert(`「${f.name}」不是有效 JSON：${errText(e)}`); continue; }
        if (files.length === 1) { await importWorld(raw, f.name); return; }
        const r = await storeWorld(raw, f.name);
        if (r) got.push({ ...r, name: f.name });
      }
      /* 只开最后一张：每开一张都要等它的地形算完 */
      const last = got[got.length - 1], lost = files.length - got.length;
      if (!last) return;
      const opened = await openStored(last.id, last.name), hints = got.reduce((n, x) => n + x.odd.length, 0);
      showToast(`已导入 ${got.length} 张地图` + (lost ? `，${lost} 个文件没有导入` : "") + (opened ? `，打开的是「${worldSig.peek()!.meta.名称 || "未命名"}」` : "")
        + (hints ? `　⚠ ${hints} 条数据提示` : ""), viewList(got.map(x => ({ name: x.name, lines: formatIssues(x.odd) }))));
    },
    exportCurrent() {
      const w = worldSig.value;
      if (!w) return;
      const out = JSON.parse(JSON.stringify(w)) as World;
      out.meta.更新 = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(out, null, 1)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = (ctx.meta.名称 || "world") + ".json"; a.click();
      URL.revokeObjectURL(url);
    },
    /* 在途即拒：连按两次回车会建出两张一样的图 */
    newFromSample: exclusive(async (kind: "mono" | "multi" = "mono") => { await importWorld(sampleWorld(kind, today()), "内置示例"); }, undefined),
    /* 只读分享链接：整张图压进 hash，对方点开即看——不经服务端，也不留副本在任何地方。
       视角/纪年/选中一并带上，让对方看到的正是你现在看到的这一眼。 */
    async copyShareLink() {
      const w = worldSig.peek();
      if (!w) return;
      if (location.protocol === "file:") {   // 离线单文件的网址是本机路径：对方打不开，还带出用户名与目录
        alert("离线版的网址是这台电脑上的文件路径，别人打不开，所以没有复制链接。\n要分享这张图：到在线版里导入它，再复制链接或导出只读网页；也可以直接发「💾 导出 JSON」。");
        return;
      }
      let url: string;
      try {
        const sel = selSig.peek();
        url = location.href.replace(/#.*$/, "") + shareHash(await packShare(JSON.stringify(w)), {
          lon: ctx.view.lon0, lat: ctx.view.lat0, z: ctx.view.degPerPx, year: yearSig.peek(),
          sel: sel && sel.kind === "node" ? sel.id : null
        });
      } catch (e) { showToast("生成只读链接失败：" + errText(e), { err: true }); return; }
      const kb = Math.round(url.length / 1024);
      if (url.length > LINK_MAX) {   // 整张图都写在网址里，太长的浏览器不开
        showToast(`这张图太大，链接要 ${(url.length / 1048576).toFixed(1)} MB，浏览器打不开，所以没有复制。改发只读网页：一个文件，双击就能看`,
          { err: true, ms: 12000, action: { label: "导出只读网页", run: () => { void libActions.exportShareHtml(); } } });
        return;
      }
      /* 8000 字符是「多数聊天软件不截断」的经验线，不是浏览器上限。
         超线仍复制——截不截断由对方的软件说了算，我们只把风险和出路说清楚。 */
      const long = url.length > 8000 ? `　⚠ 链接较长（约 ${kb} KB），部分聊天软件会截断——大图建议用「📄 导出只读网页」` : "";
      try { await navigator.clipboard.writeText(url); showToast("已复制只读链接" + long); }
      catch (e) { prompt("复制这条只读链接：", url); }   // 非安全上下文（局域网 http）没有剪贴板
    },
    /* 只读网页：应用产物 + 内嵌整份数据，双击即看、不需要联网也不需要图库。
       取自身产物只能靠 fetch(location.href)——离线单文件（file://）取不到，如实说明另找出路。 */
    async exportShareHtml() {
      const w = worldSig.peek();
      if (!w) return;
      if (import.meta.env.DEV) { showToast("dev 页面不是自包含产物，导出的网页离开 dev 服务就打不开", { err: true }); return; }
      try {
        const r = await fetch(location.href, { cache: "no-store" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const html = embedShareHtml(await r.text(), JSON.stringify(w));
        downloadBlob(safeName(ctx.meta.名称 || "world") + "-只读.html", new Blob([html], { type: "text/html;charset=utf-8" }));
        showToast("已导出只读网页　双击即看，不需要联网");
      } catch (e) {
        showToast(`导出只读网页失败：${errText(e)}（离线单文件下取不到自身——请用在线版导出，或改发「💾 导出 JSON」）`, { err: true });
      }
    },
    /* 只读页「↓ 存入我的图库」：数据本就在读者手里，接管成自己的可编辑副本走与导入同一道闸。
       ⚠ 先解只读再入库——入库之后要开图，开图路径上有编辑态的落地。 */
    async adoptShared() {
      const w = worldSig.peek();
      if (!w) return;
      if (!ctx.lib) { showToast("图库不可用，存不进去——可先「💾 导出 JSON」留一份", { err: true }); return; }
      const nm = ctx.meta.名称 || "分享地图";
      const was = { hash: location.hash, data: dl.wantData, ro: dl.wantRo };
      readOnlySig.value = false;
      /* 清掉 #d=/#ro=：否则刷新一下又回到只读的那一份，用户会以为自己的副本没存上。
         history 不可用（罕见的嵌入环境）不该拦下入库，故单独 try。 */
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
      dl.wantData = null; dl.wantRo = false;
      const got = await storeWorld(JSON.parse(JSON.stringify(w)), nm), id = got && got.id;
      if (got) await openStored(got.id, nm);
      /* 接管成立的判据是**本次**建成并打开了副本，不是「环境里有个 mapId」：#map=<本地图>&ro=1 的演示只读下
         旧 id 一直在，create 被拒后照旧解锁＝之后的自动保存写回原图。失败就把只读与 URL 原样放回。 */
      if (!id || ctx.mapId !== id) {
        readOnlySig.value = true;
        dl.wantData = was.data; dl.wantRo = was.ro;
        try { history.replaceState(null, "", location.pathname + location.search + was.hash); } catch (e) {}
        if (id) showToast("副本已建好，但打开失败——请从图库里打开它", { err: true });
        return;
      }
      showToast(`已存入图库「${nm}」　现在可以编辑了` + (got!.odd.length ? `　⚠ ${got!.odd.length} 条数据提示` : ""), viewList([{ name: nm, lines: formatIssues(got!.odd) }]));
    },
    async linkFolder() {
      if (!fsSupported() || !libReady()) return;
      if (!(await leaveCurrent())) return;   // 换库＝mapId 作废，之后当前图再也存不进去——脏着不许静默切
      let handle: FolderHandle | null = null;
      try { handle = await showDirectoryPicker({ mode: "readwrite", id: "yutu-lib" }); } catch (e) { return; }  // 取消=静默
      let perm: string = "prompt"; try { perm = await handle.requestPermission({ mode: "readwrite" }); } catch (e) {}
      if (perm !== "granted") { alert("未获得该文件夹的读写权限。"); return; }
      snapView();
      ctx.folderDir = handle; ctx.source = "folder"; ctx.mapId = null; ctx.baseVer = null;   // 同 backToBrowser：换库＝旧基准作废
      ctx.lib!.kvSet("libDir", handle).catch(() => {});
      ctx.lib!.kvSet("librarySource", "folder").catch(() => {});
      refreshLib();
    },
    async backToBrowser() {
      if (!(await leaveCurrent())) return;   // 同 linkFolder 之规
      snapView();
      ctx.source = "browser"; ctx.folderDir = null; ctx.mapId = null; ctx.baseVer = null;
      ctx.lib!.kvSet("librarySource", "browser").catch(() => {});
      refreshLib();
    }
  };
  function bindLib(): void {
    libActionsSig.value = libActions;
    ctx.onReframe = () => { void reframeStage(); };
    addEventListener("pagehide", () => { if (!leaveWrite()) void autosave.flush(); snapView(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { autosave.flush(); snapView(); } });
  }
  /* 画布快照缩略图（280×175 jpeg）：取屏上最近画完的那一帧，地形与叠加层同一帧——画布留着内容（terrainGL 的 GL_ATTRS），不必补画 */
  function captureThumb(): string | null {
    try {
      const [vw, vh] = host.pxSize();   // 可见区（画布可更大）
      if (!vw || !vh) return null;
      const tw = 280, th = 175, off = document.createElement("canvas");
      off.width = tw; off.height = th;
      const g2 = off.getContext("2d")!;
      const s = Math.max(tw / vw, th / vh);
      const dx = (tw - vw * s) / 2, dy = (th - vh * s) / 2;
      g2.drawImage(canvas, 0, 0, vw, vh, dx, dy, vw * s, vh * s);
      g2.drawImage(ov, 0, 0, vw, vh, dx, dy, vw * s, vh * s);
      return off.toDataURL("image/jpeg", 0.62);
    } catch (e) { return null; }
  }
  /* 顶栏 ⌂（v0.14 goHome）：停播放、落盘当前图（含缩略图/视角/纪年），回图库 */
  async function goHome(): Promise<void> {
    if (playingSig.peek()) togglePlay();
    await autosave.flush();
    if (ctx.lib && ctx.mapId && !readOnlySig.peek()) {
      snapView();
      const thumb = captureThumb();
      if (thumb) {
        if (ctx.source === "folder" && ctx.folderDir) { fcachePatch(ctx.fcache, ctx.folderDir.name, ctx.mapId, { thumb }); ctx.lib.kvSet("foldercache", ctx.fcache).catch(() => {}); }
        else ctx.lib.patchEntry(ctx.mapId, { thumb }, false).catch(() => {});
      }
    }
    showHome();
  }
  /* 上次是文件夹图库 → 尝试静默重连（授权还在才用，否则先回浏览器库） */
  async function tryFolderBoot(): Promise<boolean> {
    if (!fsSupported() || (await ctx.lib!.kvGet<string>("librarySource")) !== "folder") return false;
    const h = await ctx.lib!.kvGet<FolderHandle>("libDir");
    if (!h) return false;
    let perm: string = "prompt"; try { perm = await h.queryPermission({ mode: "readwrite" }); } catch (e) {}
    if (perm !== "granted") { ctx.bootNote = "上次的文件夹图库需重新授权（图库面板→链接文件夹），本次先用浏览器库"; return false; }
    ctx.folderDir = h; ctx.source = "folder";
    return true;
  }
  async function boot(): Promise<void> {
    /* 必须先于开库：留在往返缓存里的旧页若冻在建库中途，下面的 open 会排在它后面等几十秒；
       收到广播的缓存页被浏览器丢弃，库随之放开 */
    tabs.hello();
    /* ⚠ 三件事分开接：只有「库打不开」才算图库不可用。原先一个 try 罩住全部——一张大体量旧档
       迁移时撞上配额，create 抛 QuotaExceeded，整个图库就被判死（已有地图全不可见不可开），
       而迁移是幂等的，下次启动照样再炸一遍。迁移/缓存失败只该少一样东西，不该连库一起赔进去。 */
    try {
      ctx.lib = await openLibrary();
    } catch (e) { console.warn("图库打不开，退回直读示例：", e); ctx.lib = null; libErr = errText(e); }
    if (ctx.lib) {
      try {
        const mig = await migrateFromLocalStorage(ctx.lib, localStorage);
        if (mig.imported || mig.updated) ctx.bootNote = `已从旧版迁移 ${mig.imported} 张、更新 ${mig.updated} 张`
          + (mig.flagged ? `，其中 ${mig.flagged} 张的数据有不合规的地方，打开时请核对` : "");
        await migrateFolderHandle(ctx.lib);
      } catch (e) {
        console.warn("旧档迁移未完成（图库照常可用）：", e);
        ctx.bootNote = "旧版的存档没有全部迁移过来，图库照常可用；下次打开会再试";
      }
      try { ctx.fcache = (await ctx.lib.kvGet<FolderCacheState>("foldercache")) || {}; }
      catch (e) { console.warn("文件夹缓存读取失败（按空缓存继续）：", e); ctx.fcache = {}; }
    }
    if (ctx.lib) await tryFolderBoot();
    /* 只读分享排在开图分流之前：它自带数据，图库开不开得了都能看（读者常常压根没有图库）。
       ≠ 排在 tryFolderBoot 之前：否则文件夹图库的读者点「存入我的图库」会落进浏览器库——存到了别处。 */
    if (await bootShared()) return;
    if (!ctx.lib) {
      const s = dl.wantSample ? await fetchSample(dl.wantSample) : null;
      if (s) await openDirect(s); else { host.rebuild(); showHome(); }   // 开始页上写着打不开的原因
      return;
    }
    if (dl.wantSample && await bootSample(dl.wantSample)) return;   // 指定夹具优先
    let entries = await listMaps();
    /* v0.14 启动语义：URL 深链直达地图，否则进开始界面（判定与选图规则在 openplan，测试锁定） */
    if (wantsDeepStart(dl)) {
      const last = ctx.source === "browser" ? await ctx.lib.kvGet<string>("lastMap") : null;
      const ent = pickBootEntry(entries, dl.wantMap, last);
      if (ent) { await openMapById(ent.id); return; }
    }
    host.rebuild();                  // 无图/非深链：程序化底图垫在开始界面后
    showHome();
  }

  return { autosave, boot, bindLib, goHome, hideHome: backToMap, refreshLib, openParentMap, openTacmap, genTactical };
}

/** ctx.fcache 的存储形（kvGet 泛型用；与 data/folder.FolderCache 同构） */
type FolderCacheState = ShellCtx["fcache"];
