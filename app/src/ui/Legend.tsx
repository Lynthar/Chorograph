/* 屏上的图例（「层」面板底部，缺省收起）：条目与图样都来自 render/legend，跟着世界、时刻与图层的信号重算；收起时不算。 */
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { detectSig, editVerSig, layersSig, spotTableSig, worldSig, yearSig } from "../app/state.ts";
import { legendItems, legendRows, ROW, SW, type LegendRow } from "../render/legend.ts";
import { hasPeaks } from "../render/spots.ts";

/** 图样格子的宽高（px）：四周留边，都城那样大的记号才不被切 */
const W = SW + 2, H = ROW + 5;

function Swatch({ row }: { row: LegendRow }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = cv.current, g = c && c.getContext("2d"), d = devicePixelRatio || 1;
    if (!c || !g) return;
    c.width = Math.round(W * d); c.height = Math.round(H * d);
    g.scale(d, d); row.draw(g, 3, H / 2);
  }, [row.id]);
  return <canvas ref={cv} class="lgs" style={{ width: W + "px", height: H + "px" }} aria-hidden="true" />;
}

function Rows() {
  const world = worldSig.value, T = yearSig.value, layers = layersSig.value, detect = detectSig.value, tab = spotTableSig.value;
  void editVerSig.value;
  const peaks = useMemo(() => !!tab && hasPeaks(tab, world?.meta), [tab, world]);
  const rows = world ? legendRows(legendItems(world, T, layers, world.meta, { detect, peaks }), true) : [];
  return <>
    {rows.map(r => <div class="lgrow" key={r.id}><Swatch row={r} />{r.label}</div>)}
    {!rows.length && <div class="sub">这一刻图上没有要解释的记号。</div>}
  </>;
}

export function Legend() {
  const [open, setOpen] = useState(false);
  return (
    <details id="legendBox" open={open} onToggle={e => { setOpen(e.currentTarget.open); }}>
      <summary>图例</summary>
      {open && <Rows />}
    </details>
  );
}
