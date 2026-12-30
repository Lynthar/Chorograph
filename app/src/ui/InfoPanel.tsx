/* 检查器卡片：地点/事件/派系/连线/部队/框选六卡——
   标题行(✕=清选中) + 类型/归属胶囊 + kv2 读数 + 归属沿革条(当年金显) + 双链行 + 动作钮组。
   「编辑」随时开表单（inspEditSig；编辑模式恒开＝旧语义保留），表单替换卡片视图；
   数据语义与 v0.14 卡一致（对齐旧 renderInfo 系列），航点动向沿旧行内编辑（战役复原工作流）。 */
import { useRef, useState } from "preact/hooks";
import { ARM_NAME, ARR_L, ARR_W, CERTAINTY, DECOR, EDGE_STYLE, EVENT_TYPES, hasTacMap, NODE_STYLE, NOTE_MARKS, nodeTitle, UNIT_STATUS } from "../core/constants.ts";
import { TAC_CARRY_TIP, TAC_DIA_KM, TAC_DIA_TIP } from "../core/tactical.ts";
import { edgeLenKm, polylineKm } from "../core/geometry.ts";
import { calOf, fmtT, fmtWhen, fmtWhenForm } from "../core/calendar.ts";
import { arrowMul, hasGear, isModern, arcDegOf, nodeEyeM, nodeVisionKm, rangeDirect, unitAltAt, unitArm, unitEyeM, type TrackKey, unitFacingAt, unitFireDirect, unitFireKm, unitFootKm, unitForce, unitGear, unitGearAt, unitInheritedAt, unitKind, unitMoraleAt, unitPos, radarKmOf, radarMOf, radarTgtMOf, unitSpeedAt, unitStateAt, unitOrg, unitFactionAt, unitOrgAt, unitFireKmAt, unitVisionKmAt, unitRadarKmAt, unitFootKmAt, unitInheritedText, marchStamped, type Leg } from "../core/units.ts";
import { activeAt, fmtPeriod, ownerAt, paintLayersAt } from "../core/time.ts";
import { fmtKm, inkOn, tget } from "../core/util.ts";
import type { Decor, Edge, Faction, Owner, TrackPt, Unit, World, WorldNode } from "../core/types.ts";
import { detectedBy, type VisMask } from "../core/viewshed.ts";
import { rangeNodes } from "../render/factions.ts";
import type { SightRes } from "../worker/routeProto.ts";
import { clearOpSel, commitEdit, parseWhenInput, pickFaction, readOnlySig, deleteDecorAt, deleteEdgeAt, deleteFactionAt, deleteNodeAt, deleteUnitAt, inspEditSig, isTacSig, modeSig, mutateWorld, routePtsSig, routeResSig, selectOp, selDecor, selEdge, selFaction, selMulti, selMultiDecor, selNode, selSig, selUnit, setMode, showToast, noteFormWarn, tacReqSig, unitLegsSig, visMaskSig, detectSig, visFailSig, worldSig, yearSig, selWaterSig, watersSig } from "../app/state.ts";
import { elevUnitM } from "../core/elev.ts";
import { inFrame, mapFrame } from "../core/frame.ts";
import { waterKm2, type WaterHit } from "../core/waters.ts";
import { geoLon, mapLon } from "../core/geo.ts";
import { setWater, deleteUnitWaypoint, removeDecor, removeNode, removeUnit, setUnitWaypointAt, shownLon, setUnitWaypointArrow, setUnitWaypointFacing, setUnitWaypointNum, setUnitWaypointStatus, setUnitWaypointText, setUnitWaypointTime } from "../app/editops.ts";
import { NodeForm, TacErodeSelect, readTacErode } from "./NodeForm.tsx";
import { EdgeForm } from "./EdgeForm.tsx";
import { FactionForm } from "./FactionForm.tsx";
import { UnitForm } from "./UnitForm.tsx";
import { FactionOptions, Fold } from "./FormParts.tsx";
import { useLiveForm } from "./liveform.ts";
import { inheritPh, trackNumIssue, unitNowLine } from "./unitnow.ts";
import { FORCED_BAR, dayNote, isForced, legText, marchKmh } from "./marchread.ts";

/** 卡片标题行：✕＝清选中（检查器随之收起） */
function CardHead({ title }: { title: string }) {
  return (
    <div class="in-head" style={{ padding: "14px 0 6px" }}>
      <span class="t">{title}</span>
      <button class="x tr" aria-label="关闭（清除选中）" title="关闭（Esc）"
        onClick={() => { selSig.value = null; clearOpSel(); }}>✕</button>
    </div>
  );
}

/** 是否显示编辑表单：卡片「编辑」钮随时开（inspEditSig）；编辑模式恒开（旧语义）。只读态一律卡片 */
const editingNow = () => !readOnlySig.value && (inspEditSig.value || modeSig.value === "edit");
/** 卡片上的写入类动作（编辑/删除/生成战术图）：只读态整条不出现——分析类动作照旧 */
const canWrite = () => !readOnlySig.value;

/** 底色是数据色（派系、状态、线型）的胶囊：字色跟着底色换，数据色本身不动 */
const chip = (c: string | undefined) => ({ background: c || "#888", color: inkOn(c || "#888") });

/** 可靠性胶囊文案（柱B）：确证＝不出胶囊（缺省无须声明），推断/传说才标出 */
const certLabel = (v: unknown): string | null =>
  tget(CERTAINTY, v)?.名 || null;

/** 视域读数尾巴：可达占比（掩膜未到＝空）＋眼位挪了多远；最近一轮计算失败时标明占比是旧的或根本没有 */
function reach(m: VisMask | undefined, 名: string): string {
  const fail = visFailSig.value;
  if (!(m && m.nIn > 0)) return fail ? ` · ${名} 未算出` : "";
  return ` · ${名} ${Math.round(100 * m.nVis / m.nIn)}%${m.eyeOff > 0 ? `（眼位偏 ${Math.round(m.eyeOff)} m）` : ""}${fail ? " · 沿用上次结果" : ""}`;
}

