/* 「图对不对」的检查：写了但画不出来的、放错地方的、名字写错的。
   core/validate 管「数据坏没坏」，两份合起来就是 check 命令的输出；这一份不进网页产物 */
import { yearSpanT } from "../src/core/calendar.ts";
import { CLIMATE, ECO_ORDER, EDGE_STYLE, EVENT_TYPES, GEAR_TYPES, isValidTerrain, LANDFORM_ORDER, NODE_STYLE, OP_KIND, terrainProps, UNIT_KINDS, UNIT_STATUS } from "../src/core/constants.ts";
import { inFrame, mapFrame } from "../src/core/frame.ts";
import { distKm, geoLon, shortLon } from "../src/core/geo.ts";
import { marchIssues } from "../src/core/march.ts";
import { paintCellSet, paintStep } from "../src/core/territory.ts";
import { phasesOf } from "../src/core/time.ts";
import { tget } from "../src/core/util.ts";
import { OLD_KINDS } from "../src/core/oldunits.ts";
import { marchLegs, unitArm, unitLegs } from "../src/core/units.ts";
import { validateWorld } from "../src/core/validate.ts";
import { KEYS, OLD_KEYS, keyHint, nearest, type Kind } from "./keys.ts";
import { cellOf, heightM, isWater, sayWhen, type Scene } from "./scene.ts";
import type { Edge, Op, Timed } from "../src/core/types.ts";

/** error＝写的东西画不出来或整个意思不对；warn＝多半不是本意；note＝知道一下就行 */
export type Level = "error" | "warn" | "note";
export interface Finding { level: Level; path: string; msg: string }
type Rec = Record<string, unknown>;
const isObj = (x: unknown): x is Rec => !!x && typeof x === "object" && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && isFinite(x);
const list = (x: unknown): Rec[] => Array.isArray(x) ? x.filter(isObj) : [];
const called = (o: Rec): string => { const n = o.名称 ?? o.id; return typeof n === "string" && n ? `「${n}」` : ""; };
const PINS = ["nw", "ne", "sw", "se"];
/** 同一种毛病至多逐条说这么多，再多合成一句 */
const PER_KIND = 8;

