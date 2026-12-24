/* 弹层怎么关（ui/modal 与各弹层共用的判据）：点遮罩、导入中不许关。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scrimProps } from "../src/ui/modal.ts";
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
