/* 量级闸：存档里的坐标与公里量大得离谱时，打开钳到边上、画得完；新建面板建得出来的图一张也不碰 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells } from "../src/core/grid.ts";
import { frameFitView } from "../src/core/frame.ts";
import { minDppFor } from "../src/core/projection.ts";
import { LAYERS, OP_W } from "../src/core/constants.ts";
import { validateWorld } from "../src/core/validate.ts";
import { blankWorld, COORD_ABS, KM_ABS, normalizeWorld, RIVER_W_MAX, WORLD_KM_PER_DEG, WORLD_RADIUS_KM } from "../src/core/world.ts";
import { blankTacticalWorld, TAC_DIA_KM } from "../src/core/tactical.ts";
import { phasesOf, spanOk, TIME_MAX, timeOver, whenOver, yearRangeOf } from "../src/core/time.ts";
import { calOf, parseWhenForm, parseYMD, tacT, yearSpanT } from "../src/core/calendar.ts";
import { pickCalendarCfg } from "../src/data/calstore.ts";
import { parseWhenInput } from "../src/app/state.ts";
import { drawEdges, drawOp } from "../src/render/edges.ts";
import { drawOverlay } from "../src/render/overlay.ts";
import { riverSD, riverSet } from "../src/render/rivers.ts";
import type { Edge, Op, World } from "../src/core/types.ts";

const J = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const raw = (far: number | string, km: number) => ({
  meta: { mapKind: "tactical", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", gridN: 60, bbox: { lonMin: 100, lonMax: 100.2, latMin: 30, latMax: 30.2 } },
  nodes: [{ id: "a", 名称: "甲", type: "city", lon: far, lat: 30.1, radiusKm: km, vision: km, ranges: [{ km }] }, { id: "b", 名称: "乙", type: "label", lon: 100.1, lat: far },
    { id: "e", type: "event", year: 1, lon: 100.1, lat: 30.1, ops: [{ kind: "attack", pts: [[100, 30], [far, 30.1]] }] }],
  edges: [{ type: "wall", pts: [[100, 30.05], [far, far]] }, { type: "river", widthM: 400, pts: [[100, 30.1], [100.1, far]] }, { type: "road", from: "a", to: "b" }],
  units: [{ id: "u", 名称: "部", kind: "linf", range: km, frontKm: km, ranges: [{ km }], track: [{ t: 1, lon: 100.1, lat: 30.1, frontKm: km, vision: km }, { t: 2, lon: far, lat: far }] }],
  ops: [{ kind: "defense", pts: [[100, 30], [far, 30.1]] }, { kind: "supply", label: "粮", pts: [[far, 30], [100.1, 30.1]] }]
});

describe("坐标与公里量的量级闸", () => {
  it("超出的钳到边上，数字串与无穷大同判；钳过再读一遍不变", () => {
    for (const far of [1e20, "1e20", 1e7]) {
      const w = normalizeWorld(raw(far, 1e300)), u = w.units[0];
      assert.deepEqual([w.nodes[0].lon, w.nodes[0].lat, w.nodes[1].lat], [COORD_ABS, 30.1, COORD_ABS]);
      assert.deepEqual([w.nodes[0].radiusKm, w.nodes[0].vision, w.nodes[0].ranges![0].km], [KM_ABS, KM_ABS, KM_ABS]);
      assert.deepEqual(w.nodes[2].ops![0].pts, [[100, 30], [COORD_ABS, 30.1]]);
      assert.deepEqual(w.edges[0].pts, [[100, 30.05], [COORD_ABS, COORD_ABS]]);
      assert.deepEqual(w.ops![1].pts, [[COORD_ABS, 30], [100.1, 30.1]]);
      assert.deepEqual([u.range, u.frontKm, u.ranges![0].km, u.track[0].frontKm, u.track[0].vision], [KM_ABS, KM_ABS, KM_ABS, KM_ABS, KM_ABS]);
      assert.deepEqual([u.track[1].lon, u.track[1].lat], [COORD_ABS, COORD_ABS]);
      assert.deepEqual(J(normalizeWorld(J(w))), J(w));
    }
    assert.equal(normalizeWorld(JSON.parse('{"meta":{},"nodes":[{"id":"a","type":"city","lon":-1e999,"lat":1}]}')).nodes[0].lon, -COORD_ABS);
  });
  it("星球半径与每度里程钳进新建面板的值域；值域之内与不是正数的照旧", () => {
    const m = (meta: object) => normalizeWorld({ meta, nodes: [] }).meta;
    assert.equal(m({ planetRadiusKm: 1e12 }).planetRadiusKm, WORLD_RADIUS_KM[1]);
    assert.equal(m({ planetRadiusKm: 1e-9 }).planetRadiusKm, WORLD_RADIUS_KM[0]);
    assert.equal(m({ kmPerDeg: 1e-300 }).kmPerDeg, WORLD_KM_PER_DEG[0]);
    assert.equal(m({ kmPerDeg: 9e15 }).kmPerDeg, WORLD_KM_PER_DEG[1]);
    assert.deepEqual(m({ planetRadiusKm: 6371, kmPerDeg: 111.19 }), { planetRadiusKm: 6371, kmPerDeg: 111.19 });
    assert.deepEqual(m({ planetRadiusKm: -1, kmPerDeg: 0 }), {});
  });
  it("面板两头的极值建出来的图：打开不改一个字，也不出一声提示", () => {
    const b = { lonMin: 1e6 - 3600, lonMax: 1e6, latMin: -1e6, latMax: -1e6 + 1700 }, s = { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };
    const ws: World[] = [WORLD_KM_PER_DEG[0], WORLD_KM_PER_DEG[1]].map(kmPerDeg => blankWorld({ worldModel: "flat", terrain: "plain", bbox: b, kmPerDeg }, "2026-01-01"))
      .concat(WORLD_RADIUS_KM.map(planetRadiusKm => blankWorld({ worldModel: "sphere", terrain: "plain", bbox: s, planetRadiusKm }, "2026-01-01")),
        TAC_DIA_KM.map(diaKm => blankTacticalWorld({ 名称: "战", lon: 179, lat: -80, diaKm, battleYear: 1 }, "2026-01-01")));
    for (const w of ws) {
      assert.deepEqual(validateWorld(J(w)), { ok: true, fatal: [], warnings: [] });
      assert.deepEqual(normalizeWorld(J(w)).meta, J(w).meta);
    }
  });
  it("钳到边上的那些对象画得完：整幅与放到最大两种缩放，画布调用数都封得住；网线比像素还密就不画", () => {
    const w = normalizeWorld(raw(1e20, 1e300)), m = w.meta, grid = buildGridCells(m, [], 1), fit = frameFitView(m, 1200, 800, 16);
    let n = 0;
    const ctx = new Proxy({ canvas: { width: 1200, height: 800 }, globalAlpha: 1, measureText: (s: string) => ({ width: s.length * 7 }), createLinearGradient: () => ({ addColorStop() {} }) } as Record<string, unknown>,
      { set: (t, k, v) => { t[k as string] = v; return true; }, get: (t, k) => k in t ? t[k as string] : () => { if (++n > 20000) throw new Error("一帧画不完"); } }) as unknown as CanvasRenderingContext2D;
    const layers = Object.fromEntries(LAYERS.map(l => [l.id, true]));
    for (const degPerPx of [fit.degPerPx, minDppFor(m, fit.degPerPx), 1e6]) for (const meta of [m, { ...m, mapKind: undefined }]) {
      n = 0; drawOverlay(ctx, { lon0: 100.1, lat0: 30.1, degPerPx, w: 1200, h: 800, flat: true }, meta, w, 1, 1, { layers, grid, editing: true });
      assert.ok(n > 50, "真画了");
    }
  });
});

describe("线宽与河宽的量级闸", () => {
  const flat = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", gridN: 60, bbox: { lonMin: 100, lonMax: 100.2, latMin: 30, latMax: 30.2 } } as const;
  const DPP = 1e-5, cam = { lon0: 100.1, lat0: 30.1, degPerPx: DPP, w: 1200, h: 800, flat: true }, X = (px: number): number => 100.1 + (px - 600) * DPP;
  const world = (edges: unknown[], ops: unknown[] = []): World => ({ meta: flat, factions: [], nodes: [], decor: [], units: [], terrainOverrides: [], edges, ops }) as unknown as World;
  const grid = buildGridCells(flat, [{ lon: X(100), lat: 30.1, t: "water" }], 1);   // 屏幕左侧那一格是水：河头在里面，整段渐隐
  /** 数画布调用，记下淡着填的蓝色小段：[左, 右, 透明度]；超过 cap 就抛 */
  const recorder = (cap: number) => {
    let n = 0, xs: number[] = [];
    const seen: [number, number, number][] = [], tick = (): void => { if (++n > cap) throw new Error("一帧画不完"); };
    const t: Record<string, unknown> = { globalAlpha: 1, measureText: (s: string) => ({ width: s.length * 7 }), beginPath: () => { tick(); xs = []; }, moveTo: (x: number) => { tick(); xs.push(x); }, lineTo: (x: number) => { tick(); xs.push(x); },
      fill: () => { tick(); if (t.fillStyle === "#3f7fc4" && (t.globalAlpha as number) < 1) seen.push([Math.min(...xs), Math.max(...xs), t.globalAlpha as number]); } };
    return { ctx: new Proxy(t, { set: (o, k, v) => { o[k as string] = v; return true; }, get: (o, k) => k in o ? o[k as string] : tick }) as unknown as CanvasRenderingContext2D, seen, n: () => n };
  };
  const river = (pts: [number, number][], w: number): Edge => ({ type: "river", pts, widthM: w, ws: pts.map((_, i) => i ? w : w * 0.9) }) as unknown as Edge;
  const paint = (e: Edge, cap = 1e6) => { const r = recorder(cap); drawEdges(r.ctx, cam, flat, world([e]), 1, new Map(), {}, null, grid); return r; };

  it("作战线的粗细：粗过上端的收到上端，不是正数的不要，比滑杆下端细的照收；校验各说一声", () => {
    const pts = [[100, 30], [100.1, 30.1]], ws = [1e6, OP_W[1], 0.8, 0, -3, "x", "5", undefined], ops = ws.map(w => ({ kind: "defense", pts, ...(w === undefined ? {} : { w }) }));
    const raw = { meta: flat, nodes: [{ id: "e", type: "event", 名称: "役", lon: 100, lat: 30, year: 1, ops: J(ops) }], edges: [], ops: J(ops) }, w = normalizeWorld(J(raw));
    for (const got of [w.ops!, w.nodes[0].ops!]) assert.deepEqual(got.map(o => o.w), [8, 8, 0.8, undefined, undefined, undefined, 5, undefined]);
    assert.deepEqual(validateWorld(raw).warnings.filter(x => x.path.startsWith("ops")).map(x => `${x.path}|${x.msg}`),
      ["ops[0].w|线的粗细至多 8（现为 1000000），打开时按 8 画", "ops[3].w|线的粗细须是正数（现为 0），打开时改用缺省粗细", "ops[4].w|线的粗细须是正数（现为 -3），打开时改用缺省粗细", 'ops[5].w|线的粗细须是正数（现为 "x"），打开时改用缺省粗细']);
  });
  it("水面宽与逐点宽收到上限，校验各说一声；建得出来的最大的图上生成的河都在线内，打开不改一个数", () => {
    const raw = { meta: flat, nodes: [], edges: [{ type: "river", widthM: 1e300, pts: [[100, 30], [100.1, 30.1], [100.2, 30.1]], ws: [5, 1e12, 30] }] };
    assert.deepEqual(validateWorld(raw).warnings.map(x => `${x.path}|${x.msg}`), ["edges[0].widthM|水面宽超出 10 万 km，打开时按它计", "edges[0].ws|逐点河宽有几处超出 10 万 km，打开时按它计"]);
    const e = normalizeWorld(J(raw)).edges[0];
    assert.deepEqual([e.widthM, e.ws], [RIVER_W_MAX, [5, RIVER_W_MAX, 30]]);
    const big = blankWorld({ worldModel: "flat", terrain: "auto", genVer: 2, genStyle: "multi", genSeed: 3, genLand: 1, genMtn: 1, genIsl: 0.5, genRiv: 1, genWater: 1, kmPerDeg: WORLD_KM_PER_DEG[1], bbox: { lonMin: 0, lonMax: 3600, latMin: 0, latMax: 1700 } }, "2026-01-01");
    const top = Math.max(...big.edges.map(r => r.widthM!));
    assert.ok(top > 1e7 && top * 2 < RIVER_W_MAX, `最宽 ${top} m，河口再加倍`);
    assert.deepEqual(J(normalizeWorld(J(big))).edges, J(big).edges.map((e, i) => ({ ...e, id: "e_m" + i })));
  });
  it("线宽写得极大又伸到天边的防线与攻势线：一帧画得完，与最粗的一条画得一样多", () => {
    for (const kind of ["defense", "attack"] as const) {
      const count = (w: number): number => { const r = recorder(20000); drawOp(r.ctx, cam, { kind, pts: [[100.05, 30.1], [1e6, 30.1], [100.05, 30.1005]], w } as unknown as Op, world([])); return r.n(); };
      assert.equal(count(1e6), count(OP_W[1]));
      assert.ok(count(OP_W[1]) > 40, "真画了");
    }
  });
  it("河宽极大、一头在天边或来回几千趟的河：渐隐、收尖切出来的小段封得住", () => {
    const zig = Array.from({ length: 4000 }, (_, i): [number, number] => i ? [i % 2 ? X(40000) : X(-40000), 30.1 + i * 1e-9] : [X(100), 30.1]);
    for (const w of [1, 1e5, RIVER_W_MAX, 1e300]) for (const pts of [[[X(100), 30.1], [1e6, 30.1]], [[X(100), 30.1], [1e6, 30.1], ...zig.slice(1)], zig, [[X(300), 30.1], [1e6, 30.1]]] as [number, number][][]) assert.ok(paint(river(pts, w)).n() > 10);
  });
  it("几万段河有一半宽过整张图：分桶立刻分完，图上照样处处是水面", () => {
    const edges = Array.from({ length: 30 }, (_, k) => ({ type: "river", widthM: k % 2 ? 1e6 : 8, pts: Array.from({ length: 1500 }, (_, i) => [100 + (i * 37 % 1500) / 7500, 30 + ((i * 53 + k) % 1500) / 7500]) }));
    const w = world(edges), t = performance.now(), warn = console.warn;
    console.warn = () => {};   // 一桶段数超过取样上限时它会说一声
    const s = riverSet(flat, w, 1, 1e-6)!;
    console.warn = warn;
    assert.ok(s.n > 60000 && performance.now() - t < 5000, `${s.n} 段 ${Math.round(performance.now() - t)} ms`);
    for (const [lon, lat] of [[100, 30], [100.1, 30.1], [100.2, 30.2]]) assert.ok(riverSD(s, lon, lat, 1e-6) < 0, "图上处处是水面");
  });
  it("渐隐的一段：一万像素以内照六像素一刀从头切到尾；再长的只切看得见的，屏上每一刀照样不过六像素、透明度照弧长走", () => {
    for (const [len, all] of [[9000, true], [60000, false]] as const) {
      const { seen } = paint(river([[X(100), 30.1], [X(100 + len), 30.1]], 3));
      if (all) assert.ok(Math.abs(seen.length - len / 6) <= 3, `${seen.length} 刀`); else assert.ok(seen.length < 300, `${seen.length} 刀`);
      const vis = seen.filter(s => s[1] >= 0 && s[0] <= 1200);
      assert.ok(vis.length >= 180, `屏上 ${vis.length} 刀`);
      for (const [a, b, al] of vis) assert.ok(b - a < 6.01 && Math.abs(al - ((a + b) / 2 - 100) / len) < 1e-6, `${a}–${b} ${al}`);
    }
  });
});

