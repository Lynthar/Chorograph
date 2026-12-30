/* 绘面 · 子工具：
   未选子工具＝选择态（editSubSig="select"），再点当前子工具＝退回选择（Shift+1~6 同序同语义）；
   各子工具上下文（涂域派系/时段层、地形生态/高程、布景印章、连线类型、⏳新对象时段）
   语义自旧编辑面板原样转写；笔刷数值与画布上方 fprops 浮条同信号联动。 */
import { CLIMATE_SWATCH } from "../core/climzone.ts";
import { embeddedSrc } from "../core/util.ts";
import { isGen2 } from "../core/gen2.ts";
import { CLIMATE, CLIMATE_ORDER, DECOR, ECO, ECO_ORDER, EDGE_STYLE, LANDFORM, LANDFORM_ORDER, NODE_CATS, NODE_CAT_ORDER, NODE_STYLE, nodeCatOf, noteMarkChoices, parseComposite } from "../core/constants.ts";
import { calOf, fmtWhenForm } from "../core/calendar.ts";
import { fmtPeriod } from "../core/time.ts";
import { DH_MAX_M, UPLIFT_FLOORS_M, UPLIFT_PEAKS_M, aimOn, heightStepM, raiseOn, upliftOn } from "../core/elev.ts";
import { erodeMode, erodePending } from "../core/erode.ts";
import { fmtBrushKm } from "../core/brush.ts";
import { kmPerDeg } from "../core/geo.ts";
import { gridStepDeg } from "../core/grid.ts";
import { RAISE_VALLEY_CELLS } from "../core/raise.ts";
import { scaleProfile } from "../core/scale.ts";
import { spanIssue } from "../core/validate.ts";
import { useLayoutEffect } from "preact/hooks";
import { paintCount } from "../core/territory.ts";
import { addFaction, applyUplift, discardUplift, foldIntoErosion, idleBasins, putSpan, removePaintLayer } from "../app/editops.ts";
import { SpanOwn } from "./FormParts.tsx";
import { stampPoolSig, poolAdd, poolGet, poolRemove, fileToAsset } from "../app/stamps.ts";
import { isModern } from "../core/units.ts";
import type { Asset, Edge, Ecotype, Landform, Meta, NoteMark } from "../core/types.ts";
import { addTypeSig, brushEraseSig, canRedoSig, canUndoSig, climPaintSig, commitEdit, decorKindSig, deleteAssetAt, editSubSig, eraNewSig, eraSinceNow, erodePhaseSig, heightStepMSig, heightWipeSig, raiseReqSig, raisingSig, upliftModeOf, upliftPeakMSig, upliftModeSig, basinFloorMSig, isTacSig, landedRuleField, linkFreeSig, linkFromSig, linkTypeSig, noteMarkSig,
  mutateWorld, noteFormWarn, paintFactionSig, paintLayerSig, paintTerrainSig, pickAddType, pickEditSub, pickLinkType, redoWorld, selSig, setLinkFree, showToast, terrainAxisOf, terrainAxisSig, undoWorld, worldSig, yearSig,
  type EditSub } from "../app/state.ts";

const SUBS: { s: EditSub; g: string; n: string }[] = [
  { s: "terrain", g: "形", n: "地形" },
  { s: "add", g: "点", n: "地点" },
  { s: "link", g: "线", n: "连线" },
  { s: "paint", g: "域", n: "涂域" },
  { s: "decor", g: "景", n: "布景" },
  { s: "label", g: "注", n: "标注" },
];

