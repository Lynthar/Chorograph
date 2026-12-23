/* 设置弹层（UI 1:1 还原 v0.14 #settings；2026-08-13 尺度定形批改「创建时定形」）：
   两种模式（对齐旧 settingsMode）：
   · app＝改当前世界参数——**尺度冻结**：世界形态/星球半径/每度里程/经纬范围（战术=中心+直径）
     创建后锁定（同「历法结构创建后锁定」的先例与 UI 语言），此处只读摘要；可改的只剩
     名称/地形初稿/地势起伏/纪元前缀/库名与数据区。要改尺寸走「以此参数新建」＝带当前参数
     预填打开创建分支（创建时才是谈判尺寸的时刻）。
   · create＝从图库新建（隐藏数据区与应用钮）；带**实时尺度读数**（格边/最小笔刷/档数——
     物理在创建那一刻可见、可谈、然后定死，与「地势定形」同一个可读性哲学）。
   卡片以 token 为 key 整体重挂=每次打开重灌表单。 */
import { useEffect, useRef, useState } from "preact/hooks";
import { blankWorld, clampWorldBBox, genRiverKey, genTerrKey, WORLD_KM_PER_DEG, WORLD_RADIUS_KM, type BlankWorldSpec } from "../core/world.ts";
import { blankTacticalWorld, lonRefLock, TAC_DIA_KM, TAC_KM_PER_DEG, TPL_DIA_MAX_KM, type BlankTacSpec } from "../core/tactical.ts";
import { TPL_NAME, TPL_ORDER, tplOf } from "../core/battlefield.ts";
import { GEN_SEED_MAX } from "../core/terrain.ts";
import { GEN2_SEED_MAX, isGen2, LAND_RANGE, landFrac, type Gen2Style } from "../core/gen2.ts";

import { calOf, parseYearForm } from "../core/calendar.ts";
import { DEFAULT_BBOX } from "../core/types.ts";
import type { CalendarCfg, Climate, GenStyle, MarkShape, Meta, TerrainMode, TplKind, WorldModel } from "../core/types.ts";
import { CLIMATE, CLIMATE_ORDER, MARK_PX, MARK_SHAPES, PERIOD_NAME } from "../core/constants.ts";
import { SNOW_M, exagFor, exagSetOf } from "../render/material.ts";
import { tget } from "../core/util.ts";
import { gridGeom, gridStepDeg } from "../core/grid.ts";
import { frameLonRef, kmPerDeg, flatKmPerDeg, lonRefOf } from "../core/geo.ts";
import { brushRadiusCells, brushActualKm, fmtBrushKm, BRUSH_NOTCHES } from "../core/brush.ts";
import { calOverlaySig, calTemplatesSig, closeSettings, edgeSeaSig, isTacSig, libActionsSig, mutateWorld, prefsOpenSig, selSig, settingsSig, showToast, worldSig, readOnlySig, type SettingsMode } from "../app/state.ts";
import { regenRivers, setErodeMode, setLonRef } from "../app/editops.ts";
import { pickCalendarCfg } from "../data/calstore.ts";
import { fmtBytes, requestPersist, storageState, type StorageState } from "../data/persist.ts";
import { useModalFocus } from "./modal.ts";
import { ERODE_MODES, erodeMode, workScaleOf, type ErodeMode } from "../core/erode.ts";

const randSeed = (v2: boolean) => Math.floor(Math.random() * (v2 ? GEN2_SEED_MAX : GEN_SEED_MAX)) + 1;
/** 风格值归一：v2 只认三档（v1 的「群岛」带过来记作群岛、其余记作单块大陆），v1 只认旧两档 */
const v2Style = (st: unknown): Gen2Style => st === "multi" || st === "isles" ? st : st === "archipelago" ? "isles" : "mono";
const v1Style = (st: unknown): GenStyle => st === "archipelago" ? "archipelago" : "continent";
const GEN2_STYLES: [Gen2Style, string][] = [["mono", "单块大陆"], ["multi", "多块大陆"], ["isles", "群岛"]];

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
function MarkRows({ m }: { m: Meta }) {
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
          placeholder={MARK_SHAPES[k]} defaultValue={names[k] || ""} title={`${MARK_SHAPES[k]}代表什么（如 步兵）：部队表单的形状下拉跟着写；填了的进出图的图例`} />)}
        <span class="sub">填了的进出图图例</span>
      </div>
    </>
  );
}

