/* 派系的宗主（factions[].owners，分时段）：归到最上面是谁、图上填谁的颜色、谁算敌方，以及存档里带着它走的几条路。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { headsAt, strategicExtent, LORD_DEPTH } from "../src/core/time.ts";
import { validateWorld, objectIssues } from "../src/core/validate.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { createTacticalWorld } from "../src/core/tactical.ts";
import { drawFactions, realmFills } from "../src/render/factions.ts";
import { legendItems, legendRows } from "../src/render/legend.ts";
import { sightReqs, visObservers } from "../src/shell/viewshed.ts";
import { addOwner, removeFaction, removeOwner, updateOwner } from "../src/app/editops.ts";
import type { Faction, Meta, Unit, World, WorldNode } from "../src/core/types.ts";

const F = (id: string, owners?: Faction["owners"], o: Partial<Faction> = {}): Faction => ({ id, 名称: id, ...(owners && { owners }), ...o });
const heads = (fs: Faction[], T = 0): Record<string, string> => Object.fromEntries(headsAt(fs, T));
const META: Meta = { worldModel: "flat", kmPerDeg: 111, bbox: { lonMin: 95, lonMax: 105, latMin: 25, latMax: 35 } };
const world = (factions: Faction[], o: Partial<World> = {}): World => ({ meta: META, factions, nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], ...o });

describe("归到最上面是谁", () => {
  it("没有宗主＝自己；一层一层往上找到头", () => {
    assert.deepEqual(heads([F("a"), F("b", [{ faction: "a" }]), F("c", [{ faction: "b" }])]), { a: "a", b: "a", c: "a" });
  });
  it("分时段：止不含，段外与写着独立的那段是自己", () => {
    const fs = [F("a"), F("z"), F("b", [{ faction: "a", since: 10, until: 20 }, { faction: null, since: 20, until: 30 }, { faction: "z", since: 30 }])];
    assert.deepEqual([5, 10, 19, 20, 30].map(T => heads(fs, T).b), ["b", "a", "a", "b", "z"]);
  });
  it("那一刻还没有、已经亡了、或根本不存在的宗主不算", () => {
    const fs = [F("a", undefined, { since: 10, until: 20 }), F("b", [{ faction: "a" }]), F("c", [{ faction: "没有" }])];
    assert.deepEqual([5, 15, 20].map(T => heads(fs, T).b), ["b", "a", "b"]);
    assert.equal(heads(fs).c, "c");
  });
  it("绕成一圈的各自独立，挂在圈外的也是；层数太深的当独立，不会走不完", () => {
    assert.deepEqual(heads([F("a", [{ faction: "b" }]), F("b", [{ faction: "a" }]), F("c", [{ faction: "a" }]), F("d", [{ faction: "d" }])]), { a: "a", b: "b", c: "c", d: "d" });
    const chain = Array.from({ length: LORD_DEPTH + 3 }, (_, i) => F("f" + i, i ? [{ faction: "f" + (i - 1) }] : undefined)), h = heads(chain);
    assert.equal(h["f" + LORD_DEPTH], "f0"); assert.equal(h["f" + (LORD_DEPTH + 1)], "f" + (LORD_DEPTH + 1));
  });
});

describe("图上与图例", () => {
  const city = (id: string, faction: string, lon: number): WorldNode => ({ id, type: "city", lon, lat: 30, faction });
  const w = world([F("宗", undefined, { color: "#cc0000" }), F("附", [{ faction: "宗", since: 10 }], { color: "#0000cc" })], { nodes: [city("n1", "附", 100)] });
  /** 画疆域时用过的填色与描边色 */
  const inks = (T: number): { fill: string[]; stroke: string[] } => {
    const out = { fill: [] as string[], stroke: [] as string[] }, st: Record<string, string> = {};
    const ctx = new Proxy({}, { get: (_t, k) => () => { if (k === "fill") out.fill.push(st.fillStyle); if (k === "stroke") out.stroke.push(st.strokeStyle); }, set: (_t, k, v) => { st[k as string] = v; return true; } });
    drawFactions(ctx as CanvasRenderingContext2D, { lon0: 100, lat0: 30, degPerPx: 0.01, w: 800, h: 600, flat: true, lonShift: 0 }, META, w, T);
    return out;
  };
  it("附庸的疆域填宗主的颜色、边界照旧是自己的；称臣之前两样都是自己的", () => {
    const [before, after] = [inks(5), inks(15)];
    assert.match(before.fill[0], /0, ?0, ?204/); assert.match(after.fill[0], /204, ?0, ?0/);
    assert.match(before.stroke[0], /0, ?0, ?204/); assert.match(after.stroke[0], /0, ?0, ?204/);
    assert.deepEqual([...realmFills(w, 15).values()], ["#cc0000", "#cc0000"]);
  });
  it("图例：附庸写明宗主是谁，宗主自己图上没有东西也列出来", () => {
    const names = (T: number): string[] => legendRows(legendItems(w, T, {}, META), true).filter(r => r.id.startsWith("f:")).map(r => r.label);
    assert.deepEqual(names(5), ["附"]);
    assert.deepEqual(names(15), ["宗", "附（附庸：宗）"]);
  });
});