/** 地点的视域读数：火力逐圈（射击方式 + 可达占比）、视野、雷达（现代图）。掩膜按圈下标对应原数组 */
function NodeSightRows({ n, world }: { n: WorldNode; world: World }) {
  const mk = visMaskSig.value.node.get(n.id), vk = nodeVisionKm(n), rk = isModern(world.meta) ? radarKmOf(n) : 0;
  return <>
    {(n.ranges || []).map((r, i) => {
      const km = +r.km || 0, direct = rangeDirect(r);
      return km > 0 && <><b>{r.名称 || "火力"}</b><span class="num">{km} km · {direct ? "直射" : `曲射 · 射角 ${arcDegOf(r)}°`}{reach(mk && mk.fire && mk.fire[i], direct ? "视线可达" : "弹道可达")}</span></>;
    })}
    {vk > 0 && <><b>视野圈</b><span class="num">{vk} km · 观察高度 {nodeEyeM(n)} m{reach(mk && mk.vision, "视线可达")}</span></>}
    {rk > 0 && <><b>雷达</b><span class="num">{rk} km · 天线 {radarMOf(n)} m · 目标 {radarTgtMOf(n)} m{reach(mk && mk.radar, "视线可达")}</span></>}
  </>;
}

/** 观察者的称呼：「派系·名称」 */
function observerName(world: World, T: number, r: SightRes): string {
  const o = r.owner === "unit" ? (world.units || []).find(q => q.id === r.id) : world.nodes.find(q => q.id === r.id);
  const fid = !o ? null : r.owner === "unit" ? unitFactionAt(o as Unit, T) : ownerAt(o as WorldNode, T);
  const f = fid ? world.factions.find(x => x.id === fid) : null;
  return (f ? `${f.名称 || f.id}·` : "") + ((o && o.名称) || r.id);
}
/** 飞行部队被他派的视野圈与雷达发现与否：没有他派的圈可判＝不出这一行 */
function DetectRow({ u, world, T }: { u: Unit; world: World; T: number }) {
  const rs = detectSig.value.get(u.id) || [];
  if (!rs.length) return null;
  const seen = detectedBy(rs), stale = visFailSig.value ? " · 沿用上次结果" : "";
  if (seen.length) return <><b>被发现</b><span>{seen.map(r => `${observerName(world, T, r)}（${r.ring === "radar" ? "雷达" : "视野"}）`).join("、")}{stale}</span></>;
  const blocked = rs.filter(r => r.hit!.inRange).length, far = rs.length - blocked;
  return <><b>被发现</b><span class="num">未被发现{blocked ? ` · 地形遮挡 ${blocked}` : ""}{far ? ` · 超出半径 ${far}` : ""}{stale}</span></>;
}

/** Obsidian 双链行（对齐旧 linkRow/bindCopy） */
function LinkRow({ target }: { target?: string }) {
  if (!target) return null;
  const vault = String((worldSig.value?.meta || {}).vault || "").trim();
  const href = vault ? `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(target)}` : null;
  return (
    <div class="linkrow">
      {href && <a class="ghostbt tr" href={href} title="在 Obsidian 中打开这篇笔记">🔗 打开双链</a>}
      <button class="ghostbt tr" title="复制双链文本" onClick={e => {
        const el = e.currentTarget as HTMLElement;
        if (!navigator.clipboard) { showToast("此环境不支持自动复制——右侧 [[…]] 文本可手动选取", { err: true }); return; }
        navigator.clipboard.writeText(`[[${target}]]`).then(
          () => { el.textContent = "✓ 已复制"; },
          () => { showToast("复制失败——剪贴板权限被拒", { err: true }); });
      }}>📋 复制</button>
      <span class="sub">[[{target}]]</span>
    </div>
  );
}

function NodeCard({ n, world }: { n: WorldNode; world: World }) {
  const y = yearSig.value;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const isEv = n.type === "event";
  const isLabel = n.type === "label";
  const et = tget(EVENT_TYPES, n.evtype) || EVENT_TYPES.battle;
  const isBattle = isEv && (!n.evtype || n.evtype === "battle");
  const fid = ownerAt(n, y);
  const f = fid ? world.factions.find(x => x.id === fid) : null;
  const s = tget(NODE_STYLE, n.type) || NODE_STYLE.city;
  const diaRef = useRef<HTMLInputElement>(null);   // 生成战术图直径（内联数字框，去 prompt）
  const erodeRef = useRef<HTMLSelectElement>(null);
  if (editingNow()) {
    return <><CardHead title={`编辑 · ${nodeTitle(n)}`} /><NodeForm key={n.id} n={n} /></>;
  }
  const setFrom = () => { setMode("route"); routePtsSig.value = [{ lon: n.lon, lat: n.lat, node: n }]; routeResSig.value = null; };
  const setTo = () => {
    setMode("route");
    if (routePtsSig.peek().length !== 1) { showToast("请先设置起点", { err: true }); return; }
    routePtsSig.value = [...routePtsSig.peek(), { lon: n.lon, lat: n.lat, node: n }];
  };
  const del = () => deleteNodeAt(n.id);
  return (
    <>
      <CardHead title={nodeTitle(n)} />
      <div class="tags">
        <span class="tg" style={{ background: isEv ? "var(--tg-ev)" : "var(--tg-kind)" }}>{isEv ? `${et.sym} ${et.名}` : tget(NOTE_MARKS, n.mark)?.名 || s.名}</span>
        {!isEv && (f
          ? <span class="tg" style={chip(f.color)}>{f.名称 || f.id}</span>
          : <span class="tg" style={{ background: "var(--tg-neutral)" }}>中立</span>)}
        {certLabel(n.certainty) && <span class="tg" style={{ background: "var(--tg-neutral)" }}>{certLabel(n.certainty)}</span>}
        {hasTacMap(n) && <span class="tg" style={{ background: "var(--tg-neutral)" }}>已有战术图</span>}
      </div>
      <div class="kv2">
        {isEv && n.year != null && <><b>发生</b><span class="num">{fmtWhen(cal, tac, n.year, true)}</span></>}
        {isBattle && typeof n.sides === "string" && n.sides ? <><b>对阵</b><span>{n.sides}</span></> : null}
        {isBattle && typeof n.result === "string" && n.result ? <><b>结果</b><span>{n.result}</span></> : null}
        <b>坐标</b><span class="num">{shownLon(world.meta, n.lon)}° · {n.lat}°</span>
        {(n.since != null || n.until != null) && <><b>存在</b><span class="num">{fmtPeriod(cal, tac, n)}</span></>}
        {typeof n.radiusKm === "number" && n.radiusKm > 0 && <><b>范围</b><span class="num">{n.radiusKm} km</span></>}
        <NodeSightRows n={n} world={world} />
        {n.字段 && Object.entries(n.字段).map(([k, v]) => <><b>{k}</b><span>{String(v)}</span></>)}
      </div>
      <OwnersHist owners={n.owners} world={world} what="归属沿革" none="中立/自由" />
      {isBattle && (n.ops || []).length > 0 && (
        <div class="hist"><div class="h">作战线 · 点击＝选中开悬浮框</div>
          {n.ops!.map((op, i) => (
            <button key={i} class="seg3 tr" onClick={() => selectOp(op.id!)}>
              <i style={{ background: (op.side && (world.factions.find(x => x.id === op.side)?.color)) || "#c0453a" }} />
              <span class="nm">{op.kind === "defense" ? "🛡" : "⚔"} {op.troop || op.label || `作战线 ${i + 1}`}</span>
              {(op.since != null || op.until != null) &&
                <span class="yr">{fmtPeriod(cal, tac, op)}</span>}
            </button>
          ))}
        </div>
      )}
      {typeof n.note === "string" && n.note && <div class="sub" style={{ lineHeight: 1.7 }}>{n.note}</div>}
      <LinkRow target={n.link ?? (n.type === "label" ? "" : n.名称)} />
      <div class="in-actions">
        {isEv && n.year != null && y !== n.year && (
          <button class="bt gold tr" onClick={() => { yearSig.value = n.year as number; }}>⇢ 跳到{tac ? "当日" : "当年"} {fmtWhen(cal, tac, n.year)}</button>
        )}
        {hasTacMap(n) && canWrite() && (
          <button class="bt tr" title="打开这场战役的战术图（当前图自动保存）" onClick={() => { tacReqSig.value = { type: "open", evId: n.id }; }}>⚔ 打开战术图 {n.tacmap!.name ? `· ${n.tacmap!.name}` : ""}</button>
        )}
        {isBattle && !n.tacmap && !tac && canWrite() && (
          <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
            <button class="bt tr" title="以此事件为中心，生成一张小范围的战场图" onClick={() => {
              tacReqSig.value = { type: "gen", evId: n.id, dia: Math.max(1, +(diaRef.current?.value ?? "") || 60), erode: readTacErode(erodeRef.current) };
            }}>⚔ 生成战术图</button>
            <input ref={diaRef} class="fld" type="number" min={TAC_DIA_KM[0]} max={TAC_DIA_KM[1]} step={10} defaultValue="60" style={{ width: "6em" }} title={TAC_DIA_TIP} aria-label="战场直径 km" />
            <span class="sub">km</span>
            <TacErodeSelect meta={world.meta} sref={erodeRef} />
            <span class="sub" style={{ flexBasis: "100%" }}>{TAC_CARRY_TIP}</span>
          </span>
        )}
        {canWrite() && <button class="bt tr" onClick={() => { inspEditSig.value = true; }}>编辑{isEv ? "事件" : isLabel ? "标注" : "地点"}</button>}
        {!isEv && !isLabel && <button class="bt ghost tr" onClick={setFrom}>⚑ 设为行军起点</button>}
        {!isEv && !isLabel && <button class="bt ghost tr" onClick={setTo}>设为行军终点</button>}
        {canWrite() && <button class="bt danger-ghost tr" onClick={del}>删除{isEv ? "事件" : isLabel ? "标注" : "地点"}</button>}
      </div>
    </>
  );
}

