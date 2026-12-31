/* 编辑基座测试：撤销栈 / 自动保存调度 / 编辑操作内核 / signals 变更管线。
   组件 .tsx 不进 node:test（类型剥离不转 JSX）——表单交互靠截图与真机，此处锁逻辑。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHistory, terrKey, UNDO_MAX } from "../src/app/history.ts";
import { createAutosave } from "../src/data/autosave.ts";
import { applyEra, applyFactionForm, applyUplift, putSpan, discardUplift, foldIntoErosion, idleBasins, muteGenRiver, regenRivers, saveEdgeForm, setErodeMode, syncGenRivers, meanderLevelOf, setMeanderLevel } from "../src/app/editops.ts";
import { erodeBasis, erodePending } from "../src/core/erode.ts";
import { validateWorld } from "../src/core/validate.ts";
import { addEdge, addFreeEdge, addRiver, addAsset, addDecor, removeAsset, addEventNear, addLabel, addNode, addOwner, addPhaseAt, applyEdgeForm, applyNodeForm, applyUnitForm, addUnit, addUnitUnplaced, changeNodeType, dataLon, deleteUnitWaypoint, draftOfRange, moveNode, paintHeightAt, paintHeightPath, paintTerrainPath, paintUpliftPath, removeEdge, removeNode, removeOwner, removePhaseAt, removeUnit, renamePhase, outsideCount, pullIntoFrame, setNodeRangeKm, setNodeVision, setUnitFacing, setUnitRing, setUnitWaypoint, setUnitWaypointAt, setUnitWaypointFacing, setUnitWaypointNum, setUnitWaypointStatus, updateOwner } from "../src/app/editops.ts";
import { unitArm, unitFacingAt, unitFireKm, unitStatusAt } from "../src/core/units.ts";
import { adjacentPhaseT, phaseIndexAt, phasesOf } from "../src/core/time.ts";
import { buildGridCells, gridGeom, gridStepDeg } from "../src/core/grid.ts";
import { DH_MAX_M, upliftDraftMarks } from "../src/core/elev.ts";
import { blankWorld, genRiverEdges, genRiverEdgesOf, genRiverKey, genTerrKey, normalizeWorld, riverCells } from "../src/core/world.ts";
import { applyPreset, canRedoSig, canUndoSig, clearOpSel, deleteEdgeAt, editObject, opEdit, selectOp, showToast, deleteFactionAt, deleteNodeAt, editSubSig, editVerSig, gridVerSig, IMPL_LAYERS, layersSig, linkTypeSig, mutateWorld, mutateWorldLive, setTerrainStyle, terrainStyleSig,
  modeSig, paintFactionSig, paintLayerSig, pickEditSub, pickLinkType, pushHistoryOnce, railToolOf, readOnlySig, redoWorld, revealLayersFor, selMembers, selSig, setRailTool, setWorldState, toastSig, undoWorld, worldSig, yearSig } from "../src/app/state.ts";
import { EVENT_TYPES, LAYERS, PRESETS } from "../src/core/constants.ts";
import { calOf, parseYMD } from "../src/core/calendar.ts";
import type { Edge, Faction, Meta, World, WorldNode, WaterMark } from "../src/core/types.ts";

/** 满经跨球面图幅：经度只折回不钳，测折回与舍入时用它（缺 bbox 的夹具落在 DEFAULT_BBOX 里） */
const GLOBE = { 名称: "测试", bbox: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 } };
const mkWorld = (over: Partial<World> = {}): World => ({
  meta: { 名称: "测试" }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], ...over
});

describe("撤销栈", () => {
  it("push/undo/redo 往返；push 清空 redo", () => {
    const h = createHistory();
    const w1 = mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] });
    h.push(w1);
    const w2 = mkWorld({ nodes: [{ id: "a", type: "city", lon: 9, lat: 9 }] });
    const back = h.undo(w2)!;
    assert.strictEqual(back.nodes[0].lon, 1);
    assert.ok(h.canRedo());
    const fwd = h.redo(back)!;
    assert.strictEqual(fwd.nodes[0].lon, 9);
    h.push(fwd);
    assert.strictEqual(h.canRedo(), false, "新改动应清空重做");
  });
  it("刚压的那一步又被收回（空笔、手势作罢）：它清掉的重做放回来；中间撤销过就不再放", () => {
    const at = (lon: number): World => mkWorld({ nodes: [{ id: "a", type: "city", lon, lat: 0 }] });
    const h = createHistory();
    h.push(at(1)); h.push(at(2));
    const back = h.undo(h.undo(at(3))!)!;
    assert.strictEqual(back.nodes[0].lon, 1);
    h.push(back); assert.strictEqual(h.canRedo(), false);
    h.dropLast();
    assert.strictEqual(h.canRedo(), true);
    h.push(back); assert.strictEqual(h.revert(at(7))!.nodes[0].lon, 1, "改了一半的：还原");
    assert.deepStrictEqual([h.canUndo(), h.redo(back)!.nodes[0].lon, h.redo(at(2))!.nodes[0].lon, h.canRedo()], [false, 2, 3, false], "两步重做原样都在");
    h.undo(at(3)); h.push(at(5)); h.undo(at(6)); h.dropLast();
    assert.strictEqual(h.redo(at(5))!.nodes[0].lon, 6); assert.strictEqual(h.canRedo(), false);
  });
  it("这一步没压成（世界串不出来）：作罢与空笔都没有东西可收，上一步还在", () => {
    const at = (lon: number): World => mkWorld({ nodes: [{ id: "a", type: "city", lon, lat: 0 }] }), bad = at(2) as World & { me?: unknown };
    bad.me = bad;
    const h = createHistory();
    h.push(at(1)); assert.strictEqual(h.push(bad), false);
    h.dropLast(); assert.strictEqual(h.revert(at(2)), null);
    assert.strictEqual(h.undo(at(2))!.nodes[0].lon, 1);
    h.push(at(3)); assert.strictEqual(h.revert(at(4))!.nodes[0].lon, 3, "下一步压成了，照旧收得回");
  });
  it("容量上限：最老的快照被挤掉", () => {
    const h = createHistory();
    for (let i = 0; i < UNDO_MAX + 5; i++) h.push(mkWorld({ nodes: [{ id: "n" + i, type: "city", lon: i, lat: 0 }] }));
    let last: World = mkWorld();
    let count = 0;
    for (let g = h.undo(last); g; g = h.undo(last)) { last = g; count++; }
    assert.strictEqual(count, UNDO_MAX);
    assert.strictEqual(last.nodes[0].id, "n5", "最老的 5 个应被挤掉");
  });
  it("terrKey：对象域不敏感；重建读到的每个 meta 输入都敏感（outside 曾漏＝撤销「图幅外」后水面沿用旧值）", () => {
    const a = mkWorld({ terrainOverrides: [{ lon: 1, lat: 2, t: "water" }] });
    const b = mkWorld({ terrainOverrides: [{ lon: 1, lat: 2, t: "water" }], nodes: [{ id: "x", type: "city", lon: 0, lat: 0 }] });
    assert.strictEqual(terrKey(a), terrKey(b), "地点变化不影响地形键");
    assert.strictEqual(terrKey(a), terrKey(mkWorld({ ...a, meta: { ...a.meta, 名称: "改名", contourM: 20, climate: "arid" } })), "显示层设置不影响地形键");
    const c = mkWorld({ terrainOverrides: [{ lon: 1, lat: 2, t: "forest" }] });
    assert.notStrictEqual(terrKey(a), terrKey(c));
    assert.notStrictEqual(terrKey(a), terrKey(mkWorld({ ...a, upliftOverrides: [{ lon: 1, lat: 2, peakM: 3000 }] })), "画抬升进地形键（撤销它要重建）");
    const snap = (h: string) => ({ bb: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 1 }, step: 1, cols: 1, rows: 1, names: [], sea: 0, runs: [], hstep: 1, hcols: 1, hrows: 1, h });
    const s1 = snap("AAAA"), withSnap = mkWorld({ ...a, terrainSnap: s1 });
    assert.notStrictEqual(terrKey(a), terrKey(withSnap), "地形底稿进地形键（换掉或撤回它要重建）");
    assert.notStrictEqual(terrKey(withSnap), terrKey(mkWorld({ ...a, terrainSnap: snap("AAAB") })));
    assert.strictEqual(terrKey(withSnap), terrKey(mkWorld({ ...a, terrainSnap: s1 })), "同一份底稿＝地形没变");
    for (const m of [{ outside: "land" }, { waters: [{ lon: 1, lat: 1, kind: "lake" }] as WaterMark[] }, { gridN: 300 }, { relief: 0.5 }, { worldModel: "flat" }, { kmPerDeg: 50 }, { elevUnitM: 1000 }, { genSeed: 7 }, { reliefSeed: 9 }, { erode: "base" }, { erodeVer: 2 }] as const)
      assert.notStrictEqual(terrKey(a), terrKey(mkWorld({ ...a, meta: { ...a.meta, ...m } })), JSON.stringify(m));
  });
  it("分域快照：同地形连续步共享地形串——驻留≈1×地形+N×对象，而非 N×整档", () => {
    const h = createHistory();
    const to = Array.from({ length: 3000 }, (_, i) => ({ lon: i % 360, lat: (i / 360) | 0, t: "hill/forest" }));
    const full = JSON.stringify(mkWorld({ terrainOverrides: to })).length;
    for (let i = 0; i < 10; i++) h.push(mkWorld({ terrainOverrides: to, nodes: [{ id: "n" + i, type: "city", lon: i, lat: 0 }] }));
    const { steps, bytes } = h.stats();
    assert.strictEqual(steps, 10);
    assert.ok(full > 60_000, "前提自检：地形域应是体积大头");
    assert.ok(bytes < full * 2, `10 步驻留应远小于 10×整档（实际 ${bytes}，整档 ${full}）`);
  });
  it("分域快照：往返逐位等价、键的有无保留（无 heightOverrides 不凭空出现）", () => {
    const h = createHistory();
    const w1 = mkWorld({ nodes: [{ id: "甲", type: "city", lon: 1.5, lat: 2.5 }], terrainOverrides: [{ lon: 1, lat: 2, t: "water" }] });
    const keep = structuredClone(w1);
    h.push(w1);
    const back = h.undo(mkWorld())!;
    assert.deepStrictEqual(back, keep);
    assert.ok(!("heightOverrides" in back), "push 时没有的键恢复后也不该有");
  });
});

describe("自动保存调度", () => {
  it("touch 防抖 600ms；flush 立即；dispose 取消", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let saves = 0;
    const a = createAutosave(() => { saves++; }, 600);
    a.touch(); a.touch(); a.touch();
    assert.strictEqual(a.pending, true);
    t.mock.timers.tick(599);
    assert.strictEqual(saves, 0);
    t.mock.timers.tick(1);
    assert.strictEqual(saves, 1, "三次 touch 合并为一次保存");
    assert.strictEqual(a.pending, false);
    a.touch();
    a.dispose();
    t.mock.timers.tick(1000);
    assert.strictEqual(saves, 1, "dispose 后不再保存");
  });
  it("flush：有挂起才保存，且等待完成", async () => {
    let saves = 0;
    const a = createAutosave(async () => { saves++; }, 600);
    await a.flush();
    assert.strictEqual(saves, 0, "无挂起不保存");
    a.touch();
    await a.flush();
    assert.strictEqual(saves, 1);
    a.dispose();
  });
  it("保存失败：pending 复位为 true（不假已保存）、onError 收到错误、下次 flush 重试", async () => {
    let fail = true, saves = 0;
    const errs: unknown[] = [];
    const a = createAutosave(async () => { if (fail) throw new Error("配额满"); saves++; }, 600, e => errs.push(e));
    a.touch();
    await a.flush();
    assert.strictEqual(a.pending, true, "写失败后仍是脏——UI 显示●未保存");
    assert.strictEqual(errs.length, 1, "onError 被调用");
    assert.strictEqual(saves, 0);
    fail = false;
    await a.flush();
    assert.strictEqual(saves, 1, "下次 flush 自然重试成功");
    assert.strictEqual(a.pending, false);
    a.dispose();
  });
});