/** 涂域（域）：派系选择/时段层管理（对齐旧 fpaint 面板；笔刷大小/橡皮/平滑在 fprops 浮条同步） */
function PaintCtx() {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const cur = paintFactionSig.value;
  const pf = cur && world.factions.some(f => f.id === cur) ? cur : (world.factions[0] || {}).id || null;
  /* 渲染期只读：缺省派系落回信号放到提交后（笔刷与叠加层读的是信号）——渲染期写信号在 Preact 里次序不可靠 */
  useLayoutEffect(() => { if (pf !== paintFactionSig.peek()) paintFactionSig.value = pf; }, [pf]);
  const f = pf ? world.factions.find(x => x.id === pf) : null;
  const layers = f?.paint || [];
  let li = paintLayerSig.value;
  if (li >= layers.length) li = Math.max(0, layers.length - 1);
  const L = layers[li];
  const addFac = () => {
    let id: string | null = null;
    mutateWorld(w => { id = addFaction(w).id; });
    if (id) { paintFactionSig.value = id; paintLayerSig.value = 0; selSig.value = { kind: "faction", id }; }
  };
  if (!world.factions.length) {
    return (
      <div class="empty"><span class="ph">域</span><b>还没有派系</b>
        <p>建一个派系才能涂疆域。颜色属于你的世界——界面不会与它争色。</p>
        <button class="bt zhu tr" onClick={addFac}>＋ 新增派系</button></div>
    );
  }
  return (
    <>
      <div class="sec">派系<span class="cnt">{world.factions.length}</span><button type="button" class="mini tr" onClick={addFac}>＋ 新增派系</button></div>
      <div class="rows">
        {world.factions.map(x => (
          <button key={x.id} class={"row tr" + (pf === x.id ? " on" : "")} aria-pressed={pf === x.id}
            title="选为涂域目标；详情与编辑在右侧检查器"
            onClick={() => { paintFactionSig.value = x.id; paintLayerSig.value = 0; selSig.value = { kind: "faction", id: x.id }; }}>
            <span class="dot" style={{ background: x.color || "#888" }} />
            <span class="nm">{x.名称 || x.id}</span>
            {pf === x.id && <span class="eye">涂绘中</span>}
          </button>
        ))}
      </div>
      {f && (
        <>
          <div class="sec">时段层<button type="button" class="mini tr" onClick={() => {
            let ni = 0;   // 新层下标在 mutateWorld 回调里取——`layers` 别名着被 push 的数组，回调外 length 已变（2026-07-12 P1）
            mutateWorld(w => { const wf = w.factions.find(x => x.id === f.id); if (wf) { (wf.paint = wf.paint || []).push({ cells: [] }); ni = wf.paint.length - 1; } });
            paintLayerSig.value = ni;
          }}>＋ 新增时段层</button></div>
          {layers.length > 0 ? (
            <div class="lyr-strip">
              {layers.map((Lx, i) => (
                <div key={i} class={"lr2 tr" + (li === i ? " on" : "")}>
                  <button type="button" class="main" aria-pressed={li === i} onClick={() => { paintLayerSig.value = i; }}>
                    <span class="rangeY">{fmtPeriod(cal, tac, Lx)}</span>
                    <span class="cells">{paintCount(Lx, world.meta.bbox)} 格</span>
                  </button>
                  <button type="button" class="del tr" title="删除该时段层" aria-label={`删除时段层 ${i + 1}`} onClick={() => {
                    if (!confirm("删除该时段层（其全部涂域格）？")) return;
                    mutateWorld(w => { const wf = w.factions.find(x => x.id === f.id); if (wf) removePaintLayer(wf, i); });
                    paintLayerSig.value = 0;
                  }}>✕</button>
                </div>
              ))}
            </div>
          ) : <div class="hint">还没有疆域：直接涂就行。没涂之前，范围按它的地点围出来</div>}
          {L && (
            <SpanOwn key={pf + ":" + li} id="pl_" name="时段层年代" span={L}
              onSet={v => commitEdit("faction", w => w.factions.find(x => x.id === f.id), wf => { const wl = wf.paint?.[li]; if (wl) putSpan(wl, v); })} />
          )}
        </>
      )}
      <div class="hint">按住拖涂疆域，橡皮＝反涂。时段层的止不含，留空＝一直有效</div>
    </>
  );
}