/** 分时段归谁的一览（地点的归属、派系的宗主）。「当前」只标首个命中的段，与 ownerAt 同判：重叠的段各判各的会一起标金，图上却只认一个 */
function OwnersHist({ owners, world, what, none }: { owners: Owner[] | undefined; world: World; what: string; none: string }) {
  const y = yearSig.value, tac = isTacSig.value, cal = calOf((world.meta || {}).calendar);
  if (!owners || !owners.length) return null;
  const at = owners.findIndex(q => y >= (q.since ?? -Infinity) && y < (q.until ?? Infinity));
  return (
    <div class="hist"><div class="h">{what} · 金＝当前{tac ? "时刻" : "纪年"}</div>
      {owners.map((o, i) => {
        const of = o.faction ? world.factions.find(x => x.id === o.faction) : null;
        return (
          <div key={i} class={"seg3" + (i === at ? " now" : "")}>
            <i style={{ background: (of && of.color) || "var(--tg-neutral)" }} />
            <span class="nm">{of ? (of.名称 || of.id) : none}</span>
            <span class="yr">{fmtPeriod(cal, tac, o)}</span>
          </div>
        );
      })}
    </div>
  );
}

function FactionCard({ f, world }: { f: Faction; world: World }) {
  const y = yearSig.value;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  if (editingNow()) {
    return <><CardHead title={`编辑 · ${f.名称 || f.id}`} /><FactionForm key={f.id} f={f} /></>;
  }
  const ns = rangeNodes(world, f, y);
  const nb = paintLayersAt(f, y).length, vassals = world.factions.filter(x => x.id !== f.id && activeAt(x, y) && ownerAt(x, y) === f.id);
  const del = () => deleteFactionAt(f.id);
  return (
    <>
      <CardHead title={f.名称 || f.id} />
      <div class="tags">
        <span class="tg" style={chip(f.color)}>{f.阵营 || "派系"}</span>
      </div>
      <div class="kv2">
        <b>存续</b><span class="num">{fmtPeriod(cal, tac, f)}</span>
        <b>据点（{fmtWhen(cal, tac, y)}）</b><span>{ns.length ? ns.map(n => n.名称 || n.id).join("、") : "—"}</span>
        {vassals.length > 0 && <><b>附庸（{fmtWhen(cal, tac, y)}）</b><span>{vassals.map(x => x.名称 || x.id).join("、")}</span></>}
      </div>
      <OwnersHist owners={f.owners} world={world} what="宗主" none="独立" />
      {nb > 0
        ? <div class="hint">疆域 {nb} 层生效{canWrite() ? "，在「绘 → 涂域」里改" : ""}</div>
        : (f.territory
          ? <div class="hint">虚线框是影响范围，不是领土</div>
          : <div class="hint">范围按它的地点围出来{canWrite() ? "，要精确的疆域到「绘 → 涂域」里涂" : ""}</div>)}
      {typeof f.note === "string" && f.note && <div class="sub" style={{ lineHeight: 1.7 }}>{f.note}</div>}
      <LinkRow target={f.link} />
      <div class="in-actions">
        {canWrite() && <button class="bt tr" onClick={() => { inspEditSig.value = true; }}>编辑派系</button>}
        {canWrite() && <button class="bt danger-ghost tr" onClick={del}>删除派系</button>}
      </div>
    </>
  );
}

