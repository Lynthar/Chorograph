/* 设置弹层（UI 1:1 还原 v0.14 #settings；2026-08-13 尺度定形批改「创建时定形」）：
   两种模式（对齐旧 settingsMode）：
   · app＝改当前世界参数——**尺度冻结**：世界形态/星球半径/每度里程/经纬范围（战术=中心+直径）
     创建后锁定（同「历法结构创建后锁定」的先例与 UI 语言），此处只读摘要；可改的只剩
     名称/地形初稿/地势起伏/纪元前缀/库名与数据区。要改尺寸走「以此参数新建」＝带当前参数
     预填打开创建分支（创建时才是谈判尺寸的时刻）。
   · create＝从图库新建（隐藏数据区与应用钮）；带**实时尺度读数**（格边/最小笔刷/档数——
     物理在创建那一刻可见、可谈、然后定死，与「地势定形」同一个可读性哲学）。
   卡片以 token 为 key 整体重挂=每次打开重灌表单。 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { appForm, applyForm, carriedMeta, createForm, gen2Offered, newTerrain, newWorld, sizeMeta, sizeReadout, snapBox, snapRiverFate, switchMarch, v2Style, yearIssue, yearReadout, type CreateCtx, type Form, type FormKey } from "../app/settingsform.ts";
import { WORLD_KM_PER_DEG, WORLD_RADIUS_KM } from "../core/world.ts";
import { lonRefLock, TAC_DIA_KM, tacDiaClamp, TPL_DIA_MAX_KM } from "../core/tactical.ts";
import { TPL_NAME, TPL_ORDER, tplOf } from "../core/battlefield.ts";
import { GEN_SEED_MAX } from "../core/terrain.ts";
import { GEN2_SEED_MAX, isGen2, LAND_RANGE, landFrac, type Gen2Style } from "../core/gen2.ts";
import { calOf, yearEg } from "../core/calendar.ts";
import { DEFAULT_BBOX } from "../core/types.ts";
import type { MarkShape, Meta } from "../core/types.ts";
import { CLIMATE, CLIMATE_ORDER, MARK_PX, MARK_SHAPES, PERIOD_NAME } from "../core/constants.ts";
import { SNOW_M, exagFor, exagSetOf } from "../render/material.ts";
import { errText } from "../core/util.ts";
import { MARCH_STAMP, marchStamped } from "../core/units.ts";
import { shiftText } from "./marchread.ts";
import { gridGeom, gridStepDeg } from "../core/grid.ts";
import { frameLonRef, kmPerDeg, flatKmPerDeg, lonRefOf } from "../core/geo.ts";
import { fmtBrushKm } from "../core/brush.ts";
import { calOverlaySig, calSavedSig, calTemplatesSig, closeSettings, isTacSig, libActionsSig, marchMoveReqSig, marchMoveSig, prefsOpenSig, rendererSig, setUiPrefs, settingsSig, showToast, uiPrefsSig, worldSig, readOnlySig, type SettingsMode, watersSig } from "../app/state.ts";
import { guessedSeaCells } from "../core/waters.ts";
import { pickCalendarCfg } from "../data/calstore.ts";
import { fmtBytes, requestPersist, storageState, type StorageState } from "../data/persist.ts";
import { scrimProps, useModalFocus } from "./modal.ts";
import { snapNumInput } from "./numfield.ts";
import { calendarOptions } from "./calendarOptions.tsx";
import { ERODE_MODES, erodeMode, workScaleOf, type ErodeMode } from "../core/erode.ts";

const randSeed = (v2: boolean) => Math.floor(Math.random() * (v2 ? GEN2_SEED_MAX : GEN_SEED_MAX)) + 1;
const GEN2_STYLES: [Gen2Style, string][] = [["mono", "单块大陆"], ["multi", "多块大陆"], ["isles", "群岛"]];

/** 表单的每一项在哪个控件上（单选组取选中的那一个）。某一刻没渲染的行读出来就没有这一项，落值那边当「不动」 */
const CTRL: Record<FormKey, string> = {
  名称: "#sw_name", vault: "#sw_vault", terrain: "[name=sw_terr]:checked", genStyle: "#sw_genstyle", genSeed: "#sw_genseed",
  genLand: "#sw_genland", genMtn: "#sw_genmtn", genIsl: "#sw_genisl", genRiv: "#sw_genriv", genWater: "#sw_genwater",
  relief: "#sw_relief", climate: "#sw_climate", contourM: "#sw_contourm", period: "[name=sw_period]:checked", lonRef: "#sw_lonref",
  outside: "[name=sw_out]:checked", exag: "#sw_exag", erode: "[name=sw_erode]:checked", mark: "[name=sw_mark]:checked", markPx: "#sw_markpx",
  mn_sq: "#sw_mn_sq", mn_ci: "#sw_mn_ci", mn_tri: "#sw_mn_tri", era: "#sw_era_app",
  model: "[name=sw_model]:checked", radius: "#sw_radius", kmdeg: "#sw_kmdeg", lonMin: "#sw_lonmin", lonMax: "#sw_lonmax", latMin: "#sw_latmin", latMax: "#sw_latmax",
  clon: "#sw_clon", clat: "#sw_clat", dia: "#sw_dia", byear: "#sw_byear", tpl: "#sw_tpl", tplSeed: "#sw_tplseed", cal: "#sw_calkind"
};
function readForm(box: HTMLElement | null): Form {
  const v: Form = {};
  if (box) for (const k of Object.keys(CTRL) as FormKey[]) {
    const el = box.querySelector<HTMLInputElement | HTMLSelectElement>(CTRL[k]);
    if (el) v[k] = el.type === "checkbox" ? ((el as HTMLInputElement).checked ? "1" : "") : el.value;
  }
  return v;
}

/** 「晕渲夸张」下拉的档（倍）；档外的存档值另立「（自定义）」一项 */
const EXAG_CHOICES = [1, 2, 4, 8, 16, 32, 64, 128];

/** 时代（战术图专有；创建与设置同一行）：现代解锁雷达等近现代账目。普通函数直接返回节点，不是组件（同 KeyRow 之训） */
function PeriodRow({ modern }: { modern: boolean }) {
  return (
    <div class="setrow" role="group" aria-labelledby="sw_period_lab"><label id="sw_period_lab">时代</label>
      <label><input type="radio" name="sw_period" value="ancient" defaultChecked={!modern} /> {PERIOD_NAME.ancient}</label>
      <label><input type="radio" name="sw_period" value="modern" defaultChecked={modern} /> {PERIOD_NAME.modern}</label>
      <span class="sub" title="现代：部队表单多出雷达（探测半径 / 天线高度 / 目标高度），层面板多「雷达覆盖」；改回古代只收起这些行，已填的数据不丢">现代多出雷达；随时可改</span>
    </div>
  );
}

/** 部队记号（既有图可改）：大小自动 / 手动（手动出一个滑杆，定值、不随缩放）与三种形状各代表什么。
    模块级组件（手动与否要受控，滑杆才跟着出没）；值在 apply 里按 id 读 */
