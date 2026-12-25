/* 测面 · 量距/行军读数：语义同旧 Measure/Route——
   量距=逐段大圆/平面直线累计；行军=A* 当年道路与地形、各速度档耗时、沿途地形拆分、途经。
   无路径错误就地（朱框）并给两条出路：换移动方式 / 去涂地形。 */
import { ARM_NAME, SPEEDS, terrainProps } from "../core/constants.ts";
import { fmtBrushKm } from "../core/brush.ts";
import { calOf } from "../core/calendar.ts";
import { fmtDur } from "../core/march.ts";
import { distKm } from "../core/geo.ts";
import { measureLegs } from "../core/route.ts";
import { hasBed } from "../core/snap.ts";
import { costNote, marchOf, pointName, routeText, tierNeed } from "./marchread.ts";
import type { Arm, Meta } from "../core/types.ts";
import { armSig, draftSig, modeSig, readOnlySig, routeBusySig, routePtsSig, routeResSig, routeStaleSig, setMode, setRailTool, editSubSig, worldSig } from "../app/state.ts";

function Measure({ meta }: { meta: Meta }) {
  const pts = routePtsSig.value;
  const flat = meta.worldModel === "flat";
  const { legs, total } = measureLegs(meta, pts);
  return (
    <>
      {legs.length > 0 && (
        <div class="mtable">
          {legs.map((L, i) => (
            <div key={i} class="mr">
              <span class="l">{pointName(meta, pts[i])} → {pointName(meta, pts[i + 1])}</span>
              <span class="v">{fmtBrushKm(L.km)}</span>
            </div>
          ))}
          {pts.length >= 2 && <div class="mr hd"><span class="l">合计 · {flat ? "平面直线" : "球面大圆"}</span><span class="v">{fmtBrushKm(total)}</span></div>}
        </div>
      )}
      {pts.length === 1 && <div class="hint">已设第 1 点，继续点击…</div>}
      {pts.length > 0 && <button class="ghostbt tr" onClick={() => { routePtsSig.value = []; }}>清除重来</button>}
      <div class="hint">依次点多处，落在地点附近会吸过去；右键撤掉上一点</div>
    </>
  );
}

/** 吃水框的上限（米）：再大的船也没有这么深，只挡手滑多敲的零 */
const DRAFT_MAX_M = 1000;