function EdgeCard({ e, world }: { e: Edge; world: World }) {
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const st = tget(EDGE_STYLE, e.type) || { color: "#888", w: 2, 名: e.type };
  const a = world.nodes.find(n => n.id === e.from), b = world.nodes.find(n => n.id === e.to);
  const free = Array.isArray(e.pts) && e.pts.length >= 2;   // 自由画河：无两端、沿 pts 量长
  const own = e.type === "rail" && e.faction ? world.factions.find(f => f.id === e.faction) : undefined;
  const len = free ? polylineKm(world.meta, e.pts!) : (a && b ? edgeLenKm(world.meta, a, b, e.type, (e.from || "") + (e.to || "")) : 0);
  if (editingNow()) {
    return <><CardHead title={`编辑 · ${e.名称 || st.名}`} /><EdgeForm key={e.id} e={e} /></>;
  }
  return (
    <>
      <CardHead title={e.名称 || (free ? st.名 : `${a ? a.名称 : e.from} — ${b ? b.名称 : e.to}`)} />
      <div class="tags">
        <span class="tg" style={chip(st.color)}>{st.名}</span>
        {own && <span class="tg" style={chip(own.color)}>{own.名称 || own.id}</span>}
        {certLabel(e.certainty) && <span class="tg" style={{ background: "var(--tg-neutral)" }}>{certLabel(e.certainty)}</span>}
        {e.gen === true && e.type === "river" && <span class="tg" style={{ background: "var(--tg-neutral)" }} title="生成器按地形与降水画的河。改了名称、宽度等就归你，之后改生成参数重画时不再替换它">自动生成</span>}
      </div>
      <div class="kv2">
        {!free && <><b>两端</b><span>{a ? a.名称 : e.from} ↔ {b ? b.名称 : e.to}</span></>}
        <b>沿线长</b><span class="num">≈ {fmtKm(len)}{e.type === "river" ? "（含曲流）" : ""}</span>
        {(e.since != null || e.until != null) && <><b>存在</b><span class="num">{fmtPeriod(cal, tac, e)}</span></>}
        {e.type === "river" && typeof e.widthM === "number" && e.widthM > 0 && <><b>水面宽</b><span class="num">约 {e.widthM} m</span></>}
        {e.字段 && Object.entries(e.字段).map(([k, v]) => <><b>{k}</b><span>{String(v) || "—"}</span></>)}
      </div>
      {typeof e.note === "string" && e.note && <div class="sub" style={{ lineHeight: 1.7 }}>{e.note}</div>}
      <div class="in-actions">
        {canWrite() && <button class="bt tr" onClick={() => { inspEditSig.value = true; }}>编辑连线</button>}
        {canWrite() && <button class="bt danger-ghost tr" onClick={() => deleteEdgeAt(e.id!)}>删除连线</button>}
      </div>
    </>
  );
}



