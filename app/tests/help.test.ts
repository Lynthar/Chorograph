/* 帮助弹层：分节折叠的状态，与正文的几条底线（组件是 .tsx，正文按源码文本读）。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { foldJump, foldStart, foldToggle } from "../src/ui/helpfold.ts";

describe("帮助的分节折叠", () => {
  const ids = ["a", "b", "c"];
  it("缺省只展开第一节；看过的那一节下次还展开；那一节没了就回第一节", () => {
    assert.deepEqual([...foldStart(ids, null)], ["a"]);
    assert.deepEqual([...foldStart(ids, "c")], ["c"]);
    assert.deepEqual([...foldStart(ids, "z")], ["a"]);
  });
  it("点节头只动那一节", () => {
    const s = foldToggle(new Set(["a"]), "b", true);
    assert.deepEqual([...s], ["a", "b"]);
    assert.deepEqual([...foldToggle(s, "a", false)], ["b"]);
  });
  it("点目录：展开那一节；本来开着也换新集合，才会重绘、滚过去", () => {
    const s = new Set(["a"]), t = foldJump(s, "a");
    assert.deepEqual([...foldJump(s, "c")], ["a", "c"]);
    assert.notStrictEqual(t, s);
    assert.deepEqual([...t], ["a"]);
  });
});

describe("帮助的正文", () => {
  const src = readFileSync(new URL("../src/ui/HelpOverlay.tsx", import.meta.url), "utf8");
  const secs = [...src.matchAll(/\{ id: "(\w+)", t: "([^"]+)", html: `([\s\S]*?)` \}/g)].map(m => ({ id: m[1], t: m[2], text: m[3].replace(/<[^>]+>/g, "").replace(/\s+/g, "") }));
  it("读到了每一节，目录名不重复", () => {
    assert.ok(secs.length >= 10, `只读到 ${secs.length} 节`);
    assert.equal(new Set(secs.map(s => s.id)).size, secs.length);
    assert.equal(new Set(secs.map(s => s.t)).size, secs.length);
  });
  it("不出现存档里的键名，也不讲开发经过与将来的打算", () => {
    for (const s of secs) {
      const hit = s.text.match(/owners|since|until|radiusKm|planetRadiusKm|kmPerDeg|track|territory|terrainOverrides|不再有|键不相交|将来|此前建的|旧版/);
      assert.equal(hit, null, `「${s.t}」里有「${hit?.[0]}」`);
    }
  });
  it("一节不超过三百八十字，全文不超过四千五百字", () => {
    for (const s of secs) assert.ok(s.text.length <= 380, `「${s.t}」${s.text.length} 字`);
    const all = secs.reduce((n, s) => n + s.text.length, 0);
    assert.ok(all <= 4500, `全文 ${all} 字`);
  });
  it("标点：汉字旁边不用半角逗号，不用直引号", () => {
    for (const s of secs) assert.equal(s.text.match(/[\u4e00-\u9fff],|,[\u4e00-\u9fff]|"/), null, `「${s.t}」`);
  });
  it("快捷键一节写到的键，键盘处理里都有", () => {
    const keys = src.match(/id: "keys"[\s\S]*?` \}/)![0], code = readFileSync(new URL("../src/shell/pointer.ts", import.meta.url), "utf8");
    const want = new Set([...keys.matchAll(/<kbd>([^<]+)<\/kbd>/g)].map(m => m[1]));
    const as: Record<string, RegExp> = { PgUp: /"PageUp"/, PgDn: /"PageDown"/, Shift: /shiftKey/, Alt: /altKey/, Ctrl: /ctrlKey/, Esc: /"Escape"/, Backspace: /"Backspace"/, Delete: /"Delete"/ };
    for (const k of want) assert.match(code, as[k] ?? (/^[5-7]$/.test(k) ? /Digit\[1-7\]/ : new RegExp(`"${k.replace(/[[\]?+]/g, "\\$&")}"|\\b${/^\w$/.test(k) ? k : "\\0"}: \\[`)), `「${k}」`);
  });
});
