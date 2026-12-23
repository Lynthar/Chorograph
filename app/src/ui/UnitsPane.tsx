/* 军面 · 部队列表：列全部部队——兵种徽章（派系色）+ 名称 + 兵力·速度；
   点击＝选中（检查器出卡）并飞到当前时刻位置。「＋ 新增部队」＝先入列表（未入场，track 空），
   在检查器改名设属性，再按住列表项拖到地图放置（HTML5 DnD→画布 drop 落首航点）；画布点击恒为选择。
   战略图（2026-07-31 起可摆基础部队）走同一套流程，只是时刻粒度为年/月、属性只到基础五项。
   ⚠超速标记只给选中的部队（图上的全程路线与检查器卡）（可达性预算只算选中部队且只在战术图算，见 orchestrate 的编排 effect）。
   战术图另有「线」一节：防线、轨迹与补给线是独立的线（world.ops），在这里直接画；战略图的作战线挂在战役事件点上、在事件点表单里画。 */
import { fmtStrength, unitKind, unitMoraleAt, unitPos, unitSpeedAt, unitStrengthAt, unitFactionAt } from "../core/units.ts";
import { addUnitUnplaced } from "../app/editops.ts";
import { flyReqSig, isTacSig, modeSig, mutateWorld, opDrawSig, opSelSig, selSig, selectOp, setMode, showToast, startOpDraw, worldSig, yearSig } from "../app/state.ts";
import { activeAt } from "../core/time.ts";
import type { Op } from "../core/types.ts";

/** 线的记号与名字（列表、画线提示与按钮同读；攻势线只出现在旧战术图里） */
const LINE: Record<Op["kind"], { icon: string; name: string }> = { attack: { icon: "⚔", name: "攻势线" }, defense: { icon: "🛡", name: "防线" }, trail: { icon: "〰", name: "轨迹" }, supply: { icon: "📦", name: "补给线" } };

/** 战术图的线：画线按钮 + 已有的线（点一下选中，编辑在地图上的悬浮框） */
function FreeLines() {
  const world = worldSig.value!;
  const T = yearSig.value;
  const draw = opDrawSig.value, sel = opSelSig.value;
  const ops = world.ops || [];
  const arm = (kind: Op["kind"]) => { if (modeSig.peek() !== "edit") setMode("edit"); startOpDraw(null, kind); };
  const nameOf = (op: Op, i: number): string => op.troop || op.label || `${LINE[op.kind].name} ${i + 1}`;
  return (
    <>
      <div class="sec">线<span class="cnt">{ops.length}</span></div>
      <div class="seg">
        <button type="button" class="tbtn" title="画一道防线：按住拖一笔，齿在画线方向左侧（画完可翻转）" onClick={() => arm("defense")}>{LINE.defense.icon} {LINE.defense.name}</button>
        <button type="button" class="tbtn" title="画一条轨迹（细虚线）：部队走过或要走的路，按住拖一笔" onClick={() => arm("trail")}>{LINE.trail.icon} {LINE.trail.name}</button>
        <button type="button" class="tbtn" title="画一条补给线（细点划线，沿线小箭头＝补给流向）：从后方往部队按住拖一笔；只是标注，不判通断" onClick={() => arm("supply")}>{LINE.supply.icon} {LINE.supply.name}</button>
      </div>
      {draw && draw.evId == null && (
        <div class="hint">画{LINE[draw.kind].name}中——在地图上<b>按住拖一笔</b>{draw.kind === "supply" ? "（从后方画向部队）" : ""}，松手成线；Esc / 右键取消。</div>
      )}
      {ops.length > 0 && (
        <div class="rows">
          {ops.map((op, i) => (
            <button key={i} type="button" class={"unit tr" + (sel && sel.evId == null && sel.i === i ? " sel" : "")} style={activeAt(op, T) ? undefined : { opacity: .55 }}
              title={activeAt(op, T) ? "点一下选中，在地图上的悬浮框里编辑" : "这一刻不在显示时段里（选中后照样能改）"}
              onClick={() => selectOp(null, i)}>
              <span class="un"><b>{LINE[op.kind].icon} {nameOf(op, i)}</b></span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function UnitsPane() {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const sel = selSig.value;
  const T = yearSig.value;
  const units = world.units || [];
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
          <p>点上方「＋ 新增部队」先入列表（未入场），再按住列表项<b>拖到地图上</b>放置；按住图上部队拖动＝记录{tac ? "当日" : "当年"}位置（先把时间轴拖到目标{tac ? "日" : "年"}）。</p></div>
      )}
      {units.length > 0 && (
        <div class="rows">
          {units.map(u => {
            const k = unitKind(u);
            const fid = unitFactionAt(u, T), f = fid ? world.factions.find(x => x.id === fid) : null;
            const isSel = !!(sel && sel.kind === "unit" && sel.id === u.id);
            const strength = fmtStrength(unitStrengthAt(u, T));
            const morale = unitMoraleAt(u, T);
            const unplaced = !(u.track || []).length;
            return (
              <button key={u.id} class={"unit tr" + (isSel ? " sel" : "")} draggable={unplaced}
                title={unplaced ? "按住拖到地图上＝放置（落当前时刻首航点）" : undefined}
                onDragStart={e => {
                  if (!unplaced || !e.dataTransfer) return;
                  e.dataTransfer.setData("text/unit-id", u.id);
                  e.dataTransfer.effectAllowed = "copy";
                  selSig.value = { kind: "unit", id: u.id };
                }}
                onClick={() => {
                  selSig.value = { kind: "unit", id: u.id };
                  const p = unitPos(u, T);
                  if (p) flyReqSig.value = { lon: p.lon, lat: p.lat };
                }}>
                <span class="bs" style={{ background: (typeof u.color === "string" && u.color) || (f && f.color) || "var(--tg-kind)" }}>{k ? k.glyph : "旅"}</span>
                <span class="un"><b>{u.名称 || "未命名部队"}</b>
                  <span>{strength ? strength + " · " : ""}{morale != null ? `士气 ${morale} · ` : ""}{unitSpeedAt(u, T)} km/日{unplaced ? " · 未入场·拖入地图放置" : ` · ${u.track.length} 航点`}</span></span>
              </button>
            );
          })}
        </div>
      )}
      {tac && <FreeLines />}
      <div class="hint">{tac
        ? <>航点 track＝[{"{"}日t, 经, 纬, 状态{"}"}] · 位置按航点<b>插值回放</b> · 选中后可拖圈上手柄调火力/视野 · <b>Shift+拖</b>＝框选部队</>
        : <>航点 track＝[{"{"}年t, 经, 纬{"}"}] · 位置按航点<b>插值回放</b>（多个年份＝军团逐年推进）· <b>Shift+拖</b>＝框选部队</>}</div>
    </>
  );
}