/** 动向里「更多」一行的五个数值格：键、名、填 0 时的说法 */
const MORE_NUM = [["frontKm", "正面", "收起阵形"], ["depthKm", "纵深", "纵深按正面算"], ["range", "火力", "没有火力"], ["vision", "视野", "没有视野"], ["radar", "雷达", "没有雷达"]] as const;
/** 动向数值格的名字（回执与可及名称用） */
const TRACK_NAME: Record<TrackKey, string> = { strength: "兵力", gearN: "装备", speed: "速度", morale: "士气", altM: "高度", ...Object.fromEntries(MORE_NUM.map(([k, 名]) => [k, 名])) } as Record<TrackKey, string>;
/** 阵营下拉里「无所属」的选项值（派系 id 不会是它；空值留给「沿用」） */
const NO_FAC = "::none";
/** 航点动向（editable=编辑态：改完一格即存，留空＝沿用上一次声明或回到自动判定，见各格占位符）。格的 id＝tk行号_键 */
function TrackList({ u, editable }: { u: Unit; editable: boolean }) {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const legs = unitLegsSig.value.get(u.id) || [];
  const track = u.track || [];
  const arm = unitArm(u), air = arm === "air", hourly = tac && arm === "land" && marchStamped(world.meta);   // 折成时速只对新口径的陆行成立
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());   // 展开着「更多」的航点，按时刻记（删掉前面的航点不串行）
  const toggle = (t: number): void => { const n = new Set(open); if (!n.delete(t)) n.add(t); setOpen(n); };
  /* 行跟着航点走：改时刻会换次序，按行号认＝改完直接去点别行的 ✕，按下时提交换了次序，删掉的是另一个。改时刻＝两个时刻的键对调，不会撞 */
  const keys = useRef(new Map<number, number>());
  const keyOf = (t: number): number => keys.current.get(t) ?? t;
  const facName = (id: string): string => { const f = world.factions.find(x => x.id === id); return f ? f.名称 || f.id : id; };
  /** 这个航点上声明了哪些「自此起」的改动（上级、阵营、阵形、各圈半径）；没有＝空串 */
  const declText = (q: TrackPt): string => {
    const out: string[] = [];
    if (typeof q.org === "string") out.push(q.org ? `上级 ${q.org}` : "脱离上级");
    if (typeof q.faction === "string") out.push(q.faction ? `阵营 ${facName(q.faction)}` : "无所属");
    for (const [k, 名, none] of MORE_NUM) { const v = q[k]; if (typeof v === "number" && v >= 0) out.push(v > 0 ? `${名} ${v} km` : none); }
    return out.join(" · ");
  };
  /** 数值格的名字：装备那一格写它自己的名字 */
  const trackName = (k: TrackKey): string => k === "gearN" ? unitGear(u) : TRACK_NAME[k];
  const noFire = !!(unitKind(u) || {} as { noFire?: boolean }).noFire, modern = isModern(world.meta);

  const edit = (fn: (w: World) => void): boolean => commitEdit("unit", w => (w.units || []).find(x => x.id === u.id), (_, w) => fn(w));
  /** 提交第 i 行的一格：收不下的不存、说为什么，框里由 useLiveForm 还原。返回改没改 */
  const put = (i: number, key: string, v: string, bad: boolean): boolean => {
    const q = track[i];
    if (key === "t") {
      const t = parseWhenInput(cal, tac, v, "　时刻未改");
      if (t == null) { if (!v.trim()) noteFormWarn("航点总得有个时刻　时刻未改"); return false; }
      let ok = false;
      edit(w => { ok = setUnitWaypointTime(w, u.id, i, t); });
      if (!ok) noteFormWarn("这一刻已有另一个航点　时刻未改");
      else {
        const [was, now] = [keyOf(q.t), keyOf(t)];
        keys.current.set(t, was).set(q.t, now);
        if (open.has(q.t)) setOpen(new Set([...open].map(x => x === q.t ? t : x)));
      }
      return ok;
    }
    if (key === "lon" || key === "lat") {
      const x = parseFloat(v);
      if (!isFinite(x)) { noteFormWarn(`${key === "lon" ? "经度" : "纬度"}要填数　坐标未改`); return false; }
      const lon = key === "lon" ? mapLon(world.meta, x) : q.lon, lat = key === "lat" ? x : q.lat;
      if (!inFrame(mapFrame(world.meta), lon, lat)) noteFormWarn("航点坐标在图幅外　已移到图廓边上");   // setUnitWaypointAt 会钳进图幅
      return edit(w => { setUnitWaypointAt(w, u.id, i, lon, lat); });
    }
    if (key === "st") return edit(w => { setUnitWaypointStatus(w, u.id, i, v); });
    if (key === "org") return edit(w => { setUnitWaypointText(w, u.id, i, "org", v.trim() === "" ? null : v.trim() === "无" ? "" : v); });
    if (key === "faction") return edit(w => { setUnitWaypointText(w, u.id, i, "faction", v === "" ? null : v === NO_FAC ? "" : pickFaction(w, v)); });
    if (key === "facing") {
      if (bad) { noteFormWarn("朝向不是数值　没有存"); return false; }
      return edit(w => { setUnitWaypointFacing(w, u.id, i, v); });
    }
    if (key === "arrL" || key === "arrW") {
      const [lo, hi] = key === "arrL" ? ARR_L : ARR_W, x = parseFloat(v), 名 = key === "arrL" ? "箭头长" : "箭头粗";
      if (bad || (v.trim() && !(x > 0))) { noteFormWarn(`${名}须为正数　没有存`); return false; }
      if (x < lo || x > hi) noteFormWarn(`${名}只到 ${lo}–${hi} 倍　已按 ${arrowMul(x, [lo, hi])} 存`);
      return edit(w => { setUnitWaypointArrow(w, u.id, i, key, v); });
    }
    const k = key as TrackKey, why = trackNumIssue(k, v, bad);
    if (why) { noteFormWarn(`${trackName(k)}${why}　没有存`); return false; }
    if (k === "morale" && parseFloat(v) > 100) noteFormWarn("士气最高 100　已按 100 存");
    return edit(w => { setUnitWaypointNum(w, u.id, i, k, v); });
  };
  const { form } = useLiveForm(r => {
    let done = false;
    for (const id of r.ids) {
      const [, row, key] = /^tk(\d+)_(\w+)$/.exec(id) || [];
      if (key && track[+row]) done = put(+row, key, r.raw(id), r.bad(id)) || done;
    }
    return done;
  });

  /** 一个存量数值格：留空＝沿用（不是回默认），占位符写沿用的是多少 */
  const num = (i: number, key: TrackKey, unit: string, none?: string) => {
    const v = track[i][key], cur = unitInheritedAt(u, i, key), 名 = trackName(key);
    return (
      <span key={key} class="wpc">{名}
        <input class="fld" type="number" min={0} step="any" id={`tk${i}_${key}`} aria-label={`航点 ${i + 1} · ${名} ${unit}`}
          title={`${名}（${unit}）：自该航点起生效；留空＝沿用 ${cur ?? "—"}${none ? `，填 0＝${none}` : ""}`}
          placeholder={inheritPh(cur)} defaultValue={v != null ? String(v) : ""} />
      </span>
    );
  };
  const legStyle = (L: Leg) => isForced(L) ? FORCED_BAR : L.ok ? undefined : { color: "var(--q-zhu)" };
  const drop = (i: number) => <button type="button" class="link" style={{ color: "var(--q-zhu)" }} title="删此航点" aria-label={`删除航点 ${i + 1}`} onClick={() => { mutateWorld(w => { deleteUnitWaypoint(w, u.id, i); }); }}>✕</button>;
  /** .time＝它确实把时间轴拨到该时刻，是金的正当用处（其余 .link 已退回墨色） */
  const jump = (q: TrackPt) => <button type="button" class="link time" title="时间轴跳到这一刻" onClick={() => { yearSig.value = q.t; }}>{fmtWhen(cal, tac, q.t)}</button>;
  /* 战场尺度的逐航点控件（坐标微调/状态/朝向/逐航点存量）只在战术图出——战略图的部队是基础摆件，
     动向只保留「看得见的年份+位置」与删除（误记一笔总得能清掉，改写则直接再拖一次）。 */
  const full = editable && tac, gear = hasGear(u);
  const body = (
    <div {...form} data-own="" style={{ display: "contents" }}>
      {track.length === 0 && <div class="sub">{canWrite() ? "还没放到图上：在「军」面板里把它那一行拖到地图上" : "没有航点"}</div>}
      {track.map((q, i) => {
        const L = legs.find(g => g.i === i), nth = `航点 ${i + 1} · `, decl = tac ? declText(q) : "", more = full && open.has(q.t);
        const said = decl && !more && <div class="sub">自此：{decl}</div>;
        const kmh = hourly && q.speed! > 0 && <span class="wpc" title={dayNote(cal.hpd)}>{marchKmh(q.speed!, cal.hpd)}</span>;
        if (!full) return (
          <div key={keyOf(q.t)} class="kv">
            {jump(q)} · {shownLon(world.meta, q.lon)}°, {q.lat}°
            {(() => { const sd = tget(UNIT_STATUS, q.st);
              return sd ? <> <span class="tg" style={{ ...chip(sd.color), padding: "1px 6px", whiteSpace: "nowrap" }}>{sd.名}</span></> : null; })()}
            {q.facing != null ? <> · 朝向 {+(+q.facing).toFixed(0)}°</> : null}
            {L && <>{" "}<span class="sub" style={{ display: "inline-block", ...legStyle(L) }}>{legText(L, arm, cal.hpd)}</span></>}
            {editable && <> {drop(i)}</>}
            {said}
          </div>
        );
        return (
          <div key={keyOf(q.t)} class="wp">
            <div class="wp-hd">{jump(q)}{drop(i)}</div>
            {L && <div class="sub" style={legStyle(L)}>{legText(L, arm, cal.hpd)}</div>}
            <div class="wp-2">
              <span class="wpc">经度<input class="fld" type="number" step={0.0001} id={`tk${i}_lon`} title="经度°" aria-label={nth + "经度°"} defaultValue={String(shownLon(world.meta, q.lon))} /></span>
              <span class="wpc">纬度<input class="fld" type="number" step={0.0001} id={`tk${i}_lat`} title="纬度°" aria-label={nth + "纬度°"} defaultValue={String(q.lat)} /></span>
            </div>
            <div class="wp-r">
              <span class="wpc">时刻
                <input class="fld" type="text" id={`tk${i}_t`} title="这个航点的时刻：年-月-日，可带时分。改完仍按先后排" aria-label={nth + "时刻"} defaultValue={fmtWhenForm(cal, tac, q.t)} /></span>
              {/* 不写「状态」两字：紧凑密度下写了，左边的时刻放不下「1815-12-21 08:30」 */}
              <span class="wpc" style={{ flex: "none" }}>
                <select class="fld" id={`tk${i}_st`} title="状态：自该航点起，到下一航点为止；自动＝在走就算行进" aria-label={nth + "状态"} style={{ flex: "none", width: "4.8em" }}>
                  <option value="" selected={!q.st}>自动</option>
                  {/* 旧档的状态（对峙）只在当前就是它时列出：不列＝什么都不改就换掉的那一行会被存成别的 */}
                  {Object.entries(UNIT_STATUS).filter(([k, d]) => !d.old || q.st === k).map(([k, d]) => <option key={k} value={k} selected={q.st === k}>{d.名}{d.old ? "（旧）" : ""}</option>)}
                  {q.st && !tget(UNIT_STATUS, q.st) && <option value={q.st} selected>{q.st}（未知）</option>}
                </select></span>
            </div>
            {/* 图上的朝向箭头照这三格画：只管这一段 */}
            <div class="wp-r">
              <span class="wpc">朝向<input class="fld" type="number" min={0} max={359} step={1} id={`tk${i}_facing`} title="朝向°（0＝正北，顺时针）；留空＝自动，取行进方向" aria-label={nth + "朝向°"}
                placeholder="自动" defaultValue={q.facing != null ? String(q.facing) : ""} /></span>
              {([["arrL", "箭头长", ARR_L], ["arrW", "粗", ARR_W]] as const).map(([key, 名, [lo, hi]]) => (
                <span key={key} class="wpc">{名}
                  <input class="fld" type="number" min={lo} max={hi} step={0.1} id={`tk${i}_${key}`} aria-label={`${nth}朝向箭头${名 === "粗" ? "粗细" : "长短"}（倍数）`}
                    title={`朝向箭头的${名 === "粗" ? "粗细" : "长短"}（倍数 ${lo}–${hi}）：只管这一段；留空＝自动，1 倍。图上拖箭头尖也能改长短`}
                    placeholder="自动" defaultValue={q[key] != null ? String(q[key]) : ""} />
                </span>
              ))}
            </div>
            {/* 两列一行：时速的短注恒在速度正下方那一格 */}
            <div class="wp-2">
              {num(i, "strength", "人")}{num(i, "speed", "km/日")}
              {gear && <>{num(i, "gearN", "数量", "一件不剩")}{kmh}</>}
              {num(i, "morale", "0–100")}{air && num(i, "altM", "海拔 m")}{!gear && kmh}
            </div>
            {said}
            {/* 上级、阵营、阵形与各圈半径也是存量：留空＝沿用；数值填 0、上级填「无」、阵营选「无所属」＝明写成没有 */}
            <div><button type="button" class="link" aria-expanded={more} title="自该航点起改上级、阵营、阵形与各圈半径（换隶属、倒戈、展开收拢、失去火力或雷达）"
              onClick={() => toggle(q.t)}>{more ? "▾ 更多" : "▸ 更多"}</button></div>
            {more && <>
              <span class="wpc">上级
                <input class="fld" type="text" id={`tk${i}_org`} aria-label={nth + "上级"} title={`上级：自该航点起改隶；留空＝沿用 ${unitInheritedText(u, i, "org") || "—"}，填「无」＝脱离上级`}
                  placeholder={inheritPh(unitInheritedText(u, i, "org"))} defaultValue={q.org == null ? "" : q.org || "无"} />
              </span>
              <span class="wpc">阵营
                <select class="fld" id={`tk${i}_faction`} aria-label={nth + "阵营"} title="阵营：自该航点起改属">
                  <option value="" selected={q.faction == null}>沿用（{facName(unitInheritedText(u, i, "faction")) || "无所属"}）</option>
                  <option value={NO_FAC} selected={q.faction === ""}>无所属</option>
                  {q.faction && !world.factions.some(x => x.id === q.faction) && <option value={q.faction} selected>{q.faction}（未知）</option>}
                  <FactionOptions cur={q.faction} />
                </select>
              </span>
              <div class="wp-2">{MORE_NUM.filter(([k]) => (k !== "range" || !noFire) && (k !== "radar" || modern)).map(([key, , none]) => num(i, key, "km", none))}</div>
            </>}
          </div>
        );
      })}
    </div>
  );
  return editable ? <Fold name="动向" cnt={`${track.length} 航点`}>{tac && <div class="sub">状态跟着部队走。留在地上的事在「绘 → 标注」里标，两军之间的线在「军」里画</div>}{body}</Fold>
    : <><div class="sec" style={{ marginTop: "4px" }}>动向<span class="cnt">{track.length} 航点</span></div>{body}</>;
}