function MarkRows({ m, tac }: { m: Meta; tac: boolean }) {
  const [hand, setHand] = useState(m.markPx != null);
  const [px, setPx] = useState(m.markPx ?? 16);
  const names = m.markNames || {};
  return (
    <>
      <div class="setrow" role="group" aria-labelledby="sw_mark_lab"><label id="sw_mark_lab">记号大小</label>
        <label><input type="radio" name="sw_mark" value="auto" defaultChecked={!hand} onChange={() => setHand(false)} /> 自动</label>
        <label><input type="radio" name="sw_mark" value="hand" defaultChecked={hand} onChange={() => setHand(true)} /> 手动</label>
        {hand && <><input type="range" id="sw_markpx" aria-label="记号大小（像素）" min={MARK_PX[0]} max={MARK_PX[1]} step={1} value={px}
          onInput={e => setPx(+(e.currentTarget as HTMLInputElement).value)} /><span class="sub">{px} 像素</span></>}
        <span class="sub" title="自动：放大到底 12 像素，缩远了往小里收、最小 9 像素，只为缩远了还看得见。手动：这张图固定用滑杆的大小，不随缩放变；只读分享与出图也按它">{hand ? "定值，不随缩放" : "放大到底 12 像素，缩远渐小到 9"}</span>
      </div>
      <div class="setrow"><label>形状代表什么</label>
        {(Object.keys(MARK_SHAPES) as MarkShape[]).map(k => <input key={k} type="text" id={"sw_mn_" + k} aria-label={`${MARK_SHAPES[k]}代表什么`} style={{ width: "6em" }}
          placeholder={MARK_SHAPES[k]} defaultValue={names[k] || ""} title={`${MARK_SHAPES[k]}代表什么（如 步兵）：部队表单的形状下拉跟着写${tac ? "；填了的进出图的图例" : ""}`} />)}
        {tac && <span class="sub">填了的进出图图例</span>}
      </div>
    </>
  );
}

/** 侵蚀计算档（既有图可改；缺键＝自动，新图出生时盖章手动）。普通函数直接返回节点，不是组件（同 PeriodRow） */
function ErodeRow({ cur }: { cur: ErodeMode }) {
  return (
    <div class="setrow" role="group" aria-labelledby="sw_erode_lab"><label id="sw_erode_lab">侵蚀计算</label>
      {(Object.keys(ERODE_MODES) as ErodeMode[]).map(k => <label key={k}><input type="radio" name="sw_erode" value={k} defaultChecked={cur === k} /> {ERODE_MODES[k].名}</label>)}
      <span class="sub" title="手动时，点地形工具里的「侵蚀」把涂改收进底图、整图重算。从自动改成手动，已有的地形不变">自动＝松笔后重算；手动＝点「侵蚀」才重算；关闭＝不刻沟谷。随时可改</span>
    </div>
  );
}

/** 行军耗时口径（没用上最新口径的战术图才出；byEffort＝已经按折合里程算，只差绕弯的路没拉直）：立即执行，不走「应用」。换之前先由外壳逐支按两种口径各算一遍（marchMoveSig），报会有几段变色；关掉面板＝取消 */
function MarchRow({ byEffort }: { byEffort: boolean }) {
  const mv = marchMoveSig.value, drop = () => { marchMoveSig.value = null; };
  useEffect(() => drop, []);
  return (
    <div class="setrow" role="group" aria-labelledby="sw_march_lab"><label id="sw_march_lab">行军耗时口径</label>
      {!mv ? <>
        <button key="ask" type="button" class="tbtn" title="先把全图的行程按两种口径各算一遍，报会有几段变色，再由你定换不换" onClick={() => { marchMoveReqSig.value = true; }}>换成新口径…</button>
        <span class="sub">{byEffort ? "现在绕弯的路会多算百分之六七的里程；新口径按拉直的路线算" : "现在只按里程算；新口径把地形与官道算进耗时，多出强行军一档"}</span>
      </> : mv.run ? <>
        <progress aria-label="比对进度" value={mv.done} max={mv.total} />
        <span class="sub">正在比对 {mv.done} / {mv.total} 支</span>
        <button key="stop" type="button" class="tbtn" onClick={drop}>取消</button>
      </> : <>
        <button key="go" type="button" class="tbtn" onClick={switchMarch}>换成新口径</button>
        <button key="no" type="button" class="tbtn" onClick={drop}>先不换</button>
        <span class="sub" aria-live="polite">{shiftText(mv.shift)}{mv.failed.length ? `（有 ${mv.failed.length} 支没算出来，没数进去）` : ""}；换了可以撤销</span>
      </>}
    </div>
  );
}

/** 经度换算（战术图；新建时勾选，既有图没锁住时可改）。kmLon＝这张图上一度真实经度合多少公里 */
function LonRefRow({ on, lock, kmLon, create }: { on: boolean; lock: boolean; kmLon: number; create: boolean }) {
  const km = kmLon.toFixed(1);
  return (
    <div class="setrow"><label for="sw_lonref">经度换算</label>
      <label><input type="checkbox" id="sw_lonref" defaultChecked={on} disabled={lock} /> 按真实经度读写</label>
      <span class="sub" title="勾上：光标读数、表单里的经度与 GeoJSON 导入都按真实经度换算——同一纬度上东西向一度比南北向一度短。不勾：经纬一度一样长，照真实经纬度放的地点东西向会被拉开。与真实地理无关的战场勾不勾都行">{
        lock ? "这张图的经度生成时就按纬度压过，关掉读数就错，所以锁着"
          : create ? `这个纬度上一度经度约 ${km} km；要照真实经纬度放地点就勾上，建好后设置里可改`
            : `这张图上一度经度约 ${km} km；改它不挪已放的对象，它们的经度读数会变`}</span>
    </div>
  );
}