/** 地形（形）：四页独立笔刷——地貌 / 生态(改地面+落真实印章) / ⛰高程抬升下切 / 气候分区（只战略图） */
function TerrainCtx() {
  const [lf, eco] = parseComposite(paintTerrainSig.value);   // 当前笔刷复合串 → 地貌/生态
  const tac = isTacSig.value, axis = terrainAxisOf(terrainAxisSig.value, tac);
  const meta = worldSig.value?.meta || {};
  const stepM = heightStepM(meta, heightStepMSig.value);   // 生效的每笔米数（0=自动档）
  const up = aimOn(meta), raise = raiseOn(meta), pk = upliftPeakMSig.value, um = upliftModeOf(upliftModeSig.value, meta), floor = um === "floor", fm = basinFloorMSig.value, cellKm = gridStepDeg(meta) * kmPerDeg(meta);
  const setLf = (id: Landform) => { paintTerrainSig.value = eco === "none" ? id : id + "/" + eco; };
  const setEco = (id: Ecotype) => { paintTerrainSig.value = id === "none" ? lf : lf + "/" + id; };
  return (
    <>
      <div class="seg2">
        <button aria-pressed={axis === "lf"} title="只改地貌（平原/丘陵/山地…），生态保留；涂到之处的手雕高程一并复位" onClick={() => { terrainAxisSig.value = "lf"; }}>地貌</button>
        <button aria-pressed={axis === "eco"} title="只改生态：地面色调与行军代价，边涂边落布景印章（可以单独选中调整）" onClick={() => { terrainAxisSig.value = "eco"; }}>生态</button>
        <button aria-pressed={axis === "height"} title={raise ? "雕刻＝直接抬升 / 下切地势；造山＝涂目标再点应用，长出带山脊与山谷的山" : up ? "雕刻＝直接抬升 / 下切地势；造山、造盆地＝涂目标再点应用，山形与盆形由生成器的流程长出来" : "抬升/下切地势：等高线、读数与视域随之变，地貌与寻路不变"} aria-label={worldSig.value?.upliftDraft ? "高程，有没应用的目标" : undefined} onClick={() => { terrainAxisSig.value = "height"; }}>⛰ 高程{worldSig.value?.upliftDraft && <span style={{ color: "var(--q-zhu)" }}> ●</span>}</button>
        {!tac && <button aria-pressed={axis === "clim"} title="把一片涂成某种气候：配色、林线与雪线随之变，地貌、生态与寻路不变" onClick={() => { terrainAxisSig.value = "clim"; }}>气候</button>}
      </div>
      {axis === "lf" ? (
        <>
          <div class="sec" style={{ marginTop: "4px" }}>地貌<span class="mini">定高低与行军代价</span></div>
          <div class="chips">
            {LANDFORM_ORDER.map(id => (
              <button key={id} class="ch tr" aria-pressed={lf === id} onClick={() => setLf(id)}>
                <span class="sw" style={{ background: LANDFORM[id].color }} />{LANDFORM[id].名}
              </button>
            ))}
          </div>
          <div class="hint">生态留着，涂过的地方手雕高程一并复位。河不跟着地形动，改了它脚下的地形要自己重画</div>
        </>
      ) : axis === "clim" ? (
        <>
          <div class="sec" style={{ marginTop: "4px" }}>气候分区<span class="mini">只改配色、林线与雪线</span></div>
          <div class="chips">
            {CLIMATE_ORDER.map(c => (
              <button key={c} class="ch tr" aria-pressed={!brushEraseSig.value && climPaintSig.value === c} onClick={() => { climPaintSig.value = c; brushEraseSig.value = false; }}>
                <span class="sw" style={{ background: CLIMATE_SWATCH[c] }} />{CLIMATE[c].名}
              </button>
            ))}
          </div>
          <div class="hint">按住拖涂成所选气候，橡皮擦回未涂。冰盖涂在陆上全白、涂在水上结冰，船照走。没涂的地方{isGen2(meta) ? "照推出来的初稿（图上浅色），再照" : "照"}设置里的「气候」</div>
        </>
      ) : axis === "eco" ? (
        <>
          <div class="sec" style={{ marginTop: "4px" }}>生态<span class="mini">改地面与行军代价</span></div>
          <div class="chips">
            {ECO_ORDER.map(id => (
              <button key={id} class="ch tr" aria-pressed={eco === id} onClick={() => setEco(id)}>
                {ECO[id].color && <span class="sw" style={{ background: ECO[id].color! }} />}{ECO[id].名}
              </button>
            ))}
          </div>
          <div class="hint">地貌留着；边涂边落下的印章可以单独点选、删除。选「无」＝清掉生态</div>
        </>
      ) : up ? (
        <>
          <div class="seg2" role="group" aria-label={raise ? "高程页两态：雕刻、造山" : "高程页三态：雕刻、造山、造盆地"} style={{ marginTop: "4px" }}>
            <button aria-pressed={um === "sculpt"} title="直接抬升 / 下切，笔落即最终" onClick={() => { upliftModeSig.value = "sculpt"; }}>雕刻</button>
            <button aria-pressed={um === "peak"} title="涂出要长山的范围与目标峰高，点应用后长出来" onClick={() => { upliftModeSig.value = "peak"; }}>造山</button>
            {!raise && <button aria-pressed={floor} title="涂出要压成盆地的范围与目标盆底，点应用后沉下去" onClick={() => { upliftModeSig.value = "floor"; }}>造盆地</button>}
          </div>
          {um === "sculpt" ? sculptRows(meta, stepM) : floor ? (
            <>
              <div class="sec" style={{ marginTop: "4px" }}>目标盆底<span class="mini">造盆地 · 可低于海面</span></div>
              <div class="chips">
                {UPLIFT_FLOORS_M.map(v => (
                  <button key={v} class="ch tr" aria-pressed={!brushEraseSig.value && fm === v} onClick={() => { basinFloorMSig.value = v; brushEraseSig.value = false; }}>{v}m</button>
                ))}
                <input class="fld" type="number" min={-DH_MAX_M} max={DH_MAX_M} step={50} value={fm} style={{ width: "6em" }} aria-label="目标盆底（米）"
                  onChange={e => {
                    const el = e.currentTarget as HTMLInputElement, v = Math.round(+el.value);
                    if (el.value.trim() !== "" && Math.abs(v) <= DH_MAX_M) { basinFloorMSig.value = v; brushEraseSig.value = false; } else el.value = String(basinFloorMSig.peek());
                  }} />
              </div>
              {applyRow()}
              <div class="hint">先涂出范围，点<b>应用</b>才沉下去：每一片最低的地方压到目标盆底。已应用的也能擦，擦完再应用</div>
            </>
          ) : (
            <>
              <div class="sec" style={{ marginTop: "4px" }}>目标峰高<span class="mini">造山 · 地貌与寻路随山变</span></div>
              <div class="chips">
                {UPLIFT_PEAKS_M.map(v => (
                  <button key={v} class="ch tr" aria-pressed={!brushEraseSig.value && pk === v} onClick={() => { upliftPeakMSig.value = v; brushEraseSig.value = false; }}>{v}m</button>
                ))}
                <input class="fld" type="number" min={1} max={DH_MAX_M} step={100} value={pk} style={{ width: "6em" }} aria-label="目标峰高（米）"
                  onChange={e => {
                    const el = e.currentTarget as HTMLInputElement, v = Math.round(+el.value);
                    if (v > 0 && v <= DH_MAX_M) { upliftPeakMSig.value = v; brushEraseSig.value = false; } else el.value = String(upliftPeakMSig.peek());
                  }} />
              </div>
              {applyRow()}
              {raise ? (
                <>
                  <div class="hint">{`这张图一格 ${fmtBrushKm(cellKm)}：涂到约 ${fmtBrushKm(RAISE_VALLEY_CELLS * cellKm)} 宽才出得来山谷，窄了只有一道山脊`}</div>
                  <div class="hint">先涂出范围，点<b>应用</b>才长出来：每一片最高的地方长到目标峰高，没涂到的地方不变。橡皮擦还没应用的目标；已经长出来的山用雕刻的<b>擦回原样</b>擦</div>
                </>
              ) : <div class="hint">先涂出范围，点<b>应用</b>才长出来：每一片最高的地方长到目标峰高（读数会略低一点）。已应用的也能擦，擦完再应用</div>}
            </>
          )}
        </>
      ) : sculptRows(meta, stepM)}
      {axis !== "clim" && <ErodeCtx />}
    </>
  );
}

