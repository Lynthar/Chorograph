/* 旧部队数据换成现在的写法（core/oldunits，经 normalizeWorld 跑）：换完之后行程账、各圈与观察高度要和换之前一样。
   下面的旧表是另抄的一份，不从被测的表里取 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { UNIT_KINDS } from "../src/core/constants.ts";
import { OLD_KINDS } from "../src/core/oldunits.ts";
import { unitArm, unitEyeM, unitFireDirect, unitFireKm, unitSpeed, unitVisionKmAt, zoneFront } from "../src/core/units.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { Unit, WorldNode } from "../src/core/types.ts";

const J = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const T0 = [{ t: 0, lon: 1, lat: 1 }];
const open = (u: object, meta: object = {}): Unit => normalizeWorld({ meta: { mapKind: "tactical", ...meta }, nodes: [], units: [{ id: "u", 名称: "部", track: J(T0), ...u }] }).units[0];

/** 旧键 → [速度, 移动方式]；缺省直射的、不画火力圈的、观察高度不是 2 米的另列 */
const OLD: Record<string, [number, string]> = {
  linf: [30, "land"], hinf: [24, "land"], lcav: [60, "land"], hcav: [45, "land"], rng: [30, "land"], log: [20, "land"], trans: [20, "land"], navy: [35, "water"], air: [200, "air"], scout: [75, "land"], siege: [15, "land"], comb: [24, "land"], spec: [30, "land"], cmd: [60, "land"],
  inf: [30, "land"], cav: [60, "land"], bow: [30, "land"], sup: [20, "land"], mage: [150, "air"],
  mcomb: [100, "land"], minf: [40, "land"], mmech: [150, "land"], marmor: [150, "land"], mart: [100, "land"], maa: [100, "land"], mmsl: [80, "land"], meng: [80, "land"], mavn: [600, "air"], mftr: [1500, "air"], mbmb: [2000, "air"], muav: [1000, "air"], mawc: [1200, "air"], mtkr: [1200, "air"],
  mcv: [700, "water"], mddg: [800, "water"], mbb: [600, "water"], mcg: [750, "water"], mffg: [700, "water"], mpgg: [900, "water"], mpat: [700, "water"], mssbn: [600, "water"], mssn: [750, "water"], mssk: [400, "water"], mlha: [600, "water"], mlst: [500, "water"], mmcm: [350, "water"], msup: [550, "water"], moil: [500, "water"], mhosp: [500, "water"]
};
const DIRECT = ["minf", "mmech", "marmor", "maa", "mpat", "mlst", "mmcm"], NO_FIRE = ["linf", "hinf", "lcav", "hcav", "log", "trans", "scout", "inf", "cav", "sup", "meng", "mawc", "mtkr", "msup", "moil", "mhosp"];
const EYE: Record<string, number> = { navy: 15, mmech: 2.5, marmor: 2.5, maa: 3, mcv: 40, mddg: 20, mbb: 25, mcg: 22, mffg: 18, mpgg: 8, mpat: 10, mssbn: 8, mssn: 8, mssk: 8, mlha: 30, mlst: 12, mmcm: 10, msup: 18, moil: 18, mhosp: 18 };

