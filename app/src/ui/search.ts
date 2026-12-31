/* 顶栏搜索的纯逻辑：搜得到什么、选中之后落在哪。组件在 SearchBox。 */
import { EDGE_STYLE, NODE_STYLE, nodeTitle } from "../core/constants.ts";
import { wrapLon } from "../core/geo.ts";
import { activeAt } from "../core/time.ts";
import { tget } from "../core/util.ts";
import { namedWaters, type Waters } from "../core/waters.ts";
import { degGap } from "../app/editops.ts";
import type { Sel } from "../app/state.ts";
import type { Edge, Faction, Meta, World, WorldNode } from "../core/types.ts";

export type Hit =
  | { kind: "node"; ref: WorldNode; label: string; sub: string }
  | { kind: "faction"; ref: Faction; label: string; sub: string }
  | { kind: "edge"; ref: Edge; label: string; sub: string }
  | { kind: "water"; ref: { lon: number; lat: number }; label: string; sub: string };

/** 按名字（地点另按双链）搜，至多九项 */
export function searchAll(w: World | null, q: string, waters: Waters | null = null): Hit[] {
  q = (q || "").trim().toLowerCase();
  if (!w || !q) return [];
  const R: Hit[] = [];
  w.nodes.forEach(n => {
    if ((n.名称 || n.mark ? nodeTitle(n) : "").toLowerCase().includes(q) || (n.link || "").toLowerCase().includes(q))
      R.push({ kind: "node", ref: n, label: nodeTitle(n), sub: (tget(NODE_STYLE, n.type) || {}).名 || "" });
  });
  w.factions.forEach(f => {
    if ((f.名称 || "").toLowerCase().includes(q))
      R.push({ kind: "faction", ref: f, label: f.名称 || f.id, sub: "派系" });
  });
  w.edges.forEach(e => {
    if (e.名称 && e.名称.toLowerCase().includes(q))
      R.push({ kind: "edge", ref: e, label: e.名称, sub: (tget(EDGE_STYLE, e.type) || {}).名 || "" });
  });
  if (waters) for (const x of namedWaters(w.meta, waters))
    if (x.name.toLowerCase().includes(q)) R.push({ kind: "water", ref: x, label: x.name, sub: waters.bodies.sea[x.b] ? "海" : "湖" });
  return R.slice(0, 9);
}

/** 折线沿线正中的那一点（按经纬度量长短；跨 180° 的一段走短边，同画出来的） */
function midOf(meta: Meta, pts: [number, number][]): { lon: number; lat: number } {
  const seg = pts.slice(1).map((p, i) => Math.hypot(...degGap(meta, pts[i], p)));
  let want = seg.reduce((a, b) => a + b, 0) / 2, i = 0;
  while (i < seg.length - 1 && want > seg[i]) want -= seg[i++];
  const a = pts[i], d = degGap(meta, a, pts[i + 1]), t = seg[i] ? want / seg[i] : 0;
  return { lon: wrapLon(a[0] + d[0] * t, meta.worldModel === "flat"), lat: a[1] + d[1] * t };
}

/** 选中一项之后：飞到哪（没有位置的不飞）、选中什么、时间轴拨到哪一刻（这一刻就在场的不拨） */
export function landing(w: World, r: Hit, T: number): { fly?: { lon: number; lat: number }; sel: NonNullable<Sel>; year?: number } {
  if (r.kind === "water") return { fly: { lon: r.ref.lon, lat: r.ref.lat }, sel: { kind: "water", lon: r.ref.lon, lat: r.ref.lat } };
  const o = r.ref;
  /* 这一刻不在场的拨到它在的时候；只写了止的退一刻（[起, 止) 半开，止那一刻已经不在了） */
  let year = activeAt(o, T) ? undefined : o.since ?? (o.until != null ? o.until - 1 : undefined);
  if (r.kind === "node") {
    if (r.ref.type === "event" && r.ref.year != null) year = r.ref.year;
    return { fly: { lon: r.ref.lon, lat: r.ref.lat }, sel: { kind: "node", id: r.ref.id }, year };
  }
  if (r.kind === "faction") return { sel: { kind: "faction", id: r.ref.id }, year };
  const e = r.ref, a = w.nodes.find(n => n.id === e.from), b = w.nodes.find(n => n.id === e.to);
  const line = Array.isArray(e.pts) && e.pts.length >= 2 ? e.pts : a && b ? [[a.lon, a.lat], [b.lon, b.lat]] as [number, number][] : null;
  return { fly: line ? midOf(w.meta, line) : undefined, sel: { kind: "edge", id: e.id! }, year };
}
