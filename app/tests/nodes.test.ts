/* 地点记号与地名（render/nodes 的 drawNodes）：屏外的不画、不量字，屏内与贴边的一个不变。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { drawNodes } from "../src/render/nodes.ts";
import { createLabelField } from "../src/render/labels.ts";
import type { Camera } from "../src/core/projection.ts";
import type { World, WorldNode } from "../src/core/types.ts";

/** 800×600 的视口，1 度＝100 px，(0, 0) 在正中 */
const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.01, w: 800, h: 600, flat: true } as Camera;
const at = (id: string, 名称: string, px: number, py: number, type = "city", more = {}): WorldNode => ({ id, 名称, type, lon: (px - 400) / 100, lat: (300 - py) / 100, ...more }) as WorldNode;
/** 画一遍；返回写下的字与落点，以及量过几次字 */
function draw(nodes: WorldNode[]): { texts: { t: string; x: number; y: number }[]; measured: number } {
  const texts: { t: string; x: number; y: number }[] = [];
  let measured = 0;
  const o: Record<string, unknown> = { globalAlpha: 1, measureText: (s: string) => { measured++; return { width: s.length * 13 }; }, fillText: (t: string, x: number, y: number) => { texts.push({ t, x, y }); } };
  const ctx = new Proxy(o, { get: (s, k) => k in s ? s[k as string] : () => undefined, set: (s, k, v) => { s[k as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
  drawNodes(ctx, cam, {}, { meta: {}, nodes, edges: [], factions: [] } as unknown as World, 0, { editing: true }, new Set(), () => "#333", createLabelField());
  return { texts, measured };
}

describe("地点只画屏内与贴边的", () => {
  it("几千个地点放大到只剩几个在屏内：屏外的不量字、不描字", () => {
    const near = [at("a", "甲城", 400, 300), at("b", "乙城", 200, 100)];
    const far = Array.from({ length: 5000 }, (_, i) => at("f" + i, "远处" + i, 3000 + i % 100 * 200, -40000 + Math.floor(i / 100) * 1600));
    const r = draw([...far, ...near]);
    assert.deepEqual(r.texts.map(q => q.t).sort(), ["乙城", "甲城"]);
    assert.ok(r.measured <= 4, `量了 ${r.measured} 次字`);
  });

  it("记号在屏外、名字伸进屏内的照画；标注同理", () => {
    const long = "一个很长很长很长很长的地名";
    const r = draw([at("a", long, -40, 300), at("n", "左边屏外的一条长长长长长长长长长长长长长长长标注", -90, 200, "label", { fs: 20 }), at("m", "多\n行\n的\n标\n注", 400, 640, "label", { fs: 28 })]);
    assert.ok(r.texts.some(q => q.t === long && q.x + long.length * 13 > 0), "地名的右半截在屏内");
    assert.ok(r.texts.some(q => q.t.startsWith("左边屏外")));
    assert.ok(r.texts.some(q => q.t === "多" && q.y < 600), "标注的头几行在屏内");
  });

  it("屏边的地名照旧让开屏外紧挨着的那个", () => {
    const b = at("b", "边上的城", 740, 300), a = at("a", "锚点在屏外的标注", 830, 300, "label");
    const alone = draw([b]).texts.find(q => q.t === "边上的城")!, both = draw([b, a]).texts.find(q => q.t === "边上的城")!;
    assert.ok(alone.x > 740, "前置：独自一个时名字在右边");
    assert.ok(both.x < 740, "旁边有锚点在屏外的标注：让到左边");
  });
});
