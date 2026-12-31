/* 导入高程栅格弹层（图库页「📥 导入」第三张卡）：高程必选，水体与地类可选。选好就报栅格摘要与要读多少，
   图种按范围给缺省、可改；导入时报进度，只有「取消导入」能停下它（弹层这时关不掉）。读文件与建图都在外壳（LibActions 的 dem 几项）。 */
import { useEffect, useRef, useState } from "preact/hooks";
import { scrimProps, useModalFocus } from "./modal.ts";
import { closeDemImport, demBusySig, demImportSig, libActionsSig } from "../app/state.ts";
import { demAutoKind, demExtIssue, demTacSide, extKm, type DemFileInfo, type DemKind, type DemProgress, type DemRivers } from "../core/demimport.ts";
import { GEO_NEW } from "../core/geojson.ts";
import { WORLD_RADIUS_KM } from "../core/world.ts";
import { snapNumInput } from "./numfield.ts";

const STAGE: Record<DemProgress["stage"], string> = { water: "画水体", dem: "读高程", cover: "读地类", build: "打包" };
const RIVERS: [DemRivers, string][] = [["none", "不画"], ["few", "少"], ["some", "中"], ["many", "多"]];
/** 块数过这么多就提醒可能读很久 */
const SLOW_BLOCKS = 20000;
const deg = (v: number, pos: string, neg: string): string => `${Math.abs(v).toFixed(2)}°${v < 0 ? neg : pos}`;
const pxTxt = (s: number): string => s >= 60 ? `${+(s / 60).toFixed(1)}′` : `${+s.toFixed(s < 10 ? 2 : 0)}″`;
const infoTxt = (i: DemFileInfo): string =>
  `${i.W}×${i.H} · 像素 ${pxTxt(i.pxSec)} · ${i.dtype} · ${i.comp}${i.levels > 1 ? ` · 概览 ${i.levels - 1} 层` : ""} · ${i.sizeMB.toFixed(1)} MB`;
const errMsg = (e: unknown): string => (e instanceof Error && e.message) || String(e);

interface Picked<T> { f: File; v: T }

/** 一行选文件：按钮开隐藏的文件框，右边报文件名与摘要（或错误） */
function FileRow(p: { id: string; label: string; accept: string; disabled: boolean; picked: Picked<unknown> | null; text: string; err: string;
                    onPick(f: File): void; onClear?: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div class="setrow">
      <label id={p.id + "_lab"}>{p.label}</label>
      <div role="group" aria-labelledby={p.id + "_lab"} style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", minWidth: 0 }}>
        <button type="button" class="bt tr" disabled={p.disabled} onClick={() => ref.current?.click()}>{p.picked ? "换一个…" : "选文件…"}</button>
        {p.picked && p.onClear && <button type="button" class="bt ghost tr" disabled={p.disabled} aria-label={`不用${p.label}`} onClick={p.onClear}>✕</button>}
        <span class="sub" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          {p.err ? `⚠ ${p.err}` : p.picked ? `${p.picked.f.name}　${p.text}` : p.text}
        </span>
      </div>
      <input ref={ref} type="file" accept={p.accept} style={{ display: "none" }} aria-label={p.label}
        onChange={e => { const el = e.currentTarget as HTMLInputElement, f = el.files && el.files[0]; el.value = ""; if (f) p.onPick(f); }} />
    </div>
  );
}

