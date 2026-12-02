/* 战术图的经度压缩（meta.lonRef）：读数与键入走真实经度，图上仍是压过的平面坐标 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { geoLon, lonRefOf, mapLon } from "../src/core/geo.ts";
import { demBlankWorld, demGrid } from "../src/core/demimport.ts";
import { createTacticalWorld } from "../src/core/tactical.ts";
import { convertGeoJSON, GEO_CAPS, scanGeoJSON, type GeoMapping } from "../src/core/geojson.ts";
import { mapFrame } from "../src/core/frame.ts";
import { validateWorld } from "../src/core/validate.ts";
import { addUnit, moveNode, placeLL, setUnitWaypointAt, shownLon } from "../src/app/editops.ts";
import type { Meta, World, WorldNode } from "../src/core/types.ts";

const EXT = { lonMin: 4.2, lonMax: 4.62, latMin: 50.55, latMax: 50.81 };
const imported = (): World => demBlankWorld(EXT, "tactical", "试", "2026-12-01");

describe("经度压缩 lonRef", () => {
  it("换算互逆；坏值一律当没压过", () => {
    const m: Meta = { lonRef: { lon: 4.41, k: 0.6338 } };
    for (const x of [4.2, 4.41, 4.6377, -3]) assert.ok(Math.abs(geoLon(m, mapLon(m, x)) - x) < 1e-12);
    assert.ok(Math.abs(mapLon(m, 4.51) - (4.41 + 0.1 * 0.6338)) < 1e-12);
    for (const r of [{ lon: 4, k: 0 }, { lon: 4, k: 1.2 }, { lon: NaN, k: 0.5 }, { lon: 400, k: 0.5 }, { lon: "4", k: 0.5 }, "x"]) {
      const bad = { lonRef: r } as unknown as Meta;
      assert.strictEqual(lonRefOf(bad), null, JSON.stringify(r));
      assert.strictEqual(geoLon(bad, 4.5), 4.5);
    }
    assert.strictEqual(geoLon({}, 4.5), 4.5);
  });

  it("导入高程建的战术图盖章，聚合网格按它把图幅换回真实范围；战略图不盖", () => {
    const w = imported(), r = lonRefOf(w.meta)!, b = w.meta.bbox!;
    assert.ok(r && Math.abs(r.k - Math.cos((b.latMin + b.latMax) / 2 * Math.PI / 180)) < 1e-15);
    const d = demGrid(w, 0.001);
    assert.strictEqual(d.clon, r.lon);
    assert.strictEqual(d.cos, r.k);
    assert.ok(Math.abs(d.real.lonMin - geoLon(w.meta, b.lonMin)) < 1e-12 && Math.abs(d.real.lonMax - geoLon(w.meta, b.lonMax)) < 1e-12);
    assert.ok(d.real.lonMin >= EXT.lonMin - 1e-9 && d.real.lonMax <= EXT.lonMax + 1e-9, "方图落在数据范围里");
    assert.strictEqual(demBlankWorld(EXT, "strategic", "试", "2026-12-01").meta.lonRef, undefined);
    assert.deepStrictEqual(validateWorld(w).warnings.filter(i => i.path === "meta.lonRef"), []);
  });

  it("键入四位小数的真实经度，落点后读回来还是那个数（地点与航点）", () => {
    const w = imported(), { real } = demGrid(w, 0.001);
    w.nodes.push({ id: "n", type: "town", lon: 0, lat: 50.68 } as WorldNode);
    const u = addUnit(w, "u", 4.41, 50.68, 0);
    let n = 0;
    for (let x = Math.ceil(real.lonMin * 1e4); x <= real.lonMax * 1e4; x += 37, n++) {
      const typed = x / 1e4;
      moveNode(w, "n", mapLon(w.meta, typed), 50.68);
      assert.strictEqual(shownLon(w.meta, w.nodes[0].lon), typed);
      setUnitWaypointAt(w, u.id, 0, mapLon(w.meta, typed), 50.68);
      assert.strictEqual(shownLon(w.meta, u.track![0].lon), typed);
    }
    assert.ok(n > 50);
    const [lon] = placeLL({ bbox: EXT }, 4.41234567, 50.6);
    assert.strictEqual(lon, 4.4123, "没压过的图照旧四位");
  });

  it("从球面母图生成的战术图按战场中心压；平面母图不压；从战术图再生成沿用母图的", () => {
    const src: World = {
      meta: { 名称: "母", worldModel: "sphere", planetRadiusKm: 6371, terrain: "plain", calendar: { months: 12, dpm: 30 } },
      factions: [], edges: [], decor: [], terrainOverrides: [], units: [],
      nodes: [{ id: "a", type: "town", lon: 112.2, lat: 34.5 } as WorldNode]
    };
    const ev = { id: "e", 名称: "役", type: "event", lon: 112, lat: 34.5, year: 3 } as WorldNode;
    const w = createTacticalWorld(src, ev, 60, {});
    assert.deepStrictEqual(w.meta.lonRef, { lon: 112, k: Math.cos(34.5 * Math.PI / 180) });
    const a = w.nodes.find(x => x.id === "a")!;
    assert.ok(Math.abs(geoLon(w.meta, a.lon) - 112.2) < 1e-4 / w.meta.lonRef!.k, "带进来的地点读回母图经度");
    const flat = createTacticalWorld({ ...src, meta: { ...src.meta, worldModel: "flat", kmPerDeg: 111 } }, ev, 60, {});
    assert.strictEqual(flat.meta.lonRef, undefined);
    const ev2 = { id: "e2", 名称: "役2", type: "event", lon: a.lon, lat: 34.5, year: 3 } as WorldNode;
    assert.deepStrictEqual(createTacticalWorld(w, ev2, 20, {}).meta.lonRef, w.meta.lonRef);
  });

  it("GeoJSON 并入压过的战术图：真实经度先换到图上再判图幅", () => {
    const meta: Meta = { bbox: { lonMin: 4.25, lonMax: 4.55, latMin: 50.6, latMax: 50.76 }, lonRef: { lon: 4.4, k: 0.6338 } };
    const scan = scanGeoJSON({ type: "FeatureCollection", features: [
      { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [4.6, 50.7] } },
      { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[4.3, 50.65], [4.62, 50.7]] } }
    ] }, GEO_CAPS);
    const mapping: GeoMapping = { name: "", type: "", typeDefault: "town", since: "", until: "", group: "",
      lineType: "river", outlineType: "wall", polyAs: "paint", simplify: false };
    const r = convertGeoJSON(scan, mapping, { meta, frame: mapFrame(meta), pd: 0.01, palette: ["#111111"],
      existingIds: new Set(), factionByName: new Map(), caps: GEO_CAPS });
    assert.strictEqual(r.nodes.length, 1, "真实经度 4.6 在图幅外，压到图上在图幅里");
    assert.strictEqual(r.nodes[0].lon, mapLon(meta, 4.6));
    assert.deepStrictEqual(r.edges[0].pts!.map(p => p[0]), [mapLon(meta, 4.3), mapLon(meta, 4.62)]);
  });

  it("存档校验对坏的 lonRef 出警告", () => {
    const v = validateWorld({ meta: { lonRef: { lon: 4, k: 0 } }, nodes: [] });
    assert.strictEqual(v.ok, true);
    assert.ok(v.warnings.some(i => i.path === "meta.lonRef"));
    assert.deepStrictEqual(validateWorld({ meta: { lonRef: { lon: 4, k: 0.6 } }, nodes: [] }).warnings, []);
  });
});