function UnitCard({ u, world }: { u: Unit; world: World }) {
  const T = yearSig.value;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const k = unitKind(u);
  const fid = unitFactionAt(u, T), f = fid ? world.factions.find(x => x.id === fid) : null;
  const p = unitPos(world.meta, u, T);
  const legs = unitLegsSig.value.get(u.id) || [];
  const bad = legs.filter(L => !L.ok), forced = legs.filter(isForced).length;
  const { men } = unitForce(u, T), gearN = unitGearAt(u, T);
  const morale = unitMoraleAt(u, T);
  const march = <>
    {bad.length > 0 && <div class="err">⚠ {bad.length} 段行程超出速度上限（图上标红）{canWrite() ? "：拉长间隔、绕开险地或调整速度" : ""}</div>}
    {forced > 0 && <div class="hint" style={FORCED_BAR}>{forced} 段行程要强行军才赶得到（图上标黄）</div>}
  </>;
  if (editingNow()) {
    return <>
      <CardHead title={`编辑 · ${u.名称 || "未命名部队"}`} />
      <div class="sub">此刻（{fmtWhen(cal, tac, T)}）：{unitNowLine(u, T) ?? "未入场 / 已离场"}</div>
      <UnitForm key={u.id} u={u}>{march}<TrackList key={u.id} u={u} editable={true} /></UnitForm>
    </>;
  }
  const del = () => deleteUnitAt(u.id);
  return (
    <>
      <CardHead title={u.名称 || "未命名部队"} />
      <div class="tags">
        {f && <span class="tg" style={chip(f.color)}>{f.名称 || f.id}</span>}
        <span class="tg" style={{ background: "var(--tg-kind)" }}>{k ? `${k.glyph} ${k.名}` : (u.kind || "部队")}</span>
        {(() => { const st = p ? unitStateAt(u, T) : null; const sd = tget(UNIT_STATUS, st) || null;
          return sd ? <span class="tg" style={chip(sd.color)}>{sd.名}</span> : null; })()}
      </div>
      <div class="kv2">
        {unitOrgAt(u, T) && <><b>上级</b><span>{unitOrgAt(u, T)}</span></>}
        {men && <><b>兵力</b><span class="num">{men}</span></>}
        {gearN != null && <><b>{unitGear(u)}</b><span class="num">{gearN}</span></>}
        {morale != null && <><b>士气</b><span class="num">{morale} / 100</span></>}
        <b>速度</b><span class="num">{unitSpeedAt(u, T)} km/日 · {tget(ARM_NAME, unitArm(u)) || "陆行"}</span>
        <b>当前（{fmtWhen(cal, tac, T)}）</b><span class="num">{p ? `${geoLon(world.meta, p.lon).toFixed(3)}° · ${p.lat.toFixed(3)}°` : "未入场 / 已离场"}</span>
        {(() => {   // 视域读数：各圈带「可达」占比（掩膜由外壳算好，未到＝不显示占比；飞行部队按飞行高度判，没填不判）
          const mk = visMaskSig.value.unit.get(u.id), air = unitArm(u) === "air", alt = air ? unitAltAt(u, T) : null;
          const noAlt = air && alt == null, skip = " · 未填飞行高度，不判";
          const pct = (m: VisMask | undefined, 名: string) => noAlt ? skip : reach(m, 名);
          const direct = unitFireDirect(u), fk = unitFireKmAt(u, T), vk = unitVisionKmAt(u, T), rk = unitRadarKmAt(u, T);
          return <>
            {air && tac && <><b>飞行高度</b><span class="num">{alt != null ? `海拔 ${Math.round(alt)} m` : "未填"}</span></>}
            {fk > 0 && <><b>火力圈</b><span class="num">{fk} km · {direct ? "直射" : `曲射 · 射角 ${arcDegOf(u)}°`}{pct(mk && mk.fire && mk.fire[0], direct ? "视线可达" : "弹道可达")}</span></>}
            {vk > 0 && <><b>视野圈</b><span class="num">{vk} km · {air ? "眼位＝飞行高度" : `观察高度 ${unitEyeM(u)} m`}{pct(mk && mk.vision, "视线可达")}</span></>}
            {isModern(world.meta) && rk > 0 && <><b>雷达</b><span class="num">{rk} km · {air ? "天线＝飞行高度" : `天线 ${radarMOf(u)} m`} · 目标 {radarTgtMOf(u)} m{pct(mk && mk.radar, "视线可达")}</span></>}
            {air && alt != null && <DetectRow u={u} world={world} T={T} />}
          </>;
        })()}
        {(() => { const ft = unitFootKmAt(u, T); return ft
          ? <><b>{isModern(world.meta) ? "防区" : "阵形"}</b><span class="num">正面 {+ft.front.toFixed(2)} × 纵深 {+ft.depth.toFixed(2)} km{(() => { const f = unitFacingAt(world.meta, u, T); return f != null ? ` · 朝向 ${Math.round(f)}°` : ""; })()}</span></>
          : null; })()}
      </div>
      {march}
      <TrackList key={u.id} u={u} editable={false} />
      {typeof u.note === "string" && u.note && <div class="sub" style={{ lineHeight: 1.7 }}>{u.note}</div>}
      {tac && canWrite() && <div class="hint">「军」工具下选中它：拖圈右边的方块改火力，左边的改视野，拖箭头尖改朝向</div>}
      <div class="in-actions">
        {canWrite() && <button class="bt tr" onClick={() => { inspEditSig.value = true; }}>编辑部队</button>}
        {canWrite() && <button class="bt danger-ghost tr" onClick={del}>删除部队</button>}
      </div>
    </>
  );
}

