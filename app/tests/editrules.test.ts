/* 编辑动作的规矩：提交（改没改、占不占撤销步）、擦除（只擦这支笔那一轴）、撤销（回执只撤自己那一步）、删除与新增的后果。
   组件（.tsx）不进 node:test，这里锁它们调用的那一层。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/app/state.ts";
import { type EraNew, NEW_FACTION, addEvent, addEventNear, addLabel, addNode, applyEdgeForm, applyFactionForm, applyNodeForm, applyUnitForm, factionPick, hideDecor, paintHeightPath, paintTerrainPath, removeFaction, wipeHeightPath, type TerrainStroke } from "../src/app/editops.ts";
import { buildGridCells, type Grid } from "../src/core/grid.ts";
import { interpolatePath } from "../src/core/brush.ts";
import { LANDFORM_ORDER, canonComposite, parseComposite } from "../src/core/constants.ts";
import { DH_MAX_M, elevUnitM } from "../src/core/elev.ts";
import { activeAt } from "../src/core/time.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { ecoForeignIdsInDisc } from "../src/render/decor.ts";
import type { Edge, Faction, Meta, TerrainOverride, Timed, Unit, World, WorldNode } from "../src/core/types.ts";

const W = (o: object = {}): World => normalizeWorld({ meta: { 名称: "图" }, nodes: [], factions: [], edges: [], units: [], ...o });
const open = (o: object = {}): World => { S.setWorldState(W(o)); S.toastSig.value = null; return S.worldSig.value!; };
const now = (): World => S.worldSig.value!;
const city = (id: string, o: object = {}): object => ({ id, 名称: id, type: "city", lon: 100, lat: 30, ...o });

describe("撤销与重做之后的选中", () => {
  const all = (): object => ({ nodes: [city("a"), city("b")], factions: [{ id: "f", 名称: "甲", color: "#111111" }], units: [{ id: "u", lon: 1, lat: 1 }, { id: "v", lon: 2, lat: 2 }], decor: [{ id: "d", lon: 1, lat: 1, kind: "tree", size: 1 }] });
  const river = (名称: string, x: number): object => ({ type: "river", 名称, pts: [[x, 0], [x, 9]] });
  it("地点、部队、布景、派系：改了再撤、再重做，选中与开着的表单都在；撤到它还没有的时候＝不选", () => {
    for (const [kind, id, list] of [["node", "a", "nodes"], ["unit", "u", "units"], ["decor", "d", "decor"], ["faction", "f", "factions"]] as const) {
      open(all());
      S.selSig.value = { kind, id }; S.inspEditSig.value = true;
      const turn = S.selTurnSig.value;
      S.mutateWorld(w => { (w[list] as { id: string; note?: string }[]).find(x => x.id === id)!.note = "改"; });
      S.undoWorld(); S.redoWorld(); S.undoWorld();
      assert.deepEqual([S.selSig.value, S.inspEditSig.value, S.selTurnSig.value], [{ kind, id }, true, turn], kind);
      assert.ok(!("note" in (now()[list] as { id: string }[]).find(x => x.id === id)!), "读得到的是撤销后的那份");
    }
    let id = "";
    S.mutateWorld(w => { id = addNode(w, "新城", 1, 1, "city").id; });
    S.selSig.value = { kind: "node", id };
    S.undoWorld();
    assert.equal(S.selSig.value, null);
  });
  it("多选：留下还在的，一个不剩＝不选", () => {
    open(all());
    let id = "";
    S.mutateWorld(w => { id = addNode(w, "新城", 1, 1, "city").id; });
    S.selSig.value = { kind: "multi", ids: ["a", id], unitIds: ["u"] };
    S.undoWorld();
    assert.deepEqual(S.selMembers(S.selSig.value), { nodeIds: ["a"], unitIds: ["u"], decorIds: [] });
    S.redoWorld(); S.selSig.value = { kind: "multi", ids: [id] }; S.undoWorld();
    assert.equal(S.selSig.value, null);
  });
  it("连线没有 id：改的就是它、或它原样挪了位置，认得出；和别的一起变了、有两条一模一样的，认不准就不选", () => {
    const pick = (idx: number): number => { S.selSig.value = { kind: "edge", idx }; S.inspEditSig.value = true; return S.selTurnSig.value; };
    open({ edges: [river("一", 1), river("二", 2), river("三", 3)] });
    let turn = pick(1);
    S.mutateWorld(w => { w.edges[1].名称 = "改名"; });
    S.undoWorld();
    assert.deepEqual([S.selSig.value, S.inspEditSig.value, S.selTurnSig.value, now().edges[1].名称], [{ kind: "edge", idx: 1 }, true, turn, "二"]);
    S.mutateWorld(w => { w.edges.shift(); });
    turn = pick(1);
    S.undoWorld();
    assert.deepEqual([S.selSig.value, S.inspEditSig.value, S.selTurnSig.value], [{ kind: "edge", idx: 2 }, true, turn], "前面那条回来了：还是「三」");
    S.mutateWorld(w => { w.edges[0].名称 = "甲"; w.edges[2].名称 = "丙"; });
    S.undoWorld();
    assert.equal(S.selSig.value, null);
    open({ edges: [river("一", 1), river("同", 2), river("同", 2)] });
    S.mutateWorld(w => { w.edges.splice(1, 1); w.edges.reverse(); });
    pick(0);
    S.undoWorld();
    assert.equal(S.selSig.value, null);
  });
  it("作战线与连线同一条规矩：线还在，悬浮框与挂着它的事件点都留着，再改另记一步；线没了才收", () => {
    const line = (label: string, x: number): object => ({ kind: "defense", label, pts: [[x, 1], [x, 2]] });
    for (const evId of ["ev", null]) {
      const three = [line("一", 1), line("二", 2), line("三", 3)];
      open(evId ? { nodes: [city("ev", { type: "event", year: 3, ops: three })] } : { nodes: [city("ev")], ops: three });
      const ops = () => (evId ? now().nodes[0].ops : now().ops)!, picked = () => [S.opSelSig.value, S.selSig.value], node = evId ? { kind: "node", id: "ev" } : null;
      S.selectOp(evId, 1);
      S.opEdit(op => { op.label = "改"; });
      S.undoWorld(); assert.deepEqual([...picked(), ops()[1].label], [{ evId, i: 1 }, node, "二"]);
      S.redoWorld(); assert.deepEqual([...picked(), ops()[1].label], [{ evId, i: 1 }, node, "改"]);
      S.opEdit(op => { op.label = "再改"; });
      S.undoWorld(); assert.equal(ops()[1].label, "改", "撤销之后的改动另记了一步");
      S.mutateWorld(w => { w.nodes[0].名称 = "别处"; }); S.undoWorld();
      assert.deepEqual(S.opSelSig.value, { evId, i: 1 }, "撤的是别处的改动");
      S.mutateWorld(() => { ops().shift(); }); S.selectOp(evId, 0);
      S.undoWorld(); assert.deepEqual(S.opSelSig.value, { evId, i: 1 }, "前面那条回来了：还是它");
      S.mutateWorld(() => { ops().push(line("新", 9) as never); }); S.selectOp(evId, 3);
      S.undoWorld(); assert.deepEqual(picked(), [null, node], "刚画的那条没了：收起");
    }
  });
});

describe("提交：改没改与撤销步", () => {
  it("回调返回 false＝一个字没改：不留撤销步、不广播，被清掉的重做也接得回来", () => {
    open({ nodes: [city("a")] });
    S.mutateWorld(w => { w.nodes[0].名称 = "乙"; });
    S.undoWorld();
    const before = now(), ver = S.editVerSig.value;
    S.mutateWorld(() => false);
    assert.equal(now(), before); assert.equal(S.editVerSig.value, ver);
    assert.deepEqual([S.canUndoSig.value, S.canRedoSig.value], [false, true]);
    S.redoWorld();
    assert.equal(now().nodes[0].名称, "乙");
  });
  it("提交一格：改了＝一步撤销；改完与改前逐字相同＝不占撤销步；对象没了＝不动", () => {
    open({ nodes: [city("a")] });
    const put = (名称: string, id = "a"): boolean => S.commitEdit("node", w => w.nodes.find(n => n.id === id), n => { n.名称 = 名称; });
    assert.equal(put("乙"), true); assert.equal(put("乙"), false); assert.equal(put("丙", "没有"), false);
    S.undoWorld();
    assert.equal(now().nodes[0].名称, "a"); assert.equal(S.canUndoSig.value, false);
  });
  const toastText = (): string => S.toastSig.value?.text ?? "";
  it("四张表单只动交来的那几格：缺席的键一个不碰（手编档里的写法也不顺手规范化），名称只填空白＝不改", () => {
    const u = { id: "u", 名称: "营", kind: "mart", arm: "water", strength: 0.5, speed: -1, range: 9, ranges: [{ km: 3 }], track: [] } as unknown as Unit;
    const n = { id: "n", 名称: "城", type: "city", lon: 1, lat: 2, radiusKm: -3, 字段: { 人口: "" } } as unknown as WorldNode;
    const e = { type: "river", widthM: -1, mz: [0, 5], pts: [[0, 0], [1, 1]] } as unknown as Edge, f = { id: "f", 名称: "甲", note: "" } as unknown as Faction;
    const was = structuredClone([u, n, e, f]);
    applyUnitForm(u, { 名称: " " }); applyNodeForm(n, { 名称: "  " }); applyEdgeForm(e, {}); applyFactionForm(f, { 名称: "" });
    assert.deepEqual([u, n, e, f], was);
    applyUnitForm(u, { speed: "40" }); applyFactionForm(f, { color: "#123456" });
    assert.deepEqual([u, f], [{ ...was[0], speed: 40 }, { ...was[3], color: "#123456" }]);
    applyUnitForm(u, { kind: "linf" });
    assert.ok(!("arm" in u) && !("range" in u) && !("ranges" in u), "换成没有远程火力、只能陆行的兵种：够不着的键清掉");
  });
  it("提交一格：只报这次改出来的新问题", async () => {
    open({ nodes: [city("a", { since: 9, until: 3 })] });
    const say = async (fn: (n: WorldNode) => void): Promise<string> => {
      S.toastSig.value = null;
      S.commitEdit("node", w => w.nodes[0], fn);
      await new Promise(r => setTimeout(r, 5));
      return toastText();
    };
    assert.equal(await say(n => { n.名称 = "乙"; }), "", "旧档带来的倒置不念");
    assert.match(await say(n => { n.until = 5; }), /起讫倒置/);
  });
});

describe("换选与表单", () => {
  it("换选别的对象＝表单收起、算一次换选；连线只是下标挪了（前面删了一条）＝还是同一条，表单不收", () => {
    open({ nodes: [city("a"), city("b")], edges: [1, 2, 3].map(i => ({ type: "river", 名称: "河" + i, pts: [[100, 30], [101, 30 + i]] })) });
    S.selSig.value = { kind: "edge", idx: 2 }; S.inspEditSig.value = true;
    const turn = S.selTurnSig.value;
    S.deleteEdgeIdx(0);
    assert.deepEqual([S.selSig.value, S.inspEditSig.value, S.selTurnSig.value], [{ kind: "edge", idx: 1 }, true, turn]);
    S.selSig.value = { kind: "edge", idx: 1 };
    assert.equal(S.inspEditSig.value, true, "重新选中同一条不算换");
    S.selSig.value = { kind: "node", id: "a" };
    assert.deepEqual([S.inspEditSig.value, S.selTurnSig.value], [false, turn + 1]);
  });
});

describe("撤销：回执只撤它自己那一步", () => {
  const rename = (名称: string): void => { S.mutateWorld(w => { w.nodes[0].名称 = 名称; }); };
  it("那一步还在栈顶才算数：先被撤过、之后又有新改动、换了图都作废", () => {
    open({ nodes: [city("a")] });
    rename("乙"); S.showToast("改了名", { undo: true });
    const t = S.toastSig.value!;
    assert.equal(S.toastUndoable(t), true);
    S.undoWorld();
    assert.equal(S.toastUndoable(t), false, "撤过了");
    S.undoToast(t);
    assert.equal(now().nodes[0].名称, "a", "再点也不多退");
    S.redoWorld();
    rename("丙"); S.showToast("改了名", { undo: true });
    const u = S.toastSig.value!;
    rename("丁");
    assert.equal(S.toastUndoable(u), false, "之后又改过");
    S.undoToast(u);
    assert.equal(now().nodes[0].名称, "丁");
    rename("戊"); S.showToast("改了名", { undo: true });
    const v = S.toastSig.value!;
    S.setWorldState(W());
    assert.equal(S.toastUndoable(v), false, "换了图");
  });
  it("对得上就撤那一步；不带撤销的回执没有这个钮", () => {
    open({ nodes: [city("a")] });
    rename("乙"); S.showToast("改了名", { undo: true });
    S.undoToast(S.toastSig.value!);
    assert.equal(now().nodes[0].名称, "a");
    S.showToast("只说一声");
    assert.equal(S.toastUndoable(S.toastSig.value!), false);
  });
});

/* 4 × 4 度、1° 一格的平原：格心 101.5, 31.5 是第 (1,1) 格 */
const BB = { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 };
const M4 = (o: object = {}): Meta => ({ terrain: "plain", gridN: 4, bbox: BB, ...o }) as Meta;
const P: [number, number][] = [[101.5, 31.5]];
const grid = (w: World, yr = 0): Grid => buildGridCells(w.meta, w.terrainOverrides, yr);
const cell = (w: World, yr = 0): string => grid(w, yr).cells[1][1];
const paint = (w: World, t: string, axis: "lf" | "eco", erase = false, yr = 0): boolean => paintTerrainPath(w, grid(w, yr), yr, P, t, 1, erase, null, axis);
const tw = (ov: TerrainOverride[] = [], meta: object = {}): World => W({ meta: M4(meta), terrainOverrides: ov });

