/* 屏上的图例（「层」面板底部，缺省收起）：条目与图样都来自 render/legend，跟着世界、时刻与图层的信号重算；收起时不算。 */
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { detectSig, editVerSig, layersSig, peaksShownSig, worldSig, yearSig } from "../app/state.ts";
import { CELL, legendItems, legendRows, type LegendRow } from "../render/legend.ts";

function Swatch({ row }: { row: LegendRow }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = cv.current, g = c && c.getContext("2d"), d = devicePixelRatio || 1;
    if (!c || !g) return;
    c.width = Math.round(CELL.w * d); c.height = Math.round(CELL.h * d);
    g.scale(d, d); row.draw(g, CELL.x, CELL.y);
  }, [row.id]);
  return <canvas ref={cv} class="lgs" style={{ width: CELL.w + "px", height: CELL.h + "px" }} aria-hidden="true" />;
}

function Rows() {
  const world = worldSig.value, T = yearSig.value, layers = layersSig.value, detect = detectSig.value, peaks = peaksShownSig.value;
  void editVerSig.value;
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