describe("时刻的量级闸", () => {
  const T = TIME_MAX, far = () => ({
    meta: { mapKind: "tactical", worldModel: "flat", terrain: "plain", battleYear: 1e300, tacSpan: [0, 1e300], span: [0, 1e300], phases: [{ t: 5 }, { t: 1e300 }, { t: "2", 名称: "二" }, { t: 3 }] },
    factions: [{ id: "f", since: -1e300, until: 1e300, paint: [{ since: -1e300 }] }], edges: [{ type: "wall", pts: [[1, 1], [2, 2]], until: 1e300 }], decor: [{ id: "d", kind: "tree", lon: 1, lat: 1, until: 1e300 }],
    nodes: [{ id: "e", type: "event", lon: 1, lat: 1, year: 1e300, owners: [{ until: 1e300 }], ops: [{ kind: "defense", pts: [[1, 1], [2, 2]], since: -1e300 }] }],
    units: [{ id: "u", kind: "linf", since: -1e300, track: [{ t: 1e300, lon: 1, lat: 1 }, { t: 4, lon: 2, lat: 2 }] }], ops: [{ kind: "trail", pts: [[1, 1], [2, 2]], until: 1e300 }],
    terrainOverrides: [{ lon: 1, lat: 1, t: "hill", since: -1e300 }], heightOverrides: [{ lon: 1, lat: 1, dh: 1, until: 1e300 }], upliftOverrides: [{ lon: 1, lat: 1, peakM: 9, until: 1e300 }], upliftDraft: [{ lon: 1, lat: 1, peakM: 9, until: 1e300 }],
    baseOverrides: { terrain: [{ lon: 1, lat: 1, t: "hill", until: 1e300 }], height: [{ lon: 1, lat: 1, dh: 1, since: -1e300 }] }
  });
  it("时段钳到边上，事件年、航点、相位、战役年份与时间轴范围当没写；整份档里不剩一个越界的时刻，再读一遍不变", () => {
    const w = normalizeWorld(far());
    assert.deepEqual([w.factions[0].since, w.factions[0].until, w.factions[0].paint![0].since, w.edges[0].until, w.decor[0].until, w.nodes[0].owners![0].until, w.nodes[0].ops![0].since, w.units[0].since, w.ops![0].until], [-T, T, -T, T, T, T, -T, -T, T]);
    assert.deepEqual([w.terrainOverrides[0].since, w.heightOverrides![0].until, w.upliftOverrides![0].until, w.upliftDraft![0].until, w.baseOverrides!.terrain![0].until, w.baseOverrides!.height![0].since], [-T, T, T, T, T, -T]);
    assert.deepEqual([w.nodes[0].year, w.meta.battleYear, w.meta.tacSpan, w.meta.span, w.units[0].track.map(q => q.t)], [undefined, undefined, undefined, undefined, [4]]);
    assert.deepEqual(w.meta.phases, [{ t: 2, 名称: "二" }, { t: 3 }, { t: 5 }]);
    const walk = (o: unknown): void => { if (typeof o === "number") assert.ok(Math.abs(o) <= T, String(o)); else if (o && typeof o === "object") Object.values(o).forEach(walk); };
    walk(w);
    assert.deepEqual(J(normalizeWorld(J(w))), J(w));
    const r = yearRangeOf(w, 0); assert.ok(r.max - r.min < 1e6, "时间轴没有被拉长");
    assert.deepEqual(normalizeWorld({ meta: { phases: [{ t: 1e300 }] }, nodes: [] }).meta, {});
  });
  it("历法创建器给得出的最长的一年配六位数年份：战术图上的航点、事件、相位、时段与起止，打开后一个不少、一个数不变", () => {
    assert.ok(TIME_MAX < Number.MAX_SAFE_INTEGER / 100, "离整数加一不动还远");
    for (const cfg of [pickCalendarCfg({ months: 1e9, dpm: 1e9 }), pickCalendarCfg({ monthLens: Array.from({ length: 2000 }, (_, i) => i ? 1e9 : 9998) })]) {
      const cal = calOf(cfg);
      assert.deepEqual([cal.months, cal.dpm], [999, 9999]);
      for (const y of [999999, -999999]) {
        const w = blankTacticalWorld({ 名称: "战", lon: 0, lat: 0, diaKm: 60, battleYear: y, calendar: cfg }, "2026-01-01"), a = parseYMD(cal, `${y}-1-1`)!, b = parseYMD(cal, `${y}-999-9998 23:59`)!;
        assert.ok(b > a && !timeOver(a) && !timeOver(b));
        w.meta.span = [a, b]; w.meta.phases = [{ t: a, 名称: "首" }, { t: b }];
        w.nodes.push({ id: "e", 名称: "战", type: "event", evtype: "battle", lon: 0, lat: 0, year: b, since: a, until: b, owners: [{ since: a, until: b }], ops: [{ id: "o1", kind: "attack", pts: [[0, 0], [0.1, 0.1]], since: a, until: b }] });
        w.units.push({ id: "u", 名称: "部", kind: "linf", arm: "land", since: a, until: b, track: [{ t: a, lon: 0, lat: 0 }, { t: b, lon: 0.1, lat: 0.1 }] });
        w.ops = [{ id: "o2", kind: "trail", pts: [[0, 0], [0.1, 0.1]], since: a, until: b }];
        w.terrainOverrides.push({ lon: 0, lat: 0, t: "hill", since: a, until: b });
        assert.deepEqual(validateWorld(J(w)), { ok: true, fatal: [], warnings: [] });
        assert.deepEqual(J(normalizeWorld(J(w))), J(w));
      }
    }
  });
  it("表单收的年份折成日数也在上限之内：几百亿年照收，再大的不收", () => {
    const cal = calOf({}), ok = (s: string): boolean => !whenOver(cal, false, parseWhenForm(cal, false, s)!);
    assert.deepEqual([ok("-13800000000"), ok("3107-3"), ok("1e12"), ok("1e300")], [true, true, false, false]);
    assert.deepEqual([parseWhenInput(cal, false, "-13800000000"), parseWhenInput(cal, false, "1e300")], [-13800000000, null]);
    const [t0, t1] = yearSpanT(cal, 2.7e10);
    assert.ok(ok("2.7e10") && !timeOver(t0) && !timeOver(t1), "从它生成的战术图装得下那一整年");
    assert.ok(spanOk([-TIME_MAX, TIME_MAX]) && !spanOk([0, 2 * TIME_MAX]));
  });
  it("旧事件表里的年份同判", () => {
    const w = normalizeWorld({ meta: {}, nodes: [], events: [{ id: "a", year: 1e300 }, { id: "b", year: 200 }] });
    assert.deepEqual(w.nodes.map(n => n.year), [undefined, 200]);
  });
  it("界面里填得出的时刻都放行：六位数年份在各种平常的历法上、「至今」的 9999", () => {
    for (const c of [undefined, { kind: "earth" as const }, { months: 13, dpm: 40 }, { monthLens: new Array(20).fill(50) }]) for (const y of [999999, -999999]) assert.ok(!timeOver(tacT(calOf(c), y, 1, 1)));
    const n = { id: "a", type: "city", lon: 1, lat: 1, since: -999999, until: 9999 };
    assert.deepEqual(normalizeWorld({ meta: {}, nodes: [J(n)] }).nodes[0], n);
    assert.deepEqual(validateWorld({ meta: {}, nodes: [n] }).warnings, []);
  });
  it("相位：数字照原对象给，写成文本的数转成数，空的、非数的不要", () => {
    const a = { t: 7 }, ph = phasesOf({ phases: [a, { t: " 3 " }, { t: null }, { t: "" }, { t: true }, { t: "x" }, null, { t: 1e300 }] as never });
    assert.deepEqual(ph, [{ t: 3 }, { t: 7 }]);
    assert.strictEqual(ph[1], a);
  });
});