describe("编辑操作内核", () => {
  it("dataLon：球面折回 ±180，平面原样", () => {
    assert.strictEqual(dataLon({}, 190), -170);
    assert.strictEqual(dataLon({ worldModel: "flat" }, 190), 190);
  });
  it("addNode：city 起步、四位小数（⚠ 期望有意翻转：原三位＝111m 量子，粗于 100m 战术格）、不写双链（读端用当前名称）", () => {
    const w = mkWorld();
    const n = addNode(w, "洛城", 100.12345, 30.9876);
    assert.strictEqual(n.type, "city", "缺省仍 city 起步（旧行为）");
    assert.strictEqual(addNode(w, "垒", 101, 31, "camp").type, "camp", "柱B：可预选类型落点");
    assert.strictEqual(n.type, "city");
    assert.strictEqual(n.lon, 100.1235);
    assert.strictEqual(n.lat, 30.9876);
    assert.ok(!("link" in n));
    assert.strictEqual(w.nodes[0], n);
  });
  it("addLabel：type=label、文本=名称、经度折回四位小数（同 addNode 期望翻转）、无 link/字段", () => {
    const w = mkWorld({ meta: GLOBE });
    const n = addLabel(w, "申时·东北风↗", 190.12345, 30.9876);
    assert.strictEqual(n.type, "label");
    assert.strictEqual(n.名称, "申时·东北风↗");
    assert.strictEqual(n.lon, -169.8766);
    assert.strictEqual(n.lat, 30.9876);
    assert.ok(!("link" in n) && !("字段" in n), "标注不预填 link/字段");
    assert.strictEqual(w.nodes[0], n);
  });
  it("addEventNear：按给的偏移挪开、战役默认、年份=当前年", () => {
    const w = mkWorld({ nodes: [{ id: "a", 名称: "洛城", type: "city", lon: 100, lat: 30 }] });
    const ev = addEventNear(w, w.nodes[0], "之战", 3100, 0.4, 0.3);
    assert.strictEqual(ev.type, "event");
    assert.strictEqual(ev.evtype, "battle");
    assert.strictEqual(ev.year, 3100);
    assert.strictEqual(ev.lon, 100.4);
    assert.strictEqual(ev.lat, 30.3);
  });
  it("removeNode：连带清理连线与派系 territory 引用", () => {
    const w = mkWorld({
      nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4 }],
      edges: [{ from: "a", to: "b", type: "road" }, { from: "b", to: "b2", type: "trade" }],
      factions: [{ id: "f", territory: ["a", "b"] }, { id: "g", territory: ["a"] }]
    });
    assert.strictEqual(removeNode(w, "a"), true);
    assert.deepStrictEqual(w.nodes.map(n => n.id), ["b"]);
    assert.deepStrictEqual(w.edges.map(e => e.from + ">" + e.to), ["b>b2"]);
    assert.deepStrictEqual(w.factions[0].territory, ["b"]);
    assert.ok(!("territory" in w.factions[1]), "territory 清空应整键删除");
    assert.strictEqual(removeNode(w, "没有"), false);
  });
  it("addEdge：同两端同类型不重复；自环拒绝", () => {
    const w = mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4 }] });
    assert.ok(addEdge(w, "a", "b", "road"));
    assert.strictEqual(addEdge(w, "b", "a", "road"), null, "反向同类型视为重复");
    assert.ok(addEdge(w, "a", "b", "river"), "不同类型允许并存");
    assert.strictEqual(addEdge(w, "a", "a", "road"), null);
    assert.strictEqual(w.edges.length, 2);
    const [a, b] = w.edges.map(e => e.id!);
    assert.ok(a && b && a !== b, "新连线都有自己的 id");
    assert.strictEqual(removeEdge(w, a), true);
    assert.deepStrictEqual(w.edges.map(e => e.id), [b]);
    assert.strictEqual(removeEdge(w, a), false);
  });
  it("addRiver：自由画河=一条 river 边，pts 折线、无端点", () => {
    const w = mkWorld({});
    const e = addRiver(w, [[100, 30], [105, 31], [110, 33]]);
    assert.strictEqual(e.type, "river");
    assert.deepStrictEqual(e.pts, [[100, 30], [105, 31], [110, 33]]);
    assert.ok(!("from" in e) && !("to" in e), "自由画河无端点");
    assert.strictEqual(w.edges.length, 1);
    assert.strictEqual(w.edges[0], e);
  });
  it("addFreeEdge：自由画工事=一条 wall 边（柱B），pts 折线、无端点", () => {
    const w = mkWorld({});
    const e = addFreeEdge(w, [[100, 30], [101, 30]], "wall");
    assert.strictEqual(e.type, "wall");
    assert.deepStrictEqual(e.pts, [[100, 30], [101, 30]]);
    assert.ok(!("from" in e) && !("to" in e), "自由画工事无端点");
    assert.strictEqual(w.edges.length, 1);
  });
  it("applyEdgeForm：工事齿面 reverse 真存假删、未传不动（柱B）", () => {
    const e = { type: "wall", pts: [[0, 0], [1, 1]] } as never as import("../src/core/types.ts").Edge;
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", reverse: true });
    assert.strictEqual(e.reverse, true);
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", reverse: false });
    assert.ok(!("reverse" in e), "假=删键（缺省齿朝左不落盘）");
    e.reverse = true;
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "" });
    assert.strictEqual(e.reverse, true, "未传 reverse 不动既有值");
  });
  it("生成器的河：建图写进带标记的河；改生成参数只换带标记的，表单改过的与手画的归用户；离开自动生成只撤不画", () => {
    const w = blankWorld({ 名称: "甲", worldModel: "sphere", planetRadiusKm: 10000, terrain: "auto", genVer: 2, genStyle: "mono", genSeed: 2,
      bbox: { lonMin: 100, lonMax: 112, latMin: 28, latMax: 37 } }, "2026-10-03");
    const n0 = w.edges.length;
    assert.ok(n0 > 20 && w.edges.every(e => e.gen === true && e.type === "river" && e.pts!.length >= 2 && e.widthM! > 0), `建图画了 ${n0} 段`);
    const kept = w.edges[0];
    applyEdgeForm(kept, { 名称: "甲河", note: "", kv: "", since: "", until: "", widthM: String(kept.widthM) });
    assert.ok(!("gen" in kept), "表单一改就去标记");
    const mine = addRiver(w, [[101, 30], [101.5, 30.2]]);
    const k0 = genRiverKey(w.meta);
    w.meta.名称 = "乙"; w.meta.relief = 0.35;
    assert.strictEqual(genRiverKey(w.meta), k0, "与河无关的设置不该触发重画（重画会让删掉的河复活）");
    w.meta.genSeed = 3;
    assert.notStrictEqual(genRiverKey(w.meta), k0);
    const r = regenRivers(w, true);
    assert.strictEqual(r.removed, n0 - 1);
    assert.ok(w.edges.includes(kept) && w.edges.includes(mine), "改过的与手画的河原样留着");
    assert.strictEqual(w.edges.filter(e => e.gen).length, r.added);
    const g0 = w.edges.filter(e => e.gen), wmax = (es: typeof g0) => Math.max(...es.map(e => e.widthM!));
    w.meta.genWater = 1;
    assert.ok(regenRivers(w, false).added > g0.length && wmax(w.edges.filter(e => e.gen)) > wmax(g0), "水量拉满：河更多、最宽的更宽");
    w.meta.terrain = "plain";
    assert.deepStrictEqual(regenRivers(w, true).added, 0);
    assert.deepStrictEqual(w.edges, [kept, mine]);
  });
  it("生成的河记住删改：删掉的不回来、改过的旁边不再冒一条、改了道的照画；同一份河再同步零写入；只挪河流滑杆不清记录，地形换了清", () => {
    const w = blankWorld({ 名称: "甲", worldModel: "sphere", planetRadiusKm: 10000, terrain: "auto", genVer: 2, genStyle: "mono", genSeed: 2,
      bbox: { lonMin: 100, lonMax: 112, latMin: 28, latMax: 37 } }, "2026-10-14");
    const all = w.edges = normalizeWorld(w).edges.slice(), long = (i: number) => all[i].pts!.length;
    const [a, b] = [0, 1].map(k => all.map((_, i) => i).filter(i => long(i) >= 4)[k]);   // 两条够长的河
    const delPts = all[a].pts!, editPts = all[b].pts!;
    assert.ok(removeEdge(w, all[a].id!));
    assert.ok(w.genRiverOff && riverCells(w.meta, delPts).every(c => w.genRiverOff!.includes(c)), "删掉的河经过的格记进删改记录");
    saveEdgeForm(w, all[b], { 名称: "乙河", note: "", kv: "", since: "", until: "", widthM: String(all[b].widthM) });
    assert.ok(!("gen" in all[b]) && riverCells(w.meta, editPts).every(c => w.genRiverOff!.includes(c)), "表单一存就去标记、记进删改记录");
    const again = genRiverEdges(w.meta, w.genRiverOff);
    assert.strictEqual(again.length, all.length - 2, "同一份河重抽：删掉的那条与改过那条的「双胞胎」都不画");
    assert.strictEqual(syncGenRivers(w, again), false, "与在图上的逐条相同：不改、不写");
    const ver = w.edges, stay = ver.filter(e => e.gen).slice(1);
    assert.strictEqual(syncGenRivers(w, again.slice(1)), true);
    assert.notStrictEqual(w.edges, ver, "换了就换新数组");
    assert.ok(w.edges.filter(e => e.gen).every((e, i) => e === stay[i]), "没变的几条还是原来的对象与 id");
    /* 改了道（整条挪开三格）照画；河头延长两格、主体原路的照压 */
    const dy = 3 * gridGeom(w.meta).step, shift = (p: [number, number][]) => p.map(([x, y]) => [x, y + dy] as [number, number]);
    const longer: [number, number][] = [[delPts[0][0] - 0.2, delPts[0][1]], [delPts[0][0] - 0.1, delPts[0][1]], ...delPts];
    const kept = genRiverEdgesOf(w.meta, [{ pts: shift(delPts), widthM: 50 }, { pts: longer, widthM: 50 }], w.genRiverOff);
    assert.strictEqual(kept.length, 1, "改了道的画、只延长了河头的不画");
    assert.ok(kept[0].pts![0][1] !== delPts[0][1]);
    /* 只挪河流滑杆：地形键不变、记录留着；换种子：地形键变、记录清掉 */
    const tk = genTerrKey(w.meta), off = w.genRiverOff;
    w.meta.genRiv = 1;
    assert.strictEqual(genTerrKey(w.meta), tk); regenRivers(w, false);
    assert.strictEqual(w.genRiverOff, off, "只挪滑杆不清删改记录");
    w.meta.genSeed = 9;
    assert.notStrictEqual(genTerrKey(w.meta), tk); regenRivers(w, true);
    assert.ok(!("genRiverOff" in w), "地形换了，格号对不上新地形，记录作废");
  });
  it("muteGenRiver 只记生成的河；表单改了河宽就删逐点宽、没改留着", () => {
    const w = blankWorld({ 名称: "甲", worldModel: "sphere", planetRadiusKm: 10000, terrain: "auto", genVer: 2, genStyle: "mono", genSeed: 2,
      bbox: { lonMin: 100, lonMax: 112, latMin: 28, latMax: 37 } }, "2026-10-14");
    const mine = addRiver(w, [[101, 30], [101.5, 30.2]]);
    muteGenRiver(w, mine);
    assert.ok(!("genRiverOff" in w), "手画的河删改不记");
    const e: Edge = { type: "river", pts: [[101, 30], [101.5, 30.2]], widthM: 120, ws: [80, 120], mz: [0, 0] };
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", widthM: "120" });
    assert.deepStrictEqual([e.ws, e.mz], [[80, 120], [0, 0]], "河宽没改：逐点宽与曲流强度留着");
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", widthM: "300" });
    assert.ok(!("ws" in e) && e.widthM === 300, "河宽改了：按整条一个宽");
    assert.deepStrictEqual(e.mz, [0, 0], "曲流强度与宽无关，留着（弯的波长自己随宽走）");
  });
  it("表单的曲流档：缺席不动、随地形不动、无＝删键、档位只改有弯的点（汇合处与陡段的 0 留着）、没有曲流的河整条给", () => {
    const F = { 名称: "", note: "", kv: "", since: "", until: "" };
    const gen: Edge = { type: "river", pts: [[101, 30], [101.5, 30.2], [102, 30.1], [102.5, 30.3]], widthM: 120, mz: [0, 9, 0, 4] };
    assert.strictEqual(meanderLevelOf(gen), "auto");
    applyEdgeForm(gen, F);
    assert.deepStrictEqual(gen.mz, [0, 9, 0, 4], "缺席不动");
    applyEdgeForm(gen, { ...F, meander: "auto" });
    assert.deepStrictEqual(gen.mz, [0, 9, 0, 4], "随地形不动");
    applyEdgeForm(gen, { ...F, meander: "5" });
    assert.deepStrictEqual(gen.mz, [0, 5, 0, 5], "档位只改有弯的点");
    assert.strictEqual(meanderLevelOf(gen), "5");
    applyEdgeForm(gen, { ...F, meander: "0" });
    assert.ok(!("mz" in gen) && meanderLevelOf(gen) === "0", "无＝删键");
    const mine: Edge = { type: "river", pts: [[101, 30], [101.5, 30.2], [102, 30.1]], widthM: 120 };
    applyEdgeForm(mine, { ...F, meander: "9" });
    assert.deepStrictEqual(mine.mz, [9, 9, 9], "手画的河整条给（首尾由渲染端钉住）");
    applyEdgeForm(mine, { ...F, meander: "7", widthM: "300" });
    assert.deepStrictEqual([mine.mz, mine.widthM], [[7, 7, 7], 300], "改宽与改档同一次提交都生效");
    const flat: Edge = { type: "river", pts: [[101, 30], [101.5, 30.2]], widthM: 120, mz: [0, 0] };
    setMeanderLevel(flat, "7");
    assert.deepStrictEqual(flat.mz, [7, 7], "全 0 的河当没有曲流：整条给");
    const custom: Edge = { type: "river", pts: [[101, 30], [101.5, 30.2], [102, 30.1]], widthM: 120, mz: [0, 6, 0] };
    assert.strictEqual(meanderLevelOf(custom), "6", "档外的均匀强度按数报（表单另立自定义项）");
    setMeanderLevel(custom, "12");
    assert.deepStrictEqual(custom.mz, [0, 9, 0], "超出满档钳到 MZ_MAX");
    const link: Edge = { type: "river", from: "a", to: "b" };
    setMeanderLevel(link, "9");
    assert.ok(!("mz" in link), "挂在地点上的河没有折线，不写 mz");
  });
  it("生成的河在表单里报「无」；一存就归用户：照「无」存仍不弯，选了档位按生成时哪里有弯来给", () => {
    const F = { 名称: "", note: "", kv: "", since: "", until: "" };
    const mk = (): Edge => ({ type: "river", gen: true, pts: [[101, 30], [101.5, 30.2], [102, 30.1], [102.5, 30.3]], widthM: 120, mz: [0, 9, 0, 4] });
    const a = mk();
    assert.strictEqual(meanderLevelOf(a), "0");
    applyEdgeForm(a, { ...F, meander: meanderLevelOf(a) });
    assert.ok(!("gen" in a) && !("mz" in a), "原样保存：归用户，仍不弯");
    const b = mk();
    applyEdgeForm(b, { ...F, meander: "7" });
    assert.deepStrictEqual([b.gen, b.mz], [undefined, [0, 7, 0, 7]], "选了档位：汇合处的 0 留着");
  });
  it("生成的河带曲流强度：抽出的条目照带 mz，只差 mz 的同一条河也要换（存档里的旧河拿到新的曲流）", () => {
    const meta: Meta = { terrain: "auto", genVer: 2, genStyle: "mono", genSeed: 2, worldModel: "sphere", planetRadiusKm: 10000, bbox: { lonMin: 100, lonMax: 112, latMin: 28, latMax: 37 } };
    const r = { pts: [[101, 30], [101.5, 30.2], [102, 30.1]] as [number, number][], widthM: 90, ws: [60, 90, 180], mz: [0, 7, 0] };
    const [e] = genRiverEdgesOf(meta, [r], undefined);
    assert.deepStrictEqual(e.mz, [0, 7, 0]);
    const w = mkWorld({ edges: [e] });
    assert.strictEqual(syncGenRivers(w, genRiverEdgesOf(meta, [r], undefined)), false, "同一份零写入");
    assert.strictEqual(syncGenRivers(w, genRiverEdgesOf(meta, [{ ...r, mz: [0, 9, 0] }], undefined)), true, "只差 mz 也换");
    assert.deepStrictEqual(w.edges[0].mz, [0, 9, 0]);
  });
  /* 旧档：生成器曾在河口画过分汊线（带 branch 的生成河），现已不产。只读分享不重抽河，所以载入规整时就丢 */
  it("旧档的分汊线：载入规整丢掉带 gen 与 branch 的边，主河与用户的河留着；规整后与新抽的河同一份＝零写入", () => {
    const meta: Meta = { terrain: "auto", genVer: 2, genStyle: "mono", genSeed: 2, worldModel: "sphere", planetRadiusKm: 10000, bbox: { lonMin: 100, lonMax: 112, latMin: 28, latMax: 37 } };
    meta.gridN = 160;
    const main = { pts: [[101, 30], [101.6, 30.2], [102.2, 30.1], [102.8, 30.0], [103.4, 29.9]] as [number, number][], widthM: 200, ws: [150, 180, 200, 200, 400], mz: [0, 5, 9, 5, 0] };
    const fresh = (): Edge[] => genRiverEdgesOf(meta, [main], undefined);
    const branch = { type: "river", pts: [[102.2, 30.1], [102.6, 30.7], [103.0, 31.3], [103.4, 31.9]], widthM: 80, ws: [80, 80, 80, 160], mz: [0, 9, 9, 0], gen: true, branch: true };
    const mine = { type: "river", 名称: "汊", pts: [[101, 31], [102, 31.2]], widthM: 60, branch: true };   // 没有 gen：是用户的河，不丢
    const w = normalizeWorld({ meta, factions: [], nodes: [], edges: [...fresh(), branch, mine] });
    assert.deepStrictEqual(w.edges.map(e => [!!e.gen, e.名称 || ""]), [[true, ""], [false, "汊"]]);
    assert.strictEqual(syncGenRivers(w, fresh()), false, "分汊线丢掉之后主河与新抽的逐字同，不必写盘");
  });
  it("addAsset/removeAsset：幂等内嵌 + 连带删落章、空了删键", () => {
    const w = mkWorld({});
    const a = { id: "s1", name: "山", src: "data:image/webp;base64,AA", w: 100, h: 80 };
    addAsset(w, a); addAsset(w, a);                       // 幂等
    assert.strictEqual((w.assets || []).length, 1);
    addDecor(w, 10, 20, "img:s1", 1);
    addDecor(w, 11, 21, "img:s1", 1);
    addDecor(w, 12, 22, "peak", 1);                       // 内置不受连带
    assert.strictEqual(w.decor.length, 3);
    assert.ok(removeAsset(w, "s1"));
    assert.ok(!("assets" in w), "空了删 assets 键");
    assert.strictEqual(w.decor.length, 1, "连带删两枚 img:s1、留内置 peak");
    assert.strictEqual(w.decor[0].kind, "peak");
    assert.strictEqual(removeAsset(w, "s1"), false, "已无=false");
  });
  it("moveNode：钳进图幅、经度折回、四位小数", () => {
    const w = mkWorld({ meta: GLOBE, nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] });
    moveNode(w, "a", 190.00006, 99);
    assert.strictEqual(w.nodes[0].lon, -169.9999);
    assert.strictEqual(w.nodes[0].lat, 90, "纬度钳到图廓（球面图幅至多 ±90）");
    const w2 = mkWorld({ nodes: [{ id: "a", type: "city", lon: 100, lat: 30 }] });   // 缺 bbox＝DEFAULT_BBOX 82～130°E、22～54°N
    moveNode(w2, "a", 190, 99);
    assert.deepStrictEqual([w2.nodes[0].lon, w2.nodes[0].lat], [130, 54], "拖出图廓停在最近的那条图廓上");
  });
  it("applyNodeForm：空值删键、KV 过滤空行、事件字段", () => {
    const n = { id: "e", type: "event", lon: 1, lat: 2, year: 3000, sides: "旧", radiusKm: 5 } as never as import("../src/core/types.ts").WorldNode;
    applyNodeForm(n, { 名称: "新名", note: "注", link: "L", kv: "人口：十万\n地位：\n驻军： 三千",
      year: "3107", sides: "", result: "大胜" });
    assert.strictEqual(n.名称, "新名");
    assert.deepStrictEqual(n.字段, { 人口: "十万", 驻军: "三千" });
    assert.strictEqual(n.year, 3107);
    assert.ok(!("sides" in n), "清空的对阵应删键");
    assert.strictEqual(n.result, "大胜");
    // 非事件：faction/radius/since
    const c = { id: "c", type: "city", lon: 1, lat: 2 } as never as import("../src/core/types.ts").WorldNode;
    applyNodeForm(c, { 名称: "", note: "", link: "", faction: "", radiusKm: "12", since: "3050", until: "abc", kv: "" });
    assert.strictEqual(c.faction, null);
    assert.strictEqual(c.radiusKm, 12);
    assert.strictEqual(c.since, 3050);
    assert.ok(!("until" in c));
  });
  it("applyNodeForm 标注字段：fs 缺省13不落盘、pin 空删键；非标注不受 fs/pin 影响", () => {
    const L = { id: "l", type: "label", lon: 1, lat: 2 } as never as import("../src/core/types.ts").WorldNode;
    applyNodeForm(L, { 名称: "第一行\n第二行", note: "", link: "", faction: "", kv: "", since: "3050.5", until: "", fs: "17", pin: "nw" });
    assert.strictEqual(L.名称, "第一行\n第二行", "多行文本原样入 名称");
    assert.strictEqual(L.fs, 17);
    assert.strictEqual(L.pin, "nw");
    assert.strictEqual(L.since, 3050.5, "标注吃小数时刻（亚日显隐）");
    applyNodeForm(L, { 名称: "x", note: "", link: "", faction: "", kv: "", since: "", until: "", fs: "13", pin: "" });
    assert.ok(!("fs" in L), "字号回正文 13＝缺省，应删键");
    assert.ok(!("pin" in L), "屏幕角清空应删键");
    const c = { id: "c", type: "city", lon: 1, lat: 2 } as never as import("../src/core/types.ts").WorldNode;
    applyNodeForm(c, { 名称: "x", note: "", link: "", kv: "", fs: "17", pin: "nw" });
    assert.ok(!("fs" in c) && !("pin" in c), "fs/pin 仅标注类型消费");
  });
  it("applyEdgeForm：同语义", () => {
    const e = { from: "a", to: "b", type: "river", 名称: "旧河" } as never as import("../src/core/types.ts").Edge;
    applyEdgeForm(e, { 名称: "  ", note: "深", kv: "宽度：三丈", since: "3000", until: "" });
    assert.ok(!("名称" in e));
    assert.strictEqual(e.note, "深");
    assert.deepStrictEqual(e.字段, { 宽度: "三丈" });
    assert.strictEqual(e.since, 3000);
  });
  it("笔画路径版（2026-08-19 连续批）：一盘一格只处理一次——不重复入库、同格高程一笔只叠一次", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 8, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;   // 8 列＝0.5°/格
    const g = buildGridCells(M, [], 0);
    const blank = (): import("../src/core/types.ts").World =>
      ({ meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as never as import("../src/core/types.ts").World);
    const key = (o: { lon: number; lat: number }): string => o.lon + "," + o.lat;
    /* 两个盘心相隔一格、半径 1 格（十字 5 格）：并集 8 格、重叠 2 格。 */
    const A: [number, number] = [101.25, 31.25], B: [number, number] = [101.75, 31.25];   // 图幅内部，免得圆盘被边界削掉

    const wp = blank(); paintHeightPath(wp, g, [A, B], 0.02, 2, null);
    assert.strictEqual(wp.heightOverrides!.length, 8, "并集 8 格，重叠格不许多出一条");
    assert.ok(wp.heightOverrides!.every(o => o.dh === 0.02), "同一笔里重叠格只叠一次（快拖不该比慢拖挖得深）");

    const wa = blank();
    paintHeightAt(wa, g, A[0], A[1], 0.02, 2, null); paintHeightAt(wa, g, B[0], B[1], 0.02, 2, null);
    assert.deepStrictEqual(new Set(wa.heightOverrides!.map(key)), new Set(wp.heightOverrides!.map(key)), "覆盖范围与逐点各落一笔相同");
    assert.strictEqual(wa.heightOverrides!.filter(o => o.dh === 0.04).length, 2, "对照：分两次落笔才是两笔叠加（每个 move 一笔的旧语义不变）");

    const wt = blank(); paintTerrainPath(wt, g, 0, [A, B], "hill", 2, false, null, "lf");
    assert.strictEqual(wt.terrainOverrides!.length, 8, "地形同理：重叠格不许写两条（新写的不在桶里，后一盘看不见它）");
    assert.strictEqual(new Set(wt.terrainOverrides!.map(key)).size, 8);
  });

  it("造山：笔只改草稿（同格再涂＝覆盖不累加、同值空笔、时段分层）；应用才成为已应用的目标；橡皮擦的是草稿、不碰手雕高程；地貌笔不碰目标", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;   // 4 列＝1°/格
    const g = buildGridCells(M, [], 3000);
    const w = { meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as never as import("../src/core/types.ts").World;
    const P: [number, number][] = [[101.5, 31.5]];
    assert.ok(paintUpliftPath(w, g, 3000, P, { peakM: 2000 }, 2, false, null));
    assert.ok(!("upliftOverrides" in w), "笔不碰已应用的那份");
    assert.strictEqual(w.upliftDraft!.length, 5, "半径 1 格圆盘＝十字 5 格");
    assert.ok(w.upliftDraft!.every(o => o.peakM === 2000));
    const arr0 = w.upliftDraft;
    assert.strictEqual(paintUpliftPath(w, g, 3000, P, { peakM: 2000 }, 2, false, null), false, "同值再涂＝空笔（不留空撤销）");
    assert.strictEqual(w.upliftDraft, arr0, "空笔不换数组");
    assert.ok(paintUpliftPath(w, g, 3000, [[101.5, 31.5]], { peakM: 3000.4 }, 1, false, null));
    assert.strictEqual(w.upliftDraft!.length, 5, "覆盖不增条目");
    assert.strictEqual(w.upliftDraft!.filter(o => o.peakM === 3000).length, 1, "笔下那格改成新峰高（取整到米），其余不动");
    assert.notStrictEqual(w.upliftDraft, arr0, "改了就换新数组");
    paintUpliftPath(w, g, 3000, [[103.5, 33.5]], { peakM: 1000 }, 1, false, { on: true, since: 3100, until: null });
    assert.strictEqual(w.upliftDraft!.length, 6, "另一时段另记一条");
    const want = JSON.parse(JSON.stringify(w.upliftDraft));
    assert.strictEqual(applyUplift(w), true);
    assert.deepStrictEqual(w.upliftOverrides, want, "应用：草稿成为已应用的目标");
    assert.ok(!("upliftDraft" in w));
    assert.strictEqual(applyUplift(w), false, "没有草稿＝不动");
    paintHeightAt(w, g, 101.5, 31.5, 0.5, 1, null);
    assert.ok(paintUpliftPath(w, g, 3000, [[101.5, 31.5], [103.5, 33.5]], { peakM: 0 }, 1, true, null), "橡皮");
    assert.strictEqual(w.upliftOverrides!.length, 6, "已应用的那份原样（应用之后那座山才消失）");
    assert.strictEqual(w.upliftDraft!.length, 5, "草稿里当刻生效的那格擦掉，未来时段的留着");
    assert.ok(w.upliftDraft!.some(o => o.since === 3100));
    assert.strictEqual(w.heightOverrides!.length, 1, "橡皮不碰手雕高程");
    assert.strictEqual(discardUplift(w), true);
    assert.ok(!("upliftDraft" in w) && w.upliftOverrides!.length === 6, "放弃：草稿没了，已应用的不动");
    assert.strictEqual(discardUplift(w), false);
    /* 涂一格再擦掉＝草稿与已应用的逐条相同＝不留草稿（「应用」置灰） */
    assert.ok(paintUpliftPath(w, g, 3000, [[100.5, 33.5]], { peakM: 800 }, 1, false, null));
    assert.strictEqual(w.upliftDraft!.length, 7);
    assert.ok(paintUpliftPath(w, g, 3000, [[100.5, 33.5]], { peakM: 0 }, 1, true, null));
    assert.ok(!("upliftDraft" in w), "擦回去：没有待应用的");
    const acc = { n: 0 };
    paintTerrainPath(w, g, 3000, P, "plain", 2, false, null, "lf", acc);
    assert.strictEqual(w.upliftOverrides!.length, 6, "地貌笔不碰造山的目标（擦一格，整座山要重解）");
    assert.strictEqual(w.heightOverrides!.length, 0, "手雕高程照旧复位");
    assert.strictEqual(acc.n, 1, "计入收笔回执的只有手雕高程");
    paintUpliftPath(w, g, 3100, [[101.5, 31.5], [103.5, 33.5]], { peakM: 0 }, 2, true, null);
    applyUplift(w);
    assert.ok(!("upliftOverrides" in w), "擦空再应用：删键（缺键不落盘）");
  });
  it("造山的橡皮碰到叠着几个时段的目标：没勾 ⏳ 一笔只擦看得见的那一层，别的年份的留着；勾着只切掉那一段", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 }, genVer: 2 } as never as import("../src/core/types.ts").Meta;
    const g = buildGridCells(M, [], 3000), P: [number, number][] = [[101.5, 31.5]], era = (since: number | null, until: number | null) => ({ on: true, since, until });
    const mk = (...aims: [Parameters<typeof paintUpliftPath>[4], ReturnType<typeof era> | null][]): World => { const w = { meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as never as World; for (const [a, e] of aims) paintUpliftPath(w, g, 3000, P, a, 1, false, e); return w; };
    const left = (w: World): unknown[] => (w.upliftDraft || []).map(o => [o.peakM ?? -o.floorM!, o.since ?? null, o.until ?? null]), rub = (w: World, T: number, e: ReturnType<typeof era> | null = null, st = { n: 0 }): boolean => paintUpliftPath(w, g, T, P, { peakM: 0 }, 1, true, e, st);
    const w = mk([{ peakM: 2000 }, null], [{ peakM: 5000 }, era(2990, 3010)]), one = { n: 0 };
    assert.ok(rub(w, 3000, null, one) && !rub(w, 3000, null, one), "一笔来回擦，一格只擦一层");
    assert.deepStrictEqual(left(w), [[2000, null, null]]);
    assert.ok(rub(w, 3000)); assert.deepStrictEqual(left(w), [], "再擦一笔才轮到底下那层");
    const low = mk([{ peakM: 5000 }, null], [{ peakM: 2000 }, era(2990, 3010)]);
    rub(low, 3000); assert.deepStrictEqual(left(low), [[2000, 2990, 3010]], "同格取高的：先擦看得见的 5000，不是后画的 2000");
    const mix = mk([{ floorM: -100 }, null], [{ peakM: 4000 }, era(2990, 3010)]);
    rub(mix, 3000); assert.deepStrictEqual(left(mix), [[4000, 2990, 3010]], "盆压过峰");
    const cut = mk([{ peakM: 2000 }, null], [{ peakM: 5000 }, era(2990, 3010)]);
    assert.ok(rub(cut, 3000, era(3000, 3005)));
    assert.deepStrictEqual(left(cut), [[2000, null, 3000], [2000, 3005, null], [5000, 2990, 3000], [5000, 3005, 3010]]);
  });
  it("造盆地：记目标盆底（可为负、取整到米）；同值空笔；山盆在同一格互相覆盖；擦空＝不留草稿", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;
    const g = buildGridCells(M, [], 3000);
    const w = { meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as never as import("../src/core/types.ts").World;
    const P: [number, number][] = [[101.5, 31.5]];
    assert.ok(paintUpliftPath(w, g, 3000, P, { floorM: -200.4 }, 2, false, null));
    assert.ok(w.upliftDraft!.length === 5 && w.upliftDraft!.every(o => o.floorM === -200 && !("peakM" in o)), "盆地格只记 floorM");
    assert.strictEqual(paintUpliftPath(w, g, 3000, P, { floorM: -200 }, 2, false, null), false, "同值再涂＝空笔");
    assert.ok(paintUpliftPath(w, g, 3000, P, { peakM: 1500 }, 1, false, null));
    assert.strictEqual(w.upliftDraft!.length, 5, "山涂在盆上＝覆盖，不增条目");
    assert.strictEqual(w.upliftDraft!.filter(o => o.peakM === 1500 && !("floorM" in o)).length, 1);
    assert.ok(paintUpliftPath(w, g, 3000, P, { floorM: 100 }, 2, false, null));
    assert.ok(w.upliftDraft!.every(o => o.floorM === 100), "盆涂在山上同理");
    assert.ok(paintUpliftPath(w, g, 3000, P, { floorM: 0 }, 2, true, null), "橡皮");
    assert.ok(!("upliftDraft" in w) && !("upliftOverrides" in w), "擦空：没有已应用的，也就没有待应用的");
  });
  it("应用在手动档下只把抬升那一轴收进侵蚀：没记过的图物化成「高程不进侵蚀」，记过的图只删抬升那一轴；自动档不动记录", () => {
    const M = (erode?: "base") => ({ worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 }, ...(erode ? { erode } : {}) }) as never as import("../src/core/types.ts").Meta;
    const mk = (erode?: "base") => ({ meta: M(erode), factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], heightOverrides: [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }] }) as never as import("../src/core/types.ts").World;
    const g = buildGridCells(M("base"), [], 3000), P: [number, number][] = [[102.5, 32.5]];
    const a = mk("base");
    paintUpliftPath(a, g, 3000, P, { peakM: 2000 }, 1, false, null);
    assert.strictEqual(a.baseOverrides, undefined, "涂草稿不动侵蚀看到的那份");
    applyUplift(a);
    assert.deepStrictEqual(a.baseOverrides, { height: [] });
    assert.deepStrictEqual(erodeBasis(a), { terrain: a.terrainOverrides, height: [], uplift: a.upliftOverrides }, "抬升收进去了，手雕高程照旧不进侵蚀");
    assert.strictEqual(erodePending(a), true, "手雕高程还没收");
    a.heightOverrides = [];
    assert.strictEqual(erodePending(a), false, "记的是空、现状也空：没有待收的（应用之后「侵蚀」不该亮）");
    const b = mk("base");
    b.baseOverrides = { terrain: [], uplift: [], height: [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }] };
    paintUpliftPath(b, g, 3000, P, { peakM: 2000 }, 1, false, null);
    applyUplift(b);
    assert.deepStrictEqual(Object.keys(b.baseOverrides!).sort(), ["height", "terrain"], "只删抬升那一轴");
    const c = mk();
    paintUpliftPath(c, g, 3000, P, { peakM: 2000 }, 1, false, null);
    applyUplift(c);
    assert.strictEqual(c.baseOverrides, undefined, "自动档不记");
  });
  it("待应用目标的示意（upliftDraftMarks）：新涂的山 / 盆地、改了值的、被擦掉的已应用目标各归一类；每片连通区一个标注，取区内最高峰 / 最低盆底；没有不同＝null", () => {
    const M = { worldModel: "sphere", terrain: "auto", genVer: 2, genSeed: 1, genStyle: "mono", gridN: 8, bbox: { lonMin: 100, lonMax: 108, latMin: 30, latMax: 38 } } as never as import("../src/core/types.ts").Meta;
    const g = { bb: M.bbox!, step: 1, cols: 8, rows: 8 };
    const S = (c: number, r: number, x: Record<string, number>) => ({ lon: 100.5 + c, lat: 30.5 + r, step: 1, ...x });
    const applied = [S(0, 0, { peakM: 1000 }), S(1, 0, { peakM: 1000 }), S(6, 6, { floorM: -50 })];
    assert.strictEqual(upliftDraftMarks(M, applied, undefined, g, 0), null, "没有草稿");
    assert.strictEqual(upliftDraftMarks(M, applied, applied.slice(), g, 0), null, "草稿与已应用的一样");
    const draft = [S(0, 0, { peakM: 1000 }), S(1, 0, { peakM: 2500 }), S(3, 3, { peakM: 3000 }), S(4, 3, { peakM: 1200 }), S(3, 5, { floorM: 100 }), S(3, 6, { floorM: -300 })];
    const m = upliftDraftMarks(M, applied, draft, g, 0)!;
    assert.deepStrictEqual(m.runs.peak, [0, 1, 1, 3, 3, 2], "改了值的那格与新涂的两格（行, 起列, 长）；没变的 (0,0) 不标");
    assert.deepStrictEqual(m.runs.floor, [5, 3, 1, 6, 3, 1]);
    assert.deepStrictEqual(m.runs.erase, [6, 6, 1], "已应用、草稿里没有的那格");
    const lab = (k: string) => m.labels.filter(x => x.kind === k).map(x => x.m).sort((a, b) => a - b);
    assert.deepStrictEqual(lab("peak"), [2500, 3000], "相连的两格一个标注，取最高的 3000");
    assert.deepStrictEqual(lab("floor"), [-300], "上下相连的两格盆地取最低的");
    assert.strictEqual(m.labels.filter(x => x.kind === "erase").length, 1);
    assert.strictEqual(upliftDraftMarks({ ...M, mapKind: "tactical" } as never, applied, draft, g, 0), null, "不生效的图不画");
  });
  it("待应用的盆地里，目标不低于现在地面的有几片（idleBasins）：按连着的一片算，海里的格与已应用过的不算", () => {
    const M = { worldModel: "sphere", terrain: "auto", genVer: 2, genSeed: 1, genStyle: "mono", gridN: 8, elevUnitM: 1000, bbox: { lonMin: 100, lonMax: 108, latMin: 30, latMax: 38 } } as never as Meta;
    const S = (c: number, r: number, floorM: number) => ({ lon: 100.5 + c, lat: 30.5 + r, step: 1, floorM });
    /* 西半 200 m、东半 1000 m，最北一行是海 */
    const data = Float32Array.from({ length: 64 }, (_, i) => i >= 56 ? -0.5 : i % 8 < 4 ? 0.2 : 1);
    const f = { bb: M.bbox!, step: 1, cols: 8, rows: 8, data, eroded: false, src: "coarse" as const };
    const n = (draft: object[] | undefined, applied?: object[]) => idleBasins({ ...mkWorld(), meta: M, upliftDraft: draft, upliftOverrides: applied } as never as World, 0, f);
    assert.strictEqual(n([S(1, 1, 300), S(1, 2, 300)]), 1, "地面 200 m、目标 300 m：不会变，两格是一片");
    assert.strictEqual(n([S(1, 1, 100), S(6, 1, 300)]), 0, "都在地面以下");
    assert.strictEqual(n([S(1, 1, 300), S(6, 6, 2000), S(6, 1, 300)]), 2);
    assert.strictEqual(n([S(1, 7, 300)]), 0, "海里本来就不沉");
    assert.strictEqual(n([S(1, 1, 300), S(6, 1, 300)], [S(1, 1, 300)]), 0, "早就应用过的那片不再说");
    assert.strictEqual(n(undefined), 0);
    assert.strictEqual(idleBasins({ ...mkWorld(), meta: M, upliftDraft: [S(1, 1, 300)] } as never as World, 0, null), 0, "还没有高程可比");
  });
  it("paintHeightAt：同格图章加性合并、下切、累加≈0 自动清除", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;   // 4 列＝1°/格
    const g = buildGridCells(M, [], 0);
    const w = { meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as never as import("../src/core/types.ts").World;
    paintHeightAt(w, g, 101.5, 31.5, 0.02, 1, null);
    assert.strictEqual(w.heightOverrides!.length, 1);
    assert.strictEqual(w.heightOverrides![0].dh, 0.02);
    paintHeightAt(w, g, 101.5, 31.5, 0.02, 1, null);
    assert.strictEqual(w.heightOverrides!.length, 1, "同格合并不增条目");
    assert.strictEqual(w.heightOverrides![0].dh, 0.04);
    paintHeightAt(w, g, 101.5, 31.5, -0.04, 1, null);
    assert.strictEqual(w.heightOverrides!.length, 0, "抬回原高=无痕清除");
    paintHeightAt(w, g, 101.5, 31.5, -0.02, 2, null);   // 半径 1 格圆盘=十字 5 格下切
    assert.strictEqual(w.heightOverrides!.length, 5);
    assert.ok(w.heightOverrides!.every(o => o.dh === -0.02));
  });
  it("高程笔的桶跨 move 留着：连着几笔的结果与每笔现建相同；别处往数组里添了一条，下一笔照样并进去", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;
    const g = buildGridCells(M, [], 0);
    const mk = () => ({ meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] }) as never as import("../src/core/types.ts").World;
    const a = mk(), b = mk();
    for (const [lon, lat, dh] of [[101.5, 31.5, 0.02], [102.5, 31.5, 0.02], [101.5, 31.5, 0.03], [102.5, 32.5, -0.01], [101.5, 31.5, -0.05], [100.5, 30.5, 0.04]]) {
      paintHeightAt(a, g, lon, lat, dh, 2, null);
      if (b.heightOverrides) b.heightOverrides = b.heightOverrides.map(o => ({ ...o }));   // 换成新数组：留着的桶用不上，这一笔现建
      paintHeightAt(b, g, lon, lat, dh, 2, null);
    }
    assert.ok(a.heightOverrides!.length > 5, "前置：画出了一批图章");
    assert.deepStrictEqual(a.heightOverrides, b.heightOverrides);
    a.heightOverrides!.push({ lon: 103.5, lat: 33.5, dh: 0.1 });   // 不经这支笔添的一条（长度变了＝桶重建）
    const n = a.heightOverrides!.length;
    paintHeightAt(a, g, 103.5, 33.5, 0.02, 1, null);
    assert.strictEqual(a.heightOverrides!.length, n, "认得出那一条：并进去，不另起");
    assert.strictEqual(a.heightOverrides![n - 1].dh, 0.12);
  });
  it("地貌笔＝重定基面：涂到之处清当刻手雕高程；生态轴不清、橡皮不清、时段外不清（2026-08-08）", async () => {
    const { paintTerrainAt } = await import("../src/app/editops.ts");
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;   // 4 列＝1°/格
    const g = buildGridCells(M, [], 3000);
    const mk = () => {
      const w = { meta: M, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as never as import("../src/core/types.ts").World;
      paintHeightAt(w, g, 101.5, 31.5, 0.5, 1, null);                       // 雕一格
      paintHeightAt(w, g, 103.5, 33.5, 0.5, 1, null);                       // 远处对照雕痕
      return w;
    };
    const w1 = mk();
    paintTerrainAt(w1, g, 3000, 101.5, 31.5, "plain", 1, false, null, "lf");
    assert.strictEqual(w1.heightOverrides!.length, 1, "地貌轴落笔＝笔下雕痕复位");
    assert.strictEqual(w1.heightOverrides![0].lat, 33.5, "笔外雕痕原样");
    const w2 = mk();
    paintTerrainAt(w2, g, 3000, 101.5, 31.5, "plain/forest", 1, false, null, "eco");
    assert.strictEqual(w2.heightOverrides!.length, 2, "生态轴不清雕痕（林可以长在雕出的山上）");
    const w3 = mk();
    paintTerrainAt(w3, g, 3000, 101.5, 31.5, "plain", 1, true, null, "lf");
    assert.strictEqual(w3.heightOverrides!.length, 2, "橡皮各轴自守＝不清雕痕");
    const w4 = mk();
    w4.heightOverrides![0].since = 3100;                                    // 笔下雕痕改成未来时段
    paintTerrainAt(w4, g, 3000, 101.5, 31.5, "plain", 1, false, null, "lf");
    assert.strictEqual(w4.heightOverrides!.length, 2, "当刻不生效的雕痕不清（时段层语义）");
    const acc = { n: 0 }, w5 = mk(), w6 = mk();
    paintTerrainPath(w5, g, 3000, [[101.5, 31.5], [103.5, 33.5]], "plain", 1, false, null, "lf", acc);
    paintTerrainPath(w6, g, 3000, [[101.5, 31.5]], "plain/forest", 1, false, null, "eco", acc);
    assert.strictEqual(acc.n, 2, "收笔回执的计数＝本笔各次调用真清掉的雕痕之和（生态轴不计）");
  });
  it("涂改块尺寸 ov.step：格细于 1° 就记（对齐旧 paintAt·存档格式兼容）", async () => {
    const { paintTerrainAt } = await import("../src/app/editops.ts");
    /* ⚠ **期望有意翻转**（2026-08-12 强制自动档）：判据一直是「缺 step 键＝按 1° 粗块解读」，
       从前战略图的格恰好就是 1° 所以不必记；自动档后战略图的格也恒细于 1°，于是两个图种都记。
       仍不记键的只剩「格恰好 1° 或更粗」——48° 图幅写死 48 列即是，也正是黄金基准夹具的形状。 */
    const sm = { gridN: 48, bbox: { lonMin: 100, lonMax: 148, latMin: 30, latMax: 62 } } as never as import("../src/core/types.ts").Meta;
    const sg = buildGridCells(sm, [], 3000);
    assert.strictEqual(sg.step, 1, "前提：这张战略图恰好 1°/格");
    const sw = mkWorld({ meta: sm });
    paintTerrainAt(sw, sg, 3000, 101.5, 31.5, "water", 1, false, null);
    assert.strictEqual(sw.terrainOverrides.length, 1);
    assert.ok(!("step" in sw.terrainOverrides[0]), "恰 1° 的涂改不带 step 键（v0.14 存档形状）");
    // 战术图（步长=跨度/140）：记录 +step.toFixed(7)，与继承的 1° 粗块区分
    const tm = { mapKind: "tactical", bbox: { lonMin: 100, lonMax: 101.4, latMin: 30, latMax: 31.4 } } as never as import("../src/core/types.ts").Meta;
    const tg = buildGridCells(tm, [], 3000);
    const tw = mkWorld({ meta: tm });
    paintTerrainAt(tw, tg, 3000, 100.7, 30.7, "water", 1, false, null);
    assert.strictEqual(tw.terrainOverrides.length, 1);
    assert.strictEqual(tw.terrainOverrides[0].step, +tg.step.toFixed(7), "战术涂改记录自身块尺寸");
    // 高程涂改同规则
    paintHeightAt(tw, tg, 100.7, 30.7, 0.02, 1, null);
    assert.strictEqual(tw.heightOverrides![0].step, +tg.step.toFixed(7));
    const sw2 = mkWorld({ meta: sm });
    paintHeightAt(sw2, sg, 101.5, 31.5, 0.02, 1, null);
    assert.ok(!("step" in sw2.heightOverrides![0]), "恰 1° 的高程涂改不带 step 键");
  });
  it("战略图开了网格密度即记 step——不记的话烘焙成战术图时会按 1° 粗块盖章（面积三十几倍）", async () => {
    const { paintTerrainAt } = await import("../src/app/editops.ts");
    /* 判据自 2026-08-12 起是「格细于 1°」而非「是不是战术图」：缺 step 键＝按 1° 粗块解读
       （grid/erode/elev 三处 `+(o.step) || step` 与 core/tactical 烘焙的 `|| 1` 同规）。 */
    const dm = { gridN: 192, bbox: { lonMin: 100, lonMax: 148, latMin: 30, latMax: 62 } } as never as import("../src/core/types.ts").Meta;
    const dg = buildGridCells(dm, [], 3000);
    assert.ok(dg.step < 1, `前提：这张战略图的格细于 1°（实得 ${dg.step}）`);
    const dw = mkWorld({ meta: dm });
    paintTerrainAt(dw, dg, 3000, 101.5, 31.5, "water", 1, false, null);
    assert.strictEqual(dw.terrainOverrides[0].step, +dg.step.toFixed(7), "细格战略涂改须记块尺寸");
    paintHeightAt(dw, dg, 101.5, 31.5, 0.02, 1, null);
    assert.strictEqual(dw.heightOverrides![0].step, +dg.step.toFixed(7), "高程涂改同规则");
  });
  it("细格 step 量化不扩格（2026-08 审查修正）：涂1格重建恰1格；旧4位量化章擦得掉、并得进", async () => {
    const { paintTerrainAt } = await import("../src/app/editops.ts");
    /* 缺省半径(10000km)母图烘出的战术格边 0.000573°——toFixed(4)=0.0006 向上偏 4.7%，旧写法在
       重建端被 1.001 容差判成粗块：一格涂改扩成 2×2、橡皮擦不掉、高程同格不合并（探针实证）。 */
    const m = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 174.5329, gridN: 60, terrain: "plain",
      bbox: { lonMin: 100, lonMax: 100.03438, latMin: 30, latMax: 30.03438 } } as never as import("../src/core/types.ts").Meta;
    const g = buildGridCells(m, [], 0);
    assert.ok(+g.step.toFixed(4) > g.step * 1.001, `前提：这格边的 4 位量化会越过 1.001 容差（step=${g.step}）`);
    const w = mkWorld({ meta: m });
    const lon = g.bb.lonMin + 30.5 * g.step, lat = g.bb.latMin + 30.5 * g.step;
    paintTerrainAt(w, g, 0, lon, lat, "water", 1, false, null);
    assert.strictEqual(w.terrainOverrides[0].step, +g.step.toFixed(7));
    const g1 = buildGridCells(m, w.terrainOverrides, 0);
    let diff = 0;
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) if (g1.cells[r][c] !== g.cells[r][c]) diff++;
    assert.strictEqual(diff, 1, "涂 1 格重建后应恰变 1 格");
    // 旧档里 4 位量化的同格章：靠 hit 判据的绝对容差被橡皮擦掉（自愈只发生在笔下）
    w.terrainOverrides = [{ lon: +lon.toFixed(4), lat: +lat.toFixed(4), t: "water", step: +g.step.toFixed(4) }];
    paintTerrainAt(w, g, 0, lon, lat, "water", 1, true, null);
    assert.strictEqual(w.terrainOverrides.length, 0, "旧量化章应被擦除");
    // 高程：同格两笔并成一条；旧量化章被并入且 step 校直
    w.heightOverrides = [{ lon: +lon.toFixed(4), lat: +lat.toFixed(4), dh: 0.5, step: +g.step.toFixed(4) }];
    paintHeightAt(w, g, lon, lat, 0.5, 1, null);
    assert.strictEqual(w.heightOverrides.length, 1, "并进旧章而非另立新条");
    assert.strictEqual(w.heightOverrides[0].dh, 1);
    assert.strictEqual(w.heightOverrides[0].step, +g.step.toFixed(7), "并入时把量化 step 校直");
  });
  it("splitOverridesToStep 已删（2026-08-13 冻结批）：尺寸/密度创建后冻结,「改图幅=改格边」的迁移路不存在了", async () => {
    const ops = await import("../src/app/editops.ts");
    assert.ok(!("splitOverridesToStep" in ops), "冻结后不该再有涂改拆分入口——它复活即说明有人重新打开了改图幅的路");
  });
  it("applyEdgeForm：河宽 widthM——>0 存、空/非法删、不传不动", () => {
    const e = { from: "a", to: "b", type: "river" } as never as import("../src/core/types.ts").Edge;
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", widthM: "300" });
    assert.strictEqual(e.widthM, 300);
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "" });
    assert.strictEqual(e.widthM, 300, "不传 widthM 不改动");
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", widthM: "0" });
    assert.ok(!("widthM" in e), "0/空=删键");
  });
  it("changeNodeType：转事件补 evtype/year", () => {
    const n = { id: "x", type: "city", lon: 1, lat: 2 } as never as import("../src/core/types.ts").WorldNode;
    changeNodeType(n, "event", 3099, v => !!EVENT_TYPES[String(v)]);
    assert.strictEqual(n.evtype, "battle");
    assert.strictEqual(n.year, 3099);
  });
});