describe("擦除：橡皮只把这支笔那一轴擦回底稿", () => {
  it("生态橡皮：山留着、林没了；底下本就是平原的整枚删掉", () => {
    const w = tw();
    paint(w, "mountain", "lf"); paint(w, "plain/forest", "eco");
    assert.equal(cell(w), "mountain/forest");
    assert.equal(paint(w, "plain/forest", "eco", true), true);
    assert.deepEqual([cell(w), w.terrainOverrides.length], ["mountain", 1]);
    assert.equal(paint(w, "plain/forest", "eco", true), false, "再擦＝空笔");
    const v = tw();
    paint(v, "plain/forest", "eco");
    paint(v, "plain/forest", "eco", true);
    assert.deepEqual([cell(v), v.terrainOverrides.length], ["plain", 0], "地貌就是底稿的：什么都不剩");
  });
  it("地貌橡皮：山擦回平原、林留着；底稿自己有生态的格擦掉生态涂改后回到底稿那种", () => {
    const w = tw();
    paint(w, "mountain", "lf"); paint(w, "plain/forest", "eco");
    paint(w, "plain", "lf", true);
    assert.deepEqual([cell(w), w.terrainOverrides.length], ["plain/forest", 1]);
    /* 继承来的粗块章垫在下面（细橡皮擦不动它），相当于底稿 */
    const under: TerrainOverride = { lon: 102, lat: 32, t: "hill/forest", step: 4 }, v = tw([under]);
    paint(v, "hill/desert", "eco");
    assert.equal(cell(v), "hill/desert");
    paint(v, "hill/desert", "eco", true);
    assert.deepEqual([cell(v), v.terrainOverrides], ["hill/forest", [under]]);
  });
  it("带时段的章：擦完时段还在；当刻不生效的章不碰", () => {
    const o: TerrainOverride = { lon: 101.5, lat: 31.5, t: "mountain/forest", since: 10, until: 20 };
    const w = tw([{ ...o }]);
    assert.equal(paint(w, "plain/forest", "eco", true, 5), false);
    paint(w, "plain/forest", "eco", true, 15);
    assert.deepEqual(w.terrainOverrides, [{ ...o, t: "mountain" }]);
  });
  it("手动档：擦之前先钉住侵蚀看到的那份，钉住的数组与里面的章一个字不动", () => {
    const w = tw([{ lon: 101.5, lat: 31.5, t: "mountain/forest" }], { erode: "base" }), was = w.terrainOverrides;
    paint(w, "plain/forest", "eco", true);
    assert.equal(w.baseOverrides!.terrain, was);
    assert.deepEqual(was, [{ lon: 101.5, lat: 31.5, t: "mountain/forest" }]);
    assert.equal(w.terrainOverrides[0].t, "mountain");
  });
  it("手雕高程擦回原样：只擦笔下、当刻生效的；手动档先钉；空擦＝没改动", () => {
    const w = tw([], { erode: "base" });
    w.baseOverrides = {};
    paintHeightPath(w, grid(w), [[101.5, 31.5]], 0.1, 1); paintHeightPath(w, grid(w), [[103.5, 33.5]], 0.1, 1);
    w.heightOverrides!.push({ lon: 101.5, lat: 31.5, dh: 0.3, since: 50 });
    w.baseOverrides = {};   // 相当于点过「侵蚀」：现状整个收进底图
    const was = w.heightOverrides!;
    assert.equal(wipeHeightPath(w, grid(w), 0, P, 1), true);
    assert.deepEqual(w.heightOverrides!.map(o => [o.lon, o.since ?? null]), [[103.5, null], [101.5, 50]]);
    assert.notEqual(w.heightOverrides, was, "换新数组");
    assert.equal(w.baseOverrides.height!.length, 3, "侵蚀看到的还是擦之前那份");
    assert.equal(wipeHeightPath(w, grid(w), 0, P, 1), false);
    assert.equal(wipeHeightPath(tw(), grid(tw()), 0, P, 1), false, "没有手雕高程的图");
  });
});

