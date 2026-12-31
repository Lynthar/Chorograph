/* chorograph 命令行：给脚本与 agent 用。读写的是网页导出的同一种 JSON，地形、寻路与行军用的是同一份代码。
   退出码：0 正常 · 1 检查出错误 · 2 用法不对或做不成 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { yearSpanT } from "../src/core/calendar.ts";
import { TPL_ORDER, templateTerrain } from "../src/core/battlefield.ts";
import { ARM_NAME, isValidTerrain, LANDFORM_ORDER, ECO_ORDER, SPEEDS, terrainProps } from "../src/core/constants.ts";
import { DEM_CELLS, demBlankWorld, demExtIssue, demGridN, demTacSide, extKm } from "../src/core/demimport.ts";
import { bedDepth, waterSurface } from "../src/core/elev.ts";
import { mapFrame, inFrame } from "../src/core/frame.ts";
import { distKm, geoLon, kmPerDeg, lonCos, mapLon, shortLon } from "../src/core/geo.ts";
import { fitGridN, gridGeom } from "../src/core/grid.ts";
import { fmtDur, RIVER_FREE, tierNeed } from "../src/core/march.ts";
import { computeMarch, computeRoute, shoalCells, withShoals, type MarchRoute } from "../src/core/route.ts";
import { scaleProfile } from "../src/core/scale.ts";
import { eachPaintCenter } from "../src/core/territory.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import { activeAt, ownerAt, paintLayersAt } from "../src/core/time.ts";
import { tget } from "../src/core/util.ts";
import { marchLegs, unitFactionAt, unitKind, unitLegs, unitPos, unitStateAt, unitStrengthAt } from "../src/core/units.ts";
import { waterName } from "../src/core/waters.ts";
import { blankWorld } from "../src/core/world.ts";
import type { Arm, CalendarCfg, GenStyle, World } from "../src/core/types.ts";
import { asset } from "./assets.ts";
import { parsePoly, polyRuns, runsToStamps, sameSide } from "./fill.ts";
import { ascBox, ascShort, COVER_CODE, fillHeights, readAsc } from "./heights.ts";
import { fromValidate, lintScene, lintShape, merge, type Finding } from "./lint.ts";
import { cellOf, heightM, isWater, Oops, openWorld, parseWhen, readJson, sayWhen, sceneAt, spotOf, whenIn, type MapFile, type Scene } from "./scene.ts";
import { shapeWorld } from "./shape.ts";
import { checkShape, gapReport } from "./shapefile.ts";
import { findApp, shoot } from "./shot.ts";

type Opts = Record<string, string[]>;
interface Cmd { use: string; what: string; opts: Record<string, string>; more?: string; run(args: string[], o: Opts): void | Promise<void> }
const dash = (k: string): string => (k === "o" ? "-" : "--") + k;
/* 输出接到 head 之类只读几行的命令，读的那头先关了：安静收场，不抛 */
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; process.exit(); });
const print = (s = ""): void => { process.stdout.write(s + "\n"); };
const one = (o: Opts, k: string): string | undefined => o[k]?.[o[k].length - 1];
const has = (o: Opts, k: string): boolean => !!o[k];
/** @throws {Oops} 不是数 */
const num = (o: Opts, k: string): number | undefined => {
  const s = one(o, k);
  if (s == null) return undefined;
  const v = Number(s);
  if (s.trim() === "" || !isFinite(v)) throw new Oops(`--${k} 要一个数（现为「${s}」）`);
  return v;
};
/** @throws {Oops} 不是「数,数」 */
const pair = (o: Opts, k: string): [number, number] | undefined => {
  const s = one(o, k);
  if (s == null) return undefined;
  const v = s.split(/[,，]/).map(Number);
  if (v.length !== 2 || !v.every(isFinite)) throw new Oops(`--${k} 写成「数,数」（现为「${s}」）`);
  return [v[0], v[1]];
};
/** 选项取值限在几个词里 @throws {Oops} */
const pick = <T extends string>(o: Opts, k: string, all: readonly T[]): T | undefined => {
  const s = one(o, k);
  if (s != null && !all.includes(s as T)) throw new Oops(`--${k} 只能是 ${all.join(" / ")}（现为「${s}」）`);
  return s as T | undefined;
};
const json = (o: Opts, v: unknown): boolean => { if (has(o, "json")) print(JSON.stringify(v, null, 1)); return has(o, "json"); };
const need = (args: string[], n: number, use: string): void => { if (args.length < n) throw new Oops(`少了参数。用法：chorograph ${use}`); };
const load = (f: string): MapFile & { raw: unknown } => { const raw = readJson(f); return { ...openWorld(structuredClone(raw)), raw }; };
/** 存盘的样子：meta 一行一键，各表一行一个对象——好用文本工具改，也好比对 */
export function pretty(w: unknown): string {
  const line = (v: unknown): string => JSON.stringify(v), o = w as Record<string, unknown>;
  const body = Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => {
    if (Array.isArray(v)) return `${line(k)}: [${v.length ? "\n  " + v.map(line).join(",\n  ") + "\n" : ""}]`;
    if (k === "meta" && v && typeof v === "object") return `${line(k)}: {\n  ${Object.entries(v).filter(([, x]) => x !== undefined).map(([a, x]) => `${line(a)}: ${line(x)}`).join(",\n  ")}\n}`;
    return `${line(k)}: ${line(v)}`;
  });
  return `{\n${body.join(",\n")}\n}\n`;
}
/** 这条路跨过哪几条河（按图上画的河线），没起名的写「无名河」。铺满一圈的球面图上路线的经度接着往外数，河段先挪到路边上那一周再比 */
function riversCrossed(w: World, wrap: boolean, path: [number, number][], T: number): string[] {
  const by = (x: number, to: number): number => wrap ? to + shortLon(x - to) : x, side = (p: number[], q: number[], r: number[]): boolean => (q[0] - p[0]) * (r[1] - p[1]) > (q[1] - p[1]) * (r[0] - p[0]);
  return w.edges.filter(e => e.type === "river" && activeAt(e, T) && (e.pts || []).some((d, j, all) => j > 0 && path.some((b, i) => {
    if (!i) return false;
    const a = path[i - 1], c = [by(all[j - 1][0], a[0]), all[j - 1][1]], e = [by(d[0], c[0]), d[1]];
    return side(a, b, c) !== side(a, b, e) && side(c, e, a) !== side(c, e, b);
  }))).map(e => e.名称 || "无名河");
}
/** 给人看的样例：长串的数与成百上千条的涂改只留开头，注明略去多少 */
function brief(s: string): string {
  const w = JSON.parse(s) as Record<string, unknown>;
  const cut = Object.entries(w).filter(([, v]) => Array.isArray(v) && v.length > 40).map(([k, v]) => { const n = (v as unknown[]).length; w[k] = (v as unknown[]).slice(0, 4); return `${k} 只列了前 4 条，共 ${n} 条`; });
  return pretty(w).trim().replace(/((?:-?[\d.]+,){24})(?:-?[\d.]+,){12,}(?:-?[\d.]+)/g, (m, a: string) => `${a} …略 ${m.split(",").length - 24} 个数… `)
    .replace(/((?:\[-?[\d.]+,-?[\d.]+\],){8})(?:\[-?[\d.]+,-?[\d.]+\],?){4,}/g, (m, a: string) => `${a} …略 ${m.split("],").length - 8} 个点… `) + `\n\n（${[...cut, "长串的数与点略去了"].join("；")}。完整的用 -o 写到文件）`;
}
/** @throws {Oops} 文件已在而没说 --force */
const save = (file: string, w: unknown, force: boolean): void => {
  if (!force && existsSync(file)) throw new Oops(`${file} 已经有了。要盖掉就加 --force`);
  writeFileSync(file, pretty(w));
};
const today = (): string => new Date().toISOString().slice(0, 10);
const km = (v: number): string => v >= 100 ? `${Math.round(v)} km` : `${+v.toFixed(1)} km`;
const lonOut = (w: World, x: number): number => +geoLon(w.meta, x).toFixed(4);
const armOf = (o: Opts): Arm => pick(o, "arm", ["land", "water", "air"] as const) || "land";
const ownerNames = (s: Scene, lon: number, lat: number): string[] => {
  const q = cellOf(s.g, lon, lat), half = s.g.step * 0.51;
  if (!q) return [];
  const x = s.g.bb.lonMin + (q[1] + 0.5) * s.g.step, y = s.g.bb.latMin + (q[0] + 0.5) * s.g.step;
  return s.w.factions.filter(f => activeAt(f, s.T) && paintLayersAt(f, s.T).some(L => { let hit = false; eachPaintCenter(L, s.g.bb, (a, b) => { if (Math.abs(a - x) < half && Math.abs(b - y) < half) hit = true; }); return hit; })).map(f => f.名称 || f.id);
};

