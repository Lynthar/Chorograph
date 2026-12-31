/* 设置与新建面板的表单逻辑（app/settingsform）：预填、应用到当前世界、按面板建新图、尺度读数。
   控件的值就是这里的字符串；组件怎么渲染不在这里测。 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { appForm, applyForm, carriedMeta, createForm, newTerrain, newWorld, sizeMeta, sizeReadout, snapBox, snapRiverFate, switchMarch, type CreateCtx, type Form, yearIssue, yearReadout } from "../src/app/settingsform.ts";
import { blankWorld, normalizeWorld } from "../src/core/world.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import { calOf, fmtYear } from "../src/core/calendar.ts";
import { templateTerrain } from "../src/core/battlefield.ts";
import { gridGeom } from "../src/core/grid.ts";
import { canRedoSig, canUndoSig, editVerSig, gridVerSig, readOnlySig, selSig, setWorldState, toastSig, toastUndoable, redoWorld, undoWorld, worldSig } from "../src/app/state.ts";
import { MARCH_STAMP } from "../src/core/units.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { Edge, Meta, TerrainSnap, World } from "../src/core/types.ts";

const TODAY = "2026-01-01", SEED0 = 777;
const BB = { lonMin: 100, lonMax: 110, latMin: 30, latMax: 38 };
const strategic = (meta: Partial<Meta> = {}, extra: object = {}): World => normalizeWorld({ meta: { 名称: "图", worldModel: "sphere", planetRadiusKm: 10000, bbox: BB, terrain: "plain", gridN: 60, ...meta }, nodes: [], ...extra });
const v2 = (meta: Partial<Meta> = {}): World => {
  const w = blankWorld({ 名称: "大陆", worldModel: "sphere", planetRadiusKm: 10000, bbox: BB, terrain: "auto", genVer: 2, genStyle: "multi", genSeed: 5, genLand: 0.4, genMtn: 0.6, genIsl: 0.5, genRiv: 0.5, genWater: 0.5, relief: 0.7 }, TODAY);
  Object.assign(w.meta, meta);
  return w;
};
/** 模板图：底稿用假的（表单逻辑不看里面），河两条，其中一条归用户改过名 */
const template = (): World => {
  const w = blankTacticalWorld({ 名称: "战场", lon: 114, lat: 38, diaKm: 30, battleYear: 5, tpl: "valley", tplSeed: 9, relief: 0.7, lonRef: true }, TODAY);
  w.terrainSnap = { v: 3 } as unknown as TerrainSnap;
  w.edges = [{ type: "river", pts: [[113.9, 38], [114, 38]], ws: [40, 40] }, { type: "river", 名称: "沙河", pts: [[114, 38], [114.1, 38]], ws: [40, 40] }];
  return w;
};
const open = (w: World): void => { selSig.value = null; readOnlySig.value = false; toastSig.value = null; setWorldState(w); };
const now = (): World => worldSig.peek()!;
const form = (): Form => appForm(now().meta, SEED0);
/** 改了几个框再点「应用」，返回回执 */
const apply = (change: Form = {}): string => { const was = form(); applyForm({ ...was, ...change }, was); return toastSig.peek()?.text ?? ""; };

beforeEach(() => open(strategic()));