/** 结构与名字：只看原始 JSON，不需要地形 */
export function lintShape(raw: unknown): Finding[] {
  const out: Finding[] = [];
  if (!isObj(raw)) return out;
  const say = (level: Level, path: string, msg: string): void => { out.push({ level, path, msg }); };
  const keys = (path: string, o: Rec, kind: Kind): void => {
    for (const k of Object.keys(o)) {
      if (Object.hasOwn(KEYS[kind], k)) continue;
      const now = tget(OLD_KEYS[kind] || {}, k);
      if (now) { say("note", path ? `${path}.${k}` : k, `旧写法：打开时换成「${now}」`); continue; }
      const hint = keyHint(kind, k), lost = kind === "world" && Array.isArray(o[k]) && (o[k] as unknown[]).length > 0;
      say(lost ? "error" : "warn", path ? `${path}.${k}` : k, `不认得的键${lost ? `，里面的 ${(o[k] as unknown[]).length} 项都不会出现` : "，写了不起作用"}${hint && !(hint in o) ? `。是不是想写「${hint}」？` : hint ? `（已经有「${hint}」了）` : kind === "node" || kind === "edge" ? "。自己加的属性写进「字段」" : ""}`);
    }
  };
  const oneOf = (level: Level, path: string, v: unknown, all: readonly string[], what: string): void => {
    if (v == null || (typeof v === "string" && all.includes(v))) return;
    const h = nearest(String(v), all);
    say(level, path, `${what} ${JSON.stringify(v)} 不认得${h ? `，是不是 ${h}？` : ""}。可以写：${all.join(" ")}`);
  };
  const op = (p: string, o: Rec): void => { keys(p, o, "op"); oneOf("error", `${p}.kind`, o.kind ?? "（没写）", Object.keys(OP_KIND), "作战线的 kind"); };
  keys("", raw, "world");
  const meta = isObj(raw.meta) ? raw.meta : {}, tac = meta.mapKind === "tactical";
  keys("meta", meta, "meta");
  if (meta.mapKind != null && !tac) say("error", "meta.mapKind", `只认 "tactical"（现为 ${JSON.stringify(meta.mapKind)}）；战略图不写这个键`);
  if (isObj(meta.bbox)) keys("meta.bbox", meta.bbox, "bbox"); else say("error", "meta.bbox", "没写图幅：会按缺省范围（东经 82–130、北纬 22–54）开图");
  if (meta.calendar != null && !isObj(meta.calendar)) say("error", "meta.calendar", `要写成对象，如 {"kind":"earth"}（现为 ${JSON.stringify(meta.calendar)}，会按 12 个月 × 30 天算，日期全错）`);
  else if (isObj(meta.calendar)) { keys("meta.calendar", meta.calendar, "calendar"); oneOf("error", "meta.calendar.kind", meta.calendar.kind, ["custom", "earth"], "历法的 kind"); }
  if (meta.terrain === "snapshot" && raw.terrainSnap == null) say("error", "terrainSnap", "meta.terrain 是 snapshot，却没有地形底稿：整幅会是一片平原。用 new --heights 生成，或把 meta.terrain 改成 plain");
  if (meta.marchVer == null) say("note", "meta.marchVer", "没写：行军按旧口径算，难走的地不多算时间。新图写 3");
  list(meta.phases).forEach((p, i) => keys(`meta.phases[${i}]`, p, "phase"));
  list(meta.waters).forEach((q, i) => keys(`meta.waters[${i}]`, q, "water"));
  list(raw.factions).forEach((f, i) => {
    const p = `factions[${i}]`;
    keys(p, f, "faction");
    list(f.owners).forEach((o, j) => keys(`${p}.owners[${j}]`, o, "owner"));
    list(f.paint).forEach((L, j) => { keys(`${p}.paint[${j}]`, L, "paint"); if (isObj(L.runs)) keys(`${p}.paint[${j}].runs`, L.runs, "runs"); });
  });
  list(raw.nodes).forEach((n, i) => {
    const p = `nodes[${i}]`;
    keys(p, n, "node");
    if (n.type == null) say("error", `${p}.type`, `地点${called(n)}没写类型`); else if (!tget(NODE_STYLE, n.type)) oneOf("error", `${p}.type`, n.type, Object.keys(NODE_STYLE), "地点类型");
    if (n.type === "event") { oneOf("warn", `${p}.evtype`, n.evtype, Object.keys(EVENT_TYPES), "事件子类"); if (!isNum(n.year)) say("error", `${p}.year`, `事件点${called(n)}没有数字的 year：时间线上不会有它`); }
    if (n.pin != null) { if (n.type !== "label") say("warn", `${p}.pin`, "只有标注（type: label）能钉在屏幕角"); else oneOf("error", `${p}.pin`, n.pin, PINS, "屏幕角"); }
    if (n.字段 != null && !isObj(n.字段)) say("warn", `${p}.字段`, "要写成 { 名字: 内容 }");
    list(n.owners).forEach((o, j) => keys(`${p}.owners[${j}]`, o, "owner"));
    list(n.ranges).forEach((o, j) => keys(`${p}.ranges[${j}]`, o, "range"));
    list(n.ops).forEach((o, j) => op(`${p}.ops[${j}]`, o));
  });
  list(raw.edges).forEach((e, i) => { keys(`edges[${i}]`, e, "edge"); oneOf("error", `edges[${i}].type`, e.type ?? "（没写）", Object.keys(EDGE_STYLE), "连线类型"); });
  list(raw.ops).forEach((o, i) => op(`ops[${i}]`, o));
  list(raw.decor).forEach((o, i) => keys(`decor[${i}]`, o, "decor"));
  list(raw.climateZones).forEach((o, i) => { keys(`climateZones[${i}]`, o, "zone"); oneOf("error", `climateZones[${i}].climate`, o.climate, Object.keys(CLIMATE), "气候档"); });
  oneOf("error", "meta.climate", meta.climate, Object.keys(CLIMATE), "气候档");
  list(raw.terrainOverrides).forEach((o, i) => {
    keys(`terrainOverrides[${i}]`, o, "terrain");
    if (!isValidTerrain(String(o.t))) say("error", `terrainOverrides[${i}].t`, `地形 ${JSON.stringify(o.t ?? null)} 不认得。写「地貌」或「地貌/生态」：地貌 ${LANDFORM_ORDER.join(" ")}，生态 ${ECO_ORDER.slice(1).join(" ")}`);
  });
  list(raw.heightOverrides).forEach((o, i) => keys(`heightOverrides[${i}]`, o, "height"));
  const olds = new Set<string>();
  list(raw.units).forEach((u, i) => {
    const p = `units[${i}]`, live = Object.keys(UNIT_STATUS).filter(k => !UNIT_STATUS[k].old);
    keys(p, u, "unit");
    const old = tget(OLD_KINDS, u.kind);
    if (old) olds.add(old.名);
    else if (!tget(UNIT_KINDS, u.kind)) oneOf("error", `${p}.kind`, u.kind ?? "（没写）", Object.keys(UNIT_KINDS), "兵种");
    if (u.gearT != null) oneOf("error", `${p}.gearT`, u.gearT, Object.keys(GEAR_TYPES), "装备类型");
    if (!list(u.track).length) say("error", `${p}.track`, `部队${called(u)}没有航点：图上不会出现。至少写一个 { t, lon, lat }`);
    list(u.track).forEach((q, j) => {
      keys(`${p}.track[${j}]`, q, "track");
      if (q.st !== "standoff") oneOf("error", `${p}.track[${j}].st`, q.st, live, "部队状态");
      if (q.facing != null && !isNum(q.facing)) say("error", `${p}.track[${j}].facing`, `朝向要写度数：正北 0、正东 90、顺时针（现为 ${JSON.stringify(q.facing)}）`);
    });
  });
  if (olds.size) say("note", "units", `有旧兵种（${[...olds].join("、")}）：打开时换成现在的六类，速度、火力与视野照旧`);
  return out;
}

