/* 屏幕角标注：可见区变窄时折行、互相让开、让开图名；宽裕时一个像素都不动。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { drawOverlay, pinnedStackH } from "../src/render/overlay.ts";
import type { Camera } from "../src/core/projection.ts";
import type { World } from "../src/core/types.ts";

const FS = 13;   // 一个字当 13 px 宽
const note = (pin: string, 名称: string) => ({ id: pin, type: "label", 名称, pin, lon: 0, lat: 0 });
const mk = (名称: string, ...nodes: object[]): World => ({ meta: { 名称, mapKind: "tactical", worldModel: "flat", bbox: { lonMin: -1, lonMax: 1, latMin: -1, latMax: 1 } }, factions: [], nodes, edges: [], decor: [], units: [], terrainOverrides: [] }) as unknown as World;
interface R { x0: number; y0: number; x1: number; y1: number }
/** 画一帧叠加层：各角标注的底板框、写下的每行字，与图名的框 */
function draw(w: World, W: number): { plates: R[]; lines: string[]; title: R } {
  const plates: R[] = [], lines: string[] = []; let title: R = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const own: Record<string, unknown> = { canvas: { width: W, height: 600 }, globalAlpha: 1, font: "",
    measureText: (s: string) => ({ width: [...s].length * FS }),
    fillRect: (x: number, y: number, a: number, b: number) => { if (own.fillStyle === "rgba(246,239,220,.85)") plates.push({ x0: x, y0: y, x1: x + a, y1: y + b }); },
    fillText: (s: string, x: number, y: number) => { if (String(own.font).startsWith("bold 17px")) title = { x0: x, y0: y - 14, x1: x + [...s].length * FS, y1: y + 3 }; else if (String(own.font).includes("KaiTi")) lines.push(s); } };
  const ctx = new Proxy(own, { get: (t, k) => k in t ? t[k as string] : () => undefined, set: (t, k, v) => { t[k as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
  const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.002, w: W, h: 600, flat: true };
  drawOverlay(ctx, cam, w.meta, w, 0, 1, { layers: { contour: false, graticule: false } });
  return { plates, lines, title };
}
const hit = (a: R, b: R): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const LONG = "第三相位：左翼渡河之后向北展开，右翼原地不动等辎重跟上来", SRC = "据某书卷三、某志与近人考证，两军人数取其下限";

describe("屏幕角标注限宽", () => {
  it("宽裕时照旧：不折行，位置与底板不动", () => {
    const r = draw(mk("图", note("nw", "相位一"), note("ne", "出处"), note("sw", "甲"), note("se", "乙丙")), 1400);
    assert.deepEqual(r.plates, [{ x0: 6, y0: 43, x1: 14 + 39 + 8, y1: 65 }, { x0: 1400 - 14 - 26 - 8, y0: 13, x1: 1394, y1: 35 }, { x0: 6, y0: 539, x1: 35, y1: 561 }, { x0: 1352, y0: 539, x1: 1394, y1: 561 }]);
  });
  it("窄下来：图名、四角的标注谁也不压谁，字一个不少", () => {
    const w = mk("某年某月某地大战", note("nw", LONG), note("ne", SRC), note("sw", LONG), note("se", SRC));
    for (const W of [900, 640, 480]) {
      const r = draw(w, W);
      assert.equal(r.plates.length, 4);
      for (const p of r.plates) assert.ok(p.x0 >= 0 && p.x1 <= W, `${W}：伸出了可见区`);
      const all = [...r.plates, r.title];
      for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) assert.ok(!hit(all[i], all[j]), `${W}：第 ${j} 与第 ${i} 块叠着`);
      assert.equal(r.lines.join(""), LONG + SRC + LONG + SRC);
    }
  });
  it("一角很短时把地方让给长的那一角，短的不折", () => {
    const r = draw(mk("图", note("sw", "甲"), note("se", LONG)), 460);
    assert.equal(r.lines[0], "甲");
    assert.ok(r.plates[1].x1 - r.plates[1].x0 > 460 * 0.7);
  });
  it("右上的标注只在与图名撞上时才往下挪", () => {
    assert.equal(draw(mk("图", note("ne", "出处")), 800).plates[0].y0, 13);
    assert.equal(draw(mk("很长很长很长很长很长很长很长很长的图名", note("ne", "出处很长很长")), 480).plates[0].y0, 43);
  });
  it("作者自己写的换行留着；英文与数字不从中间断开", () => {
    const r = draw(mk("图", note("sw", "第一行\nAlpha Bravo Charlie 1863-07-04")), 260);
    assert.equal(r.lines[0], "第一行");
    for (const t of ["Alpha", "Bravo", "Charlie", "1863-07-04"]) assert.ok(r.lines.some(l => l.includes(t)), t);
  });
  it("出图图例让位的高度按折行之后算", () => {
    const w = mk("图", note("se", LONG)), m = (t: string): number => [...t].length * FS;
    assert.equal(pinnedStackH(w, 0, "se"), 42 + 16 + 3);
    assert.equal(pinnedStackH(w, 0, "se", null, { m, w: 1400 }), 42 + 16 + 3);
    assert.ok(pinnedStackH(w, 0, "se", null, { m, w: 200 }) > 42 + 32);
  });
});