describe("打开设置什么都不改就点「应用」", () => {
  const shapes: [string, () => World][] = [
    ["第二版自动生成的战略图", () => v2()],
    ["第一版自动生成的图", () => strategic({ terrain: "auto", genSeed: 12, genStyle: "archipelago", relief: 0.7 })],
    ["空白平原，没有起伏", () => strategic()],
    ["示例大陆，带起伏与地球历", () => strategic({ terrain: "sample", relief: 0.7, calendar: { kind: "earth" } })],
    ["各项都设过的图", () => strategic({ relief: 0.33, climate: "arid", exag: 12, contourM: 33, outside: "land", erode: "none", markPx: 20, markNames: { ci: "骑兵" }, vault: "库", calendar: { months: 10, dpm: 40, era: "启" } })],
    ["战场模板图", template],
    ["侵蚀手动档、带没收进底图的涂改", () => strategic({ relief: 0.5, erode: "base" }, { baseOverrides: { height: [], uplift: [] }, heightOverrides: [{ lon: 105, lat: 34, dh: 0.1, step: 0.1 }] })]
  ];
  /** 应用之后：世界、网格、撤销栈与保存都没动，回执说没有改动、不带撤销 */
  const nothing = (mk: () => World, change: Form = {}): void => {
    open(mk());
    const before = structuredClone(now()), ver = gridVerSig.peek(), edits = editVerSig.peek();
    assert.strictEqual(apply(change), "没有要应用的改动");
    assert.deepStrictEqual(now(), before);
    assert.deepStrictEqual([gridVerSig.peek(), editVerSig.peek(), canUndoSig.peek(), toastUndoable(toastSig.peek()!)], [ver, edits, false, false]);
  };
  for (const [name, mk] of shapes) it(name + "：世界零改动、不重建网格、不多一步撤销", () => nothing(mk));
  it("碰过、落下来还是原样的框也算没改：清空种子、名称前后加空格", () => { nothing(() => v2(), { genSeed: "" }); nothing(() => strategic(), { 名称: " 图 " }); });
  it("撤过的那一步还重做得回来", () => {
    open(strategic());
    apply({ 名称: "乙" }); undoWorld();
    apply();
    assert.strictEqual(canRedoSig.peek(), true);
    redoWorld();
    assert.strictEqual(now().meta.名称, "乙");
  });
});

describe("旧战术图换行军耗时口径", () => {
  const bare = (): World => { const w = template(); delete w.meta.marchVer; return w; };
  it("立即执行、一步可撤销：只盖章，别的一个字不动，不重建地形；「应用」不会把章抹掉", () => {
    open(bare());
    const before = structuredClone(now()), ver = gridVerSig.peek();
    switchMarch();
    assert.match(toastSig.peek()!.text, /新口径/);
    assert.deepStrictEqual(now(), { ...before, meta: { ...before.meta, marchVer: MARCH_STAMP } });
    apply({ 名称: "改名" });
    assert.strictEqual(now().meta.marchVer, MARCH_STAMP);
    undoWorld(); undoWorld();
    assert.ok(!("marchVer" in now().meta));
    assert.strictEqual(gridVerSig.peek(), ver);
  });
  it("只读分享的图：不写，也不说换好了", () => {
    open(bare()); readOnlySig.value = true;
    switchMarch();
    assert.ok(!("marchVer" in now().meta));
    assert.doesNotMatch(toastSig.peek()!.text, /新口径/);
  });
});

describe("档外值与旧值不被悄悄换掉", () => {
  const odd: [string, () => World][] = [
    ["改名前的地形初稿 id", () => strategic({ terrain: "旧大陆" as Meta["terrain"], relief: 0.7 })],
    ["滑杆缺键的第二版图", () => { const w = v2(); delete w.meta.genLand; delete w.meta.genWater; return w; }],
    ["不认识的风格与气候", () => strategic({ terrain: "auto", genSeed: 3, genStyle: "怪" as Meta["genStyle"], climate: "怪" as Meta["climate"] })],
    ["出了范围的晕渲夸张", () => strategic({ exag: 1000 })],
    ["没有名字的图", () => { const w = strategic(); delete w.meta.名称; return w; }],
    ["空白平原上留着的生成参数", () => strategic({ genSeed: 8, genStyle: "continent" })]
  ];
  for (const [name, mk] of odd) it(name, () => {
    open(mk());
    const before = structuredClone(now()), ver = gridVerSig.peek();
    apply();
    assert.deepStrictEqual(now(), before);
    assert.strictEqual(gridVerSig.peek(), ver);
  });
});