function SettingsCard({ mode, from }: { mode: SettingsMode; from?: Meta }) {
  const create = mode === "create";
  const world = worldSig.value;
  const m = (!create && world && world.meta) || {}, guessed = !create && watersSig.value ? guessedSeaCells(watersSig.value) : 0;
  /* 预填源：app=当前图 meta;create=「以此参数新建」带来的 meta（普通新建为空） */
  const base: Meta | null = create ? (from || null) : m;
  const acts = libActionsSig.value;
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);   // 卡片按 key={token} 每次打开重挂＝进场收焦点、关闭时还原（父件 st 为 null 时整件卸载）
  const fileRef = useRef<HTMLInputElement>(null);
  const geoRef = useRef<HTMLInputElement>(null);
  /* 新建的图种（柱B）：战略图（世界/疆域，按年）／战术战场（一战，按日与时，**恒平面**） */
  const [tacNew, setTacNew] = useState(create && !!base && base.mapKind === "tactical");
  const gen2On = create ? !tacNew : gen2Offered(m);
  /* 缺省种子每次打开只抽一次：种子框非受控、没动过时显示值跟着 defaultValue 走，每次重绘重抽＝拖滑杆种子跟着变 */
  const [seed0] = useState(() => randSeed(gen2On));
  /** 各控件的预填 */
  const shown: Form = create ? createForm(base, tacNew, seed0, String((world?.meta || {}).vault || "")) : appForm(m, seed0);
  /* 打开那一刻从控件读到的值：「应用」只写与它不同的项。取控件上的而不是 shown——滑杆会把档外值吸到最近一格 */
  const was = useRef<Form>({});
  useLayoutEffect(() => { was.current = readForm(box.current); }, []);
  /* 地形初稿：选中哪一项是受控的（生成参数那几行、模板那一行随它出没）；底稿类的几项（示例、环岛、底稿）按存着的那一项出，选走了还点得回来 */
  const [terr, setTerr] = useState<string>(shown.terrain!);
  const pickKind = (tac: boolean): void => { setTacNew(tac); setTerr(newTerrain(base, tac)); setNumWarn(""); };   // 两种图各有各的数值框：上一种的提示不带过来
  /* 纪年历法：下拉值＝earth / default（内置 12×30，缺省不落盘）/ 模板 id / keep（「以此参数新建」带进来的）。
     ⚠ 带进来的历法必须有自己的选项：档外值在下拉里无一命中＝浏览器选首项，原图的历法就静默换成默认的 */
  const baseCalKeep = create && base && base.calendar && (base.calendar.kind !== "earth")
    && Object.keys(pickCalendarCfg(base.calendar)).length > 0;
  const [calSel, setCalSel] = useState<string>(
    create && base && (base.calendar || {}).kind === "earth" ? "earth" : (baseCalKeep ? "keep" : "default"));
  const calKind = calSel === "earth" ? "earth" : "custom";
  const [yearWarn, setYearWarn] = useState("");   // 「战役年份」读不出来的原因：点了创建才查，改了框、换了历法或图种就撤
  useEffect(() => setYearWarn(""), [calSel, tacNew]);
  /* 从这里开历法弹层存下的那一份，回来就选上它 */
  useEffect(() => { calSavedSig.value = null; return calSavedSig.subscribe(s => { if (s) setCalSel(s.id); }); }, []);
  /* 实时尺度读数的重算扳机（表单非受控,onInput 冒泡到卡片容器时 bump 一下） */
  const [, setRoTick] = useState(0);
  const bumpRo = () => setRoTick(t => t + 1);
  /* 数值框离焦即钳并说出来：min/max 拦不住键入，打不进合法值时 .value 恒是空串。
     ⚠ 挂 change 不挂 input——逐键钳会让「140」在敲到「1」时就跳成 20 */
  const [numWarn, setNumWarn] = useState(() => create && base && base.bbox && !tacNew ? snapBox({ model: base.worldModel }, { lonMin: String(base.bbox.lonMin), lonMax: String(base.bbox.lonMax), latMin: String(base.bbox.latMin), latMax: String(base.bbox.latMax) }).note : "");
  const snapNum = (lo: number, hi: number, k: FormKey, 名: string, unit = "") =>
    (e: Event): void => { setNumWarn(snapNumInput(e.currentTarget as HTMLInputElement, lo, hi, +shown[k]!, 名, unit)); bumpRo(); };
  /* 世界形态受控：它决定半径与每度里程哪一行出现。战术分支恒平面 */
  const [model, setModel] = useState<string>(shown.model || "sphere");
  /** 经纬四框一起收、写回框里、说出为什么（一处改动或换了形态都整框过一遍） */
  const snapBoxes = (mdl: string): void => {
    const { box: b, note } = snapBox({ ...readForm(box.current), model: mdl }, shown);
    for (const k of ["lonMin", "lonMax", "latMin", "latMax"] as const) q<HTMLInputElement>(CTRL[k]).value = String(b[k]);
    setNumWarn(note);
    bumpRo();
  };
  const pickModel = (mdl: string): void => { setModel(mdl); snapBoxes(mdl); };
  const curCal = calOf(m.calendar);
  /* v2 自动生成不给「无」：起伏为 0 且无高程涂改时侵蚀整个不跑，山体只剩宏观网插值的光滑面。
     存档里已是 0 的 v2 图照列一项（悄悄换档＝点应用就换了观感），其余落在 0 上的改取自然 */
  const relCur = +shown.relief!, v2Auto = gen2On && terr === "auto";
  /* 新建战术战场选了战场模板：同样不给「无」——底稿四百米一个样点，山坡上的细节全靠起伏与侵蚀补 */
  const tplOn = create && tacNew && terr === "tpl";
  const [relPick, setRelPick] = useState<number | null>(null);   // 本次在下拉里选的档：这一行随图种挪位会重挂，靠它留住
  const relWant = relPick ?? relCur, relKeep0 = !create && isGen2(m) && relCur === 0;
  const relShown = (v2Auto || tplOn) && relWant === 0 && !relKeep0 ? 0.7 : relWant;
  /** 面板现在的值（首帧还没挂上时就是预填）；受控的两项取状态，控件要等这一帧画完才跟上 */
  const now: Form = { ...shown, ...readForm(box.current), terrain: terr, model };
  const ctx: CreateCtx = { tac: tacNew, from: base, shown, templates: calTemplatesSig.value };
  const size = create ? sizeMeta(now, ctx) : m, yearSaid = create && tacNew ? yearReadout(now, ctx) : "";
  const tplNow = create ? null : tplOf(m), impNow = !create && !tplNow && world?.terrainSnap?.src === "import";   // 既有图的底稿是哪一种
  const leftSnap = !create && shown.terrain === "snapshot" && terr !== "snapshot", fate = leftSnap && world ? snapRiverFate(world) : "";
  const lonLock = !create && world ? lonRefLock(world) : false;   // 经度换算：锁在关的图（战略图、从平面母图生成的）不出这一行
  const tacDia = tacDiaClamp(parseFloat(now.dia!) || +shown.dia!);
  const bboxTip = model === "sphere"
    ? "决定地形网格的边界，创建后锁定。整颗星球：经度 -180 ~ 180、纬度 -90 ~ 90；一块大陆大约跨 40° × 30°（缺省 82 ~ 130°E、22 ~ 54°N）。图幅越大地形格越粗：半径 10000 km 的星球上，缺省图幅约 7 km 一格，整球约 36 km 一格。自动生成暂不把东西两边接起来，整球图的经线接缝和南北两极会各留一圈海。跨 180° 经线的图幅不支持"
    : "决定地形网格的边界，创建后锁定。平面的度只是标尺：跨度 × 每度里程就是图幅的宽高，如 40° × 111 km ≈ 4400 km。图幅越大地形格越粗。经跨最多 3600、纬跨最多 1700";
  const q = <T extends HTMLElement>(sel: string) => box.current!.querySelector<T>(sel)!;
  /** 「陆地占比」滑杆的实得读数（滑杆是档内位置，读数换算成本档的陆地占比） */
  const landPct = (): string => {
    const sty = v2Style(now.genStyle), [lo, , hi] = LAND_RANGE[sty];
    return `约 ${Math.round(100 * landFrac(sty, +now.genLand!))}%（${GEN2_STYLES.find(([v]) => v === sty)![1]}一档在 ${Math.round(lo * 100)}%～${Math.round(hi * 100)}% 之间）`;
  };
  /** 「地势起伏」一行：自动生成（v2）排在三个滑杆下、不给「无」，其余图排在最细等高距上方。普通函数返回节点，不是组件 */
  const reliefRow = () => {
    const opts: [number, string][] = [[0.35, "柔和"], [0.7, "自然"], [1, "险峻"]];
    if (!v2Auto && !tplOn) opts.unshift([0, "无（不加起伏，也不侵蚀）"]);
    /* 档外值另立一项、按存档值算（选走了也留在列表里）：无一 option 命中＝浏览器选首项 */
    const oddV = opts.some(([v]) => v === relCur) || (relCur === 0 && !relKeep0) ? null : relCur;
    /* 工作档 1 倍的自动生成图：中尺度已解出两格以上的山，起伏只许补两格以下的带，而这一档的防混叠门只放两格以上的——
       规则场里起伏恒为零，只有放大后的块层跟着变（读数、等高线不变），说明照实写 */
    const gg = gridGeom(size), relFlat = v2Auto && workScaleOf(size, gg.cols, gg.rows) === 1;
    const tip = (v2Auto ? "山脉多少与高低由上面的「山地多少」定，这里只管山里的细节。" : tplOn ? "山有多高由模板和种子定，这里只管山里的细节。" : "")
      + "在地形原有的高度上给山地加细碎起伏，越高越崎岖；侵蚀顺着起伏刻出沟谷，起伏越大沟谷越深。"
      + (v2Auto ? "自动生成的图没有「无」：不加起伏就不跑侵蚀，山体只剩一片光滑。" : tplOn ? "按模板生成的图不给「无」：模板的底稿四百米一个样点，更细的全靠起伏与侵蚀补。" : "选「无」不加起伏，图上没有高程涂改时也不跑侵蚀。")
      + (relFlat
        ? `这张图格数多（${Math.round(gg.cols * gg.rows / 1e4)} 万格），侵蚀按原网格算、不再细分，两格（${fmtBrushKm(2 * gridStepDeg(size) * kmPerDeg(size))}）以上的山与谷已由生成器算好，这一档只改放大之后山坡上的细节：光标读数、等高线、标高点、视域都不跟着变。`
        : "光标读数、等高线、标高点、视域都按改后的高程算；")
      + "你画的地形与高程涂改不受影响。只想让画面更立体，改界面偏好里的「山影深浅」";
    return (
      <div class="setrow"><label for="sw_relief">地势起伏</label>
        {/* ⚠ 初值必须落在 option 的 selected 上：核心 Preact 的 <select defaultValue> 不生效，
            选中项会停在首项，「什么都不改点应用」就把起伏静默换掉并落盘 */}
        <select id="sw_relief" onChange={e => setRelPick(+(e.currentTarget as HTMLSelectElement).value)}>
          {oddV != null && <option value={String(oddV)} selected={relShown === oddV}>{oddV === 0 ? "无（旧设置：不加起伏，也不侵蚀）" : `${oddV}（自定义）`}</option>}
          {opts.map(([v, 名]) => <option key={v} value={String(v)} selected={v === relShown}>{名}</option>)}
        </select>
        <span class="sub" title={tip}>{relFlat ? "只改放大后山坡上的细节；读数、等高线不跟着变" : v2Auto ? "山里有多崎岖、沟谷刻多深；山脉多少看「山地多少」" : tplOn ? "山里有多崎岖、沟谷刻多深；山有多高由模板定" : "山地有多崎岖、沟谷刻多深；改了高程读数跟着变"}</span>
      </div>
    );
  };
  const apply = () => { applyForm(readForm(box.current), was.current); closeSettings(); };
  const doNew = () => {
    if (!create) {
      /* 以此参数新建＝换到 create 模式，预填带上面板里改了还没应用的（token +1＝卡片整体重挂重灌表单）。
         尺寸在创建表单里可改——「创建时决定」的另一半：这里才是谈判尺寸的地方。 */
      if (world) settingsSig.value = { mode: "create", token: ((settingsSig.peek() || { token: 0 }).token) + 1, from: carriedMeta(world, readForm(box.current), was.current) };
      return;
    }
    const v = readForm(box.current), bad = yearIssue(v, ctx);
    if (bad) { setYearWarn(bad); q<HTMLInputElement>(CTRL.byear).focus(); return; }
    const w = newWorld(v, ctx, new Date().toISOString().slice(0, 10));
    closeSettings();
    acts?.createWorld(w, numWarn);
  };
  /** 换一换：只换框里的数，与旁边的滑杆一样等点「应用」或「创建」 */
  const reroll = (sel: string, v2: boolean) => { q<HTMLInputElement>(sel).value = String(randSeed(v2)); };
  /* app 模式的尺度摘要（只读;边长按纬跨×每度里程＝两种世界模型同式） */
  const scaleDesc = (): string => {
    const b = m.bbox || DEFAULT_BBOX, cell = `格边 ${fmtBrushKm(gridStepDeg(m) * kmPerDeg(m))}`;
    if (m.mapKind === "tactical") {
      const side = Math.round((b.latMax - b.latMin) * kmPerDeg(m));
      return `${m.worldModel === "flat" ? "平面战场" : "球面战场（旧档）"} · 边长≈${side} km · ${cell}`;
    }
    const md = m.worldModel === "flat" ? `平面 · 每度 ${Math.round(flatKmPerDeg(m))} km` : `球面 · 半径 ${m.planetRadiusKm != null ? m.planetRadiusKm : 10000} km`;
    return `${md} · 经度 ${b.lonMin}~${b.lonMax}° · 纬度 ${b.latMin}~${b.latMax}° · ${cell}`;
  };

  /* 只读（分享/演示）：世界参数与一切写入动作整块让位，只留偏好入口 + 导出/出图/转发分享 */
  const ro = readOnlySig.value;
  /* 战场中心那行的悬停说明：地形初稿取自哪里随初稿档变 */
  const centerTip = "图幅正中那一点的经纬度，定本图的经纬度读数与量距基准；与真实地理无关就随手填（战场恒平面，纬度不再影响格子形状）" + (
    terr === "auto" ? "。自动生成按图幅取形，与中心无关"
      : terr === "sample" || terr === "island" ? "。地形初稿从示例大陆 / 四海环岛的哪一块切出也由它定" : "");
  return (
    <div class="modal" ref={box} role="dialog" aria-modal="true" aria-labelledby="setTitle" tabIndex={-1}>
      <div class="mo-head">
        <span class="t" id="setTitle">{create ? "🆕 新建地图" : "⚙ 设置"}</span>
        <span class="s">{create ? (tacNew ? "先定战场位置与尺度" : "先定世界形态与尺度") : ro ? "数据与出图（只读分享）" : "本图参数 · 数据与出图"}</span>
        <button class="x tr" aria-label="关闭" onClick={closeSettings}>✕</button>
      </div>
      <div class="mo-body" onInput={bumpRo}>
      {create && !from && (
        <div class="setrow" style={{ paddingBottom: "10px", borderBottom: "1px solid var(--q-ln)" }}><label>内置示例</label>
          <button type="button" class="tbtn" title="以内置示例（单块大陆）新开一张地图" onClick={() => { closeSettings(); acts?.newFromSample("mono"); }}>📜 示例 · 单块大陆</button>
          <button type="button" class="tbtn" title="以内置示例（多块大陆）新开一张地图" onClick={() => { closeSettings(); acts?.newFromSample("multi"); }}>📜 示例 · 多块大陆</button>
          <span class="sub">两张自动生成的示例，点一下直接建好打开</span>
        </div>
      )}
      {!create && (
        <div class="setrow"><label>界面偏好</label>
          <button type="button" class="tbtn" id="sw_prefs" onClick={() => { prefsOpenSig.value = true; }}>⚙ 界面偏好…</button>
          <span class="sub">主题、密度、山影深浅；本机所有地图共用</span>
        </div>
      )}
      {!ro && <>
      {create && (
        <div class="setrow"><label id="sw_mapkind_lab">地图种类</label>
          <div class="seg" role="group" aria-labelledby="sw_mapkind_lab">
            <button type="button" class={"tbtn" + (tacNew ? "" : " on")} aria-pressed={!tacNew} onClick={() => pickKind(false)}>🗺 战略图（世界·按年）</button>
            <button type="button" class={"tbtn" + (tacNew ? " on" : "")} aria-pressed={tacNew} onClick={() => pickKind(true)}>⚔ 战术战场（一战·按日与时）</button>
          </div>
          <span class="sub" title="战场尺度曲率无意义，故恒平面；兵棋与公里网随之开启。战略图的笔刷一般 20 km 起步">战场＝以一点为心的平面方图，时间细到日与时；更大的战区用战略图</span>
        </div>
      )}
      {/* 换图种即换默认名（key 换＝重挂）：战场叫「新地图」与标签打架；已输入的名字让位于图种切换 */}
      <div class="setrow"><label for="sw_name">{create && tacNew ? "战场名称" : "地图名称"}</label>
        <input type="text" id="sw_name" class="wide" key={create && tacNew ? "tacname" : "name"}
          defaultValue={shown.名称} /></div>
      {create && tacNew && (
        /* 图库新建恒为独立战场：跟随战略图的路径只在那张图里（看得见母图的经纬度） */
        <div class="setrow"><label>关联</label>
          <span class="sub">独立战场，历法与年份自成一套。要跟随某张战略图，到那张图里选中战役事件点、点「⚔ 生成战术图」</span></div>
      )}

      <h4>尺度</h4>
      {!create && (
        <div class="setrow"><label>世界尺度</label>
          <span class="sub">{scaleDesc()}——<b>创建后锁定</b>，要改尺寸用下方「🆕 以此参数新建地图」</span>
        </div>
      )}
      {!create && world && lonLock !== false && (
        <LonRefRow create={false} on={!!shown.lonRef} lock={lonLock === true} kmLon={kmPerDeg(m) * (lonRefOf(m) || frameLonRef(m.bbox || DEFAULT_BBOX)).k} />
      )}
      {/* 形态互斥的两行真删、不留隐藏输入：行不在就按预填值算（app/settingsform） */}
      {create && !tacNew && (
        <>
          <div class="setrow" role="group" aria-labelledby="sw_model_lab"><label id="sw_model_lab">世界形态</label>
            <label><input type="radio" name="sw_model" value="sphere" checked={model === "sphere"} onChange={() => pickModel("sphere")} /> 球面星球（大圆距离）</label>
            <label><input type="radio" name="sw_model" value="flat" checked={model === "flat"} onChange={() => pickModel("flat")} /> 平面（直线距离）</label>
            <span class="sub" title="世界形态、星球半径（平面是每度里程）与经纬范围定下地图的尺度，创建后不能再改；要换就在设置里「以此参数新建」一张">这一组创建后锁定</span>
          </div>
          {model === "sphere"
            ? <div class="setrow"><label for="sw_radius">星球半径 km</label><input type="number" id="sw_radius" min={WORLD_RADIUS_KM[0]} max={WORLD_RADIUS_KM[1]} step={100} defaultValue={shown.radius}
                onChange={snapNum(WORLD_RADIUS_KM[0], WORLD_RADIUS_KM[1], "radius", "星球半径", " km")} /><span class="sub" title={`大圆距离与每度里程都由它定；钳 ${WORLD_RADIUS_KM[0]}~${WORLD_RADIUS_KM[1]}`}>地球≈6371</span></div>
            : <div class="setrow"><label for="sw_kmdeg">每度里程 km/°</label><input type="number" id="sw_kmdeg" min={WORLD_KM_PER_DEG[0]} max={WORLD_KM_PER_DEG[1]} step={1} defaultValue={shown.kmdeg}
                onChange={e => { const el = e.currentTarget as HTMLInputElement; if (el.value.trim() === "") { setNumWarn(""); bumpRo(); return; } snapNum(WORLD_KM_PER_DEG[0], WORLD_KM_PER_DEG[1], "kmdeg", "每度里程", " km")(e); }} /><span class="sub" title="平面世界一度折多少公里——直线距离与格边都由它定">地球口径 111.19；留空＝{shown.kmdeg}</span></div>}
          <div class="setrow"><label>经度范围 °</label><input type="number" id="sw_lonmin" aria-label="经度范围 · 起" step={1} defaultValue={shown.lonMin} onChange={() => snapBoxes(model)} /> ~ <input type="number" id="sw_lonmax" aria-label="经度范围 · 止" step={1} defaultValue={shown.lonMax} onChange={() => snapBoxes(model)} />
            <span class="sub" title={bboxTip}>{model === "sphere" ? "西经填负数；整颗星球填 -180 ~ 180" : "度只是标尺：经跨 × 每度里程＝图宽"}</span></div>
          <div class="setrow"><label>纬度范围 °</label><input type="number" id="sw_latmin" aria-label="纬度范围 · 起" step={1} defaultValue={shown.latMin} onChange={() => snapBoxes(model)} /> ~ <input type="number" id="sw_latmax" aria-label="纬度范围 · 止" step={1} defaultValue={shown.latMax} onChange={() => snapBoxes(model)} />
            <span class="sub" title={bboxTip}>{model === "sphere" ? "南纬填负数；整颗星球填 -90 ~ 90" : "纬跨 × 每度里程＝图高"}</span></div>
        </>
      )}
      {create && tacNew && (
        <>
          <div class="setrow"><label>战场中心 °</label>
            <input type="number" id="sw_clon" aria-label="中心经度" min={-360} max={360} step={0.001} defaultValue={shown.clon} title="中心经度（东经为正）"
              onChange={snapNum(-360, 360, "clon", "中心经度", "°")} /> ,
            <input type="number" id="sw_clat" aria-label="中心纬度" min={-85} max={85} step={0.001} defaultValue={shown.clat} title="中心纬度（北纬为正）"
              onChange={snapNum(-85, 85, "clat", "中心纬度", "°")} />
            <span class="sub" title={centerTip}>图幅正中的经纬度；与真实地理无关就随手填</span></div>
          <div class="setrow"><label for="sw_dia">战场直径 km</label>
            <input type="number" id="sw_dia" min={TAC_DIA_KM[0]} max={TAC_DIA_KM[1]} step={1} defaultValue={shown.dia}
              onChange={e => {
                snapNum(TAC_DIA_KM[0], TAC_DIA_KM[1], "dia", "战场直径", " km")(e);
                if (terr === "tpl" && +(e.currentTarget as HTMLInputElement).value > TPL_DIA_MAX_KM) { setTerr("plain"); setNumWarn(w => (w ? w + "；" : "") + `战场模板只到 ${TPL_DIA_MAX_KM} km，地形初稿改成了空白平原`); }
              }} />
            <span class="sub" title={`图幅边长（${TAC_DIA_KM[0]}~${TAC_DIA_KM[1]} km）。约 160 km 以内格边恒 100 m；再大总格数封顶，格边随边长放粗（1000 km 约 0.6 km 一格）。照真实经纬度放地点的图，图幅越大南北两端的东西向距离偏得越多`}>野战 15~40、会战 40~120、战役数百</span></div>
          <LonRefRow create on={!!shown.lonRef} lock={false} kmLon={kmPerDeg(size) * frameLonRef(size.bbox!).k} />
        </>
      )}
      {/* 网格密度不是设置项：创建时按 core/grid.autoGridN 解算并盖章进 meta.gridN */}
      {create && (
        <>
          <div class="setrow"><label>尺度读数</label>
            <span class="sub"><b>{sizeReadout(size)}</b></span>
          </div>
          {numWarn && <div class="setrow"><label></label>
            <span class="sub" style={{ color: "var(--q-zhu)" }}>⚠ {numWarn}</span></div>}
        </>
      )}

      <h4>地形</h4>
      <div class="setrow" role="group" aria-labelledby="sw_terr_lab"><label id="sw_terr_lab">地形初稿</label>
        {/* 新建战术战场不给「自动生成」（按图幅取形，任何战场都是一座环海的岛），给战场模板；「以此参数新建」自旧的自动生成战术图进来时照列 */}
        {create && tacNew && <label title={tacDia > TPL_DIA_MAX_KM ? `战场模板只到 ${TPL_DIA_MAX_KM} km；更大的图从空白平原开始，或在图库页导入高程` : "按战场的类型生成地形：选一种模板、给一颗种子"}><input type="radio" name="sw_terr" value="tpl" checked={terr === "tpl"} disabled={tacDia > TPL_DIA_MAX_KM} onChange={() => setTerr("tpl")} /> 战场模板</label>}
        {(!(create && tacNew) || shown.terrain === "auto") && <label><input type="radio" name="sw_terr" value="auto" checked={terr === "auto"} onChange={() => setTerr("auto")} /> 自动生成</label>}
        <label><input type="radio" name="sw_terr" value="plain" checked={terr === "plain"} onChange={() => setTerr("plain")} /> 空白平原</label>
        {shown.terrain === "sample" && <label><input type="radio" name="sw_terr" value="sample" checked={terr === "sample"} onChange={() => setTerr("sample")} /> 示例大陆</label>}
        {shown.terrain === "island" && <label><input type="radio" name="sw_terr" value="island" checked={terr === "island"} onChange={() => setTerr("island")} /> 四海环岛</label>}
        {shown.terrain === "snapshot" && (tplNow
          ? <label title="建图时按战场模板生成的地形；改选别的项并应用＝不再用它"><input type="radio" name="sw_terr" value="snapshot" checked={terr === "snapshot"} onChange={() => setTerr("snapshot")} /> 战场模板</label>
          : impNow ? <label title="导入的高程与地类；改选别的项并应用＝不再用它"><input type="radio" name="sw_terr" value="snapshot" checked={terr === "snapshot"} onChange={() => setTerr("snapshot")} /> 导入的高程</label>
          : <label title="生成这张战术图时从母图取来的地形；改选别的项并应用＝不再用它"><input type="radio" name="sw_terr" value="snapshot" checked={terr === "snapshot"} onChange={() => setTerr("snapshot")} /> 母图快照</label>)}
        {terr === "snapshot" && tplNow
          ? <span class="sub" title="同一个模板、同一颗种子、同一个边长生成的是同一片地形；要换一片，用「以此参数新建」改种子另建一张">{TPL_NAME[tplNow]} · 种子 {String(m.tplSeed ?? 1)}，建图时按模板生成</span>
          : leftSnap ? <span class="sub">应用后原来的底稿就不用了，地形照新选的初稿来{fate && "；" + fate}。撤销可以拿回来</span>
          : <span class="sub" title="「自动生成」按种子程序化生成海岸线、山川与生态；之后可以继续涂改，涂改过的地方始终压在初稿之上">只是底子，之后可继续涂改</span>}
      </div>
      {create && tacNew && <div class="setrow" style={{ display: tplOn ? "flex" : "none" }}><label for="sw_tpl">模板</label>
        {/* 初值落在 option 的 selected 上（同 sw_relief） */}
        <select id="sw_tpl" title="山口＝一道山岭横过战场，战场中心附近一处垭口；河谷＝一条大河沿谷地穿过战场，两侧是丘陵或山地；丘陵＝整片缓丘，一条小河穿过">
          {TPL_ORDER.map(k => <option key={k} value={k} selected={shown.tpl === k}>{TPL_NAME[k]}</option>)}
        </select>
        <input type="number" id="sw_tplseed" aria-label="模板 · 种子" min={1} step={1} style={{ width: "6.5em" }} title="随机种子——同一个模板、同一颗种子、同一个边长，生成的是同一片地形" defaultValue={shown.tplSeed} />
        <button type="button" class="tbtn" title="随机换一颗种子，生成另一片地形" onClick={() => reroll("#sw_tplseed", false)}>⟳ 换一换</button>
        <span class="sub" title={`山有多高、河往哪流由模板和种子定，河画成普通的河流；建好之后照常涂改。创建时要算一会儿：边长 60 km 一两秒，140 km 十秒上下。模板只到 ${TPL_DIA_MAX_KM} km`}>山与河由模板和种子定；建好之后照常涂改</span>
      </div>}
      <div class="setrow" id="swGenRow" style={{ display: terr === "auto" ? "flex" : "none" }}><label>生成参数</label>
        {gen2On
          ? <select id="sw_genstyle" key="g2" aria-label="生成参数 · 风格" title="单块大陆＝一块主陆加近岸小岛；多块大陆＝两到四块大陆隔着海峡；群岛＝十几到几十个岛">
              {GEN2_STYLES.map(([v, 名]) => <option key={v} value={v} selected={shown.genStyle === v}>{名}</option>)}
            </select>
          : <select id="sw_genstyle" key="g1" aria-label="生成参数 · 风格" title="大陆=单块居中大陆；群岛=碎岸多湾的单块大陆">
              <option value="continent" selected={shown.genStyle === "continent"}>大陆</option>
              <option value="archipelago" selected={shown.genStyle === "archipelago"}>群岛</option>
            </select>}
        <input type="number" id="sw_genseed" aria-label="生成参数 · 种子" min={1} step={1} style={{ width: "6.5em" }} defaultValue={shown.genSeed} />
        <button type="button" class="tbtn" title={create ? "随机换一个种子，生成另一块大陆" : "随机换一个种子，点「应用」才照它重新生成"} onClick={() => reroll("#sw_genseed", gen2On)}>⟳ 换一换</button>
        <span class="sub">同一个种子出同一块大陆</span>
      </div>
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genland">陆地占比</label>
        <input type="range" id="sw_genland" min={0} max={1} step={0.05} defaultValue={shown.genLand} />
        <span class="sub">{landPct()}</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genmtn">山地多少</label>
        <input type="range" id="sw_genmtn" min={0} max={1} step={0.05} defaultValue={shown.genMtn} />
        <span class="sub">往右山脉更多、更高</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" && v2Style(now.genStyle) !== "isles" ? "flex" : "none" }}><label for="sw_genisl">近岸岛多少</label>
        <input type="range" id="sw_genisl" min={0} max={1} step={0.05} defaultValue={shown.genIsl} />
        <span class="sub" title="最左没有近岸岛，只剩海岸自己碎出的小岛与岛弧；群岛一档不用这个滑杆">往右大陆周边的岛更多</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genriv">河流多少</label>
        <input type="range" id="sw_genriv" min={0} max={1} step={0.05} defaultValue={shown.genRiv} />
        <span class="sub" title="河按水量画：降水多的地方河密，荒漠里只剩从湿润山区流进去的几条。河画成普通的河流，可以改名、改宽；改过的河归你，之后改生成参数重画时不替换它。这两个滑杆只管河，地形不变">往右连小河也画上</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genwater">水量</label>
        <input type="range" id="sw_genwater" min={0} max={1} step={0.05} defaultValue={shown.genWater} />
        <span class="sub" title="按降水算出的径流整体放大或缩小：往右河面更宽，更多小支流够得上门槛画出来。只管画出来的河，地形与湖不变">往右河更宽、支流更多</span></div>}
      {v2Auto && reliefRow()}
      <div class="setrow"><label for="sw_climate">气候</label>
        {/* 初值落在 option 的 selected 上（同 sw_relief）；档外/缺键一律「未设定」＝旧图逐位不变 */}
        <select id="sw_climate">
          <option value="" selected={!shown.climate}>{gen2On && terr === "auto" ? ((create ? model === "sphere" : m.worldModel !== "flat") ? "自动（按纬度带与干湿分区）" : `未设定（出厂配色 · 雪线 ${SNOW_M} m · 干旱处自动分区）`) : `未设定（出厂配色 · 雪线 ${SNOW_M} m · 不随纬度）`}</option>
          {CLIMATE_ORDER.map(k => <option key={k} value={k} selected={shown.climate === k}>{CLIMATE[k].名}（{k === "ice" ? "陆地全白 · 水面结冰" : `${CLIMATE[k].treeM == null ? "无林" : `林线约 ${CLIMATE[k].treeM} m`} · 雪线约 ${CLIMATE[k].snowM} m`}）</option>)}
        </select>
        <span class="sub" title={"林线以上手涂的森林画成高山草甸；球面图再随纬度在图幅内变化（高纬低、低纬高），平面图不随纬度。" + (gen2On && terr === "auto" ? "自动生成的图另按干湿分出干旱区，球面图选「自动」时还按纬度分带；" : "") + "地形工具的「气候」页可把某一片改涂成别的气候"}>定配色、林线与雪线；只动观感，随时可改</span>
      </div>
      {!v2Auto && reliefRow()}
      <div class="setrow"><label for="sw_contourm">最细等高距 米</label>
        <input type="number" id="sw_contourm" min={0} step={5} defaultValue={shown.contourM} placeholder="留空＝10" />
        <span class="sub" title="整幅同一时刻只有一套等高距，随缩放与地势自动在 10、20、50、100 米……里挑，每第 5 条加粗；这里定它最密到几米。平原为主的图常填 10，山地为主的填 50～100。只改画面">等高线最密到几米一条；缩小时自动变疏</span>
      </div>
      {!create && (() => {
        const cur = exagSetOf(m), auto = Math.round(exagFor(gridStepDeg(m) * kmPerDeg(m), 0));
        return (
          <div class="setrow"><label for="sw_exag">晕渲夸张</label>
            {/* ⚠ 选中态落在 option 的 selected 上：核心 Preact 的 <select defaultValue> 不生效；档外值另立一项，免得「什么都不改点应用」抹掉它 */}
            <select id="sw_exag">
              <option value="" selected={cur == null}>自动（按格子大小，这张图约 {auto} 倍）</option>
              {EXAG_CHOICES.map(v => <option key={v} value={String(v)} selected={cur === v}>{v} 倍</option>)}
              {cur != null && !EXAG_CHOICES.includes(cur) && <option value={String(cur)} selected>（自定义）{cur} 倍</option>}
            </select>
            <span class="sub" title="放大看时坡度按真实值的几倍打光，缩到整幅时减半。自动＝按格子大小定：格子越粗，图上一格的坡越缓，夸张就越大，程序化地形靠它显出山形；用真实高程画的图坡度本来就对，选 1～8 倍更接近地图集。只改画面，随时可改">山坡明暗的倍数，跟着这张图走；界面偏好里的「山影深浅」跟着这台机器走，两个相乘</span>
          </div>
        );
      })()}
      {!create && (
        /* 图幅外只定碰到图幅边的水体是海还是内陆湖；图廓外一律铺纸，与它无关 */
        <div class="setrow" role="group" aria-labelledby="sw_out_lab"><label id="sw_out_lab">图幅外</label>
          <label><input type="radio" name="sw_out" value="sea" defaultChecked={shown.outside !== "land"} /> 海</label>
          <label><input type="radio" name="sw_out" value="land" defaultChecked={shown.outside === "land"} /> 陆地</label>
          <span class="sub" title="选「海」：碰到图廓的水体水面按 0 米。选「陆地」：按内陆湖、水面取湖岸最低处——从内陆剪出来、湖被图廓切开的图选它。自动生成的海、在图上单独指定过的水不受此项影响">碰到图廓的水算海还是湖；与图廓外画纸无关</span>
        </div>
      )}
      {!create && guessed > 0 && (
        <div class="hint">图廓上有 {guessed} 格水按海算（水面 0 m）。其中有被图廓切开的湖，就在编辑的「选择」工具下点它、改成湖；全是湖，把「图幅外」改成陆地。</div>
      )}
      {!create && <ErodeRow cur={erodeMode(m)} />}

      {!create && <><h4>部队记号</h4><MarkRows m={m} tac={m.mapKind === "tactical"} /></>}

      <h4>纪年</h4>
      <div class="setrow"><label>纪年历法</label>
        {create ? (
          <>
            {/* ⚠ 选中态落在 option 的 selected 上：核心 Preact 的 <select defaultValue> 不生效 */}
            <select id="sw_calkind" aria-label="纪年历法" onChange={e => setCalSel((e.currentTarget as HTMLSelectElement).value)}>
              {baseCalKeep && <option value="keep" selected={calSel === "keep"}>沿用原图的历法</option>}
              {calendarOptions(calSel)}
            </select>
            <button type="button" class="tbtn" title="自定义架空历法（月名/月长/每日时数）并命名存下"
              onClick={() => { calOverlaySig.value = true; }}>📅 编辑历法…</button>
            <span class="sub" title="真实历法＝公元纪年（输入「前216」表公元前）、真实月长与闰年、1582 儒略→格里切换，战术图日程用真实日期。架空历法在「📅 历法」里自定月数、月长、月名与每日时数并命名存下，此处直接选用。建好后不能换：换了历法，已经填的日期会全部错位">创建后锁定</span>
          </>
        ) : (curCal.kind === "earth"
          ? <span class="sub">真实地球历法（公元；儒略≤1582-10-04 / 格里≥10-15）——创建后锁定</span>
          : <>
              <span class="sub">架空 {curCal.months}月×{curCal.lens ? "逐月不等" : curCal.dpm + "日"}{curCal.names ? " · 有月名" : ""}{curCal.hpd !== 24 || curCal.mph !== 60 ? ` · 一日${curCal.hpd}时×${curCal.mph}分` : ""} · 纪元</span>
              <input type="text" id="sw_era_app" aria-label="纪元前缀" style={{ width: "4.5em" }} title="纪元前缀（仅显示用，可随时改）" defaultValue={curCal.era} />
              <span class="sub">（历法结构创建后锁定）</span>
            </>)}
      </div>
      {create && tacNew && (
        <div class="setrow"><label for="sw_byear">战役年份</label>
          <input type="text" id="sw_byear" defaultValue={shown.byear} placeholder={yearEg(calKind === "earth")} aria-invalid={!!yearWarn} onInput={() => setYearWarn("")} />
          {yearWarn ? <span class="sub" role="alert" style={{ color: "var(--q-zhu)" }}>⚠ {yearWarn}</span>
            : <span class="sub">{yearSaid && <><b>{yearSaid}</b>，排一年；</>}写年或年-月，具体日子落图后在时间轴上拨</span>}</div>
      )}
      {(create ? tacNew : m.mapKind === "tactical") && <PeriodRow modern={shown.period === "modern"} />}

      <h4>其它</h4>
      {!create && m.mapKind === "tactical" && m.marchVer !== MARCH_STAMP && <MarchRow byEffort={marchStamped(m)} />}
      <div class="setrow"><label for="sw_vault">Obsidian 库名</label><input type="text" id="sw_vault" class="wide" defaultValue={shown.vault} /><span class="sub">双链直开用</span></div>
      </>}
      {!create && (
        <div id="setDataSec">
          <ExportPane tac={isTacSig.value} />
          <h4 style={{ margin: "14px 0 4px" }}>数据文件</h4>
          <div class="seg">
            {!ro && <button type="button" class="tbtn" title="导入 JSON 数据文件，替换当前地图内容（可撤销）" onClick={() => fileRef.current?.click()}>📂 导入 JSON</button>}
            <button type="button" class="tbtn" title="导出当前数据为 JSON" onClick={() => acts?.exportCurrent()}>💾 导出 JSON</button>
            {/* 只读分享两条：链接把整张图压进网址（不经服务端）；只读网页是自包含文件（离线可看，不受链接长度限制） */}
            <button type="button" class="tbtn" title="复制一条只读分享链接：整张图压在网址里，对方点开即看（当前视角与纪年一并带上）" onClick={() => acts?.copyShareLink()}>🔗 复制只读链接</button>
            <button type="button" class="tbtn" title="导出一个自包含的只读网页：双击即看，不需要联网，也不受链接长度限制" onClick={() => acts?.exportShareHtml()}>📄 导出只读网页</button>
            {!ro && <button type="button" class="tbtn" title="导入 GeoJSON 并入当前地图：点落成地点、线落成连线、面落成派系涂域或边界（算一步撤销）" onClick={() => geoRef.current?.click()}>🗺 导入 GeoJSON</button>}
            {!ro && <button type="button" class="tbtn" title="把当前地图内容重置为内置示例数据（可撤销）" onClick={() => acts?.resetToSample()}>↺ 重置为内置示例</button>}
            <input ref={geoRef} type="file" accept=".geojson,.json,application/geo+json,application/json" style={{ display: "none" }}
              onChange={e => {
                const el = e.currentTarget as HTMLInputElement;
                const f = el.files && el.files[0];
                el.value = "";
                if (!f) return;
                acts?.importGeoFile(f, "map");
                closeSettings();
              }} />
            <input ref={fileRef} type="file" accept="application/json" style={{ display: "none" }}
              onChange={async e => {
                const el = e.currentTarget as HTMLInputElement;
                const f = el.files && el.files[0];
                el.value = "";
                if (!f) return;
                let raw: unknown;
                try { raw = JSON.parse(await f.text()); }
                catch (err) { alert(`「${f.name}」不是有效 JSON：${errText(err)}`); return; }
                acts?.replaceCurrent(raw, f.name); closeSettings();
              }} />
          </div>
          <div class="hint">{ro
            ? "只读分享：这张图不能改，也不写入图库。想接着做，点顶栏「↓ 存入我的图库」，存成自己的可编辑副本。"
            : "改动自动保存（保存态见顶栏）；「导出」才写回 .json 文件。此处「导入」替换当前图的内容——若想保留当前图，请回「⌂ 图库」点「📥 导入」里的「📂 导入 JSON 为新图」。"}</div>
          {!ro && <StoragePane />}
        </div>
      )}
      {!create && !ro && <div class="hint">「应用」保留全部地点/派系/战役数据，只改可变参数；尺寸与分辨率创建后锁定——「🆕 以此参数新建」带当前参数打开创建面板，在那里改尺寸开一张新图（当前图原样保留，随时从「⌂ 图库」回来）。</div>}
      </div>
      <div class="mo-foot">
        <button class="bt ghost tr" onClick={closeSettings}>{create ? "取消" : "关闭"}</button>
        <span class="sp" />
        {create
          ? <button class="bt zhu tr" onClick={doNew}>✔ 创建此地图</button>
          : ro ? null
          : <>
              <button class="bt tr" onClick={doNew}>🆕 以此参数新建地图</button>
              <button class="bt zhu tr" onClick={apply}>✔ 应用到当前世界</button>
            </>}
      </div>
    </div>
  );
}