describe("signals 变更管线", () => {
  it("mutateWorld：换引用广播、可撤销、editVer 递增；grid 标记递增 gridVer", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    const ref0 = worldSig.value, ev0 = editVerSig.value, gv0 = gridVerSig.value;
    mutateWorld(w => { w.nodes[0].lon = 50; });
    assert.notStrictEqual(worldSig.value, ref0, "应换引用");
    assert.strictEqual(worldSig.value!.nodes[0].lon, 50);
    assert.strictEqual(editVerSig.value, ev0 + 1);
    assert.strictEqual(gridVerSig.value, gv0, "非地形改动不动 gridVer");
    assert.strictEqual(canUndoSig.value, true);
    mutateWorld(w => { w.terrainOverrides.push({ lon: 1, lat: 2, t: "water" }); }, { grid: true });
    assert.strictEqual(gridVerSig.value, gv0 + 1);
  });
  it("mutateWorld：fn 抛异常回收快照，不留幽灵撤销步", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    assert.strictEqual(canUndoSig.value, false);
    const ref0 = worldSig.value, ev0 = editVerSig.value;
    assert.throws(() => mutateWorld(() => { throw new Error("boom"); }));
    assert.strictEqual(canUndoSig.value, false, "抛异常不留可撤销步（幽灵快照已回收）");
    assert.strictEqual(worldSig.value, ref0, "未广播、不换引用");
    assert.strictEqual(editVerSig.value, ev0, "未递增 editVer");
  });
  it("mutateWorld：fn 改了一半再抛＝世界回滚到改前、不留撤销步、异常照抛", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    const before = JSON.parse(JSON.stringify(worldSig.value));
    assert.throws(() => mutateWorld(w => { w.nodes[0].lon = 99; w.nodes.push({ id: "b", type: "city", lon: 0, lat: 0 }); throw new Error("boom"); }), /boom/);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(worldSig.value)), before);
    assert.strictEqual(canUndoSig.value, false);
  });
  it("相位表带 null 成员（手编档）：新增相位照常排序，不抛也不丢已有项", () => {
    setWorldState(mkWorld());
    mutateWorld(w => { w.meta.phases = [null as never, { t: 5 }]; });
    mutateWorld(w => { addPhaseAt(w, 3); });
    assert.deepStrictEqual(worldSig.value!.meta.phases!.map(p => p && p.t), [null, 3, 5]);
  });
  it("undo/redo：世界回滚、选着的对象还在就留着、地形变化才动 gridVer", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    mutateWorld(w => { w.nodes[0].lon = 77; });
    selSig.value = { kind: "node", id: "a" };
    const gv = gridVerSig.value;
    undoWorld();
    assert.strictEqual(worldSig.value!.nodes[0].lon, 1);
    assert.deepStrictEqual(selSig.value, { kind: "node", id: "a" }, "按 id 认，读的是撤销后的那份");
    assert.strictEqual(gridVerSig.value, gv, "地点移动的撤销不重建网格");
    assert.strictEqual(canRedoSig.value, true);
    redoWorld();
    assert.strictEqual(worldSig.value!.nodes[0].lon, 77);
    // 涂改类改动的撤销要重建
    mutateWorld(w => { w.terrainOverrides.push({ lon: 5, lat: 5, t: "water" }); }, { grid: true });
    const gv2 = gridVerSig.value;
    undoWorld();
    assert.strictEqual(gridVerSig.value, gv2 + 1, "terrKey 变化 → gridVer 递增");
  });
  it("拖动序列：pushHistoryOnce + mutateWorldLive 多帧 = 一步撤销", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    pushHistoryOnce();
    for (const lon of [2, 3, 4, 5]) mutateWorldLive(w => { w.nodes[0].lon = lon; });
    assert.strictEqual(worldSig.value!.nodes[0].lon, 5);
    undoWorld();
    assert.strictEqual(worldSig.value!.nodes[0].lon, 1, "一次撤销回到拖动前");
  });
  it("笔刷空步回收：beginStroke 后无广播 → endStroke 丢弃空快照；有改动则保留", async () => {
    const { beginStroke, endStroke } = await import("../src/app/state.ts");
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    assert.strictEqual(canUndoSig.value, false);
    // 空笔：起笔 push 一步，整笔无广播（模拟涂已涂格/擦空白）→ 回收
    beginStroke();
    assert.strictEqual(canUndoSig.value, true, "起笔即入栈");
    mutateWorldLive(() => false);   // fn 返回 false=无改动，不广播
    endStroke();
    assert.strictEqual(canUndoSig.value, false, "空笔回收：栈顶空快照被丢弃");
    // 实笔：有广播 → 保留
    beginStroke();
    mutateWorldLive(w => { w.nodes[0].lon = 9; });
    endStroke();
    assert.strictEqual(canUndoSig.value, true, "有改动的笔保留撤销步");
    undoWorld();
    assert.strictEqual(worldSig.value!.nodes[0].lon, 1);
  });
  it("mutateWorldLive 返回 false：不换引用、不递增 editVer（空笔不触发自动保存）", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    const ref0 = worldSig.value, ev0 = editVerSig.value;
    mutateWorldLive(() => false);
    assert.strictEqual(worldSig.value, ref0, "无改动不换引用");
    assert.strictEqual(editVerSig.value, ev0, "无改动不递增 editVer");
  });
  it("setWorldState 清撤销栈；yearSig 按新世界钳制", () => {
    setWorldState(mkWorld());
    mutateWorld(w => { w.nodes.push({ id: "z", type: "city", lon: 1, lat: 2 }); });
    yearSig.value = 99999;
    setWorldState(mkWorld({ nodes: [{ id: "e", type: "event", evtype: "battle", lon: 1, lat: 2, year: 3100 }] }));
    assert.strictEqual(canUndoSig.value, false, "换世界清撤销栈");
    assert.strictEqual(yearSig.value, 3100, "出界年份回到上限");
  });
});