describe("「应用」只写动过的项", () => {
  it("控件把档外值吸到最近一档：没动过就不写，动了别的项也不带上它", () => {
    open(v2({ genLand: 0.33 }));
    const was = { ...form(), genLand: "0.35" };   // 滑杆一格 0.05，读回来的不是存着的那个数
    applyForm({ ...was, 名称: "新名" }, was);
    assert.strictEqual(now().meta.genLand, 0.33);
    assert.strictEqual(now().meta.名称, "新名");
    applyForm({ ...was, genLand: "0.6" }, was);
    assert.strictEqual(now().meta.genLand, 0.6);
  });
  it("没渲染的行、一项都没选中的单选组：不动", () => {
    open(strategic({ terrain: "旧大陆" as Meta["terrain"], relief: 0.7 }));
    const before = structuredClone(now()), was = form();
    applyForm({ 名称: was.名称 }, was);
    assert.deepStrictEqual(now(), before);
  });
  const quiet: [string, Form, (m: Meta) => unknown, unknown][] = [
    ["名称", { 名称: " 乙 " }, m => m.名称, "乙"], ["名称清空", { 名称: "  " }, m => m.名称, "未命名世界"], ["库名", { vault: "笔记" }, m => m.vault, "笔记"],
    ["气候", { climate: "polar" }, m => m.climate, "polar"], ["晕渲夸张", { exag: "8" }, m => m.exag, 8], ["最细等高距", { contourM: "50" }, m => m.contourM, 50],
    ["记号大小", { mark: "hand", markPx: "99" }, m => m.markPx, 24], ["形状含义", { mn_tri: "弩手" }, m => m.markNames, { tri: "弩手" }], ["纪元前缀", { era: "启" }, m => m.calendar, { era: "启" }]
  ];
  for (const [name, change, get, want] of quiet) it(`${name}：落进去，地形不重建`, () => {
    const ver = gridVerSig.peek();
    apply(change);
    assert.deepStrictEqual(get(now().meta), want);
    assert.strictEqual(gridVerSig.peek(), ver);
  });
  it("动地形的项重建一次，撤销回原样", () => {
    const before = structuredClone(now()), ver = gridVerSig.peek();
    apply({ relief: "0.7", outside: "land" });
    assert.deepStrictEqual([now().meta.relief, now().meta.outside, gridVerSig.peek() - ver], [0.7, "land", 1]);
    undoWorld();
    assert.deepStrictEqual(now(), before);
  });
  it("只读：什么都不写，也不说已应用", () => {
    readOnlySig.value = true;
    assert.ok(!apply({ 名称: "乙" }).includes("已应用"));
    assert.strictEqual(now().meta.名称, "图");
  });
});

