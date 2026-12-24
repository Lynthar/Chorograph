/* 弹层怎么关（ui/modal 与各弹层共用的判据）：点遮罩、导入中不许关。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FOCUSABLE, canFocus, scrimProps, tabTarget } from "../src/ui/modal.ts";
import { closeDemImport, demBusySig, demImportSig } from "../src/app/state.ts";

describe("点遮罩关弹层", () => {
  /** 在 down 上按下、在 up 上松手：浏览器把 click 发给两头的共同祖先，这里就是遮罩（两头同在弹层里才是弹层自己） */
  const gesture = (down: "scrim" | "card", up: "scrim" | "card"): boolean => {
    let closed = false;
    const p = scrimProps(() => { closed = true; }), ev = (target: string): Event => ({ target, currentTarget: "scrim" }) as unknown as Event;
    p.onPointerDown(ev(down));
    p.onClick(ev(down === "card" && up === "card" ? "card" : "scrim"));
    return closed;
  };
  it("按下与松手都在遮罩上：关", () => assert.strictEqual(gesture("scrim", "scrim"), true));
  it("从弹层里拖选文字、在遮罩上松手：不关", () => assert.strictEqual(gesture("card", "scrim"), false));
  it("弹层里的点击：不关；拖出去松过一次手之后，正经点一下遮罩照样关", () => {
    assert.strictEqual(gesture("card", "card"), false);
    assert.strictEqual(gesture("scrim", "scrim"), true);
  });
});

describe("Tab 在弹层里绕圈", () => {
  /** 小树：节点认得自己的标签、开没开、在谁里面；native＝浏览器带 checkVisibility */
  type Fake = { tag: string; open?: boolean; up?: Fake; boxes: number };
  const el = (f: Fake, native = false): HTMLElement => {
    const closest = (sel: string): Fake | null => {
      assert.equal(sel, "details:not([open]) > :not(summary)");
      for (let n: Fake | undefined = f; n; n = n.up) if (n.tag !== "summary" && n.up?.tag === "details" && !n.up.open) return n;
      return null;
    };
    return { closest, getClientRects: () => ({ length: f.boxes }), ...(native ? { checkVisibility: () => f.boxes > 0 && !closest("details:not([open]) > :not(summary)") } : {}) } as unknown as HTMLElement;
  };
  const shut: Fake = { tag: "details", boxes: 1 }, open: Fake = { tag: "details", open: true, boxes: 1 };
  const inside = (d: Fake, tag: string): Fake => ({ tag, boxes: 1, up: { tag: "div", boxes: 1, up: d } });
  for (const native of [true, false]) it(`收着的折叠内容停不住焦点，它的节头停得住${native ? "" : "（浏览器没有 checkVisibility 时同判）"}`, () => {
    assert.equal(canFocus(el(inside(shut, "a"), native)), false);
    assert.equal(canFocus(el(inside(open, "a"), native)), true);
    assert.equal(canFocus(el({ tag: "summary", boxes: 1, up: shut }, native)), true);
    assert.equal(canFocus(el({ tag: "summary", boxes: 1, up: { tag: "details", boxes: 1, up: { tag: "div", boxes: 1, up: shut } } }, native)), false, "外面那层收着，里面的节头也看不见");
    assert.equal(canFocus(el({ tag: "button", boxes: 0 }, native)), false, "没画出来的");
  });
  it("折叠节头也算一站", () => assert.ok(FOCUSABLE.split(",").includes("summary")));
  it("只在要跨出弹层时接管：最后一站往后回到第一站，第一站与弹层自己往前到最后一站", () => {
    assert.equal(tabTarget(["x", "b", "c"], "c", "box", false), "x");
    assert.equal(tabTarget(["x", "b", "c"], "x", "box", true), "c");
    assert.equal(tabTarget(["x", "b", "c"], "box", "box", true), "c");
    for (const [at, back] of [["x", false], ["b", false], ["b", true], ["c", true], ["box", false]] as const) assert.equal(tabTarget(["x", "b", "c"], at, "box", back), null, `${at} ${back}`);
    assert.equal(tabTarget(["x"], "x", "box", true), "x", "只有一站：停在原地，不漏出去");
    assert.equal(tabTarget([], "box", "box", false), "box", "一站都没有");
  });
});

describe("高程导入弹层", () => {
  it("导入中关不掉（只有「取消导入」停得下来），停下之后才关得掉", () => {
    demImportSig.value = true; demBusySig.value = true;
    closeDemImport();
    assert.strictEqual(demImportSig.peek(), true);
    demBusySig.value = false;
    closeDemImport();
    assert.strictEqual(demImportSig.peek(), false);
  });
});