/* 幅度分档（2026-08-10 精度批，用户点单）：战术 1m 起精雕、战略 10m 起粗塑；米数经 elevUnitM 折成抽象 dh（pointer.terrainPath），
   档表按图种取＝换图自动换排。普通函数直接返回节点（旧式高程页与 v2 的「雕刻」态共用），不是组件 */
function sculptRows(meta: Meta, stepM: number) {
  const wipe = heightWipeSig.value, down = brushEraseSig.value;
  const dir = (d: boolean) => { heightWipeSig.value = false; brushEraseSig.value = d; };
  return (
    <>
      <div class="seg2" role="group" aria-label="高程笔：抬升、下切、擦回原样" style={{ marginTop: "4px" }}>
        <button aria-pressed={!wipe && !down} title="按住拖动把地势抬高" onClick={() => dir(false)}>▲ 抬升</button>
        <button aria-pressed={!wipe && down} title="按住拖动把地势压低" onClick={() => dir(true)}>▼ 下切</button>
        <button aria-pressed={wipe} title="擦掉笔下的手雕高程，回到没雕过的样子" onClick={() => { heightWipeSig.value = true; }}>擦回原样</button>
      </div>
      <div class="sec" style={{ marginTop: "4px" }}>幅度<span class="mini">只改高低 · 不改地貌与寻路</span></div>
      <div class="chips">
        {scaleProfile(meta).heightStepsM.map(v => (
          <button key={v} class="ch tr" aria-pressed={stepM === v} onClick={() => { heightStepMSig.value = v; }}>±{v}m</button>
        ))}
      </div>
      <div class="hint">{wipe ? "按住拖，擦掉笔下的手雕高程，地貌与生态不动" : `一笔之内每格只${down ? "减" : "加"}一次 ${stepM}m，要更${down ? "深" : "高"}就松手再画一笔`}。河不跟着地形动，改了它脚下的地形要自己重画</div>
    </>
  );
}
/** 造山 / 造盆地的「应用 / 放弃」一行：有没应用的目标才可点；应用＝一步可撤销的命令（解中尺度、接着侵蚀，进度看顶栏） */
function applyRow() {
  const draft = !!worldSig.value?.upliftDraft, raise = raiseOn(worldSig.value?.meta), raising = raisingSig.value, busy = raising || erodePhaseSig.value === "work";
  return (
    <div role="group" aria-label="应用或放弃没应用的目标" style={{ display: "flex", gap: "6px" }}>
      <button type="button" class={"bt tr" + (draft ? " zhu" : "")} id="upliftApply" style={{ flex: 1 }} disabled={!draft || busy}
        title={raising ? "正在算山形…" : busy ? "侵蚀计算中…" : draft ? raise ? "按涂好的目标长出山（可撤销）" : "按涂好的目标长出山、压出盆地，并接着侵蚀（可撤销）" : "没有待应用的目标：先在图上涂"}
        onClick={() => {
          if (raise) { raiseReqSig.value = true; return; }
          const idle = idleBasins(worldSig.peek()!, yearSig.peek(), landedRuleField());
          mutateWorld(w => { applyUplift(w); }, { grid: true });
          showToast(`已应用，正在算地形（进度见顶栏）${idle ? `　⚠ 有 ${idle} 片盆地的目标不低于现在的地面，那里不会变` : ""}`, { undo: true });
        }}>{raising ? "算着…" : "应用"}</button>
      <button type="button" class="bt ghost tr" id="upliftDiscard" disabled={!draft || raising} title="丢掉没应用的目标，已应用的不动"
        onClick={() => { mutateWorld(w => { discardUplift(w); }); showToast("已放弃没应用的目标", { undo: true }); }}>放弃</button>
    </div>
  );
}