describe("单对象删除 helper（即时删 + 精准清选中；三门面带可撤销 toast，派系带 confirm）", () => {
  it("deleteNodeAt：删被选中项→清选中、出可撤销 toast、撤销可复原", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2, 名称: "甲" }, { id: "b", type: "city", lon: 3, lat: 4 }] }));
    selSig.value = { kind: "node", id: "a" };
    deleteNodeAt("a");
    assert.strictEqual(worldSig.value!.nodes.find(n => n.id === "a"), undefined, "已删除");
    assert.strictEqual(selSig.value, null, "被删的正是选中项→清选中");
    const t = toastSig.peek();
    assert.ok(t && t.undo, "出可撤销 toast");
    assert.strictEqual(canUndoSig.value, true);
    undoWorld();
    assert.ok(worldSig.value!.nodes.find(n => n.id === "a"), "撤销复原");
  });
  it("deleteNodeAt：删非选中项不动当前选中（删工具点删旁边对象）", () => {
    setWorldState(mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4 }] }));
    selSig.value = { kind: "node", id: "b" };
    deleteNodeAt("a");
    assert.deepStrictEqual(selSig.value, { kind: "node", id: "b" }, "删 a 不清对 b 的选中");
    assert.ok(worldSig.value!.nodes.find(n => n.id === "b"), "b 还在");
  });
  it("deleteEdgeAt：删一条、清对它的选中、撤销复原", () => {
    setWorldState(mkWorld({
      nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4 }],
      edges: [{ id: "e", from: "a", to: "b", type: "road" }],
    }));
    selSig.value = { kind: "edge", id: "e" };
    deleteEdgeAt("e");
    assert.strictEqual(worldSig.value!.edges.length, 0, "已删");
    assert.strictEqual(selSig.value, null, "清选中");
    undoWorld();
    assert.strictEqual(worldSig.value!.edges.length, 1, "撤销复原");
  });
  /* 派系删除单列一门面（爆炸半径大→保留 confirm、不发 toast）：卡片与表单两处调用点曾各写一份且已漂移
     （卡片那份漏清涂域目标，靠 DrawPane 的自愈守卫兜住）——下面三测锁住收口后的完整语义。 */
  it("deleteFactionAt：确认后连带中立化 + 清涂域目标 + 清选中 + 撤销复原", () => {
    setWorldState(mkWorld({
      factions: [{ id: "f1", 名称: "甲派", color: "#c00" }],
      nodes: [{ id: "a", type: "city", lon: 1, lat: 2, faction: "f1", owners: [{ faction: "f1", since: 3000 }] }],
    }));
    selSig.value = { kind: "faction", id: "f1" };
    paintFactionSig.value = "f1";
    paintLayerSig.value = 2;
    deleteFactionAt("f1", () => true);
    assert.strictEqual(worldSig.value!.factions.length, 0, "派系已删");
    assert.strictEqual(worldSig.value!.nodes[0].faction, null, "地点归属中立化");
    assert.deepStrictEqual(worldSig.value!.nodes[0].owners, [{ faction: null, since: 3000 }], "沿革那一段留着、改成中立");
    assert.strictEqual(paintFactionSig.value, null, "涂域目标同步清空");
    assert.strictEqual(paintLayerSig.value, 0, "涂域层归零");
    assert.strictEqual(selSig.value, null, "被删的正是选中项→清选中");
    undoWorld();
    assert.strictEqual(worldSig.value!.factions.length, 1, "撤销复原");
  });
  it("deleteFactionAt：取消＝一字不改（confirm 必须先于 mutateWorld）", () => {
    setWorldState(mkWorld({
      factions: [{ id: "f1", 名称: "甲派" }],
      nodes: [{ id: "a", type: "city", lon: 1, lat: 2, faction: "f1" }],
    }));
    selSig.value = { kind: "faction", id: "f1" };
    paintFactionSig.value = "f1";
    const before = worldSig.value;
    deleteFactionAt("f1", () => false);
    assert.strictEqual(worldSig.value, before, "世界引用未换＝根本没进 mutateWorld");
    assert.strictEqual(worldSig.value!.nodes[0].faction, "f1", "归属不动");
    assert.deepStrictEqual(selSig.value, { kind: "faction", id: "f1" }, "选中不动");
    assert.strictEqual(paintFactionSig.value, "f1", "涂域目标不动");
    assert.strictEqual(canUndoSig.value, false, "不留撤销步");
  });
  it("deleteFactionAt：删非选中派系不动当前选中与涂域目标（与三门面同规）", () => {
    setWorldState(mkWorld({ factions: [{ id: "f1", 名称: "甲" }, { id: "f2", 名称: "乙" }] }));
    selSig.value = { kind: "faction", id: "f2" };
    paintFactionSig.value = "f2";
    deleteFactionAt("f1", () => true);
    assert.strictEqual(worldSig.value!.factions.length, 1, "只删了 f1");
    assert.deepStrictEqual(selSig.value, { kind: "faction", id: "f2" }, "删 f1 不清对 f2 的选中");
    assert.strictEqual(paintFactionSig.value, "f2", "涂域目标是 f2 → 不动");
  });
});