function Route({ meta }: { meta: Meta }) {
  const pts = routePtsSig.value;
  const arm = armSig.value, bed = arm === "water" && hasBed(worldSig.value!), draft = bed ? draftSig.value : 0;
  const res = routeResSig.value;
  const busy = routeBusySig.value, stale = routeStaleSig.value;
  const [A, B] = pts;
  const hpd = calOf(meta.calendar).hpd, roads = worldSig.value!.edges.some(e => e.type === "road");
  const straight = A && B ? distKm(meta, A.lon, A.lat, B.lon, B.lat) : null;
  return (
    <>
      <div class="seg2" id="armSeg">
        {/* 显示名走 ARM_NAME 单一真源（它的头注写着「免两处漂移」——此处曾是漂移的第三处） */}
        {(Object.keys(ARM_NAME) as Arm[]).map(a => (
          <button key={a} aria-pressed={arm === a} onClick={() => { armSig.value = a; }}>{ARM_NAME[a]}</button>
        ))}
      </div>
      {bed && (
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <label for="rt_draft">吃水</label>
          <input class="fld" type="number" id="rt_draft" min={0} max={DRAFT_MAX_M} step={1} value={draft || ""} placeholder="不限" style={{ width: "5em" }} title="比它浅的水不走；没有水深数据的水照走"
            onChange={e => { const el = e.currentTarget as HTMLInputElement, v = parseFloat(el.value); draftSig.value = v > 0 ? Math.min(DRAFT_MAX_M, v) : 0; el.value = draftSig.peek() ? String(draftSig.peek()) : ""; }} />
          <span style={{ color: "var(--q-faint)", fontSize: "var(--fs-xs)" }}>米，比它浅的水不走</span>
        </div>
      )}
      <div class="kv2">
        <b>起</b><span>{A ? pointName(meta, A) : "（点地图选起点）"}</span>
        <b>终</b><span>{B ? pointName(meta, B) : "（点地图选终点）"}</span>
        {straight != null && <><b>直线</b><span class="num">{fmtBrushKm(straight)}</span></>}
      </div>
      {busy && <div class="hint">算路中…</div>}
      {!busy && res && res.fail && (
        <>
          <div class="err"><b>{draft ? `吃水 ${draft} 米走不通。` : "这种移动方式走不通。"}</b>{stale && "（年份或图变了，重算中…）"}{draft ? "起点或终点太浅，或者路上没有够深的水。" : readOnlySig.value ? "换一种试试。" : "换一种，或在「绘 → 地形」里涂出一条路。"}</div>
          <div style={{ display: "flex", gap: "5px" }}>
            {draft > 0 && <button class="ghostbt tr" onClick={() => { draftSig.value = 0; }}>不限吃水</button>}
            {arm !== "land" && <button class="ghostbt tr" onClick={() => { armSig.value = "land"; }}>换 {ARM_NAME.land}</button>}
            {!readOnlySig.value && <button class="ghostbt tr" onClick={() => { setRailTool("draw"); editSubSig.value = "terrain"; }}>去涂地形</button>}
          </div>
        </>
      )}
      {!busy && res && !res.fail && straight != null && (() => {
        const march = marchOf(res), note = costNote(res, roads);
        const terr = res.report ? Object.entries(res.report.terr).sort((a, b) => b[1] - a[1]) : [];
        return (
          <>
            <div class="kv2">
              <b>{march ? "里程" : "行程"}</b><span class="num">{routeText(res)}</span>
              {march && res.arm !== "air" && <><b>折合里程</b><span class="num">{fmtBrushKm(march.eff)}</span></>}
            </div>
            <div class="mtable">
              <div class="mr hd"><span class="l">各速度档耗时</span><span class="v" title={stale ? "年份或图变了，这里还是之前的结果" : undefined}>{stale ? "重算中…" : roads && res.arm === "land" ? "按当年道路" : ""}</span></div>
              {(SPEEDS[res.arm] || SPEEDS.land).map(s => (
                <div key={s.名} class="mr"><span class="l">{s.名.replace("(", "（").replace(")", "）")} {s.v} km/日</span><span class="v">{fmtDur(tierNeed(res, s.v), hpd)}</span></div>
              ))}
            </div>
            {note && <div class="hint">{note}</div>}
            {terr.length > 0 && (
              <div class="mtable">
                <div class="mr hd"><span class="l">沿途地形</span></div>
                {terr.map(([t, km]) => (
                  <div key={t} class="mr"><span class="l">{terrainProps(t).名}</span><span class="v">{fmtBrushKm(km)}</span></div>
                ))}
              </div>
            )}
            {res.report && res.report.via.length > 0 && <div class="hint">途经：{res.report.via.map(n => n.名称 || n.id).join(" → ")}</div>}
          </>
        );
      })()}
      {pts.length > 0 && <button class="ghostbt tr" onClick={() => { routePtsSig.value = []; }}>清除重来</button>}
      <div class="hint">依次点起点与终点，落在地点附近会吸过去</div>
    </>
  );
}

export function MeasurePane() {
  const world = worldSig.value;
  if (!world) return null;
  const mode = modeSig.value;
  const cur = mode === "route" ? "route" : "measure";
  return (
    <>
      <div class="seg2" id="seg-ms">
        <button aria-pressed={cur === "measure"} onClick={() => setMode("measure")}>量距</button>
        <button aria-pressed={cur === "route"} onClick={() => setMode("route")}>行军</button>
      </div>
      {cur === "measure" ? <Measure meta={world.meta} /> : <Route meta={world.meta} />}
    </>
  );
}
