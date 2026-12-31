/* 命令行（cli/）：键表与类型对账、说明不过期、样例干净、常见的错都报得出、建图与涂图的结果对得上网格 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { KEYS, keyHint, nearest, type Kind } from "../cli/keys.ts";
import { asset } from "../cli/assets.ts";
import { fromValidate, lintScene, lintShape, merge, type Finding } from "../cli/lint.ts";
import { heightM, openWorld, parseWhen, sceneAt, spotOf, whenIn } from "../cli/scene.ts";
import { parsePoly, polyRuns, runsToStamps, sameSide } from "../cli/fill.ts";
import { fillHeights, readAsc } from "../cli/heights.ts";
import { findApp } from "../cli/shot.ts";
import { pretty } from "../cli/main.ts";
// @ts-expect-error 构建脚本是 .mjs，没有类型声明
import { FORMAT, render } from "../scripts/gen-format.mjs";
import { gridGeom } from "../src/core/grid.ts";
import { computeRoute } from "../src/core/route.ts";
import { blankWorld } from "../src/core/world.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import type { World } from "../src/core/types.ts";

const ROOT = path.join(import.meta.dirname, ".."), REPO = path.join(ROOT, "..");
const look = (raw: unknown): Finding[] => {
  const v = fromValidate(raw), shape = lintShape(raw);
  if (!v.ok) return merge([...shape, ...v.found]);
  const m = openWorld(structuredClone(raw));
  return merge([...shape, ...v.found, ...lintScene(sceneAt(m, m.range.year, true), raw)]);
};
const strat = (): any => {
  const w: any = blankWorld({ 名称: "t", worldModel: "flat", kmPerDeg: 100, terrain: "plain", bbox: { lonMin: 0, lonMax: 20, latMin: 0, latMax: 12 } }, "2026-01-01");
  w.meta.erode = "none"; w.meta.span = [900, 1100];
  w.terrainOverrides = [{ lon: 18, lat: 6, t: "water", step: 4 }];
  w.factions = [{ id: "f", 名称: "甲", color: "#aa3333" }];
  w.nodes = [{ id: "a", 名称: "城", type: "capital", lon: 5, lat: 5, faction: "f" }, { id: "b", 名称: "镇", type: "town", lon: 8, lat: 9, faction: "f" }];
  return w;
};
const tac = (): any => {
  const w: any = blankTacticalWorld({ 名称: "t", lon: 116, lat: 32, diaKm: 40, battleYear: 383, calendar: { kind: "earth" } }, "2026-01-01");
  w.meta.erode = "none"; const d = w.meta.tacSpan[0];
  w.factions = [{ id: "f", 名称: "甲" }]; w.nodes = [{ id: "c", 名称: "营", type: "camp", lon: 116, lat: 32, faction: "f" }];
  w.units = [{ id: "u", 名称: "前军", kind: "army", faction: "f", strength: 5000, track: [{ t: d, lon: 116, lat: 32 }, { t: d + 2, lon: 116.1, lat: 32.05 }] }];
  return w;
};

describe("键表与说明", () => {
  it("与 core/types 的声明逐键一致：多一个、少一个都算过期", () => {
    const src = ts.createSourceFile("t.ts", readFileSync(path.join(ROOT, "src/core/types.ts"), "utf8"), ts.ScriptTarget.ES2022, true), decl = new Map<string, ts.InterfaceDeclaration>();
    src.forEachChild(n => { if (ts.isInterfaceDeclaration(n)) decl.set(n.name.text, n); });
    const keysOf = (name: string): string[] => {
      const d = decl.get(name)!, up = (d.heritageClauses || []).flatMap(h => h.types.map(t => t.expression.getText()));
      return [...up.flatMap(keysOf), ...d.members.filter(ts.isPropertySignature).map(m => (m.name as ts.Identifier).text)];
    };
    const TYPE: Record<Kind, string> = { world: "World", meta: "Meta", bbox: "BBox", calendar: "CalendarCfg", phase: "Phase", water: "WaterMark", faction: "Faction", paint: "PaintLayer", runs: "PaintRuns", node: "WorldNode", owner: "Owner", range: "NodeRange", edge: "Edge",
      op: "Op", unit: "Unit", track: "TrackPt", terrain: "TerrainOverride", height: "HeightOverride", zone: "ClimateZone", decor: "Decor", asset: "Asset" };
    for (const [k, name] of Object.entries(TYPE)) assert.deepStrictEqual(Object.keys(KEYS[k as Kind]).sort(), keysOf(name).sort(), name);
  });
  it("docs/format.md 的表与代码一致（过期就跑 node scripts/gen-format.mjs）", () => {
    const s = readFileSync(FORMAT, "utf8").replace(/\r\n/g, "\n");
    assert.strictEqual(render(s), s);
  });
  it("猜得出写错的键", () => {
    assert.deepStrictEqual([keyHint("node", "name"), keyHint("node", "lng"), keyHint("unit", "strenght"), keyHint("world", "armies"), keyHint("unit", "path"), keyHint("meta", "wolrdModel"), keyHint("node", "zzzzzz")],
      ["名称", "lon", "strength", "units", "track", "worldModel", null]);
    assert.strictEqual(nearest("forrest", ["forest", "marsh"]), "forest");
  });
  it("给 agent 的说明里写到的命令与选项都真的有", () => {
    const text = [...["AGENTS.md", "README.md", "skills/chorograph/SKILL.md", "docs/format.md"].map(f => readFileSync(path.join(REPO, f), "utf8"))].join("\n"), help = (c: string): string => execFileSync(process.execPath, ["cli/main.ts", "help", c], { cwd: ROOT, encoding: "utf8" });
    const used = new Map<string, Set<string>>();
    for (const m of text.matchAll(/(?:`chorograph|node cli\/main\.ts) ([a-z]+)([^`\n]*)/g)) { const s = used.get(m[1]) || new Set(); used.set(m[1], s); for (const o of m[2].split("#")[0].matchAll(/ (--?[a-z][\w-]*)/g)) s.add(o[1]); }
    assert.ok(used.size >= 8, [...used.keys()].join());
    for (const [c, os] of used) { if (c === "help") continue; const h = help(c); assert.ok(h.startsWith(`chorograph ${c}`), `没有命令 ${c}`); for (const o of os) assert.ok(h.includes(`  ${o}　`), `${c} 没有选项 ${o}`); }
  });
});

describe("样例", () => {
  for (const k of ["strategic", "tactical"] as const) it(`${k} 查不出错误与提醒，每类对象都有`, () => {
    const w = JSON.parse(asset(`${k}.json`));
    assert.deepStrictEqual(look(w).filter(f => f.level !== "note"), []);
    for (const key of ["factions", "nodes", "edges", "units", "terrainOverrides"]) assert.ok(w[key].length, key);
    assert.deepStrictEqual(JSON.parse(pretty(w)), w, "一行一个对象的写法不改内容");
  });
});

describe("check 报得出常见的错", () => {
  const says = (w: any, level: string, at: string, what: RegExp): void => {
    const all = look(w), f = all.find(x => x.path.startsWith(at) && what.test(x.msg));
    assert.ok(f && f.level === level, `${at} 应报 ${level} ${what}，实得 ${JSON.stringify(all)}`);
  };
  it("没写错的图一条都不报", () => { assert.deepStrictEqual(look(strat()), []); assert.deepStrictEqual(look(tac()), []); });
  const S: [string, (w: any) => void, string, string, RegExp][] = [
    ["顶层写成 armies", w => { w.armies = [{ id: "x" }]; }, "error", "armies", /1 项都不会出现.*units/],
    ["名称写成 name", w => { w.nodes[0].name = "x"; delete w.nodes[0].名称; }, "warn", "nodes[0].name", /名称/],
    ["地点类型写错", w => { w.nodes[0].type = "captial"; }, "error", "nodes[0].type", /是不是 capital/],
    ["经纬写反", w => { w.nodes[1] = { ...w.nodes[1], lon: 9, lat: 18 }; }, "error", "nodes[1]", /图幅外.*写反/],
    ["城落在水里", w => { w.nodes[0].lon = 18; w.nodes[0].lat = 6; }, "warn", "nodes[0]", /落在水里/],
    ["港口离水太远", w => { w.nodes[0].type = "port"; }, "warn", "nodes[0]", /没有水/],
    ["路横穿水面", w => { w.edges.push({ type: "road", pts: [[14, 6], [19.5, 6]] }); }, "warn", "edges[0]", /压在水上/],
    ["河在图外", w => { w.edges.push({ type: "river", pts: [[50, 50], [60, 60]] }); }, "error", "edges[0]", /整条在图幅外/],
    ["连线类型写错", w => { w.edges.push({ type: "highway", pts: [[1, 1], [2, 2]] }); }, "error", "edges[0].type", /可以写/],
    ["地形词写错", w => { w.terrainOverrides.push({ lon: 5, lat: 5, t: "plain/forrest", step: 1 }); }, "error", "terrainOverrides[1].t", /forest/],
    ["事件没有年份", w => { w.nodes.push({ id: "e", 名称: "战", type: "event", lon: 5, lat: 6 }); }, "error", "nodes[2].year", /时间线/],
    ["历法写成文字", w => { w.meta.calendar = "julian"; }, "error", "meta.calendar", /对象/],
    ["底稿缺失", w => { w.meta.terrain = "snapshot"; }, "error", "terrainSnap", /平原/],
    ["同一派系两层挨着", w => { w.factions[0].paint = [{ runs: { pd: 0.1, d: [10, 10, 20] } }, { runs: { pd: 0.1, d: [11, 10, 20] }, since: 900 }]; }, "warn", "factions[0].paint[1]", /国界/],
    ["年份写成日戳", w => { w.nodes[0].since = 1861293; }, "error", "nodes[0].since", /时刻是年/],
    ["事件压在城上", w => { w.nodes.push({ id: "e", 名称: "战", type: "event", year: 950, lon: 5, lat: 5 }); }, "warn", "nodes[2]", /「战」和「城」的坐标一模一样/],
    ["连线写了名称", w => { w.edges.push({ type: "river", 名称: "大河", pts: [[2, 6], [15.9, 6]] }); }, "note", "edges", /不画在图上/]
  ];
  for (const [name, f, level, at, what] of S) it(`战略图：${name}`, () => { const w = strat(); f(w); says(w, level, at, what); });
  const T: [string, (w: any) => void, string, string, RegExp][] = [
    ["兵力写成 strenght", w => { w.units[0].strenght = 1; delete w.units[0].strength; }, "warn", "units[0].strenght", /strength/],
    ["状态写错", w => { w.units[0].track[1].st = "retreat"; }, "error", "units[0].track[1].st", /rout/],
    ["朝向写成字母", w => { w.units[0].track[1].facing = "NE"; }, "error", "units[0].track[1].facing", /度数/],
    ["时刻写成年份", w => { w.units[0].track[1].t = 383; }, "error", "units[0].track[1].t", /日戳/],
    ["没有航点", w => { w.units[0].track = []; }, "error", "units[0].track", /不会出现/],
    ["航点在图外", w => { w.units[0].track[1].lon = 118; }, "error", "units[0].track[1]", /图幅外/],
    ["兵种写错", w => { w.units[0].kind = "infantry"; }, "error", "units[0].kind", /可以写/],
    ["赶不到", w => { w.units[0].track[1].t = w.units[0].track[0].t + 0.05; }, "warn", "units[0].track[1]", /前军/],
    ["作战线类型写错", w => { w.ops = [{ kind: "arrow", pts: [[116, 32], [116.1, 32]] }]; }, "error", "ops[0].kind", /可以写/],
    ["战术图写攻势线", w => { w.ops = [{ kind: "attack", pts: [[116, 32], [116.1, 32]] }]; }, "warn", "ops[0].kind", /战略图/],
    ["相位在时间轴外", w => { w.meta.span = [w.meta.tacSpan[0], w.meta.tacSpan[0] + 5]; w.meta.phases = [{ t: w.meta.tacSpan[0] + 300, 名称: "后" }]; }, "warn", "meta.phases[0].t", /时间轴外/],
    ["屏幕角写错", w => { w.nodes.push({ id: "l", type: "label", 名称: "注", lon: 116, lat: 32, pin: "top" }); }, "error", "nodes[1].pin", /nw ne sw se/],
    ["压过经度的图写了真实经度", w => { w.meta.lonRef = { lon: 116, k: 0.85 }; w.nodes[0].lon = 116.2; }, "error", "nodes[0]", /经度压过/]
  ];
  for (const [name, f, level, at, what] of T) it(`战术图：${name}`, () => { const w = tac(); f(w); says(w, level, at, what); });
  it("船停在沿海、沼泽不算在陆上（寻路走得过去），停在平原才报", () => {
    const ashore = (t: string): number => {
      const w = tac(), q = w.units[0].track[0]; w.units[0].kind = "fleet"; w.units[0].arm = "water";
      w.terrainOverrides = [...(w.terrainOverrides || []), { lon: q.lon, lat: q.lat, t, step: 0.05 }];
      return look(w).filter(x => x.path === "units[0].track[0]" && /却在陆上/.test(x.msg)).length;
    };
    assert.deepStrictEqual(["water", "coast", "plain/marsh", "plain"].map(ashore), [0, 0, 0, 1]);
  });
});

describe("时刻与地名", () => {
  it("两种图各按自己的写法；读不懂、不存在的日子、时间轴外都当场说", () => {
    const s = openWorld(strat()), t = openWorld(tac()), d0 = t.w.meta.tacSpan![0];
    assert.strictEqual(parseWhen(s, "1100"), 1100);
    assert.deepStrictEqual([parseWhen(t, "383-1-1"), parseWhen(t, "383-1-2T12:00"), parseWhen(t, `@${d0}`)], [d0, d0 + 1.5, d0]);
    for (const x of ["去年", "383-2-31"]) assert.throws(() => parseWhen(t, x), x);
    assert.throws(() => whenIn(s, "2000"), /时间轴/);
  });
  it("地点认名字与 id，重名要求用 id，经纬照真实的换算", () => {
    const w = strat(); w.nodes[1].名称 = "城";
    assert.throws(() => spotOf(w, "城"), /a、b/); assert.strictEqual(spotOf(w, "b").lat, 9); assert.throws(() => spotOf(w, "都"), /没有叫/);
    w.meta.lonRef = { lon: 10, k: 0.5 };
    assert.deepStrictEqual([spotOf(w, "12,3").lon, spotOf(w, "12,3").lat], [11, 3]);
  });
});

describe("河与出图", () => {
  it("源头在湖里的河不算倒流；汇入别的河却没够到水面要说", () => {
    const w = strat(); w.terrainOverrides.push({ lon: 5, lat: 9, t: "water", step: 1 });
    w.edges = [{ type: "river", 名称: "干流", pts: [[1, 5], [16.1, 5]], widthM: 400 }, { type: "river", 名称: "支流", pts: [[5, 9], [7, 7], [9, 5]], widthM: 200 }];
    assert.deepStrictEqual(look(w).filter(f => f.path !== "edges"), []);
    w.edges[1].pts[2] = [9, 5.12];
    assert.match(look(w).find(f => f.path === "edges[1]")!.msg, /离「干流」的水面还差 1\d(\.\d)? km/);
  });
  it("出图认构建好的网页版，不认源码里的入口页", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), cwd = process.cwd(), src = path.join(ROOT, "index.html"), old = process.env.CHOROGRAPH_HTML;
    try {
      delete process.env.CHOROGRAPH_HTML; mkdirSync(path.join(dir, "cli")); mkdirSync(path.join(dir, "dist"));
      writeFileSync(path.join(dir, "index.html"), readFileSync(src)); process.chdir(dir);
      assert.throws(() => findApp(undefined, path.join(dir, "cli")), /没找到/);
      assert.throws(() => findApp(src, dir), /源码里的入口页/);
      const ours = "<html><!-- https://github.com/Lynthar/Chorograph --><script>1</script></html>";
      writeFileSync(path.join(dir, "dist/index.html"), ours);
      assert.strictEqual(findApp(undefined, path.join(dir, "cli")), path.join(dir, "dist/index.html"));
      /* 当前目录里的网页一概不用，哪怕看着像；旁边的也得是舆图 */
      mkdirSync(path.join(dir, "far/cli"), { recursive: true });
      for (const n of ["index.html", "Chorograph.html"]) writeFileSync(path.join(dir, n), ours);
      assert.throws(() => findApp(undefined, path.join(dir, "far/cli")), /没找到/);
      writeFileSync(path.join(dir, "far/cli/index.html"), "<html><script>1</script></html>");
      assert.throws(() => findApp(undefined, path.join(dir, "far/cli")), /没找到/);
      assert.throws(() => findApp(path.join(dir, "far/cli/index.html"), dir), /不是舆图的网页版/);
    } finally { process.chdir(cwd); if (old != null) process.env.CHOROGRAPH_HTML = old; rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("涂与建图", () => {
  it("往水里涂陆地当场说有多少格；加了 --land 就不碰水", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), f = path.join(dir, "a.json"), g = path.join(dir, "b.json");
    const fill = (...a: string[]): string => execFileSync(process.execPath, ["cli/main.ts", "fill", f, "terrain", "--t", "hill", "--poly", "14,5 17.5,5 17.5,7 14,7", "-o", g, ...a], { cwd: ROOT, encoding: "utf8" });
    const waters = (file: string): number => sceneAt(openWorld(JSON.parse(readFileSync(file, "utf8"))), 1000, true).g.cells.flat().filter(t => t === "water").length;
    try {
      writeFileSync(f, JSON.stringify(strat())); const n0 = waters(f), said = fill().match(/其中 (\d+) 格原来是水/);
      assert.ok(said, "没说"); assert.strictEqual(n0 - waters(g), +said[1]);
      assert.doesNotMatch(fill("--land"), /原来是水/); assert.strictEqual(waters(g), n0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("多边形涂地形：写成的方块在网格上恰是多边形罩住的那些格", () => {
    const w = strat() as World, m = openWorld(w), runs = polyRuns(m.w, [parsePoly(m.w, "2,2 9.3,3.1 7,10.7 3.3,8")], () => false), before = sceneAt(m, 1000, true).g.cells;
    const on = new Set<string>();
    for (let k = 0; k < runs.d.length; k += 3) for (let i = 0; i < runs.d[k + 2]; i++) on.add(`${runs.d[k]},${runs.d[k + 1] + i}`);
    const st = runsToStamps(m.w, runs, "hill/forest");
    assert.ok(on.size > 5000 && st.length < on.size / 10, `${on.size} 格 ${st.length} 块`);
    m.w.terrainOverrides.push(...st);
    sceneAt(m, 1000, true).g.cells.forEach((row, r) => row.forEach((t, c) => assert.strictEqual(t, on.has(`${r},${c}`) ? "hill/forest" : before[r][c], `${r},${c}`)));
    assert.throws(() => polyRuns(m.w, [parsePoly(m.w, "50,50 51,50 51,51")], () => false), /一格都没有/);
  });
  it("高程文件：高度照样出现在图上，负的成海，地面码定森林、丘陵与湖", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), n = 100;
    try {
      const rows = (f: (x: number, y: number) => number): string => `ncols ${n}\nnrows ${n}\nxllcorner 0\nyllcorner 0\ncellsize 0.1\nNODATA_value -9999\n` + Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => f((c + 0.5) / 10, (n - r - 0.5) / 10)).join(" ")).join("\n");
      writeFileSync(path.join(dir, "h.asc"), rows((x, y) => x > 8 ? -200 : Math.round(100 + 20 * y)));
      writeFileSync(path.join(dir, "c.asc"), rows((x, y) => Math.hypot(x - 4, y - 5) < 0.8 ? 90 : y > 7 ? 1 : x < 2 ? 22 : 0));
      const a = readAsc(path.join(dir, "h.asc")), w = blankWorld({ 名称: "t", worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", bbox: { lonMin: 0, lonMax: 10, latMin: 0, latMax: 10 } }, "2026-01-01");
      w.meta.erode = "none";
      const st = fillHeights(w, a, readAsc(path.join(dir, "c.asc")));
      assert.ok(st.sea > 0 && st.lake > 0);
      const s = sceneAt(openWorld(w), 0), at = (x: number, y: number): string => s.g.cells[Math.floor(y / s.g.step)][Math.floor(x / s.g.step)];
      assert.deepStrictEqual([at(9.5, 5), at(4, 5), at(5, 8.5), at(1, 3), at(6, 3)], ["water", "water", "plain/forest", "hill/grassland", "plain"]);
      for (const [x, y] of [[6, 3], [1, 3], [6, 8.5]]) assert.ok(Math.abs(heightM(s, x, y) - 100 - 20 * y) < 3, `${x},${y}：${heightM(s, x, y)}`);
      writeFileSync(path.join(dir, "bad.asc"), "ncols 3\nnrows 3\nxllcorner 0\nyllcorner 0\ncellsize 1\n1 2 3 4");
      assert.throws(() => readAsc(path.join(dir, "bad.asc")), /应有 3×3＝9 个数，实有 4 个/);
      writeFileSync(path.join(dir, "half.asc"), "ncols 2.5\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\n1 2 3 4 5");
      assert.throws(() => readAsc(path.join(dir, "half.asc")), /格数是整数/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("只换底稿：高程换成新的，图幅、网格、城、疆域、河与侵蚀设置都不动；盖不满图幅就不动手", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), at = (s: string): string => path.join(dir, s), run = (...a: string[]): string => execFileSync(process.execPath, ["cli/main.ts", ...a], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const asc = (name: string, x0: number, n: number, z: (x: number, y: number) => number): void => writeFileSync(at(name), `ncols ${n}\nnrows 40\nxllcorner ${x0}\nyllcorner 20\ncellsize 0.1\nNODATA_value -9999\n` + Array.from({ length: 40 }, (_, r) => Array.from({ length: n }, (_, c) => z(x0 + (c + 0.5) / 10, 24 - (r + 0.5) / 10)).join(" ")).join("\n"));
    try {
      asc("a.asc", 100, 60, () => 300); asc("b.asc", 99, 80, x => (x > 104 ? -40 : 900)); asc("c.asc", 100, 30, () => 5);
      run("new", "strategic", "-o", at("w.json"), "--heights", at("a.asc"), "--radius", "17189");
      const w = JSON.parse(readFileSync(at("w.json"), "utf8"));
      w.meta.erode = "base"; w.factions = [{ id: "f", 名称: "甲", paint: [{ runs: { pd: 0.1, d: [1, 1, 5] } }] }]; w.nodes = [{ id: "c", 名称: "城", type: "city", lon: 102, lat: 22 }]; w.edges = [{ type: "river", 名称: "河", pts: [[101, 21], [103, 21]] }];
      writeFileSync(at("w.json"), JSON.stringify(w));
      assert.throws(() => run("shape", at("w.json"), "--heights", at("c.asc")), (e: { stderr: string }) => /盖不满.*东边缺 3°/.test(e.stderr) || assert.fail(e.stderr));
      assert.deepStrictEqual(JSON.parse(readFileSync(at("w.json"), "utf8")), w, "拒绝的那次没有动文件");
      assert.match(run("shape", at("w.json"), "--heights", at("b.asc"), "-o", at("v.json")), /1 条河没有动/);
      const v = JSON.parse(readFileSync(at("v.json"), "utf8")), s = sceneAt(openWorld(structuredClone(v)), 0, true);
      assert.deepStrictEqual({ ...v, terrainSnap: 0, meta: { ...v.meta, view: 0 } }, { ...w, terrainSnap: 0, meta: { ...w.meta, view: 0 } });
      assert.ok(Math.abs(heightM(s, 102, 22) - 900) < 2 && s.g.cells[10][s.g.cols - 5] === "water");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("同一个进程里接连看几张自动生成的图：种子与格数一样、别的参数不同，各是各的地形与河", () => {
    const at = (o: object): string => { const s = sceneAt(openWorld(blankWorld({ 名称: "t", worldModel: "sphere", planetRadiusKm: 6371, terrain: "auto", genVer: 2, genStyle: "mono", genSeed: 6, genLand: 0.5, genMtn: 0.5, bbox: { lonMin: 100, lonMax: 112, latMin: 30, latMax: 40 }, ...o }, "2026-01-01")), 0); return JSON.stringify([s.g.cells, s.w.edges.map(e => e.pts)]); };
    const say = console.error; console.error = () => {};
    try {
      const a = at({}), land = at({ genLand: 0.2 }), riv = at({ genRiv: 1 });
      assert.ok(a !== land && a !== riv);
      assert.strictEqual(at({}), a);
    } finally { console.error = say; }
  });
  it("星球半径：照高程文件建的战术图也按它算里程，写一度多少公里也行；写重了、写错地方当场说", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), out = path.join(dir, "t.json"), h = path.join(dir, "h.asc");
    const make = (...a: string[]): { m: World["meta"]; err: string } => { const r = spawnSync(process.execPath, ["cli/main.ts", "new", ...a, "-o", out, "--force"], { cwd: ROOT, encoding: "utf8" }); return { m: r.status ? {} : JSON.parse(readFileSync(out, "utf8")).meta, err: r.stderr }; };
    try {
      writeFileSync(h, "ncols 40\nnrows 40\nxllcorner 10\nyllcorner 30\ncellsize 0.005\n" + Array.from({ length: 1600 }, () => 50).join(" "));   // 0.2° 见方
      const tac = ["tactical", "--heights", h, "--year", "1"], side = (m: World["meta"]): number => (m.bbox!.latMax - m.bbox!.latMin) * m.kmPerDeg!;
      const big = make(...tac, "--radius", "17189").m, per = make(...tac, "--km-per-deg", "300").m, earth = make(...tac).m;
      assert.deepStrictEqual([big.kmPerDeg, per.kmPerDeg, earth.kmPerDeg], [300.0046, 300, 111.19]);
      assert.ok(Math.abs(side(big) - 0.2 * 300 * Math.cos(30.1 * Math.PI / 180)) < 0.5, `边长 ${side(big)}`);   // 取较短边：东西向
      assert.strictEqual(make("tactical", "--center", "10,30", "--size", "40", "--year", "1", "--radius", "17189").m.kmPerDeg, 300.0046);
      assert.deepStrictEqual([make(...tac, "--relief", "0.5", "--seed", "7").m, earth].map(m => [m.relief, m.reliefSeed]), [[0.5, 7], [undefined, undefined]], "写了起伏就留着，没写照高程文件的来");
      assert.match(make(...tac, "--radius", "17189", "--km-per-deg", "300").err, /一件事，写一个/);
      assert.match(make("strategic", "--bbox", "0,0,4,4", "--km-per-deg", "300").err, /要配 --flat/);
      assert.match(make("strategic", "--bbox", "0,0,4,4", "--flat", "--radius", "17189").err, /平面图没有半径/);
      const asc = (x0: number, y0: number, W: number, H: number, cell: number): string => { writeFileSync(h, `ncols ${W}\nnrows ${H}\nxllcorner ${x0}\nyllcorner ${y0}\ncellsize ${cell}\n` + Array.from({ length: W * H }, () => 50).join(" ")); return h; };
      const wide = make("tactical", "--heights", asc(10, 30, 80, 20, 0.05), "--year", "1");   // 约 386 × 111 km
      assert.ok(/长 38\d km.*正中间 111 km/.test(wide.err) && /边长≈111km/.test(wide.m.说明!), wide.err + wide.m.说明);
      assert.match(make("strategic", "--heights", asc(170, 0, 20, 10, 1)).err, /跨过了 180° 经线/);
      assert.match(make("tactical", "--heights", asc(0, 84, 30, 20, 0.1), "--year", "1").err, /只到南北纬 85°/);
      const g = gridGeom(make("strategic", "--bbox=-20.7,-40.3,-19,-38.9", "--radius", "17189").m);
      assert.ok(g.cols * g.rows > 590_000 && g.cols * g.rows < 620_000, `空白图 ${g.cols}×${g.rows}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("吃水：浅滩横在当中就从深水道绕，太深的船走不通；没有水深的图说吃水不起作用", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), f = path.join(dir, "w.json"), d = path.join(dir, "s.json"), p = path.join(dir, "p.json"), run = (...a: string[]): { code: number | null; out: string; err: string } => { const r = spawnSync(process.execPath, ["cli/main.ts", ...a], { cwd: ROOT, encoding: "utf8" }); return { code: r.status, out: r.stdout, err: r.stderr }; };
    try {
      writeFileSync(f, JSON.stringify(blankWorld({ 名称: "t", worldModel: "flat", kmPerDeg: 100, terrain: "plain", bbox: { lonMin: 0, lonMax: 16, latMin: 0, latMax: 11 } }, "2026-01-01")));
      writeFileSync(d, JSON.stringify({ rough: 0, land: [{ poly: [[0, 0], [16, 0], [16, 1], [0, 1]] }], seabed: [{ poly: [[7, 0], [9, 0], [9, 11], [7, 11]], depth: 12 }, { line: [[6, 9], [10, 9]], width: 40, depth: 60 }] }));
      assert.strictEqual(run("shape", f, d).code, 0);
      const go = (...a: string[]) => run("route", f, "3,4", "13,4", "--arm", "water", ...a), free = JSON.parse(go("--json").out), deep = JSON.parse(go("--json", "--path", "--draft", "15").out);
      assert.ok(free.里程km < 1010 && deep.里程km > 1300 && deep.吃水 === 15, `${free.里程km} ${deep.里程km}`);
      assert.ok(deep.路线.filter((q: number[]) => q[0] > 7.3 && q[0] < 8.7).every((q: number[], _: number, on: number[][]) => on.length > 5 && Math.abs(q[1] - 9) < 0.4), "只从水道过浅滩");
      const no = go("--draft", "80"); assert.strictEqual(no.code, 1); assert.match(no.out, /走不通.*吃水 80 米/);
      assert.match(run("route", f, "3,4", "13,4", "--draft", "15").err, /要配 --arm water/);
      assert.match(run("at", f, "8,4", "8,9").out, /水深 12 m[\s\S]*水深 60 m/);
      writeFileSync(p, JSON.stringify(strat())); assert.match(run("route", p, "17,5", "19,7", "--arm", "water", "--draft", "5").err, /吃水没有起作用/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("new 建出来的图查不出毛病；选项写错、文件已在都不动手", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), run = (...a: string[]): string => execFileSync(process.execPath, ["cli/main.ts", ...a], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), f = path.join(dir, "a.json"), g = path.join(dir, "b.json");
    const fails = (code: number, re: RegExp, ...a: string[]): void => { try { run(...a); } catch (e) { const x = e as { status: number; stderr: string }; assert.strictEqual(x.status, code); assert.match(x.stderr, re); return; } assert.fail(a.join(" ")); };
    try {
      run("new", "strategic", "-o", f, "--flat", "--km-per-deg", "100", "--bbox", "0,0,20,12", "--span", "1000,1200");
      run("new", "tactical", "-o", g, "--center", "116.8,32.6", "--size", "40", "--calendar-earth", "--year", "383", "--span", "383-12-9,383-12-21", "--real-lon");
      const a = JSON.parse(readFileSync(f, "utf8")), b = JSON.parse(readFileSync(g, "utf8"));
      assert.deepStrictEqual([look(a), look(b)], [[], []]);
      assert.deepStrictEqual([a.meta.span, a.meta.marchVer, b.meta.span[1] - b.meta.span[0], b.meta.lonRef.lon], [[1000, 1200], 3, 12, 116.8]);
      fails(2, /已经有了/, "new", "strategic", "-o", f, "--bbox", "0,0,1,1");
      fails(2, /没有 --bounds/, "new", "strategic", "-o", f, "--bounds", "0,0,1,1");
      fails(2, /是战术图的选项/, "new", "strategic", "-o", f, "--force", "--bbox", "0,0,1,1", "--year", "383");
      fails(2, /没有「render」/, "render", f);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("以河为界", () => {
  const bend: [number, number][] = [[4, 9], [4.5, 7], [7, 6], [8, 8], [9.5, 8.2], [10, 5], [16, 4.6]];
  it("线两侧分得开：河湾里外、两头以外都照走势接着分，拿哪一岸的点当准都一样", () => {
    const north = sameSide(bend, [12, 8]), south = sameSide(bend, [8, 2]);
    for (const [x, y, up] of [[6, 7, true], [8.7, 7, false], [7.5, 6.5, false], [5.5, 6, false], [3, 5, false], [15, 4.9, true], [15, 4.4, false], [19, 6, true], [19, 2, false], [5, 11, true], [1, 11, false]] as [number, number, boolean][]) {
      assert.strictEqual(north(x, y), up, `北 ${x},${y}`); assert.strictEqual(south(x, y), !up, `南 ${x},${y}`);
    }
  });
  it("fill 两岸各涂一次：不叠不漏；线名写错、只写一半都当场说；路过河会报", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), f = path.join(dir, "a.json"), w = strat();
    const run = (...a: string[]): string => execFileSync(process.execPath, ["cli/main.ts", ...a], { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
    const fill = (who: string, by: string, side: string): string => run("fill", f, "territory", "--faction", who, "--land", "--by", by, "--side", side, "--poly", "0,0 20,0 20,12 0,12");
    try {
      w.factions.push({ id: "g", 名称: "乙", color: "#3355aa" }); w.edges = [{ type: "river", 名称: "大河", pts: bend }]; w.nodes[1].lon = 12; w.nodes[1].lat = 8;
      writeFileSync(f, JSON.stringify(w)); fill("甲", "大河", "城"); fill("乙", "大河", "镇");
      const done = JSON.parse(readFileSync(f, "utf8")) as World, g = sceneAt(openWorld(structuredClone(done)), 1000, true).g, land = g.cells.flat().filter(t => t !== "water").length;
      const n = done.factions.map(q => q.paint![0].runs!.d.reduce((s, v, i) => s + (i % 3 === 2 ? v : 0), 0));
      assert.strictEqual(n[0] + n[1], land); assert.ok(n[0] > 0 && n[1] > 0); assert.ok(!look(done).some(q => /叠了/.test(q.msg)));
      assert.match(run("route", f, "城", "镇"), /过河　大河/);
      assert.throws(() => fill("甲", "小河", "城"), /有名称的线：大河/);
      assert.throws(() => run("fill", f, "territory", "--faction", "甲", "--by", "大河", "--poly", "0,0 1,0 1,1"), /要一起写/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("沿途地形", () => {
  it("format 查一样东西：专讲它的表排在最前", () => { assert.match(execFileSync(process.execPath, ["cli/main.ts", "format", "兵种"], { cwd: ROOT, encoding: "utf8" }), /^(.*\n)?兵种 `kind`：\n\n\| 写法/); });
  it("route 说清折合里程是省下来的还是多出来的", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), f = path.join(dir, "a.json"), say = (w: unknown): string => { writeFileSync(f, JSON.stringify(w)); return execFileSync(process.execPath, ["cli/main.ts", "route", f, "a", "b"], { cwd: ROOT, encoding: "utf8" }); };
    try {
      const w = strat(); w.nodes[1].lon = 12; w.nodes[1].lat = 5;
      assert.doesNotMatch(say(w), /折合/);
      assert.match(say({ ...w, edges: [{ type: "road", from: "a", to: "b" }] }), /走道路省下来的[\s\S]*没有道路时/);
      assert.match(say({ ...w, terrainOverrides: [{ lon: 8, lat: 5, t: "mountain", step: 10 }] }), /难走的地方按倍数算/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("route 的用时与网页量距同一个算法：半天的路报半天的时，不拿日行程直接除", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), f = path.join(dir, "a.json"), w = strat(), k = 100;
    const go = (km: number, ...o: string[]): string => execFileSync(process.execPath, ["cli/main.ts", "route", f, "4,5", `${(4 + km / k).toFixed(5)},5`, "--speed", "30", ...o], { cwd: ROOT, encoding: "utf8" });
    try {
      Object.assign(w.meta, { marchVer: 3 }); writeFileSync(f, JSON.stringify(w));
      assert.match(go(15), /30 km\/日　4时/); assert.match(go(30), /30 km\/日　8时/); assert.match(go(45), /30 km\/日　1\.2日/);
      const d = Object.values(JSON.parse(go(30, "--json")).天数 as Record<string, number>);
      assert.ok(d.length === 1 && Math.abs(d[0] - 1 / 3) < 0.002, `${d}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("整球图跨 180°：路上过的河报得出，跨线的官道不算压在水上，180° 经线上那一点在图幅里", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cli-")), f = path.join(dir, "a.json"), w = strat();
    Object.assign(w.meta, { worldModel: "sphere", planetRadiusKm: 6371, bbox: { lonMin: -180, lonMax: 180, latMin: -60, latMax: 60 }, gridN: 360, marchVer: 3 });
    w.terrainOverrides = [{ lon: 0, lat: 0, t: "water", step: 340 }];
    w.nodes[0].lon = 175; w.nodes[0].lat = 5; w.nodes[1].lon = -175; w.nodes[1].lat = 5;
    w.edges = [{ type: "road", from: "a", to: "b" }, { type: "river", 名称: "界河", pts: [[-177, 20], [-177, -20]] }];
    try {
      writeFileSync(f, JSON.stringify(w));
      const run = (...a: string[]): string => execFileSync(process.execPath, ["cli/main.ts", ...a], { cwd: ROOT, encoding: "utf8" });
      assert.match(run("route", f, "a", "b"), /过河　界河/); assert.doesNotMatch(run("at", f, "180,0"), /图幅外/);
      assert.ok(!look(w).some(q => /压在水上/.test(q.msg)));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("高山单列，不算进平原", () => {
    const w = strat(); w.terrainOverrides = [{ lon: 6, lat: 6, t: "alpine", step: 4 }];
    const s = sceneAt(openWorld(w), 1000), r = computeRoute(s.w.meta, s.g, undefined, s.w, 1000, { lon: 5, lat: 6 }, { lon: 7, lat: 6 }, "land").report!;
    assert.ok(r.terr.alpine > 150 && !r.terr.plain, JSON.stringify(r.terr));
  });
});