describe("派系与涂域", () => {
  it("addFaction：调色板轮转；removeFaction 连带清理归属/沿革/作战线side", async () => {
    const { addFaction, removeFaction, FAC_PALETTE } = await import("../src/app/editops.ts");
    const w = mkWorld({
      nodes: [
        { id: "a", type: "city", lon: 1, lat: 2, faction: "f1" },
        { id: "b", type: "city", lon: 3, lat: 4, owners: [{ faction: "f1", until: 3100 }, { faction: "f2", since: 3100 }] },
        { id: "e", type: "event", evtype: "battle", lon: 5, lat: 6, ops: [{ kind: "attack", pts: [[1, 2], [3, 4]], side: "f1" }] }
      ],
      factions: [{ id: "f1", 名称: "甲" }, { id: "f2", 名称: "乙" }],
      units: [{ id: "u", kind: "inf", faction: "f1", track: [] }, { id: "v", kind: "cav", faction: "f2", track: [] }]
    });
    const nf = addFaction(w);
    assert.strictEqual(nf.color, FAC_PALETTE[2], "第三个派系用调色板第 3 色");
    assert.strictEqual(removeFaction(w, "f1"), true);
    assert.strictEqual(w.nodes[0].faction, null);
    assert.deepStrictEqual(w.nodes[1].owners!.map(o => o.faction), [null, "f2"], "沿革中 f1 那一段改成中立");
    assert.strictEqual(w.nodes[2].ops![0].side, null);
    assert.strictEqual(w.units[0].faction, null, "部队 f1 归属清空（旧版同漏，一并修）");
    assert.strictEqual(w.units[1].faction, "f2", "非该派系的部队归属不动");
    assert.deepStrictEqual(w.factions.map(f => f.id), ["f2", nf.id]);
  });
  it("applyFactionForm：空值删键、名称/颜色回退保留", async () => {
    const { applyFactionForm } = await import("../src/app/editops.ts");
    const f = { id: "f", 名称: "旧名", color: "#111111", 阵营: "旧营", note: "旧注" } as never as import("../src/core/types.ts").Faction;
    applyFactionForm(f, { noName: true }); assert.strictEqual(f.noName, true);
    applyFactionForm(f, { note: "" }); assert.strictEqual(f.noName, true, "没传＝不动");
    applyFactionForm(f, { noName: false }); assert.ok(!("noName" in f), "勾回来＝删键");
    applyFactionForm(f, { 名称: "  ", color: "", 阵营: "", since: "3000", until: "abc", note: "", link: "L" });
    assert.strictEqual(f.名称, "旧名");
    assert.strictEqual(f.color, "#111111");
    assert.ok(!("阵营" in f) && !("note" in f) && !("until" in f));
    assert.strictEqual(f.since, 3000);
    assert.strictEqual(f.link, "L");
  });
  it("涂域位图：层(cells/runs 双认)↔位图↔runs 往返稳定（2026-08-13 尺度定形批,存档读旧写新）", async () => {
    const { maskFromLayer, runsFromMask } = await import("../src/app/paint.ts");
    const { paintCellSet } = await import("../src/core/territory.ts");
    const pd = 0.5;
    const cells: [number, number][] = [[100.25, 30.25], [82.25, 22.25], [129.75, 53.75]];
    const m1 = maskFromLayer({}, { cells }, pd);
    assert.strictEqual(m1.data.reduce((a, b) => a + b, 0), 3, "三个旧坐标对各亮一格");
    const runs = runsFromMask(m1);
    assert.strictEqual(runs.pd, pd);
    assert.strictEqual(runs.d.length, 9, "三格互不相邻＝三条行程");
    // runs 解码回集合＝与 cells 解码逐位同集（读旧写新的等价性）
    const bb = m1.bb;
    assert.deepStrictEqual([...paintCellSet({ runs }, bb, pd)].sort(), [...paintCellSet(cells, bb, pd)].sort());
    // 再进位图＝定点（往返稳定）
    const m2 = maskFromLayer({}, { runs }, pd);
    assert.deepStrictEqual([...m2.data], [...m1.data]);
    // 连排格压成单条行程（行程编码真的在压）
    const row: [number, number][] = [[100.25, 30.25], [100.75, 30.25], [101.25, 30.25]];
    const r2 = runsFromMask(maskFromLayer({}, { cells: row }, pd));
    assert.strictEqual(r2.d.length, 3, "同行连排＝一条 [j,i0,len]");
    assert.strictEqual(r2.d[2], 3, "len=3");
  });
  it("brushMask：圆盘半径/越界裁剪/橡皮/无变化返回 false", async () => {
    const { paintDims, maskFromLayer, brushMask } = await import("../src/app/paint.ts");
    const dims = paintDims({});
    const m = maskFromLayer({}, { cells: [] }, 0.5);
    const count = () => m.data.reduce((a: number, b: number) => a + b, 0);
    assert.strictEqual(brushMask(m, 100.25, 30.25, 3, false), true);
    const n3 = count();
    assert.ok(n3 >= 9 && n3 <= 21, `size=3 圆盘应 9~21 格，得 ${n3}`);
    assert.strictEqual(brushMask(m, 100.25, 30.25, 3, false), false, "重涂同处无变化");
    assert.strictEqual(brushMask(m, 100.25, 30.25, 3, true), true, "橡皮清除");
    assert.strictEqual(count(), 0);
    brushMask(m, dims.bb.lonMin + 0.1, dims.bb.latMin + 0.1, 4, false);
    assert.ok(count() > 0 && count() < 49, "贴角落笔＝越界半盘被裁剪");
  });
  it("ensurePaintLayer / removePaintLayer / putSpan", async () => {
    const { ensurePaintLayer } = await import("../src/app/paint.ts");
    const { removePaintLayer, putSpan } = await import("../src/app/editops.ts");
    const f = { id: "f" } as never as import("../src/core/types.ts").Faction;
    const i0 = ensurePaintLayer(f, 0);
    assert.strictEqual(i0, 0);
    assert.strictEqual(f.paint!.length, 1);
    assert.strictEqual(ensurePaintLayer(f, 0), 0, "已有层不重复建");
    assert.strictEqual(ensurePaintLayer(f, 7), 0, "越界下标钳到既有层（信号残留不建幻影空层）");
    assert.strictEqual(ensurePaintLayer(f, -3), 0, "负下标钳到 0");
    assert.strictEqual(f.paint!.length, 1, "钳制路径不新增层");
    const L = f.paint![0];
    putSpan(L, { since: "3100", until: "" });
    assert.strictEqual(L.since, 3100);
    assert.ok(!("until" in L));
    assert.strictEqual(removePaintLayer(f, 0), true);
    assert.ok(!("paint" in f), "最后一层删除后整键删除");
  });
});

describe("作战线", () => {
  it("addOp / removeOp：挂事件点 ops[]、返回 id、空则删键、非事件=null", async () => {
    const { addOp, removeOp } = await import("../src/app/editops.ts");
    const w = mkWorld({ nodes: [
      { id: "e", type: "event", evtype: "battle", lon: 1, lat: 2, year: 3000 },
      { id: "c", type: "city", lon: 0, lat: 0 }
    ] });
    const a = addOp(w, "e", "attack", [[1, 2], [3, 4]])!;
    assert.deepStrictEqual(w.nodes[0].ops![0], { id: a, kind: "attack", pts: [[1, 2], [3, 4]], side: null, troop: "", label: "", w: 3 });
    const b = addOp(w, "e", "defense", [[5, 6], [7, 8]])!;
    assert.strictEqual(addOp(w, "c", "attack", [[0, 0], [1, 1]]), null, "非事件点不挂线");
    assert.strictEqual(addOp(w, "没有", "attack", [[0, 0], [1, 1]]), null);
    assert.strictEqual(removeOp(w, "没有"), false);
    assert.strictEqual(removeOp(w, a), true);
    assert.deepStrictEqual(w.nodes[0].ops!.map(o => o.id), [b]);
    assert.strictEqual(removeOp(w, b), true);
    assert.ok(!("ops" in w.nodes[0]), "最后一条删除后 ops 整键删除");
  });
  it("选中/编辑管线：selectOp 联动 selSig；一次选中多改=一步撤销；reverse 翻转；clearOpSel 复位", async () => {
    const { opSelSig, selectOp, clearOpSel, opEdit } = await import("../src/app/state.ts");
    setWorldState(mkWorld({ nodes: [
      { id: "e", type: "event", evtype: "battle", lon: 1, lat: 2, year: 3000,
        ops: [{ id: "o", kind: "defense", pts: [[1, 2], [3, 4]], side: null, troop: "", label: "", w: 3 }] }
    ] }));
    assert.ok(worldSig.value!.nodes[0].ops, "normalize 保留已有 ops");
    selectOp("o");
    assert.strictEqual(opSelSig.value, "o");
    assert.deepStrictEqual(selSig.value, { kind: "node", id: "e" }, "选中线=事件保持选中（跨年可见）");
    const ev0 = editVerSig.value;
    opEdit(o => { o.troop = "近卫军"; });
    opEdit(o => { o.w = 6; });
    assert.strictEqual(worldSig.value!.nodes[0].ops![0].troop, "近卫军");
    assert.strictEqual(worldSig.value!.nodes[0].ops![0].w, 6);
    assert.ok(editVerSig.value > ev0 && canUndoSig.value, "改动广播且可撤销");
    undoWorld();
    const op = worldSig.value!.nodes[0].ops![0];
    assert.strictEqual(op.troop, "", "一步撤销回到选中前：troop");
    assert.strictEqual(op.w, 3, "一步撤销回到选中前：w");
    assert.strictEqual(opSelSig.value, "o", "线还在，撤销后悬浮框留着");
    opEdit(o => { o.reverse = !o.reverse; });   // 翻转正面=切 reverse 布尔（不动几何）
    assert.strictEqual(worldSig.value!.nodes[0].ops![0].reverse, true);
    assert.deepStrictEqual(worldSig.value!.nodes[0].ops![0].pts, [[1, 2], [3, 4]], "翻转不改坐标");
    assert.ok(canUndoSig.value, "撤销之后的头一次改动另记一步");
    clearOpSel();
    assert.strictEqual(opSelSig.value, null);
  });
  it("随时编辑表单：同目标重选不复位 inspEdit，目标变化才复位（桌面打磨批 P2）", async () => {
    const { inspEditSig, selectOp } = await import("../src/app/state.ts");
    setWorldState(mkWorld({ nodes: [
      { id: "e", type: "event", evtype: "battle", lon: 1, lat: 2, year: 3000,
        ops: [{ id: "o", kind: "attack", pts: [[1, 2], [3, 4]], side: null, troop: "", label: "", w: 3 }] },
      { id: "b", type: "city", lon: 3, lat: 4 }
    ] }));
    selSig.value = { kind: "node", id: "e" };
    inspEditSig.value = true;                     // 浏览态「编辑」开表单
    selectOp("o");                                // 表单里点作战线行：同一事件保持选中
    assert.strictEqual(inspEditSig.value, true, "同目标重选不打断编辑（不丢未保存输入）");
    selSig.value = { kind: "node", id: "e" };     // 画布再点同一地点（新对象、同 id）
    assert.strictEqual(inspEditSig.value, true, "同 id 重赋值不复位");
    selSig.value = { kind: "node", id: "b" };     // 换目标
    assert.strictEqual(inspEditSig.value, false, "选中变化即回卡片");
    selSig.value = null;
  });
});

describe("地形涂改", () => {
  it("paintTerrainAt：圆盘笔刷改格、经 buildGridCells 生效、同格重涂不堆叠、橡皮回种子、空擦无变化", async () => {
    const { paintTerrainAt } = await import("../src/app/editops.ts");
    const { buildGridCells } = await import("../src/core/grid.ts");
    const meta = { gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } };   // 4×4 战略网格（写死 4 列＝step=1）
    const lon = 101.5, lat = 31.5, c = 1, r = 1;                                    // 落在 (r1,c1) 格中心
    const g0 = buildGridCells(meta, [], 3000);
    const seed = g0.cells[r][c];
    const other = seed === "water" ? "mountain" : "water";

    const w = mkWorld({ meta });
    assert.strictEqual(paintTerrainAt(w, g0, 3000, lon, lat, other, 1, false), true);
    assert.strictEqual(w.terrainOverrides.length, 1);
    assert.deepStrictEqual(w.terrainOverrides[0], { lon: 101.5, lat: 31.5, t: other });
    assert.strictEqual(buildGridCells(meta, w.terrainOverrides, 3000).cells[r][c], other, "涂改经 buildGridCells 生效");

    paintTerrainAt(w, g0, 3000, lon, lat, other, 1, false);
    assert.strictEqual(w.terrainOverrides.length, 1, "同格重涂先删旧再写，不堆叠");

    assert.strictEqual(paintTerrainAt(w, g0, 3000, lon, lat, other, 1, true), true, "橡皮移除涂改");
    assert.strictEqual(w.terrainOverrides.length, 0);
    assert.strictEqual(buildGridCells(meta, w.terrainOverrides, 3000).cells[r][c], seed, "橡皮回退种子初稿");

    const w2 = mkWorld({ meta });
    paintTerrainAt(w2, g0, 3000, lon, lat, other, 2, false);   // R=1 圆盘=中心+上下左右=5 格（角点 2>1.5 排除）
    assert.strictEqual(w2.terrainOverrides.length, 5, "size=2 圆盘=5 格");

    assert.strictEqual(paintTerrainAt(mkWorld({ meta }), g0, 3000, lon, lat, other, 1, true), false, "橡皮擦空格无变化");
  });
  it("paintTerrainAt 单轴：生态轴改生态留地貌、地貌轴改地貌留生态、生态 none 清生态", async () => {
    const { paintTerrainAt } = await import("../src/app/editops.ts");
    const { buildGridCells } = await import("../src/core/grid.ts");
    const meta = { terrain: "plain" as const, gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } };   // 初稿全 plain，4 列＝1°/格
    const lon = 101.5, lat = 31.5, r = 1, c = 1;
    const w = mkWorld({ meta });
    const cell = () => buildGridCells(meta, w.terrainOverrides, 3000).cells[r][c];   // 每步按最新涂改重建取该格
    // 生态轴：plain 上叠 forest（地貌 plain 保留）
    paintTerrainAt(w, buildGridCells(meta, w.terrainOverrides, 3000), 3000, lon, lat, "plain/forest", 1, false, null, "eco");
    assert.strictEqual(cell(), "plain/forest", "生态轴：plain 上叠 forest");
    // 地貌轴：改 hill 留 forest（笔刷生态分量被忽略，只取地貌）
    paintTerrainAt(w, buildGridCells(meta, w.terrainOverrides, 3000), 3000, lon, lat, "hill/desert", 1, false, null, "lf");
    assert.strictEqual(cell(), "hill/forest", "地貌轴：改 hill 留 forest");
    // 生态轴 none：清生态回纯地貌 hill
    paintTerrainAt(w, buildGridCells(meta, w.terrainOverrides, 3000), 3000, lon, lat, "hill", 1, false, null, "eco");
    assert.strictEqual(cell(), "hill", "生态轴 none：清生态回纯地貌");
  });
});

describe("手动档的侵蚀底图（world.baseOverrides）", () => {
  const meta = (erode?: "base" | "none"): Meta => ({ terrain: "plain", gridN: 4, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 }, ...(erode ? { erode } : {}) });
  const P: [number, number][] = [[101.5, 31.5]];
  it("读法：自动与关闭档＝现状；手动档没记过＝地貌现状、高程与抬升为空；记过的轴取记的、没记的轴取现状", () => {
    const hov = [{ lon: 101.5, lat: 31.5, dh: 0.1 }], up = [{ lon: 101.5, lat: 31.5, peakM: 900 }], ter = [{ lon: 101.5, lat: 31.5, t: "hill" }];
    const w = mkWorld({ meta: meta(), terrainOverrides: ter, heightOverrides: hov, upliftOverrides: up, baseOverrides: { terrain: [], height: [] } });
    assert.deepStrictEqual(erodeBasis(w), { terrain: ter, height: hov, uplift: up }, "自动档不看记录");
    assert.strictEqual(erodePending(w), false);
    w.meta = meta("base");
    assert.deepStrictEqual(erodeBasis(w), { terrain: [], height: [], uplift: up }, "记过的两轴取记的，抬升没记＝现状");
    assert.strictEqual(erodeBasis(w).uplift, up, "没记的轴就是现状那个数组");
    assert.strictEqual(erodePending(w), true);
    delete w.baseOverrides;
    assert.deepStrictEqual(erodeBasis(w), { terrain: ter, height: undefined, uplift: undefined }, "没记过：高程与抬升不进侵蚀");
    assert.strictEqual(erodePending(w), true, "带着没侵蚀的高程涂改");
    w.baseOverrides = {};
    assert.deepStrictEqual(erodeBasis(w), { terrain: ter, height: hov, uplift: up }, "空记录＝三轴都是现状");
    assert.strictEqual(erodePending(w), false);
  });
  it("地貌笔第一笔钉住改前那份（同一个数组）、后续不再动它；没记过的图同时把高程与抬升记成空；自动档不记", () => {
    const w = mkWorld({ meta: meta("base") }), g = buildGridCells(w.meta, [], 0), before = w.terrainOverrides;
    assert.strictEqual(paintTerrainPath(w, g, 0, P, "hill", 1, false, null, "lf"), true);
    assert.strictEqual(w.baseOverrides!.terrain, before, "钉的就是改前的数组（host 按引用认侵蚀用的网格）");
    assert.deepStrictEqual(w.baseOverrides, { height: [], uplift: [], terrain: [] });
    assert.strictEqual(w.terrainOverrides.length, 1);
    paintTerrainPath(w, buildGridCells(w.meta, w.terrainOverrides, 0), 0, [[102.5, 32.5]], "mountain", 1, false, null, "lf");
    assert.strictEqual(w.baseOverrides!.terrain, before, "第二笔不重钉");
    const none = mkWorld({ meta: meta("base") });
    assert.strictEqual(paintTerrainPath(none, g, 0, P, "plain", 1, true, null, "lf"), false, "空擦");
    assert.strictEqual(none.baseOverrides, undefined, "没改动不记");
    const auto = mkWorld({ meta: meta() });
    paintTerrainPath(auto, g, 0, P, "hill", 1, false, null, "lf");
    assert.strictEqual(auto.baseOverrides, undefined, "自动档不记");
  });
  it("高程笔在收进侵蚀之后的第一笔：钉的就是改前那个数组，笔不改它也不改里面的记录；地貌笔清掉手雕高程也先钉", () => {
    const w = mkWorld({ meta: meta("base"), heightOverrides: [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }], baseOverrides: {} }), g = buildGridCells(w.meta, [], 0), before = w.heightOverrides;
    assert.strictEqual(paintHeightPath(w, g, P, 0.05, 1, null), true);
    assert.deepStrictEqual(w.baseOverrides, { height: [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }] }, "只钉动到的那一轴");
    assert.strictEqual(w.heightOverrides![0].dh, 0.15, "现状照叠");
    assert.strictEqual(w.baseOverrides!.height, before, "与另两轴同一个钉法（host 留着的侵蚀原料就是这个数组）");
    paintHeightPath(w, g, P, 0.05, 1, null);
    paintHeightPath(w, g, [[102.5, 32.5]], 0.05, 1, null);
    assert.deepStrictEqual(before, [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }], "再叠一笔、别处添一笔，改前那份不动");
    const auto = mkWorld({ meta: meta(), heightOverrides: [{ lon: 101.5, lat: 31.5, dh: 0.1 }] }), h0 = auto.heightOverrides;
    assert.strictEqual(paintHeightPath(auto, g, [[90, 10]], 0.05, 1, null), false);
    assert.strictEqual(auto.heightOverrides, h0, "没改动不换数组");
    paintHeightPath(auto, g, P, 0.05, 1, null);
    assert.deepStrictEqual(h0, [{ lon: 101.5, lat: 31.5, dh: 0.1 }], "自动档同样只换数组");
    const w2 = mkWorld({ meta: meta("base"), heightOverrides: [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }], baseOverrides: {} });
    paintTerrainPath(w2, g, 0, P, "hill", 1, false, null, "lf");
    assert.strictEqual(w2.heightOverrides!.length, 0, "地貌笔清了笔下的手雕高程");
    assert.deepStrictEqual(w2.baseOverrides, { terrain: [], height: [{ lon: 101.5, lat: 31.5, dh: 0.1, step: 1 }] }, "两轴都钉了改前那份");
  });
  it("「侵蚀」命令清空记录（三轴回到现状）；没有可收的不动。换档：进手动＝空记录，离开手动＝删记录，同档不动", () => {
    const w = mkWorld({ meta: meta("base") }), g = buildGridCells(w.meta, [], 0);
    assert.strictEqual(foldIntoErosion(w), false, "没有可收的");
    assert.strictEqual(w.baseOverrides, undefined);
    paintTerrainPath(w, g, 0, P, "hill", 1, false, null, "lf");
    assert.strictEqual(foldIntoErosion(w), true);
    assert.deepStrictEqual(w.baseOverrides, {});
    assert.deepStrictEqual(erodeBasis(w).terrain, w.terrainOverrides);
    paintTerrainPath(w, buildGridCells(w.meta, w.terrainOverrides, 0), 0, [[102.5, 32.5]], "hill", 1, false, null, "lf");
    const pinned = w.baseOverrides;
    setErodeMode(w, "base");
    assert.strictEqual(w.baseOverrides, pinned, "同档：记录不动");
    setErodeMode(w, "all");
    assert.strictEqual(w.meta.erode, undefined); assert.strictEqual(w.baseOverrides, undefined, "离开手动档删记录");
    setErodeMode(w, "base");
    assert.strictEqual(w.meta.erode, "base"); assert.deepStrictEqual(w.baseOverrides, {}, "从自动档进手动档：现状整个算侵蚀过的");
    setErodeMode(w, "none");
    assert.strictEqual(w.meta.erode, "none"); assert.strictEqual(w.baseOverrides, undefined);
  });
  it("撤销栈与地形键认这个键：只改记录也算地形变了；撤销还原记录", () => {
    const a = mkWorld({ meta: meta("base") }), b = mkWorld({ meta: meta("base"), baseOverrides: {} });
    assert.notStrictEqual(terrKey(a), terrKey(b));
    const h = createHistory();
    h.push(mkWorld({ meta: meta("base"), baseOverrides: { terrain: [{ lon: 1, lat: 2, t: "hill" }] } }));
    assert.deepStrictEqual(h.undo(b)!.baseOverrides, { terrain: [{ lon: 1, lat: 2, t: "hill" }] });
  });
  it("规范化：非对象删键、非数组的轴删掉、剔非对象成员；校验：形状坏的给警告、超量的拒开", () => {
    assert.strictEqual(normalizeWorld({ meta: {}, baseOverrides: "x" }).baseOverrides, undefined);
    assert.deepStrictEqual(normalizeWorld({ meta: {}, baseOverrides: { terrain: [null, { lon: 1, lat: 2, t: "hill" }], height: 3, uplift: [] } }).baseOverrides,
      { terrain: [{ lon: 1, lat: 2, t: "hill" }], uplift: [] });
    const v = validateWorld({ meta: {}, nodes: [], baseOverrides: { height: 3 } });
    assert.ok(v.ok && v.warnings.some(x => x.path === "baseOverrides.height"));
    assert.ok(validateWorld({ meta: {}, nodes: [], baseOverrides: [] }).warnings.some(x => x.path === "baseOverrides"));
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], baseOverrides: { terrain: new Array(4000001).fill(0) } }).ok, false, "超过地貌涂改的量级上限");
  });
});