const overlap = (a: Timed, b: Timed): boolean => Math.max(a.since ?? -Infinity, b.since ?? -Infinity) < Math.min(a.until ?? Infinity, b.until ?? Infinity);
/** 至少这么多公里的路压着水才说；逆着爬至少这么多米、又占全程落差这么大一份才说河倒流 */
const ROAD_WET_KM = 5, RIVER_UP_M = 60, RIVER_UP_SHARE = 0.12;

/** 位置、时刻与图面：要地形。s 的时刻只影响带时段的地形；raw 给出原件，航点按它的次序报下标（清洗时按时刻排过） */
export function lintScene(s: Scene, raw?: unknown): Finding[] {
  const out: Finding[] = [], { w, g, tac } = s, meta = w.meta, F = mapFrame(meta);
  const say = (level: Level, path: string, msg: string): void => { out.push({ level, path, msg }); };
  const kmOf = (a: readonly number[], b: readonly number[]): number => distKm(meta, a[0], a[1], b[0], b[1]);
  const typeAt = (lon: number, lat: number): string | null => { const q = cellOf(g, lon, lat); return q ? g.cells[q[0]][q[1]] : null; };
  const wet = (lon: number, lat: number): boolean => { const t = typeAt(lon, lat); return !!t && isWater(t); };
  const frame = `经度 ${+geoLon(meta, F.lonMin).toFixed(3)}–${+geoLon(meta, F.lonMax).toFixed(3)}、纬度 ${F.latMin}–${F.latMax}`;
  const outside = (path: string, who: string, lon: number, lat: number): boolean => {
    if (!isNum(lon) || !isNum(lat) || inFrame(F, lon, lat)) return false;
    const real = meta.lonRef && inFrame(F, meta.lonRef.lon + (lon - meta.lonRef.lon) * meta.lonRef.k, lat);
    say("error", path, `${who}在图幅外（${lon}, ${lat}；图幅 ${frame}），看不见${inFrame(F, lat, lon) ? "。经纬度写反了？" : real ? "。这张图的经度压过，写进存档前要换算（见 xy 命令）" : ""}`);
    return true;
  };
  /** 从一点往外找最近的水，至多 max 格；找不到＝null */
  const toWater = (lon: number, lat: number, max: number): number | null => {
    const q = cellOf(g, lon, lat);
    if (!q) return null;
    let best = Infinity;
    for (let r = Math.max(0, q[0] - max); r <= Math.min(g.rows - 1, q[0] + max); r++) for (let c = Math.max(0, q[1] - max); c <= Math.min(g.cols - 1, q[1] + max); c++)
      if (isWater(g.cells[r][c])) best = Math.min(best, kmOf([lon, lat], [g.bb.lonMin + (c + 0.5) * g.step, g.bb.latMin + (r + 0.5) * g.step]));
    return isFinite(best) ? best : null;
  };
  const cellKm = kmOf([g.bb.lonMin, (F.latMin + F.latMax) / 2], [g.bb.lonMin, (F.latMin + F.latMax) / 2 + g.step]);

  /* 时刻：战术图用日戳、战略图用年，混了就差出几百年 */
  const year = meta.battleYear, home = tac && isNum(year) ? yearSpanT(s.cal, year) : null;
  const badTime = (t: unknown): string | null => {
    if (!isNum(t)) return null;
    if (home && (t < home[0] - 3 * s.cal.dpy || t > home[1] + 3 * s.cal.dpy)) return `${t} 折成日期是 ${sayWhen(s, t)}，离战役年份 ${year} 太远。战术图的时刻是日戳，${year} 年从 ${home[0]} 起；用 date 命令换算`;
    return !tac && Math.abs(t) > 100000 ? `${t} 当成年份太大。战略图的时刻是年，不是日戳` : null;
  };
  const timed = (path: string, o: object, ks: readonly string[]): void => { for (const k of ks) { const b = badTime((o as Rec)[k]); if (b) say("error", `${path}.${k}`, b); } };
  if (tac && !isNum(year)) say("warn", "meta.battleYear", "战术图没写年份：时间轴的缺省范围定不下来");
  phasesOf(meta).forEach((p, i) => { const b = badTime(p.t); if (b) say("error", `meta.phases[${i}].t`, b); else if (p.t < s.range.min || p.t > s.range.max) say("warn", `meta.phases[${i}].t`, `相位「${p.名称 || ""}」在时间轴外（${sayWhen(s, s.range.min)}–${sayWhen(s, s.range.max)}），跳不过去`); });
  (meta.waters || []).forEach((q, i) => {
    const p = `meta.waters[${i}]`, who = `水${q.名称 ? `「${q.名称}」` : ""}`;
    if (!outside(p, who, q.lon, q.lat) && !wet(q.lon, q.lat)) say("warn", p, `${who}的位置（${q.lon}, ${q.lat}）不在水上，不起作用`);
  });

  w.nodes.forEach((n, i) => {
    const p = `nodes[${i}]`, who = `${n.type === "label" ? "标注" : n.type === "event" ? "事件点" : "地点"}「${(n.名称 || n.id || "").split("\n")[0]}」`;
    timed(p, n, ["since", "until", "year"]);
    (n.owners || []).forEach((o, j) => timed(`${p}.owners[${j}]`, o, ["since", "until"]));
    if (n.pin || outside(p, who, n.lon, n.lat)) return;
    if (n.type === "label" || n.type === "event") return;
    if (n.type === "port") {
      const lim = Math.max(3, Math.ceil(10 / cellKm)), d = toWater(n.lon, n.lat, lim);
      if (d == null) say("warn", p, `港口${who.slice(2)}周围 ${Math.round(lim * cellKm)} km 内没有水`);
      else if (wet(n.lon, n.lat) && [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [-1, -1], [1, -1], [-1, 1]].every(([a, b]) => wet(n.lon + a * g.step, n.lat + b * g.step))) say("warn", p, `港口${who.slice(2)}落在水里，四周都是水`);
    } else if (!["special", "resource", "ford", "bridge", "site"].includes(n.type) && wet(n.lon, n.lat)) say("warn", p, `${who}落在水里`);
  });
  const spots = new Map<string, number>();
  w.nodes.forEach((n, i) => {
    if (n.type === "label" || n.pin) return;
    const same = w.nodes.findIndex(v => v.type !== "label" && !v.pin && Math.abs(v.lon - n.lon) < 1e-4 && Math.abs(v.lat - n.lat) < 1e-4 && overlap(n, v));
    if (same < i) { say("warn", `nodes[${i}]`, `「${n.名称 || n.id}」和「${w.nodes[same].名称 || w.nodes[same].id}」的坐标一模一样，图上只看得清一个：挪开一点`); return; }
    if (n.type === "event") return;
    const q = cellOf(g, n.lon, n.lat), k = q ? q.join() : "";
    const j = k ? spots.get(k) : undefined;
    if (j != null && overlap(n, w.nodes[j])) say("note", `nodes[${i}]`, `「${n.名称 || n.id}」和「${w.nodes[j].名称 || w.nodes[j].id}」在同一格里，记号会叠住`); else if (k) spots.set(k, i);
  });

  /* 连线 */
  const byId = new Map(w.nodes.map(n => [n.id, n]));
  const ptsOf = (e: Edge): [number, number][] => {
    if (e.pts && e.pts.length >= 2) return e.pts;
    const a = byId.get(e.from || ""), b = byId.get(e.to || "");
    return a && b ? [[a.lon, a.lat], [b.lon, b.lat]] : [];
  };
  /** 沿折线每半格取一点；球面图上跨 180° 的走短边（画出来的就是那一边） */
  const walk = (pts: [number, number][]): [number, number][] => pts.flatMap((q, k): [number, number][] => {
    if (!k) return [q];
    const p = pts[k - 1], dx = g.wrap ? shortLon(q[0] - p[0]) : q[0] - p[0], n = Math.min(4000, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(q[1] - p[1])) / (g.step / 2))));
    return Array.from({ length: n }, (_, t) => [p[0] + dx * (t + 1) / n, p[1] + (q[1] - p[1]) * (t + 1) / n]);
  });
  const water = w.edges.filter(e => e.type === "river").map(e => ({ e, pts: ptsOf(e) }));
  let named = 0;
  w.edges.forEach((e, i) => {
    const p = `edges[${i}]`, pts = ptsOf(e), who = `${EDGE_STYLE[e.type]?.名 || "连线"}${e.名称 ? `「${e.名称}」` : ""}`;
    timed(p, e, ["since", "until"]);
    if (e.名称 && !e.gen) named++;
    if (e.from && e.from === e.to) say("warn", p, `${who}的起点和终点是同一个地点`);
    if (pts.length < 2 || e.gen) return;
    const off = pts.filter(q => !inFrame(F, q[0], q[1])).length;
    if (off === pts.length) { say("error", p, `${who}整条在图幅外（图幅 ${frame}）${pts.every(q => inFrame(F, q[1], q[0])) ? "。经纬度写反了？" : ""}`); return; }
    const way = walk(pts);
    if (e.type === "road" || e.type === "rail") {
      let km = 0, at: [number, number] | null = null;
      for (let k = 1; k < way.length; k++) if (wet(way[k][0], way[k][1])) { km += kmOf(way[k - 1], way[k]); at ||= way[k]; }
      if (km >= Math.max(ROAD_WET_KM, 2 * cellKm)) say("warn", p, `${who}有 ${Math.round(km)} km 压在水上，从 ${+geoLon(meta, at![0]).toFixed(3)}, ${+at![1].toFixed(3)} 起`);
    }
    if (e.type === "river") {
      let lo = Infinity, hi = -Infinity, up = 0, at: [number, number] = way[0];
      for (const q of way) { if (!cellOf(g, q[0], q[1]) || toWater(q[0], q[1], 1) != null) continue; /* 挨着水的格，高程里掺着湖底 */ const h = heightM(s, q[0], q[1]); if (h > hi) hi = h; if (h < lo) lo = h; else if (h - lo > up) { up = h - lo; at = q; } }
      if (up > Math.max(RIVER_UP_M, RIVER_UP_SHARE * (hi - lo))) say("warn", p, `${who}在 ${+geoLon(meta, at[0]).toFixed(3)}, ${+at[1].toFixed(3)} 附近比上游高出 ${Math.round(up)} m：画线方向应是上游到下游，或者河道没有落在谷里`);
      const end = pts[pts.length - 1], reach = 3 * g.step;
      const near = water.filter(o => o.e !== e).map(o => ({ o, km: Math.min(...o.pts.slice(1).map((b, k) => segDist(end, o.pts[k], b))) * cellKm / g.step - (o.e.widthM || 0) / 2000 })).sort((a, b) => a.km - b.km)[0];
      const ends = !inFrame(F, end[0], end[1]) || end[0] - F.lonMin < reach || F.lonMax - end[0] < reach || end[1] - F.latMin < reach || F.latMax - end[1] < reach || (toWater(end[0], end[1], 3) != null)
        || (near && near.km < 3 * cellKm);
      if (!ends) say("note", p, `${who}的末端没有接上海、湖、别的河或图边`);
      else if (near && near.km > Math.max(cellKm / 4, 0.03) && near.km < 3 * cellKm && toWater(end[0], end[1], 1) == null) say("note", p, `${who}的末端离「${near.o.e.名称 || "另一条河"}」的水面还差 ${near.km < 1 ? `${Math.round(near.km * 1000)} m` : `${near.km.toFixed(1)} km`}，放大能看见缺口：把末端挪到那条河的中线上`);
    }
  });
  if (named) say("note", "edges", `有 ${named} 条连线写了名称：名称只在点开时看得到，不画在图上。要写在图上，另加一个 type 为 label 的地点`);

  /* 作战线 */
  const ops = (path: string, a: Op[] | undefined): void => (a || []).forEach((o, i) => {
    const p = `${path}[${i}]`;
    timed(p, o, ["since", "until"]);
    if (o.pts.length && o.pts.every(q => !inFrame(F, q[0], q[1]))) say("error", p, `${OP_KIND[o.kind]?.名 || "作战线"}整条在图幅外（图幅 ${frame}）`);
  });
  ops("ops", w.ops);
  if (!tac && (w.ops || []).length) say("warn", "ops", "顶层的 ops 是战术图用的；战略图的作战线写在战役事件点的 ops 里");
  if (tac) (w.ops || []).forEach((o, i) => { if (o.kind === "attack") say("warn", `ops[${i}].kind`, "攻势线是战略图的画法，战术图里画得出来但改不了；用部队的航点，或 trail 轨迹"); });
  w.nodes.forEach((n, i) => ops(`nodes[${i}].ops`, n.ops));

  /* 派系与疆域 */
  const pd = paintStep(meta), sets = w.factions.map(f => (f.paint || []).map(L => paintCellSet(L, g.bb, pd)));
  w.factions.forEach((f, i) => {
    const p = `factions[${i}]`, L = f.paint || [], own = L.some((_, j) => sets[i][j].size), used = w.factions.some(x => (x.owners || []).some(o => o.faction === f.id)) || w.nodes.some(n => n.faction === f.id || (n.owners || []).some(o => o.faction === f.id)) || (w.units || []).some(u => u.faction === f.id || u.track.some(q => q.faction === f.id));
    timed(p, f, ["since", "until"]);
    (f.owners || []).forEach((o, j) => timed(`${p}.owners[${j}]`, o, ["since", "until"]));
    L.forEach((x, j) => { timed(`${p}.paint[${j}]`, x, ["since", "until"]); if (!sets[i][j].size) say("warn", `${p}.paint[${j}]`, `派系「${f.名称 || f.id}」的这一层疆域是空的`); });
    if (!own && !used && !(f.territory || []).length) say("note", p, `派系「${f.名称 || f.id}」没有疆域、据点和部队，图上看不到`);
    for (let a = 0; a < L.length; a++) for (let b = a + 1; b < L.length; b++) if (overlap(L[a], L[b]) && touches(sets[i][a], sets[i][b], Math.ceil(Math.max(L[a].runs?.pd || pd, L[b].runs?.pd || pd) / pd - 1e-6)))
      say("warn", `${p}.paint[${b}]`, `派系「${f.名称 || f.id}」的第 ${a} 层和第 ${b} 层同时生效又挨着：两层之间会画出一道国界。同一时段的疆域并成一层，每个时段各写一整份`);
  });
  for (let i = 0; i < w.factions.length; i++) for (let j = i + 1; j < w.factions.length; j++) {
    let n = 0;
    (w.factions[i].paint || []).forEach((A, a) => (w.factions[j].paint || []).forEach((B, b) => { if (overlap(A, B)) for (const k of sets[i][a]) if (sets[j][b].has(k)) n++; }));
    if (n > 20) say("warn", `factions[${j}].paint`, `「${w.factions[i].名称 || w.factions[i].id}」和「${w.factions[j].名称 || w.factions[j].id}」的疆域在同一时段叠了 ${n} 格`);
  }

  /* 部队 */
  (w.units || []).forEach((u, i) => {
    const p = `units[${i}]`, who = `部队「${u.名称 || u.id}」`, land = unitArm(u) === "land", sea = unitArm(u) === "water";
    timed(p, u, ["since", "until"]);
    const src = list(isObj(raw) ? list(raw.units)[i]?.track : null), order = src.map((_, k) => k).sort((a, b) => (src[a].t as number) - (src[b].t as number));
    const at = (j: number): string => `${p}.track[${order.length === u.track.length ? order[j] : j}]`;
    u.track.forEach((q, j) => {
      timed(at(j), q, ["t"]);
      if (outside(at(j), `${who}的航点`, q.lon, q.lat) || !cellOf(g, q.lon, q.lat)) return;
      if (land && wet(q.lon, q.lat)) say("warn", at(j), `${who}走陆路，这个航点却在水里`);
      if (sea && !terrainProps(typeAt(q.lon, q.lat)!).water) say("warn", at(j), `${who}走水路，这个航点却在陆上（船走得了海、湖、沿海和沼泽，河不在地形格里）`);
    });
    if (tac && u.track.length > 1) {
      const legs = meta.marchVer ? marchLegs(meta, g, s.roads, u) : unitLegs(meta, g, s.roads, u);
      for (const m of marchIssues(meta, g, u, legs, s.cal.hpd)) say("warn", at(m.i), `${who} ${sayWhen(s, m.t0)} → ${sayWhen(s, m.t1)}：${m.faults.map(f => f.text).join("；")}`);
    }
  });

  /* 地形 */
  if (meta.terrain === "plain" && !(w.heightOverrides || []).length && meta.erode !== "none") say("note", "meta.erode", "整幅从平原画起时，侵蚀会在平地上刻出一道道斜沟；不想要就写 erode: \"none\"");
  const ts = home ? [...(w.units || []).flatMap(u => u.track.map(q => q.t)), ...(meta.span || [])].filter(t => !badTime(t)) : [];
  if (home && ts.length && ts.every(t => t < home[0] || t > home[1])) say("warn", "meta.battleYear", `战役年份写的是 ${year}，部队和时间轴却都在 ${sayWhen(s, ts[0])} 前后`);
  return out;
}