/** 地形页底部的侵蚀一行（地貌 / 生态 / 高程三页共用）：手动档给「侵蚀」按钮，其余两档只说现在是哪一档、去哪改 */
function ErodeCtx() {
  const world = worldSig.value!, mode = erodeMode(world.meta);
  if (mode !== "base") return (
    <div class="hint">{mode === "all"
      ? <>侵蚀计算为<b>自动</b>：松笔后整图重算，地形还会再变一下。要笔落即最终，在设置里改成<b>手动</b></>
      : <>侵蚀计算已<b>关闭</b>：不刻沟谷，笔落即最终。可在设置里改</>}</div>
  );
  const pend = erodePending(world), busy = erodePhaseSig.value === "work";
  return (
    <>
      <div class="sec" style={{ marginTop: "4px" }}>侵蚀<span class="mini">手动 · 笔落即最终</span></div>
      <button type="button" class="bt tr" id="erodeNow" disabled={!pend || busy}
        title={busy ? "侵蚀计算中…" : pend ? "把现在的涂改收进底图，整图重算一遍侵蚀（可撤销）" : "没有要收进底图的涂改"}
        onClick={() => {
          mutateWorld(w => { foldIntoErosion(w); }, { grid: true });
          showToast("已把涂改收进底图，整图重算侵蚀（进度见顶栏）", { undo: true });
        }}>⛰ 侵蚀</button>
      <div class="hint">{pend ? "有涂改还没收进底图：" : "没有要收进底图的涂改"}{pend && <>点<b>侵蚀</b>给它们刻出沟谷，整图重算一遍</>}</div>
    </>
  );
}