describe("图幅：点对象钳进图廓、图外对象计数与移入", () => {
  const FLAT = { 名称: "平面", worldModel: "flat" as const, bbox: { lonMin: 0, lonMax: 10, latMin: 0, latMax: 10 } };
  it("新增与移动的点一律钳进图廓；部队航点只钳不折回经度", () => {
    const w = mkWorld({ meta: FLAT });
    const d = addDecor(w, 12, 5, "tree", 1);
    assert.deepStrictEqual([d.lon, d.lat], [10, 5]);
    const n = addNode(w, "城", -3, 20);
    assert.deepStrictEqual([n.lon, n.lat], [0, 10]);
    const u = addUnit(w, "甲", 5, -1, 0);
    assert.deepStrictEqual([u.track![0].lon, u.track![0].lat], [5, 0]);
    setUnitWaypoint(w, u.id, 1, 20, 5);
    assert.deepStrictEqual([u.track![1].lon, u.track![1].lat], [10, 5]);
    setUnitWaypointAt(w, u.id, 1, 5, 99);
    assert.deepStrictEqual([u.track![1].lon, u.track![1].lat], [5, 10]);
    const wg = mkWorld({ meta: { 名称: "球", bbox: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 } } });
    const ug = addUnit(wg, "乙", 190, 0, 0);
    assert.strictEqual(ug.track![0].lon, 190, "航点经度沿用旧约定不折回");
  });
  it("outsideCount 只数点（地点、布景、任一航点在外的部队），缺坐标与跨出图廓的线不算；pullIntoFrame 把它们钳回图廓", () => {
    const w = mkWorld({
      meta: FLAT,
      nodes: [{ id: "in", type: "city", lon: 5, lat: 5 }, { id: "out", type: "city", lon: 30, lat: 5 },
        { id: "nolon", type: "city" } as never as WorldNode],
      decor: [{ id: "d", lon: -4, lat: 5, kind: "tree" }],
      units: [{ id: "u", 名称: "丙", faction: null, kind: "linf", arm: "land", track: [{ t: 0, lon: 5, lat: 5 }, { t: 1, lon: 5, lat: 40 }] }],
      edges: [{ type: "river", pts: [[5, 5], [50, 5]] }]
    });
    assert.strictEqual(outsideCount(w), 3);
    pullIntoFrame(w);
    assert.strictEqual(outsideCount(w), 0);
    assert.deepStrictEqual([w.nodes[1].lon, w.nodes[1].lat], [10, 5]);
    assert.deepStrictEqual([w.decor![0].lon, w.decor![0].lat], [0, 5]);
    assert.deepStrictEqual(w.units![0].track![1], { t: 1, lon: 5, lat: 10 });
    assert.deepStrictEqual(w.edges[0].pts, [[5, 5], [50, 5]], "线不动");
    assert.strictEqual((w.nodes[2] as { lon?: number }).lon, undefined, "缺坐标的地点不补坐标");
  });
});

describe("布景 + 框选", () => {
  it("addDecor / removeDecor：挂 decor[]、四位小数（同 addNode 期望翻转）、id 唯一、空则删键", async () => {
    const { addDecor, removeDecor } = await import("../src/app/editops.ts");
    const w = mkWorld();
    const d0 = addDecor(w, 100.12345, 30.9876, "tree", 1.5);
    assert.strictEqual(d0.kind, "tree");
    assert.strictEqual(d0.lon, 100.1235);
    assert.strictEqual(d0.lat, 30.9876);
    assert.strictEqual(d0.size, 1.5);
    const d1 = addDecor(w, 110, 40, "peak", 1);
    assert.strictEqual(w.decor!.length, 2);
    assert.notStrictEqual(d0.id, d1.id, "id 唯一（序号后缀区分同毫秒）");
    assert.strictEqual(removeDecor(w, d0.id), true);
    assert.strictEqual(w.decor.length, 1);
    assert.strictEqual(removeDecor(w, "没有"), false);
    assert.strictEqual(removeDecor(w, d1.id), true);
    assert.strictEqual(w.decor.length, 0, "删空后留空数组（decor 为必备字段）");
  });
  it("moveDecor：改经纬（经度折回、四位小数，同 addNode 期望翻转）、缺失 id 无操作", async () => {
    const { addDecor, moveDecor } = await import("../src/app/editops.ts");
    const w = mkWorld();
    const d = addDecor(w, 100, 30, "tree", 1);
    moveDecor(w, d.id, 105.98765, 31.12345);
    assert.strictEqual(d.lon, 105.9877);
    assert.strictEqual(d.lat, 31.1234);   // 31.12345 的二进制略低于半位＝toFixed 收 4（非 5）
    moveDecor(w, "没有", 0, 0);   // 不抛
    assert.strictEqual(w.decor.length, 1);
  });
  it("selDecor / selMultiDecor：按 id 取回布景、缺失跳过、类型不符返回空", async () => {
    const { selDecor, selMultiDecor } = await import("../src/app/state.ts");
    const w = mkWorld();
    w.decor = [{ id: "a", kind: "tree", lon: 1, lat: 2 }, { id: "b", kind: "pine", lon: 3, lat: 4 }] as never;
    assert.strictEqual(selDecor(w, { kind: "decor", id: "b" })?.id, "b");
    assert.strictEqual(selDecor(w, { kind: "node", id: "a" }), null, "非 decor 返回 null");
    assert.deepStrictEqual(selMultiDecor(w, { kind: "multi", ids: [], decorIds: ["b", "没有", "a"] }).map(d => d.id), ["b", "a"]);
    assert.deepStrictEqual(selMultiDecor(w, { kind: "multi", ids: [] }), [], "无 decorIds 返回空");
  });
  it("decorsInBox：锚点落框内即选中（跨拷贝重投影；隐藏时段不入框）", async () => {
    const { decorsInBox } = await import("../src/render/decor.ts");
    const cam = { lon0: 100, lat0: 30, degPerPx: 0.01, w: 800, h: 600, flat: true };
    const meta = { worldModel: "flat" as const };
    const w = mkWorld({ meta: meta as never });
    w.decor = [{ id: "a", kind: "tree", lon: 100, lat: 30 }, { id: "b", kind: "pine", lon: 101, lat: 30 },
      { id: "c", kind: "reed", lon: 100, lat: 31 }, { id: "z", kind: "tree", lon: 100, lat: 30, since: 5000 }] as never;   // z 时段外
    // 平面 cos=1：a 锚(400,300)、b(500,300)、c(400,200)
    assert.deepStrictEqual(decorsInBox(cam as never, meta, w, 3107, 380, 280, 420, 320).sort(), ["a"], "小框只圈 a（z 未到时段被排除）");
    assert.deepStrictEqual(decorsInBox(cam as never, meta, w, 3107, 380, 180, 520, 320).sort(), ["a", "b", "c"], "大框圈 a/b/c");
  });
  it("ecoForeignIdsInDisc：生态笔替换语义——盘内异生态印章入选、自家与手摆地物豁免、时段外不动", async () => {
    const { ecoForeignIdsInDisc } = await import("../src/render/decor.ts");
    const cam = { lon0: 100, lat0: 30, degPerPx: 0.01, w: 800, h: 600, flat: true };
    const meta = { worldModel: "flat" as const };
    const w = mkWorld({ meta: meta as never });
    w.decor = [
      { id: "t1", kind: "tree", lon: 100.1, lat: 30.1 },     // 异生态·盘内
      { id: "r1", kind: "reed", lon: 100.2, lat: 29.9 },     // 异生态·盘内
      { id: "d1", kind: "dune", lon: 100.1, lat: 29.95 },    // 当前生态自家·豁免
      { id: "pk", kind: "peak", lon: 100.05, lat: 30.05 },   // 手摆地物（不在生态散布并集）·豁免
      { id: "t2", kind: "tree", lon: 103, lat: 30 },         // 异生态·盘外
      { id: "tz", kind: "tree", lon: 100.1, lat: 30.05, since: 5000 }   // 异生态·盘内但时段外
    ] as never;
    const keepDesert = new Set(["dune", "rock"]);   // 刷荒漠
    assert.deepStrictEqual(ecoForeignIdsInDisc(cam as never, meta, w, 3107, 100, 30, 0.5, keepDesert).sort(),
      ["r1", "t1"], "只扫盘内异生态；自家/手摆/盘外/时段外全豁免");
    assert.deepStrictEqual(ecoForeignIdsInDisc(cam as never, meta, w, 3107, 100, 30, 0.5, new Set()).sort(),
      ["d1", "r1", "t1"], "生态=无（keep 空）＝盘内生态散布全扫，山峰仍豁免");
  });
  it("selMulti：按 id 顺序取回地点、缺失跳过", async () => {
    const { selMulti } = await import("../src/app/state.ts");
    const w = mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4 }] });
    assert.deepStrictEqual(selMulti(w, { kind: "multi", ids: ["b", "没有", "a"] }).map(n => n.id), ["b", "a"]);
    assert.deepStrictEqual(selMulti(w, { kind: "node", id: "a" }), [], "非 multi 返回空");
  });
  it("框选批量删：removeNode 逐个连带清理连线", async () => {
    const { removeNode } = await import("../src/app/editops.ts");
    const w = mkWorld({
      nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4 }, { id: "c", type: "city", lon: 5, lat: 6 }],
      edges: [{ from: "a", to: "b", type: "road" }, { from: "b", to: "c", type: "road" }]
    });
    for (const id of ["a", "b"]) removeNode(w, id);
    assert.deepStrictEqual(w.nodes.map(n => n.id), ["c"]);
    assert.strictEqual(w.edges.length, 0, "两端被删的连线连带清理");
  });
});