const WHEN = "时刻：战略图「1100」「1100-3」，战术图「383-12-9」「383-12-9 14:30」；不写＝打开这张图时停的那一刻";
const NEW_OPTS = {
  o: "写到哪个文件（必填）", force: "盖掉已有的文件", name: "图名", heights: "高程文件（.asc，米）：地形照它来", cover: `地面码文件（.asc，和高程一样大）：${COVER_CODE}`, seed: "种子", relief: "起伏强弱 0–1",
  "calendar-earth": "用真实公历", era: "架空历法的纪元前缀", climate: "气候档"
};
const calendarOf = (o: Opts): CalendarCfg | undefined => has(o, "calendar-earth") ? { kind: "earth" } : one(o, "era") != null ? { era: one(o, "era") } : undefined;

/** 换过地形之后要提醒的：图上原有的涂改还盖在上面 */
const saidOver = (w: World): void => { if ((w.terrainOverrides || []).length || (w.heightOverrides || []).length) print("说明　图上原有的地貌与高程涂改还在，盖在新地形上面"); };
/** shape 图.json --heights：只把地形底稿换成另一份高程，图幅与网格照旧 @throws {Oops} */
function swapHeights(file: string | undefined, spec: string | undefined, o: Opts): void {
  if (!file) throw new Oops("少了参数。用法：chorograph shape 图.json --heights 新高程.asc");
  if (spec) throw new Oops("地形.json 和 --heights 写一样就行");
  if (!has(o, "heights")) throw new Oops("--cover 要和 --heights 一起用");
  if (has(o, "seed")) throw new Oops("--seed 是照描述摆地形用的，高程文件没有种子");
  const raw = readJson(file) as World, m = openWorld(structuredClone(raw)), asc = readAsc(one(o, "heights")!), cover = one(o, "cover") ? readAsc(one(o, "cover")!) : null;
  if (m.w.meta.terrain === "auto") throw new Oops("这张图的地形是自动生成的，河跟着它长。用 new --heights 另建一张");
  const short = ascShort(m.w, asc);
  if (short) throw new Oops(`高程文件盖不满这张图，没有动。${short}`);
  const st = fillHeights(m.w, asc, cover), g = gridGeom(m.w.meta), out = one(o, "o") || file, rivers = (raw.edges || []).filter(e => e.type === "river").length;
  Object.assign(raw, { terrainSnap: m.w.terrainSnap, meta: m.w.meta });
  writeFileSync(out, pretty(raw));
  print(`已写 ${out}：海 ${Math.round(st.sea / st.cells * 100)}%，湖 ${Math.round(st.lake / st.cells * 1000) / 10}%，网格照旧 ${g.cols}×${g.rows}`);
  saidOver(m.w);
  if (rivers) print(`说明　图上的 ${rivers} 条河没有动，新地形的河谷要是挪了地方，得跟着改`);
}