/** 出图一节：清晰度、取景、图例是本机偏好（uiPrefsSig，所有地图共用），会得到多少像素现算 */
function ExportPane({ tac }: { tac: boolean }) {
  const p = uiPrefsSig.value, acts = libActionsSig.value;
  void rendererSig.value;   // 渲染器后台编完才算得出像素上限：接上时重画这一节
  const plan = acts?.exportPlan();
  return (
    <div id="setExportSec">
      <h4 style={{ margin: "14px 0 4px" }}>出图</h4>
      <div class="setrow"><label id="sw_scale_lab">清晰度</label>
        <div class="seg" role="group" aria-labelledby="sw_scale_lab">
          {[1, 2, 3, 4].map(n => (
            <button type="button" class={"tbtn" + (p.exportScale === n ? " on" : "")} aria-pressed={p.exportScale === n}
              title={n === 1 ? "按屏幕原样导出" : `像素密度放大 ${n} 倍导出（取景不变；PNG 记录物理尺寸，打印大小恒等于屏上所见）`}
              onClick={() => setUiPrefs({ exportScale: n })}>{n === 1 ? "×1 屏幕" : n === 4 ? "×4 印刷" : `×${n}`}</button>
          ))}
        </div>
        <span class="sub">这一节的选择记在本机，所有地图共用</span>
      </div>
      <div class="setrow"><label id="sw_frame_lab">取景</label>
        <div class="seg" role="group" aria-labelledby="sw_frame_lab">
          <button type="button" class={"tbtn" + (!p.exportFrame ? " on" : "")} aria-pressed={!p.exportFrame}
            title="导出屏上看到的这一块" onClick={() => setUiPrefs({ exportFrame: false })}>当前视野</button>
          <button type="button" class={"tbtn" + (p.exportFrame ? " on" : "")} aria-pressed={p.exportFrame}
            title="出图时临时取景到恰好装下整幅图廓，导出图廓以内；屏上的视角不变" onClick={() => setUiPrefs({ exportFrame: true })}>整幅</button>
        </div>
        <span class="sub">整幅时{tac ? "图名、比例尺与图例" : "图名与比例尺"}跟着图廓走</span>
      </div>
      {tac && <div class="setrow" role="group" aria-labelledby="sw_legend_lab"><label id="sw_legend_lab">图例</label>
        <label><input type="checkbox" checked={p.legend !== false}
          onChange={e => setUiPrefs({ legend: (e.currentTarget as HTMLInputElement).checked })} /> 右下角附图例：图上有的派系、部队记号、状态与战场记号</label>
      </div>}
      <div class="setrow"><label></label>
        <button type="button" class="tbtn" title="导出为 PNG 图片：清晰度与取景照上面选的" onClick={() => acts?.exportPng()}>📷 出图 PNG</button>
        <span class="sub" aria-live="polite">{!plan ? "地形渲染还在准备，稍等再出图"
          : plan.k < plan.want ? `⚠ 超出本机画布上限，按 ×${plan.k} 出：${plan.w} × ${plan.h} 像素` : `会得到 ${plan.w} × ${plan.h} 像素`}</span>
      </div>
    </div>
  );
}