describe("部队编辑内核（战术图）", () => {
  it("addUnit：默认轻步兵/陆军、首航点=当日 T、坐标四位小数、无所属", () => {
    const w = mkWorld();
    const u = addUnit(w, "龙骧前军", 100.5, 30.25, 5, "u1");
    assert.strictEqual(w.units.length, 1);
    assert.strictEqual(u.kind, "linf");
    assert.strictEqual(u.arm, "land");
    assert.strictEqual(u.faction, null);
    assert.deepStrictEqual(u.track, [{ t: 5, lon: 100.5, lat: 30.25 }]);
  });
  it("addUnitUnplaced：未入场（track 空）＝合法态，列表拖入地图＝落首航点", () => {
    const w = mkWorld();
    const u = addUnitUnplaced(w, "未命名部队 1", "u1");
    assert.strictEqual(w.units.length, 1);
    assert.deepStrictEqual(u.track, []);
    assert.strictEqual(setUnitWaypoint(w, "u1", 7, 100.5, 30.25), true);   // drop 落点
    assert.deepStrictEqual(w.units[0].track, [{ t: 7, lon: 100.5, lat: 30.25 }]);
  });
  it("setUnitWaypoint：同日改写、异日插入并按日排序", () => {
    const w = mkWorld();
    addUnit(w, "前军", 100, 30, 5, "u1");
    assert.strictEqual(setUnitWaypoint(w, "u1", 5, 101, 31), true);   // 同日=改写
    assert.deepStrictEqual(w.units[0].track, [{ t: 5, lon: 101, lat: 31 }]);
    setUnitWaypoint(w, "u1", 3, 99, 29);                              // 异日=插入前
    setUnitWaypoint(w, "u1", 8, 102, 32);                            // 异日=插入后
    assert.deepStrictEqual(w.units[0].track.map(q => q.t), [3, 5, 8], "按日戳排序");
    assert.strictEqual(setUnitWaypoint(w, "没有", 1, 0, 0), false);
  });
  it("deleteUnitWaypoint：按下标删、越界返回 false", () => {
    const w = mkWorld();
    addUnit(w, "前军", 100, 30, 5, "u1");
    setUnitWaypoint(w, "u1", 3, 99, 29);
    setUnitWaypoint(w, "u1", 8, 102, 32);
    assert.strictEqual(deleteUnitWaypoint(w, "u1", 1), true);
    assert.deepStrictEqual(w.units[0].track.map(q => q.t), [3, 8]);
    assert.strictEqual(deleteUnitWaypoint(w, "u1", 9), false, "越界");
    assert.strictEqual(deleteUnitWaypoint(w, "没有", 0), false, "无此部队");
  });
  it("removeUnit：按 id 删、缺失返回 false", () => {
    const w = mkWorld();
    addUnit(w, "甲", 1, 1, 0, "u1");
    addUnit(w, "乙", 2, 2, 0, "u2");
    assert.strictEqual(removeUnit(w, "u1"), true);
    assert.deepStrictEqual(w.units.map(u => u.id), ["u2"]);
    assert.strictEqual(removeUnit(w, "没有"), false);
  });
  it("applyNodeForm 火力圈逐行：半径>0 才成圈、两档都落键、射角只收 (0,90) 且直射不带、空名不落键；草稿往返", () => {
    const n: WorldNode = { id: "b", type: "battery", lon: 1, lat: 2, ranges: [{ 名称: "旧", km: 1 }] };
    const base = { 名称: "", note: "", link: "", kv: "" };
    applyNodeForm(n, { ...base, ranges: [
      { 名称: " 岸炮 ", km: "6", fire: "direct", arcDeg: "30" },
      { 名称: "空圈", km: "", fire: "arc", arcDeg: "" },
      { 名称: "", km: "3", fire: "arc", arcDeg: "70" },
      { 名称: "臼炮", km: "2", fire: "arc", arcDeg: "95" }
    ] });
    assert.deepStrictEqual(n.ranges, [{ 名称: "岸炮", km: 6, fire: "direct" }, { km: 3, fire: "arc", arcDeg: 70 }, { 名称: "臼炮", km: 2, fire: "arc" }]);
    assert.deepStrictEqual(n.ranges!.map(draftOfRange).map(d => `${d.名称}|${d.km}|${d.fire}|${d.arcDeg}`), ["岸炮|6|direct|", "|3|arc|70", "臼炮|2|arc|"]);
    assert.deepStrictEqual(draftOfRange({ km: 2 }).fire, "arc", "旧档缺键＝曲射");
    applyNodeForm(n, { ...base });
    assert.strictEqual(n.ranges!.length, 3, "不传＝不动");
    applyNodeForm(n, { ...base, ranges: [] });
    assert.ok(!("ranges" in n), "全删＝删键");
  });
  it("applyNodeForm 视野与雷达：缺席不动、半径>0 才设、三个高度 0 合法、空删键", () => {
    const n: WorldNode = { id: "r", type: "radarsite", lon: 1, lat: 2, vision: 5, radar: 40 };
    const base = { 名称: "", note: "", link: "", kv: "" };
    applyNodeForm(n, { ...base, vision: "8", eyeM: "0", radarM: "25", radarTgtM: "" });
    assert.deepStrictEqual([n.vision, n.eyeM, n.radar, n.radarM, "radarTgtM" in n], [8, 0, 40, 25, false], "雷达半径缺席不动");
    applyNodeForm(n, { ...base, vision: "", eyeM: "abc", radar: "0" });
    assert.ok(!("vision" in n) && !("eyeM" in n) && !("radar" in n));
  });
  it("表单里填 1e999 当没填：地点、连线、部队的数值键都不存无穷大", () => {
    const w = mkWorld({}), I = "1e999", n = addNode(w, "甲", 1, 1), u = addUnit(w, "部", 1, 1, 0, "u1"), e = { type: "river", pts: [[1, 1], [2, 2]] } as unknown as World["edges"][number];
    applyNodeForm(n, { 名称: "", note: "", link: "", faction: "", radiusKm: I, since: "", until: "", kv: "", vision: I, eyeM: I, radar: I, radarM: I, radarTgtM: I, ranges: [{ 名称: "", km: I, fire: "arc", arcDeg: "" }] });
    applyNodeForm(n, { 名称: "", note: "", link: "", kv: "", since: "", until: "", fs: I, pin: "" });
    applyEdgeForm(e, { 名称: "", note: "", kv: "", since: "", until: "", widthM: I });
    applyUnitForm(u, { 名称: "", faction: "", kind: "arch", strength: I, full: "1e305", strengthUnit: "10000", speed: I, morale: I, range: I, vision: I, radar: I, eyeM: I, altM: I, frontKm: I, depthKm: I, note: "" });
    const walk = (o: unknown): void => { if (typeof o === "number") assert.ok(isFinite(o)); else if (o && typeof o === "object") Object.values(o).forEach(walk); };
    walk(n); walk(e); walk(u);
    for (const k of ["radiusKm", "vision", "ranges", "fs"]) assert.ok(!(k in n), k);
    for (const k of ["strength", "full", "speed", "morale", "range", "vision", "frontKm"]) assert.ok(!(k in u), k);
    assert.ok(!("widthM" in e));
  });
  it("applyUnitForm：名称空则保留、兵种定默认移动方式、兵力×单位归一为人数、速度>0 才设否则删、火力单值+提交即归一旧多圈", () => {
    const w = mkWorld({ factions: [{ id: "f1", 名称: "东军" }] });
    const u = addUnit(w, "旧名", 1, 1, 0, "u1");
    u.ranges = [{ 名称: "床弩", km: 2 }];   // v0.14 遗留多圈
    applyUnitForm(u, { 名称: "新名", faction: "f1", kind: "navy", strength: " 3 ", strengthUnit: "10000", speed: "70", range: "3", note: "备注" });
    assert.strictEqual(u.名称, "新名");
    assert.strictEqual(u.faction, "f1");
    assert.strictEqual(u.kind, "navy");
    /* 舰船的移动方式由本体决定（armOptional 之外）＝不落显式键，读数仍回落兵种表的水行 */
    assert.ok(!("arm" in u), "不可选移动方式的兵种不落 arm 键");
    assert.strictEqual(unitArm(u), "water", "读数回落兵种表");
    assert.strictEqual(u.strength, 30000, "兵力＝输入×单位倍率，落库恒为人数");
    assert.strictEqual(u.speed, 70);
    assert.strictEqual(u.range, 3, "火力=单值（与视野同机制）");
    assert.ok(!("ranges" in u), "提交火力即归一：旧多圈删除");
    assert.strictEqual(u.note, "备注");
    applyUnitForm(u, { 名称: "", faction: "", kind: "spec", arm: "air", strength: "", speed: "0", range: "", note: "" });
    assert.strictEqual(u.名称, "新名", "名称留空=保留");
    assert.strictEqual(u.faction, null, "所属留空=中立");
    assert.strictEqual(u.arm, "air", "特殊兵种的移动方式可显式覆写（armOptional 之内）");
    assert.ok(!("strength" in u), "兵力留空=删键");
    assert.ok(!("speed" in u), "速度≤0=删键（回退兵种默认）");
    assert.ok(!("range" in u), "火力留空=删键");
    applyUnitForm(u, { 名称: "", faction: "", kind: "lcav", strength: "800", speed: "", range: "", note: "" });
    assert.ok(!("arm" in u), "换成骑兵＝移动方式回落本体，旧的显式飞行必须清掉");
    assert.strictEqual(unitArm(u), "land");
    assert.strictEqual(u.strength, 800, "单位缺省＝人");
  });
  /* 战略图的精简表单不渲染 士气/火力/视野/阵形 四行——未渲染的行**不传字段**（UnitForm 的 valOpt 返
     undefined），applyUnitForm 才不会把手编档里的这些键当成「清空」删掉。空串＝清空、缺席＝不动，两义之别。 */
  it("applyUnitForm：字段缺席＝不动那个键（战略图精简表单不误删士气/视野/阵形）", () => {
    const w = mkWorld();
    const u = addUnit(w, "军", 1, 1, 0, "u1");
    u.morale = 70; u.vision = 5; u.frontKm = 2; u.depthKm = 0.4;
    applyUnitForm(u, { 名称: "", faction: "", kind: "linf", strength: "900", speed: "", note: "" });
    assert.strictEqual(u.morale, 70, "未传士气＝不动");
    assert.strictEqual(u.vision, 5, "未传视野＝不动");
    assert.strictEqual(u.frontKm, 2, "未传阵形＝不动");
    assert.strictEqual(u.depthKm, 0.4);
    applyUnitForm(u, { 名称: "", faction: "", kind: "linf", strength: "900", speed: "", note: "", morale: "", vision: "" });
    assert.ok(!("morale" in u), "传空串＝清空");
    assert.ok(!("vision" in u), "传空串＝清空");
  });
  it("unitFireKm：单值优先、旧多圈只读回退首条、无投射能力的兵种恒 0", () => {
    const w = mkWorld();
    const u = addUnit(w, "军", 1, 1, 0, "u1");
    u.kind = "rng";                      // 远程部队＝有投射能力
    assert.strictEqual(unitFireKm(u), 0);
    u.ranges = [{ 名称: "弓弩", km: 2 }, { km: 9 }];
    assert.strictEqual(unitFireKm(u), 2, "回退取首条");
    u.range = 3.5;
    assert.strictEqual(unitFireKm(u), 3.5, "单值优先");
    /* 步/骑/后勤/侦察无远程投射：判据收在 unitFireKm 一处，数据留着也一律不成立 */
    for (const k of ["linf", "hinf", "lcav", "hcav", "log", "scout"]) {
      u.kind = k;
      assert.strictEqual(unitFireKm(u), 0, `${k} 不该有火力圈`);
    }
  });
  it("航点状态：setUnitWaypointStatus 设/清、同日改写保留 st、unitStatusAt 按航段取值", () => {
    const w = mkWorld();
    addUnit(w, "前军", 100, 30, 5, "u1");
    setUnitWaypoint(w, "u1", 8, 102, 32);
    assert.strictEqual(setUnitWaypointStatus(w, "u1", 0, "standoff"), true);   // 行内 setter 按行下标（t=5 是第 0 行）
    assert.strictEqual(w.units[0].track[0].st, "standoff");
    assert.strictEqual(setUnitWaypointStatus(w, "u1", 5, "battle"), false, "无此行航点");
    const u = w.units[0];
    assert.strictEqual(unitStatusAt(u, 4.9), null, "未入场");
    assert.strictEqual(unitStatusAt(u, 5), "standoff", "自航点当日起生效");
    assert.strictEqual(unitStatusAt(u, 6.5), "standoff", "行进中沿用航段起点状态");
    assert.strictEqual(unitStatusAt(u, 8), null, "下一航点无 st=回常态");
    setUnitWaypointStatus(w, "u1", 1, "battle");
    assert.strictEqual(unitStatusAt(u, 20), "battle", "末航点驻停期沿用其状态");
    setUnitWaypoint(w, "u1", 5, 100.5, 30.5);
    assert.strictEqual(u.track[0].st, "standoff", "同日改写位置保留状态");
    setUnitWaypointStatus(w, "u1", 0, "");
    assert.ok(!("st" in u.track[0]), "空=删键回常态");
  });
  it("setUnitRing（视野/火力同机制）与 setNodeRangeKm：量级取整、近零清除/钳底、无效目标 false", () => {
    const w = mkWorld();
    const u = addUnit(w, "斥候", 100, 30, 5, "u1");
    assert.strictEqual(setUnitRing(w, "u1", "vision", 12.3456, 5), true);
    assert.strictEqual(u.vision, 12.3, "≥10km 一位小数");
    setUnitRing(w, "u1", "vision", 123.4, 5); assert.strictEqual(u.vision, 123, "≥100km 整数");
    setUnitRing(w, "u1", "range", 1.2345, 5); assert.strictEqual(u.range, 1.23, "火力同机制·两位小数");
    setUnitRing(w, "u1", "vision", 0.01, 5); assert.ok(!("vision" in u), "拖到近零=清除视野");
    setUnitRing(w, "u1", "range", 0.01, 5); assert.ok(!("range" in u), "拖到近零=清除火力（与视野完全一致）");
    assert.strictEqual(setUnitRing(w, "没有", "vision", 5, 5), false);
    const n: WorldNode = { id: "fort", type: "fortress", lon: 1, lat: 2, ranges: [{ km: 10 }] };
    w.nodes.push(n);
    assert.strictEqual(setNodeRangeKm(w, "fort", 0, 25.44), true);
    assert.strictEqual(n.ranges![0].km, 25.4);
    setNodeRangeKm(w, "fort", 0, 0.001);
    assert.strictEqual(n.ranges![0].km, 0.05, "据点圈钳底不删条目（删除走表单）");
    assert.strictEqual(setNodeRangeKm(w, "fort", 9, 1), false, "无此圈");
    assert.strictEqual(setNodeVision(w, "fort", 12.3456), true);
    assert.strictEqual(n.vision, 12.3, "地点视野同部队取整");
    setNodeVision(w, "fort", 0.01); assert.ok(!("vision" in n), "拖到近零＝清除视野");
    assert.strictEqual(setNodeVision(w, "没有", 5), false);
  });
  it("applyUnitForm：vision/range>0 才设、留空删键、不传不动（旧调用兼容·不误清遗留 ranges）", () => {
    const w = mkWorld();
    const u = addUnit(w, "军", 1, 1, 0, "u1");
    u.ranges = [{ 名称: "弓弩", km: 2 }];
    applyUnitForm(u, { 名称: "", faction: "", kind: "inf", strength: "", speed: "", note: "", vision: "8" });
    assert.strictEqual(u.vision, 8);
    assert.deepStrictEqual(u.ranges, [{ 名称: "弓弩", km: 2 }], "不传 range=遗留多圈不动");
    applyUnitForm(u, { 名称: "", faction: "", kind: "inf", strength: "", speed: "", note: "" });
    assert.strictEqual(u.vision, 8, "不传 vision=不动");
    applyUnitForm(u, { 名称: "", faction: "", kind: "inf", strength: "", speed: "", note: "", vision: "" });
    assert.ok(!("vision" in u), "留空=删键");
  });
  it("setUnitFacing：写所处航段起点那一航点、整点展开保住别的键、归一到 [0,360)、未入场不写", () => {
    const w = mkWorld();
    const u = addUnit(w, "阵", 1, 1, 0, "u9");
    u.track = [{ t: 0, lon: 1, lat: 1, st: "battle" }, { t: 10, lon: 2, lat: 1 }];
    assert.strictEqual(setUnitFacing(w, "u9", 5, 90), true);
    assert.strictEqual(u.track[0].facing, 90, "写的是航段起点（unitFacingAt 读的正是它）");
    assert.strictEqual(u.track[0].st, "battle", "整点展开：别的键不掉");
    assert.ok(!("facing" in u.track[1]), "后一段不受影响");
    assert.strictEqual(unitFacingAt(w.meta, u, 5), 90, "读回一致");
    setUnitFacing(w, "u9", 5, -30.4);
    assert.strictEqual(u.track[0].facing, 330, "负角与小数归一到 [0,360) 的整数");
    setUnitFacing(w, "u9", 5, 725);
    assert.strictEqual(u.track[0].facing, 5, "超一圈取模");
    assert.strictEqual(setUnitFacing(w, "u9", -99, 10), false, "首航点前未入场＝不写");
    assert.strictEqual(setUnitFacing(w, "无此部队", 5, 10), false);
    assert.strictEqual(setUnitFacing(w, "u9", 5, NaN), false, "非数不写");
  });
  it("applyUnitForm：视域各键——直射落键/曲射删键、射角只收 (0,90)、观察高度与雷达三项 0 合法、缺席不动、noFire 连 fire/射角一起清", () => {
    const w = mkWorld();
    const u = addUnit(w, "炮", 1, 1, 0, "u2");
    const base = { 名称: "", faction: "", kind: "rng", strength: "", speed: "", note: "" };
    applyUnitForm(u, { ...base, range: "6", fire: "direct", arcDeg: "60", eyeM: "0", radar: "40", radarM: "12", radarTgtM: "0" });
    assert.strictEqual(u.fire, "direct"); assert.strictEqual(u.arcDeg, 60); assert.strictEqual(u.eyeM, 0);
    assert.strictEqual(u.radar, 40); assert.strictEqual(u.radarM, 12); assert.strictEqual(u.radarTgtM, 0);
    applyUnitForm(u, { ...base });
    assert.strictEqual(u.fire, "direct", "缺席不动"); assert.strictEqual(u.radar, 40);
    applyUnitForm(u, { ...base, fire: "", arcDeg: "95", radar: "0", radarM: "", radarTgtM: "-3" });
    assert.ok(!("fire" in u), "曲射＝删键"); assert.ok(!("arcDeg" in u), "档外射角删键回落缺省");
    assert.ok(!("radar" in u) && !("radarM" in u) && !("radarTgtM" in u), "空/非正/负＝删键");
    u.fire = "direct"; u.arcDeg = 50; u.range = 3;
    applyUnitForm(u, { ...base, kind: "linf" });
    assert.ok(!("fire" in u) && !("arcDeg" in u) && !("range" in u), "无远程投射能力的兵种连火力档位与射角一起清");
  });
});

describe("归属沿革编辑（owners）", () => {
  const nd = (): WorldNode => ({ id: "a", type: "city", lon: 1, lat: 2 });
  it("addOwner：建数组、新段默认从当年起、faction 空", () => {
    const n = nd();
    addOwner(n, 3105);
    assert.deepStrictEqual(n.owners, [{ faction: null, since: 3105 }]);
    addOwner(n, NaN);   // 非法年份=不带 since（远古起）
    assert.deepStrictEqual(n.owners![1], { faction: null });
  });
  it("updateOwner：faction 空=中立(null)、起/止 parseFloat 空删语义", () => {
    const n = nd(); addOwner(n, 3105);
    updateOwner(n, 0, { faction: "imperium", since: "3106", until: "3108" });
    assert.deepStrictEqual(n.owners![0], { faction: "imperium", since: 3106, until: 3108 });
    updateOwner(n, 0, { faction: "", until: "" });   // 中立 + 清止（至今）
    const o0 = n.owners![0];
    assert.strictEqual(o0.faction, null);
    assert.strictEqual(o0.until, undefined, "止留空=删键（至今）");
    assert.strictEqual(o0.since, 3106, "未传的字段不动");
  });
  it("removeOwner：按下标删、删空清 owners 键、越界 false", () => {
    const n = nd(); addOwner(n, 3105); addOwner(n, 3108);
    assert.strictEqual(removeOwner(n, 0), true);
    assert.strictEqual(n.owners!.length, 1);
    assert.strictEqual(removeOwner(n, 9), false, "越界");
    assert.strictEqual(removeOwner(n, 0), true);
    assert.ok(!("owners" in n), "删空后整键移除（回退固定 faction）");
  });
});

describe("子工具自动开图层（隐藏层上放置＝幽灵编辑，切入即亮层）", () => {
  const snap = (): Record<string, boolean> => ({ ...layersSig.peek() });
  it("切入布景：隐藏的 decor 层自动打开", () => {
    const s0 = snap();
    layersSig.value = { ...s0, decor: false };
    editSubSig.value = "select";
    pickEditSub("decor");
    assert.strictEqual(editSubSig.peek(), "decor");
    assert.strictEqual(layersSig.peek().decor, true);
    layersSig.value = s0; editSubSig.value = "select";
  });
  it("标注要过 nodes 总门+notes 子门：两层都开", () => {
    const s0 = snap();
    layersSig.value = { ...s0, nodes: false, notes: false };
    pickEditSub("label");
    assert.strictEqual(layersSig.peek().nodes, true);
    assert.strictEqual(layersSig.peek().notes, true);
    layersSig.value = s0; editSubSig.value = "select";
  });
  it("退回选择态不动图层：刚藏起的层保持隐藏", () => {
    const s0 = snap();
    editSubSig.value = "decor";
    layersSig.value = { ...s0, decor: false };
    pickEditSub("decor");   // 再点当前＝退回 select
    assert.strictEqual(editSubSig.peek(), "select");
    assert.strictEqual(layersSig.peek().decor, false, "select 无映射＝不代开");
    layersSig.value = s0;
  });
  it("线型切换亮对应线层；全已开时原引用不动（防无谓重渲）", () => {
    const s0 = snap();
    layersSig.value = { ...s0, river: false };
    pickLinkType("river");
    assert.strictEqual(linkTypeSig.peek(), "river");
    assert.strictEqual(layersSig.peek().river, true);
    const ref = layersSig.peek();
    revealLayersFor("link");   // river 已开 → 无操作
    assert.strictEqual(layersSig.peek(), ref);
    layersSig.value = s0; linkTypeSig.value = "road";
  });
  /* 图层接线闭合（2026-07-29）：`wall` 曾只做了一半——LAYERS 与三个预设里都有，却漏进 IMPL_LAYERS，
     于是 layersSig 没有 wall 键 → 面板无此行关不掉、applyPreset 只遍历现有键故「地理」也关不掉、
     drawEdges 的 on("wall") 读到 undefined 恒为真＝永远画。下面两条断言各咬住其中一环。 */
  it("图层接线闭合：IMPL_LAYERS ⊆ LAYERS 且预设列出的层都可开关", () => {
    const ids = new Set(LAYERS.map(l => l.id));
    for (const id of IMPL_LAYERS) assert.ok(ids.has(id), `IMPL_LAYERS 的 ${id} 不在 LAYERS`);
    for (const [k, p] of Object.entries(PRESETS))
      for (const id of Object.keys(p))
        assert.ok(IMPL_LAYERS.includes(id), `预设「${k}」列了 ${id}，但它不在 IMPL_LAYERS＝applyPreset 关不掉它`);
  });
  it("applyPreset 真能关掉工事层（白名单外的预设）", () => {
    const s0 = snap();
    applyPreset("地理");
    assert.strictEqual(layersSig.peek().wall, false, "地理预设不含工事＝须关掉");
    applyPreset("战术");
    assert.strictEqual(layersSig.peek().wall, true);
    layersSig.value = s0;
  });
  it("底图样式缺省观感；切推演不动图层开关（等高线/经纬网仍由图层行说了算）", () => {
    const s0 = snap();
    assert.strictEqual(terrainStyleSig.peek(), "shaded");
    setTerrainStyle("flat");
    assert.strictEqual(terrainStyleSig.peek(), "flat");
    assert.deepStrictEqual(layersSig.peek(), s0);
    applyPreset("地理");
    assert.strictEqual(terrainStyleSig.peek(), "flat", "预设只管图层，不改底图样式");
    setTerrainStyle("shaded"); layersSig.value = s0;
  });
});