/** 布景（景）：印章 chips + 橡皮模式钮（与印章同级）；大小滑杆在 fprops 随模式调「印章尺寸/橡皮半径」 */
function DecorCtx() {
  const kind = decorKindSig.value, erase = brushEraseSig.value;
  const pool = stampPoolSig.value;
  const pick = (k: string) => { decorKindSig.value = k; brushEraseSig.value = false; };
  const upload = (e: Event) => {
    const inp = e.currentTarget as HTMLInputElement, file = inp.files && inp.files[0];
    if (file) fileToAsset(file).then(a => { poolAdd(a); pick("img:" + a.id); }).catch(() => showToast("图片读取失败", { err: true }));
    inp.value = "";   // 允许连传同名文件
  };
  const mine = worldSig.value?.assets || [];
  /** 两份印章列表的一格：点图选用，✕ 移除 */
  const stamp = (a: Asset, tip: string, del: () => void) => (
    <span key={a.id} class={"stamp tr" + (!erase && kind === "img:" + a.id ? " on" : "")}>
      <button type="button" class="main tr" title={a.name || "印章"} aria-label={`印章「${a.name || "未命名"}」`} aria-pressed={!erase && kind === "img:" + a.id} onClick={() => pick("img:" + a.id)}>
        <img src={embeddedSrc(a.src)} alt="" />
      </button>
      <button type="button" class="del tr" title={tip} aria-label={`${tip}：「${a.name || "未命名"}」`} onClick={del}>✕</button>
    </span>
  );
  return (
    <>
      <div class="chips">
        {Object.keys(DECOR).map(k => (
          <button key={k} class="ch tr" aria-pressed={!erase && kind === k} onClick={() => pick(k)}>{DECOR[k].名}</button>
        ))}
        <button class="ch tr" aria-pressed={erase} title="通用擦除：抹掉笔刷半径内任意种类的布景（不限当前印章）"
          onClick={() => { brushEraseSig.value = true; }}>⌫ 橡皮</button>
      </div>
      <div class="sec" style={{ marginTop: "4px" }}>常用印章<span class="mini">你上传的·跨图复用</span></div>
      <div class="stamps">
        {pool.map(a => stamp(a, "从常用移除（不删已落的章）", () => {
          const back = poolRemove(a.id);
          if (kind === "img:" + a.id && !mine.some(x => x.id === a.id)) decorKindSig.value = "tree";
          showToast(`已从常用移除印章「${a.name || "印章"}」，图上已落的不动`, { action: { label: "撤销", run: back } });
        }))}
        <label class="stamp add tr" title="上传图片当印章（自动缩到 256px、随本图导出/分享）">＋
          <input type="file" accept="image/*" aria-label="上传图片当印章" style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} onChange={upload} /></label>
      </div>
      {mine.length > 0 && <>
        <div class="sec" style={{ marginTop: "4px" }}>本图印章<span class="mini">存在本图里·随导出/分享</span></div>
        <div class="stamps">
          {mine.map(a => stamp(a, "从本图删除，连同图上用它落下的布景", () => {
            deleteAssetAt(a.id);
            if (kind === "img:" + a.id && !poolGet(a.id)) decorKindSig.value = "tree";
          }))}
        </div>
      </>}
      <div class="hint">点一下放一个，按住播撒，右键删单个</div>
    </>
  );
}

/** 地点（点）：落点**类别**预选 chips（2026-07-30 由 16 个类型收成 4 类——一排全铺认不过来），旁边另给事件点（它不归四类，见 constants.NODE_CATS）。
    落的是该类默认型，具体型在检查器表单里改（那儿的下拉只列本类）。标注有专属「注」子工具 */