const CMDS: Record<string, Cmd> = {
  format: {
    use: "format [哪一节]", what: "存档格式说明：每种对象有哪些键、能写哪些值。只想看一节就写上标题里的几个字，如 format 部队", opts: {},
    run([part]) {
      const all = asset("format.md").replace(/\r\n/g, "\n").replace(/<!-- .*? -->\n?/g, "");
      if (!part) { print(all); return; }
      const secs = all.split(/^(?=##+ )/m), hit = secs.filter(s => s.split("\n")[0].toLowerCase().includes(part.toLowerCase()));
      if (!hit.length) {   // 标题里没有就找正文：带这个词的段落，连同它引出的那张表
        const ps = all.split(/\n\n+/), has1 = (p: string): boolean => p.toLowerCase().includes(part.toLowerCase());
        const led = ps.flatMap((p, i) => (/[：:]$/.test(p) && has1(p) ? [`${p}\n\n${ps[i + 1]}`] : []));   // 专讲它的表排在前面；别的表里只提到它的，只给那几行
        const said = ps.filter(p => has1(p) && !/[：:]$/.test(p) && !led.some(x => x.includes(p))).map(p => (p.startsWith("|") ? p.split("\n").filter((l, i) => i < 2 || has1(l)).join("\n") : p));
        if (led.length + said.length) { print([...led, ...said].join("\n\n")); return; }
      }
      if (!hit.length) throw new Oops(`说明里没有「${part}」。有这些节：${secs.slice(1).map(s => s.split("\n")[0].replace(/^#+ /, "")).join("、")}`);
      print(hit.join("").trim());
    }
  },
  example: {
    use: "example strategic|tactical|shape [-o 文件]", what: "一张能直接打开的小样例，几乎每种对象都有一个；照着改最快。shape 是一份地形描述", opts: { o: "写到文件；不写＝打印出来，长串的数略去", force: "盖掉已有的文件" },
    run([kind], o) {
      if (kind !== "strategic" && kind !== "tactical" && kind !== "shape") throw new Oops("写 example strategic（战略图：国家、年代）、example tactical（战术图：一场仗）或 example shape（地形描述）");
      const s = asset(`${kind}.json`);
      if (!has(o, "o")) { print(kind === "shape" ? s.trim() : brief(s)); return; }
      const out = one(o, "o")!;
      if (kind !== "shape") save(out, JSON.parse(s), has(o, "force"));
      else if (existsSync(out) && !has(o, "force")) throw new Oops(`${out} 已经有了。要盖掉就加 --force`);
      else writeFileSync(out, s);
      print(`已写 ${out}`);
    }
  },
  new: {
    use: "new strategic|tactical -o 文件 [选项]", what: "建一张空图，尺寸、网格与各种版本号都盖好；之后往里加东西",
    opts: { ...NEW_OPTS, bbox: "战略图的图幅：西,南,东,北（度）", flat: "战略图用平面世界（缺省是球面）", "km-per-deg": "平面图（--flat）与战术图：一度合多少公里（缺省 111.19）", radius: "球面图与战术图：星球半径（公里，缺省 6371）。和 --km-per-deg 写一个就行",
      terrain: "地形初稿：plain 空白平原（缺省）、auto 自动生成", style: "自动生成的样子：mono 单块大陆、multi 多块大陆、isles 群岛", land: "陆地占比 0–1", mountains: "山地多少 0–1", span: "时间轴的起止：战略图「1000,1200」，战术图「383-12-9,383-12-21」",
      center: "战术图的中心：经,纬", size: "战术图的边长（公里，20–1000）", year: "战术图的年份", template: `战术图照模板生成地形：${TPL_ORDER.join(" / ")}`, "real-lon": "战术图按真实经纬度算东西距离（有 --heights 时总是这样）", modern: "现代战场" },
    more: "例：new strategic -o w.json --name 沧海 --flat --km-per-deg 100 --bbox 0,0,30,20 --span 1000,1200\n    new tactical -o b.json --name 河口之战 --center 116.8,32.6 --size 80 --calendar-earth --year 383 --span 383-12-9,383-12-21 --real-lon",
    run([kind], o) {
      const tac = kind === "tactical";
      if (!tac && kind !== "strategic") throw new Oops("写 new strategic（战略图：国家、年代）或 new tactical（战术图：一场仗）");
      const out = one(o, "o");
      if (!out) throw new Oops("加 -o 文件名");
      const wrong = Object.keys(o).filter(k => (tac ? ["bbox", "flat", "style", "land", "mountains"] : ["center", "size", "year", "template", "real-lon", "modern"]).includes(k));
      if (wrong.length) throw new Oops(`${wrong.map(k => "--" + k).join("、")} 是${tac ? "战略图" : "战术图"}的选项`);
      const asc = one(o, "heights") ? readAsc(one(o, "heights")!) : null, cover = one(o, "cover") ? readAsc(one(o, "cover")!) : null;
      if (cover && !asc) throw new Oops("--cover 要和 --heights 一起用");
      const terrain = pick(o, "terrain", ["plain", "auto"] as const) || "plain", seed = num(o, "seed"), relief = num(o, "relief"), calendar = calendarOf(o), 名称 = one(o, "name") || "未命名";
      const rad = num(o, "radius"), per = num(o, "km-per-deg"), flat = has(o, "flat");
      if (rad != null && per != null) throw new Oops("--radius 和 --km-per-deg 说的是一件事，写一个");
      if (!tac && (flat ? rad : per) != null) throw new Oops(flat ? "平面图没有半径，用 --km-per-deg 写一度合多少公里" : "--km-per-deg 是平面图的，要配 --flat；球面图用 --radius 写半径");
      if ((rad ?? 1) <= 0 || (per ?? 1) <= 0) throw new Oops("--radius 与 --km-per-deg 要大于 0");
      let w: World;
      if (tac) {
        const year = num(o, "year"), R = rad ?? (per == null ? 6371 : per * 180 / Math.PI), kpd = per ?? (rad == null ? undefined : +(rad * Math.PI / 180).toFixed(4));
        if (year == null) throw new Oops("战术图要 --year（公元前 216 年写 -215）");
        if (asc) {
          const box = ascBox(asc), bad = demExtIssue(box, "tactical", R), side = Math.round(demTacSide(box, R).side), long = Math.round(Math.max(...Object.values(extKm(box, R))));
          if (bad) throw new Oops(bad);
          w = demBlankWorld(box, "tactical", 名称, today(), R, asc.cell);
          if (long > side) console.error(`注意：高程文件长 ${long} km，战术图是方的，只用了正中间 ${side} km 见方的一块。要整块就建战略图`);
          const b = blankTacticalWorld({ 名称, lon: 0, lat: 0, diaKm: side, battleYear: year, calendar, period: has(o, "modern") ? "modern" : undefined }, today());
          for (const k of ["battleYear", "tacSpan", "calendar", "period", "说明"] as const) if (b.meta[k] !== undefined) Object.assign(w.meta, { [k]: b.meta[k] });
          if (has(o, "center") || has(o, "size")) console.error("有 --heights 时图幅照高程文件来，--center 与 --size 不起作用");
        } else {
          const c = pair(o, "center"), size = num(o, "size");
          if (!c || !size) throw new Oops("战术图要 --center 经,纬 和 --size 公里（或用 --heights 给高程文件）");
          if (size < 20 || size > 1000) throw new Oops("战术图的边长在 20–1000 公里之间");
          w = blankTacticalWorld({ 名称, lon: c[0], lat: c[1], diaKm: size, kmPerDeg: kpd, battleYear: year, calendar, terrain, genSeed: seed, relief, lonRef: has(o, "real-lon"), period: has(o, "modern") ? "modern" : undefined,
            tpl: pick(o, "template", TPL_ORDER), tplSeed: seed }, today());
          if (w.meta.tpl) {
            const t = templateTerrain(w.meta, gridGeom(w.meta));
            if (!t) throw new Oops("模板地形没有生成出来，换个种子试试");
            w.terrainSnap = t.snap; w.edges = t.edges;
          } else if (has(o, "template")) throw new Oops("战场模板只到 140 公里");
        }
      } else {
        const bb = one(o, "bbox")?.split(/[,，]/).map(Number);
        if (!asc && !(bb && bb.length === 4 && bb.every(isFinite) && bb[0] < bb[2] && bb[1] < bb[3])) throw new Oops("战略图要 --bbox 西,南,东,北（或用 --heights 给高程文件）");
        const bad = asc && !flat ? demExtIssue(ascBox(asc), "strategic", rad ?? 6371) : null;
        if (bad) throw new Oops(bad);
        w = blankWorld({ 名称, worldModel: flat ? "flat" : "sphere", planetRadiusKm: rad ?? 6371, kmPerDeg: flat ? per ?? 111.19 : undefined, terrain: asc ? "snapshot" : terrain,
          bbox: asc ? ascBox(asc) : { lonMin: bb![0], latMin: bb![1], lonMax: bb![2], latMax: bb![3] }, genSeed: seed ?? (terrain === "auto" ? 1 : undefined), genVer: terrain === "auto" ? 2 : undefined,
          genStyle: terrain === "auto" ? pick(o, "style", ["mono", "multi", "isles"] as const) as GenStyle ?? "mono" : undefined, genLand: num(o, "land"), genMtn: num(o, "mountains"), relief: relief ?? 0.6, calendar }, today());
        w.meta.说明 = "";
        /* 空白图多半接着跑 shape：和照高程建的图一样密，几百公里的图上才摆得出海岸与山 */
        if (asc) w.meta.gridN = demGridN(w.meta, asc.cell); else if (terrain === "plain") w.meta.gridN = fitGridN(w.meta, scaleProfile(w.meta), DEM_CELLS);
      }
      const cl = one(o, "climate");
      if (cl) Object.assign(w.meta, { climate: cl });
      if (asc) {
        const st = fillHeights(w, asc, cover);
        if (relief) w.meta.relief = relief;   // 换上高程底稿时起伏归零，写明了要的留着
        if (seed) w.meta.reliefSeed = seed;
        console.error(`高程读进来了：${asc.W}×${asc.H} 个点，海 ${Math.round(st.sea / st.cells * 100)}%，湖 ${Math.round(st.lake / st.cells * 100)}%`);
      } else if (terrain === "plain" && !w.meta.tpl) w.meta.erode = "none";   // 从平原画起：侵蚀会在平地上刻斜沟
      const m = openWorld(w), sp = one(o, "span")?.split(/[,，]/);
      if (sp) {
        if (sp.length !== 2) throw new Oops("--span 写成「起,止」");
        const [a, b] = sp.map(s => parseWhen(m, s));
        if (!(a < b)) throw new Oops("--span 的起要早于止");
        m.w.meta.span = [a, b];
      }
      if (terrain === "auto" && !tac) sceneAt(m, 0);   // 把河换成最后那版：网页打开时画的就是它
      save(out, m.w, has(o, "force"));
      const g = gridGeom(m.w.meta), f = mapFrame(m.w.meta);
      print(`已写 ${out}：经度 ${lonOut(m.w, f.lonMin)}–${lonOut(m.w, f.lonMax)}，纬度 ${f.latMin}–${f.latMax}，网格 ${g.cols}×${g.rows}，一格 ${km(g.step * kmPerDeg(m.w.meta))}`);
      if (m.w.meta.lonRef) print(`这张图的经度压过：写进存档的 lon ＝ ${m.w.meta.lonRef.lon} + (真实经度 − ${m.w.meta.lonRef.lon}) × ${+m.w.meta.lonRef.k.toFixed(6)}。命令行里一律写真实经度，xy 命令替你换算`);
      if (tac) { const [a] = yearSpanT(m.cal, m.w.meta.battleYear!); print(`时刻是日戳：${m.w.meta.battleYear} 年 1 月 1 日＝${a}。date 命令替你换算`); }
    }
  },
  shape: {
    use: "shape 图.json 地形.json", what: "照一份描述摆地形：陆地、山脉走向与峰高、关口、河、湖、沙漠、水深。只换地形和同名的河，城、疆域、部队都不动；改了描述再跑一遍就行",
    opts: { o: "写到另一个文件，不改原图", seed: "换一个种子，细部换个样子", quick: "不查关口是不是必经", heights: "不写地形.json，改用高程文件（.asc）换地形，河也不动", cover: `和 --heights 一起：地面码文件。${COVER_CODE}` },
    more: "描述怎么写：format 地形描述；一份能直接用的：example shape\n例：new strategic -o w.json --flat --km-per-deg 100 --bbox 0,0,30,20 --span 1000,1200\n    shape w.json 地形.json\n    shape w.json --heights 新高程.asc",
    run([file, spec], o) {
      if (has(o, "heights") || has(o, "cover")) { swapHeights(file, spec, o); return; }
      need([file, spec].filter(Boolean), 2, this.use);
      const raw = readJson(file) as World, m = openWorld(structuredClone(raw)), s = checkShape(readJson(spec)), seed = num(o, "seed");
      if (m.w.meta.terrain === "auto") throw new Oops("这张图的地形是自动生成的。先用 new --terrain plain 建一张空图");
      const made = shapeWorld(m.w, seed == null ? s : { ...s, seed }), old = (raw.edges || []).filter(e => e.type === "river" && !made.rivers.some(r => r.name === e.名称));
      for (const k of ["terrainSnap", "edges", "nodes", "meta"] as const) Object.assign(raw, { [k]: m.w[k] });
      writeFileSync(one(o, "o") || file, pretty(raw));
      const at = (p: readonly number[]): string => `${lonOut(m.w, p[0])}, ${+p[1].toFixed(4)}`, st = made.stats;
      print(`已写 ${one(o, "o") || file}：海 ${Math.round(st.sea / st.cells * 100)}%，湖 ${Math.round(st.lake / st.cells * 1000) / 10}%`);
      for (const r of made.mountains) print(`  ${r.name}　最高 ${Math.round(r.top)} m，在 ${at(r.at)}`);
      for (const r of made.rivers) print(`  ${r.name}　长 ${km(r.km)}，从海拔 ${Math.round(r.from)} m 流到${r.end}，末端 ${at(r.at)}`);
      for (const n of made.notes) print(`提醒　${n}`);
      saidOver(m.w);
      if (old.length) print(`说明　图里还有 ${old.length} 条描述里没有的河：${old.map(e => e.名称 || "（没写名称）").join("、")}`);
      if (made.gaps.length && !has(o, "quick")) for (const l of gapReport(sceneAt(m, m.range.year, true), made.gaps)) print(l);
    }
  },
  check: {
    use: "check 图.json", what: "查有没有写错、放错、画不出来的东西。错误时退出码是 1", opts: { json: "输出 JSON", quick: "不逐段核对行军（部队多时快一些）" },
    run([file], o) {
      need([file].filter(Boolean), 1, this.use);
      const raw = readJson(file), v = fromValidate(raw), found: Finding[] = [...lintShape(raw), ...v.found];
      let looked = false;
      if (v.ok) {
        const m = openWorld(structuredClone(raw));
        if (has(o, "quick")) for (const u of m.w.units) u.track = u.track.slice(0, 1);
        found.push(...lintScene(sceneAt(m, m.range.year, true), raw)); looked = true;
      }
      const all = merge(found), n = (l: string): number => all.filter(f => f.level === l).length;
      if (n("error")) process.exitCode = 1;
      if (json(o, { ok: !n("error"), findings: all })) return;
      const 名 = { error: "错误", warn: "提醒", note: "说明" };
      for (const f of all) print(`${名[f.level]}　${f.path || "整张图"}：${f.msg}`);
      print(all.length ? `\n错误 ${n("error")} · 提醒 ${n("warn")} · 说明 ${n("note")}${looked ? "" : "（结构没通过，位置与时刻没有查）"}` : "没有发现问题");
    }
  },
  info: {
    use: "info 图.json [--when 时刻]", what: "这张图里有什么：图幅、时间轴、各类对象。给了时刻就只列那一刻在的", opts: { when: WHEN, json: "输出 JSON" },
    run([file], o) {
      need([file].filter(Boolean), 1, this.use);
      const m = load(file), { w } = m, T = whenIn(m, one(o, "when")), all = !has(o, "when"), g = gridGeom(w.meta), f = mapFrame(w.meta), on = (x: { since?: number | null; until?: number | null }): boolean => all || activeAt(x, T);
      const fac = (id: string | null | undefined): string => id ? w.factions.find(x => x.id === id)?.名称 || id : "";
      const nodes = w.nodes.filter(on), rows = {
        图: { 名称: w.meta.名称, 种类: m.tac ? "战术图" : "战略图", 经度: [lonOut(w, f.lonMin), lonOut(w, f.lonMax)], 纬度: [f.latMin, f.latMax], 网格: `${g.cols}×${g.rows}，一格 ${km(g.step * kmPerDeg(w.meta))}`, 地形: w.meta.terrain, 时间轴: [sayWhen(m, m.range.min), sayWhen(m, m.range.max)], 打开时停在: sayWhen(m, m.range.year) },
        派系: w.factions.filter(on).map(x => ({ id: x.id, 名称: x.名称, ...(x.owners && { 宗主: x.owners.map(o => `${fac(o.faction) || "独立"}（${o.since == null ? "最早" : sayWhen(m, o.since)}–${o.until == null ? "最后" : sayWhen(m, o.until)}）`) }), 疆域层: (x.paint || []).map(L => `${L.since == null ? "最早" : sayWhen(m, L.since)}–${L.until == null ? "最后" : sayWhen(m, L.until)}`) })),
        地点: nodes.filter(n => n.type !== "event" && n.type !== "label").map(n => ({ id: n.id, 名称: n.名称, 类型: n.type, 经纬: [lonOut(w, n.lon), n.lat], 归属: fac(ownerAt(n, T)) })),
        事件: nodes.filter(n => n.type === "event").map(n => ({ id: n.id, 名称: n.名称, 时刻: n.year == null ? null : sayWhen(m, n.year), 经纬: [lonOut(w, n.lon), n.lat] })),
        标注: nodes.filter(n => n.type === "label").length,
        连线: w.edges.filter(on).reduce<Record<string, number>>((a, e) => { a[e.type] = (a[e.type] || 0) + 1; return a; }, {}),
        部队: w.units.map(u => { const p = unitPos(w.meta, u, T); return { id: u.id, 名称: u.名称, 兵种: unitKind(u)?.名, 派系: fac(unitFactionAt(u, T)), 航点: u.track.length, ...(all ? { 从: u.track[0] ? sayWhen(m, u.track[0].t) : null, 到: u.track.length ? sayWhen(m, u.track[u.track.length - 1].t) : null } : p ? { 经纬: [lonOut(w, p.lon), +p.lat.toFixed(4)], 兵力: unitStrengthAt(u, T), 状态: unitStateAt(u, T) } : { 不在场: true }) }; }),
        相位: (w.meta.phases || []).map(p => `${sayWhen(m, p.t)} ${p.名称 || ""}`)
      };
      if (json(o, rows)) return;
      for (const [k, v] of Object.entries(rows)) {
        if (Array.isArray(v)) { if (v.length) { print(`${k}（${v.length}）`); for (const x of v.slice(0, 200)) print("  " + (typeof x === "string" ? x : Object.entries(x).filter(([, y]) => y != null && y !== "" && !(Array.isArray(y) && !y.length)).map(([a, y]) => a === "id" || a === "名称" ? String(y) : `${a} ${Array.isArray(y) ? y.join(" ") : y}`).join(" · "))); } }
        else print(`${k}　${typeof v === "object" ? Object.entries(v).map(([a, y]) => `${a} ${Array.isArray(y) ? y.join(" 到 ") : y}`).join(" · ") : v}`);
      }
    }
  },
  at: {
    use: "at 图.json 地点或经,纬 …", what: "查一处或几处：地形、高程、归谁、附近有什么", opts: { when: WHEN, json: "输出 JSON" },
    run([file, ...where], o) {
      need([file, ...where].filter(Boolean), 2, this.use);
      const m = load(file), s = sceneAt(m, whenIn(m, one(o, "when"))), F = mapFrame(m.w.meta), ws = s.s.wsurf || waterSurface(m.w.meta, s.g), bed = bedDepth(m.w.meta, m.w.heightOverrides, s.g, s.T), { lab, sea } = s.s.bodies;
      const seaName = (i: number): string => [waterName(m.w.meta, lab, s.g, lab[i]), sea[lab[i]] ? "海" : "湖"].filter(Boolean).join(" · ");
      const rows = where.map(q => {
        const p = spotOf(m.w, q), c = cellOf(s.g, p.lon, p.lat);
        if (!c || !inFrame(F, p.lon, p.lat)) return { 地方: p.name, 错: "在图幅外" };
        const t = s.g.cells[c[0]][c[1]], wat = isWater(t), deep = bed ? bed[c[0] * s.g.cols + c[1]] : NaN;
        const near = m.w.nodes.filter(n => n !== p.node && n.type !== "label" && activeAt(n, s.T)).map(n => ({ n, d: distKm(m.w.meta, p.lon, p.lat, n.lon, n.lat) })).sort((a, b) => a.d - b.d).slice(0, 3);
        return { 地方: p.name, 经纬: [lonOut(m.w, p.lon), p.lat], 地形: terrainProps(t).名, t, ...(wat ? { 水: seaName(c[0] * s.g.cols + c[1]), 水面: Math.round(ws[c[0] * s.g.cols + c[1]] * s.U), ...(deep >= 0 ? { 水深: +deep.toFixed(1) } : {}) } : { 高程: Math.round(heightM(s, p.lon, p.lat)) }), 疆域: ownerNames(s, p.lon, p.lat), 附近: near.map(x => `${x.n.名称 || x.n.id} ${km(x.d)}`) };
      });
      const soft = m.w.meta.erode !== "none" ? "高程是侵蚀之前的，网页上的读数会有出入（差几十到几百米）" : "";
      if (json(o, soft ? { 说明: soft, 结果: rows } : { 结果: rows })) return;
      for (const r of rows) print("错" in r ? `${r.地方}　${r.错}` : `${r.地方}　${r.经纬!.join(", ")} · ${r.地形} · ${"水面" in r ? `${r.水} · 水面 ${r.水面}` : r.高程} m${"水深" in r ? `，水深 ${r.水深} m` : ""}${r.疆域!.length ? ` · ${r.疆域!.join("、")}疆域内` : ""}${r.附近!.length ? ` · 附近 ${r.附近!.join("、")}` : ""}`);
      if (soft) print(`（${soft}）`);
    }
  },
  route: {
    use: "route 图.json 起点 终点", what: "寻路：里程、要走几天、沿途什么地形、经过哪些地方", opts: { when: WHEN, arm: "移动方式 land（缺省）/ water / air", draft: "船的吃水（米），配 --arm water：绕开比它浅的水", speed: "每天走多少公里；不写＝列出几档", path: "JSON 里带上路线的坐标", json: "输出 JSON" },
    more: "用时和网页的量距、march 命令同一个算法：陆行每天只走一天的三分之一（一天 24 时就是 8 时），走满就歇到第二天。\nJSON 里的「天数」是历法上的日：一天的行程走完是 0.333，两天的是 1.333。",
    run([file, a, b], o) {
      need([file, a, b].filter(Boolean), 3, this.use);
      const m = load(file), s = sceneAt(m, whenIn(m, one(o, "when"))), A = spotOf(m.w, a), B = spotOf(m.w, b), arm = armOf(o), v = num(o, "speed"), draft = num(o, "draft") ?? 0;
      if (has(o, "draft") && (arm !== "water" || !(draft > 0))) throw new Oops("--draft 写船的吃水（米，大于 0），要配 --arm water");
      const bed = draft ? bedDepth(m.w.meta, m.w.heightOverrides, s.g, s.T) : null, shoal = shoalCells(s.g, bed, draft);
      if (draft && !bed) console.error("注意：这张图没有水深（照高程文件或地形描述建的图才有），吃水没有起作用");
      const r = (m.w.meta.marchVer ? computeMarch : computeRoute)(m.w.meta, shoal ? withShoals(s.g, shoal) : s.g, s.roads, m.w, s.T, A, B, arm);
      if (r.fail || r.dist == null) { process.exitCode = 1; if (!json(o, { ok: false })) print(`${ARM_NAME[arm]}走不通：${A.name} → ${B.name}${shoal ? `。吃水 ${draft} 米，两头太浅，或者路上没有够深的水` : ""}`); return; }
      const bare = arm === "land" && m.w.meta.marchVer && s.roads.size ? computeMarch(m.w.meta, s.g, undefined, m.w, s.T, A, B, arm).eff : null;
      const eff = (r as MarchRoute).eff ?? r.dist, slow = bare != null && isFinite(bare) && bare > eff * 1.001 ? bare : null, lasts = (v: number, bareEff?: number): number => tierNeed(bareEff == null ? r : { ...r, eff: bareEff } as MarchRoute, v), days = (d: number): number => +d.toFixed(3), tiers = v ? [{ 名: "", v }] : SPEEDS[arm] || SPEEDS.land;
      const over = arm === "land" && r.path ? riversCrossed(m.w, !!s.g.wrap, r.path, s.T) : [];
      const res = { ok: true, 起: A.name, 终: B.name, ...(shoal ? { 吃水: draft } : {}), 里程km: Math.round(r.dist), 直线km: Math.round(r.straight), 折合里程km: Math.round(eff), 天数: Object.fromEntries(tiers.map(t => [`${t.名.replace(/[（(].*/, "")}${t.名 ? " " : ""}${t.v} km/日`, days(lasts(t.v))])), ...(slow ? { 没有道路时: { 折合里程km: Math.round(slow), 天数: Object.fromEntries(tiers.map(t => [`${t.v} km/日`, days(lasts(t.v, slow))])) } } : {}),
        沿途地形km: Object.fromEntries(Object.entries(r.report?.terr || {}).sort((x, y) => y[1] - x[1]).map(([t, d]) => [terrainProps(t).名, Math.round(d)])), 途经: (r.report?.via || []).map(n => n.名称 || n.id), ...(has(o, "path") && r.path ? { 路线: r.path.map(q => [lonOut(m.w, q[0]), +q[1].toFixed(4)]) } : {}), ...(over.length ? { 过河: over } : {}) };
      if (json(o, res)) return;
      print(`${res.起} → ${res.终}（${ARM_NAME[arm]}${shoal ? `，吃水 ${draft} 米` : ""}）　里程 ${res.里程km} km，直线 ${res.直线km} km${Math.round(eff) !== res.里程km ? `，折合 ${res.折合里程km} km（${eff < r.dist ? "走道路省下来的" : "难走的地方按倍数算"}），天数按折合的算` : ""}`);
      Object.keys(res.天数).forEach((k, i) => print(`  ${k}　${fmtDur(lasts(tiers[i].v), m.cal.hpd)}${slow ? `（没有道路时 ${fmtDur(lasts(tiers[i].v, slow), m.cal.hpd)}）` : ""}`));
      if (Object.keys(res.沿途地形km).length) print(`沿途　${Object.entries(res.沿途地形km).map(([k, d]) => `${k} ${d} km`).join(" · ")}`);
      if (res.途经.length) print(`途经　${res.途经.join(" → ")}`);
      if (over.length) print(`过河　${over.join("、")}（${RIVER_FREE}）`);
    }
  },
  march: {
    use: "march 图.json [部队 …]", what: "部队逐段的里程、耗时与赶不赶得到（战术图）", opts: { json: "输出 JSON" },
    run([file, ...who], o) {
      need([file].filter(Boolean), 1, this.use);
      const m = load(file);
      if (!m.tac) throw new Oops("战略图的航点以年计，没有行程账；两地之间多少天用 route 命令");
      const s = sceneAt(m, m.range.year), us = m.w.units.filter(u => !who.length || who.includes(u.id) || who.includes(u.名称 || ""));
      if (!us.length) throw new Oops(who.length ? `没有叫「${who.join("、")}」的部队` : "图上没有部队");
      const rows = us.map(u => ({ 部队: u.名称 || u.id, 行程: (m.w.meta.marchVer ? marchLegs(m.w.meta, s.g, s.roads, u) : unitLegs(m.w.meta, s.g, s.roads, u)).map(L => ({ 从: sayWhen(m, L.a.t), 到: sayWhen(m, L.b.t), 里程km: +L.km.toFixed(1), 需: fmtDur(L.need, m.cal.hpd), 有: fmtDur(L.days, m.cal.hpd), 赶得到: "pace" in L ? L.pace !== "over" : L.ok })) }));
      if (json(o, rows)) return;
      for (const r of rows) { print(`${r.部队}${r.行程.length ? "" : "　不移动"}`); for (const L of r.行程) print(`  ${L.从} → ${L.到}　${L.里程km} km，要 ${L.需}，给了 ${L.有}${L.赶得到 ? "" : "　赶不到"}`); }
    }
  },
  date: {
    use: "date 图.json 时刻 …", what: "日期与存档里的数互换。「383-12-9 14:30」→ 日戳；@1861293 → 日期", opts: {},
    run([file, ...ts], o) {
      need([file, ...ts].filter(Boolean), 2, this.use); void o;
      const m = load(file);
      for (const t of ts) { const v = parseWhen(m, t); print(`${t}\t${+v.toFixed(7)}\t${sayWhen(m, v)}${v < m.range.min || v > m.range.max ? "\t（在时间轴外）" : ""}`); }
    }
  },
  xy: {
    use: "xy 图.json 经,纬 …", what: "真实经纬 → 写进存档的 lon, lat（经度压过的战术图才有差别）", opts: {},
    run([file, ...ps]) { need([file, ...ps].filter(Boolean), 2, this.use); const m = load(file); for (const p of ps) { const q = spotOf(m.w, p); print(`${p}\t${+q.lon.toFixed(6)}, ${q.lat}`); } }
  },
  fill: {
    use: "fill 图.json territory|terrain --poly \"经,纬 经,纬 …\"", what: "用多边形涂疆域或地形，直接改这个文件", opts: {
      poly: "多边形的顶点（可以给几个 --poly）；@文件 ＝从文件读", faction: "疆域：派系的 id 或名字", since: "疆域：从哪一刻起", until: "疆域：到哪一刻为止（不含）", land: "只涂陆地；不加的话，伸进水里的部分会把水填成陆地（疆域则会画到海上）", by: "以图上一条线为界（河、道路、界线的名称），配 --side", side: "只涂和这个地方同一侧的（地点名或 经,纬）；多边形就可以画得大大的，不用描河", replace: "疆域：先去掉这个派系起止相同的旧层", t: `地形：地貌（${LANDFORM_ORDER.join(" ")}）或 地貌/生态（${ECO_ORDER.slice(1).join(" ")}）`, o: "写到另一个文件，不改原图" },
    more: "同一派系在同一时段只要一层：疆域变了就按时段各涂一整份，别叠两层。\n例：fill w.json territory --faction 北国 --until 1100 --land --poly \"2,9 28,9 28,19 2,19\"\n以河为界：fill w.json territory --faction 北国 --land --by 沧水 --side 朔京 --poly \"0,0 30,0 30,22 0,22\"",
    run([file, what], o) {
      need([file, what].filter(Boolean), 2, this.use);
      if (what !== "territory" && what !== "terrain") throw new Oops("写 fill 图.json territory（疆域）或 fill 图.json terrain（地形）");
      if (!has(o, "poly")) throw new Oops("加 --poly \"经,纬 经,纬 经,纬\"");
      const raw = readJson(file) as World, m = openWorld(structuredClone(raw)), polys = o.poly.map(p => parsePoly(m.w, p.startsWith("@") ? readFileSync(p.slice(1), "utf8") : p));
      const s = has(o, "land") || what === "terrain" ? sceneAt(m, m.range.year, true) : null;
      const wet = (x: number, y: number): boolean => { const c = cellOf(s!.g, x, y); return !c || isWater(s!.g.cells[c[0]][c[1]]); };
      if (has(o, "by") !== has(o, "side")) throw new Oops("--by 和 --side 要一起写：--by 沧水 --side 朔京 ＝只涂沧水的朔京那一岸");
      let far = (_x: number, _y: number): boolean => false;
      if (has(o, "by")) {
        const by = one(o, "by")!, lines = m.w.edges.filter(e => e.名称 === by && (e.pts || []).length > 1);
        if (!lines.length) throw new Oops(`没有一条叫「${by}」的线（要有 pts）。有名称的线：${[...new Set(m.w.edges.filter(e => e.名称 && (e.pts || []).length > 1).map(e => e.名称))].join("、") || "一条都没有"}`);
        const line = lines.reduce((a, e) => (e.pts!.length > a.pts!.length ? e : a)).pts as [number, number][], at = spotOf(m.w, one(o, "side")!), same = sameSide(line, [at.lon, at.lat]);
        far = (x, y) => !same(x, y);
      }
      const runs = polyRuns(m.w, polys, (x, y) => far(x, y) || (has(o, "land") && wet(x, y)));
      let cells = 0; for (let k = 2; k < runs.d.length; k += 3) cells += runs.d[k];
      let said = "";
      if (what === "terrain") {
        const t = one(o, "t");
        if (!t || !isValidTerrain(t)) throw new Oops(`--t 写地貌（${LANDFORM_ORDER.join(" ")}）或 地貌/生态（${ECO_ORDER.slice(1).join(" ")}）`);
        const add = runsToStamps(m.w, runs, t);
        raw.terrainOverrides = [...(raw.terrainOverrides || []), ...add]; said = `${terrainProps(t).名} ${cells} 格，写成 ${add.length} 块`;
        if (raw.terrainSnap) said += "。注意：这张图的山河是照高程做的，涂上去的地方会变成边缘带台阶的一块；要改山就改地形描述，重跑 shape";
        if (!isWater(t) && !has(o, "land")) {
          let sea = 0;
          for (let k = 0; k < runs.d.length; k += 3) for (let i = 0; i < runs.d[k + 2]; i++) if (wet(s!.g.bb.lonMin + (runs.d[k + 1] + i + 0.5) * runs.pd, s!.g.bb.latMin + (runs.d[k] + 0.5) * runs.pd)) sea++;
          if (sea) said += `。注意：其中 ${sea} 格原来是水，现在成了陆地；不想填水就在涂之前的文件上加 --land 重涂`;
        }
      } else {
        const id = one(o, "faction"), f = (raw.factions || []).find(x => x.id === id) || (raw.factions || []).find(x => x.名称 === id);
        if (!f) throw new Oops(`没有派系「${id ?? ""}」。有：${(raw.factions || []).map(x => `${x.id}（${x.名称 || ""}）`).join("、") || "一个都没有，先在 factions 里加"}`);
        const a = one(o, "since"), b = one(o, "until"), since = a == null ? undefined : parseWhen(m, a), until = b == null ? undefined : parseWhen(m, b);
        if (since != null && until != null && since >= until) throw new Oops("--since 要早于 --until");
        const keep = (f.paint || []).filter(L => !has(o, "replace") || (L.since ?? undefined) !== since || (L.until ?? undefined) !== until);
        f.paint = [...keep, { runs, ...(since != null ? { since } : {}), ...(until != null ? { until } : {}) }];
        said = `「${f.名称 || f.id}」多了一层疆域，${cells} 格，约 ${Math.round(cells * (runs.pd * kmPerDeg(m.w.meta)) ** 2 * lonCos(m.w.meta, polys[0][0][1])).toLocaleString("en")} 平方公里`;
      }
      writeFileSync(one(o, "o") || file, pretty(raw)); print(`已写 ${one(o, "o") || file}：${said}`);
    }
  },
  shot: {
    use: "shot 图.json -o 图.png", what: "出图：用本机的 Edge 或 Chrome 打开网页版截下来", opts: {
      o: "写到哪个 .png（必填）；给了几个时刻就自动加上时刻", when: `${WHEN}。可以给几个 --when，一次拍几张`, center: "中心：地点名或 经,纬；不写＝整幅", width: "画面宽多少公里；只写 --center 不写它＝沿用打开这张图时的缩放", size: "图片大小，缺省 1600x1000", flat: "推演底图：逐格平色，看地形类别用它", ui: "连面板和时间轴一起拍", select: "选中一个地点、派系或部队", app: "网页版文件（Chorograph.html）", browser: "浏览器可执行文件", wait: "最多等多少秒，缺省 180" },
    more: "例：shot w.json -o w.png --when 1050 --when 1120\n    shot b.json -o b.png --when \"383-12-19 13:30\" --center 116.85,32.6 --width 20",
    async run([file], o) {
      need([file].filter(Boolean), 1, this.use);
      const out = one(o, "o");
      if (!out) throw new Oops("加 -o 图.png");
      const m = load(file), v = fromValidate(m.raw);
      if (!v.ok) throw new Oops(`这张图打不开：\n${v.found.filter(f => f.level === "error").map(f => `  ${f.path}：${f.msg}`).join("\n")}`);
      const [W, H] = (one(o, "size") || "1600x1000").split(/[x×,]/).map(Number);
      if (!(W >= 200 && H >= 200 && W <= 6000 && H <= 6000)) throw new Oops("--size 写成 1600x1000，每边 200–6000");
      const f = mapFrame(m.w.meta), c = one(o, "center") ? spotOf(m.w, one(o, "center")!) : null, wide = num(o, "width");
      if (c && !inFrame(f, c.lon, c.lat)) throw new Oops(`中心「${c.name}」在图幅外`);
      const lon = c ? c.lon : (f.lonMin + f.lonMax) / 2, lat = c ? c.lat : (f.latMin + f.latMax) / 2, cos = lonCos(m.w.meta, lat);
      const z = wide ? wide / kmPerDeg(m.w.meta) / W : c ? (f.latMax - f.latMin) / H / 3 : Math.max((f.lonMax - f.lonMin) * cos / W, (f.latMax - f.latMin) / H) * 1.03;
      const sel = one(o, "select"), whens = (o.when || [undefined as unknown as string]).map(x => whenIn(m, x)), ext = path.extname(out) || ".png", stem = out.slice(0, out.length - path.extname(out).length);
      const tail = (T: number): string => sayWhen(m, T).replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
      const frames = whens.map(T => ({ T, out: whens.length > 1 ? `${stem}-${tail(T)}${ext}` : stem + ext, hash: `&lon=${lon}&lat=${lat}&z=${z}${has(o, "flat") ? "&base=flat" : ""}${sel ? `&sel=${encodeURIComponent(sel)}` : ""}` }));
      const errs = await shoot({ app: findApp(one(o, "app"), import.meta.dirname), browser: one(o, "browser"), json: JSON.stringify(m.raw), w: W, h: H, ui: has(o, "ui"), frames, waitS: num(o, "wait") ?? 180 });
      for (const q of frames) print(`已写 ${q.out}　${sayWhen(m, q.T)}，中心 ${lonOut(m.w, lon)}, ${+lat.toFixed(4)}，画面宽约 ${km(z * W * kmPerDeg(m.w.meta))}`);
      if (errs.length) { process.exitCode = 1; console.error(`网页报了错：\n${errs.slice(0, 5).join("\n")}`); }
    }
  }
};

const FLAGS = new Set(["json", "force", "quick", "flat", "ui", "land", "replace", "path", "calendar-earth", "real-lon", "modern"]);
/** 「--键 值」「--键=值」「-o 文件」；不认得的选项当场报错 @throws {Oops} */
function parseArgs(argv: string[], cmd: Cmd, name: string): { args: string[]; o: Opts } {
  const args: string[] = [], o: Opts = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--?([A-Za-z][\w-]*)(?:=([\s\S]*))?$/);
    if (!m) { args.push(argv[i]); continue; }
    const k = m[1];
    if (!Object.hasOwn(cmd.opts, k)) throw new Oops(`${name} 没有 --${k} 这个选项。有：${Object.keys(cmd.opts).map(dash).join(" ") || "（没有选项）"}`);
    /* land 在 new 里是占比、在 fill 里是开关：按说明判 */
    const flag = FLAGS.has(k) && !(k === "land" && name === "new");
    const v = m[2] ?? (flag ? "" : argv[++i]);
    if (v == null) throw new Oops(`--${k} 后面少了值`);
    (o[k] ||= []).push(v);
  }
  return { args, o };
}
function help(name?: string): void {
  const c = name ? tget(CMDS, name) : undefined;
  if (c) {
    print(`chorograph ${c.use}\n\n${c.what}。`);
    const w = Object.entries(c.opts);
    if (w.length) print("\n" + w.map(([k, d]) => `  ${dash(k)}　${d}`).join("\n"));
    if (c.more) print("\n" + c.more);
    return;
  }
  print(`舆图（Chorograph）命令行：造图、查错、量路、出图。图是一个 JSON 文件，网页版「导入」就能打开。

${Object.entries(CMDS).map(([, x]) => `  ${x.use}\n      ${x.what}`).join("\n")}

某个命令怎么用：chorograph help 命令。
通常这样走：new 建图 → shape 照地形描述做山河 → 往 JSON 里加派系、地点、连线、部队（写法见 format 与 example）→ fill 涂疆域 → check 查错 → shot 看图 → 改。`);
}

export async function main(argv: string[]): Promise<void> {
  const [name, ...rest] = argv;
  try {
    if (!name || name === "help" || name === "--help" || name === "-h") { help(rest[0]); return; }
    const cmd = tget(CMDS, name);
    if (!cmd) throw new Oops(`没有「${name}」这个命令。有：${Object.keys(CMDS).join(" ")}`);
    if (rest.includes("--help") || rest.includes("-h")) { help(name); return; }
    const { args, o } = parseArgs(rest, cmd, name);
    await cmd.run(args, o);
  } catch (e) {
    if (!(e instanceof Oops)) throw e;
    console.error(e.message);
    process.exitCode = 2;
  }
}
if (import.meta.main ?? process.argv[1]?.endsWith("main.ts")) await main(process.argv.slice(2));