describe("旧兵种换成六类", () => {
  it("旧键一个不漏，与新键不相交", () => {
    assert.deepEqual(Object.keys(OLD_KINDS).sort(), Object.keys(OLD).sort());
    assert.deepEqual(Object.keys(OLD).filter(k => k in UNIT_KINDS), []);
  });
  for (const [k, [v, arm]] of Object.entries(OLD)) it(`${k}：速度、移动方式、射击方式、火力圈与观察高度照旧`, () => {
    const u = open({ kind: k, range: 5, vision: 7 });
    assert.ok(UNIT_KINDS[u.kind], u.kind);
    assert.deepEqual([unitSpeed(u), unitArm(u)], [v, arm]);
    assert.equal(unitFireKm(u), NO_FIRE.includes(k) ? 0 : 5);
    if (!NO_FIRE.includes(k)) assert.equal(unitFireDirect(u), arm === "air" || DIRECT.includes(k));
    if (arm !== "air") assert.equal(unitEyeM(u), EYE[k] ?? 2);
    assert.equal(unitVisionKmAt(u, 0), 7);
  });
  it("自己填过的都留着：速度、射击方式、观察高度、移动方式", () => {
    const u = open({ kind: "marmor", range: 5, fire: "arc", speed: 60, eyeM: 0 });
    assert.deepEqual([u.speed, unitFireDirect(u), unitEyeM(u)], [60, false, 0]);
    const s = open({ kind: "scout", arm: "water" }); assert.deepEqual([s.kind, s.arm, unitSpeed(s)], ["recon", "water", 75]);
    const p = open({ kind: "spec", arm: "air" }); assert.deepEqual([p.kind, unitArm(p), unitSpeed(p)], ["airforce", "air", 30], "陆海空三类按移动方式归");
  });
  it("具体名字留得住：有对应装备的进型号，步兵这类进说明，说明不覆盖", () => {
    const cv = open({ kind: "mcv" }); assert.deepEqual([cv.kind, cv.gearT, cv.gear], ["fleet", "ship", "航空母舰"]);
    const inf = open({ kind: "hinf", note: "左翼" }); assert.deepEqual([inf.kind, inf.gearT, inf.note], ["army", undefined, "左翼\n兵种：重步兵"]);
    assert.equal(open({ kind: "navy" }).note, undefined, "新类别已经说清的不添字");
  });
  it("填过的装备名留作型号，认得的归进类型，认不得的不猜", () => {
    const u = open({ kind: "minf", gear: "坦克", gearN: 81 }); assert.deepEqual([u.gearT, u.gear, u.gearN], ["armor", "坦克", 81]);
    const h = open({ kind: "mavn", gear: "直升机", gearN: 4 }); assert.deepEqual([h.gearT, h.gear], ["aircraft", "直升机"]);
    const s = open({ kind: "mavn", gear: "架次", gearN: 900 }); assert.deepEqual([s.gearT, s.gear], [undefined, "架次"]);
    const x = open({ kind: "linf", gear: "弩机", gearN: 4 }); assert.deepEqual([x.gearT, x.gear], [undefined, "弩机"]);
  });
  it("旧规则不画火力圈的，存着的半径去掉（航点上的也去），校验说一声", () => {
    const raw = { kind: "linf", range: 5, fire: "direct", arcDeg: 50, track: [{ ...T0[0], range: 3 }] }, u = open(raw);
    assert.ok(!("range" in u) && !("fire" in u) && !("arcDeg" in u) && !("range" in u.track[0]));
    assert.deepEqual(validateWorld({ meta: {}, nodes: [], units: [{ id: "u", ...raw }] }).warnings.map(w => w.path), ["units[0].range"]);
  });
  it("没画圈的不添观察高度；再开一遍一个字不变；新图不碰", () => {
    assert.equal(open({ kind: "mcv" }).eyeM, undefined);
    for (const k of Object.keys(OLD)) { const u = open({ kind: k, range: 5, vision: 7, radar: 9 }); assert.deepEqual(J(open(J(u))), J(u), k); }
    const now = { kind: "supply", arm: "air", gearT: "aircraft", gear: "运-20", range: 0, tgtM: 300, vision: 4 }, u = open(now);
    for (const [k, v] of Object.entries(now)) assert.deepEqual((u as unknown as Record<string, unknown>)[k], v, k);
    assert.ok(!("speed" in u) && !("note" in u));
  });
});

describe("雷达并进视野", () => {
  it("只有雷达：半径、天线与目标高度挪过去，没填的取旧的缺省", () => {
    const u = open({ kind: "maa", radar: 40 }); assert.deepEqual([u.vision, u.eyeM, u.tgtM], [40, 10, 100]);
    const v = open({ kind: "maa", radar: 40, radarM: 0, radarTgtM: 3000 }); assert.deepEqual([v.vision, v.eyeM, v.tgtM], [40, 0, 3000]);
    assert.ok(!["radar", "radarM", "radarTgtM"].some(k => k in v));
  });
  it("两样都有：留大的一圈，小的记进说明；航点上的跟着走", () => {
    const a = open({ kind: "mddg", radar: 40, vision: 12, track: [{ ...T0[0], vision: 5 }, { t: 1, lon: 1, lat: 1, radar: 0 }] });
    assert.deepEqual([a.vision, a.track.map(q => q.vision), a.note], [40, [undefined, 0], "视野：12 km"]);
    const b = open({ kind: "mddg", radar: 10, vision: 12, eyeM: 30 }); assert.deepEqual([b.vision, b.eyeM, b.tgtM, b.note], [12, 30, undefined, "雷达：10 km"]);
  });
  it("直射火力与视野共用观察高度：有直射火力的不改它", () => {
    assert.equal(open({ kind: "marmor", range: 3, radar: 40 }).eyeM, 2.5);
  });
  it("地点同规", () => {
    const at = (o: object): WorldNode => normalizeWorld({ meta: {}, nodes: [{ id: "n", type: "radarsite", lon: 1, lat: 1, ...o }] }).nodes[0];
    const n = at({ radar: 120, radarM: 30 }); assert.deepEqual([n.vision, n.eyeM, n.tgtM, "radar" in n], [120, 30, 100, false]);
    const m = at({ radar: 5, vision: 9 }); assert.deepEqual([m.vision, m.note, m.tgtM], [9, "雷达：5 km", undefined]);
    assert.deepEqual(J(at(J(n))), J(n));
  });
});

describe("时代", () => {
  it("现代图的正面照旧画防区；古代图与没写的画前沿线；写坏的去掉", () => {
    const m = (meta: object) => normalizeWorld({ meta, nodes: [] }).meta;
    assert.deepEqual([m({ period: "modern" }), m({ period: "ancient" }), m({}), m({ frontStyle: "x" })], [{ frontStyle: "zone" }, {}, {}, {}]);
    assert.ok(zoneFront(m({ period: "modern" })) && !zoneFront(m({})));
  });
});