function DemCard() {
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);
  const acts = libActionsSig.value;
  const [dem, setDem] = useState<Picked<DemFileInfo> | null>(null), [demErr, setDemErr] = useState("");
  const [cover, setCover] = useState<Picked<DemFileInfo> | null>(null), [coverErr, setCoverErr] = useState("");
  const [water, setWater] = useState<Picked<number> | null>(null), [waterErr, setWaterErr] = useState("");
  const [kindSet, setKind] = useState<DemKind | null>(null), [name, setName] = useState("");
  const [radius, setRadius] = useState(GEO_NEW.radiusKm), [radiusWarn, setRadiusWarn] = useState("");
  const [rivers, setRivers] = useState<DemRivers>("some");
  const [prog, setProg] = useState<DemProgress | null>(null), [runErr, setRunErr] = useState("");
  const ctrl = useRef<AbortController | null>(null), lastPct = useRef(-1);
  useEffect(() => () => ctrl.current?.abort(), []);   // 弹层被卸掉（出错换掉这一栏）＝导入也停
  const busy = prog !== null;
  useEffect(() => { demBusySig.value = busy; return () => { demBusySig.value = false; }; }, [busy]);
  const kind: DemKind = kindSet || (dem ? demAutoKind(dem.v.ext, radius) : "strategic");
  const extBad = dem ? demExtIssue(dem.v.ext, kind, radius) : null;
  const est = dem && acts && !extBad ? acts.demEstimate(dem.f, cover ? cover.f : null, kind, radius) : null;

  const pickTiff = (f: File, set: (p: Picked<DemFileInfo> | null) => void, setErr: (s: string) => void, isDem: boolean): void => {
    setErr("");
    acts?.demInspect(f).then(v => {
      set({ f, v });
      if (isDem) { setKind(null); setName(n => n || f.name.replace(/\.tiff?$/i, "")); }
    }).catch(e => { set(null); setErr(errMsg(e)); });
  };
  const run = (): void => {
    if (!acts || !dem) return;
    const c = new AbortController();
    ctrl.current = c; lastPct.current = -1;
    setRunErr(""); setProg({ stage: "dem", done: 0, total: 1 });
    acts.demImport({ dem: dem.f, cover: cover ? cover.f : null, water: water ? water.f : null, kind, name: name.trim() || dem.f.name, radiusKm: radius, rivers },
      p => {   // 逐块回报：只在换阶段或进了一个百分点时重绘
        const pct = Math.floor(p.done * 100 / Math.max(1, p.total)) + (p.stage === "dem" ? 0 : p.stage === "cover" ? 1000 : 2000);
        if (pct !== lastPct.current) { lastPct.current = pct; setProg(p); }
      }, c.signal)
      .then(ok => { setProg(null); if (ok) demImportSig.value = false; })
      .catch(e => { setProg(null); setRunErr(c.signal.aborted ? "已取消" : errMsg(e)); });
  };

  /* 战术图取较短边（钳进战术图的边长范围）：较长方向两头各丢多少 km */
  const size = dem ? extKm(dem.v.ext, radius) : { wKm: 0, hKm: 0 }, tac = dem ? demTacSide(dem.v.ext, radius) : null, tacSide = tac ? tac.side : 0, tacDrop = (Math.max(size.wKm, size.hKm) - tacSide) / 2;
  return (
    <div class="modal" ref={box} role="dialog" aria-modal="true" aria-labelledby="demTitle" tabIndex={-1}>
      <div class="mo-head">
        <span class="t" id="demTitle">⛰ 导入高程栅格</span>
        <span class="s">GeoTIFF → 一张新图</span>
        <button class="x tr" aria-label="关闭" disabled={busy} onClick={closeDemImport}>✕</button>
      </div>
      <div class="mo-body">
        <div class="mo-sec">文件</div>
        <FileRow id="dem_f" label="高程" accept=".tif,.tiff,image/tiff" disabled={busy} picked={dem} err={demErr}
          text={dem ? infoTxt(dem.v) : "必选：经纬度坐标的单波段 GeoTIFF（SRTM、Copernicus DEM、ETOPO 等）"}
          onPick={f => pickTiff(f, setDem, setDemErr, true)} />
        <FileRow id="dem_w" label="水体" accept=".geojson,.json,application/geo+json,application/json" disabled={busy} picked={water} err={waterErr}
          text={water ? `${water.v} 个面要素` : "可选：湖的面要素（GeoJSON）。不给就只按高程判海、没有湖"}
          onPick={f => { setWaterErr(""); acts?.demWater(f).then(v => setWater({ f, v })).catch(e => { setWater(null); setWaterErr(errMsg(e)); }); }}
          onClear={() => setWater(null)} />
        <FileRow id="dem_c" label="地类" accept=".tif,.tiff,image/tiff" disabled={busy} picked={cover} err={coverErr}
          text={cover ? infoTxt(cover.v) : "可选：ESA WorldCover 或 Copernicus LC100 的地类栅格。不给就只分地貌"}
          onPick={f => pickTiff(f, setCover, setCoverErr, false)} onClear={() => setCover(null)} />

        {dem && <>
          <div class="mo-sec">新图</div>
          <div class="setrow">
            <label for="dem_name">名称</label>
            <input id="dem_name" type="text" value={name} disabled={busy} onInput={e => setName((e.currentTarget as HTMLInputElement).value)} />
          </div>
          <div class="setrow">
            <label for="dem_radius">星球半径 km</label>
            <input type="number" id="dem_radius" min={WORLD_RADIUS_KM[0]} max={WORLD_RADIUS_KM[1]} step={1} defaultValue={String(radius)} disabled={busy}
              onChange={e => { const el = e.currentTarget as HTMLInputElement; setRadiusWarn(snapNumInput(el, WORLD_RADIUS_KM[0], WORLD_RADIUS_KM[1], GEO_NEW.radiusKm, "星球半径", " km")); setRadius(+el.value); }} />
            {radiusWarn ? <span class="sub" style={{ color: "var(--q-zhu)" }}>⚠ {radiusWarn}</span>
              : <span class="sub">地球 6371；架空的地形填那颗星球的半径。里程与行军天数都按它算，创建后锁定</span>}
          </div>
          <div class="setrow">
            <label id="dem_kind_lab">图种</label>
            <div class="seg" role="group" aria-labelledby="dem_kind_lab">
              <button type="button" class={"tbtn" + (kind === "tactical" ? " on" : "")} aria-pressed={kind === "tactical"} disabled={busy} onClick={() => setKind("tactical")}>战术图</button>
              <button type="button" class={"tbtn" + (kind === "strategic" ? " on" : "")} aria-pressed={kind === "strategic"} disabled={busy} onClick={() => setKind("strategic")}>战略图</button>
            </div>
          </div>
          <div class="setrow">
            <label></label>
            <span class="sub">
              范围 {deg(dem.v.ext.lonMin, "E", "W")}–{deg(dem.v.ext.lonMax, "E", "W")} · {deg(dem.v.ext.latMin, "N", "S")}–{deg(dem.v.ext.latMax, "N", "S")}
              （约 {Math.round(size.wKm)}×{Math.round(size.hKm)} km）。
              {kind === "tactical" ? `战术图是平面的方图，以范围中心为中心、${tac?.grown ? `边长放大到下限 ${tacSide} km` : `边长取较短边（约 ${Math.round(tacSide)} km）`}${tacDrop >= 1 ? `，较长方向两头各有约 ${Math.round(tacDrop)} km 不进图；要整块就选战略图` : ""}。` : "战略图是球面的，图幅就是栅格范围。"}
              {kind === "tactical" && tac?.grown ? `⚠ 栅格较短边只有约 ${tac.short.toFixed(1)} km，不到下限：栅格之外的部分按最近的格补出来。不想要补出来的地，换一份至少 ${tacSide} km 见方的栅格。` : ""}
              {kind === demAutoKind(dem.v.ext, radius) ? "（按范围的缺省）" : ""}
            </span>
          </div>
          <div class="setrow">
            <label id="dem_riv_lab">河流</label>
            <div class="seg" role="group" aria-labelledby="dem_riv_lab">
              {RIVERS.map(([k, t]) => <button key={k} type="button" class={"tbtn" + (rivers === k ? " on" : "")} aria-pressed={rivers === k} disabled={busy} onClick={() => setRivers(k)}>{t}</button>)}
            </div>
            <span class="sub">按地势推出来的，导入后逐条可改可删。平原上的河和从图外流进来的大河要对着地图核一遍</span>
          </div>
          {extBad && <div class="hint">⚠ {extBad}</div>}
          {est && <div class="setrow">
            <label>读取</label>
            <span class="sub">
              网格 {est.cols}×{est.rows}{est.k > 1 ? `（栅格比格粗，${est.k}×${est.k} 格一个样点）` : ""} · 高程 {est.demBlocks} 块 {est.demMB.toFixed(1)} MB
              {cover ? ` · 地类 ${est.coverBlocks} 块 ${est.coverMB.toFixed(1)} MB` : ""}
              {Math.max(est.demBlocks, est.coverBlocks) > SLOW_BLOCKS ? "　⚠ 块很多，会读很久；没有概览的大文件可先用 GDAL（gdaladdo）加概览或裁出需要的范围" : ""}
            </span>
          </div>}
          {dem.v.guessed && <div class="hint">这份栅格没写坐标系，会按经纬度读；如果它其实是投影坐标，导出来的位置会不对。</div>}
        </>}
        {prog && <div class="setrow">
          <label for="dem_prog">进度</label>
          <progress id="dem_prog" value={prog.done} max={Math.max(1, prog.total)} style={{ flex: 1 }} />
          <span class="sub">{STAGE[prog.stage]}{prog.total > 1 ? ` ${prog.done}/${prog.total}` : "…"}</span>
        </div>}
        {runErr && <div class="hint">⚠ {runErr}</div>}
        <div class="hint">文件只在本机读取与转换，不会上传。只认经纬度坐标（EPSG:4326）的单波段 GeoTIFF，投影坐标的先用 GDAL 转。导入的图侵蚀计算关闭；数据的许可与署名请自己核对。</div>
      </div>
      <div class="mo-foot">
        <button class="bt ghost tr" disabled={busy} onClick={closeDemImport}>关闭</button>
        <span class="sp" />
        {busy
          ? <button class="bt tr" onClick={() => ctrl.current?.abort()}>取消导入</button>
          : <button class="bt zhu tr" disabled={!dem || !!extBad} onClick={run}>✔ 导入</button>}
      </div>
    </div>
  );
}

export function DemImportOverlay() {
  if (!demImportSig.value) return null;   // 真卸载：useModalFocus 的清理与取消导入靠它跑
  return (
    <div id="demimport" class="scrim open" {...scrimProps(closeDemImport)}>
      <DemCard />
    </div>
  );
}
