/* 界面字色的对比度：小字用到的几档在它们会落上去的底色上都要读得清（4.5:1）。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8");
/** 某个主题的令牌（暗主题没写的沿用亮的） */
const tokens = (sel: string): Record<string, string> => {
  const at = css.indexOf(sel + "{");
  assert.ok(at >= 0, `找不到 ${sel}`);
  return Object.fromEntries([...css.slice(at, css.indexOf("}", at)).matchAll(/--(q-[\w-]+):(#[0-9a-f]{6})\b/g)].map(m => [m[1], m[2]]));
};
const light = tokens("#app"), dark = { ...light, ...tokens('#app[data-theme="dark"]') };
const lum = (hex: string): number => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("字色对比度", () => {
  for (const [name, t] of [["亮", light], ["暗", dark]] as const) {
    it(`${name}主题：说明、次要与金字在面板、顶栏、底面与输入底上都不低于 4.5`, () => {
      const low: string[] = [];
      for (const fg of ["q-tx", "q-dim", "q-faint", "q-gold"]) for (const bg of ["q-pn", "q-top", "q-bg", "q-in"]) {
        const r = ratio(t[fg], t[bg]);
        if (r < 4.5) low.push(`${fg} 对 ${bg} ${r.toFixed(2)}`);
      }
      assert.deepEqual(low, []);
    });
    it(`${name}主题：金底、朱底上的字不低于 4.5`, () => {
      assert.ok(ratio(t["q-goldink"], t["q-gold"]) >= 4.5, ratio(t["q-goldink"], t["q-gold"]).toFixed(2));
      assert.ok(ratio(t["q-zhuink"], t["q-zhu"]) >= 4.5, ratio(t["q-zhuink"], t["q-zhu"]).toFixed(2));
    });
    it(`${name}主题：说明仍比次要淡一档，次要比正文淡一档`, () => {
      const [a, b, c] = ["q-tx", "q-dim", "q-faint"].map(k => ratio(t[k], t["q-pn"]));
      assert.ok(a > b && b > c, [a, b, c].map(v => v.toFixed(2)).join(" "));
    });
  }
});