describe("换地形初稿", () => {
  const GEN = ["genSeed", "genStyle", "genVer", "genLand", "genMtn", "genIsl", "genRiv", "genWater"] as const;
  it("离开自动生成：生成参数全删，起伏种子留住，生成的河撤下、用户的留着", () => {
    const w = v2(), mine = { id: "mine", type: "river" as const, 名称: "沙河", pts: [[101, 31], [102, 32]] as [number, number][] };
    assert.ok(w.edges.length > 0, "图上有生成的河");
    w.edges = [mine, ...w.edges];
    open(w);
    selSig.value = { kind: "edge", id: now().edges[2].id! };
    assert.strictEqual(apply({ terrain: "plain" }), "已应用到当前世界，自动生成的河一并撤下");
    const m = now().meta;
    assert.deepStrictEqual(GEN.filter(k => k in m), []);
    assert.deepStrictEqual([m.terrain, m.reliefSeed, m.relief, m.gridN], ["plain", 5, 0.7, w.meta.gridN]);
    assert.deepStrictEqual(now().edges, [mine]);
    assert.strictEqual(selSig.peek(), null, "选着的那条河撤下了");
  });
  it("切到自动生成：面板上的生成参数整套落，没碰过的种子框也算数", () => {
    apply({ terrain: "auto", genMtn: "0.8" });
    const m = now().meta;
    assert.deepStrictEqual([m.genVer, m.genStyle, m.genSeed, m.genLand, m.genMtn, m.genIsl, m.genRiv, m.genWater], [2, "mono", SEED0, 0.5, 0.8, 0.5, 0.5, 0.5]);
  });
  it("战场模板换成空白平原：底稿、两个模板键与没改过的河都删，改过的和自己画的留着，回执里说出来；撤销一步全拿回来", () => {
    const w = template(), r = templateTerrain(w.meta, gridGeom(w.meta))!, n = r.edges.length;
    w.terrainSnap = r.snap; w.edges = [...r.edges, { type: "river", pts: [[113.9, 38], [114, 38]] } as Edge, { type: "wall", pts: [[113.9, 38], [114, 38.1]] } as Edge].map((e, i) => ({ id: "e" + i, ...e }));
    w.edges[1].名称 = "沙河";
    open(w);
    const snap = now().terrainSnap, edges = structuredClone(now().edges);
    selSig.value = { kind: "edge", id: edges[n + 1].id! };
    assert.strictEqual(snapRiverFate(now()), `模板带来的河删掉没改过的 ${n - 1} 条，改过的和自己画的 2 条留着`);
    assert.strictEqual(apply({ terrain: "plain" }), `已应用到当前世界；原来的底稿不用了，模板带来的河删掉没改过的 ${n - 1} 条，改过的和自己画的 2 条留着`);
    assert.deepStrictEqual(["terrainSnap" in now(), "tpl" in now().meta, "tplSeed" in now().meta], [false, false, false]);
    assert.deepStrictEqual(now().edges, [edges[1], edges[n], edges[n + 1]]);
    assert.deepStrictEqual(selSig.peek(), { kind: "edge", id: edges[n + 1].id }, "前面删了几条，自己画的那条还选着");
    undoWorld();
    assert.strictEqual(now().terrainSnap, snap);
    assert.deepStrictEqual([now().meta.terrain, now().meta.tpl, now().meta.tplSeed], ["snapshot", "valley", 9]);
    assert.deepStrictEqual(now().edges, edges);
    assert.strictEqual(canUndoSig.peek(), false, "一次应用只占一步");
  });
  it("从母图生成的战术图换掉底稿：带过来的河分不出哪几条归用户，全留着", () => {
    const w = template(), r = templateTerrain(w.meta, gridGeom(w.meta))!;
    w.terrainSnap = r.snap; w.edges = r.edges; delete w.meta.tpl; delete w.meta.tplSeed;
    open(w);
    const edges = structuredClone(now().edges);
    assert.strictEqual(apply({ terrain: "plain" }), `已应用到当前世界；原来的底稿不用了，图上的 ${edges.length} 条河留着，不要的自己删`);
    assert.deepStrictEqual([now().edges, "terrainSnap" in now()], [edges, false]);
  });
  it("种子框清空：不动种子", () => {
    open(v2());
    const before = structuredClone(now());
    apply({ genSeed: "" });
    assert.deepStrictEqual(now(), before);
    apply({ genSeed: "", 名称: "乙" });
    assert.strictEqual(now().meta.genSeed, 5);
  });
  it("第一版的图换种子：照第一版的两档写，不升成第二版", () => {
    open(strategic({ terrain: "auto", genSeed: 12, genStyle: "continent" }));
    apply({ genSeed: "13", genStyle: "archipelago" });
    assert.deepStrictEqual([now().meta.genSeed, now().meta.genStyle, now().meta.genVer], [13, "archipelago", undefined]);
  });
});

/* ---------- 新建 ---------- */
const ctx = (from: Meta | null, tac: boolean): CreateCtx => ({ from, tac, shown: createForm(from, tac, SEED0, ""), templates: [] });
/** 打开新建面板、改几个框、建图 */
const create = (from: Meta | null, tac: boolean, change: Form = {}): World => { const c = ctx(from, tac); return newWorld({ cal: "default", ...c.shown, ...change }, c, TODAY); };

