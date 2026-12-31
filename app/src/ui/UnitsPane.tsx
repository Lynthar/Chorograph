/* 军面 · 部队列表：列全部部队——兵种徽章（派系色）+ 名称 + 兵力·速度；
   点击＝选中（检查器出卡）并飞到当前时刻位置。「＋ 新增部队」＝先入列表（未入场，track 空），
   在检查器改名设属性，再按住列表项拖到地图放置（HTML5 DnD→画布 drop 落首航点）；画布点击恒为选择。
   战略图（2026-07-31 起可摆基础部队）走同一套流程，只是时刻粒度为年/月、属性只到基础五项。
   图上的超速红线、强行军黄线与检查器卡的行程账只给选中的那支（orchestrate 的编排 effect 随改随算）；「核对行军」点了才把全图逐支算一遍
   （shell/marchcheck），问题列在部队列表上方，有问题的部队副行挂 ⚠。两样都只在战术图。
   战术图另有「线」一节：防线、轨迹、补给线与开火线是独立的线（world.ops），在这里直接画；战略图的作战线挂在战役事件点上、在事件点表单里画。 */
import { calOf, fmtWhenRange } from "../core/calendar.ts";
import { OP_KIND } from "../core/constants.ts";
import { marchStamped, unitForce, unitKind, unitMoraleAt, unitPos, unitSpeed, unitSpeedAt, unitFactionAt } from "../core/units.ts";
import { addUnitUnplaced } from "../app/editops.ts";
import { editVerSig, flyReqSig, isTacSig, marchCheckSig, marchReqSig, modeSig, mutateWorld, opDrawSig, opSelSig, selSig, selectOp, setMode, showToast, startOpDraw, worldSig, yearSig } from "../app/state.ts";
import { activeAt } from "../core/time.ts";
import { inkOn } from "../core/util.ts";
import { RIVER_FREE, type MarchIssue } from "../core/march.ts";
import { FORCED_BAR, hasFault, issueCount } from "./marchread.ts";
import type { Op, Unit } from "../core/types.ts";