describe("高程笔的幅度上限", () => {
  it("累加到 ±DH_MAX_M 即停：再涂不改值、不记改动（不留空撤销步）", () => {
    const M = { worldModel: "sphere", terrain: "plain", gridN: 4, elevUnitM: 2000, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as never as import("../src/core/types.ts").Meta;
    const w = mkWorld({ meta: M });
    const grid = buildGridCells(M, [], 0);
    const cap = DH_MAX_M / 2000;
    assert.ok(paintHeightAt(w, grid, 101.5, 31.5, cap - 0.5, 1, null));
    assert.ok(paintHeightAt(w, grid, 101.5, 31.5, 1, 1, null), "越过上限的那一笔钳到上限");
    assert.strictEqual(w.heightOverrides![0].dh, cap);
    assert.strictEqual(paintHeightAt(w, grid, 101.5, 31.5, 1, 1, null), false, "已在上限：无改动");
    assert.ok(paintHeightAt(w, grid, 101.5, 31.5, -1, 1, null), "反向照常");
  });
});

describe("相位（战术分帧命名时刻）", () => {
  it("增删改名：同刻去重、按时刻排序、删空整键不落盘、空名回落", () => {
    const w = mkWorld();
    const p1 = addPhaseAt(w, 100.25)!;
    assert.strictEqual(p1.名称, "相位 1");
    assert.strictEqual(addPhaseAt(w, 100.25), null, "同刻不重复");
    addPhaseAt(w, 100.5); addPhaseAt(w, 100.125);
    assert.deepStrictEqual(w.meta.phases!.map(p => p.t), [100.125, 100.25, 100.5], "按时刻升序");
    assert.ok(renamePhase(w, 100.25, "  渡河列阵 "));
    assert.strictEqual(w.meta.phases![1].名称, "渡河列阵");
    renamePhase(w, 100.25, "  ");
    assert.strictEqual(w.meta.phases![1].名称, undefined, "空名回落＝删 名称 键");
    assert.strictEqual(removePhaseAt(w, 999), false, "无匹配一字不改");
    removePhaseAt(w, 100.125); removePhaseAt(w, 100.25); removePhaseAt(w, 100.5);
    assert.strictEqual("phases" in w.meta, false, "删空整键不落盘");
  });
  it("phasesOf 防御过滤+排序；phaseIndexAt 段语义；adjacentPhaseT 严格相邻", () => {
    const meta = { phases: [{ t: 3 }, null, { t: 1, 名称: "一" }, { t: "坏" }, { t: 2 }] } as never;
    const ph = phasesOf(meta);
    assert.deepStrictEqual(ph.map(p => p.t), [1, 2, 3], "滤坏项+升序（原数组不动）");
    assert.strictEqual(phaseIndexAt(ph, 0.5), -1, "早于首相位");
    assert.strictEqual(phaseIndexAt(ph, 2.5), 1, "段语义 [t, 下一)");
    assert.strictEqual(phaseIndexAt(ph, 3), 2, "恰在相位上＝该相位");
    assert.strictEqual(adjacentPhaseT(ph, 2, -1), 1, "站在相位上：上一＝严格更早");
    assert.strictEqual(adjacentPhaseT(ph, 2, 1), 3);
    assert.strictEqual(adjacentPhaseT(ph, 1, -1), null, "首相位无上一");
    assert.strictEqual(adjacentPhaseT(ph, 3, 1), null, "末相位无下一");
    assert.strictEqual(phasesOf(undefined).length, 0);
    assert.strictEqual(phasesOf({ phases: "垃圾" } as never).length, 0, "非数组防御");
  });
});

describe("整组成员集合 selMembers（批删／方向键微调／整组拖移的单一真源）", () => {
  it("框选：三种对象各就各位，缺席的可选键当空数组（旧档只有 ids）", () => {
    assert.deepStrictEqual(selMembers({ kind: "multi", ids: ["n1", "n2"], unitIds: ["u1"], decorIds: ["d1", "d2"] }),
      { nodeIds: ["n1", "n2"], unitIds: ["u1"], decorIds: ["d1", "d2"] });
    /* ⚠ 这一条锁的是曾经真漂移过的那处：微调那份漏读 decorIds，只圈印章时方向键成死键 */
    assert.deepStrictEqual(selMembers({ kind: "multi", ids: ["n1"] }),
      { nodeIds: ["n1"], unitIds: [], decorIds: [] });
  });
  it("单选按「一人成组」归位；edge/faction/空选一律三空数组", () => {
    assert.deepStrictEqual(selMembers({ kind: "node", id: "n1" }), { nodeIds: ["n1"], unitIds: [], decorIds: [] });
    assert.deepStrictEqual(selMembers({ kind: "unit", id: "u1" }), { nodeIds: [], unitIds: ["u1"], decorIds: [] });
    assert.deepStrictEqual(selMembers({ kind: "decor", id: "d1" }), { nodeIds: [], unitIds: [], decorIds: ["d1"] });
    const empty = { nodeIds: [], unitIds: [], decorIds: [] };
    assert.deepStrictEqual(selMembers({ kind: "edge", id: "e1" }), empty);
    assert.deepStrictEqual(selMembers({ kind: "faction", id: "f1" }), empty);
    assert.deepStrictEqual(selMembers(null), empty);
  });
});

describe("只读态（分享链接 / 导出的只读网页 / 演示投屏）", () => {
  /* UI 门（工具轨只出览测、卡片不给编辑与删除钮）是主路径，这里锁的是它背后的不变量：
     万一哪个门漏了，数据也不会被改坏——而不是静默改坏了却报「已保存」。 */
  const setup = (): World => {
    const w = mkWorld({ nodes: [{ id: "a", type: "city", lon: 1, lat: 2, 名称: "甲" }] });
    setWorldState(w);
    readOnlySig.value = false;
    toastSig.value = null;
    return w;
  };

  it("写入总入口一字不改：mutateWorld / mutateWorldLive / pushHistoryOnce 全部早退", () => {
    setup();
    mutateWorld(x => { x.nodes[0].lon = 99; });   // 先证明夹具本身是能改的
    assert.strictEqual(worldSig.value!.nodes[0].lon, 99);
    const before = worldSig.value, ver = editVerSig.value;
    readOnlySig.value = true;
    mutateWorld(x => { x.nodes[0].lon = 7; });
    mutateWorldLive(x => { x.nodes[0].lat = 7; });
    pushHistoryOnce();
    assert.strictEqual(worldSig.value, before, "世界引用都不该换（换了就会触发重画与自动保存）");
    assert.strictEqual(worldSig.value!.nodes[0].lon, 99);
    assert.strictEqual(editVerSig.value, ver, "editVer 不动＝不触发自动保存与寻路上下文重发");
    readOnlySig.value = false;
  });

  it("删除门面与撤销/重做同样拦得住", () => {
    setup();
    mutateWorld(x => { x.nodes[0].lon = 5; });
    readOnlySig.value = true;
    deleteNodeAt("a");
    assert.strictEqual(worldSig.value!.nodes.length, 1, "删除门面走 mutateWorld，闸在同一处");
    undoWorld();
    assert.strictEqual(worldSig.value!.nodes[0].lon, 5, "只读态撤不回上一步——撤销也是写");
    redoWorld();
    assert.strictEqual(worldSig.value!.nodes[0].lon, 5);
    readOnlySig.value = false;
  });

  it("拦下要给回执：静默不改是最难排查的那种失败", () => {
    setup();
    readOnlySig.value = true;
    mutateWorld(x => { x.nodes[0].lon = 7; });
    assert.match(toastSig.value?.text || "", /只读/);
    toastSig.value = null;
    mutateWorldLive(x => { x.nodes[0].lon = 8; });
    assert.strictEqual(toastSig.value, null, "逐帧调用的 live 分支有意静默——起手的 pushHistoryOnce 已经报过");
    readOnlySig.value = false;
  });

  it("工具轨：绘与军按不出来，览与测照常（与 ToolRail 只渲染两条同源）", () => {
    setup();
    readOnlySig.value = true;
    setRailTool("draw");
    assert.strictEqual(railToolOf(modeSig.value, editSubSig.value), "browse", "快捷键 3 也走这条门");
    setRailTool("units");
    assert.strictEqual(railToolOf(modeSig.value, editSubSig.value), "browse");
    setRailTool("measure");
    assert.strictEqual(railToolOf(modeSig.value, editSubSig.value), "measure", "分析工具在只读页照常可用");
    readOnlySig.value = false;
    setRailTool("browse");
  });
});

describe("动向列表的行内编辑按行下标定位（同刻两行：第二行填的值不能落到第一行）", () => {
  const mk = (): World => mkWorld({ units: [{ id: "u1", kind: "linf", track: [
    { t: 5, lon: 100, lat: 30, speed: 30 }, { t: 5, lon: 101, lat: 31, speed: 30 }, { t: 8, lon: 102, lat: 32 }] }] as never });
  it("存量 / 状态 / 朝向 / 坐标四个 setter 都改指定行，另一行原样", () => {
    const w = mk(), tr = w.units[0].track!;
    assert.strictEqual(setUnitWaypointNum(w, "u1", 1, "speed", "10"), true);
    assert.deepStrictEqual([tr[0].speed, tr[1].speed], [30, 10]);
    setUnitWaypointStatus(w, "u1", 1, "battle"); setUnitWaypointFacing(w, "u1", 1, "90");
    assert.deepStrictEqual([tr[0].st, tr[1].st, tr[0].facing, tr[1].facing], [undefined, "battle", undefined, 90]);
    assert.strictEqual(setUnitWaypointAt(w, "u1", 1, 101.5, 31.5), true);
    assert.deepStrictEqual([tr[0].lon, tr[1].lon, tr[1].lat, tr[1].t, tr[1].speed], [100, 101.5, 31.5, 5, 10], "整点展开：时刻与存量都保留");
    for (const bad of [-1, 3]) assert.strictEqual(setUnitWaypointNum(w, "u1", bad, "speed", "1"), false, "行外＝false");
  });
  it("飞行高度按航点落键：海拔 0 合法、负值与空删键；表单基线同规", () => {
    const w = mk(), tr = w.units[0].track!, u = w.units[0];
    setUnitWaypointNum(w, "u1", 2, "altM", "0"); assert.strictEqual(tr[2].altM, 0, "海拔 0 是声明");
    setUnitWaypointNum(w, "u1", 2, "altM", "-3"); assert.ok(!("altM" in tr[2]), "负值删键");
    setUnitWaypointNum(w, "u1", 2, "altM", "8000"); setUnitWaypointNum(w, "u1", 2, "altM", "");
    assert.ok(!("altM" in tr[2]), "空＝回到沿用");
    applyUnitForm(u, { 名称: "", faction: "", kind: "mftr", strength: "", speed: "", note: "", altM: "9000" });
    assert.strictEqual(u.altM, 9000);
    applyUnitForm(u, { 名称: "", faction: "", kind: "mftr", strength: "", speed: "", note: "" });
    assert.strictEqual(u.altM, 9000, "未渲染的行不传＝不动");
    applyUnitForm(u, { 名称: "", faction: "", kind: "mftr", strength: "", speed: "", note: "", altM: "" });
    assert.ok(!("altM" in u), "留空删键＝不判");
  });
  it("图上拖动仍按时刻走 setUnitWaypoint＝末一个同刻点（与绘制拾取同源）", () => {
    const w = mk(), tr = w.units[0].track!;
    setUnitWaypoint(w, "u1", 5, 105, 35);
    assert.deepStrictEqual([tr[0].lon, tr[1].lon], [100, 105]);
  });
});

/* 坏值照样保存、回执说清后果：判据与文案同存档校验一份（core/validate），这里锁「只报这次改出来的」与两头对得上 */
describe("表单提交：坏值照存、只报新问题", () => {
  const BAD_SPAN = (a: string | number, b: string | number) => `起讫倒置（起 ${a} ≥ 讫 ${b}），该项在任何时刻都不会出现`;
  const node = (o: Partial<WorldNode> = {}): WorldNode => ({ id: "n", 名称: "甲", lon: 100, lat: 40, type: "city", faction: null, ...o });
  const NF = { 名称: "", note: "", link: "", kv: "" };
  /** 同一次提交：改、弹回执；返回回执 */
  const save = (fn: (w: World) => void): string => {
    toastSig.value = null;
    mutateWorld(fn);
    showToast("已保存修改", { undo: true });
    const t = toastSig.peek()!;
    assert.strictEqual(!!t.err, t.text !== "已保存修改", "有问题就标红，没问题不标");
    assert.strictEqual(t.undo, true);
    return t.text;
  };
  const saveSpan = (since: string, until: string, note = "") => save(w => editObject(w, "node", w.nodes[0], n => applyNodeForm(n, { ...NF, note, since, until })));

  it("起讫填反：照样存下、回执标红说明后果，只报一次；改别的不再念，改回来就不报；每次提交一步撤销", () => {
    setWorldState(mkWorld({ nodes: [node()] }));
    assert.strictEqual(saveSpan("3100", "3000"), "已保存修改　" + BAD_SPAN(3100, 3000));
    assert.deepStrictEqual([worldSig.peek()!.nodes[0].since, worldSig.peek()!.nodes[0].until], [3100, 3000]);
    assert.strictEqual(saveSpan("3100", "3000", "改了说明"), "已保存修改", "没新问题就不念");
    assert.strictEqual(saveSpan("3100", "3050"), "已保存修改　" + BAD_SPAN(3100, 3050), "换了一种填反＝新问题");
    assert.strictEqual(saveSpan("3000", "3100"), "已保存修改");
    assert.strictEqual(saveSpan("3100", "3100"), "已保存修改　" + BAD_SPAN(3100, 3100), "起讫相同也算");
    for (let i = 0; i < 5; i++) { assert.strictEqual(canUndoSig.peek(), true); undoWorld(); }
    assert.deepStrictEqual([canUndoSig.peek(), "since" in worldSig.peek()!.nodes[0]], [false, false]);
  });
  it("旧档带来的问题不念：地点本身、它的归属沿革与作战线都算；删掉前面一段沿革，后面那段旧的也不重报", () => {
    const old = () => node({ type: "event", since: 9, until: 3, faction: "没有这个派系", ops: [{ kind: "attack", pts: [[1, 1], [2, 2]], since: 7, until: 7 }],
      owners: [{ faction: null, since: 1, until: 5 }, { faction: null, since: 8, until: 6 }] });
    setWorldState(mkWorld({ nodes: [old()] }));
    assert.strictEqual(save(w => editObject(w, "node", w.nodes[0], n => applyNodeForm(n, { ...NF, note: "x" }))), "已保存修改");
    assert.strictEqual(save(w => editObject(w, "node", w.nodes[0], n => { removeOwner(n, 0); })), "已保存修改");
    assert.strictEqual(save(w => editObject(w, "node", w.nodes[0], n => { addOwner(n, 6); updateOwner(n, 1, { until: "6" }); })), "已保存修改　" + BAD_SPAN(6, 6));
    assert.strictEqual(save(w => editObject(w, "node", w.nodes[0], n => { addOwner(n, 6); updateOwner(n, 2, { until: "6" }); })), "已保存修改　" + BAD_SPAN(6, 6), "文案相同的第二处也是新的");
  });
  it("派系、涂域层、连线：同一套；涂域层只报改的那一层", () => {
    setWorldState(mkWorld({ factions: [{ id: "f", 名称: "甲", color: "#112233", paint: [{ cells: [], since: 5, until: 2 }, { cells: [] }] }], nodes: [node(), node({ id: "m" })], edges: [{ from: "n", to: "m", type: "road" }] }));
    const FF = { 名称: "甲", color: "#112233", 阵营: "", note: "", link: "" };
    assert.strictEqual(save(w => editObject(w, "faction", w.factions[0], f => applyFactionForm(f, { ...FF, since: "9", until: "8" }))), "已保存修改　" + BAD_SPAN(9, 8));
    assert.strictEqual(save(w => editObject(w, "faction", w.factions[0], f => putSpan(f.paint![1], { since: "4", until: "4" }))), "已保存修改　" + BAD_SPAN(4, 4));
    assert.strictEqual(save(w => editObject(w, "edge", w.edges[0], e => saveEdgeForm(w, e, { 名称: "路", note: "", kv: "", since: "3", until: "1" }))), "已保存修改　" + BAD_SPAN(3, 1));
  });
  it("作战线：单格即存，先改起再改止中途报一次；一次选中仍是一步撤销", async () => {
    setWorldState(mkWorld({ ops: [{ id: "o", kind: "trail", pts: [[1, 1], [2, 2]], since: 3, until: 5 }] }));
    selectOp("o");
    toastSig.value = null;
    const set = (key: "since" | "until", v: number) => opEdit(x => editObject(worldSig.peek()!, "op", x, o => { o[key] = v; }));
    set("since", 8);
    await new Promise(r => setTimeout(r, 5));
    assert.deepStrictEqual([toastSig.peek()!.text, toastSig.peek()!.err], [BAD_SPAN(8, 5), true], "这一处没有自己的回执：单独弹");
    toastSig.value = null;
    set("until", 12);
    await new Promise(r => setTimeout(r, 5));
    assert.strictEqual(toastSig.peek(), null);
    clearOpSel(); undoWorld();
    assert.deepStrictEqual([worldSig.peek()!.ops![0].since, worldSig.peek()!.ops![0].until, canUndoSig.peek()], [3, 5, false]);
  });
  it("战术图：时刻按表单里的写法说；存的数比分钟还细的旧段，表单照原样存回去不算新问题", () => {
    const cal = { kind: "earth" as const }, spec = calOf(cal), a = parseYMD(spec, "1815-6-18 15:00")!, b = parseYMD(spec, "1815-6-18 14:20")!;
    setWorldState(mkWorld({ meta: { 名称: "战场", mapKind: "tactical", calendar: cal }, nodes: [node(), node({ id: "m", since: a + 1e-6, until: b })] }));
    assert.strictEqual(saveSpan(String(a), String(b)), "已保存修改　" + BAD_SPAN("1815-6-18 15:00", "1815-6-18 14:20"));
    assert.strictEqual(save(w => editObject(w, "node", w.nodes[1], n => putSpan(n, { since: String(a), until: String(b) }))), "已保存修改");
  });
  it("没开成的提交不留话：只读时一字不改、下一条回执里也没有它", () => {
    setWorldState(mkWorld({ nodes: [node()] }));
    readOnlySig.value = true;
    try { mutateWorld(w => editObject(w, "node", w.nodes[0], n => { n.since = 5; n.until = 1; })); } finally { readOnlySig.value = false; }
    showToast("下一条");
    assert.strictEqual(toastSig.peek()!.text, "下一条");
    assert.strictEqual("since" in worldSig.peek()!.nodes[0], false);
  });
  it("往返：各表单喂进坏值，存出去再校验只剩起讫那一条，规范化不改写表单写下的键", () => {
    const era = { on: true, since: 9, until: 4 };
    const n = node(), ev = node({ id: "ev", type: "event", evtype: "battle" }), lab = node({ id: "lab", type: "label" });
    const e: Edge = { id: "e", type: "river", pts: [[100, 40], [101, 41]], widthM: 50, ws: [40, 50], mz: [3, 3] };
    const f: Faction = { id: "f", 名称: "派", color: "#112233", paint: [{ cells: [] }] };
    applyNodeForm(n, { ...NF, kv: "人口：\n坏行", faction: "f", radiusKm: "-3", since: "9", until: "4", vision: "x", eyeM: "-1", radar: "0", radarM: "x", radarTgtM: "-9", certainty: "乱写",
      ranges: [{ 名称: "空", km: "", fire: "arc", arcDeg: "" }, { 名称: "炮", km: "5", fire: "arc", arcDeg: "120" }, { 名称: "负", km: "-2", fire: "direct", arcDeg: "x" }] });
    addOwner(n, NaN); updateOwner(n, 0, { faction: "", since: "9", until: "4" });
    applyNodeForm(ev, { ...NF, year: "没有", sides: " ", result: "" });
    applyNodeForm(lab, { ...NF, fs: "-4", pin: "", since: "x", until: "y" });
    applyEdgeForm(e, { 名称: " ", note: "", kv: "", since: "9", until: "4", widthM: "abc", meander: "-2", certainty: "乱写" });
    applyFactionForm(f, { 名称: "", color: "", 阵营: " ", since: "9", until: "4", note: "", link: "" });
    putSpan(f.paint![0], { since: "9", until: "4" });
    const w = mkWorld({ factions: [f], nodes: [n, ev, lab], edges: [e] });
    applyEra(addNode(w, "新", 100, 40), era);
    const out = JSON.parse(JSON.stringify(w)), v = validateWorld(out);
    assert.deepStrictEqual([v.fatal, v.warnings.map(x => x.path)], [[], ["factions[0]", "factions[0].paint[0]", "nodes[0].owners[0]", "nodes[0]", "nodes[3]", "edges[0]"]]);
    assert.ok(v.warnings.every(x => x.msg === BAD_SPAN(9, 4)));
    const back = normalizeWorld(JSON.parse(JSON.stringify(w)));
    for (const k of ["factions", "nodes", "edges"] as const) assert.deepStrictEqual(back[k], out[k], k);
  });
});