function AddCtx() {
  const ev = addTypeSig.value === "event", cat = nodeCatOf(addTypeSig.value);
  return (
    <>
      <div class="chips">
        {NODE_CAT_ORDER.map(k => (
          <button key={k} class="ch tr" aria-pressed={cat === k}
            title={NODE_CATS[k].types.map(t => NODE_STYLE[t].名).join(" / ")}
            onClick={() => pickAddType(NODE_CATS[k].def)}>
            {NODE_STYLE[NODE_CATS[k].def].sym}{NODE_CATS[k].名}
          </button>
        ))}
        <button class="ch tr" aria-pressed={ev} title="战役、条约、灾变这类带年份的事：同时出现在时间线与时间轴刻度上" onClick={() => pickAddType("event")}>{NODE_STYLE.event.sym}事件点</button>
      </div>
      <div class="hint">{ev ? `落点为事件点，${isTacSig.value ? "发生日" : "发生年份"}取时间轴当前，名称与子类型在检查器表单里改`
        : `落点为该类默认型「${NODE_STYLE[addTypeSig.value]?.名 || "城市"}」，具体类型在检查器表单里改`}</div>
    </>
  );
}

const RAIL_NOTE = "。轨道只是标注，不影响行军", RESHAPE_NOTE = "要改形状，换回「选择」点中它";
/** 连线（线）：类型选择 + 起点状态（对齐旧 link 面板）。战术图不供商路（战场图上是战略语汇噪音;
    残留选中态由 boot 的守卫 effect 回落 road,与军工具非战术回落同规） */
function LinkCtx() {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const linkFrom = linkFromSig.value;
  const fromNode = linkFrom ? world.nodes.find(n => n.id === linkFrom) : null;
  return (
    <>
      <div class="chips">
        {(Object.keys(EDGE_STYLE) as Edge["type"][]).filter(tp => tp !== "trade" || !tac).map(tp => (
          <button key={tp} class="ch tr" aria-pressed={linkTypeSig.value === tp} onClick={() => pickLinkType(tp)}>
            <span class="sw" style={{ background: EDGE_STYLE[tp].color, borderRadius: "2px", height: "4px" }} />{EDGE_STYLE[tp].名}
          </button>
        ))}
      </div>
      {linkTypeSig.value !== "river" && linkTypeSig.value !== "wall" && <div class="seg" role="group" aria-label="画法">
        <button type="button" class={"tbtn" + (linkFreeSig.value ? "" : " on")} aria-pressed={!linkFreeSig.value} onClick={() => setLinkFree(false)}>连两地</button>
        <button type="button" class={"tbtn" + (linkFreeSig.value ? " on" : "")} aria-pressed={linkFreeSig.value} onClick={() => setLinkFree(true)}>手画折线</button>
      </div>}
      <div class="hint">{linkTypeSig.value === "river"
        ? <>按住拖一笔画出河道，名字与水面宽在检查器里改；{RESHAPE_NOTE}</>
        : linkTypeSig.value === "wall"
        ? <>按住拖一笔画出壁垒、长城、堑壕或岸线，齿朝哪边在检查器里翻；{RESHAPE_NOTE}</>
        : linkFreeSig.value
        ? <>按住拖一笔，起讫落在地点上会接到它的位置（之后挪动地点，线不跟着走）；{RESHAPE_NOTE}{linkTypeSig.value === "rail" && RAIL_NOTE}</>
        : fromNode
        ? <>起点：<b>{fromNode.名称 || fromNode.id}</b>。拖到或点击另一个地点成线，右键取消</>
        : <>按住一个地点拖到另一个，或依次点两个{linkTypeSig.value === "rail" && RAIL_NOTE}</>}</div>
    </>
  );
}