/** 战术图的线：画线按钮 + 已有的线（点一下选中，编辑在地图上的悬浮框） */
function FreeLines() {
  const world = worldSig.value!;
  const T = yearSig.value;
  const draw = opDrawSig.value, sel = opSelSig.value;
  const ops = world.ops || [];
  const arm = (kind: Op["kind"]) => { if (modeSig.peek() !== "edit") setMode("edit"); startOpDraw(null, kind); };
  const nameOf = (op: Op, i: number): string => op.troop || op.label || `${OP_KIND[op.kind].名} ${i + 1}`;
  return (
    <>
      <div class="sec">线<span class="cnt">{ops.length}</span></div>
      <div class="seg">
        <button type="button" class="tbtn" title="画一道防线：按住拖一笔，齿在画线方向左侧（画完可翻转）" onClick={() => arm("defense")}>{OP_KIND.defense.icon} {OP_KIND.defense.名}</button>
        <button type="button" class="tbtn" title="画一条轨迹（细虚线）：部队走过或要走的路，按住拖一笔" onClick={() => arm("trail")}>{OP_KIND.trail.icon} {OP_KIND.trail.名}</button>
        <button type="button" class="tbtn" title="画一条补给线（细点划线，沿线小箭头＝补给流向）：从后方往部队按住拖一笔；只是标注，不判通断" onClick={() => arm("supply")}>{OP_KIND.supply.icon} {OP_KIND.supply.名}</button>
        <button type="button" class="tbtn" title="画一条开火线：从射手往目标按住拖一笔，成一条直线。播放时弹药飞过去炸开，停着时是一条线；不判命中" onClick={() => arm("fire")}>{OP_KIND.fire.icon} {OP_KIND.fire.名}</button>
      </div>
      {draw && draw.evId == null && (
        <div class="hint">画{OP_KIND[draw.kind].名}中——在地图上<b>按住拖一笔</b>{draw.kind === "supply" ? "（从后方画向部队）" : draw.kind === "fire" ? "（从射手画向目标）" : ""}，松手成线；Esc / 右键取消。</div>
      )}
      {ops.length > 0 && (
        <div class="rows">
          {ops.map((op, i) => (
            <button key={i} type="button" class={"unit tr" + (op.id === sel ? " sel" : "")} style={activeAt(op, T) ? undefined : { opacity: .55 }}
              title={activeAt(op, T) ? "点一下选中，在地图上的悬浮框里编辑" : "这一刻不在显示时段里（选中后照样能改）"}
              onClick={() => selectOp(op.id!)}>
              <span class="un"><b>{OP_KIND[op.kind].icon} {nameOf(op, i)}</b></span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** 选中一支部队并飞到它在 T 那一刻的位置（未入场只选中） */
function goUnit(u: Unit, T: number): void {
  selSig.value = { kind: "unit", id: u.id };
  const p = unitPos(worldSig.peek()?.meta, u, T);
  if (p) flyReqSig.value = { lon: p.lon, lat: p.lat };
}

const unitName = (u: Unit): string => u.名称 || "未命名部队";

/** 核对行军：按钮、进度与结果；点一条＝选中那支、时间拨到动身那一刻、飞过去。issues 与 byId 由列表算好（已去掉删掉的部队） */
function MarchCheckBox({ issues, byId }: { issues: MarchIssue[]; byId: Map<string, Unit> }) {
  const chk = marchCheckSig.value;
  const cal = calOf((worldSig.value!.meta || {}).calendar);
  const stale = !!chk && !chk.run && chk.ver !== editVerSig.value;
  const failed = chk && !chk.run ? chk.failed : [];
  const n = chk ? chk.total - failed.length : 0;
  /* 水行与飞行没有缺省速度：没填的只核得了路线 */
  const bare = [...byId.values()].filter(u => u.track.length > 1 && unitSpeed(u) == null && !u.track.some(q => (q.speed as number) > 0));
  return (
    <>
      <div class="seg">
        <button type="button" class="tbtn" disabled={!!chk && chk.run} onClick={() => { marchReqSig.value = true; }}
          title={`把全图每支部队的每段行程算一遍账：超速、${marchStamped(worldSig.value!.meta) ? "强行军、" : ""}两个航点同一时刻、走不通、图上直线穿过走不了的地形。按当前时刻的道路与地形算，拨时间不重算`}>
          🧾 {chk && chk.run ? `核对中 ${chk.done} / ${chk.total}` : stale ? "重新核对" : "核对行军"}</button>
      </div>
      {chk && !chk.run && <>
        {stale && <div class="hint">图改过了，下面的结果可能已过期</div>}
        {failed.length > 0 && <div class="err">有 {failed.length} 支没算出来：{failed.map(id => { const u = byId.get(id); return u ? unitName(u) : id; }).join("、")}</div>}
        {bare.length > 0 && <div class="hint">{bare.length} 支没填速度，只核了路线，没核时间：{bare.slice(0, 6).map(unitName).join("、")}{bare.length > 6 && " 等"}</div>}
        {!issues.length && (chk.legs > 0
          ? <div class="hint">{n} 支部队、{chk.legs} 段行程都对得上（{RIVER_FREE}）</div>
          : !failed.length && <div class="hint">没有行程可核对：还没有哪支部队有两个以上航点</div>)}
        {issues.length > 0 && (
          <details class="fgroup" open>
            <summary>{issueCount(issues)}<span class="cnt" title={`核对了 ${n} 支部队、${chk.legs} 段行程`}>{n}支 {chk.legs}段</span></summary>
            <div class="rows mc-list">
              {issues.map(q => {
                const u = byId.get(q.uid)!;
                return (
                  <button key={q.uid + ":" + q.i} type="button" class="unit tr" title="选中这支部队，时间拨到这段行程的起点"
                    onClick={() => { yearSig.value = q.t0; goUnit(u, q.t0); }}>
                    <span class="un"><b>{unitName(u)}</b><span>{fmtWhenRange(cal, true, q.t0, q.t1)}</span>
                      {q.faults.map(x => x.kind === "forced" ? <span key={x.kind} style={FORCED_BAR}>{x.text}</span> : <span key={x.kind} class="bad">{x.text}</span>)}</span>
                  </button>
                );
              })}
            </div>
          </details>
        )}
      </>}
    </>
  );
}

export function UnitsPane() {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const sel = selSig.value;
  const T = yearSig.value;
  const units = world.units || [];
  const chk = marchCheckSig.value;
  const byId = new Map(units.map(u => [u.id, u]));
  const issues = chk && !chk.run ? chk.issues.filter(q => byId.has(q.uid)) : [];
  const badLegs = new Map<string, number>();
  for (const q of issues) if (hasFault(q)) badLegs.set(q.uid, (badLegs.get(q.uid) || 0) + 1);
  return (
    <>
      <div class="sec">部队<span class="cnt">{units.length}</span>
        <button type="button" class="mini tr" title="新增未入场部队：先在检查器改名/设属性，再按住列表项拖到地图上放置"
          onClick={() => {
            let uid: string | null = null;
            mutateWorld(w => { uid = addUnitUnplaced(w, `未命名部队 ${(w.units || []).length + 1}`).id; });
            if (uid) selSig.value = { kind: "unit", id: uid };
            showToast("已新增未入场部队——按住列表项拖到地图放置", { undo: true });
          }}>＋ 新增部队</button></div>
      {units.length === 0 && (
        <div class="empty"><span class="ph">军</span><b>还没有部队</b>
          <p>点「＋ 新增部队」，再把列表里那一行拖到地图上。</p></div>
      )}
      {tac && units.length > 0 && <MarchCheckBox issues={issues} byId={byId} />}
      {units.length > 0 && (
        <div class="rows">
          {units.map(u => {
            const k = unitKind(u);
            const fid = unitFactionAt(u, T), f = fid ? world.factions.find(x => x.id === fid) : null;
            const isSel = !!(sel && sel.kind === "unit" && sel.id === u.id);
            const { men, gear } = unitForce(u, T);
            const morale = unitMoraleAt(u, T);
            const unplaced = !(u.track || []).length;
            const bad = badLegs.get(u.id);
            const own = (typeof u.color === "string" && u.color) || (f && f.color);   // 部队自己的颜色，没有就用派系色
            return (
              <button key={u.id} class={"unit tr" + (isSel ? " sel" : "")} draggable={unplaced}
                title={unplaced ? "按住拖到地图上＝放置（落当前时刻首航点）" : undefined}
                onDragStart={e => {
                  if (!unplaced || !e.dataTransfer) return;
                  e.dataTransfer.setData("text/unit-id", u.id);
                  e.dataTransfer.effectAllowed = "copy";
                  selSig.value = { kind: "unit", id: u.id };
                }}
                onClick={() => goUnit(u, T)}>
                <span class="bs" style={own ? { background: own, color: inkOn(own) } : { background: "var(--tg-kind)" }}>{k ? k.glyph : "旅"}</span>
                <span class="un"><b>{unitName(u)}</b>
                  <span>{men && men + " · "}{gear && gear + " · "}{morale != null ? `士气 ${morale} · ` : ""}{unitSpeedAt(u, T) ?? "没填速度"}{unitSpeedAt(u, T) != null && " km/日"}{unplaced ? " · 未入场·拖入地图放置" : ` · ${u.track.length} 航点`}{bad ? <i class="bad" title={`${bad} 段行程有问题，见上面的核对结果`}> ⚠</i> : null}</span></span>
              </button>
            );
          })}
        </div>
      )}
      {tac && <FreeLines />}
      <div class="hint">{tac
        ? "拨到某一刻，拖图上的部队＝记下它那时的位置。起火、沉没、阵亡这些留在地上的事在「绘 → 标注」里标；交战、溃退这些状态在部队的「动向」里设"
        : "拨到某一年，拖图上的部队＝记下它那年的位置。核对行军与轨迹、补给线、开火线在战术图上；攻势线与防线在战役事件点的表单里画"}</div>
    </>
  );
}