describe("高程笔：一笔之内每格至多加一次；雕刻、擦回原样与地貌笔的复位盖着同一片格", () => {
  type Pt = readonly [number, number];
  const M = { worldModel: "flat", terrain: "plain", mapKind: "tactical", kmPerDeg: 111.19, bbox: { lonMin: 100, lonMax: 100.12, latMin: 30, latMax: 30.12 } } as unknown as Meta;
  const g = buildGridCells(M, [], 0), DH = 0.01;
  const blank = (): World => ({ meta: M, nodes: [], edges: [], factions: [], units: [], decor: [], terrainOverrides: [] }) as unknown as World;
  /** 一笔：路径以格为单位，每 every 格来一个指针事件（Infinity＝一段一个）；dab＝事件之间照地貌笔那样补插 */
  const stroke = (path: readonly Pt[], R: number, every: number, put: (pts: [number, number][]) => void, dab = false): void => {
    const ll = (ps: readonly Pt[]): [number, number][] => ps.map(([x, y]) => [100 + x * g.step, 30 + y * g.step]);
    put(ll([path[0]]));
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / every));
      const at = (t: number): Pt => [a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n];
      for (let t = 1; t <= n; t++) put(ll(dab ? interpolatePath([at(t)], ...at(t - 1), Math.max(0.9, 0.75 * R), 1e9) : [at(t)]));
    }
  };
  const sculpt = (w: World, path: readonly Pt[], R: number, every: number, e: EraNew | null = null, dh = DH): void => { const st: TerrainStroke = { n: 0 }; stroke(path, R, every, pts => { paintHeightPath(w, g, pts, dh, R + 1, e, st); }); };
  const cells = (w: World): string[] => (w.heightOverrides ?? []).map(o => `${o.lon},${o.lat},${o.dh}`).sort();
  const drawn = (path: readonly Pt[], R: number, every: number): string[] => { const w = blank(); sculpt(w, path, R, every); return cells(w); };
  const flat = (w: World, dh = DH): void => { assert.ok(w.heightOverrides!.length > 0); assert.deepEqual([...new Set(w.heightOverrides!.map(o => o.dh))], [dh]); };
  const bend: Pt[] = [[30.2, 40.7], [88.4, 71.3], [41.6, 93.8], [35.1, 52.2]];

  it("同一条路径，事件密的疏的、一段只来一个的，落下的逐条相同；压着格线、穿过格角的直线也一样", () => {
    const paths: Pt[][] = [bend, [[20, 60], [110, 60]], [[60, 20], [60, 110]], [[20, 20], [110, 110]], [[20, 110], [110, 20]], [[20, 30], [107, 103.5]], [[90.5, 100.5], [30.5, 20.5]]];
    for (const R of [0, 1, 4, 13]) for (const path of paths) {
      const slow = drawn(path, R, 0.37);
      for (const every of [3, 17, Infinity]) assert.deepEqual(drawn(path, R, every), slow, `半径 ${R}，每 ${every} 格一个事件，${JSON.stringify(path)}`);
    }
  });
  it("来回三趟与走一趟相同；原地打圈、左右蹭、手抖都是一个平顶，没有环", () => {
    const [a, b]: Pt[] = [[30.5, 60.5], [90.5, 66.5]];
    assert.deepEqual(drawn([a, b, a, b], 5, 2), drawn([a, b], 5, 2));
    const ring = (r: number, turns: number): Pt[] => Array.from({ length: turns * 12 }, (_, i) => [60.5 + r * Math.cos(i / 12 * 2 * Math.PI), 60.5 + r * Math.sin(i / 12 * 2 * Math.PI)]);
    for (const path of [ring(11, 15), ring(1.5, 8), Array.from({ length: 80 }, (_, i): Pt => [60.5 + (i % 2 ? 26 : -26), 60.5])]) { const w = blank(); sculpt(w, path, 24, Infinity); flat(w); }
  });
  it("另起一笔从头算：同一处两笔加两次，一笔抬一笔切回到没雕过", () => {
    const w = blank();
    sculpt(w, bend, 4, 3); sculpt(w, bend, 4, 9); flat(w, 2 * DH);
    sculpt(w, bend, 4, 5, null, -2 * DH); assert.equal(w.heightOverrides!.length, 0);
  });
  it("到幅度上限不再长；笔画到一半换了笔刷大小：多盖到的格补上，盖过的不重复加", () => {
    const cap = DH_MAX_M / elevUnitM(M), w = blank();
    for (let i = 0; i < 3; i++) sculpt(w, [[60.5, 60.5]], 2, 1, null, cap * 0.6);
    flat(w, cap);
    const v = blank(), st: TerrainStroke = { n: 0 }, p: [number, number][] = [[100 + 60.5 * g.step, 30 + 60.5 * g.step]];
    paintHeightPath(v, g, p, DH, 3, null, st); const n = v.heightOverrides!.length;
    paintHeightPath(v, g, p, DH, 6, null, st); assert.ok(v.heightOverrides!.length > n); flat(v);
  });
  it("同样大小的「擦回原样」与地貌笔沿雕刻的原路盖过去，手雕高程一条不剩；勾着 ⏳ 只在时段里没有", () => {
    const lay: Record<string, (w: World, R: number, every: number, e: EraNew | null) => void> = {
      擦回原样: (w, R, every, e) => { const st: TerrainStroke = { n: 0 }; stroke(bend, R, every, pts => { wipeHeightPath(w, g, 250, pts, R + 1, e, st); }); },
      地貌笔: (w, R, every, e) => { const st: TerrainStroke = { n: 0 }; stroke(bend, R, every, pts => { paintTerrainPath(w, g, 250, pts, "hill", R + 1, false, e, "lf", st); }, true); assert.equal(st.n, n0, "回执报的处数"); }
    };
    let n0 = 0;
    for (const [名, put] of Object.entries(lay)) for (const R of [0, 1, 4, 13]) for (const every of [0.6, 9, 500]) for (const e of [null, era(200, 300)]) {
      const w = blank();
      sculpt(w, bend, R, 7); n0 = w.heightOverrides!.length; assert.ok(n0 > 100);
      put(w, R, every, e);
      const left = w.heightOverrides!.map(o => `${o.since ?? ""}–${o.until ?? ""}`);
      assert.deepEqual([left.length, [...new Set(left)].sort()], e ? [2 * n0, ["300–", "–200"]] : [0, []], `${名}，半径 ${R}，每 ${every} 格一个事件`);
    }
  });
  it("地貌笔画到一半切成橡皮、挪开再切回来：中间没画到的地方，手雕高程还在", () => {
    const w = blank(), st: TerrainStroke = { n: 0 }, at = (x: number): [number, number][] => [[100 + x * g.step, 30 + 60.5 * g.step]], lf = (x: number, erase: boolean): void => { paintTerrainPath(w, g, 0, at(x), "hill", 3, erase, null, "lf", st); };
    sculpt(w, [[60.5, 60.5]], 2, 1); const n = w.heightOverrides!.length;
    lf(30.5, false); lf(31.5, true); lf(90.5, true); lf(90.5, false);
    assert.equal(w.heightOverrides!.length, n);
  });
});