/** 侵蚀计算档（既有图可改；缺键＝自动，新图出生时盖章手动）。普通函数直接返回节点，不是组件（同 PeriodRow） */
function ErodeRow({ cur }: { cur: ErodeMode }) {
  return (
    <div class="setrow" role="group" aria-labelledby="sw_erode_lab"><label id="sw_erode_lab">侵蚀计算</label>
      {(Object.keys(ERODE_MODES) as ErodeMode[]).map(k => <label key={k}><input type="radio" name="sw_erode" value={k} defaultChecked={cur === k} /> {ERODE_MODES[k].名}</label>)}
      <span class="sub" title="自动＝每次涂改后整图重算，松笔后算完落地换成刻出沟谷的真形；手动＝笔落即最终，涂改叠在侵蚀过的地形上，在地形工具里点「侵蚀」才把它们收进底图重算；关闭＝不侵蚀，没有细分与沟谷（DEM 导入或纯手工雕刻用）。从自动改成手动，已有的地形不变">手动＝笔落即最终，点「侵蚀」才重算；随时可改</span>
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

/** 一份 meta 的笔刷兑现读数（创建面板实时行与 app 摘要共用）：格边/最小档实得/互异档数 */
function brushReadout(mm: Meta): { cellKm: number; minKm: number; distinct: number } {
  const cellKm = gridStepDeg(mm) * kmPerDeg(mm);
  const rs = new Set<number>();
  for (let n = 1; n <= BRUSH_NOTCHES; n++) rs.add(brushRadiusCells(mm, "terrain", n));
  return { cellKm, minKm: brushActualKm(mm, "terrain", brushRadiusCells(mm, "terrain", 1)), distinct: rs.size };
}

function SettingsCard({ mode, from }: { mode: SettingsMode; from?: Meta }) {
  const create = mode === "create";
  const world = worldSig.value;
  const m = (!create && world && world.meta) || {};
  /* 预填源：app=当前图 meta;create=「以此参数新建」带来的 meta（普通新建为空） */
  const base: Meta | null = create ? (from || null) : m;
  const acts = libActionsSig.value;
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);   // 卡片按 key={token} 每次打开重挂＝进场收焦点、关闭时还原（父件 st 为 null 时整件卸载）
  const fileRef = useRef<HTMLInputElement>(null);
  const geoRef = useRef<HTMLInputElement>(null);
  /* 新建的图种（柱B）：战略图（世界/疆域，按年）／战术战场（一战，按日与时，**恒平面**） */
  const [tacNew, setTacNew] = useState(create && !!base && base.mapKind === "tactical");
  /* 地形初稿联动（对齐旧 syncTerrDraftUI）：仅 auto 显示生成参数行；旧初稿只有正用时显形。
     ⚠ 未知/旧 id（如改名前的示例大陆）一律归 "sample"＝与 seedTerrain 的兜底分派同判——
     否则四个单选无一命中，readSettings 落回 "auto"，「打开设置只调起伏点应用」就把整块大陆
     静默换成随机种子的程序化地形（真实存档踩到，同 sw_relief 首项抹值之症） */
  // 纯新建的缺省随图种：战术战场取空白平原（自动生成按图幅取形，任何战场都是一座环海孤岛）
  const terrOf = (tac: boolean): string => {
    if (!base) return tac ? "plain" : "auto";
    const t = ["auto", "plain", "island", "sample", "snapshot"].includes(base.terrain as string) ? base.terrain as string : "sample";
    /* 新建的图拿不到别的图的底稿：模板图照同一个模板重新生成（只战术战场有），母图快照退回空白平原 */
    return create && t === "snapshot" ? (tac && tplOf(base) ? "tpl" : "plain") : t;
  };
  const [terr, setTerr] = useState<string>(() => terrOf(tacNew));
  const pickKind = (tac: boolean): void => { setTacNew(tac); setTerr(terrOf(tac)); };
  /* 生成器版本：战略图新建、既有战略图这次才切到自动生成，一律第二版（三档 + 两个滑杆）；
     已是 v1 自动生成的图与战术图仍给旧两档——v1 图永远按 v1 打开，两版风格不混排 */
  const gen2On = create ? !tacNew : m.mapKind !== "tactical" && (m.terrain !== "auto" || m.genVer === 2);
  /* 缺省种子每次打开只抽一次：种子框非受控、没动过时显示值跟着 defaultValue 走，每次重绘重抽＝拖滑杆种子跟着变 */
  const [seed0] = useState(() => randSeed(gen2On));
  /* 纪年历法（双轨）：create 可选 架空自定义/真实地球；既有图锁定（改 kind/月长会错位已存日戳），纪元前缀可改 */
  /* 历法自 2026-08-19 改「选模板」：下拉值＝earth / default（内置 12×30，缺省不落盘）/ 模板 id。
     架空历法的细节在图库页「📅 历法」里编，那里才有月名、逐月月长、一日的时与分这些。 */
  /* ⚠ 「以此参数新建」带进来的历法必须有个自己的选项：档外值在下拉里无一命中＝浏览器选首项，
     于是「以此参数新建」会把原图的历法静默换成默认 12×30（同 sw_relief 抹值那一类坑，见表单坑位）。 */
  const baseCalKeep = create && base && base.calendar && (base.calendar.kind !== "earth")
    && Object.keys(pickCalendarCfg(base.calendar)).length > 0;
  const [calSel, setCalSel] = useState<string>(
    create && base && (base.calendar || {}).kind === "earth" ? "earth" : (baseCalKeep ? "keep" : "default"));
  const calKind = calSel === "earth" ? "earth" : "custom";
  /* 实时尺度读数的重算扳机（表单非受控,onInput 冒泡到卡片容器时 bump 一下） */
  const [, setRoTick] = useState(0);
  const bumpRo = () => setRoTick(t => t + 1);
  /* —— 数值框离焦即钳并**说出来**（2026-08-19 用户实报「直径仍能填很大的数，没有任何提示和限制，
     还能输入数字之外的字符」）——
     ⚠ HTML 的 `min/max` 只管校验与微调按钮，**拦不住键入**；而 `type=number` 打不进合法值时
     `.value` 恒是空串（判据只能是 `validity.badInput`，同「数值字段的静默变形要报回执」之规）。
     此前两条都只在建图那一刻由 core 的钳兜住＝用户填 9999 却拿到 140，全程零反馈。
     现在：change（离焦/回车）即把合法值写回输入框，并在尺度读数下方留一句 ⚠ 回执。
     ⚠ 挂 change 不挂 input——逐键钳会让「140」在敲到「1」时就跳成 20。 */
  const [numWarn, setNumWarn] = useState("");
  /* 世界形态改受控（2026-08-20）：形态决定哪一行出现，非受控 radio 拿不到「刚切过去」那一帧。
     战术分支恒平面，故有效形态＝tacNew ? flat : model。 */
  const [model, setModel] = useState<WorldModel>((base?.worldModel === "flat" ? "flat" : "sphere") as WorldModel);
  const snapNum = (lo: number, hi: number, dflt: number, 名: string, unit = "") =>
    (e: Event): void => {
      const el = e.currentTarget as HTMLInputElement;
      let v = parseFloat(el.value), msg = "";
      if (el.validity.badInput || !isFinite(v)) { v = dflt; msg = `${名}只收数字，已回到 ${dflt}${unit}`; }
      else if (v < lo || v > hi) {
        const c = Math.min(hi, Math.max(lo, v));
        msg = `${名} ${v}${unit} 超出 ${lo}~${hi}${unit}，已钳到 ${c}${unit}`;
        v = c;
      }
      el.value = String(v);
      setNumWarn(msg);
      bumpRo();
    };
  /** 经纬四框是**一体**的（跨度红线管的是两两之差），故一处改动即整框过 clampWorldBBox 再写回 */
  const snapBox = (): void => {
    const el = box.current;
    if (!el) return;
    const g = (id: string, dflt: number): number => {
      const i = el.querySelector<HTMLInputElement>("#" + id)!;
      const v = parseFloat(i.value);
      return i.validity.badInput || !isFinite(v) ? dflt : v;
    };
    const model = ((el.querySelector('[name=sw_model]:checked') as HTMLInputElement | null)?.value || "sphere") as WorldModel;
    const raw = { lonMin: g("sw_lonmin", +d.lonMin), lonMax: g("sw_lonmax", +d.lonMax), latMin: g("sw_latmin", +d.latMin), latMax: g("sw_latmax", +d.latMax) };
    const c = clampWorldBBox(model, raw);
    let changed = false;
    for (const k of ["lonMin", "lonMax", "latMin", "latMax"] as const) {
      const i = el.querySelector<HTMLInputElement>("#sw_" + k.toLowerCase())!;
      if (+i.value !== c[k] || i.validity.badInput) changed = true;
      i.value = String(c[k]);
    }
    setNumWarn(changed ? `经纬范围已钳到 ${model === "flat" ? "平面上限（经跨 3600、纬跨 1700，与导入闸同线）" : "球面物理域（纬 ±90、经跨 ≤360）"}` : "");
    bumpRo();
  };
  const curCal = calOf(m.calendar);
  /* 地势起伏的当前档：纯新建缺省 0.7、带预填/既有图取存档值（缺键=0=无）——档位落在 option 的 selected 上 */
  const relCur = create ? (base ? (base.relief != null ? +base.relief : 0) : 0.7) : (m.relief != null ? +m.relief : 0);
  /* v2 自动生成不给「无」：起伏为 0 且无高程涂改时侵蚀整个不跑，山体只剩宏观网插值的光滑面。
     存档里已是 0 的 v2 图照列一项（悄悄换档＝点应用就换了观感），其余落在 0 上的改取自然 */
  const v2Auto = gen2On && terr === "auto";
  /* 新建战术战场选了战场模板：同样不给「无」——底稿四百米一个样点，山坡上的细节全靠起伏与侵蚀补 */
  const tplOn = create && tacNew && terr === "tpl";
  const [relPick, setRelPick] = useState<number | null>(null);   // 本次在下拉里选的档：这一行随图种挪位会重挂，靠它留住
  const relWant = relPick ?? relCur, relKeep0 = !create && isGen2(m) && relCur === 0;
  const relShown = (v2Auto || tplOn) && relWant === 0 && !relKeep0 ? 0.7 : relWant;
  const bb = (base && base.bbox) || { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 };
  const d = base
    ? { 名称: base.名称 || "新地图", model: base.worldModel || "sphere", radius: base.planetRadiusKm != null ? base.planetRadiusKm : 10000,
        kmdeg: base.kmPerDeg != null ? String(base.kmPerDeg) : "", lonMin: bb.lonMin, lonMax: bb.lonMax, latMin: bb.latMin, latMax: bb.latMax,
        genStyle: gen2On ? v2Style(base.genStyle) : v1Style(base.genStyle), genSeed: (base.genSeed as number | 0) || seed0,
        genLand: base.genVer === 2 && base.genLand != null ? +base.genLand : 0.5, genMtn: base.genVer === 2 && base.genMtn != null ? +base.genMtn : 0.5,
        genIsl: base.genVer === 2 && base.genIsl != null ? +base.genIsl : 0.5,
        genRiv: base.genVer === 2 && base.genRiv != null ? +base.genRiv : 0.5, genWater: base.genVer === 2 && base.genWater != null ? +base.genWater : 0.5, vault: base.vault || "" }
    : { 名称: "新地图", model: "sphere", radius: 10000, kmdeg: "", lonMin: 82, lonMax: 130, latMin: 22, latMax: 54,
        genStyle: gen2On ? "mono" : "continent", genSeed: seed0, genLand: 0.5, genMtn: 0.5, genIsl: 0.5, genRiv: 0.5, genWater: 0.5, vault: String((worldSig.value?.meta || {}).vault || "") };
  /* 战场模板：tplNow＝既有图是不是模板图；新建面板的预填取「以此参数新建」带来的那张图的模板与种子，没有就是河谷 */
  const tplNow = create ? null : tplOf(m), impNow = !create && !tplNow && world?.terrainSnap?.src === "import", tplPre: TplKind = (base && tplOf(base)) || "valley";
  const lonLock = !create && world ? lonRefLock(world) : false;   // 经度换算：锁在关的图（战略图、从平面母图生成的）不出这一行
  const tplSeedPre = base && tplOf(base) && +(base.tplSeed as number) > 0 ? +(base.tplSeed as number) : seed0;
  /* 战术分支预填（「以此参数新建」自战术图进来）：中心=图幅中心、直径=纬跨×每度里程 */
  const tacPre = base && base.mapKind === "tactical" && base.bbox
    ? { clon: +((base.bbox.lonMin + base.bbox.lonMax) / 2).toFixed(3), clat: +((base.bbox.latMin + base.bbox.latMax) / 2).toFixed(3),
        dia: Math.max(TAC_DIA_KM[0], Math.min(TAC_DIA_KM[1], Math.round((base.bbox.latMax - base.bbox.latMin) * kmPerDeg(base)))) }
    : { clon: 114, clat: 38, dia: 20 };
  /* 平面世界的每度里程预填与留空兜底：既有档带了就用它，否则按预填半径换算——这正是原先
     「留空＝按半径换算 2πR/360」那条**隐藏**兜底，半径行在平面下不再出现，故把它显式摆出来。 */
  const flatKmDefault = +(2 * Math.PI * (+d.radius || 10000) / 360).toFixed(2);
  const kmdegPre = d.kmdeg || String(flatKmDefault);
  const bboxTip = model === "sphere"
    ? "决定地形网格的边界，创建后锁定。整颗星球：经度 -180 ~ 180、纬度 -90 ~ 90；一块大陆大约跨 40° × 30°（缺省 82 ~ 130°E、22 ~ 54°N）。图幅越大地形格越粗：半径 10000 km 的星球上，缺省图幅约 7 km 一格，整球约 36 km 一格。自动生成暂不把东西两边接起来，整球图的经线接缝和南北两极会各留一圈海。球面钳在纬 ±90、经跨 ≤360"
    : "决定地形网格的边界，创建后锁定。平面的度只是标尺：跨度 × 每度里程就是图幅的宽高，如 40° × 111 km ≈ 4400 km。图幅越大地形格越粗。钳在导入闸的红线上（经跨 3600、纬跨 1700）";

  const inland = !!(base && base.outside === "land");
  /* 气候档当前值：create 取预填、app 取本图；档外/缺键一律空串＝「未设定」（旧图观感不变） */
  const climSrc = create ? base : m, climCur = climSrc && tget(CLIMATE, climSrc.climate as string) ? (climSrc.climate as string) : "";
  const q = <T extends HTMLElement>(sel: string) => box.current!.querySelector<T>(sel)!;
  /** 生成参数（新建 / 应用 / 换一换三处共用）：第二版带版本与五个滑杆，v1 只有旧两档 */
  const readGen = (): Pick<Meta, "genStyle" | "genVer" | "genLand" | "genMtn" | "genIsl" | "genRiv" | "genWater"> => {
    const st = q<HTMLSelectElement>("#sw_genstyle").value;
    if (!gen2On) return { genStyle: v1Style(st) };
    const sl = (id: string) => { const v = parseFloat(q<HTMLInputElement>("#" + id).value); return isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5; };
    return { genStyle: v2Style(st), genVer: 2, genLand: sl("sw_genland"), genMtn: sl("sw_genmtn"), genIsl: sl("sw_genisl"), genRiv: sl("sw_genriv"), genWater: sl("sw_genwater") };
  };
  /** 风格下拉的当前值（非受控，卡片 onInput 重绘时现读）：群岛不读「近岸岛多少」，那一行随之收起 */
  const styleNow = () => v2Style(box.current?.querySelector<HTMLSelectElement>("#sw_genstyle")?.value ?? d.genStyle);
  /** 「陆地占比」滑杆的实得读数（滑杆是档内位置，读数换算成本档的陆地占比） */
  const landPct = (): string => {
    const el = box.current?.querySelector<HTMLInputElement>("#sw_genland"), st = box.current?.querySelector<HTMLSelectElement>("#sw_genstyle")?.value;
    const sty = v2Style(st ?? d.genStyle), [lo, , hi] = LAND_RANGE[sty], t = el ? +el.value : d.genLand;
    return `约 ${Math.round(100 * landFrac(sty, t))}%（${GEN2_STYLES.find(([v]) => v === v2Style(st ?? d.genStyle))![1]}一档在 ${Math.round(lo * 100)}%～${Math.round(hi * 100)}% 之间）`;
  };
  /** 「地势起伏」一行：自动生成（v2）排在三个滑杆下、不给「无」，其余图排在最细等高距上方。普通函数返回节点，不是组件 */
  const reliefRow = () => {
    const opts: [number, string][] = [[0.35, "柔和"], [0.7, "自然"], [1, "险峻"]];
    if (!v2Auto && !tplOn) opts.unshift([0, "无（不加起伏，也不侵蚀）"]);
    /* 档外值另立一项、按存档值算（选走了也留在列表里）：无一 option 命中＝浏览器选首项 */
    const oddV = opts.some(([v]) => v === relCur) || (relCur === 0 && !relKeep0) ? null : relCur;
    /* 工作档 1 倍的自动生成图：中尺度已解出两格以上的山，起伏只许补两格以下的带，而这一档的防混叠门只放两格以上的——
       规则场里起伏恒为零，只有放大后的块层跟着变（读数、等高线不变），说明照实写 */
    const mm = create ? formMeta() : m, gg = gridGeom(mm);
    const relFlat = v2Auto && workScaleOf(mm, gg.cols, gg.rows) === 1;
    const tip = (v2Auto ? "山脉多少与高低由上面的「山地多少」定，这里只管山里的细节。" : tplOn ? "山有多高由模板和种子定，这里只管山里的细节。" : "")
      + "在地形原有的高度上给山地加细碎起伏，越高越崎岖；侵蚀顺着起伏刻出沟谷，起伏越大沟谷越深。"
      + (v2Auto ? "自动生成的图没有「无」：不加起伏就不跑侵蚀，山体只剩一片光滑。" : tplOn ? "按模板生成的图不给「无」：模板的底稿四百米一个样点，更细的全靠起伏与侵蚀补。" : "选「无」不加起伏，图上没有高程涂改时也不跑侵蚀。")
      + (relFlat
        ? `这张图格数多（${Math.round(gg.cols * gg.rows / 1e4)} 万格），侵蚀按原网格算、不再细分，两格（${fmtBrushKm(2 * gridStepDeg(mm) * kmPerDeg(mm))}）以上的山与谷已由生成器算好，这一档只改放大之后山坡上的细节：光标读数、等高线、标高点、视域都不跟着变。`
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
  /* readSettings 只在 create 模式调用（app 模式的尺度行是只读文本,q() 会因行不渲染而崩——
     旧「display:none 僵尸输入」的续命法随冻结一起退役） */
  const readSettings = (): BlankWorldSpec => {
    /* ⚠ 行可能没渲染（形态互斥的那半边、战术分支的经纬四框）：一律「不在就退回预填值」，
       不再靠 display:none 的僵尸输入撑住 querySelector!。 */
    const num = (id: string, dflt: number) => {
      const el = box.current!.querySelector<HTMLInputElement>("#" + id);
      const v = el ? parseFloat(el.value) : NaN;
      return isFinite(v) ? v : dflt;
    };
    let lonMin = num("sw_lonmin", +d.lonMin), lonMax = num("sw_lonmax", +d.lonMax),
      latMin = num("sw_latmin", +d.latMin), latMax = num("sw_latmax", +d.latMax);
    if (lonMax <= lonMin) lonMax = lonMin + 10;   // 倒置＝当没填（钳只保底不猜意图）
    if (latMax <= latMin) latMax = latMin + 10;
    const mdl: WorldModel = tacNew ? "flat" : model;          // 战场恒平面
    const kmdegEl = box.current!.querySelector<HTMLInputElement>("#sw_kmdeg");
    const kmdegRaw = kmdegEl ? kmdegEl.value.trim() : "";
    const cm = num("sw_contourm", 0);   // 行只在战略新建 / 既有图渲染，不在＝退回 0＝不落盘
    const spec: BlankWorldSpec = {
      名称: q<HTMLInputElement>("#sw_name").value.trim() || "未命名世界",
      contourM: cm > 0 ? cm : undefined,
      worldModel: mdl,
      /* 形态互斥＝只落该形态真读的那一项：球面只落半径（kmPerDeg 全仓一处不读）、平面只落每度里程。
         ⚠ 战术分支不渲染每度里程行，取预填 d.kmdeg——「以此参数新建」自战场进来时要把 111.19 带过去；
         预填为空即 null＝blankTacticalWorld 用它自己的缺省。 */
      planetRadiusKm: mdl === "sphere" ? Math.max(100, num("sw_radius", +d.radius)) : undefined,
      kmPerDeg: mdl === "sphere" ? null
        : kmdegEl ? (kmdegRaw === "" ? flatKmDefault : Math.max(1, parseFloat(kmdegRaw) || flatKmDefault))
          : (d.kmdeg ? Math.max(1, parseFloat(d.kmdeg) || 111) : null),
      /* 尺寸硬上限走 core.clampWorldBBox 单一真源（blankWorld 里还会再钳一道＝幂等）：
         此处先钳，是为了让下面那行实时尺度读数报的就是**真会建出来的**那张图 */
      bbox: clampWorldBBox(mdl, { lonMin, lonMax, latMin, latMax }),
      terrain: (((box.current!.querySelector('[name=sw_terr]:checked') as HTMLInputElement | null)?.value) || "auto") as TerrainMode,
      ...readGen(),
      genSeed: Math.max(1, parseInt(q<HTMLInputElement>("#sw_genseed").value, 10) || randSeed(gen2On)),
      vault: q<HTMLInputElement>("#sw_vault").value.trim() || undefined
    };
    /* 地势起伏：0=无（不落盘）；两模式都有选择器 */
    const relEl = box.current!.querySelector<HTMLSelectElement>("#sw_relief");
    if (relEl) spec.relief = parseFloat(relEl.value) || 0;
    const climEl = box.current!.querySelector<HTMLSelectElement>("#sw_climate");
    if (climEl && tget(CLIMATE, climEl.value)) spec.climate = climEl.value as Climate;   // 「未设定」不落盘
    /* 历法（仅 create 模式有选择器）：全默认（custom·SE·12×30）不落盘，保持旧档形状 */
    const kindEl = box.current!.querySelector<HTMLSelectElement>("#sw_calkind");
    if (kindEl) {
      const v = kindEl.value;
      if (v === "earth") spec.calendar = { kind: "earth" };
      else if (v === "keep") { const c = pickCalendarCfg((base && base.calendar) || {}); if (Object.keys(c).length) spec.calendar = c; }
      else if (v !== "default") {
        /* 模板整份拷进 meta.calendar 并就此冻结——之后改模板不追改已建的图（历法一改，
           已存日戳全要重释）。空配置（等于内置默认）照旧不落盘，保持旧档形状。 */
        const t = calTemplatesSig.peek().find(x => x.id === v);
        const c = t ? pickCalendarCfg(t.cfg) : {};
        if (Object.keys(c).length) spec.calendar = c;
      }
    }
    return spec;
  };
  /* 应用到当前世界（app 模式）：只写**未冻结**的参数——名称/地形初稿/起伏/纪元前缀/库名。
     尺度（形态/半径/每度里程/范围）创建后锁定,此处一律不读不写；旧「改范围→拆分涂改→视图
     回中」链随之退役（splitOverridesToStep 已删）。 */
  const apply = () => {
    let riv = "" as "" | "new" | "gone";   // 写在 mutateWorld 的回调里：as 免得被收窄成字面量
    let lonNote = "";
    mutateWorld(w => {
      const mm = w.meta, rk = genRiverKey(mm), tk = genTerrKey(mm);
      mm.名称 = q<HTMLInputElement>("#sw_name").value.trim() || "未命名世界";
      mm.terrain = (((box.current!.querySelector('[name=sw_terr]:checked') as HTMLInputElement | null)?.value) || "auto") as TerrainMode;
      if (mm.terrain !== "snapshot") { delete w.terrainSnap; delete mm.tpl; delete mm.tplSeed; }   // 改选别的地形初稿＝不要这份底稿了（撤销能拿回来）
      if (mm.terrain === "auto") {
        mm.genSeed = Math.max(1, parseInt(q<HTMLInputElement>("#sw_genseed").value, 10) || randSeed(gen2On));
        const g = readGen();
        mm.genStyle = g.genStyle;
        if (g.genVer === 2) { mm.genVer = 2; mm.genLand = g.genLand; mm.genMtn = g.genMtn; mm.genIsl = g.genIsl; mm.genRiv = g.genRiv; mm.genWater = g.genWater; }
      } else {
        if (mm.genSeed && mm.reliefSeed == null) mm.reliefSeed = mm.genSeed;   // 离开自动生成时留住起伏种子：不留＝落回种子 1，山整体换一套
        delete mm.genSeed; delete mm.genStyle; delete mm.genVer; delete mm.genLand; delete mm.genMtn; delete mm.genIsl; delete mm.genRiv; delete mm.genWater;
      }
      const vault = q<HTMLInputElement>("#sw_vault").value.trim();
      if (vault) mm.vault = vault; else delete mm.vault;
      const relEl = box.current!.querySelector<HTMLSelectElement>("#sw_relief");
      if (relEl) { const r = parseFloat(relEl.value) || 0; if (r > 0) mm.relief = r; else delete mm.relief; }   // 地势起伏（渲染层，可随时改）
      const outEl = box.current!.querySelector<HTMLInputElement>("[name=sw_out]:checked");
      if (outEl) { if (outEl.value === "land") mm.outside = "land"; else delete mm.outside; }   // 图幅外（缺键=海）
      const climEl = box.current!.querySelector<HTMLSelectElement>("#sw_climate");
      if (climEl) { if (tget(CLIMATE, climEl.value)) mm.climate = climEl.value as Climate; else delete mm.climate; }   // 气候档（缺键=出厂雪线）
      const exEl = box.current!.querySelector<HTMLSelectElement>("#sw_exag");
      if (exEl) { const v = parseFloat(exEl.value); if (v > 0) mm.exag = v; else delete mm.exag; }   // 晕渲夸张（缺键＝按格边自动；只动观感）
      const cmEl = box.current!.querySelector<HTMLInputElement>("#sw_contourm");
      if (cmEl) { const v = parseFloat(cmEl.value); if (v > 0) mm.contourM = v; else delete mm.contourM; }   // 最细等高距（缺键=10；只动观感）
      const perEl = periodEl();
      if (perEl) { if (perEl.value === "modern") mm.period = "modern"; else delete mm.period; }   // 时代（缺键=古代；改回古代只收起表单行，数据不动）
      const mkEl = box.current!.querySelector<HTMLInputElement>("[name=sw_mark]:checked");
      if (mkEl) {   // 记号大小（缺键＝自动）与形状含义（空的不落盘）
        const v = Math.round(+(box.current!.querySelector<HTMLInputElement>("#sw_markpx")?.value ?? NaN));
        if (mkEl.value === "hand" && isFinite(v)) mm.markPx = Math.min(MARK_PX[1], Math.max(MARK_PX[0], v)); else delete mm.markPx;
        const mn: Partial<Record<MarkShape, string>> = {};
        for (const k of Object.keys(MARK_SHAPES) as MarkShape[]) { const t = box.current!.querySelector<HTMLInputElement>("#sw_mn_" + k)?.value.trim(); if (t) mn[k] = t; }
        if (Object.keys(mn).length) mm.markNames = mn; else delete mm.markNames;
      }
      const lrEl = box.current!.querySelector<HTMLInputElement>("#sw_lonref");
      if (lrEl && setLonRef(w, lrEl.checked)) lonNote = lrEl.checked ? "；经度改按真实经度读写，已放的对象没有挪" : "；经度不再换算，已放的对象没有挪";
      const erEl = box.current!.querySelector<HTMLInputElement>("[name=sw_erode]:checked");
      if (erEl) setErodeMode(w, erEl.value === "base" || erEl.value === "none" ? erEl.value : "all");   // 侵蚀计算档（缺键＝自动）；换档连带侵蚀底图的记录
      /* 纪元前缀（custom 既有图可改，纯显示层；kind/月长锁定不动）。默认 SE 不落盘 */
      const eraEl = box.current!.querySelector<HTMLInputElement>("#sw_era_app");
      if (eraEl) {
        const ev = eraEl.value.trim();
        const cc = { ...(mm.calendar || {}) } as CalendarCfg;
        if (ev && ev !== "SE") cc.era = ev; else delete cc.era;
        if (Object.keys(cc).length) mm.calendar = cc; else delete mm.calendar;
      }
      /* 河的参数变了才重画（没变就不动）：地形换了先用宏观河顶上、删改记录作废；只挪了两个河流滑杆，地形不变，host 按新滑杆重抽 */
      if (genRiverKey(mm) !== rk) {
        if (genTerrKey(mm) !== tk) { const r = regenRivers(w, true); riv = r.added ? "new" : r.removed ? "gone" : ""; }
        else riv = "new";
      }
    }, { grid: "ifChanged" });
    if (riv && selSig.peek()?.kind === "edge") selSig.value = null;   // 连线按下标选中，换河之后下标指向别的线
    closeSettings();
    showToast((!riv ? "已应用到当前世界" : riv === "new" ? "已应用到当前世界，河流按新参数重画" : "已应用到当前世界，自动生成的河一并撤下") + lonNote, { undo: true });
  };
  /* 战术战场参数（仅 create + 战术分支）：中心经纬 + 直径 + 战役年份 + 等高距。
     ⚠ 战场恒平面：不再收世界形态/星球半径;每度里程缺省 111.19（core 兜底） */
  const readTacSettings = (): BlankTacSpec => {
    const s = readSettings();
    const num = (id: string, dflt: number) => { const v = parseFloat(q<HTMLInputElement>("#" + id).value); return isFinite(v) ? v : dflt; };
    const cal = calOf(s.calendar);
    const yr = parseYearForm(cal, q<HTMLInputElement>("#sw_byear").value);
    const cm = num("sw_contourm", 0);
    /* 战场模板：单选项的值不是一种 TerrainMode，换成模板键交给 blankTacticalWorld（它把地形初稿记成 snapshot） */
    const tplEl = box.current!.querySelector<HTMLSelectElement>("#sw_tpl");
    const tk = (s.terrain as string) === "tpl" && tplEl && tget(TPL_NAME, tplEl.value) ? tplEl.value as TplKind : undefined;
    return {
      名称: s.名称, kmPerDeg: s.kmPerDeg,
      lon: num("sw_clon", 114), lat: num("sw_clat", 38),
      diaKm: num("sw_dia", 20),
      battleYear: yr == null ? 0 : yr,
      calendar: s.calendar, terrain: tk || (s.terrain as string) === "tpl" ? "plain" : s.terrain, genSeed: s.genSeed, genStyle: s.genStyle,
      tpl: tk, tplSeed: tk ? Math.max(1, parseInt(q<HTMLInputElement>("#sw_tplseed").value, 10) || seed0) : undefined,
      relief: s.relief, contourM: cm > 0 ? cm : undefined, vault: s.vault,
      period: periodEl()?.value === "modern" ? "modern" : undefined,
      lonRef: !!box.current!.querySelector<HTMLInputElement>("#sw_lonref")?.checked
    };
  };
  /** 时代单选（战术图才渲染；不在＝古代） */
  const periodEl = () => box.current!.querySelector<HTMLInputElement>("[name=sw_period]:checked");
  const doNew = () => {
    if (!create) {
      /* 以此参数新建＝换到 create 模式并带当前图 meta 预填（token +1＝卡片整体重挂重灌表单）。
         尺寸在创建表单里可改——「创建时决定」的另一半：这里才是谈判尺寸的地方。 */
      settingsSig.value = { mode: "create", token: ((settingsSig.peek() || { token: 0 }).token) + 1, from: { ...m } };
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    const w = tacNew ? blankTacticalWorld(readTacSettings(), today) : blankWorld(readSettings(), today);
    closeSettings();
    acts?.createWorld(w);
  };
  /* 换一换（对齐旧 swReroll）：随机新种子；当前图正用 auto 则即时重算预览（可撤销） */
  const reroll = () => {
    const el = q<HTMLInputElement>("#sw_genseed");
    el.value = String(randSeed(gen2On));
    if (!create && (worldSig.peek()?.meta || {}).terrain === "auto") {
      const seed = Math.max(1, parseInt(el.value, 10) || 1), g = readGen();
      let riv = false as boolean;
      mutateWorld(w => {
        const rk = genRiverKey(w.meta);
        w.meta.genSeed = seed; w.meta.genStyle = g.genStyle;
        if (g.genVer === 2) { w.meta.genLand = g.genLand; w.meta.genMtn = g.genMtn; w.meta.genIsl = g.genIsl; w.meta.genRiv = g.genRiv; w.meta.genWater = g.genWater; }
        if (genRiverKey(w.meta) !== rk) riv = regenRivers(w, true).added > 0;   // 换种子＝换地形：删改记录作废
      }, { grid: true });
      if (riv && selSig.peek()?.kind === "edge") selSig.value = null;
      showToast(riv ? `已按种子 ${seed} 重生成地形与河流` : `已按种子 ${seed} 重生成地形`, { undo: true });   // 与「应用」同回执（此前静默）
    }
  };
  /* app 模式的尺度摘要（只读;边长按纬跨×每度里程＝两种世界模型同式） */
  const scaleDesc = (): string => {
    const b = m.bbox || DEFAULT_BBOX;
    const ro = brushReadout(m);
    if (m.mapKind === "tactical") {
      const side = Math.round((b.latMax - b.latMin) * kmPerDeg(m));
      return `${m.worldModel === "flat" ? "平面战场" : "球面战场（旧档）"} · 边长≈${side} km · 格边 ${fmtBrushKm(ro.cellKm)}`;
    }
    const md = m.worldModel === "flat" ? `平面 · 每度 ${Math.round(flatKmPerDeg(m))} km` : `球面 · 半径 ${m.planetRadiusKm != null ? m.planetRadiusKm : 10000} km`;
    return `${md} · 经度 ${b.lonMin}~${b.lonMax}° · 纬度 ${b.latMin}~${b.latMax}° · 格边 ${fmtBrushKm(ro.cellKm)}`;
  };
  /* create 模式的实时尺度读数：格边/最小笔刷/档数——从当前表单值合成 meta 现算（纯函数现成）。
     首帧 box 未挂,退回 d 默认值。 */
  const gv = (id: string, dflt: number): number => {
    const el = box.current?.querySelector<HTMLInputElement>("#" + id);
    const v = el ? parseFloat(el.value) : NaN;
    return isFinite(v) ? v : dflt;
  };
  /** 新建战术战场的边长（直径框现值，钳进范围） */
  const tacDia = (): number => Math.max(TAC_DIA_KM[0], Math.min(TAC_DIA_KM[1], gv("sw_dia", tacPre.dia)));
  const readoutText = (): string => {
    if (tacNew) {
      const tm = blankTacticalWorld({ lon: gv("sw_clon", tacPre.clon), lat: gv("sw_clat", tacPre.clat), diaKm: tacDia(), battleYear: 0 }, "").meta, ro = brushReadout(tm);
      return `平面战场 · 边长 ${tacDia()} km ⇒ 网格 ${tm.gridN}×${tm.gridN} · 格边 ${fmtBrushKm(ro.cellKm)} · 最小笔刷实得 ${fmtBrushKm(ro.minKm)} · ${ro.distinct}/32 档`
        + (ro.distinct < BRUSH_NOTCHES ? "——边长过约 160 km 格数封顶，格被放粗、相邻档并档" : "") + ` · 边长上限 ${TAC_DIA_KM[1]} km`;
    }
    const ro = brushReadout(formMeta());
    return `格边 ${fmtBrushKm(ro.cellKm)} · 最小笔刷实得 ${fmtBrushKm(ro.minKm)} · ${ro.distinct}/32 档` +
      (ro.distinct < BRUSH_NOTCHES ? "——图幅超出承诺域（宽 ≤约 1.39 万 km 且面积 ≤约 9000 万 km² 内 32 档全兑现），格被放粗、相邻档并档" : "");
  };
  /** 新建战略图的表单值合成的 meta（尺度读数与「地势起伏」的说明共用） */
  function formMeta(): Meta {
    /* 形态取受控 state（半径/每度里程两行按形态互斥出场，DOM 里只会有其中一个） */
    const kmdegEl = box.current?.querySelector<HTMLInputElement>("#sw_kmdeg");
    const kmdegRaw = kmdegEl ? kmdegEl.value.trim() : "";
    const mm: Meta = {
      worldModel: model,
      planetRadiusKm: Math.max(100, gv("sw_radius", +d.radius)),
      bbox: clampWorldBBox(model,
        { lonMin: gv("sw_lonmin", +d.lonMin), lonMax: gv("sw_lonmax", +d.lonMax), latMin: gv("sw_latmin", +d.latMin), latMax: gv("sw_latmax", +d.latMax) })
    };
    if (model === "flat") mm.kmPerDeg = kmdegRaw === "" ? flatKmDefault : Math.max(1, parseFloat(kmdegRaw) || flatKmDefault);
    if (!(mm.bbox!.lonMax > mm.bbox!.lonMin)) mm.bbox!.lonMax = mm.bbox!.lonMin + 10;
    if (!(mm.bbox!.latMax > mm.bbox!.latMin)) mm.bbox!.latMax = mm.bbox!.latMin + 10;
    return mm;
  }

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
          <span class="sub">主题、密度、山影深浅与出图清晰度、取景；本机所有地图共用</span>
        </div>
      )}
      {!ro && <>
      {create && (
        <div class="setrow"><label id="sw_mapkind_lab">地图种类</label>
          <div class="seg" role="group" aria-labelledby="sw_mapkind_lab">
            <button type="button" class={"tbtn" + (tacNew ? "" : " on")} aria-pressed={!tacNew} onClick={() => pickKind(false)}>🗺 战略图（世界·按年）</button>
            <button type="button" class={"tbtn" + (tacNew ? " on" : "")} aria-pressed={tacNew} onClick={() => pickKind(true)}>⚔ 战术战场（一战·按日与时）</button>
          </div>
          <span class="sub" title="战场尺度曲率无意义，故恒平面；兵棋与公里网随之开启。战略图的笔刷 20 km 起步">战场＝以一点为心的平面方图，时间细到日与时；更大的战区用战略图</span>
        </div>
      )}
      {/* 换图种即换默认名（key 换＝重挂）：战场叫「新地图」与标签打架；已输入的名字让位于图种切换 */}
      <div class="setrow"><label for="sw_name">{create && tacNew ? "战场名称" : "地图名称"}</label>
        <input type="text" id="sw_name" class="wide" key={create && tacNew ? "tacname" : "name"}
          defaultValue={create && tacNew ? (base && base.mapKind === "tactical" ? d.名称 : "新战场") : d.名称} /></div>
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
        <LonRefRow create={false} on={!!lonRefOf(m)} lock={lonLock === true} kmLon={kmPerDeg(m) * (lonRefOf(m) || frameLonRef(m.bbox || DEFAULT_BBOX)).k} />
      )}
      {/* 形态互斥的两行真删、不留隐藏输入：readSettings 与 readoutText 一律「行不在就用预填值」 */}
      {create && !tacNew && (
        <>
          <div class="setrow" role="group" aria-labelledby="sw_model_lab"><label id="sw_model_lab">世界形态</label>
            <label><input type="radio" name="sw_model" value="sphere" checked={model === "sphere"} onChange={() => { setModel("sphere"); bumpRo(); }} /> 球面星球（大圆距离）</label>
            <label><input type="radio" name="sw_model" value="flat" checked={model === "flat"} onChange={() => { setModel("flat"); bumpRo(); }} /> 平面（直线距离）</label>
            <span class="sub" title="世界形态、星球半径（平面是每度里程）与经纬范围定下地图的尺度，创建后不能再改；要换就在设置里「以此参数新建」一张">这一组创建后锁定</span>
          </div>
          {model === "sphere"
            ? <div class="setrow"><label for="sw_radius">星球半径 km</label><input type="number" id="sw_radius" min={WORLD_RADIUS_KM[0]} max={WORLD_RADIUS_KM[1]} step={100} defaultValue={String(d.radius)}
                onChange={snapNum(WORLD_RADIUS_KM[0], WORLD_RADIUS_KM[1], 10000, "星球半径", " km")} /><span class="sub" title={`大圆距离与每度里程都由它定；钳 ${WORLD_RADIUS_KM[0]}~${WORLD_RADIUS_KM[1]}`}>地球≈6371</span></div>
            : <div class="setrow"><label for="sw_kmdeg">每度里程 km/°</label><input type="number" id="sw_kmdeg" min={WORLD_KM_PER_DEG[0]} max={WORLD_KM_PER_DEG[1]} step={1} defaultValue={kmdegPre}
                onChange={e => { const el = e.currentTarget as HTMLInputElement; if (el.value.trim() === "") { setNumWarn(""); bumpRo(); return; } snapNum(WORLD_KM_PER_DEG[0], WORLD_KM_PER_DEG[1], 111, "每度里程", " km")(e); }} /><span class="sub" title="平面世界一度折多少公里——直线距离与格边都由它定">地球口径 111.19；留空＝{kmdegPre}</span></div>}
          <div class="setrow"><label>经度范围 °</label><input type="number" id="sw_lonmin" aria-label="经度范围 · 起" step={1} defaultValue={String(d.lonMin)} onChange={snapBox} /> ~ <input type="number" id="sw_lonmax" aria-label="经度范围 · 止" step={1} defaultValue={String(d.lonMax)} onChange={snapBox} />
            <span class="sub" title={bboxTip}>{model === "sphere" ? "西经填负数；整颗星球填 -180 ~ 180" : "度只是标尺：经跨 × 每度里程＝图宽"}</span></div>
          <div class="setrow"><label>纬度范围 °</label><input type="number" id="sw_latmin" aria-label="纬度范围 · 起" step={1} defaultValue={String(d.latMin)} onChange={snapBox} /> ~ <input type="number" id="sw_latmax" aria-label="纬度范围 · 止" step={1} defaultValue={String(d.latMax)} onChange={snapBox} />
            <span class="sub" title={bboxTip}>{model === "sphere" ? "南纬填负数；整颗星球填 -90 ~ 90" : "纬跨 × 每度里程＝图高"}</span></div>
        </>
      )}
      {create && tacNew && (
        <>
          <div class="setrow"><label>战场中心 °</label>
            <input type="number" id="sw_clon" aria-label="中心经度" min={-360} max={360} step={0.001} defaultValue={String(tacPre.clon)} title="中心经度（东经为正）"
              onChange={snapNum(-360, 360, 114, "中心经度", "°")} /> ,
            <input type="number" id="sw_clat" aria-label="中心纬度" min={-85} max={85} step={0.001} defaultValue={String(tacPre.clat)} title="中心纬度（北纬为正）"
              onChange={snapNum(-85, 85, 38, "中心纬度", "°")} />
            <span class="sub" title={centerTip}>图幅正中的经纬度；与真实地理无关就随手填</span></div>
          <div class="setrow"><label for="sw_dia">战场直径 km</label>
            <input type="number" id="sw_dia" min={TAC_DIA_KM[0]} max={TAC_DIA_KM[1]} step={1} defaultValue={String(tacPre.dia)}
              onChange={e => {
                snapNum(TAC_DIA_KM[0], TAC_DIA_KM[1], 60, "战场直径", " km")(e);
                if (terr === "tpl" && +(e.currentTarget as HTMLInputElement).value > TPL_DIA_MAX_KM) { setTerr("plain"); setNumWarn(w => (w ? w + "；" : "") + `战场模板只到 ${TPL_DIA_MAX_KM} km，地形初稿改成了空白平原`); }
              }} />
            <span class="sub" title={`图幅边长（${TAC_DIA_KM[0]}~${TAC_DIA_KM[1]} km）。约 160 km 以内格边恒 100 m；再大总格数封顶，格边随边长放粗（1000 km 约 0.6 km 一格）。照真实经纬度放地点的图，图幅越大南北两端的东西向距离偏得越多`}>野战 15~40、会战 40~120、战役数百</span></div>
          <LonRefRow create on={base && base.mapKind === "tactical" ? !!lonRefOf(base) : true} lock={false}
            kmLon={(d.kmdeg ? Math.max(1, parseFloat(d.kmdeg) || 111) : TAC_KM_PER_DEG) * frameLonRef({ lonMin: 0, lonMax: 0, latMin: gv("sw_clat", tacPre.clat), latMax: gv("sw_clat", tacPre.clat) }).k} />
        </>
      )}
      {/* 网格密度不是设置项：创建时按 core/grid.autoGridN 解算并盖章进 meta.gridN */}
      {create && (
        <>
          <div class="setrow"><label>尺度读数</label>
            <span class="sub"><b>{readoutText()}</b></span>
          </div>
          {numWarn && <div class="setrow"><label></label>
            <span class="sub" style={{ color: "var(--q-zhu)" }}>⚠ {numWarn}</span></div>}
        </>
      )}

      <h4>地形</h4>
      <div class="setrow" role="group" aria-labelledby="sw_terr_lab"><label id="sw_terr_lab">地形初稿</label>
        {/* 新建战术战场不给「自动生成」（按图幅取形，任何战场都是一座环海的岛），给战场模板；「以此参数新建」自旧的自动生成战术图进来时照列 */}
        {create && tacNew && <label title={tacDia() > TPL_DIA_MAX_KM ? `战场模板只到 ${TPL_DIA_MAX_KM} km；更大的图从空白平原开始，或在图库页导入高程` : "按战场的类型生成地形：选一种模板、给一颗种子"}><input type="radio" name="sw_terr" value="tpl" checked={terr === "tpl"} disabled={tacDia() > TPL_DIA_MAX_KM} onChange={() => setTerr("tpl")} /> 战场模板</label>}
        {(!(create && tacNew) || terr === "auto") && <label><input type="radio" name="sw_terr" value="auto" checked={terr === "auto"} onChange={() => setTerr("auto")} /> 自动生成</label>}
        <label><input type="radio" name="sw_terr" value="plain" checked={terr === "plain"} onChange={() => setTerr("plain")} /> 空白平原</label>
        {terr === "sample" && <label><input type="radio" name="sw_terr" value="sample" checked onChange={() => setTerr("sample")} /> 示例大陆</label>}
        {terr === "island" && <label><input type="radio" name="sw_terr" value="island" checked onChange={() => setTerr("island")} /> 四海环岛</label>}
        {terr === "snapshot" && (tplNow
          ? <label title="建图时按战场模板生成的地形；改选别的项并应用＝不再用它"><input type="radio" name="sw_terr" value="snapshot" checked onChange={() => setTerr("snapshot")} /> 战场模板</label>
          : impNow ? <label title="导入的高程与地类；改选别的项并应用＝不再用它"><input type="radio" name="sw_terr" value="snapshot" checked onChange={() => setTerr("snapshot")} /> 导入的高程</label>
          : <label title="生成这张战术图时从母图取来的地形；改选别的项并应用＝不再用它"><input type="radio" name="sw_terr" value="snapshot" checked onChange={() => setTerr("snapshot")} /> 母图快照</label>)}
        {terr === "snapshot" && tplNow
          ? <span class="sub" title="同一个模板、同一颗种子、同一个边长生成的是同一片地形；要换一片，用「以此参数新建」改种子另建一张">{TPL_NAME[tplNow]} · 种子 {String(m.tplSeed ?? 1)}，建图时按模板生成</span>
          : <span class="sub" title="「自动生成」按种子程序化生成海岸线、山川与生态；编辑模式可继续涂改，涂改过的格子（terrainOverrides）始终压在初稿之上">只是底子，之后可继续涂改</span>}
      </div>
      {create && tacNew && <div class="setrow" style={{ display: tplOn ? "flex" : "none" }}><label for="sw_tpl">模板</label>
        {/* 初值落在 option 的 selected 上（同 sw_relief） */}
        <select id="sw_tpl" title="山口＝一道山岭横过战场，战场中心附近一处垭口；河谷＝一条大河沿谷地穿过战场，两侧是丘陵或山地；丘陵＝整片缓丘，一条小河穿过">
          {TPL_ORDER.map(k => <option key={k} value={k} selected={tplPre === k}>{TPL_NAME[k]}</option>)}
        </select>
        <input type="number" id="sw_tplseed" aria-label="模板 · 种子" min={1} step={1} style={{ width: "6.5em" }} title="随机种子——同一个模板、同一颗种子、同一个边长，生成的是同一片地形" defaultValue={String(tplSeedPre)} />
        <button type="button" class="tbtn" title="随机换一颗种子，生成另一片地形" onClick={() => { q<HTMLInputElement>("#sw_tplseed").value = String(randSeed(false)); }}>⟳ 换一换</button>
        <span class="sub" title={`山有多高、河往哪流由模板和种子定，河画成普通的河流；建好之后照常涂改。创建时要算一会儿：边长 60 km 一两秒，140 km 十秒上下。模板只到 ${TPL_DIA_MAX_KM} km`}>山与河由模板和种子定；建好之后照常涂改</span>
      </div>}
      <div class="setrow" id="swGenRow" style={{ display: terr === "auto" ? "flex" : "none" }}><label>生成参数</label>
        {gen2On
          ? <select id="sw_genstyle" key="g2" aria-label="生成参数 · 风格" title="单块大陆＝一块主陆加近岸小岛；多块大陆＝两到四块大陆隔着海峡；群岛＝十几到几十个岛">
              {GEN2_STYLES.map(([v, 名]) => <option key={v} value={v} selected={d.genStyle === v}>{名}</option>)}
            </select>
          : <select id="sw_genstyle" key="g1" aria-label="生成参数 · 风格" title="大陆=单块居中大陆；群岛=碎岸多湾的单块大陆">
              <option value="continent" selected={d.genStyle === "continent"}>大陆</option>
              <option value="archipelago" selected={d.genStyle === "archipelago"}>群岛</option>
            </select>}
        <input type="number" id="sw_genseed" aria-label="生成参数 · 种子" min={1} step={1} style={{ width: "6.5em" }} title="随机种子——同一种子永远生成同一块大陆" defaultValue={String(d.genSeed)} />
        <button type="button" class="tbtn" title="随机换一个种子，生成另一块大陆" onClick={reroll}>⟳ 换一换</button>
      </div>
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genland">陆地占比</label>
        <input type="range" id="sw_genland" min={0} max={1} step={0.05} defaultValue={String(d.genLand)} />
        <span class="sub">{landPct()}</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genmtn">山地多少</label>
        <input type="range" id="sw_genmtn" min={0} max={1} step={0.05} defaultValue={String(d.genMtn)} />
        <span class="sub">往右山脉更多、更高</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" && styleNow() !== "isles" ? "flex" : "none" }}><label for="sw_genisl">近岸岛多少</label>
        <input type="range" id="sw_genisl" min={0} max={1} step={0.05} defaultValue={String(d.genIsl)} />
        <span class="sub" title="最左没有近岸岛，只剩海岸自己碎出的小岛与岛弧；群岛一档不用这个滑杆">往右大陆周边的岛更多</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genriv">河流多少</label>
        <input type="range" id="sw_genriv" min={0} max={1} step={0.05} defaultValue={String(d.genRiv)} />
        <span class="sub" title="河按水量画：降水多的地方河密，荒漠里只剩从湿润山区流进去的几条。河画成普通的河流，可以改名、改宽；改过的河归你，之后改生成参数重画时不替换它。这两个滑杆只管河，地形不变">往右连小河也画上</span></div>}
      {gen2On && <div class="setrow" style={{ display: terr === "auto" ? "flex" : "none" }}><label for="sw_genwater">水量</label>
        <input type="range" id="sw_genwater" min={0} max={1} step={0.05} defaultValue={String(d.genWater)} />
        <span class="sub" title="按降水算出的径流整体放大或缩小：往右河面更宽，更多小支流够得上门槛画出来。只管画出来的河，地形与湖不变">往右河更宽、支流更多</span></div>}
      {v2Auto && reliefRow()}
      <div class="setrow"><label for="sw_climate">气候</label>
        {/* 初值落在 option 的 selected 上（同 sw_relief）；档外/缺键一律「未设定」＝旧图逐位不变 */}
        <select id="sw_climate">
          <option value="" selected={!climCur}>{gen2On && terr === "auto" ? ((create ? model === "sphere" : m.worldModel !== "flat") ? "自动（按纬度带与干湿分区）" : `未设定（出厂配色 · 雪线 ${SNOW_M} m · 干旱处自动分区）`) : `未设定（出厂配色 · 雪线 ${SNOW_M} m · 不随纬度）`}</option>
          {CLIMATE_ORDER.map(k => <option key={k} value={k} selected={climCur === k}>{CLIMATE[k].名}（{CLIMATE[k].treeM == null ? "无林" : `林线约 ${CLIMATE[k].treeM} m`} · 雪线约 {CLIMATE[k].snowM} m）</option>)}
        </select>
        <span class="sub" title={"林线以上手涂的森林画成高山草甸；球面图再随纬度在图幅内变化（高纬低、低纬高），平面图不随纬度。" + (gen2On && terr === "auto" ? "自动生成的图另按干湿分出干旱区，球面图选「自动」时还按纬度分带；" : "") + "地形工具的「气候」页可把某一片改涂成别的气候"}>定配色、林线与雪线；只动观感，随时可改</span>
      </div>
      {!v2Auto && reliefRow()}
      {/* 战术新建的 readTacSettings 用 q() 读 #sw_contourm，缺行即抛：这一行在每个分支都要渲染 */}
      <div class="setrow"><label for="sw_contourm">最细等高距 米</label>
        <input type="number" id="sw_contourm" min={0} step={5} defaultValue={base && base.contourM != null ? String(base.contourM) : ""} placeholder="留空＝10" />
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
            <span class="sub" title="放大看时坡度按真实值的几倍打光，缩到整幅时减半。自动＝按格子大小定：格子越粗，图上一格的坡越缓，夸张就越大，程序化地形靠它显出山形；用真实高程画的图坡度本来就对，选 1～8 倍更接近地图集。本机偏好「山影深浅」再乘在它上面">坡度按真实值的几倍打光；只改画面，随时可改</span>
          </div>
        );
      })()}
      {!create && (
        /* 图幅外只定碰到图幅边的水体是海还是内陆湖；图廓外一律铺纸，与它无关 */
        <div class="setrow" role="group" aria-labelledby="sw_out_lab"><label id="sw_out_lab">图幅外</label>
          <label><input type="radio" name="sw_out" value="sea" defaultChecked={!inland} /> 海</label>
          <label><input type="radio" name="sw_out" value="land" defaultChecked={inland} /> 陆地</label>
          <span class="sub" title="选「海」：碰到图廓的水体水面按 0 米。选「陆地」：按内陆湖、水面取湖岸最低处——从内陆剪出来、湖被图廓切开的图选它。自动生成的海不受此项影响">碰到图廓的水算海还是湖；与图廓外画纸无关</span>
        </div>
      )}
      {!create && !inland && edgeSeaSig.value > 0 && (
        <div class="hint">图廓上有 {edgeSeaSig.value} 格水按海算（水面 0 m）。如果它们是被图廓切开的湖，把「图幅外」改成陆地。</div>
      )}
      {!create && <ErodeRow cur={erodeMode(m)} />}

      {!create && <><h4>部队记号</h4><MarkRows m={m} /></>}

      <h4>纪年</h4>
      <div class="setrow"><label>纪年历法</label>
        {create ? (
          <>
            {/* ⚠ 选中态落在 option 的 selected 上：核心 Preact 的 <select defaultValue> 不生效 */}
            <select id="sw_calkind" aria-label="纪年历法" onChange={e => setCalSel((e.currentTarget as HTMLSelectElement).value)}>
              {baseCalKeep && <option value="keep" selected={calSel === "keep"}>沿用原图的历法</option>}
              <option value="default" selected={calSel === "default"}>默认架空历法（12 月 × 30 日）</option>
              {calTemplatesSig.value.map(t => (
                <option key={t.id} value={t.id} selected={calSel === t.id}>{t.名称}</option>
              ))}
              <option value="earth" selected={calSel === "earth"}>真实地球历法（公元）</option>
            </select>
            <button type="button" class="tbtn" title="自定义架空历法（月名/月长/每日时数）并命名存下"
              onClick={() => { calOverlaySig.value = true; }}>📅 编辑历法…</button>
            <span class="sub" title="真实历法＝公元纪年（输入「前216」表公元前）、真实月长与闰年、1582 儒略→格里切换，战术图日程用真实日期。架空历法在「📅 历法」里自定月数、月长、月名与每日时数并命名存下，此处直接选用。更改历法会错位已保存的日戳">创建后锁定</span>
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
          <input type="text" id="sw_byear" defaultValue="" placeholder={calKind === "earth" ? "如 前204 / 1815" : "如 3107"} />
          <span class="sub">时间轴锚在这一年；细节日期落图后在时间轴上拨</span></div>
      )}
      {create && tacNew && <PeriodRow modern={!!(base && base.period === "modern")} />}
      {!create && m.mapKind === "tactical" && <PeriodRow modern={m.period === "modern"} />}

      <h4>其它</h4>
      <div class="setrow"><label for="sw_vault">Obsidian 库名</label><input type="text" id="sw_vault" class="wide" defaultValue={d.vault} /><span class="sub">双链直开用</span></div>
      </>}
      {!create && (
        <div id="setDataSec">
          <h4 style={{ margin: "14px 0 4px" }}>数据文件与出图</h4>
          <div class="seg">
            {!ro && <button type="button" class="tbtn" title="导入 JSON 数据文件，替换当前地图内容（可撤销）" onClick={() => fileRef.current?.click()}>📂 导入 JSON</button>}
            <button type="button" class="tbtn" title="导出当前数据为 JSON" onClick={() => acts?.exportCurrent()}>💾 导出 JSON</button>
            {/* 只读分享两条：链接把整张图压进网址（不经服务端）；只读网页是自包含文件（离线可看，不受链接长度限制） */}
            <button type="button" class="tbtn" title="复制一条只读分享链接：整张图压在网址里，对方点开即看（当前视角与纪年一并带上）" onClick={() => acts?.copyShareLink()}>🔗 复制只读链接</button>
            <button type="button" class="tbtn" title="导出一个自包含的只读网页：双击即看，不需要联网，也不受链接长度限制" onClick={() => acts?.exportShareHtml()}>📄 导出只读网页</button>
            <button type="button" class="tbtn" title="导出为 PNG 图片（取景与清晰度在界面偏好里定）" onClick={() => acts?.exportPng()}>📷 出图 PNG</button>
            {isTacSig.value && <button type="button" class="tbtn" title="按「览 → 相位」清单逐相位各出一张 PNG（当前视角与图层；浏览器会请求一次连续下载授权）" onClick={() => acts?.exportFrames()}>🎞 分帧出图</button>}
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
                try { acts?.replaceCurrent(JSON.parse(await f.text()), f.name); closeSettings(); }
                catch (err) { alert("JSON 解析失败：" + (err as Error).message); }
              }} />
          </div>
          <div class="hint">{ro
            ? "这是别人分享来的只读地图：改动无从谈起，也不会写进你的图库。想接着做，点顶栏「↓ 存入我的图库」存成自己的可编辑副本。"
            : "改动自动保存到本图的浏览器存档（保存态见顶栏）；「导出」才写回 .json 文件。此处「导入」替换当前图的内容——若想保留当前图，请回「⌂ 图库」点「📥 导入」里的「📂 导入 JSON 为新图」。"}</div>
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
    <div id="settings" class="scrim open"
      onClick={e => { if (e.target === e.currentTarget) closeSettings(); }}>
      <SettingsCard key={st.token} mode={st.mode} from={st.from} />
    </div>
  );
}