describe("按面板建新图", () => {
  it("什么都不改就建：战略图与战术战场各有各的缺省", () => {
    const s = create(null, false).meta, t = create(null, true).meta;
    assert.deepStrictEqual([s.名称, s.worldModel, s.planetRadiusKm, s.bbox, s.terrain, s.genVer, s.genSeed, s.relief, s.climate, s.calendar],
      ["新地图", "sphere", 10000, { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 }, "auto", 2, SEED0, 0.7, undefined, undefined]);
    assert.deepStrictEqual([t.名称, t.mapKind, t.terrain, t.relief, t.reliefSeed, t.kmPerDeg, t.frontStyle, !!t.lonRef, t.tpl], ["新战场", "tactical", "plain", 0.7, SEED0, 111.19, undefined, true, undefined]);
    assert.deepStrictEqual(validateWorld(create(null, true)).fatal, []);
  });
  it("「以此参数新建」原样建出来：尺度、生成参数、起伏、气候、等高距、历法都跟着", () => {
    const m = v2({ climate: "arid", contourM: 50, calendar: { months: 10, dpm: 40 } }).meta, got = create(m, false, { cal: "keep" }).meta;
    for (const k of ["名称", "worldModel", "planetRadiusKm", "bbox", "gridN", "terrain", "genVer", "genStyle", "genSeed", "genLand", "genMtn", "genIsl", "genRiv", "genWater", "relief", "climate", "contourM", "calendar"] as const)
      assert.deepStrictEqual(got[k], m[k], k);
  });
  it("「以此参数新建」自战场模板图：同一个模板、种子、中心与边长；底稿不跟着走的图退回空白平原", () => {
    const m = template().meta, got = create(m, true).meta;
    for (const k of ["terrain", "tpl", "tplSeed", "bbox", "gridN", "kmPerDeg", "lonRef", "relief"] as const) assert.deepStrictEqual(got[k], m[k], k);
    const child = structuredClone(m); delete child.tpl; delete child.tplSeed;
    assert.strictEqual(create(child, true).meta.terrain, "plain");
  });
  it("战役年份收年与年-月，六位数照收；读不出、带日、大到折成日数记不下的都报原因，没填的不报", () => {
    const issue = (cal: string, byear: string, tac = true): string => { const c = ctx(null, tac); return yearIssue({ ...c.shown, cal, byear }, c); };
    for (const [cal, y] of [["earth", "1815"], ["earth", " 前204 "], ["earth", "1815-6"], ["earth", "1815年6月"], ["earth", ""], ["default", "3107"], ["default", "3107-3"], ["default", "3107.5"], ["default", "-999999"], ["default", "  "]]) assert.strictEqual(issue(cal, y), "", y);
    assert.strictEqual(create(null, true, { byear: "-999999" }).meta.battleYear, -999999);
    assert.strictEqual(issue("earth", "1815-6-18"), "日期无法识别：1815-6-18　这一格写年或年-月，如 1815 / 前204-8");
    assert.strictEqual(issue("earth", "abc"), "日期无法识别：abc　这一格写年或年-月，如 1815 / 前204-8");
    assert.strictEqual(issue("default", "3107-6-18"), "日期无法识别：3107-6-18　这一格写年或年-月，如 3107 / 3107-3", "不只读开头那截数");
    assert.strictEqual(issue("default", "1e300"), "时刻太大，记不下：1e300");
    for (const s of ["1815-13", "1815/0"]) assert.match(issue("earth", s), /^日期无法识别/, s);
    assert.strictEqual(issue("earth", "abc", false), "", "战略图没有这一格");
  });
  it("战役年份旁边写着读成了哪一年：负数与「前」各是哪一年、没填按哪一年，读不出就不写；与建出来的图是同一年", () => {
    const say = (cal: string, byear: string): string => { const c = ctx(null, true); return yearReadout({ ...c.shown, cal, byear }, c); };
    for (const [cal, y, want] of [["earth", "-204-8", "公元前205年8月"], ["earth", "前204-8", "公元前204年8月"], ["earth", "1815年", "公元1815"], ["default", "前204", "SE-203"], ["default", "前204-8", "SE-203·8月"], ["default", "3107", "SE3107"]] as const) {
      assert.strictEqual(say(cal, y), `时间轴从 ${want} 起`, y);
      const m = create(null, true, { cal, byear: y }).meta;
      assert.strictEqual(fmtYear(calOf(m.calendar), m.battleYear!), want, y);
    }
    assert.deepStrictEqual([say("earth", " "), say("default", ""), say("earth", "abc")], ["没填，时间轴从 公元前1 起", "没填，时间轴从 SE0 起", ""]);
  });
  it("战役年份跟着重开的面板带回来：公历的公元前后、内置历法的年与年月；没填的还是空的", () => {
    for (const [cal, byear, shown] of [["earth", "1815", "1815"], ["earth", "-260", "前261"], ["earth", "前204-3", "前204-3"], ["default", "3107", "3107"], ["default", "3107-3", "3107-3"], ["default", "", ""]] as const) {
      const m = create(null, true, { cal, byear }).meta, again = createForm(m, true, SEED0, "");
      assert.strictEqual(again.byear, shown);
      const got = create(m, true, { cal }).meta;
      assert.deepStrictEqual([got.battleYear, got.tacSpan], [m.battleYear, m.tacSpan], byear);
    }
    assert.strictEqual(createForm(strategic().meta, true, SEED0, "").byear, "", "从战略图来的没有这一项");
  });
  it("战术战场选的气候建出来就有", () => assert.strictEqual(create(null, true, { climate: "polar" }).meta.climate, "polar"));
  it("清空了的框照打开面板时那个数建，读数报的就是建出来的那张", () => {
    const m = blankTacticalWorld({ 名称: "战场", lon: 114, lat: 38, diaKm: 60, battleYear: 5 }, TODAY).meta;
    for (const [from, tac, blank] of [[null, true, { dia: "", clon: "", clat: "" }], [m, true, { dia: "" }], [null, false, { radius: "", lonMin: "", latMax: "" }],
      [null, false, { model: "flat", kmdeg: "" }]] as const) {
      const c = ctx(from, tac), v = { cal: "default", ...c.shown, ...blank }, built = newWorld(v, c, TODAY).meta, whole = newWorld({ ...v, ...Object.fromEntries(Object.keys(blank).filter(k => k !== "model").map(k => [k, c.shown[k as keyof Form]])) }, c, TODAY).meta;
      assert.deepStrictEqual([built.bbox, built.planetRadiusKm, built.kmPerDeg], [whole.bbox, whole.planetRadiusKm, whole.kmPerDeg]);
      assert.strictEqual(sizeReadout(sizeMeta(v, c)), sizeReadout(built));
    }
  });
  it("清空的种子框照打开面板时那颗；模板过了边长上限退回空白平原", () => {
    assert.strictEqual(create(v2().meta, false, { genSeed: "" }).meta.genSeed, 5);
    assert.strictEqual(create(template().meta, true, { tplSeed: "" }).meta.tplSeed, 9);
    assert.deepStrictEqual([create(null, true, { terrain: "tpl", dia: "300" }).meta.terrain, create(null, true, { terrain: "tpl", dia: "300" }).meta.tpl], ["plain", undefined]);
  });
  it("球面图幅不跨 180° 经线；从早先建的跨线图「以此参数新建」也不跨", () => {
    const b = create(null, false, { lonMin: "150", lonMax: "210" }).meta.bbox!;
    assert.deepStrictEqual([b.lonMin, b.lonMax], [150, 180]);
    const old = strategic({ bbox: { lonMin: 170, lonMax: 200, latMin: 0, latMax: 10 } }).meta, n = create(old, false).meta.bbox!;
    assert.deepStrictEqual([n.lonMin, n.lonMax], [170, 180]);
    for (const [lo, hi] of [["190", "230"], ["-230", "-190"]]) { const x = create(null, false, { lonMin: lo, lonMax: hi }).meta.bbox!; assert.ok(x.lonMax > x.lonMin && x.lonMin >= -180 && x.lonMax <= 180); }
    const whole = create(null, false, { lonMin: "-180", lonMax: "180" }).meta.bbox!;
    assert.deepStrictEqual([whole.lonMin, whole.lonMax], [-180, 180], "整颗星球照收");
    assert.deepStrictEqual(create(null, false, { model: "flat", lonMin: "0", lonMax: "400" }).meta.bbox!.lonMax, 400, "平面的度是标尺，不受影响");
  });
});