const era = (since: number | null, until: number | null): EraNew => ({ on: true, since, until });
/** 随机涂乱的图：6 × 6 格，底稿与粗块章随机，常驻的、带时段的地貌 / 生态 / 高程各落若干笔 */
function chaos(seed: number) {
  const rnd = (): number => { let x = seed = (seed + 0x6D2B79F5) | 0; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number): number => Math.floor(rnd() * n), any = <T,>(a: readonly T[]): T => a[int(a.length)];
  const N = 6, step = 0.1, years = Array.from({ length: 25 }, (_, i) => i * 5 - 5);
  const mid = (): [number, number] => [100 + (int(N) + 0.5) * step, 30 + (int(N) + 0.5) * step];
  const span = (): EraNew => { const a = int(10) * 10, b = a + 10 + int(5) * 10; return any([era(a, b), era(a, b), era(a, null), era(null, b)]); };
  /** 两个挨着的落点：隔远了，笔心从一处走到另一处，中间也算画过 */
  const hop = (): [number, number][] => { const [x, y] = mid(), d = any([-step, 0, step]); return [[x, y], rnd() < 0.5 ? [x + d, y] : [x, y + d]]; };
  const pen = () => ({ pts: hop(), size: 1 + int(3), t: any(LANDFORM_ORDER) + any(["", "/forest", "/desert"]), axis: any(["both", "lf", "eco"] as const), T: int(100) });
  type Pen = ReturnType<typeof pen>;
  const lay = (w: World, p: Pen, e: EraNew | null, erase = false): boolean => paintTerrainPath(w, grid(w, p.T), p.T, p.pts, p.t, p.size, erase, e, p.axis);
  const at = (o: { lon: number; lat: number }): number => Math.floor((o.lat - 30) / step) * N + Math.floor((o.lon - 100) / step);
  return {
    rnd, int, any, span, pen, lay, at, years, n: N * N,
    under: (p: Pen, i: number): boolean => p.pts.some(([x, y]) => (Math.floor(i / N) - Math.floor((y - 30) / step)) ** 2 + (i % N - Math.floor((x - 100) / step)) ** 2 <= (p.size - 1) ** 2 + 0.5),
    /** 某一年每一格的地貌 / 生态与高程涂改合计 */
    view(w: World, yr: number): { t: string[]; h: number[] } {
      const h = new Array<number>(N * N).fill(0);
      for (const o of w.heightOverrides || []) if (activeAt(o, yr)) h[at(o)] += o.dh;
      return { t: grid(w, yr).cells.flat(), h };
    },
    world(round: number): World {
      const w = W({ meta: { terrain: any(["plain", "sample", "auto"]), genSeed: round, gridN: N, bbox: { lonMin: 100, lonMax: 100 + N * step, latMin: 30, latMax: 30 + N * step }, ...(round % 2 ? { erode: "base" } : {}) } });
      if (rnd() < 0.5) w.terrainOverrides.push({ lon: 100.2, lat: 30.2, t: "hill/forest", step: 0.4, ...(rnd() < 0.5 ? { since: 25, until: 65 } : {}) });   // 继承来的粗块章
      for (let i = 0; i < 10; i++) {
        lay(w, pen(), rnd() < 0.5 ? null : span());
        paintHeightPath(w, grid(w), [mid()], any([0.1, -0.2]), 2, rnd() < 0.5 ? null : span());
      }
      if (w.meta.erode) w.baseOverrides = {};   // 现状整个算侵蚀过的：下一笔要先钉
      return w;
    }
  };
}
const axisTo = (axis: "both" | "lf" | "eco", from: string, to: string): string => {
  const [lf, eco] = parseComposite(from), [lf1, eco1] = parseComposite(to);
  return canonComposite((axis === "eco" ? lf : lf1) + "/" + (axis === "lf" ? eco : eco1));
};
/** 旧数组与旧章不原地改；手动档钉住的就是改前那两个数组 */
const untouched = (w: World, fn: () => void): void => {
  const ov = w.terrainOverrides, hov = w.heightOverrides, text = JSON.stringify([ov, hov]);
  fn();
  assert.equal(JSON.stringify([ov, hov]), text);
  if (w.meta.erode) assert.deepEqual([w.terrainOverrides === ov || w.baseOverrides!.terrain === ov, w.heightOverrides === hov || w.baseOverrides!.height === hov], [true, true]);
};