describe("谁算敌方", () => {
  it("同一个宗主下的互不算他派；脱离之后就算", () => {
    const u = (id: string, faction: string, o: Partial<Unit>): Unit => ({ id, 名称: id, kind: "mfight", faction, track: [{ t: 0, lon: 100, lat: 30 }], ...o } as Unit);
    const tac: Meta = { ...META, mapKind: "tactical", period: "modern" }, L = { vision: true, ranges: false, radar: false };
    const w = { ...world([F("宗"), F("甲", [{ faction: "宗", until: 10 }]), F("乙", [{ faction: "宗" }])], { units: [u("eye", "甲", { kind: "minf", vision: 20 }), u("air", "乙", { arm: "air", altM: 3000 })] }), meta: tac };
    const n = (T: number): number => sightReqs(w, T, visObservers(w, T, L, tac)).length;
    assert.equal(n(5), 0); assert.ok(n(15) > 0);
  });
});

describe("存档", () => {
  it("校验：引用不到的、绕成一圈的说出来，时段错开就不算绕；宗主排在后面不误报；照样开得了", () => {
    const say = (fs: unknown[]): string[] => { const r = validateWorld({ meta: META, nodes: [], factions: fs }); assert.ok(r.ok); return r.warnings.filter(x => x.path.includes("owners")).map(x => `${x.path}|${x.msg}`); };
    assert.deepEqual(say([F("b", [{ faction: "a" }]), F("a")]), []);
    assert.deepEqual(say([F("b", [{ faction: "x" }])]), ["factions[0].owners[0].faction|引用了不存在的派系「x」"]);
    assert.equal(say([F("a", [{ faction: "b", since: 100 }]), F("b", [{ faction: "a", since: 50 }])]).length, 2);
    assert.deepEqual(say([F("a", [{ faction: "b", until: 50 }]), F("b", [{ faction: "a", since: 50 }])]), []);
    assert.equal(say([{ id: "a", owners: 7 }, { id: "b", owners: [null] }]).length, 2);
  });
  it("校验不会被坏档拖住：全绕成圈的，与几十个派系都指向一个有两万段空宗主的", () => {
    const n = 300, ring = Array.from({ length: n }, (_, i) => F("f" + i, Array.from({ length: n }, (_, j) => ({ faction: "f" + ((i + j + 1) % n) }))));
    /* 空段也要算进步数：数它的 faction 被读了几次 */
    let read = 0;
    const blank = { get faction() { read++; return null; } }, big = F("big", Array(20000).fill(blank));
    const fan = [big, ...Array.from({ length: 40 }, (_, i) => F("g" + i, Array.from({ length: 50 }, () => ({ faction: "big" }))))];
    const t = performance.now();
    for (const fs of [ring, fan]) { validateWorld({ meta: META, nodes: [], factions: fs }); headsAt(fs, 0); }
    assert.ok(performance.now() - t < 2000);
    assert.ok(read < 41 * 1000 * 2 + 20000 * 4, `空段读了 ${read} 次`);
  });
  it("界面提交：改哪一头绕成圈都当场说", () => {
    const w = world([F("a", [{ faction: "b", since: 100 }]), F("b", [{ faction: "a", since: 50 }])]);
    for (const f of w.factions) assert.equal(objectIssues(w, "faction", f, String).filter(m => m.includes("绕了一圈")).length, 1, f.id);
  });
  it("打开时剔掉坏成员；时间轴的范围算上它的起止", () => {
    const w = normalizeWorld({ meta: META, nodes: [], factions: [{ id: "a", owners: "坏" }, { id: "b", owners: [null, { faction: "a", since: 700 }] }] });
    assert.ok(!("owners" in w.factions[0])); assert.deepEqual(w.factions[1].owners, [{ faction: "a", since: 700 }]);
    assert.equal(strategicExtent(w)!.lo, 700);
  });
  it("切战术图：当年的宗主带过去，不带起止；当年独立的不带", () => {
    const ev = { id: "e", type: "event", evtype: "battle", 名称: "役", lon: 100, lat: 30, year: 15 } as WorldNode;
    const src = world([F("a"), F("b", [{ faction: "a", since: 10 }]), F("c", [{ faction: "a", until: 10 }])], { nodes: [ev] });
    src.meta = { ...META, terrain: "plain" };
    const t = createTacticalWorld(src, ev, 40, { yearNow: 15 });
    assert.deepEqual(t.factions.map(f => f.owners), [undefined, [{ faction: "a" }], undefined]);
  });
  it("删派系：它的附庸在那几段变独立，段留着；增删改与地点的归属沿革是同一套", () => {
    const w = world([F("a"), F("b", [{ faction: "a", since: 1 }, { faction: "c", since: 5 }]), F("c")]);
    removeFaction(w, "a");
    assert.deepEqual(w.factions[0].owners, [{ faction: null, since: 1 }, { faction: "c", since: 5 }]);
    const f = F("d"); addOwner(f, 300); updateOwner(f, 0, { faction: "c", until: "400" });
    assert.deepEqual(f.owners, [{ faction: "c", since: 300, until: 400 }]);
    removeOwner(f, 0); assert.ok(!("owners" in f));
  });
});
