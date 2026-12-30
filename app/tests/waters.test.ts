/* 一片水记一条（meta.waters）：海还是湖由谁定、改地貌之后跟不跟得住、切战术图带不带得过去。
   夹具同 surface.test：8×8 格、1°/格的平原图，按需涂几格水 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { buildSurface, type Surface } from "../src/core/elev.ts";
import { kmPerDeg } from "../src/core/geo.ts";
import { bodyCores, guessedSeaCells, namedWaters, waterAt, waterKm2, waterMask, waterTopo, type Waters } from "../src/core/waters.ts";
import { createTacticalWorld } from "../src/core/tactical.ts";
import { snapField } from "../src/core/snap.ts";
import { blankWorld, normalizeWorld } from "../src/core/world.ts";
import { validateWorld } from "../src/core/validate.ts";
import { paintTerrainPath, setWater } from "../src/app/editops.ts";
import { terrMetaKey } from "../src/app/history.ts";
import { landing, searchAll } from "../src/ui/search.ts";
import type { Meta, World, WorldNode } from "../src/core/types.ts";

const M: Meta = { worldModel: "sphere", terrain: "plain", gridN: 8, bbox: { lonMin: 100, lonMax: 108, latMin: 30, latMax: 38 } }, PLAIN = Math.fround(0.16);
const world = (cells: [number, number][], waters?: Meta["waters"]): World =>
  ({ meta: { ...M, ...(waters ? { waters } : {}) }, factions: [], nodes: [], edges: [], decor: [], units: [], terrainOverrides: cells.map(([c, r]) => ({ lon: 100.5 + c, lat: 30.5 + r, t: "water" })) });
const at = (c: number, r: number): { lon: number; lat: number } => ({ lon: 100.5 + c, lat: 30.5 + r });
function look(w: World): Waters & { s: Surface; ws(c: number, r: number): number } {
  const g: Grid = buildGridCells(w.meta, w.terrainOverrides, 0, undefined, snapField(w.terrainSnap, gridGeom(w.meta))), s = buildSurface(w.meta, w.heightOverrides, g, 0);
  return { grid: g, bodies: s.bodies, wsurf: s.wsurf, s, ws: (c, r) => s.wsurf[r * g.cols + c] };
}
const EDGE: [number, number][] = [[0, 3], [1, 3]], POND: [number, number][] = [[4, 5], [5, 5]];

describe("海还是湖由谁定", () => {
  it("没指定：碰图廓的推成海、图廓里的是湖；指定了就听图上的，只管那一片", () => {
    const w = world([...EDGE, ...POND]), a = look(w);
    assert.deepStrictEqual([a.ws(0, 3), a.ws(4, 5)], [0, PLAIN]);
    w.meta.waters = [{ ...at(1, 3), kind: "lake" }];
    const b = look(w);
    assert.deepStrictEqual([b.ws(0, 3), b.ws(4, 5)], [PLAIN, PLAIN]);
    w.meta.waters = [{ ...at(5, 5), kind: "sea" }];
    const c = look(w);
    assert.deepStrictEqual([c.ws(0, 3), c.ws(4, 5)], [0, 0]);
  });
  it("只起了名、落在陆上、或在图幅外的记录都不动水面", () => {
    const a = look(world([...EDGE, ...POND])).wsurf;
    for (const q of [{ ...at(1, 3), 名称: "东湖" }, { ...at(3, 0), kind: "lake" as const }, { lon: 90, lat: 30, kind: "lake" as const }])
      assert.deepStrictEqual(look(world([...EDGE, ...POND], [q])).wsurf, a);
  });
  it("两片都指定过的水连通了算海，隔开又各归各的；次序无关", () => {
    for (const flip of [false, true]) {
      const marks = [{ ...at(0, 3), kind: "sea" as const }, { ...at(5, 3), kind: "lake" as const }], w = world([[0, 3], [1, 3], [2, 3], [3, 3], [4, 3], [5, 3]], flip ? marks.reverse() : marks);
      assert.deepStrictEqual([look(w).ws(0, 3), look(w).ws(5, 3)], [0, 0]);
      w.terrainOverrides = w.terrainOverrides.filter(o => o.lon !== 102.5);
      assert.deepStrictEqual([look(w).ws(0, 3), look(w).ws(5, 3)], [0, PLAIN]);
    }
  });
  it("指定海湖的记录换了水面，所以进地形键；改名不进", () => {
    const k = terrMetaKey(world(POND).meta);
    assert.notStrictEqual(terrMetaKey(world(POND, [{ ...at(4, 5), kind: "sea" }]).meta), k);
    assert.strictEqual(terrMetaKey(world(POND, [{ ...at(4, 5), 名称: "东湖" }]).meta), k);
  });
  it("设置里的提示只数推出来的那几格", () => {
    assert.strictEqual(guessedSeaCells(look(world([...EDGE, ...POND]))), 1);
    assert.strictEqual(guessedSeaCells(look(world(EDGE, [{ ...at(0, 3), kind: "sea" }]))), 0);
    assert.strictEqual(guessedSeaCells(look(world([[0, 0], [7, 7], [0, 7], [7, 0]]))), 4, "四个角各数一次");
  });
});

describe("点一片水、改它", () => {
  it("同一片里点哪儿都是同一处：最靠里的那格；陆上与图幅外＝null", () => {
    const sq: [number, number][] = [];
    for (let r = 2; r < 5; r++) for (let c = 2; c < 5; c++) sq.push([c, r]);
    const w = world(sq), L = look(w), p = waterAt(w.meta, L, 102.1, 32.1)!, q = waterAt(w.meta, L, 104.9, 34.9)!;
    assert.deepStrictEqual(p, q);
    assert.deepStrictEqual([p.lon, p.lat, p.sea, p.by], [103.5, 33.5, false, 0]);
    assert.ok(Math.abs(waterKm2(w.meta, L, p.b) / (9 * kmPerDeg(w.meta) ** 2 * Math.cos(33.5 * Math.PI / 180)) - 1) < 0.01);
    assert.strictEqual(waterAt(w.meta, L, 107, 37), null);
    assert.strictEqual(waterAt(w.meta, L, 99, 33), null);
    const tp = waterTopo(waterMask(L.grid), 8, 8);
    assert.deepStrictEqual([...bodyCores(tp).n], [9]);
  });
  it("指定、起名各记在同一条上；撤掉指定、清掉名字，键就没了；没改＝false", () => {
    const w = world(EDGE), hit = () => waterAt(w.meta, look(w), 100.5, 33.5)!;
    assert.ok(setWater(w, hit(), { kind: "lake" }));
    assert.ok(setWater(w, hit(), { name: "东湖" }));
    assert.deepStrictEqual(w.meta.waters, [{ ...at(0, 3), kind: "lake", 名称: "东湖" }]);
    assert.strictEqual(setWater(w, hit(), { name: "东湖" }), false);
    assert.ok(setWater(w, hit(), { kind: "auto" }));
    assert.deepStrictEqual([hit().sea, hit().by, hit().name], [true, 0, "东湖"]);
    assert.ok(setWater(w, hit(), { name: "" }));
    assert.ok(!("waters" in w.meta));
    assert.strictEqual(setWater(w, hit(), { kind: "auto" }), false);
    assert.ok(!("waters" in w.meta));
  });
  it("一片里有几条记录时改指定要看得出变化", () => {
    const w = world(EDGE, [{ ...at(0, 3), kind: "sea" }, { ...at(1, 3), kind: "lake", 名称: "东湖" }]);
    assert.ok(waterAt(w.meta, look(w), 100.5, 33.5)!.sea);
    assert.ok(setWater(w, waterAt(w.meta, look(w), 100.5, 33.5)!, { kind: "lake" }));
    assert.deepStrictEqual([look(w).ws(0, 3), waterAt(w.meta, look(w), 100.5, 33.5)!.name], [PLAIN, "东湖"]);
  });
  it("有名字的写在图上、搜得到，跳过去选中它", () => {
    const w = world([...EDGE, ...POND], [{ ...at(5, 5), 名称: "云梦泽" }, { ...at(3, 0), 名称: "干涸了" }]), L = look(w);
    assert.deepStrictEqual(namedWaters(w.meta, L).map(q => [q.name, q.n]), [["云梦泽", 2]]);
    const [h] = searchAll(w, "云梦", L);
    assert.deepStrictEqual([h.kind, h.label, h.sub], ["water", "云梦泽", "湖"]);
    assert.strictEqual(landing(w, h, 0).sel.kind, "water");
    assert.strictEqual(searchAll(w, "干涸", L).length, 0);
  });
});

describe("改地貌之后，记录跟着那片水", () => {
  it("在记着的那一点涂岛、擦水：挪到剩下的水里最近的一格；整片涂没了就留在原地，涂回来还认得", () => {
    for (const erase of [false, true]) {
      const w = world([[3, 3], [4, 3], [5, 3]], [{ ...at(3, 3), kind: "sea", 名称: "东湖" }]), g = look(w).grid;
      paintTerrainPath(w, g, 0, [[103.5, 33.5]], "plain", 1, erase, null, "lf");
      assert.deepStrictEqual(w.meta.waters, [{ ...at(4, 3), kind: "sea", 名称: "东湖" }], erase ? "擦" : "涂");
      assert.strictEqual(look(w).ws(5, 3), 0);
      for (const c of [4, 5]) paintTerrainPath(w, look(w).grid, 0, [[100.5 + c, 33.5]], "plain", 1, false, null, "lf");
      assert.deepStrictEqual([w.meta.waters!.length, w.meta.waters![0].名称], [1, "东湖"]);
      paintTerrainPath(w, look(w).grid, 0, [[w.meta.waters![0].lon, 33.5]], "water", 1, false, null, "lf");
      assert.strictEqual(namedWaters(w.meta, look(w))[0].name, "东湖");
    }
  });
  it("一笔之内网格还没重建（重建有节流），照样落在真有水的格上", () => {
    const w = world([[3, 3], [4, 3], [5, 3], [6, 3]], [{ ...at(3, 3), kind: "sea" }]), g = look(w).grid;
    for (const c of [3, 4, 5]) paintTerrainPath(w, g, 0, [[100.5 + c, 33.5]], "plain", 1, false, null, "lf");
    assert.deepStrictEqual(w.meta.waters, [{ ...at(6, 3), kind: "sea" }]);
  });
});

describe("存档里的坏记录", () => {
  it("没有落点的剔除、不认得的海湖当没写、名字转成文本，校验都说一声；不是数组＝整键丢弃", () => {
    const w = world(POND) as unknown as { meta: Record<string, unknown> };
    w.meta.waters = [{ lon: 104.5, lat: 35.5, kind: "pond", 名称: 7 }, { lon: 1 }, null, { lon: null, lat: 3 }];
    const warn = validateWorld(structuredClone(w)).warnings.filter(x => x.path.startsWith("meta.waters"));
    assert.deepStrictEqual(warn.map(x => x.path), ["meta.waters[0].名称", "meta.waters[0].kind", "meta.waters[1]", "meta.waters[2]", "meta.waters[3]"]);
    assert.deepStrictEqual(normalizeWorld(structuredClone(w)).meta.waters, [{ lon: 104.5, lat: 35.5, 名称: "7" }]);
    w.meta.waters = "x";
    assert.ok(!("waters" in normalizeWorld(structuredClone(w)).meta));
  });
});

describe("从战略图切战术图：每片水是海是湖、叫什么都带过去", () => {
  /** 平原，西边一片海（0..1°），正中一个湖（2.4..3.6°） */
  const w = blankWorld({ 名称: "母", worldModel: "flat", kmPerDeg: 111.32, terrain: "plain", bbox: { lonMin: 0, lonMax: 6, latMin: 0, latMax: 6 } }, ""), g = gridGeom(w.meta);
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
    const lon = (c + 0.5) * g.step, lat = (r + 0.5) * g.step;
    if (lon < 1 || (Math.abs(lon - 1.7) < 0.3 && Math.abs(lat - 3) < 0.6)) w.terrainOverrides.push({ lon, lat, t: "water", step: +g.step.toFixed(7) });
  }
  w.meta.waters = [{ lon: 0.5, lat: 3, 名称: "西海" }, { lon: 1.7, lat: 3, 名称: "东湖" }];
  const cut = (lon: number, lat: number): World => createTacticalWorld(w, { id: "e", type: "event", 名称: "役", lon, lat, year: 0 } as WorldNode, 60);
  const read = (k: World): [string, boolean, number][] => { const L = look(k); return namedWaters(k.meta, L).map((q): [string, boolean, number] => [q.name, !!L.bodies.sea[q.b], Math.round(waterAt(k.meta, L, q.lon, q.lat)!.level * 2000)]).sort(); };
  it("一框里又有海又有被图框切开的湖：海是 0，湖留在母图的高度", () => {
    const k = cut(1.2, 2.5);
    assert.deepStrictEqual(read(k), [["东湖", false, 320], ["西海", true, 0]]);
    assert.strictEqual(k.meta.outside, undefined);
  });
  it("母图上指定成湖的海，切过去还是湖", () => {
    const was = w.meta.waters;
    w.meta.waters = [{ lon: 0.5, lat: 3, kind: "lake" }];
    const k = cut(1.2, 5.2), L = look(k);
    assert.strictEqual(Math.round(L.wsurf[bodyCores(waterTopo(waterMask(L.grid), L.grid.cols, L.grid.rows)).at[0]] * 2000), 320);
    w.meta.waters = was;
  });
});
