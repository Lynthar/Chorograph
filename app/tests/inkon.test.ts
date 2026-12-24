/* 数据色底上的字色（core/util 的 inkOn）：胶囊与部队牌的底色由用户或数据定，字色要跟着换才读得出。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { embeddedSrc, inkOn } from "../src/core/util.ts";
import { FAC_PALETTE } from "../src/app/editops.ts";
import { UNIT_STATUS } from "../src/core/constants.ts";

/** WCAG 2 的对比度 */
const lum = (h: string): number => { const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string): number => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const full = (c: string): string => c.length === 4 ? "#" + [...c.slice(1)].map(x => x + x).join("") : c;

describe("交给图片的地址", () => {
  it("内嵌的原样给，外链、相对路径与不是字的一律不给", () => {
    for (const ok of ["data:image/png;base64,AAAA", "blob:http://localhost/1"]) assert.equal(embeddedSrc(ok), ok);
    for (const bad of ["https://example.com/a.png", "//example.com/a.png", "/a.png", "javascript:1", " data:image/png;base64,AAAA", "", null, undefined, 7, {}]) assert.equal(embeddedSrc(bad), undefined, String(bad));
  });
});

describe("底色上的字色", () => {
  it("出厂派系色、状态色与任意颜色上都够 4.5:1", () => {
    const any = Array.from({ length: 512 }, (_, i) => "#" + [i & 7, i >> 3 & 7, i >> 6].map(v => (v * 36).toString(16).padStart(2, "0")).join(""));
    for (const c of [...FAC_PALETTE, ...Object.values(UNIT_STATUS).map(s => s.color), ...any]) assert.ok(contrast(c, full(inkOn(c))) >= 4.5, `${c} 上写 ${inkOn(c)}`);
  });
  it("白字够清楚的底色照旧白字；三位写法与六位同判；坏颜色按白字", () => {
    assert.equal(inkOn("#c0392b"), "#fff");
    assert.equal(inkOn("#8a5cd0"), "#fff", "白 4.64、黑 4.52：都够时用白");
    assert.equal(inkOn("#c9a227"), "#000");
    assert.equal(inkOn("#fc0"), inkOn("#ffcc00"));
    assert.equal(inkOn("red"), "#fff");
  });
});