describe("带时段的地貌笔与生态笔：只管自己的 [起, 止)", () => {
  const sum = (w: World, yr: number): number => (w.heightOverrides || []).reduce((s, o) => s + (activeAt(o, yr) ? o.dh : 0), 0);
  it("山地与手雕高程一直在，涂 200–300 年的水域：前后各年山与高程原样，中间是水、不叠高程", () => {
    const w = tw(), n = { n: 0 };
    paint(w, "mountain", "lf"); paintHeightPath(w, grid(w), P, 0.3, 1);
    paintTerrainPath(w, grid(w, 250), 250, P, "water", 1, false, era(200, 300), "lf", n);
    assert.deepEqual([199, 200, 299, 300].map(y => [cell(w, y), sum(w, y)]), [["mountain", 0.3], ["water", 0], ["water", 0], ["mountain", 0.3]]);
    assert.deepEqual(w.heightOverrides!.map(o => [o.since ?? null, o.until ?? null]), [[null, 200], [300, null]]);
    assert.equal(n.n, 1);
  });
  it("只填起＝从那一刻改完就一直是新的；倒置的时段＝空笔", () => {
    const w = tw();
    paintTerrainPath(w, grid(w), 0, P, "hill", 1, false, era(101, null), "lf");
    assert.deepEqual([100, 101, 9000].map(y => cell(w, y)), ["plain", "hill", "hill"]);
    assert.equal(paintTerrainPath(w, grid(w), 0, P, "water", 1, false, era(5, 5), "lf"), false);
    assert.equal(w.terrainOverrides.length, 1);
  });
  it("同一时段来回涂不攒章；时段整个落在里面的旧章删掉，探出去的留着", () => {
    const w = tw();
    for (const [a, b] of [[210, 220], [190, 210], [290, 310]]) paintTerrainPath(w, grid(w), 0, P, "hill", 1, false, era(a, b), "lf");
    for (let i = 0; i < 3; i++) paintTerrainPath(w, grid(w), 0, P, "water", 1, false, era(200, 300), "lf");
    assert.deepEqual(w.terrainOverrides.map(o => [o.t, o.since, o.until]), [["hill", 190, 210], ["hill", 290, 310], ["water", 200, 300]]);
  });
  it("单轴笔：另一轴在时段里变过的，照它原来的年份变", () => {
    const w = tw();
    paintTerrainPath(w, grid(w), 0, P, "plain/forest", 1, false, era(150, 250), "eco");
    paintTerrainPath(w, grid(w, 220), 220, P, "mountain", 1, false, era(200, 300), "lf");
    assert.deepEqual([160, 210, 260, 310].map(y => cell(w, y)), ["plain/forest", "mountain/forest", "mountain", "plain"]);
  });
  it("随便涂过之后再带时段落一笔：时段之外每一格每一年都与落笔前一样；之内只有笔下那一轴（地貌笔连同手雕高程）变成新的。手动档钉住的那份一个字不动", () => {
    const C = chaos(20261224);
    for (let round = 0; round < 80; round++) {
      const w = C.world(round), was = C.years.map(y => C.view(w, y)), p = C.pen(), e = C.span();
      untouched(w, () => assert.equal(C.lay(w, p, e), true));
      C.years.forEach((y, k) => {
        const now = C.view(w, y), inside = activeAt(e as Timed, y);
        for (let i = 0; i < C.n; i++) {
          const hit = inside && C.under(p, i), 哪 = `第 ${round} 轮 ${y} 年第 ${i} 格 ${p.axis} ${JSON.stringify(e)}`;
          assert.equal(now.t[i], hit ? axisTo(p.axis, was[k].t[i], p.t) : was[k].t[i], 哪);
          assert.ok(Math.abs(now.h[i] - (hit && p.axis !== "eco" ? 0 : was[k].h[i])) < 1e-9, 哪 + " 的高程");
        }
      });
    }
  });
  it("「此刻」：起取时间轴现在的时刻，止与勾没勾不动；接着落的一笔当场看得见", () => {
    S.setWorldState(tw());
    S.yearSig.value = 101 + 1 / 12; S.eraNewSig.value = { on: true, since: 5, until: 300 };
    S.eraSinceNow();
    assert.deepEqual(S.eraNewSig.value, { on: true, since: S.yearSig.value, until: 300 });
    S.mutateWorld(w => paintTerrainPath(w, grid(w), S.yearSig.value, P, "hill", 1, false, S.eraNewSig.value, "lf"));
    assert.deepEqual([101, S.yearSig.value].map(y => cell(now(), y)), ["plain", "hill"]);
    S.eraNewSig.value = { on: false, since: null, until: null };
  });
  it("生态笔清别家的印章也只在时段里：前后各留一枚，全落在里面的删掉；挑的时候看时段不看当刻", () => {
    const w = W({ meta: M4({ worldModel: "flat" }), decor: [{ id: "a", kind: "tree", lon: 101, lat: 31, size: 1 }, { id: "b", kind: "pine", lon: 101, lat: 31, size: 1, since: 210, until: 220 }, { id: "c", kind: "reed", lon: 101, lat: 31, size: 1, since: 300 }] });
    const cam = { lon0: 101, lat0: 31, degPerPx: 0.01, w: 800, h: 600, flat: true } as never, span = [200, 300] as const;
    const ids = ecoForeignIdsInDisc(cam, w.meta, w, 0, 101, 31, 0.5, new Set(), span);
    assert.deepEqual(ids, ["a", "b"]);
    assert.deepEqual(ecoForeignIdsInDisc(cam, w.meta, w, 0, 101, 31, 0.5, new Set(), [300, 200]), [], "倒置的时段一枚也不碰");
    hideDecor(w, new Set(ids), span);
    assert.deepEqual(w.decor.map(d => [d.kind, d.since ?? null, d.until ?? null]), [["tree", null, 200], ["tree", 300, null], ["reed", 300, null]]);
    assert.equal(w.decor[0].id, "a"); assert.equal(new Set(w.decor.map(d => d.id)).size, 3);
  });
});