function segDist(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
/** 两层格子（"列,行"）有没有挨着或叠着；n＝隔几格算挨着（疆域的格子比地形格粗时大于 1） */
function touches(a: Set<string>, b: Set<string>, n: number): boolean {
  const [s, t] = a.size < b.size ? [a, b] : [b, a];
  for (const k of s) {
    const [x, y] = k.split(",").map(Number);
    if (t.has(k)) return true;
    for (let d = 1; d <= n; d++) if (t.has(`${x + d},${y}`) || t.has(`${x - d},${y}`) || t.has(`${x},${y + d}`) || t.has(`${x},${y - d}`)) return true;
  }
  return false;
}

/** 同一路径上两份检查都说了的只留这一份的说法；同一种毛病太多时合成一句 */
export function merge(all: Finding[]): Finding[] {
  const seen = new Set<string>(), kinds = new Map<string, number>(), out: Finding[] = [];
  for (const f of all) {
    if (f.path && seen.has(f.path + f.level)) continue;
    seen.add(f.path + f.level);
    const k = f.level + f.path.replace(/\d+/g, "#"), n = (kinds.get(k) || 0) + 1;
    kinds.set(k, n);
    if (n <= PER_KIND) out.push(f);
  }
  for (const [k, n] of kinds) if (n > PER_KIND) out.push({ level: k.startsWith("error") ? "error" : k.startsWith("warn") ? "warn" : "note", path: k.replace(/^(error|warn|note)/, "").replace(/#/g, "*"), msg: `同样的问题还有 ${n - PER_KIND} 处` });
  const rank = { error: 0, warn: 1, note: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

/** 存档校验的结论换成同一种样子：打不开的是错，其余是提醒 */
export function fromValidate(raw: unknown): { ok: boolean; found: Finding[] } {
  const v = validateWorld(raw);
  return { ok: v.ok, found: [...v.fatal.map(x => ({ level: "error" as const, ...x })), ...v.warnings.map(x => ({ level: "warn" as const, ...x }))] };
}