/** ⏳ 新对象时间段（对齐旧 eraNew）：勾选后新画的对象带 since/until */
function EraCtx() {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const era = eraNewSig.value;
  /* 造山 / 造盆地的橡皮擦的是目标，不看时段 */
  const brush = editSubSig.value === "terrain" && !(terrainAxisSig.value === "height" && upliftModeOf(upliftModeSig.value, world.meta) !== "sculpt");
  /* 倒置的时段会让之后新画的东西一件也不出现：改完一格或勾上时报 */
  const noteSpan = () => { const e = eraNewSig.peek(), bad = e.on && spanIssue(e, t => fmtWhenForm(cal, tac, t)); if (bad) noteFormWarn(`⏳ 新对象时间段　${bad}`); };
  return (
    <>
      <label class="sec" style={{ marginTop: "4px", cursor: "pointer" }}>⏳ 给接下来新画的东西加时段
        <span class="mini"><input type="checkbox" checked={era.on}
          onChange={e => { eraNewSig.value = { ...eraNewSig.peek(), on: (e.currentTarget as HTMLInputElement).checked }; noteSpan(); }} /></span>
      </label>
      {era.on && <SpanOwn id="era_" name="新画对象的时段" span={era} inWorld={false} setNow={() => { eraSinceNow(); noteSpan(); }} onSet={v => {
        const e = { ...eraNewSig.peek() };
        putSpan(e, v);
        eraNewSig.value = { on: e.on, since: e.since ?? null, until: e.until ?? null };
        noteSpan();
        return true;
      }} />}
      <div class="hint">{era.on ? "之后新画的东西只在这段时间存在（止不含，留空一侧＝不限）" : "勾上以后，新画的东西只在你填的那段时间存在"}；{brush
        ? era.on ? "笔与橡皮只改这段时间的地形，时段之外原样" : "没勾时，叠着几层的地方橡皮一次擦一层" : "已有对象的时段选中它、在检查器里改"}</div>
    </>
  );
}

export function DrawPane() {
  const world = worldSig.value;
  if (!world) return null;
  const sub = editSubSig.value;
  const pick = pickEditSub;   // 再点当前子工具＝退回选择态；连带清理见 state.pickEditSub
  return (
    <>
      <div class="sec">子工具
        <button type="button" class="mini tr" title="撤销 (Ctrl+Z)" disabled={!canUndoSig.value} onClick={undoWorld}>↶ 撤销</button>
        <button type="button" class="mini tr" title="重做 (Ctrl+Y)" disabled={!canRedoSig.value} onClick={redoWorld}>↷ 重做</button>
      </div>
      <div class="stgrid" id="stgrid">
        {SUBS.map(({ s, g, n }, i) => (
          <button key={s} class="st tr" aria-pressed={sub === s} title={`Shift+${i + 1}`} onClick={() => pick(s)}>
            <span class="g">{g}</span><span class="n">{n}</span>
          </button>
        ))}
      </div>
      {(sub === "select" || sub === "label") && <div class="hint">{sub === "select"
        ? "点选，拖着移动；空白处拖＝框选。选中了地点或框选时方向键微调；Delete 删除。选中手画的线，拖线上的圆点改形状，右键删一个"
        : isTacSig.value ? "点空白处落一条文字，或选一种记号，记留在地上的事。两军之间的线在「军」里画，跟着部队走的状态在部队的「动向」里"
        : "点空白处落一条文字，内容与字号在检查器里改"}</div>}
      {sub === "add" && <AddCtx />}
      {sub === "paint" && <PaintCtx />}
      {sub === "terrain" && <TerrainCtx />}
      {sub === "decor" && <DecorCtx />}
      {sub === "link" && <LinkCtx />}
      {sub === "label" && isTacSig.value && (
        <div class="chips" role="group" aria-label="落什么">
          {[["", "文字"] as const, ...noteMarkChoices(isModern(worldSig.value?.meta), noteMarkSig.value)].map(([k, t]) => (
            <button key={k} type="button" class="ch tr" aria-pressed={noteMarkSig.value === k} onClick={() => { noteMarkSig.value = k; }}>{t}</button>
          ))}
        </div>
      )}
      {["add", "link", "terrain", "decor", "label"].includes(sub)
        && !(sub === "add" && addTypeSig.value === "event")   // 事件点按年份定位；气候分区不带时段
        && !(sub === "terrain" && terrainAxisOf(terrainAxisSig.value, isTacSig.value) === "clim") && <EraCtx />}
      <div class="hint">改动自动保存</div>
    </>
  );
}