describe("橡皮与时段：勾着 ⏳ 只擦那段时间，没勾一次擦当刻最上面那一层", () => {
  const wipe = (w: World, axis: "both" | "lf" | "eco", yr: number, e: EraNew | null = null, stroke?: TerrainStroke): boolean => paintTerrainPath(w, grid(w, yr), yr, P, "plain", 1, true, e, axis, stroke);
  /** 常驻的山地上压着 200–300 年的一笔 */
  const layered = (t: string, axis: "lf" | "eco"): World => { const w = tw(); paint(w, "mountain", "lf"); paintTerrainPath(w, grid(w, 250), 250, P, t, 1, false, era(200, 300), axis); return w; };
  const seen = (w: World): string[] => [150, 250, 400].map(y => cell(w, y));
  it("山地上压着 200–300 年的水，在 250 年擦：先擦掉水、露出山，再擦才是山；一笔里来回经过也只擦一层", () => {
    for (const axis of ["lf", "both"] as const) {
      const w = layered("water", "lf"), one: TerrainStroke = { n: 0 };
      assert.deepEqual([wipe(w, axis, 250, null, one), wipe(w, axis, 250, null, one)], [true, false]);
      assert.deepEqual(seen(w), ["mountain", "mountain", "mountain"]);
      assert.equal(wipe(w, axis, 250), true);
      assert.deepEqual([seen(w), w.terrainOverrides.length], [["plain", "plain", "plain"], 0]);
    }
  });
  it("勾着 ⏳：那段时间回到底稿，前后各年原样；倒置的时段＝空笔", () => {
    const w = layered("water", "lf");
    assert.equal(wipe(w, "lf", 250, era(9, 9)), false);
    assert.equal(wipe(w, "lf", 0, era(200, 300)), true);
    assert.deepEqual(seen(w), ["mountain", "plain", "mountain"]);
    assert.equal(wipe(w, "lf", 0, era(200, 300)), false, "再擦＝空笔");
  });
  it("最上面那枚在这一轴上只是照抄底下的：不算一层，擦的是底下那层，它跟着改", () => {
    const w = layered("plain/forest", "eco");
    assert.deepEqual(seen(w), ["mountain", "mountain/forest", "mountain"]);
    wipe(w, "lf", 250);
    assert.deepEqual(seen(w), ["plain", "plain/forest", "plain"]);
    const v = layered("plain/forest", "eco");
    wipe(v, "eco", 250);
    assert.deepEqual([seen(v), v.terrainOverrides.length], [["mountain", "mountain", "mountain"], 1], "它自己那一轴：擦掉的就是它");
  });
  it("勾着 ⏳ 擦这一轴上没东西的章：不切碎", () => {
    const w = tw(); paint(w, "plain/forest", "eco");
    assert.equal(wipe(w, "lf", 0, era(200, 300)), false);
    assert.equal(w.terrainOverrides.length, 1);
  });
  it("手雕高程擦回原样：同一套——勾着 ⏳ 切掉那一截，没勾一次擦最上面那一枚", () => {
    const mk = (): World => { const w = tw(); paintHeightPath(w, grid(w), P, 0.3, 1); paintHeightPath(w, grid(w), P, 0.2, 1, era(200, 300)); return w; };
    const sum = (w: World): number[] => [150, 250, 400].map(y => +(w.heightOverrides || []).reduce((s, o) => s + (activeAt(o, y) ? o.dh : 0), 0).toFixed(6));
    const w = mk(), one: TerrainStroke = { n: 0 };
    assert.deepEqual([wipeHeightPath(w, grid(w), 250, P, 1, null, one), wipeHeightPath(w, grid(w), 250, P, 1, null, one), sum(w)], [true, false, [0.3, 0.3, 0.3]]);
    const v = mk();
    assert.equal(wipeHeightPath(v, grid(v), 0, P, 1, era(200, 300)), true);
    assert.deepEqual(sum(v), [0.3, 0, 0.3]);
  });
  it("随便涂过之后勾着 ⏳ 擦一笔：时段之外每一格每一年都与擦之前一样；之内笔下那一轴回到底稿（与垫底的粗块章），别的不动", () => {
    const C = chaos(7);
    for (let round = 0; round < 80; round++) {
      const w = C.world(round), was = C.years.map(y => C.view(w, y)), p = C.pen(), e = C.span(), high = C.rnd() < 0.3;
      const bare = { ...w, terrainOverrides: w.terrainOverrides.filter(o => o.step === 0.4) }, floor = C.years.map(y => C.view(bare, y).t);
      untouched(w, () => { if (high) wipeHeightPath(w, grid(w, p.T), p.T, p.pts, p.size, e); else C.lay(w, p, e, true); });
      C.years.forEach((y, k) => {
        const now = C.view(w, y), inside = activeAt(e as Timed, y);
        for (let i = 0; i < C.n; i++) {
          const hit = inside && C.under(p, i), 哪 = `第 ${round} 轮 ${y} 年第 ${i} 格 ${high ? "高程" : p.axis} ${JSON.stringify(e)}`;
          assert.equal(now.t[i], hit && !high ? axisTo(p.axis, was[k].t[i], floor[k][i]) : was[k].t[i], 哪);
          assert.ok(Math.abs(now.h[i] - (hit && high ? 0 : was[k].h[i])) < 1e-9, 哪 + " 的高程");
        }
      });
    }
  });
  it("随便涂过之后没勾 ⏳ 擦一笔：每格只动当刻最上面那一层，别的章一枚不少、一字不改；画面上只有那一轴退到底下那层", () => {
    const C = chaos(99);
    let layers = 0;
    for (let round = 0; round < 80; round++) {
      const w = C.world(round), p = C.pen(), was = C.view(w, p.T), old = w.terrainOverrides, high = w.heightOverrides;
      untouched(w, () => { C.lay(w, p, null, true); });
      const left = new Set(w.terrainOverrides), now = C.view(w, p.T);
      assert.equal(w.heightOverrides, high);
      for (let i = 0; i < C.n; i++) {
        const here = old.filter(o => o.step !== 0.4 && C.at(o) === i), live = here.filter(o => activeAt(o, p.T)), gone = here.filter(o => !left.has(o)), 哪 = `第 ${round} 轮第 ${i} 格 ${p.axis}`;
        assert.deepEqual(gone, gone.length ? live.slice(-gone.length) : [], 哪 + "：动的是最上面的几枚");
        if (!C.under(p, i)) assert.equal(gone.length, 0, 哪);
        if (!gone.length) { assert.equal(now.t[i], was.t[i], 哪); continue; }
        const low = gone[0], beneath = C.view({ ...w, terrainOverrides: old.slice(0, old.indexOf(low)) }, p.T).t[i];
        for (const o of gone.slice(1)) assert.equal(axisTo(p.axis, o.t, low.t), canonComposite(o.t), 哪 + "：一起动的只是照抄底下");
        if (p.axis === "both") assert.equal(gone.length, 1, 哪);
        assert.equal(now.t[i], axisTo(p.axis, was.t[i], beneath), 哪);
        layers++;
      }
    }
    assert.ok(layers > 200, String(layers));
  });
});

