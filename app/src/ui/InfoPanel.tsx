/* 检查器卡片：地点/事件/派系/连线/部队/框选六卡——
   标题行(✕=清选中) + 类型/归属胶囊 + kv2 读数 + 归属沿革条(当年金显) + 双链行 + 动作钮组。
   「编辑」随时开表单（inspEditSig；编辑模式恒开＝旧语义保留），表单替换卡片视图；
   数据语义与 v0.14 卡一致（对齐旧 renderInfo 系列），航点动向沿旧行内编辑（战役复原工作流）。 */
import { useRef, useState } from "preact/hooks";
import { ARM_NAME, ARR_L, ARR_W, CERTAINTY, DECOR, EDGE_STYLE, EVENT_TYPES, NODE_STYLE, NOTE_MARKS, nodeTitle, UNIT_STATUS } from "../core/constants.ts";
import { TAC_DIA_KM, TAC_DIA_TIP } from "../core/tactical.ts";
import { edgeLenKm, polylineKm } from "../core/geometry.ts";
import { calOf, fmtT, fmtWhen, fmtWhenRange } from "../core/calendar.ts";
import { fmtStrength, isModern, arcDegOf, nodeEyeM, nodeVisionKm, rangeDirect, unitAltAt, unitArm, unitEyeM, type TrackKey, unitFacingAt, unitFireDirect, unitFireKm, unitFootKm, unitInheritedAt, unitKind, unitMoraleAt, unitPos, radarKmOf, radarMOf, radarTgtMOf, unitSpeedAt, unitStateAt, unitStrengthAt, unitOrg, unitFactionAt, unitOrgAt, unitFireKmAt, unitVisionKmAt, unitRadarKmAt, unitFootKmAt, unitInheritedText } from "../core/units.ts";
import { activeAt, ownerAt, paintLayersAt } from "../core/time.ts";
import { fmtKm, inkOn, tget } from "../core/util.ts";
import { fmtDur } from "../core/march.ts";
import type { Decor, Edge, Faction, TrackPt, Unit, World, WorldNode } from "../core/types.ts";
import { detectedBy, type VisMask } from "../core/viewshed.ts";
import type { SightRes } from "../worker/routeProto.ts";
import { clearOpSel, readOnlySig, deleteDecorAt, deleteEdgeIdx, deleteFactionAt, deleteNodeAt, deleteUnitAt, inspEditSig, isTacSig, modeSig, mutateWorld, routePtsSig, routeResSig, selectOp, selDecor, selEdge, selFaction, selMulti, selMultiDecor, selNode, selSig, selUnit, setMode, showToast, noteFormWarn, tacReqSig, unitLegsSig, visMaskSig, detectSig, visFailSig, worldSig, yearSig, warnNumInput } from "../app/state.ts";
import { inFrame, mapFrame } from "../core/frame.ts";
import { geoLon, mapLon } from "../core/geo.ts";
import { deleteUnitWaypoint, removeDecor, removeNode, removeUnit, setUnitWaypointAt, shownLon, setUnitWaypointArrow, setUnitWaypointFacing, setUnitWaypointNum, setUnitWaypointStatus, setUnitWaypointText } from "../app/editops.ts";
import { NodeForm, TacErodeSelect, readTacErode } from "./NodeForm.tsx";
import { EdgeForm } from "./EdgeForm.tsx";
import { FactionForm } from "./FactionForm.tsx";
import { UnitForm } from "./UnitForm.tsx";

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
      </div>
      <div class="kv2">
        {isEv && n.year != null && <><b>发生</b><span class="num">{fmtWhen(cal, tac, n.year, true)}</span></>}
        {isBattle && typeof n.sides === "string" && n.sides ? <><b>对阵</b><span>{n.sides}</span></> : null}
        {isBattle && typeof n.result === "string" && n.result ? <><b>结果</b><span>{n.result}</span></> : null}
        <b>坐标</b><span class="num">{shownLon(world.meta, n.lon)}° · {n.lat}°</span>
        {(n.since != null || n.until != null) && <><b>存在</b><span class="num">{n.since != null ? fmtWhen(cal, tac, n.since) : "远古"} – {n.until != null ? fmtWhen(cal, tac, n.until) : "至今"}</span></>}
        {typeof n.radiusKm === "number" && n.radiusKm > 0 && <><b>范围</b><span class="num">{n.radiusKm} km</span></>}
        <NodeSightRows n={n} world={world} />
        {n.字段 && Object.entries(n.字段).map(([k, v]) => <><b>{k}</b><span>{String(v)}</span></>)}
      </div>
      {n.owners && n.owners.length > 0 && (
        <div class="hist"><div class="h">归属沿革 · 金＝当前{tac ? "时刻" : "纪年"}</div>
          {/* 「当前」只标首个命中段——与 ownerAt 同源（它也取首个）。逐段独判会在重叠 owners 上
              把两段一起标金，而地图上只认其中一个＝检查器与画布互相矛盾。 */}
          {n.owners.map((o, i) => {
            const of = o.faction ? world.factions.find(x => x.id === o.faction) : null;
            const now = i === n.owners!.findIndex(q => y >= (q.since ?? -Infinity) && y < (q.until ?? Infinity));
            const so = o.since == null ? "远古" : fmtWhen(cal, tac, o.since);
            const uo = (o.until == null || (!tac && o.until >= 9999)) ? "至今" : fmtWhen(cal, tac, o.until);
            return (
              <div key={i} class={"seg3" + (now ? " now" : "")}>
                <i style={{ background: (of && of.color) || "var(--tg-neutral)" }} />
                <span class="nm">{of ? (of.名称 || of.id) : "中立/自由"}</span>
                <span class="yr">{so} – {uo}</span>
              </div>
            );
          })}
        </div>
      )}
      {isBattle && (n.ops || []).length > 0 && (
        <div class="hist"><div class="h">作战线 · 点击＝选中开悬浮框</div>
          {n.ops!.map((op, i) => (
            <button key={i} class="seg3 tr" onClick={() => selectOp(n.id, i)}>
              <i style={{ background: (op.side && (world.factions.find(x => x.id === op.side)?.color)) || "#c0453a" }} />
              <span class="nm">{op.kind === "defense" ? "🛡" : "⚔"} {op.troop || op.label || `作战线 ${i + 1}`}</span>
              {(op.since != null || op.until != null) &&
                <span class="yr">{fmtWhenRange(cal, tac, op.since, op.until)}</span>}
            </button>
          ))}
        </div>
      )}
      {typeof n.note === "string" && n.note && <div class="sub" style={{ lineHeight: 1.7 }}>{n.note}</div>}
      <LinkRow target={n.link} />
      <div class="in-actions">
        {isEv && n.year != null && y !== n.year && (
          <button class="bt gold tr" onClick={() => { yearSig.value = n.year as number; }}>⇢ 跳到{tac ? "当日" : "当年"} {fmtWhen(cal, tac, n.year)}</button>
        )}
        {isEv && n.tacmap && canWrite() && (
          <button class="bt tr" title="打开这场战役的战术图（当前图自动保存）" onClick={() => { tacReqSig.value = { type: "open", evId: n.id }; }}>⚔ 打开战术图 {n.tacmap.name ? `· ${n.tacmap.name}` : ""}</button>
        )}
        {isBattle && !n.tacmap && !tac && canWrite() && (
          <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
            <button class="bt tr" title="以此事件为中心生成小范围战场图（地形/地点/派系按当年快照继承）" onClick={() => {
              tacReqSig.value = { type: "gen", evId: n.id, dia: Math.max(1, +(diaRef.current?.value ?? "") || 60), erode: readTacErode(erodeRef.current) };
            }}>⚔ 生成战术图</button>
            <input ref={diaRef} class="fld" type="number" min={TAC_DIA_KM[0]} max={TAC_DIA_KM[1]} step={10} defaultValue="60" style={{ width: "6em" }} title={TAC_DIA_TIP} aria-label="战场直径 km" />
            <span class="sub">km</span>
            <TacErodeSelect meta={world.meta} sref={erodeRef} />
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

function FactionCard({ f, world }: { f: Faction; world: World }) {
  const y = yearSig.value;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  if (editingNow()) {
    return <><CardHead title={`编辑 · ${f.名称 || f.id}`} /><FactionForm key={f.id} f={f} /></>;
  }
  const byId = (id: string) => world.nodes.find(n => n.id === id);
  const ns = (f.territory
    ? f.territory.map(byId).filter((n): n is WorldNode => !!n)
    : world.nodes.filter(n => n.type !== "event" && ownerAt(n, y) === f.id)
  ).filter(n => activeAt(n, y));
  const nb = paintLayersAt(f, y).length;
  const del = () => deleteFactionAt(f.id);
  return (
    <>
      <CardHead title={f.名称 || f.id} />
      <div class="tags">
        <span class="tg" style={chip(f.color)}>{f.阵营 || "派系"}</span>
      </div>
      <div class="kv2">
        <b>存续</b><span class="num">{f.since != null ? fmtWhen(cal, tac, f.since, true) : "远古"} – {f.until == null || (!tac && f.until >= 9999) ? "至今" : fmtWhen(cal, tac, f.until, true)}</span>
        <b>据点({fmtWhen(cal, tac, y)})</b><span>{ns.length ? ns.map(n => n.名称 || n.id).join("、") : "—"}</span>
      </div>
      {nb > 0
        ? <div class="hint">涂绘疆域 {nb} 层生效（绘 → 域 可改）</div>
        : (f.territory
          ? <div class="hint">范围为显式指定(territory)——地下网络/影响范围(虚线)，非领土</div>
          : <div class="hint">范围为据点凸包近似；可在 绘 → 域 用笔刷涂出精确疆域</div>)}
      {typeof f.note === "string" && f.note && <div class="sub" style={{ lineHeight: 1.7 }}>{f.note}</div>}
      <LinkRow target={f.link} />
      <div class="in-actions">
        {canWrite() && <button class="bt tr" onClick={() => { inspEditSig.value = true; }}>编辑派系</button>}
        {canWrite() && <button class="bt danger-ghost tr" onClick={del}>删除派系</button>}
      </div>
    </>
  );
}

function EdgeCard({ e, idx, world }: { e: Edge; idx: number; world: World }) {
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const st = tget(EDGE_STYLE, e.type) || { color: "#888", w: 2, 名: e.type };
  const a = world.nodes.find(n => n.id === e.from), b = world.nodes.find(n => n.id === e.to);
  const free = Array.isArray(e.pts) && e.pts.length >= 2;   // 自由画河：无两端、沿 pts 量长
  const own = e.type === "rail" && e.faction ? world.factions.find(f => f.id === e.faction) : undefined;
  const len = free ? polylineKm(world.meta, e.pts!) : (a && b ? edgeLenKm(world.meta, a, b, e.type, (e.from || "") + (e.to || "")) : 0);
  if (editingNow()) {
    return <><CardHead title={`编辑 · ${e.名称 || st.名}`} /><EdgeForm key={`${e.from}|${e.to}|${e.type}|${idx}`} e={e} idx={idx} /></>;
  }
  const del = () => deleteEdgeIdx(idx);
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
        {(e.since != null || e.until != null) && <><b>存在</b><span class="num">{e.since != null ? fmtWhen(cal, tac, e.since) : "远古"} – {e.until != null ? fmtWhen(cal, tac, e.until) : "至今"}</span></>}
        {e.type === "river" && typeof e.widthM === "number" && e.widthM > 0 && <><b>水面宽</b><span class="num">约 {e.widthM} m</span></>}
        {e.字段 && Object.entries(e.字段).map(([k, v]) => <><b>{k}</b><span>{String(v) || "—"}</span></>)}
      </div>
      {typeof e.note === "string" && e.note && <div class="sub" style={{ lineHeight: 1.7 }}>{e.note}</div>}
      <div class="in-actions">
        {canWrite() && <button class="bt tr" onClick={() => { inspEditSig.value = true; }}>编辑连线</button>}
        {canWrite() && <button class="bt danger-ghost tr" onClick={del}>删除连线</button>}
      </div>
    </>
  );
}



/** 动向里「更多」一行的五个数值格：键、名、填 0 时的说法 */
const MORE_NUM = [["frontKm", "正面", "收起阵形"], ["depthKm", "纵深", "纵深按正面算"], ["range", "火力", "没有火力"], ["vision", "视野", "没有视野"], ["radar", "雷达", "没有雷达"]] as const;
/** 阵营下拉里「无所属」的选项值（派系 id 不会是它；空值留给「沿用」） */
const NO_FAC = "::none";
/** 航点动向（沿旧行内编辑语义：坐标数字栏/状态选择/删航点；editable=编辑态） */
function TrackList({ u, editable }: { u: Unit; editable: boolean }) {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const legs = unitLegsSig.value.get(u.id) || [];
  const track = u.track || [];
  const inh = (i: number, key: TrackKey) => unitInheritedAt(u, i, key);
  const air = unitArm(u) === "air";
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());   // 展开着「更多」的航点，按时刻记（删掉前面的航点不串行）
  const toggle = (t: number): void => { const n = new Set(open); if (!n.delete(t)) n.add(t); setOpen(n); };
  const facName = (id: string): string => { const f = world.factions.find(x => x.id === id); return f ? f.名称 || f.id : id; };
  /** 这个航点上声明了哪些「自此起」的改动（上级、阵营、阵形、各圈半径）；没有＝空串 */
  const declText = (q: TrackPt): string => {
    const out: string[] = [];
    if (typeof q.org === "string") out.push(q.org ? `上级 ${q.org}` : "脱离上级");
    if (typeof q.faction === "string") out.push(q.faction ? `阵营 ${facName(q.faction)}` : "无所属");
    for (const [k, 名, none] of MORE_NUM) { const v = q[k]; if (typeof v === "number" && v >= 0) out.push(v > 0 ? `${名} ${v} km` : none); }
    return out.join(" · ");
  };
  const noFire = !!(unitKind(u) || {} as { noFire?: boolean }).noFire, modern = isModern(world.meta);
  /** 「更多」里数值格的提交：打不进数或负数＝报一声、回到沿用、框里不留字；这一格本来就没声明过就不动存档（免得白占一步撤销）。
      空格子里敲坏字符浏览器不发 change，离焦时补这一下 */
  const moreNum = (el: HTMLInputElement, i: number, key: TrackKey, 名: string): void => {
    const bad = !!el.validity?.badInput || parseFloat(el.value) < 0;
    warnNumInput(el, 名, "该航点已回到沿用", true);
    if (!bad || track[i][key] != null) mutateWorld(w => { setUnitWaypointNum(w, u.id, i, key, el.value); });
    if (bad) el.value = "";
  };
  /* 战场尺度的逐航点控件（坐标微调/状态/朝向/逐航点存量）只在战术图出——战略图的部队是基础摆件，
     动向只保留「看得见的年份+位置」与删除（误记一笔总得能清掉，改写则直接再拖一次）。 */
  const full = editable && tac;
  return (
    <>
      <div class="sec" style={{ marginTop: "4px" }}>动向<span class="cnt">{track.length} 航点</span></div>
      {track.length === 0 && <div class="sub">（尚无航点——拖动部队即记录{tac ? "当日" : "当年"}位置）</div>}
      {track.map((q, i) => {
        const L = legs.find(g => g.i === i);
        const setPt = (lon: number, lat: number) => {   // 行内编辑按行下标（同刻两行时按时刻会改到首行）
          if (!inFrame(mapFrame(world.meta), lon, lat)) noteFormWarn("航点坐标在图幅外　已移到图廓边上");   // setUnitWaypointAt 会钳进图幅
          mutateWorld(w => { setUnitWaypointAt(w, u.id, i, lon, lat); });
        };
        return (
          <div key={i} class="kv">
            {/* .time＝这一条 .link 确实把时间轴拨到该时刻,是金的正当用处（其余 .link 已退回墨色） */}
            <button type="button" class="link time" onClick={() => { yearSig.value = q.t; }}>{fmtWhen(cal, tac, q.t)}</button>
            {full ? <>{" "}
              <input class="fld" type="number" step={0.0001} title="经度°" key={i + ":lon" + q.lon}
                style={{ width: "5.4em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                defaultValue={String(shownLon(world.meta, q.lon))}
                onChange={e => { const v = parseFloat((e.currentTarget as HTMLInputElement).value); if (isFinite(v)) setPt(mapLon(world.meta, v), q.lat); }} />{" "}
              <input class="fld" type="number" step={0.0001} title="纬度°" key={i + ":lat" + q.lat}
                style={{ width: "5.4em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                defaultValue={String(q.lat)}
                onChange={e => { const v = parseFloat((e.currentTarget as HTMLInputElement).value); if (isFinite(v)) setPt(q.lon, v); }} />
            </> : <> · {shownLon(world.meta, q.lon)}°, {q.lat}°</>}
            {full ? <>{" "}
              <select class="fld" title="自该航点起的状态（到下一航点为止）；自动＝在走就算行进" key={i + ":st" + (q.st || "")}
                style={{ width: "4.4em", display: "inline-block", padding: "1px 2px", margin: 0 }}
                onChange={e => { const v = (e.currentTarget as HTMLSelectElement).value; mutateWorld(w => { setUnitWaypointStatus(w, u.id, i, v); }); }}>
                <option value="" selected={!q.st}>自动</option>
                {/* 旧档的状态（对峙）只在当前就是它时列出：不列＝什么都不改就换掉的那一行会被存成别的 */}
                {Object.entries(UNIT_STATUS).filter(([k, d]) => !d.old || q.st === k).map(([k, d]) => <option key={k} value={k} selected={q.st === k}>{d.名}{d.old ? "（旧）" : ""}</option>)}
                {q.st && !tget(UNIT_STATUS, q.st) && <option value={q.st} selected>{q.st}（未知）</option>}
              </select>
            </> : (() => { const sd = tget(UNIT_STATUS, q.st);
              return sd ? <> <span class="tg" style={{ ...chip(sd.color), padding: "1px 6px" }}>{sd.名}</span></> : null; })()}
            {/* 朝向：图上的朝向箭头照它画（留空＝行进方向） */}
            {full
              ? <>{" "}
                <input class="fld" type="number" min={0} max={359} step={1} title="朝向°（0=正北顺时针；留空＝行进方向）" key={i + ":fc" + (q.facing ?? "")}
                  style={{ width: "3.8em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                  placeholder="向°" defaultValue={q.facing != null ? String(q.facing) : ""}
                  onChange={e => { const v = (e.currentTarget as HTMLInputElement).value; mutateWorld(w => { setUnitWaypointFacing(w, u.id, i, v); }); }} />
              </>
              : (q.facing != null ? <> · 朝向 {+(+q.facing).toFixed(0)}°</> : null)}
            {L && <span class="sub" style={L.ok ? undefined : { color: "var(--q-zhu)" }}> {Math.round(L.km)}km{L.route ? "" : "(直线)"}/{fmtDur(L.days, cal.hpd)}·需{fmtDur(L.need, cal.hpd)}{L.ok ? "" : " ⚠"}</span>}
            {editable && <button type="button" class="link" style={{ color: "var(--q-zhu)" }} title="删此航点" onClick={() => { mutateWorld(w => { deleteUnitWaypoint(w, u.id, i); }); }}> ✕</button>}
            {/* 逐航点存量：兵力/速度/士气自该航点起生效。⚠ 留空＝「没变」而非回默认，故占位符显示的是
                「此刻实际生效的值」——沿用上一次声明或部队级基线，所见即留空后的结果。另起一行是因为
                主行已排到删钮，六个控件挤一行会把日期与腿账压没。 */}
            {full && <div class="sub" style={{ paddingLeft: "2px", marginTop: "2px" }}>
              {([["strength", "兵力", "人", inh(i, "strength")], ["speed", "速度", "km/日", inh(i, "speed")],
                 ["morale", "士气", "0–100", inh(i, "morale")], ...(air ? [["altM", "高度", "海拔 m", inh(i, "altM")]] as const : [])] as const).map(([key, 名, unit, cur]) => (
                <span key={key} style={{ marginRight: "6px", whiteSpace: "nowrap" }}>{名}{" "}
                  <input class="fld" type="number" min={0} step="any" title={`${名}（${unit}）：自该航点起生效；留空＝沿用 ${cur ?? "—"}`}
                    key={i + ":" + key + (q[key] ?? "")}
                    style={{ width: "4.6em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                    placeholder={cur != null ? String(cur) : "—"} defaultValue={q[key] != null ? String(q[key]) : ""}
                    onChange={e => {
                      const el = e.currentTarget as HTMLInputElement, v = el.value;
                      /* 静默变形要报回执（同 UnitForm 之规）：type=number 打不进合法值时 .value 恒为空串，
                         而空＝删键＝这一航点悄悄回到「沿用上一次声明」，全程无声。 */
                      if (el.validity?.badInput) noteFormWarn(`${名}不是数值　该航点已回到沿用`);
                      const lessThanOne = key === "strength" && parseFloat(v) > 0 && Math.round(parseFloat(v)) < 1;   // 凑不满一人：存不下，当没填
                      if (lessThanOne) { noteFormWarn("兵力不足一人　该航点已回到沿用"); el.value = ""; }
                      if (!lessThanOne || q[key] != null) mutateWorld(w => { setUnitWaypointNum(w, u.id, i, key, v); });   // 本来就没声明过的不动存档，免得白占一步撤销
                    }} />
                </span>
              ))}
              {/* 朝向箭头的长短与粗细（倍数）：同朝向，只管这一段，留空＝1 倍 */}
              {([["arrL", "箭头长", ARR_L], ["arrW", "粗", ARR_W]] as const).map(([key, 名, [lo, hi]]) => (
                <span key={key} style={{ marginRight: "6px", whiteSpace: "nowrap" }}>{名}{" "}
                  <input class="fld" type="number" min={lo} max={hi} step={0.1} title={`朝向箭头的${名 === "粗" ? "粗细" : "长短"}（倍数 ${lo}–${hi}）：只管这一段；留空＝1 倍。图上拖箭头尖也能改长短`}
                    key={i + ":" + key + (q[key] ?? "")}
                    style={{ width: "3.6em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                    placeholder="1" defaultValue={q[key] != null ? String(q[key]) : ""}
                    onChange={e => { const v = (e.currentTarget as HTMLInputElement).value; mutateWorld(w => { setUnitWaypointArrow(w, u.id, i, key, v); }); }} />
                </span>
              ))}
            </div>}
            {(() => { const d = tac ? declText(q) : ""; return d && !(full && open.has(q.t)) ? <div class="sub" style={{ paddingLeft: "2px" }}>自此：{d}</div> : null; })()}
            {/* 上级、阵营、阵形与各圈半径也是存量：留空＝沿用；数值填 0、上级填「无」、阵营选「无所属」＝明写成没有 */}
            {full && <div class="sub" style={{ paddingLeft: "2px", marginTop: "2px" }}>
              <button type="button" class="link" aria-expanded={open.has(q.t)} title="自该航点起改上级、阵营、阵形与各圈半径（换隶属、倒戈、展开收拢、失去火力或雷达）"
                onClick={() => toggle(q.t)}>{open.has(q.t) ? "▾ 更多" : "▸ 更多"}</button>
              {open.has(q.t) && <>{" "}
                <span style={{ marginRight: "6px", whiteSpace: "nowrap" }}>上级{" "}
                  <input class="fld" type="text" aria-label="上级" title={`上级：自该航点起改隶；留空＝沿用 ${unitInheritedText(u, i, "org") || "—"}，填「无」＝脱离上级`}
                    key={i + ":org" + (q.org ?? "~")} style={{ width: "6.5em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                    placeholder={unitInheritedText(u, i, "org") || "—"} defaultValue={q.org == null ? "" : q.org || "无"}
                    onChange={e => { const v = (e.currentTarget as HTMLInputElement).value.trim(); mutateWorld(w => { setUnitWaypointText(w, u.id, i, "org", v === "" ? null : v === "无" ? "" : v); }); }} />
                </span>
                <span style={{ marginRight: "6px", whiteSpace: "nowrap" }}>阵营{" "}
                  <select class="fld" aria-label="阵营" title="阵营：自该航点起改属" key={i + ":fac" + (q.faction ?? "~")}
                    style={{ width: "7em", display: "inline-block", padding: "1px 2px", margin: 0 }}
                    onChange={e => { const v = (e.currentTarget as HTMLSelectElement).value; mutateWorld(w => { setUnitWaypointText(w, u.id, i, "faction", v === "" ? null : v === NO_FAC ? "" : v); }); }}>
                    <option value="" selected={q.faction == null}>沿用（{facName(unitInheritedText(u, i, "faction")) || "无所属"}）</option>
                    <option value={NO_FAC} selected={q.faction === ""}>无所属</option>
                    {world.factions.map(x => <option key={x.id} value={x.id} selected={q.faction === x.id}>{x.名称 || x.id}</option>)}
                    {q.faction && !world.factions.some(x => x.id === q.faction) && <option value={q.faction} selected>{q.faction}（未知）</option>}
                  </select>
                </span>
                {MORE_NUM.filter(([k]) => (k !== "range" || !noFire) && (k !== "radar" || modern)).map(([key, 名, none]) => { const cur = inh(i, key); return (
                  <span key={key} style={{ marginRight: "6px", whiteSpace: "nowrap" }}>{名}{" "}
                    <input class="fld" type="number" min={0} step="any" aria-label={`${名} km`} title={`${名}（km）：自该航点起生效；留空＝沿用 ${cur ?? "—"}，填 0＝${none}`}
                      key={i + ":" + key + (q[key] ?? "")}
                      style={{ width: "4.6em", display: "inline-block", padding: "1px 3px", margin: 0 }}
                      placeholder={cur != null ? String(cur) : "—"} defaultValue={q[key] != null ? String(q[key]) : ""}
                      onChange={e => moreNum(e.currentTarget as HTMLInputElement, i, key, 名)}
                      onBlur={e => { const el = e.currentTarget as HTMLInputElement; if (el.validity?.badInput) moreNum(el, i, key, 名); }} />
                  </span>
                ); })}
              </>}
            </div>}
          </div>
        );
      })}
    </>
  );
}

function UnitCard({ u, world }: { u: Unit; world: World }) {
  const T = yearSig.value;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const k = unitKind(u);
  const fid = unitFactionAt(u, T), f = fid ? world.factions.find(x => x.id === fid) : null;
  const p = unitPos(u, T);
  const legs = unitLegsSig.value.get(u.id) || [];
  const bad = legs.filter(L => !L.ok);
  const strength = fmtStrength(unitStrengthAt(u, T));
  const morale = unitMoraleAt(u, T);
  if (editingNow()) {
    return <><CardHead title={`编辑 · ${u.名称 || "未命名部队"}`} /><UnitForm key={u.id} u={u} /><TrackList key={u.id} u={u} editable={true} /></>;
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
        {strength && <><b>兵力</b><span class="num">{strength}</span></>}
        {morale != null && <><b>士气</b><span class="num">{morale} / 100</span></>}
        <b>速度</b><span class="num">{unitSpeedAt(u, T)} km/日 · {tget(ARM_NAME, unitArm(u)) || "陆行"}</span>
        <b>当前({fmtWhen(cal, tac, T)})</b><span class="num">{p ? `${geoLon(world.meta, p.lon).toFixed(3)}° · ${p.lat.toFixed(3)}°` : "未入场 / 已离场"}</span>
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
      {bad.length > 0 && <div class="err">⚠ {bad.length} 段行程超出速度上限——拉长间隔天数、绕开险地或调整速度（超速段在图上标红）</div>}
      <TrackList key={u.id} u={u} editable={false} />
      {typeof u.note === "string" && u.note && <div class="sub" style={{ lineHeight: 1.7 }}>{u.note}</div>}
      {tac && <div class="hint">切到「军」工具（4）后，图上拖<b>右手柄</b>调火力圈、<b>左手柄</b>调视野圈（一次拖动＝一步撤销）。视野圈与雷达只填<b>视线可达</b>的格，火力圈直射按视线、曲射按<b>射角弹道</b>裁，圈线是名义半径；看得见不等于打得到，各圈按自己的半径判</div>}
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
        {(d.since != null || d.until != null) && <><b>存在</b><span class="num">{d.since != null ? fmtWhen(cal, tac, d.since) : "远古"} – {d.until != null ? fmtWhen(cal, tac, d.until) : "至今"}</span></>}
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
            <div class="hint">图上按住可拖移 · <kbd>Delete</kbd> 删除 · 与生态笔刷落下的印章完全一致</div>
          </>
        : <div class="kv2"><b>大小</b><span class="num">×{size.toFixed(1)}</span></div>}
      <div class="in-actions">
        {canWrite() && <button class="bt danger-ghost tr" onClick={() => deleteDecorAt(d.id)}>删除布景</button>}
      </div>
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
      <div class="hint">点名称查看单个对象 · <kbd>Delete</kbd> 批量删除 · 按住框选成员可整体拖移（部队＝改写当前时刻航点）</div>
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
  const multi = world ? selMulti(world, sel) : [];
  const multiUnits = (world && sel && sel.kind === "multi" ? sel.unitIds || [] : [])
    .map(id => (world!.units || []).find(x => x.id === id)).filter((x): x is Unit => !!x);
  const multiDecors = world ? selMultiDecor(world, sel) : [];
  if (!world || (!n && !e && !f && !u && !d && !multi.length && !multiUnits.length && !multiDecors.length)) return null;   // 无选中＝检查器收起（Inspector 壳控制）
  return n ? <NodeCard n={n} world={world} />
    : e ? <EdgeCard e={e} idx={(sel as { idx: number }).idx} world={world} />
    : f ? <FactionCard f={f} world={world} />
    : u ? <UnitCard u={u} world={world} />
    : d ? <DecorCard d={d} world={world} />
    : <MultiCard nodes={multi} units={multiUnits} decors={multiDecors} world={world} />;
}
