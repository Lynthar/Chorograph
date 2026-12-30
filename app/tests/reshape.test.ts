/* 画完的线改形状：把手出在哪、挪 / 添 / 删折点改了什么。指针那一头在 pointer.test。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addLinePoint, dragLinePoint, dropLinePoint } from "../src/app/editops.ts";
import { lineHandles, pickLineHandle } from "../src/render/linehandles.ts";
import { riverGeom } from "../src/render/rivers.ts";
import { normalizeWorld, riverCells } from "../src/core/world.ts";
import type { Camera } from "../src/core/projection.ts";
import type { Edge, Meta, Op, World } from "../src/core/types.ts";

type P = [number, number];
const flat = { worldModel: "flat", kmPerDeg: 100, bbox: { lonMin: 0, lonMax: 20, latMin: 0, latMax: 10 } } as Meta;
const cam = (degPerPx = 0.01, over: Partial<Camera> = {}): Camera => ({ lon0: 5, lat0: 5, degPerPx, w: 1000, h: 700, flat: true, ...over });
const world = (edge: Partial<Edge>, meta: Meta = flat): { w: World; e: Edge } => { const w = normalizeWorld({ meta, edges: [structuredClone(edge)] }); return { w, e: w.edges[0] }; };
const line = (pts: P[], over: object = {}): Edge => ({ id: "x", type: "road", pts, ...over }) as Edge;
const vs = (c: Camera, l: Edge | Op): number[] => lineHandles(c, l).filter(h => !h.mid).map(h => h.k);

describe("把手出在哪", () => {
  it("每个折点一个、够长的段正中一个小点；短段没有小点", () => {
    const H = lineHandles(cam(), line([[1, 1], [4, 1], [4, 1.3]]));   // 300 px 与 30 px 两段
    assert.deepEqual(H.map(h => [h.k, h.lo, h.hi, h.mid]), [[0, 0, 1, false], [1, 0, 2, false], [2, 1, 2, false], [1, 0, 1, true]]);
    assert.ok(Math.abs(H[3].x - (H[0].x + H[1].x) / 2) < 1e-9);
  });
  it("密的折线缩小看只出一部分，两头恒在、彼此隔开；放大了就全出来", () => {
    const dense = line(Array.from({ length: 101 }, (_, i): P => [1 + i * 0.05, 1 + (i % 2) * 0.01])), far = lineHandles(cam(0.05), dense);
    assert.ok(far.length < 8 && far[0].k === 0 && far[far.length - 1].k === 100);
    for (let i = 1; i < far.length; i++) { assert.ok(Math.hypot(far[i].x - far[i - 1].x, far[i].y - far[i - 1].y) >= 24); assert.deepEqual([far[i].lo, far[i - 1].hi], [far[i - 1].k, far[i].k]); }
    assert.equal(vs(cam(0.001), dense).length, 101);
  });
  it("开火线恒是直的：只有两头，没有小点", () => assert.deepEqual(lineHandles(cam(), { kind: "fire", pts: [[1, 1], [6, 1]] } as Op).map(h => h.mid), [false, false]));
  it("点中的是看得见的那个：折点先于小点，8 px 以外不算", () => {
    const l = line([[1, 1], [1.5, 1], [8, 1]]), c = cam(), at = (k: number, mid = false) => lineHandles(c, l).find(h => h.k === k && h.mid === mid)!;
    assert.equal(pickLineHandle(c, flat, l, at(1).x + 5, at(1).y + 5)?.k, 1);
    assert.equal(pickLineHandle(c, flat, l, at(2, true).x, at(2, true).y + 3)?.mid, true);
    assert.equal(pickLineHandle(c, flat, l, at(1).x, at(1).y + 9), null);
    const tight = line([[1, 1], [1.5, 1]]), [a, , m] = lineHandles(c, tight);   // 50 px 一段：小点离两头各 25 px
    assert.equal(pickLineHandle(c, flat, tight, a.x + 6, a.y)?.mid, false); assert.equal(pickLineHandle(c, flat, tight, m.x - 5, m.y)?.mid, true);
  });
  it("跨 180° 的线：两份拷贝上都点得中", () => {
    const l = line([[170, 0], [-170, 0]]), sph = { worldModel: "sphere", bbox: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 } } as Meta;
    for (const lon0 of [175, -175]) { const c = cam(0.1, { lon0, lat0: 0, flat: false }); assert.equal(pickLineHandle(c, sph, l, 500 + (lon0 > 0 ? 50 : -50), 350)?.mid, true); }
  });
});

describe("挪、添、删折点", () => {
  it("挪一个：别的点一个不动，换的是新数组；中间没出把手的点按远近跟着", () => {
    const { w, e } = world({ type: "road", pts: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]] }), was = e.pts!, keep = structuredClone(was);
    dragLinePoint(w, e, was, { k: 2, lo: 1, hi: 3 }, 2, 1);
    assert.deepEqual(e.pts, [[0, 0], [1, 0], [2, 1], [3, 0], [4, 0]]);
    dragLinePoint(w, e, was, { k: 2, lo: 0, hi: 4 }, 2, 1);
    assert.deepEqual(e.pts, [[0, 0], [1, 0.5], [2, 1], [3, 0.5], [4, 0]]);
    dragLinePoint(w, e, was, { k: 0, lo: 0, hi: 2 }, 0, 1);
    assert.deepEqual(e.pts, [[0, 1], [1, 0.5], [2, 0], [3, 0], [4, 0]], "头上那一个只有一边");
    assert.deepEqual(was, keep, "起手时的点没被改");
  });
  it("添一个在正中、删一个：河的逐点宽与曲流强度始终与点对得上", () => {
    const { w, e } = world({ type: "river", pts: [[0, 0], [2, 0], [4, 0], [6, 0]], ws: [10, 30, 50, 70], mz: [0, 4, 7, 0] });
    addLinePoint(w, e, 2);
    assert.deepEqual([e.pts, e.ws, e.mz], [[[0, 0], [2, 0], [3, 0], [4, 0], [6, 0]], [10, 30, 40, 50, 70], [0, 4, 6, 7, 0]]);
    assert.ok(dropLinePoint(w, e, { k: 2, lo: 0, hi: 4 }));
    assert.deepEqual([e.pts, e.ws, e.mz], [[[0, 0], [6, 0]], [10, 70], [0, 0]], "跟着它的那些一起删");
    assert.equal(dropLinePoint(w, e, { k: 0, lo: 0, hi: 1 }), false); assert.equal(e.pts!.length, 2, "剩两点不删");
    const h = world({ type: "road", pts: [[0, 0], [1, 0], [2, 0], [3, 0]] });
    assert.ok(dropLinePoint(h.w, h.e, { k: 3, lo: 1, hi: 3 })); assert.deepEqual(h.e.pts, [[0, 0], [1, 0]]);
  });
  it("跨 180° 的线：正中添在接缝上，跟着的点不绕地球一圈", () => {
    const { w, e } = world({ type: "road", pts: [[178, 0], [-178, 0]] }, { worldModel: "sphere" } as Meta);
    addLinePoint(w, e, 1);
    assert.deepEqual(e.pts, [[178, 0], [-180, 0], [-178, 0]]);
    dragLinePoint(w, e, e.pts!, { k: 2, lo: 0, hi: 2 }, -178, 2);
    assert.deepEqual(e.pts, [[178, 0], [-180, 1], [-178, 2]]);
  });
  it("生成的河一动就归用户：记进删改记录、去掉标记，画出来还是直的（不凭空弯起来）", () => {
    const pts: P[] = [[1, 1], [2, 1], [3, 2]], { w, e } = world({ type: "river", gen: true, pts, widthM: 300, mz: [0, 9, 0] });
    dragLinePoint(w, e, e.pts!, { k: 1, lo: 0, hi: 2 }, 2, 1.5);
    assert.deepEqual([e.gen, e.mz], [undefined, undefined]);
    assert.ok(riverCells(w.meta, pts).every(c => w.genRiverOff!.includes(c)), "记的是动之前经过的格");
  });
  it("带曲流的河动了河头：弯还是那一套，不整条重抽；没动过首点的不多记一个键", () => {
    const pts = Array.from({ length: 9 }, (_, i): P => [1 + i, 5]), river = { type: "river", pts, widthM: 900, mz: pts.map(() => 9) } as Edge;
    const { w, e } = world(river), was = riverGeom(flat, e);
    dragLinePoint(w, e, e.pts!, { k: 4, lo: 3, hi: 5 }, 5, 5.001); assert.equal("mzs" in e, false);
    dragLinePoint(w, e, pts, { k: 0, lo: 0, hi: 1 }, 1.0004, 5);
    const now = riverGeom(flat, e), loose = riverGeom(flat, { ...e, mzs: undefined }), y = (G: typeof was, x: number): number => G.pts.reduce((b, p) => Math.abs(p[0] - x) < Math.abs(b[0] - x) ? p : b)[1];
    const off = (G: typeof was): number => Math.max(...[3, 4, 5, 6, 7, 8].map(x => Math.abs(y(G, x) - y(was, x))));
    assert.ok(off(now) < 0.0005 && off(loose) > 0.005, `挪 40 m：弯顶至多差 ${off(now).toFixed(4)}°；不记种子会差 ${off(loose).toFixed(4)}°`);
    assert.equal(normalizeWorld(JSON.parse(JSON.stringify(w))).edges[0].mzs, e.mzs, "存得下、读得回");
    e.mzs = e.mzs! + 1; assert.notDeepEqual(riverGeom(flat, e).pts, now.pts, "就地换种子也认得出");
  });
});