describe("删除与新增的后果", () => {
  it("删派系：沿革里那一段留着、改成中立——删段会让城倒回更早的归属", () => {
    const w = W({ factions: [{ id: "a", 名称: "甲" }, { id: "b", 名称: "乙" }], nodes: [city("n", { faction: "a", owners: [{ faction: "b", since: 200 }] })] });
    removeFaction(w, "b");
    assert.deepEqual(w.nodes[0].owners, [{ faction: null, since: 200 }]);
    assert.equal(w.nodes[0].faction, "a");
  });
  it("删派系的确认框：名下部队（含中途改属的）变无所属与能撤销都写明", () => {
    open({ factions: [{ id: "a", 名称: "甲" }], units: [{ id: "u", faction: "a", track: [] }, { id: "v", track: [{ t: 1, lon: 1, lat: 1, faction: "a" }] }, { id: "x", track: [] }] });
    let ask = "";
    S.deleteFactionAt("a", m => { ask = m; return false; });
    assert.match(ask, /2 支部队/); assert.match(ask, /无所属/); assert.match(ask, /撤销/);
  });
  it("删本图印章：连同用它落下的布景，选着的撤下选中，回执报几处、一步撤得回来", () => {
    open({ assets: [{ id: "s1", name: "塔", src: "data:," }], decor: [{ id: "d1", kind: "img:s1", lon: 1, lat: 1 }, { id: "d2", kind: "tree", lon: 1, lat: 1 }] });
    S.selSig.value = { kind: "decor", id: "d1" };
    S.deleteAssetAt("s1");
    assert.deepEqual([now().assets, now().decor!.map(d => d.id), S.selSig.value], [undefined, ["d2"], null]);
    assert.match(S.toastSig.value!.text, /「塔」，连同图上 1 处/);
    S.undoToast(S.toastSig.value!);
    assert.deepEqual([now().assets!.length, now().decor!.length], [1, 2]);
  });
  it("常用印章移除之后放得回原处", async () => {
    const store = new Map<string, string>(), had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
    try {
      const { poolAdd, poolRemove, stampPoolSig } = await import("../src/app/stamps.ts"), ids = () => stampPoolSig.value.map(a => a.id).join("");
      for (const id of ["c", "b", "a"]) poolAdd({ id, src: "data:," } as never);
      const back = poolRemove("b");
      assert.equal(ids(), "ac");
      back(); assert.equal(ids(), "abc");
    } finally { if (had) Object.defineProperty(globalThis, "localStorage", had); }
  });
  it("派系下拉选「新增派系」就地建一个；别的值原样", () => {
    const w = W({ factions: [{ id: "a", 名称: "甲" }] });
    assert.equal(factionPick(w, "a"), "a"); assert.equal(factionPick(w, ""), ""); assert.equal(w.factions.length, 1);
    const id = factionPick(w, NEW_FACTION);
    assert.deepEqual(w.factions.map(f => f.id), ["a", id]);
  });
  it("事件点直接落在点下的地方：战役起步、年份取当前；在地点旁新增则按给的偏移挪开，那一侧出了图廓就换到另一侧", () => {
    const w = W({ meta: { bbox: BB }, nodes: [city("n", { lon: 103.99, lat: 33.99 }), city("m", { lon: 101, lat: 31 })] });
    const e = addEvent(w, "新事件", 101.23456, 31, 3100);
    assert.deepEqual([e.type, e.evtype, e.year, e.lon], ["event", "battle", 3100, 101.2346]);
    const m = addEventNear(w, w.nodes[1], "新事件", 3100, 0.02, 0.01);
    assert.deepEqual([m.lon, m.lat], [101.02, 31.01]);
    const n = addEventNear(w, w.nodes[0], "新事件", 3100, 0.02, 0.02);
    assert.deepEqual([n.lon, n.lat], [103.97, 33.97]);
  });
  it("新对象不写双链；表单没动双链就不碰那个键，清空＝删键", () => {
    const w = W(), n = addNode(w, "新城市", 100, 30), V = { 名称: "洛城", note: "", kv: "" };
    assert.ok(!("link" in n) && !("link" in addEvent(w, "新事件", 100, 30, 1)) && !("link" in addLabel(w, "注", 100, 30)));
    applyNodeForm(n, V); assert.ok(!("link" in n));
    n.link = ""; applyNodeForm(n, V); assert.equal(n.link, "", "旧档写明没有的留着");
    applyNodeForm(n, { ...V, link: "笔记" }); assert.equal(n.link, "笔记");
    applyNodeForm(n, { ...V, link: " " }); assert.ok(!("link" in n));
  });
  it("属性：值留空的行地点与连线都不保存；没动过属性就不碰那个键", () => {
    const e: Edge = { type: "river", pts: [[100, 30], [101, 31]] };
    const V = { 名称: "", note: "", since: "", until: "" };
    applyEdgeForm(e, { ...V, kv: "宽度：三丈\n深度：\n流量：" });
    assert.deepEqual(e.字段, { 宽度: "三丈" });
    applyEdgeForm(e, V); assert.deepEqual(e.字段, { 宽度: "三丈" });
    applyEdgeForm(e, { ...V, kv: "宽度：" }); assert.ok(!("字段" in e));
  });
});