/** 布景卡（生态笔刷落下的与单独落下的完全一致）：内联改种类/大小、删除；图上按住可拖移 */
function DecorCard({ d, world }: { d: Decor; world: World }) {
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const isImg = typeof d.kind === "string" && d.kind.startsWith("img:");
  const size = d.size ?? 1;
  const kindName = isImg ? "自定义印章" : (tget(DECOR, d.kind)?.名 || d.kind);
  const patch = (p: Partial<Decor>) => mutateWorld(w => { const x = (w.decor || []).find(y => y.id === d.id); if (x) Object.assign(x, p); });
  return (
    <>
      <CardHead title={`布景 · ${kindName}`} />
      <div class="tags"><span class="tg" style={{ background: "var(--tg-decor)" }}>{kindName}</span></div>
      <div class="kv2">
        <b>坐标</b><span class="num">{shownLon(world.meta, d.lon)}° · {d.lat}°</span>
        {(d.since != null || d.until != null) && <><b>存在</b><span class="num">{fmtPeriod(cal, tac, d)}</span></>}
      </div>
      {!isImg && canWrite() && (
        <>
          <div class="sec" style={{ marginTop: "4px" }}>种类</div>
          <div class="chips">
            {Object.keys(DECOR).map(k => (
              <button key={k} class="ch tr" aria-pressed={d.kind === k} onClick={() => patch({ kind: k })}>{DECOR[k].名}</button>
            ))}
          </div>
        </>
      )}
      {/* 卡片上的种类/大小是内联编辑（不经编辑表单），只读态连同提示一并让位 */}
      {canWrite()
        ? <>
            <div class="setrow" style={{ marginTop: "6px" }}>
              <label for="dc_size">大小</label>
              <input id="dc_size" type="range" min={0.5} max={2.5} step={0.1} value={String(size)}
                onChange={e => patch({ size: +(e.currentTarget as HTMLInputElement).value })} />
              <span class="num">×{size.toFixed(1)}</span>
            </div>
          </>
        : <div class="kv2"><b>大小</b><span class="num">×{size.toFixed(1)}</span></div>}
      <div class="in-actions">
        {canWrite() && <button class="bt danger-ghost tr" onClick={() => deleteDecorAt(d.id)}>删除布景</button>}
      </div>
    </>
  );
}