describe("经纬四框收成能建的图幅，改了就说为什么", () => {
  const shown = createForm(null, false, SEED0, "");
  const snap = (model: string, lonMin: number, lonMax: number, latMin = 22, latMax = 54): ReturnType<typeof snapBox> =>
    snapBox({ model, lonMin: String(lonMin), lonMax: String(lonMax), latMin: String(latMin), latMax: String(latMax) }, shown);
  it("域内的一字不动、不出声", () => {
    for (const [model, lonMin, lonMax, latMin, latMax] of [["sphere", 82, 130, 22, 54], ["sphere", -180, 180, -90, 90], ["flat", 0, 3000, 0, 1000]] as const)
      assert.deepStrictEqual(snap(model, lonMin, lonMax, latMin, latMax), { box: { lonMin, lonMax, latMin, latMax }, note: "" });
  });
  it("起止填反：讲的是起止次序，报改成了多少", () => {
    assert.strictEqual(snap("sphere", 130, 82).note, "经度的「止」要大于「起」，跨 180° 经线的图幅不支持；经度改成 130 ~ 131");
    assert.strictEqual(snap("sphere", 82, 130, 54, 22).note, "纬度的「止」要大于「起」；纬度改成 54 ~ 55");
    assert.strictEqual(snap("flat", 130, 82).note, "经度的「止」要大于「起」；经度改成 130 ~ 131", "平面没有 180° 这回事");
  });
  it("跨 180° 经线：说不支持、该怎么写", () => {
    for (const r of [snap("sphere", 150, 210), snap("sphere", -200, -150)]) assert.match(r.note, /跨 180° 经线的图幅不支持（东经 190° 写成 -170/);
    assert.match(snap("sphere", 170, -170).note, /跨 180° 经线的图幅不支持/);
  });
  it("超出纬度与平面的上限：说的是上限", () => {
    assert.match(snap("sphere", 82, 130, -100, 54).note, /纬度只收 -90 ~ 90；纬度改成 -90 ~ 54/);
    assert.match(snap("flat", 0, 9000).note, /经跨最多 3600、纬跨最多 1700/);
  });
  it("清空一个框：回到打开面板时的值", () => {
    const r = snapBox({ model: "sphere", lonMin: "", lonMax: "120", latMin: "22", latMax: "54" }, shown);
    assert.deepStrictEqual(r, { box: { lonMin: 82, lonMax: 120, latMin: 22, latMax: 54 }, note: "经纬范围只收数字，空着的回到打开面板时的值" });
  });
});