/* 存储耐久面板：报浏览器图库的耐久档位与用量。
   ⚠ 申请只挂在按钮上，不随开图自动发起——部分浏览器为此弹权限框。 */
function StoragePane() {
  const [st, setSt] = useState<StorageState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void storageState().then(setSt); }, []);
  if (!st) return null;
  const ask = async () => {
    setBusy(true);
    const ok = await requestPersist();
    setSt(await storageState());
    setBusy(false);
    showToast(ok ? "已申请到持久存储：本站数据会被优先保留" : "⚠ 浏览器未授予持久存储（仍是尽力而为，建议定期导出 JSON 备份）");
  };
  return (
    <div id="setStoreSec">
      <h4 style={{ margin: "14px 0 4px" }}>浏览器存储</h4>
      <div class="kv2">
        <b>耐久</b><span>{!st.supported ? "无从得知（此浏览器不报）" : st.persisted ? "持久 · 本站数据会被优先保留" : "尽力而为 · 磁盘吃紧时可能被浏览器清掉"}</span>
        <b>已用 / 配额</b><span class="num">{fmtBytes(st.usage)} / {fmtBytes(st.quota)}</span>
      </div>
      {st.supported && !st.persisted && (
        <div class="seg">
          <button type="button" class="tbtn" disabled={busy} title="请求浏览器把本站数据标记为持久，磁盘吃紧时不会被顺手清掉（部分浏览器会弹一次授权框）" onClick={ask}>
            {busy ? "申请中…" : "🔒 申请持久存储"}
          </button>
        </div>
      )}
      <div class="hint">图库存在浏览器本地，换浏览器/清站点数据都带不走它。重要的图请用上面的「💾 导出 JSON」另存一份，或在开始界面改用「📁 链接文件夹」直接读写本地文件。</div>
    </div>
  );
}

export function SettingsOverlay() {
  const st = settingsSig.value;
  if (!st) return null;
  return (
    <div id="settings" class="scrim open" {...scrimProps(closeSettings)}>
      <SettingsCard key={st.token} mode={st.mode} from={st.from} />
    </div>
  );
}
