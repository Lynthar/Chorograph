/* 测面 · 量距/行军读数：语义同旧 Measure/Route——
   量距=逐段大圆/平面直线累计；行军=A* 当年道路与地形、各速度档耗时、沿途地形拆分、途经。
   无路径错误就地（朱框）并给两条出路：换移动方式 / 去涂地形。 */
import { ARM_NAME, SPEEDS, terrainProps } from "../core/constants.ts";
import { fmtBrushKm } from "../core/brush.ts";
import { calOf } from "../core/calendar.ts";
import { fmtDur } from "../core/march.ts";
import { distKm } from "../core/geo.ts";
import { shownLon } from "../app/editops.ts";
import { measureLegs, type RoutePoint } from "../core/route.ts";
import { costNote, marchOf, routeText, tierNeed } from "./marchread.ts";
import type { Arm, Meta } from "../core/types.ts";

/** 量测点的显示名：地点用名称，空地用经纬度（经度压过的战术图显示真实经度） */
const ptName = (meta: Meta, p: RoutePoint): string =>
  p.node ? p.node.名称 || "" : `${shownLon(meta, p.lon)}°,${p.lat}°`;
import { armSig, modeSig, routeBusySig, routePtsSig, routeResSig, routeStaleSig, setMode, setRailTool, editSubSig, worldSig } from "../app/state.ts";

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
              <span class="l">{ptName(meta, pts[i])} → {ptName(meta, pts[i + 1])}</span>
              <span class="v">{fmtBrushKm(L.km)}</span>
            </div>
          ))}
          {pts.length >= 2 && <div class="mr hd"><span class="l">合计 · {flat ? "平面直线" : "球面大圆"}</span><span class="v">{fmtBrushKm(total)}</span></div>}
        </div>
      )}
      {pts.length === 1 && <div class="hint">已设第 1 点，继续点击…</div>}
      {pts.length > 0 && <button class="ghostbt tr" onClick={() => { routePtsSig.value = []; }}>清除重来</button>}
      <div class="hint">连续点击加点（<b>吸附地点</b>）· 右键撤销上一点 · 逐段按{flat ? "平面直线" : "球面大圆"}计算</div>
    </>
  );
}

function Route({ meta }: { meta: Meta }) {
  const pts = routePtsSig.value;
  const arm = armSig.value;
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
      <div class="kv2">
        <b>起</b><span>{A ? ptName(meta, A) : "（点地图选起点）"}</span>
        <b>终</b><span>{B ? ptName(meta, B) : "（点地图选终点）"}</span>
        {straight != null && <><b>直线</b><span class="num">{fmtBrushKm(straight)}</span></>}
      </div>
      {busy && <div class="hint">算路中…</div>}
      {!busy && res && res.fail && (
        <>
          <div class="err"><b>该移动方式无可行路径。</b>{stale && "（年份或图变了，重算中…）"}水/山阻隔？换移动方式，或用「绘 → 形」涂通一条地形。</div>
          <div style={{ display: "flex", gap: "5px" }}>
            {arm !== "land" && <button class="ghostbt tr" onClick={() => { armSig.value = "land"; }}>换 {ARM_NAME.land}</button>}
            <button class="ghostbt tr" onClick={() => { setRailTool("draw"); editSubSig.value = "terrain"; }}>去涂地形</button>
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
      <div class="hint">点地图上两处（优先吸附到地点）· 移动方式决定可否翻山/渡水/直飞</div>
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