describe("尺度读数", () => {
  const strat = (o: Form): string => { const c = ctx(null, false); return sizeReadout(sizeMeta({ ...c.shown, ...o }, c)); };
  it("战略图先报宽高多少公里", () => {
    assert.match(strat({}), /^约 6602 × 5585 km · /);
    assert.match(strat({ model: "flat", kmdeg: "111", lonMin: "0", lonMax: "40", latMin: "0", latMax: "30" }), /^约 4440 × 3330 km · /);
  });
  it("图大到格子放粗、笔刷分不出 32 档时说原因；小图的笔刷跟着格子变细，32 档都在", () => {
    assert.doesNotMatch(strat({}), /档/);
    assert.match(strat({ lonMin: "-180", lonMax: "180", latMin: "-90", latMax: "90" }), /格子放粗/);
    const small = strat({ lonMin: "100", lonMax: "100.2", latMin: "30", latMax: "30.2" });
    assert.match(small, /格边 58\d m · 最小笔刷实得 1\.7 km$/);
  });
  it("战术战场报边长与网格", () => {
    const c = ctx(null, true);
    assert.match(sizeReadout(sizeMeta({ ...c.shown, dia: "60" }, c)), /边长 60 km ⇒ 网格 600×600 · 格边 100 m/);
    assert.match(sizeReadout(sizeMeta({ ...c.shown, dia: "1000" }, c)), /边长 1000 km .*格子放粗/);
  });
});

describe("「以此参数新建」带过去的是面板里现在的值", () => {
  it("改了没应用的也带上，当前图不动", () => {
    open(v2());
    const before = structuredClone(now()), was = form(), m = carriedMeta(now(), { ...was, genSeed: "42", relief: "1", climate: "polar" }, was);
    assert.deepStrictEqual([m.genSeed, m.relief, m.climate, m.genStyle], [42, 1, "polar", "multi"]);
    assert.deepStrictEqual(now(), before);
    assert.strictEqual(create(m, false).meta.genSeed, 42);
  });
  it("模板图改选空白平原：带过去的是空白平原，当前图的底稿还在", () => {
    open(template());
    const was = form(), m = carriedMeta(now(), { ...was, terrain: "plain" }, was);
    assert.deepStrictEqual([m.terrain, m.tpl, newTerrain(m, true)], ["plain", undefined, "plain"]);
    assert.ok(now().terrainSnap && now().meta.tpl === "valley");
  });
});
