/* 上下文抽屉：随工具轨分面——览=事件时间线／测=量距行军读数／绘=stgrid 子工具／
   军=部队列表／层=图层预设+图例（压过工具面）。
   抽屉收起后画布左缘出「抽屉」竖页签（DrawerTab，挂 #cvTabMount）。 */
import { EventsPane } from "./EventsPane.tsx";
import { MeasurePane } from "./MeasurePane.tsx";
import { DrawPane } from "./DrawPane.tsx";
import { UnitsPane } from "./UnitsPane.tsx";
import { LayersPane } from "./LayersPane.tsx";
import { Legend } from "./Legend.tsx";
import { drawerOpenSig, editSubSig, layersOpenSig, modeSig, railToolOf, worldSig, type RailTool } from "../app/state.ts";

const TITLES: Record<RailTool | "layers", [string, string]> = {
  browse: ["览", "事件时间线"],
  measure: ["测", "量距与行军"],
  draw: ["绘", "子工具"],
  units: ["军", "部队"],
  layers: ["层", "图层与图例"],
};

const NoWorld = () => <div class="hint">先从「⌂ 图库」打开一张地图</div>;

export function Drawer() {
  const open = drawerOpenSig.value;
  const key: RailTool | "layers" = layersOpenSig.value ? "layers" : railToolOf(modeSig.value, editSubSig.value);
  const world = worldSig.value;
  const [t, s] = TITLES[key];
  return (
    <aside class={"drawer" + (open ? "" : " closed")}>
      <div class="dw-head">
        <span class="t">{t}</span><span class="s">{s}</span>
        <button class="fold tr" aria-label="收起抽屉" title="收起抽屉" onClick={() => { drawerOpenSig.value = false; }}>⟨</button>
      </div>
      <div class="dw-body">
        {key === "layers" && <><LayersPane /><Legend /></>}
        {key === "browse" && (world ? <EventsPane /> : <NoWorld />)}
        {key === "measure" && (world ? <MeasurePane /> : <NoWorld />)}
        {key === "draw" && (world ? <DrawPane /> : <NoWorld />)}
        {key === "units" && (world ? <UnitsPane /> : <NoWorld />)}
      </div>
    </aside>
  );
}

/** 抽屉收起后的重开页签（挂画布区 #cvTabMount，绝对定位于画布左缘） */
export function DrawerTab() {
  if (drawerOpenSig.value) return null;
  return <button class="dw-open-tab tr" onClick={() => { drawerOpenSig.value = true; }}>抽屉</button>;
}