describe("该是文本的不是文本", () => {
  it("母图快照写成了数或文本：删键，照没有快照打开", () => {
    for (const terrainSnap of [3, "x", true]) assert.equal("terrainSnap" in normalizeWorld({ meta: {}, nodes: [], terrainSnap }), false);
  });
  it("名称与链接：数字转成文本，别的删键；布景没有印章的剔除、缺 id 的补一个；地貌涂改剔除，没写地形的留着", () => {
    const w = normalizeWorld({ meta: { phases: [{ t: 1, 名称: 5 }] }, factions: [{ id: "f", 名称: 3, link: [] }], nodes: [{ id: "a", type: "city", lon: 1, lat: 1, 名称: 1812, link: 7 }], edges: [{ type: "road", from: "a", to: "a", 名称: 7 }],
      units: [{ id: "u", kind: "linf", 名称: 20 }, { id: "v", kind: "linf", 名称: { a: 1 } }], decor: [{ kind: "tree", lon: 1, lat: 1 }, { id: "d_m0", kind: "tree", lon: 1, lat: 1 }, { id: 5, kind: "tree" }, { id: "x", kind: 3 }, { id: "y" }, { id: [1], kind: "tree" }],
      terrainOverrides: [{ lon: 1, lat: 1, t: 3 }, { lon: 1, lat: 1, t: "hill" }, { lon: 1, lat: 1 }], baseOverrides: { terrain: [{ t: { a: 1 } }, { t: "hill" }] } });
    assert.deepEqual([w.factions[0].名称, w.factions[0].link, w.nodes[0].名称, w.nodes[0].link, w.edges[0].名称, w.units.map(u => u.名称), w.meta.phases![0].名称], ["3", undefined, "1812", "7", "7", ["20", undefined], "5"]);
    assert.deepEqual(w.decor.map(d => d.id), ["d_m1", "d_m0", "5", "d_m3"]);
    assert.deepEqual([w.terrainOverrides.map(t => t.t), w.baseOverrides!.terrain!.map(t => t.t)], [["hill", undefined], ["hill"]]);
  });
  it("会直接画成字的：作战线的部队与标注、地点的结果 / 火力圈名 / 战术图名，数字转成文本，对象删键；属性里只丢对象，别的原样", () => {
    const op = { id: 7, kind: "defense", pts: [[1, 1], [2, 2]], troop: { a: 1 }, label: 6 }, node = { id: "a", type: "event", lon: 1, lat: 1, result: { a: 1 }, ops: [op], ranges: [{ km: 3, 名称: {} }, { km: 4, 名称: 5 }],
      tacmap: { id: "t", name: ["x"] }, 字段: { 人口: 5000, 特产: ["铁", "盐"], 守将: { 名: "甲" }, 粮: [{ a: 1 }], 深: JSON.parse("[".repeat(20000) + "]".repeat(20000)), 空: null } };
    const w = normalizeWorld({ meta: {}, nodes: [node], ops: J([op]) }), n = w.nodes[0];
    assert.deepEqual([n.ops![0], w.ops![0]], ["7", "op_m1"].map(id => ({ id, kind: "defense", pts: [[1, 1], [2, 2]], label: "6" })), "写重了的，后一条另给一个 id");
    assert.deepEqual([n.result, n.ranges, n.tacmap, n.字段], [undefined, [{ km: 3 }, { km: 4, 名称: "5" }], { id: "t" }, { 人口: 5000, 特产: ["铁", "盐"], 空: null }]);
  });
  it("旧版事件表迁成事件点时同样过一遍：名称写成对象的照没写给缺省名", () => {
    const events = [{ id: "e", at: "a", 名称: {}, result: { a: 1 }, arrows: [{ from: "a", to: "b", label: { a: 1 } }, { from: "a", to: "b", label: 6 }] }];
    const n = normalizeWorld({ meta: {}, nodes: [{ id: "a", type: "city", lon: 1, lat: 1 }, { id: "b", type: "city", lon: 2, lat: 2 }], events }).nodes[2];
    assert.deepEqual([n.名称, n.result, n.ops!.map(o => o.label)], ["事件", undefined, ["", "6"]]);
  });
  it("补布景的 id：与从自己的次序起逐个往后找空位的写法逐个相同；占位的再密也不会越找越久", () => {
    type D = { id?: string; kind: string; lon: number; lat: number };
    const slow = (ds: D[]): string[] => { const used = new Set(ds.map(d => d.id)); return ds.map((d, i) => { if (d.id) return d.id; let k = i; while (used.has("d_m" + k)) k++; used.add("d_m" + k); return "d_m" + k; }); };
    let s = 11; const rnd = (n: number): number => (s = (s * 1103515245 + 12345) % 2147483648) % n;
    const mk = (id?: string): D => ({ ...(id ? { id } : {}), kind: "tree", lon: 1, lat: 1 });
    for (let t = 0; t < 400; t++) {
      const n = 1 + rnd(60), span = [n >> 1 || 1, n, 3 * n, 40 * n][t % 4];
      const ds = Array.from({ length: n }, () => [mk(), mk("d_m" + rnd(span)), mk("x" + rnd(99))][rnd(3)]);
      assert.deepEqual(normalizeWorld({ meta: {}, nodes: [], decor: J(ds) }).decor.map(d => d.id), slow(ds));
    }
    const N = 100000, big = Array.from({ length: 2 * N }, (_, i) => i < N ? mk() : mk("d_m" + (i - N))), t0 = performance.now(), w = normalizeWorld({ meta: {}, nodes: [], decor: big });
    assert.ok(performance.now() - t0 < 3000, `${Math.round(performance.now() - t0)} ms`);
    assert.deepEqual([w.decor[0].id, w.decor[N - 1].id, new Set(w.decor.map(d => d.id)).size], ["d_m" + N, "d_m" + (2 * N - 1), 2 * N]);
  });
});