/** 水的卡：这片水是海是湖、水面多高、叫什么。两样都当场改，记在图上（meta.waters） */
function WaterCard({ q, world }: { q: WaterHit; world: World }) {
  const m = world.meta, kind = q.by === 2 ? (q.sea ? "sea" : "lake") : "auto", 名 = q.sea ? "海" : "湖";
  const put = (p: Parameters<typeof setWater>[2]): boolean => mutateWorld(w => setWater(w, q, p), { grid: "ifChanged" });
  const { form } = useLiveForm(r => { const v = r.val("wf_name"); return v !== undefined && put({ name: v.trim() }); });
  const why = q.by === 2 ? "图上指定的" : q.by === 1 ? "地形数据里记着" : q.sea ? "碰到图廓，或整幅都是水" : m.outside === "land" ? "图幅外是陆地" : "没碰到图廓";
  return (
    <>
      <CardHead title={q.name || 名} />
      <div class="tags"><span class="tg" style={chip(EDGE_STYLE.river.color)}>{名}</span></div>
      <div class="kv2">
        <b>水面</b><span class="num">{Math.round(q.level * elevUnitM(m))} m</span>
        <b>面积</b><span class="num">{Math.round(waterKm2(m, watersSig.value!, q.b))} km²</span>
        <b>依据</b><span>{why}</span>
      </div>
      {canWrite() && (
        <div {...form}>
          <div class="frow"><label for="wf_name">名字</label><input class="fld" id="wf_name" defaultValue={q.name} placeholder="写在水面上" /></div>
          <div class="sec" style={{ marginTop: "8px" }}>算作</div>
          <div class="chips" role="group" aria-label="算作海还是湖">
            {([["auto", "自动"], ["sea", "海"], ["lake", "湖"]] as const).map(([k, t]) => <button key={k} class="ch tr" aria-pressed={kind === k} onClick={() => put({ kind: k })}>{t}</button>)}
          </div>
          <div class="hint">海的水面是 0 m，湖的水面取岸上最低处。只管连在一起的这一片。</div>
        </div>
      )}
    </>
  );
}

/** 框选多对象（地点/部队/布景，对齐旧 renderMultiInfo） */
function MultiCard({ nodes, units, decors, world }: { nodes: WorldNode[]; units: Unit[]; decors: Decor[]; world: World }) {
  const y = yearSig.value;
  const what = [nodes.length ? `${nodes.length} 个地点` : "", units.length ? `${units.length} 支部队` : "", decors.length ? `${decors.length} 枚布景` : ""].filter(Boolean).join(" + ");
  const del = () => {
    const detail = [nodes.length ? `${nodes.length} 个地点及其连线与关联引用` : "",
      units.length ? `${units.length} 支部队及其全部动向` : "", decors.length ? `${decors.length} 枚布景` : ""].filter(Boolean).join("与");
    if (!confirm(`删除框选的 ${detail}？`)) return;
    const ids = nodes.map(n => n.id), uids = units.map(u => u.id), dids = decors.map(d => d.id);
    mutateWorld(w => { for (const id of ids) removeNode(w, id); for (const id of uids) removeUnit(w, id); for (const id of dids) removeDecor(w, id); });
    selSig.value = null;
  };
  return (
    <>
      <CardHead title={`框选 ${what}`} />
      <div class="rows">
        {nodes.map(n => {
          const fid = ownerAt(n, y);
          const f = fid ? world.factions.find(x => x.id === fid) : null;
          const s = tget(NODE_STYLE, n.type) || NODE_STYLE.city;
          return (
            <button key={n.id} class="row tr" onClick={() => { selSig.value = { kind: "node", id: n.id }; }}>
              <span class="dot" style={{ background: (f && f.color) || "var(--tg-neutral)" }} />
              <span class="nm">{nodeTitle(n)}</span>
              <span class="eye">{s.名}</span>
            </button>
          );
        })}
        {units.map(u => {
          const fid = unitFactionAt(u, yearSig.value), f = fid ? world.factions.find(x => x.id === fid) : null;
          const k = unitKind(u);
          return (
            <button key={u.id} class="row tr" onClick={() => { selSig.value = { kind: "unit", id: u.id }; }}>
              <span class="dot" style={{ background: (f && f.color) || "#a03030" }} />
              <span class="nm">{u.名称 || "未命名部队"}</span>
              <span class="eye">{k ? k.名 : "部队"}</span>
            </button>
          );
        })}
        {decors.map(d => {
          const isImg = typeof d.kind === "string" && d.kind.startsWith("img:");
          return (
            <button key={d.id} class="row tr" onClick={() => { selSig.value = { kind: "decor", id: d.id }; }}>
              <span class="dot" style={{ background: "var(--tg-decor)" }} />
              <span class="nm">{isImg ? "自定义印章" : (tget(DECOR, d.kind)?.名 || d.kind)}</span>
              <span class="eye">布景</span>
            </button>
          );
        })}
      </div>
      {canWrite() && <div class="hint">绘制时拖其中一个，整组一起挪；部队记成当前时刻的位置</div>}
      <div class="in-actions">
        <button class="bt ghost tr" onClick={() => { selSig.value = null; }}>清除选择</button>
        {canWrite() && <button class="bt danger-ghost tr" onClick={del}>删除全部 (Del)</button>}
      </div>
    </>
  );
}

export function InfoPanel() {
  const world = worldSig.value;
  const sel = selSig.value;
  const n = world ? selNode(world, sel) : null;
  const e = world ? selEdge(world, sel) : null;
  const f = world ? selFaction(world, sel) : null;
  const u = world ? selUnit(world, sel) : null;
  const d = world ? selDecor(world, sel) : null;
  const q = selWaterSig.value;
  const multi = world ? selMulti(world, sel) : [];
  const multiUnits = (world && sel && sel.kind === "multi" ? sel.unitIds || [] : [])
    .map(id => (world!.units || []).find(x => x.id === id)).filter((x): x is Unit => !!x);
  const multiDecors = world ? selMultiDecor(world, sel) : [];
  if (!world || (!n && !e && !f && !u && !d && !q && !multi.length && !multiUnits.length && !multiDecors.length)) return null;   // 无选中＝检查器收起（Inspector 壳控制）
  return n ? <NodeCard n={n} world={world} />
    : e ? <EdgeCard e={e} world={world} />
    : f ? <FactionCard f={f} world={world} />
    : u ? <UnitCard u={u} world={world} />
    : d ? <DecorCard d={d} world={world} />
    : q ? <WaterCard key={`${q.lon},${q.lat}`} q={q} world={world} />
    : <MultiCard nodes={multi} units={multiUnits} decors={multiDecors} world={world} />;
}
