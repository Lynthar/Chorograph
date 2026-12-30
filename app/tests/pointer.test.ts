/* 指针与键盘交互（shell/pointer）：真的状态机，假的 DOM（fixtures/pointer-rig）。锁分支次序与「做完之后世界变成什么样」。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/app/state.ts";
import { layoutUnits, markAt } from "../src/render/unitlayout.ts";
import { facingHandlePx, pickFacingHandle, spotArrow } from "../src/render/units.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { brushRadiusCells } from "../src/core/brush.ts";
import { unitPos } from "../src/core/units.ts";
import { calOf } from "../src/core/calendar.ts";
import { createHost } from "../src/shell/host.ts";
import { enroll, liveForm } from "../src/ui/liveform.ts";
import { asked, bootPointer, city, tacWorld, unit, wrap, type PointerRig } from "./fixtures/pointer-rig.ts";

const sel = () => S.selSig.value;
const at = (o: { lon: number; lat: number }): [number, number] => [o.lon, o.lat];
/** 撤销栈里有几步：撤到底数出来，再重做回去 */
function undoSteps(): number {
  let n = 0;
  while (S.canUndoSig.value) { S.undoWorld(); n++; }
  for (let i = 0; i < n; i++) S.redoWorld();
  return n;
}
const near = (a: number, b: number, eps: number, msg?: string): void => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} 应约等于 ${b}（±${eps}）`);

describe("浏览态", () => {
  it("按住空白拖＝平移，松手不算点击；没拖开就松手＝点选", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.15, 30.15)] })), v0 = { ...r.ctx.view };
    r.drag(300, 300, 340, 280);
    near(r.ctx.view.lon0, v0.lon0 - 40 * 0.0002, 1e-9, "东西"); near(r.ctx.view.lat0, v0.lat0 - 20 * 0.0002, 1e-9, "南北");
    assert.equal(sel(), null);
    r.drag(300, 300, 303, 300, {}, 3); near(r.ctx.view.lon0, v0.lon0 - 40 * 0.0002, 1e-12, "手抖不到 4 px 不算拖");
    const [x, y] = r.xy(100.15, 30.15);
    r.click(x, y);
    assert.deepEqual(sel(), { kind: "node", id: "a" });
    r.click(x + 200, y);
    assert.equal(sel(), null, "点空处清选中");
  });
  it("叠在一处时的次序：部队、地点、作战线、连线", () => {
    const line = [[100.1, 30.15], [100.2, 30.15]];
    const all = { units: [unit("u", 100.15, 30.15)], nodes: [city("n", 100.15, 30.15)], ops: [{ kind: "trail", pts: line }], edges: [{ type: "river", from: "", to: "", pts: line }] };
    const pick = (over: object): unknown => {
      const r = bootPointer(tacWorld({ ...all, ...over }));
      r.click(...r.xy(100.15, 30.15));
      return S.opSelSig.value ? "op" : sel()?.kind;
    };
    assert.equal(pick({}), "unit");
    assert.equal(pick({ units: [] }), "node");
    assert.equal(pick({ units: [], nodes: [] }), "op");
    assert.equal(pick({ units: [], nodes: [], ops: [] }), "edge");
  });
  it("只看不改：按在部队上拖＝平移地图，数据一个字不动", () => {
    const r = bootPointer(tacWorld({ units: [unit("u", 100.15, 30.15)] })), before = JSON.stringify(r.world()), lon0 = r.ctx.view.lon0;
    const [x, y] = r.xy(100.15, 30.15);
    r.drag(x, y, x + 60, y);
    assert.notEqual(r.ctx.view.lon0, lon0);
    assert.equal(JSON.stringify(r.world()), before);
  });
});

describe("编辑 · 选择", () => {
  const edit = (over: object, meta?: object): PointerRig => { const r = bootPointer(tacWorld(over, meta)); S.setRailTool("draw"); return r; };
  it("手抖不到 4 px 只是点选：不改数据、不占撤销；拖开了一次拖动＝一步撤销", () => {
    const r = edit({ nodes: [city("a", 100.1, 30.1)] }), [x, y] = r.xy(100.1, 30.1);
    r.drag(x, y, x + 3, y);
    assert.deepEqual(sel(), { kind: "node", id: "a" });
    assert.deepEqual(at(r.world().nodes[0]), [100.1, 30.1]);
    assert.equal(undoSteps(), 0);
    r.drag(x, y, x + 50, y + 20, {}, 10);
    const [x1, y1] = r.xy(...at(r.world().nodes[0]));
    near(x1, x + 50, 0.6); near(y1, y + 20, 0.6);
    assert.equal(undoSteps(), 1);
  });
  it("拖部队写当刻的航点，松手报所记时刻", () => {
    const r = edit({ units: [unit("u", 100.1, 30.1)] }), [x, y] = r.xy(100.1, 30.1);
    S.yearSig.value = 0;
    r.drag(x, y, x + 60, y);
    const tr = r.world().units![0].track!;
    assert.equal(tr.length, 1);
    near(r.xy(tr[0].lon, tr[0].lat)[0], x + 60, 0.6);
    assert.match(S.toastSig.value!.text, /已记录/);
    assert.equal(S.toastSig.value!.undo, true);
  });
  it("空白处拉框圈住谁就选中谁；按住组里任一个拖＝整组平移；Delete 先问再删", () => {
    const r = edit({ nodes: [city("a", 100.1, 30.1), city("b", 100.12, 30.1), city("far", 100.2, 30.2)], units: [unit("u", 100.11, 30.11)] });
    const [xa, ya] = r.xy(100.1, 30.1);
    r.drag(xa - 40, ya + 40, xa + 140, ya - 90);
    assert.deepEqual(sel(), { kind: "multi", ids: ["a", "b"], unitIds: ["u"] });
    r.drag(xa, ya, xa + 50, ya);
    const w = r.world();
    for (const [o, lon, lat] of [[w.nodes[0], 100.11, 30.1], [w.nodes[1], 100.13, 30.1], [w.units![0].track![0], 100.12, 30.11]] as const) { near(o.lon, lon, 1e-6); near(o.lat, lat, 1e-6); }
    assert.deepEqual(at(w.nodes[2]), [100.2, 30.2], "没圈进来的不动");
    assert.equal(undoSteps(), 1);
    S.selSig.value = { kind: "multi", ids: ["a", "b"], unitIds: ["u"] };
    r.key("Delete");
    assert.equal(asked.length, 1);
    assert.deepEqual(r.world().nodes.map(n => n.id), ["far"]);
    assert.equal(r.world().units!.length, 0);
  });
  it("图廓外按下：不选不拖不落点；浏览态照样能拖着平移", () => {
    const r = edit({ nodes: [city("a", 100, 30.15)] }); r.ctx.view.lon0 = 100;   // 左半屏是图廓外的纸
    const [x, y] = r.xy(100, 30.15);
    r.drag(x - 8, y, x + 60, y);
    assert.equal(sel(), null);
    assert.deepEqual(at(r.world().nodes[0]), [100, 30.15]);
    S.setRailTool("browse");
    const lon0 = r.ctx.view.lon0;
    r.drag(x - 200, y, x - 260, y);
    assert.notEqual(r.ctx.view.lon0, lon0);
  });
  it("按键已经全松、拖态还挂着（弹窗吞掉了松手）：下一次移动就此作罢，不再改世界", () => {
    const r = edit({ nodes: [city("a", 100.1, 30.1)] }), [x, y] = r.xy(100.1, 30.1);
    r.down(x, y); r.move(x + 30, y);
    const at1 = at(r.world().nodes[0]);
    r.move(x + 80, y, { buttons: 0 }); r.move(x + 120, y, { buttons: 0 });
    assert.deepEqual(at(r.world().nodes[0]), at1);
  });
  it("只读：拖不动、写不进", () => {
    const r = edit({ nodes: [city("a", 100.1, 30.1)] }), [x, y] = r.xy(100.1, 30.1);
    S.readOnlySig.value = true;
    r.drag(x, y, x + 60, y);
    assert.deepEqual(at(r.world().nodes[0]), [100.1, 30.1]);
    S.readOnlySig.value = false;
  });
});

describe("笔刷与画线", () => {
  const paint = (): PointerRig => {
    const r = bootPointer(tacWorld({ factions: [{ id: "f", 名称: "红", color: "#cc3333" }] }));
    S.setRailTool("draw"); S.pickEditSub("paint"); S.paintFactionSig.value = "f";
    return r;
  };
  const runs = (r: PointerRig): number => (r.world().factions[0].paint?.[0]?.runs?.d ?? []).reduce((a, n, i) => a + (i % 3 === 2 ? n : 0), 0);
  it("涂域一笔＝一步撤销；涂在已涂处什么都没变，不占撤销", () => {
    const r = paint();
    r.drag(300, 300, 400, 300);
    const n = runs(r);
    assert.ok(n > 0);
    assert.equal(undoSteps(), 1);
    r.click(300, 300);
    assert.equal(runs(r), n);
    assert.equal(undoSteps(), 1);
  });
  it("画到一半按中键：这一笔就此收住，左键松开之前地图不跟着光标漂", () => {
    const r = paint();
    r.down(300, 300); r.move(360, 300);
    r.fire("pointerdown", 360, 300, { button: 1, buttons: 5 });
    r.fire("pointerup", 360, 300, { button: 1, buttons: 1 });
    const n = runs(r), v = { ...r.ctx.view };
    r.move(500, 400);
    assert.deepEqual({ ...r.ctx.view }, v);
    assert.equal(runs(r), n);
  });
  it("按住拖一笔成河并选中；只点一下不成线；右键取消在画的", () => {
    const r = bootPointer(tacWorld());
    S.setRailTool("draw"); S.pickEditSub("link"); S.pickLinkType("river");
    r.drag(300, 300, 500, 340, {}, 20);
    assert.equal(r.world().edges.length, 1);
    assert.deepEqual(sel(), { kind: "edge", id: r.world().edges[0].id });
    r.click(600, 500);
    assert.equal(r.world().edges.length, 1);
    r.down(300, 500); for (let i = 1; i < 10; i++) r.move(300 + i * 20, 500);
    r.fire("contextmenu", 480, 500, { button: 2 });
    r.up(480, 500);
    assert.equal(r.world().edges.length, 1);
  });
  it("连线：点甲再点乙、或自甲拖到乙，都成一条并收起起点；点空处作废起点", () => {
    const link = (f: (r: PointerRig, a: [number, number], b: [number, number]) => void): PointerRig => {
      const r = bootPointer(tacWorld({ nodes: [city("a", 100.1, 30.1), city("b", 100.2, 30.1)] }));
      S.setRailTool("draw"); S.pickEditSub("link");
      f(r, r.xy(100.1, 30.1), r.xy(100.2, 30.1));
      return r;
    };
    for (const f of [(r: PointerRig, a: [number, number], b: [number, number]) => { r.click(...a); r.click(...b); }, (r: PointerRig, a: [number, number], b: [number, number]) => r.drag(...a, ...b)]) {
      const r = link(f);
      assert.deepEqual(r.world().edges.map(e => [e.from, e.to]), [["a", "b"]]);
      assert.equal(S.linkFromSig.value, null);
    }
    link((r, a) => { r.click(...a); assert.equal(S.linkFromSig.value, "a"); r.click(a[0], a[1] - 200); });
    assert.equal(S.linkFromSig.value, null);
  });
  it("画完作战线：入库、收起画线态、选中刚画的那条", () => {
    const r = bootPointer(tacWorld()); S.setRailTool("units"); S.startOpDraw(null, "supply");
    r.drag(300, 200, 500, 200, {}, 20);
    assert.deepEqual(r.world().ops!.map(o => o.kind), ["supply"]);
    assert.equal(S.opDrawSig.value, null);
    assert.ok(S.opSelSig.value); assert.equal(S.opSelSig.value, r.world().ops![0].id);
  });
});

describe("键盘", () => {
  it("1–4 换工具，Shift+数字换绘子工具、再按退回选择", () => {
    const r = bootPointer(tacWorld());
    r.key("3"); assert.deepEqual([S.modeSig.value, S.editSubSig.value], ["edit", "select"]);
    r.key("!", { shiftKey: true, code: "Digit1" }); assert.equal(S.editSubSig.value, "terrain");
    r.key("!", { shiftKey: true, code: "Digit1" }); assert.equal(S.editSubSig.value, "select");
    r.key("4"); assert.deepEqual([S.modeSig.value, S.editSubSig.value], ["edit", "unit"]);
    r.key("1"); assert.equal(S.modeSig.value, "browse");
  });
  it("Esc 一层一层退：画线态、作战线选中、对象选中", () => {
    const r = bootPointer(tacWorld({ ops: [{ id: "o", kind: "trail", pts: [[100.1, 30.1], [100.2, 30.1]] }], nodes: [city("a", 100.1, 30.2)] })); S.setRailTool("draw");
    S.startOpDraw(null, "trail"); r.key("Escape"); assert.equal(S.opDrawSig.value, null);
    S.selectOp("o"); assert.equal(S.opSelSig.value, "o"); r.key("Escape"); assert.equal(S.opSelSig.value, null);
    S.selSig.value = { kind: "node", id: "a" }; r.key("Escape"); assert.equal(sel(), null);
  });
  it("Delete 只在编辑态删，浏览态不动", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.1, 30.1)] })); S.selSig.value = { kind: "node", id: "a" };
    r.key("Delete"); assert.equal(r.world().nodes.length, 1);
    S.setRailTool("draw"); r.key("Delete"); assert.equal(r.world().nodes.length, 0);
    assert.match(S.toastSig.value!.text, /已删除地点/);
  });
});

describe("对象与作战线同一时刻只选中一个：后选的算数", () => {
  const line = { id: "o", kind: "defense", pts: [[100.12, 30.18], [100.18, 30.18]] };
  const boot = (over: object = {}): PointerRig => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.1, 30.1)], units: [unit("u", 100.2, 30.1)], decor: [{ id: "d", kind: "peak", lon: 100.1, lat: 30.2, size: 2 }], ops: [structuredClone(line)], ...over }));
    S.setRailTool("draw"); r.click(...r.xy(100.15, 30.18));
    assert.equal(S.opSelSig.value, "o", "先选中那条防线");
    return r;
  };
  const count = (r: PointerRig) => { const w = r.world(); return { 线: (w.ops || []).length, 地点: w.nodes.length, 部队: w.units!.length, 布景: w.decor!.length }; };
  for (const [名, lon, lat] of [["地点", 100.1, 30.1], ["部队", 100.2, 30.1], ["布景", 100.1, 30.2]] as const) {
    it(`再点${名}：Delete 删的是${名}，线还在`, () => {
      const r = boot(), n = count(r);
      r.click(...r.xy(lon, lat));
      assert.equal(S.opSelSig.value, null);
      r.key("Delete");
      assert.deepEqual(count(r), { ...n, [名]: 0 });
    });
  }
  it("画完线自动选中之后框选一批部队：Delete 问的、删的都是框里的", () => {
    const r = bootPointer(tacWorld({ units: [unit("u", 100.2, 30.1), unit("v", 100.21, 30.1)] })); S.setRailTool("units"); S.startOpDraw(null, "supply");
    r.drag(300, 200, 500, 200, {}, 20);
    const [x, y] = r.xy(100.2, 30.1);
    r.drag(x - 30, y - 30, x + 90, y + 30, { shiftKey: true });
    r.key("Delete");
    assert.equal(asked.length, 1);
    assert.deepEqual([r.world().units!.length, r.world().ops!.length], [0, 1]);
  });
  it("反过来也一样：选着部队再点独立的线，部队不再选中", () => {
    const r = boot();
    r.click(...r.xy(100.2, 30.1)); assert.deepEqual(sel(), { kind: "unit", id: "u" });
    S.setRailTool("browse"); r.click(...r.xy(100.15, 30.18));
    assert.deepEqual([sel(), S.opSelSig.value], [null, "o"]);
  });
  it("挂在事件点上的线：选中它连事件一起选中；再点那个事件点自己，Delete 删事件点", () => {
    const r = bootPointer(tacWorld({ nodes: [{ id: "e", 名称: "会战", type: "event", evtype: "battle", year: 0, lon: 100.1, lat: 30.1, ops: [structuredClone(line)] }] }));
    S.setRailTool("draw");
    r.click(...r.xy(100.15, 30.18));
    assert.deepEqual([S.opSelSig.value, sel()], ["o", { kind: "node", id: "e" }]);
    r.click(...r.xy(100.1, 30.1));
    assert.deepEqual([S.opSelSig.value, sel()], [null, { kind: "node", id: "e" }]);
    r.key("Delete");
    assert.equal(r.world().nodes.length, 0);
  });
});

describe("删作战线", () => {
  it("Delete 与悬浮框走同一个门面：即时删、清选中、可撤销的回执写明是哪种线", () => {
    const r = bootPointer(tacWorld({ ops: [{ id: "o", kind: "supply", label: "粮道", pts: [[100.1, 30.1], [100.2, 30.1]] }, { id: "p", kind: "trail", pts: [[100.1, 30.2], [100.2, 30.2]] }] }));
    S.setRailTool("units"); S.selectOp("o");
    r.key("Delete");
    assert.deepEqual(r.world().ops!.map(o => o.kind), ["trail"]);
    assert.equal(S.opSelSig.value, null);
    assert.deepEqual([S.toastSig.value!.text, S.toastSig.value!.undo], ["已删除补给线「粮道」", true]);
    S.selectOp("p"); S.deleteSelOp();
    assert.equal(r.world().ops, undefined);
    assert.equal(S.toastSig.value!.text, "已删除轨迹");
    S.undoWorld();
    assert.equal(r.world().ops!.length, 1);
  });
  it("只读时删不掉，也不报「已删除」", () => {
    const r = bootPointer(tacWorld({ ops: [{ id: "o", kind: "trail", pts: [[100.1, 30.2], [100.2, 30.2]] }] }));
    S.selectOp("o"); S.readOnlySig.value = true;
    try { S.deleteSelOp(); } finally { S.readOnlySig.value = false; }
    assert.equal(r.world().ops!.length, 1);
    assert.doesNotMatch(S.toastSig.value!.text, /已删除/);
  });
});

describe("检查器滑开、抽屉开合：图面在屏幕上不动", () => {
  const INSP = 292;
  const stack = () => tacWorld({ units: [unit("u1", 100.15, 30.15, { strength: 3000 }), unit("u2", 100.15, 30.15, { strength: 2000 }), unit("u3", 100.15, 30.15)] });
  for (const [名, dpp, W] of [["放大着看", 0.0002, 1000], ["缩到图幅整个装得下", 0.0005, 1600], ["图幅装得下、检查器一开就露不全", 0.3 / 680, 1120]] as const) {
    for (const tool of ["browse", "draw"] as const) it(`${名}（${tool === "draw" ? "绘" : "览"}）：光标不挪连点一摞，三支轮着选中，手抖两像素也一样`, () => {
      const r = bootPointer(stack(), { degPerPx: dpp }); r.reflow({ w: W }, W); S.setRailTool(tool);
      const [x, y] = r.xy(100.15, 30.15), seq: unknown[] = [];
      for (let i = 0; i < 4; i++) {
        r.drag(x, y, x + 2, y, {}, 1); seq.push((sel() as { id?: string } | null)?.id);
        for (let k = 1; k <= 4; k++) r.reflow({ w: sel() ? W - INSP * k / 4 : W });   // 0.22 s 过渡里逐帧改宽
      }
      assert.deepEqual(seq, ["u1", "u2", "u3", "u1"]);
    });
  }
  it("滑开再收起，回到原来的取景；左边的抽屉收起也一样", () => {
    const r = bootPointer(tacWorld()), v = { ...r.ctx.view }, p = r.xy(100.12, 30.12);
    r.reflow({ w: 1000 - INSP }); near(r.xy(100.12, 30.12)[0], p[0], 1e-6); near(r.xy(100.12, 30.12)[1], p[1], 1e-6);
    r.reflow({ w: 1000 }); near(r.ctx.view.lon0, v.lon0, 1e-12);
    r.reflow({ l: -264, w: 1264 }); near(r.xy(100.12, 30.12)[0] - 264, p[0], 1e-6, "页面上的横坐标");
  });
  it("图幅装得下的各种大小：检查器开、合，时轨展开、收起，图面都不动、收起后回到原来的取景；接着拖就跟手", () => {
    for (const [W, H, px] of [[1120, 780, 680], [1120, 780, 756], [1387, 840, 817], [1387, 840, 1050], [1046, 648, 560], [1600, 960, 844]] as const) {
      const r = bootPointer(tacWorld(), { degPerPx: 0.3 / px }), at = `${W}×${H} 图幅 ${px} px`;
      r.reflow({ w: W, h: H }, W + 1);
      const v = { ...r.ctx.view }, p = r.xy(100.12, 30.12), still = (): void => { const q = r.xy(100.12, 30.12); near(q[0], p[0], 1e-6, at); near(q[1], p[1], 1e-6, at); };
      near(p[0] - (100.12 - 100.15) / 0.3 * px, W / 2, 1e-6, "前提：原来居中");
      for (let k = 1; k <= 4; k++) { r.reflow({ w: W - INSP * k / 4 }); still(); }
      r.reflow({ h: H - 120 }); still(); r.reflow({ h: H }); still();
      for (let k = 3; k >= 0; k--) { r.reflow({ w: W - INSP * k / 4 }); still(); }
      near(r.ctx.view.lon0, v.lon0, 1e-9, at); near(r.ctx.view.lat0, v.lat0, 1e-9, at);
      r.reflow({ w: W - INSP }); r.drag(200, 200, 210, 200); near(r.xy(100.12, 30.12)[0], p[0] + 10, 1e-6, at + "：拖 10 px");
      r.reflow({ w: W }); r.drag(200, 200, 190, 200); near(r.xy(100.12, 30.12)[0], p[0], 1e-6, at + "：收起检查器再拖回来");
    }
  });
  it("装得下的图幅一路用下来都不跳：点选开检查器、拖、对着一点放大、收起检查器；按 0 才居中", () => {
    const r = bootPointer(tacWorld({ units: [unit("u", 100.2, 30.15)] }, { view: { lon0: 100.05, lat0: 30.2, degPerPx0: 0.3 / 844 } })), W = 1600;
    r.reflow({ w: W, h: 960 }, W); r.key("0");
    const mid = (): [number, number] => { const a = r.xy(100, 30), b = r.xy(100.3, 30.3); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }, same = (a: [number, number], b: [number, number], m: string): void => { near(a[0], b[0], 1e-6, m); near(a[1], b[1], 1e-6, m); };
    same(mid(), [800, 480], "图里存的缺省视角不在正中，整幅装得下就居中");
    const u = r.xy(100.2, 30.15);
    r.click(...u); assert.deepEqual(sel(), { kind: "unit", id: "u" });
    for (let k = 1; k <= 4; k++) r.reflow({ w: W - INSP * k / 4 });
    same(mid(), [800, 480], "检查器滑开");
    r.drag(400, 300, 400 + 10, 300 - 6, {}, 5); same(mid(), [810, 474], "拖 10 px");
    r.drag(400, 300, 400 - 30, 300, {}, 5); same(mid(), [780, 474], "往回拖");
    const g = r.ll(...u); r.fire("wheel", ...u, { deltaY: -50 }); r.fire("wheel", ...u, { deltaY: -10 });
    assert.ok(0.3 / r.ctx.view.degPerPx > 960, "前提：放大了"); same(r.xy(...g), u, "光标下那一点");
    const m = mid(); for (let k = 3; k >= 0; k--) r.reflow({ w: W - INSP * k / 4 }); same(mid(), m, "检查器收起");
    r.key("0"); same(mid(), [800, 480], "按 0");
  });
  it("对着部队连滚四格放大：光标下那一点一像素不挪，检查器开着收着都一样（部队在图幅两成到八成处）", () => {
    for (const [W, H, px] of [[1120, 780, 680], [1387, 840, 735], [1600, 960, 844]] as const) for (const insp of [true, false]) for (const f of [0.2, 0.325, 0.5, 0.8]) {
      const lon = 100 + 0.3 * f, r = bootPointer(tacWorld({ units: [unit("u", lon, 30.15)] }), { degPerPx: 0.3 / px });
      r.reflow({ w: W, h: H }, W);
      const u = r.xy(lon, 30.15); r.click(...u);
      if (insp) for (let k = 1; k <= 4; k++) r.reflow({ w: W - INSP * k / 4 });
      for (let i = 1; i <= 4; i++) { r.fire("wheel", ...u, { deltaY: -100 }); near(r.xy(lon, 30.15)[0], u[0], 1e-6, `${W}×${H} ${insp ? "开" : "收"} 部队在 ${f}，第 ${i} 格`); }
      assert.ok(0.3 / r.ctx.view.degPerPx > W - INSP, "前提：放大到装不下了");
    }
  });
  it("拖到头：四边都停在余量处——装得下时图幅至多出去四分之一，装不下时图廓边至多进来四分之一个可见区；窗口变窄变宽都不推、不归中", () => {
    const far = (r: PointerRig, dx: number, dy: number): [number, number, number, number] => { r.drag(500, 350, 500 + dx, 350 + dy, {}, 9); return [...r.xy(100, 30.3), ...r.xy(100.3, 30)]; };
    const box = (got: number[], want: (number | null)[], m: string): void => want.forEach((v, i) => { if (v != null) near(got[i], v, 1e-6, m); });   // 左、上、右、下
    const s = bootPointer(tacWorld(), { degPerPx: 0.3 / 400 });   // 400 px 见方，可见区 1000 × 700
    box(far(s, 9000, 0), [700, 150, null, null], "右"); box(far(s, 0, 9000), [700, 400, null, null], "下");
    s.reflow({ w: 900 }, 900); near(s.xy(100, 30.15)[0], 650, 1e-6, "窗口变窄：保持视中心，出了范围也不推");
    s.drag(500, 350, 520, 350); near(s.xy(100, 30.15)[0], 650, 1e-6, "往外拖不动");
    s.drag(500, 350, 490, 350); near(s.xy(100, 30.15)[0], 640, 1e-6, "往里拖跟手");
    s.drag(500, 350, 400, 350); near(s.xy(100, 30.15)[0], 540, 1e-6, "一路拖进范围");
    s.drag(500, 350, 800, 350); near(s.xy(100, 30.15)[0], 600, 1e-6, "再往外拖停在余量处");
    s.reflow({ w: 1000 }, 1000); near(s.xy(100, 30.15)[0], 650, 1e-6, "窗口变宽：照旧保持视中心");
    box(far(s, -9000, 0), [-100, null, null, null], "左"); box(far(s, 0, -9000), [-100, -100, null, null], "上");
    const b = bootPointer(tacWorld());   // 1500 px 见方
    box(far(b, 9000, 9000), [250, 175, null, null], "右下"); box(far(b, -9000, -9000), [null, null, 750, 525], "左上");
  });
  it("图幅拖偏了再开面板：图面不动，接着拖、滚都不弹——往里跟手，往外不动，走进范围之后照常停在余量处", () => {
    for (const [W, H, px] of [[1120, 748, 680], [1387, 806, 735], [1046, 616, 560], [1120, 748, 1500]] as const) for (const off of [120, 150, 300, 9000]) {
      const at = `${W}×${H} 图幅 ${px} px 拖偏 ${off}`, r = bootPointer(tacWorld(), { degPerPx: 0.3 / px }), left = (): number => r.xy(100, 30.15)[0];
      r.reflow({ w: W, h: H }, W + 1); r.drag(500, 350, 500 + off, 350, {}, 9);
      const x0 = left(); for (let k = 1; k <= 4; k++) r.reflow({ w: W - INSP * k / 4 });
      near(left(), x0, 1e-6, at + "：开检查器");
      const max = (): number => { const s = 0.3 / r.ctx.view.degPerPx; return W - INSP - 0.75 * Math.min(s, W - INSP); };   // 西图廓至多进到这里
      r.drag(500, 350, 505, 350); near(left(), Math.max(x0, Math.min(max(), x0 + 5)), 1e-6, at + "：往外 5 px");
      const x1 = left(); r.drag(500, 350, 492, 350); near(left(), x1 - 8, 1e-6, at + "：往里 8 px");
      const x = Math.max(left(), 0) + 60, lon = r.ll(x, 350)[0];
      for (const dy of [-100, -100, -100, 100, 100, 100]) { r.fire("wheel", x, 350, { deltaY: dy }); near(r.xy(lon, 30.15)[0], x, 1e-6, at + "：滚一格"); }
      r.drag(500, 350, -300, 350, {}, 9); r.drag(500, 350, 9000, 350, {}, 9); near(left(), max(), 1e-6, at + "：进了范围再往外");
    }
  });
  it("左边的抽屉一样：收着时把图幅拖到最左，展开之后往右拖 8 px 就走 8 px", () => {
    const r = bootPointer(tacWorld(), { degPerPx: 0.3 / 680 }), D = 264;
    r.reflow({ l: 56, w: 1384, h: 780 }, 1440); r.drag(500, 350, -9000, 350, {}, 9);
    const x0 = r.xy(100.3, 30.15)[0]; near(x0, 0.75 * 680, 1e-6, "前提：拖到头");
    for (let k = 1; k <= 4; k++) r.reflow({ l: 56 + D * k / 4, w: 1384 - D * k / 4 });
    near(r.xy(100.3, 30.15)[0], x0 - D, 1e-6, "展开：图面在页面上不动");
    r.drag(500, 350, 495, 350); near(r.xy(100.3, 30.15)[0], x0 - D, 1e-6, "往外不动");
    r.drag(500, 350, 508, 350); near(r.xy(100.3, 30.15)[0], x0 - D + 8, 1e-6);
  });
  it("换图与开图的取景不看刚才停在哪：上一张图拖在范围外，这一张照样钳进余量；加载页底下量到新尺寸也钳一次", () => {
    const r = bootPointer(tacWorld(), { degPerPx: 0.3 / 680 }), left = (): number => r.xy(100, 30.15)[0], out = { lon0: 99.8, lat0: 30.15 };
    r.reflow({ w: 1120, h: 748 }, 1440); r.drag(500, 350, 9000, 350, {}, 9); r.reflow({ w: 1120 - INSP }); near(left(), 610, 1e-6, "前提：拖到头又开了检查器");
    r.host.setView(out); near(left(), 610, 1e-6); r.host.setView(out, "fit"); near(left(), 1120 - INSP - 510, 1e-6);
    r.host.setView({ lon0: 100.1, lat0: 30.1 }, "center"); near(left(), (1120 - INSP - 680) / 2, 1e-6);
    r.reflow({ w: 1120 }); r.host.setView(out, "fit"); near(left(), 610, 1e-6);
    S.loadStageSig.value = { name: "图", step: 1 };
    try { r.reflow({ w: 1120 - INSP }); } finally { S.loadStageSig.value = null; }
    near(left(), 1120 - INSP - 510, 1e-6, "加载页底下");
  });
  it("跳到一个地方：看得见就不挪图，图幅装得下装不下都一样；看不见、贴着边的才飞过去，落在可见区正中", () => {
    for (const px of [600, 1500]) {
      const r = bootPointer(tacWorld(), { degPerPx: 0.3 / px }), k = r.ctx.view.degPerPx, go = (x: number, y: number): [number, number] => { const g = r.ll(x, y); r.host.flyTo(...g); return r.xy(...g); };
      for (const [x, y] of [[230, 80], [500, 350], [770, 600], [470, 30]]) assert.deepEqual(go(x, y).map(Math.round), [x, y], `图幅 ${px} px，看得见的 (${x}, ${y})`);
      const v = { ...r.ctx.view }; r.reflow({ w: 1000 - INSP });
      const u = r.xy(100.15, 30.15); r.host.flyTo(100.15, 30.15); assert.deepEqual(r.xy(100.15, 30.15), u, "检查器开着、它还露着");
      const g = r.ll(770, 350); r.host.flyTo(...g); near(r.xy(...g)[0], px > 1000 ? (1000 - INSP) / 2 : 420, 1e-6, "被检查器盖住的：飞到正中；整幅装得下时先守住图幅至多出去四分之一");
      r.reflow({ w: 1000 }); Object.assign(r.ctx.view, v);
      const edge = r.ll(995, 350); if (px > 1000) { r.host.flyTo(...edge); near(r.xy(...edge)[0], 500, 1e-6, "贴着边的"); }
      near(r.ctx.view.degPerPx, k, 1e-15, "不改缩放");
      r.host.flyTo(100.15, 30.15, 0.0001); near(r.xy(100.15, 30.15)[0], 500, 1e-6, "要放大的照样飞到正中"); near(r.ctx.view.degPerPx, 0.0001, 1e-12);
    }
    const r = bootPointer(tacWorld(), { degPerPx: 0.3 / 600 });
    r.drag(500, 350, 9000, 350, {}, 9); assert.ok(r.xy(100.29, 30.15)[0] > 1000, "前提：东边那一角出了可见区");
    r.host.flyTo(100.29, 30.15); near(r.xy(100.29, 30.15)[0], 500, 1e-6);
  });
  it("开着的图改了图幅：装得下的在新图幅上居中；没改图幅的重建不动相机", () => {
    const r = bootPointer(tacWorld(), { degPerPx: 0.0006 });
    r.host.setView({ lon0: 100.1, lat0: 30.12 });
    S.mutateWorld(w => { w.terrainOverrides = [{ lon: 100.1, lat: 30.1, step: 0.01, type: "hills" }] as never; }, { grid: true }); r.host.rebuildIfNeeded();
    near(r.ctx.view.lon0, 100.1, 1e-12);
    S.mutateWorld(w => { w.meta.bbox = { lonMin: 100, lonMax: 100.4, latMin: 30, latMax: 30.38 }; }, { grid: true }); r.host.rebuildIfNeeded();
    near(r.ctx.view.lon0, 100.2, 1e-9); near(r.ctx.view.lat0, 30.19, 1e-9);
  });
  it("球面图视野贴着 ±180°：图面不动，视心经度照旧折回一圈之内", () => {
    const r = bootPointer({ meta: { 名称: "球", worldModel: "sphere", terrain: "plain", mapKind: "strategic", relief: 0, erode: "none", bbox: { lonMin: -180, lonMax: 180, latMin: -60, latMax: 60 } }, nodes: [], factions: [], edges: [] }, { lon0: -179.9, lat0: 0, degPerPx: 0.05 });
    const g = r.ll(300, 200);
    r.reflow({ w: 1000 - INSP });
    assert.ok(r.ctx.view.lon0 > 170 && r.ctx.view.lon0 < 180, `视心 ${r.ctx.view.lon0}`);
    const q = r.ll(300, 200); near(((q[0] - g[0]) % 360 + 540) % 360 - 180, 0, 1e-9); near(q[1], g[1], 1e-9);
  });
  it("选中的对象会被检查器盖住：图面只挪到它露出来为止", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.23, 30.15)] })), x = r.xy(100.23, 30.15)[0];
    assert.ok(x > 1000 - INSP && x < 1000, "前提：它在检查器要占的那一条里");
    S.selSig.value = { kind: "node", id: "a" };
    for (let k = 1; k <= 4; k++) r.reflow({ w: 1000 - INSP * k / 4 });
    const x1 = r.xy(100.23, 30.15)[0];
    assert.ok(x1 < 1000 - INSP - 20 && x1 > 1000 - INSP - 100, `露在可见区右边沿内侧，实得 ${x1}`);
  });
  it("浏览器窗口变宽、加载页盖着：照旧保持视中心", () => {
    const r = bootPointer(tacWorld()), lon0 = r.ctx.view.lon0;
    r.reflow({ w: 1300 }, 1300); near(r.ctx.view.lon0, lon0, 1e-12);
    S.loadStageSig.value = { name: "图", step: 1 };
    try { r.reflow({ w: 1300 - INSP }); } finally { S.loadStageSig.value = null; }
    near(r.ctx.view.lon0, lon0, 1e-12);
  });
  it("开图时版面自己铺开（工具轨与抽屉、深链选中的对象让检查器滑出来）：视中心不动；之后收起检查器，图面不动", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.15, 30.15)] })), { lon0, lat0 } = r.ctx.view, paint = r.ctx.repaint;
    r.ctx.repaint = null;   // 页面刚起来：组件没挂上、帧循环没起
    const host = createHost(r.ctx), to = (l: number, w: number): void => { Object.assign(wrap, { l, w }); host.resize(); };
    to(0, 1440);
    S.selSig.value = { kind: "node", id: "a" };
    r.ctx.repaint = paint;
    to(320, 1120);
    for (let k = 1; k <= 4; k++) to(320, 1120 - INSP * k / 4);
    near(r.ctx.view.lon0, lon0, 1e-12); near(r.ctx.view.lat0, lat0, 1e-12);
    const x = r.xy(100.12, 30.12)[0];
    S.selSig.value = null;
    for (let k = 3; k >= 0; k--) to(320, 1120 - INSP * k / 4);
    near(r.xy(100.12, 30.12)[0], x, 1e-6);
  });
  it("换图时上一张图的检查器在加载页底下收起，加载页撤了才量到新尺寸：视中心还是不动", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.15, 30.15)] }));
    S.selSig.value = { kind: "node", id: "a" }; r.reflow({ w: 1000 - INSP });
    S.loadStageSig.value = { name: "图", step: 1 };
    try { S.selSig.value = null; r.host.setView({ lon0: 100.14, lat0: 30.15 }); } finally { S.loadStageSig.value = null; }
    r.reflow({ w: 1000 });
    near(r.ctx.view.lon0, 100.14, 1e-12);
  });
});

describe("选中部队的手柄压在别的东西上：没拖开就松手，算点了底下那个", () => {
  /* 同一上级三支，牌面在兵力加权中心、压着 a；b 在它正东 25 px，箭头朝西（正北 0°、顺时针 270°）时手柄正落在牌面上 */
  const org = (over: object): object[] => [unit("a", 100.15, 30.15, { org: "一军", strength: 90000 }), unit("b", 100.155, 30.15, { org: "一军", strength: 20, ...over }), unit("c", 100.15, 30.1535, { org: "一军", strength: 10 })];
  const badge = (r: PointerRig): [number, number] => { const lay = layoutUnits(r.host.cam(), r.ctx.meta, r.world(), 0); assert.equal(lay.stacks.length, 1, "前提：并成一个牌面"); return [lay.stacks[0].x, lay.stacks[0].y]; };
  const id = (): unknown => (sel() as { id?: string } | null)?.id;
  for (const tool of ["draw", "units"] as const) it(`朝向手柄压着一摞的牌面（${tool === "draw" ? "绘" : "军"}）：连点照样轮着选中；拖开了才是转朝向`, () => {
    const r = bootPointer(tacWorld({ units: org({ track: [{ t: 0, lon: 100.155, lat: 30.15, facing: 270 }] }) }, { markPx: 9 })); S.setRailTool(tool);
    const [x, y] = badge(r), seq: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      if (id() === "b") assert.ok(pickFacingHandle(r.host.cam(), r.ctx.meta, r.world(), 0, x, y, "b", new Set(["b"])), "前提：手柄就在光标下");
      r.click(x, y); seq.push(id());
    }
    assert.deepEqual(seq, ["a", "b", "c", "a"]);
    assert.equal(undoSteps(), 0);
    S.selSig.value = { kind: "unit", id: "b" };
    r.move(x, y); r.down(x, y); r.move(x + 25, y - 60);
    assert.notEqual(r.world().units![1].track![0].facing, 270);
    r.move(x, y); r.up(x, y);
    assert.equal(id(), "b", "拖过了：松手落在牌面上也不算点击"); assert.equal(undoSteps(), 1);
  });
  it("视野圈的半径手柄压着牌面、火力圈的压着地点也一样；底下是空地就什么都不发生", () => {
    const km = 0.012 * 111.19, r = bootPointer(tacWorld({ units: org({}).concat(unit("g", 100.162, 30.15, { vision: km })), nodes: [city("n", 100.2, 30.2, { ranges: [{ km: 3 }] }), city("m", 100.2 + 3 / 111.19, 30.2)] }, { markPx: 9 })); S.setRailTool("draw");
    S.layersSig.value = { ...S.layersSig.value, ranges: true, vision: true };
    const w0 = JSON.stringify(r.world()), [x, y] = badge(r);
    S.selSig.value = { kind: "unit", id: "g" }; r.move(x, y); assert.equal(r.cursor(), "ew-resize", "前提：手柄就在光标下");
    r.click(x, y); assert.equal(id(), "a");
    S.selSig.value = { kind: "node", id: "n" };
    const h = r.xy(100.2 + 3 / 111.19, 30.2); r.move(...h); assert.equal(r.cursor(), "ew-resize", "前提：手柄就在光标下");
    r.click(...h); assert.equal(id(), "m");
    S.selSig.value = { kind: "node", id: "n" }; S.mutateWorld(w => { w.nodes = w.nodes.filter(q => q.id !== "m"); });
    r.click(...h); assert.equal(id(), "n");
    S.undoWorld(); assert.equal(JSON.stringify(r.world()), w0);
  });
});

describe("览态双击：空白处才放大", () => {
  const dbl = (r: PointerRig, x: number, y: number, o: object = {}): void => { r.click(x, y, o); r.click(x, y, o); r.fire("dblclick", x, y, o); };
  it("双击落在部队、地点、作战线、连线上只是点了两下（一摞照样轮换），缩放不动；空白处与图廓外的纸上照旧", () => {
    const r = bootPointer(tacWorld({ units: [unit("a", 100.12, 30.12, { strength: 3000 }), unit("b", 100.12, 30.12)], nodes: [city("n", 100.18, 30.12)], ops: [{ kind: "trail", pts: [[100.12, 30.18], [100.18, 30.18]] }], edges: [{ type: "river", from: "", to: "", pts: [[100.12, 30.2], [100.18, 30.2]] }] }));
    const v = { ...r.ctx.view };
    dbl(r, ...r.xy(100.12, 30.12)); assert.deepEqual(sel(), { kind: "unit", id: "b" });
    for (const [lon, lat] of [[100.18, 30.12], [100.15, 30.18], [100.15, 30.2]] as const) { dbl(r, ...r.xy(lon, lat)); dbl(r, ...r.xy(lon, lat), { shiftKey: true }); }
    assert.deepEqual({ ...r.ctx.view }, v);
    dbl(r, ...r.xy(100.15, 30.15)); near(r.ctx.view.degPerPx, v.degPerPx * 0.62, 1e-12);
    r.host.setView({ lon0: 100, lat0: 30.15, degPerPx: 0.0002 });
    dbl(r, 200, 350); near(r.ctx.view.degPerPx, 0.0002 * 0.62, 1e-12, "点过对象之后再双击纸上");
  });
  it("第一下点中、检查器滑开把图面挪走，第二下落了空：还是不放大", () => {
    const r = bootPointer(tacWorld({ nodes: [city("n", 100.23, 30.15)] })), [x, y] = r.xy(100.23, 30.15), dpp = r.ctx.view.degPerPx;
    r.click(x, y); assert.deepEqual(sel(), { kind: "node", id: "n" });
    r.reflow({ w: 1000 - 146 }); assert.ok(r.xy(100.23, 30.15)[0] < x - 20, "前提：地点从光标下挪开了");
    r.click(x, y); r.fire("dblclick", x, y);
    assert.equal(r.ctx.view.degPerPx, dpp);
  });
});

describe("光标形状跟着手里的工具与光标下的东西走", () => {
  it("悬在地点上时用键盘换工具：手型当场收掉；挪到空处也没有", () => {
    const r = bootPointer(tacWorld({ nodes: [city("n", 100.15, 30.15)] })), p = r.xy(100.15, 30.15);
    for (const k of ["4", "3", "2"]) {
      r.key("1"); r.move(...p); assert.equal(r.cursor(), "pointer");
      r.key(k); assert.equal(r.cursor(), "", `按 ${k}`);
      r.move(p[0] + 150, p[1]); assert.equal(r.cursor(), "");
    }
    r.key("1"); r.move(...p); r.move(p[0] + 150, p[1]); assert.equal(r.cursor(), "");
  });
  it("悬在圈手柄上时换到涂域：不留拖动光标；按着空格换工具，平移的手型还在", () => {
    const r = bootPointer(tacWorld({ nodes: [city("n", 100.15, 30.15, { ranges: [{ km: 3 }] })] })), h = r.xy(100.15 + 3 / 111.19, 30.15); S.setRailTool("draw");
    S.layersSig.value = { ...S.layersSig.value, ranges: true }; S.selSig.value = { kind: "node", id: "n" };
    r.move(...h); assert.equal(r.cursor(), "ew-resize");
    S.pickEditSub("paint"); assert.equal(r.cursor(), ""); r.move(h[0] + 40, h[1]); assert.equal(r.cursor(), "");
    r.key(" "); r.key("1"); assert.equal(r.cursor(), "grab"); r.move(...r.xy(100.15, 30.15)); assert.equal(r.cursor(), "grab");
  });
});

describe("布景：看不见的点不中、框不进", () => {
  const strat = { meta: { 名称: "略", worldModel: "sphere", planetRadiusKm: 6371, terrain: "plain", mapKind: "strategic", relief: 0, erode: "none", bbox: { lonMin: 90, lonMax: 130, latMin: 20, latMax: 50 } }, nodes: [], factions: [], edges: [] };
  it("战略图整幅看时，生态笔刷出来的树细得没画：在林子里照样拉得出框、点不到也挪不动它们；放大到画出来就点得中", () => {
    const r = bootPointer(structuredClone(strat), { degPerPx: 0.047 });
    S.setRailTool("draw"); S.pickEditSub("terrain"); S.terrainAxisSig.value = "eco"; S.paintTerrainSig.value = "plain/forest"; S.brushSizeSig.value = 8;
    r.drag(400, 300, 600, 300, {}, 20);
    const trees = structuredClone(r.world().decor!), at = JSON.stringify(trees);
    assert.ok(trees.length > 10, "前提：落下了一片印章");
    S.pickEditSub("select");
    if (S.editSubSig.value !== "select") S.editSubSig.value = "select";
    for (let x = 400; x <= 600; x += 10) { r.click(x, 300); assert.equal(sel(), null, `点 (${x}, 300)`); }
    r.move(500, 300); r.down(500, 300); r.move(580, 360);
    assert.ok(r.ptr.boxSel?.moved, "拉出了框");
    r.up(580, 360);
    assert.equal(sel(), null, "框里没有看得见的东西");
    assert.equal(JSON.stringify(r.world().decor), at);
    r.host.setView({ lon0: trees[0].lon, lat0: trees[0].lat, degPerPx: 0.004 });
    r.click(...r.xy(trees[0].lon, trees[0].lat));
    assert.equal(sel()?.kind, "decor", "画出来了：点得中");
    S.selSig.value = null;
    r.drag(300, 200, 700, 500, { shiftKey: true });
    assert.ok(((sel() as { decorIds?: string[] } | null)?.decorIds || []).length > 0, "也框得进");
  });
  it("布景橡皮不擦没画出来的：缩到看不见时扫过去一棵不少，放大到画出来就擦得掉", () => {
    const decor = Array.from({ length: 9 }, (_, i) => ({ id: "d" + i, kind: "tree", lon: 110 + i * 0.01, lat: 35, size: 0.2 }));
    const r = bootPointer({ ...structuredClone(strat), decor }, { degPerPx: 0.047 });
    r.host.setView({ lon0: 110, lat0: 35, degPerPx: 0.047 });
    S.setRailTool("draw"); S.pickEditSub("decor"); S.brushEraseSig.value = true;
    r.drag(380, 300, 420, 300);
    assert.equal(r.world().decor!.length, 9);
    r.host.setView({ lon0: 110, lat0: 35, degPerPx: 0.0005 });
    const [x, y] = r.xy(110, 35);
    r.drag(x - 20, y, x + 20, y);
    assert.ok(r.world().decor!.length < 9);
    S.brushEraseSig.value = false;
  });
  it("自定义印章：位图解码之前没画，点不中；解码了按画出来的体判", () => {
    class FakeImage { src = ""; complete = false; naturalWidth = 0; }
    const made: FakeImage[] = [];
    (globalThis as unknown as Record<string, unknown>).Image = class extends FakeImage { constructor() { super(); made.push(this); } };
    const r = bootPointer(tacWorld({ assets: [{ id: "x", 名称: "旗", src: "data:image/png;base64,AA", w: 10, h: 10 }], decor: [{ id: "d", kind: "img:x", lon: 100.15, lat: 30.15, size: 2 }, { id: "lost", kind: "img:none", lon: 100.2, lat: 30.15, size: 2 }] }));
    S.setRailTool("draw");
    const [x, y] = r.xy(100.15, 30.15);
    r.click(x, y - 4); assert.equal(sel(), null);
    for (const im of made) Object.assign(im, { complete: true, naturalWidth: 10 });
    r.click(x, y - 4); assert.deepEqual(sel(), { kind: "decor", id: "d" });
    r.click(...r.xy(100.2, 30.15)); assert.equal(sel(), null, "图里没有这张位图：画不出来，也点不中");
  });
});

describe("拖单个对象：跟着光标走多少挪多少，不先跳到光标处", () => {
  const drawn = (r: PointerRig, id: string): [number, number] => {
    const w = r.world(), o = w.nodes.find(n => n.id === id) || w.decor?.find(d => d.id === id) || w.units!.find(u => u.id === id)!.track![0];
    return r.xy(o.lon, o.lat);
  };
  for (const [名, over, lon, lat, dx, dy, degPerPx] of [
    ["有阵位的部队，抓着阵位一头", { units: [unit("o", 100.15, 30.15, { frontKm: 6, depthKm: 3, facing: 0 })] }, 100.15, 30.15, 110, -40, 0.0002],
    ["地点，抓着记号边上", { nodes: [city("o", 100.15, 30.15)] }, 100.15, 30.15, 9, 5, 0.0002],
    ["大印章，抓着顶尖", { decor: [{ id: "o", kind: "peak", lon: 100.15, lat: 30.15, size: 2.5 }] }, 100.15, 30.15, 0, -30, 0.00004]
  ] as const) it(名, () => {
    const r = bootPointer(tacWorld(over), { degPerPx }); S.setRailTool("draw");
    const [x, y] = r.xy(lon, lat);
    r.drag(x + dx, y + dy, x + dx + 12, y + dy + 6);
    const [x1, y1] = drawn(r, "o"), eps = 6e-5 / degPerPx + 0.1;   // 坐标存四位小数
    near(x1, x + 12, eps, "横"); near(y1, y + 6, eps, "纵");
  });
  it("按下时检查器正在滑开也一样；拖到图廓外停在图廓上，再拖回来还在手里", () => {
    const r = bootPointer(tacWorld({ units: [unit("o", 100.05, 30.15)] })); S.setRailTool("draw");
    const [x, y] = r.xy(100.05, 30.15);
    r.move(x, y); r.down(x, y);
    r.reflow({ w: 854 }); r.move(x + 5, y); r.reflow({ w: 708 });
    near(drawn(r, "o")[0], x + 5, 0.6);
    r.host.setView({ lon0: 100, lat0: 30.15 });
    const [ex] = r.xy(100, 30.15);
    r.move(ex - 100, y); assert.equal(r.world().units![0].track![0].lon, 100);
    r.move(ex + 40, y); r.up(ex + 40, y);
    near(r.world().units![0].track![0].lon, 100 + 40 * 0.0002, 2e-4);
  });
});

describe("拖着或画着的时候按键", () => {
  const two = { nodes: [city("a", 100.1, 30.1), city("b", 100.15, 30.2)] };
  const lons = (r: PointerRig): number[] => r.world().nodes.map(n => n.lon);
  for (const [名, press] of [["Ctrl+Z", (r: PointerRig) => r.key("z", { ctrlKey: true })], ["Esc", (r: PointerRig) => r.key("Escape")]] as const) {
    it(`${名}＝这一拖作罢：回到起手前、选中还在、不多不少一步撤销，左键没松接着动也不再写`, () => {
      const r = bootPointer(tacWorld(two)); S.setRailTool("draw");
      const [xa, ya] = r.xy(100.1, 30.1), [xb, yb] = r.xy(100.15, 30.2);
      r.drag(xa, ya, xa + 40, ya);
      const after = lons(r);
      r.move(xb, yb); r.down(xb, yb); r.move(xb + 40, yb); assert.notDeepEqual(lons(r), after);
      press(r);
      assert.deepEqual(lons(r), after);
      assert.deepEqual(sel(), { kind: "node", id: "b" });
      r.move(xb + 80, yb); r.up(xb + 80, yb);
      assert.deepEqual(lons(r), after);
      r.key("z", { ctrlKey: true });
      assert.deepEqual(lons(r), [100.1, 100.15], "撤的是前一次拖动");
      assert.equal(S.canUndoSig.value, false);
    });
    it(`${名}：涂到一半作罢，上一笔还在，接着动不会把整笔写回来`, () => {
      const r = bootPointer(tacWorld({ factions: [{ id: "f", 名称: "红", color: "#cc3333" }] }));
      S.setRailTool("draw"); S.pickEditSub("paint"); S.paintFactionSig.value = "f";
      r.drag(300, 300, 400, 300);
      const one = JSON.stringify(r.world().factions[0].paint);
      r.move(300, 450); r.down(300, 450); r.move(400, 450);
      assert.notEqual(JSON.stringify(r.world().factions[0].paint), one);
      press(r); r.move(420, 450); r.up(420, 450);
      assert.equal(JSON.stringify(r.world().factions[0].paint), one);
      r.key("z", { ctrlKey: true });
      assert.equal(r.world().factions[0].paint, undefined);
    });
    it(`${名}：地貌笔画到一半作罢，涂改与网格都回到起笔前`, () => {
      const r = bootPointer(tacWorld()); S.setRailTool("draw"); S.pickEditSub("terrain"); S.paintTerrainSig.value = "hills";
      r.move(300, 300); r.down(300, 300); r.move(400, 300);
      assert.ok(r.world().terrainOverrides.length > 0);
      press(r); r.host.rebuildIfNeeded();
      assert.equal(r.world().terrainOverrides.length, 0);
      const c = r.ll(350, 300), G = r.ctx.grid!;
      assert.equal(G.cells[Math.floor((c[1] - G.bb.latMin) / G.step)][Math.floor((c[0] - G.bb.lonMin) / G.step)], "plain");
      r.up(400, 300);
      assert.equal(S.canUndoSig.value, false);
    });
  }
  it("别的快捷键不理：换工具、拨相位、播放都等松手；笔刷大小与橡皮照常", () => {
    const r = bootPointer(tacWorld({ units: [unit("u", 100.1, 30.1)] }, { phases: [{ t: 0, 名称: "一" }, { t: 2, 名称: "二" }] })); S.setRailTool("draw");
    const [x, y] = r.xy(100.1, 30.1);
    r.move(x, y); r.down(x, y); r.move(x + 30, y);
    r.key("1"); r.key("PageDown"); r.key("p"); r.key("Delete");
    r.move(x + 40, y); r.up(x + 40, y);
    assert.deepEqual([S.modeSig.value, S.yearSig.value, S.playingSig.value], ["edit", 0, false]);
    assert.deepEqual(r.world().units!.map(u => u.track!.length), [1]);
    S.pickEditSub("terrain"); S.brushSizeSig.value = 4;
    r.move(300, 300); r.down(300, 300); r.key("]"); r.key("e"); r.up(300, 300);
    assert.deepEqual([S.brushSizeSig.value, S.brushEraseSig.value], [5, true]);
  });
  it("框选、连线、画河途中按 Esc 都作罢；松手什么都不成交", () => {
    let r = bootPointer(tacWorld(two)); S.setRailTool("draw");
    r.down(100, 100); r.move(900, 650); r.key("Escape"); assert.equal(r.ptr.boxSel, null); r.up(900, 650);
    assert.equal(sel(), null);
    S.pickEditSub("link");
    const a = r.xy(100.1, 30.1), b = r.xy(100.15, 30.2);
    r.move(...a); r.down(...a); r.move((a[0] + b[0]) / 2, a[1]); r.key("Escape"); r.up(...b);
    assert.deepEqual([r.world().edges.length, S.linkFromSig.value], [0, null]);
    r = bootPointer(tacWorld()); S.setRailTool("draw"); S.pickEditSub("link"); S.pickLinkType("river");
    r.down(300, 300); for (let i = 1; i < 10; i++) r.move(300 + i * 20, 300);
    r.key("z", { ctrlKey: true }); r.up(480, 300);
    assert.equal(r.world().edges.length, 0);
  });
});

describe("框选部队按画出来的记号", () => {
  it("一摞、军级记号：框到牌面＝整摞都选中；框住牌面底下某一支的真实位置、没框到牌面＝不选", () => {
    /* 同一上级四支散开约 40 px，牌面在兵力加权中心 */
    const at = [[100.15, 30.15, 9000], [100.158, 30.15, 500], [100.15, 30.158, 500], [100.142, 30.15, 500]] as const;
    const r = bootPointer(tacWorld({ units: at.map(([lon, lat, n], i) => unit("u" + i, lon, lat, { org: "第一军", strength: n })) }, { markPx: 16 })); S.setRailTool("units");
    const [x, y] = r.xy(100.15, 30.15);
    r.drag(x - 14, y - 14, x + 14, y + 14, { shiftKey: true });
    assert.deepEqual((sel() as { unitIds?: string[] }).unitIds!.slice().sort(), ["u0", "u1", "u2", "u3"]);
    S.selSig.value = null;
    const [x1, y1] = r.xy(100.158, 30.15);
    r.drag(x1 - 10, y1 - 10, x1 + 10, y1 + 10, { shiftKey: true });
    assert.equal(sel(), null, "那里什么记号都没画");
  });
  it("沿前沿线挪开的记号按挪开后的位置判", () => {
    const r = bootPointer(tacWorld({ units: [unit("a", 100.15, 30.15, { frontKm: 6, depthKm: 1, facing: 0, strength: 9000 }), unit("b", 100.15, 30.1495, { frontKm: 6, depthKm: 1, facing: 0 })] }, { markPx: 16 })); S.setRailTool("units");
    const lay = layoutUnits(r.host.cam(), r.ctx.meta, r.world(), 0), b = lay.singles.find(s => s.u.id === "b")!, [bx, by] = markAt(b);
    assert.ok(Math.abs(bx - b.x) > 20, "前提：小的那支让开了");
    r.drag(bx - 12, by - 12, bx + 12, by + 12, { shiftKey: true });
    assert.deepEqual((sel() as { unitIds?: string[] } | null)?.unitIds, ["b"]);
  });
});

describe("空笔不占撤销，也不清掉重做", () => {
  it("撤销几步之后橡皮在空处点一下：重做还在", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.1, 30.1)] })); S.setRailTool("draw");
    const [x, y] = r.xy(100.1, 30.1);
    r.drag(x, y, x + 30, y);
    r.key("z", { ctrlKey: true });
    S.pickEditSub("decor"); S.brushEraseSig.value = true;
    r.click(700, 600);
    assert.deepEqual([S.canUndoSig.value, S.canRedoSig.value], [false, true]);
    r.key("y", { ctrlKey: true });
    near(r.world().nodes[0].lon, 100.106, 1e-9);
  });
});

describe("看得见的都点得中，悬停与点击报的是同一个", () => {
  const road = { type: "road", from: "a", to: "b", 名称: "大道" };
  const ends = [city("a", 100.1, 30.1), city("b", 100.2, 30.1)];
  it("布景工具右键删单个：同 Delete 一样出回执、清掉对它的选中", () => {
    const r = bootPointer(tacWorld({ decor: [{ id: "d", kind: "peak", lon: 100.15, lat: 30.15, size: 2.5 }] }), { degPerPx: 0.00004 });
    S.setRailTool("draw"); S.selSig.value = { kind: "decor", id: "d" }; S.pickEditSub("decor");
    r.fire("contextmenu", ...r.xy(100.15, 30.15), { button: 2 });
    assert.deepEqual([r.world().decor!.length, sel(), S.toastSig.value?.text, S.toastSig.value?.undo], [0, null, "已删除布景", true]);
  });
  it("补给线压在道路上：浮签说的是补给线，点下去选中的也是它；没有线的地方照旧说道路", () => {
    const r = bootPointer(tacWorld({ nodes: ends, edges: [road], factions: [{ id: "f", 名称: "红<军>", color: "#cc3333" }], ops: [{ id: "o", kind: "supply", side: "f", label: "粮道", pts: [[100.14, 30.1], [100.18, 30.1]] }] }));
    r.move(...r.xy(100.16, 30.1));
    assert.match(r.tip(), /粮道.*补给线.*红&lt;军&gt;/); assert.equal(r.cursor(), "pointer");
    r.click(...r.xy(100.16, 30.1)); assert.equal(S.opSelSig.value, "o");
    r.move(...r.xy(100.12, 30.1)); assert.match(r.tip(), /大道/);
  });
  it("部队的浮签：阵营与上级是当刻的，不是出场时的（单支、一摞都一样）", () => {
    const late = { faction: "f", org: "一军" }, turned = (id: string, lon: number): object => unit(id, lon, 30.15, { ...late, track: [{ t: 0, lon, lat: 30.15 }, { t: 10, lon, lat: 30.15, faction: "g", org: "二军" }] });
    const r = bootPointer(tacWorld({ factions: [{ id: "f", 名称: "红", color: "#cc3333" }, { id: "g", 名称: "蓝", color: "#3333cc" }], units: [turned("p", 100.15), turned("q", 100.1502), turned("s", 100.1)] }));
    for (const [T, 阵营, 上级] of [[5, "红", "一军"], [12, "蓝", "二军"]] as const) {
      S.yearSig.value = T;
      r.move(...r.xy(100.1, 30.15)); assert.match(r.tip(), new RegExp(`<b>s</b>.*${阵营}`));
      const k = layoutUnits(r.host.cam(), r.ctx.meta, r.world(), T).stacks[0];
      r.move(k.x, k.y); assert.match(r.tip(), new RegExp(`<b>${上级}</b> ×2 · ${阵营}`));
    }
  });
  it("「军」工具里：画出来的线点得中、别的对象也选得上，点空处两套选中都清", () => {
    const r = bootPointer(tacWorld({ nodes: ends, edges: [{ ...road, id: "r" }], ops: [{ id: "o", kind: "trail", pts: [[100.12, 30.18], [100.18, 30.18]] }] })); S.setRailTool("units");
    r.click(...r.xy(100.15, 30.18)); assert.equal(S.opSelSig.value, "o");
    r.click(200, 600); assert.deepEqual([sel(), S.opSelSig.value], [null, null]);
    r.click(...r.xy(100.1, 30.1)); assert.deepEqual(sel(), { kind: "node", id: "a" });
    r.click(...r.xy(100.15, 30.1)); assert.deepEqual(sel(), { kind: "edge", id: "r" });
  });
  it("选中的在时段外也画着：再点它还是它，不会清掉；没选中的时段外对象照旧点不中", () => {
    const r = bootPointer(tacWorld({ nodes: [city("old", 100.15, 30.15, { until: 0 })], ops: [{ id: "o", kind: "trail", pts: [[100.12, 30.2], [100.18, 30.2]], until: 0 }] })); S.setRailTool("draw");
    r.click(...r.xy(100.15, 30.15)); assert.equal(sel(), null);
    r.click(...r.xy(100.15, 30.2)); assert.equal(S.opSelSig.value, null);
    S.selSig.value = { kind: "node", id: "old" };
    r.click(...r.xy(100.15, 30.15)); assert.deepEqual(sel(), { kind: "node", id: "old" });
    S.selectOp("o"); S.setRailTool("browse"); S.selectOp("o");
    r.click(...r.xy(100.15, 30.2)); assert.equal(S.opSelSig.value, "o");
  });
  it("战略图上朝向箭头没有拖动手柄（动向列表里没有朝向一格，拖出来清不掉）；战术图照旧", () => {
    const u = unit("u", 100.15, 30.15, { track: [{ t: 0, lon: 100.15, lat: 30.15, facing: 90 }] });
    for (const [mapKind, on] of [["strategic", false], ["tactical", true]] as const) {
      const r = bootPointer(tacWorld({ units: [u] }, { mapKind })); S.setRailTool("draw"); S.selSig.value = { kind: "unit", id: "u" };
      const a = spotArrow(r.host.cam(), r.ctx.meta, layoutUnits(r.host.cam(), r.ctx.meta, r.world(), 0).singles[0], 0, true)!, [hx, hy] = facingHandlePx(a);
      r.move(hx, hy); assert.equal(r.cursor(), on ? "grab" : "", mapKind);
      r.drag(hx, hy, hx, hy - 60);
      assert.equal(r.world().units![0].track![0].facing === 90, !on, mapKind);
    }
  });
});

describe("缩放与平移", () => {
  it("拖着平移时滚轮或＋－缩放：接着拖，光标下还是那块地", () => {
    for (const zoom of [(r: PointerRig) => r.fire("wheel", 710, 350, { deltaY: -100, deltaMode: 0 }), (r: PointerRig) => { r.key("+"); }]) {
      const r = bootPointer(tacWorld());
      r.move(700, 350); r.down(700, 350); r.move(710, 350);
      zoom(r);
      const g = r.ll(710, 350);
      r.move(716, 352);
      const p = r.xy(...g); near(p[0], 716, 0.01); near(p[1], 352, 0.01);
      r.up(716, 352);
      assert.equal(sel(), null);
    }
  });
  it("检查器还在滑开时就按下拖图：画面不跳；手抖一点就松手照样算点击", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.15, 30.15)] })), [x, y] = r.xy(100.15, 30.15);
    r.click(x, y); r.reflow({ w: 900 });
    r.move(600, 300); r.down(600, 300);
    const g = r.ll(600, 300);
    r.move(610, 300); r.reflow({ w: 708 }); r.move(620, 305);
    const p = r.xy(...g); near(p[0], 620, 0.01); near(p[1], 305, 0.01);
    r.up(620, 305);
    r.reflow({ w: 1000 }); S.selSig.value = null;
    const [x1, y1] = r.xy(100.15, 30.15);
    r.move(x1, y1); r.down(x1, y1); r.reflow({ w: 850 }); r.move(x1 + 1, y1); r.up(x1 + 1, y1);
    assert.deepEqual(sel(), { kind: "node", id: "a" });
  });
  it("带 Ctrl / Alt / Meta 的字母、方向键与＋－交还浏览器；不带的照常", () => {
    const r = bootPointer(tacWorld()), v = { ...r.ctx.view };
    for (const [k, o] of [["s", { ctrlKey: true }], ["d", { ctrlKey: true }], ["a", { metaKey: true }], ["ArrowLeft", { altKey: true }], ["=", { ctrlKey: true }], ["-", { ctrlKey: true }]] as const) {
      assert.equal(r.key(k, o), false, k); assert.deepEqual({ ...r.ctx.view }, v, k);
    }
    r.key("d"); assert.ok(r.ctx.view.lon0 > v.lon0);
    r.key("+"); assert.ok(r.ctx.view.degPerPx < v.degPerPx);
  });
  it("滚轮按滚了多少缩放：鼠标一格手感不变，触控板的小步是小步，横向滚动不缩放", () => {
    const r = bootPointer(tacWorld());
    const k = (deltaY: number, o: object = {}): number => { r.host.setView({ lon0: 100.15, lat0: 30.15, degPerPx: 0.0002 }); r.fire("wheel", 500, 350, { deltaX: 0, deltaY, deltaMode: 0, ...o }); return r.ctx.view.degPerPx / 0.0002; };
    near(k(-100), 0.85, 1e-9); near(k(100), 1.18, 1e-9); near(k(-120), 0.85, 1e-9); near(k(-3, { deltaMode: 1 }), 0.85, 1e-9, "按行报的一格");
    assert.equal(k(0, { deltaX: 40 }), 1);
    const s = k(-4); assert.ok(s < 1 && s > 0.97, `小步 ${s}`);
    near(k(-20, { ctrlKey: true }), Math.exp(-0.2) < 0.85 ? 0.85 : Math.exp(-0.2), 1e-9); near(k(-5, { ctrlKey: true }), Math.exp(-0.05), 1e-3, "双指捏合跟着手指");
  });
  it("Alt+滚轮改笔刷：鼠标一格一档，触控板攒够一格才走一档，横向不动", () => {
    const r = bootPointer(tacWorld()); S.setRailTool("draw"); S.pickEditSub("terrain"); S.brushSizeSig.value = 5;
    const w = (deltaY: number, deltaX = 0): void => r.fire("wheel", 500, 350, { deltaX, deltaY, deltaMode: 0, altKey: true });
    w(-100); assert.equal(S.brushSizeSig.value, 6);
    w(0, 50); assert.equal(S.brushSizeSig.value, 6);
    for (let i = 0; i < 5; i++) w(8);
    assert.equal(S.brushSizeSig.value, 6); w(12); assert.equal(S.brushSizeSig.value, 5);
  });
});

describe("焦点停在控件上时的快捷键", () => {
  const on = (type: string, tagName = "INPUT") => ({ target: { tagName, type, getAttribute: () => null } });
  it("滑杆、勾选框、下拉：只让出它们自己用的键，其余照常；打字的框整个让位", () => {
    const r = bootPointer(tacWorld()); S.setRailTool("draw"); S.pickEditSub("terrain"); S.brushSizeSig.value = 5;
    for (const t of [on("range"), on("checkbox"), on("", "SELECT")]) {
      S.brushEraseSig.value = false; r.key("e", t); assert.equal(S.brushEraseSig.value, true);
      const v = { ...r.ctx.view };
      for (const k of ["ArrowLeft", "ArrowUp", " ", "PageDown"]) assert.equal(r.key(k, t), false, k);
      assert.deepEqual({ ...r.ctx.view }, v);
    }
    r.key("]", on("range")); assert.equal(S.brushSizeSig.value, 6);
    for (const t of [on("text"), on("number"), on("", "TEXTAREA")]) { r.key("1", t); r.key("]", t); assert.deepEqual([S.modeSig.value, S.brushSizeSig.value], ["edit", 6]); }
    r.key("1", on("range")); assert.equal(S.modeSig.value, "browse");
  });
  it("检查器表单里的格：没有未存的字＝Ctrl+Z / Ctrl+Y 归世界，框里跟着变，浏览器不再撤那一格；敲着没存＝归浏览器", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.1, 30.1)] })), name = (): string => r.world().nodes[0].名称!, ctrl = { ctrlKey: true };
    for (const tag of ["INPUT", "TEXTAREA"]) {
      const f = { ...on("text", tag).target, id: "f", value: name(), defaultValue: name(), closest: () => null }, root = { contains: (x: unknown) => x === f, querySelector: () => f, querySelectorAll: () => [f] };
      const live = liveForm(() => root as never, q => S.commitEdit("node", w => w.nodes[0], n => { n.名称 = q.val("f")!; })), off = enroll(live), ev = { target: f } as never;
      const type = (v: string): void => { f.value = v; live.onInput(ev); }, draw = (): void => { f.defaultValue = name(); live.sync(); }, key = (k: string, o: object = ctrl): boolean => { const p = r.key(k, { target: f, ...o }); draw(); return p; };
      type("甲"); live.onChange(ev); draw();
      assert.equal(key("z"), true); assert.deepEqual([name(), f.value], ["a", "a"], "刚存过");
      assert.equal(key("y"), true); assert.deepEqual([name(), f.value], ["甲", "甲"]);
      key("z"); assert.equal(key("Z", { ctrlKey: true, shiftKey: true }), true); assert.equal(name(), "甲");
      type("乙"); assert.deepEqual([key("z"), key("y")], [false, false]); assert.deepEqual([name(), f.value], ["甲", "乙"], "敲着没存");
      type("甲"); assert.equal(key("z"), true); assert.deepEqual([name(), f.value], ["a", "a"], "敲回原样");
      assert.equal(key("a"), false, "别的键照旧让位");
      off();
      assert.equal(key("z"), false, "表单之外的格整个让位");
    }
  });
});

describe("取样与落章", () => {
  it("涂域 Alt+点：先取此刻看得见的那一层，此刻没有才退到别的时段", () => {
    const cells: number[][] = []; for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) cells.push([100.15 + i * 0.0005, 30.15 + j * 0.0005]);
    const f = (id: string, over: object): object => ({ id, 名称: id, color: "#cc3333", paint: [{ cells, ...over }] });
    const r = bootPointer(tacWorld({ factions: [f("旧主", { until: 3 }), { ...f("新主", {}), paint: [{ cells: [] }, { cells, since: 3 }] }] })); S.setRailTool("draw"); S.pickEditSub("paint");
    const pick = (T: number): unknown[] => { S.yearSig.value = T; S.paintFactionSig.value = null; r.click(...r.xy(100.15, 30.15), { altKey: true }); return [S.paintFactionSig.value, S.paintLayerSig.value]; };
    assert.deepEqual(pick(5), ["新主", 1]);
    assert.deepEqual(pick(1), ["旧主", 0]);
    S.mutateWorld(w => { w.factions[1].paint![1].until = 4; });
    assert.deepEqual(pick(5), ["旧主", 0], "此刻谁都没有：退到全部层");
  });
  it("自定义印章不在「常用」里、图里也没有：不落、不占撤销、给一句话；图里还有就照落", () => {
    const r = bootPointer(tacWorld()); S.setRailTool("draw"); S.pickEditSub("decor"); S.decorKindSig.value = "img:gone";
    r.drag(400, 300, 500, 300);
    assert.deepEqual([r.world().decor!.length, S.canUndoSig.value], [0, false]);
    assert.match(S.toastSig.value!.text, /常用/);
    const q = bootPointer(tacWorld({ assets: [{ id: "x", 名称: "旗", src: "data:image/png;base64,AA", w: 10, h: 10 }] })); S.setRailTool("draw"); S.pickEditSub("decor"); S.decorKindSig.value = "img:x";
    q.click(400, 300);
    assert.deepEqual(q.world().decor!.map(d => d.kind), ["img:x"]);
  });
});

describe("半路插航点", () => {
  it("在两个航点中间拖一下：后半段的状态、朝向与箭头照旧；接在最后一个航点之后的是新的一段，不带", () => {
    const r = bootPointer(tacWorld({ units: [unit("u", 100.1, 30.1, { track: [{ t: 0, lon: 100.1, lat: 30.1, st: "rout", facing: 200, arrL: 2, arrW: 1.5, strength: 900 }, { t: 10, lon: 100.2, lat: 30.1, st: "hold" }] })] })); S.setRailTool("units");
    const dragAt = (T: number): void => { S.yearSig.value = T; const p = unitPos(r.world().meta, r.world().units![0], T)!, [x, y] = r.xy(p.lon, p.lat); r.drag(x, y, x, y - 40); };
    dragAt(4);
    const tr = r.world().units![0].track!;
    assert.deepEqual(tr.map(q => [q.t, q.st, q.facing, q.arrL, q.arrW, q.strength]), [[0, "rout", 200, 2, 1.5, 900], [4, "rout", 200, 2, 1.5, undefined], [10, "hold", undefined, undefined, undefined, undefined]]);
    dragAt(12);
    assert.deepEqual(r.world().units![0].track!.map(q => q.st), ["rout", "rout", "hold", undefined]);
  });
});

describe("检查器里正敲着的格与落点、擦除", () => {
  it("画布一按下，正敲着的格先离焦（它靠这个提交），再认点中的是谁", () => {
    const r = bootPointer(tacWorld({ nodes: [city("a", 100.1, 30.1), city("b", 100.2, 30.1)] }));
    S.selSig.value = { kind: "node", id: "a" };
    const doc = document as unknown as { activeElement: unknown }, got: unknown[] = [];
    doc.activeElement = { tagName: "INPUT", blur() { got.push(sel()); S.mutateWorld(w => { w.nodes[0].名称 = "敲完的"; }); doc.activeElement = null; } };
    try { r.click(...r.xy(100.2, 30.1)); } finally { delete (doc as Partial<typeof doc>).activeElement; }
    assert.deepEqual(got, [{ kind: "node", id: "a" }]);
    assert.deepEqual(sel(), { kind: "node", id: "b" }); assert.equal(r.world().nodes[0].名称, "敲完的");
  });
  it("⏳ 的起刚敲了读不出的字就去画：这一下不画、报一声；读得出的照画，带着时段", async () => {
    const r = bootPointer(tacWorld({})), doc = document as unknown as { activeElement: unknown }, [x, y] = r.xy(100.1, 30.1);
    S.setRailTool("draw"); S.pickEditSub("terrain"); S.terrainAxisSig.value = "lf"; S.paintTerrainSig.value = "water"; S.eraNewSig.value = { on: true, since: null, until: 9 };
    const typed = (s: string): void => { doc.activeElement = { id: "era_since", tagName: "INPUT", blur() { S.eraNewSig.value = { on: true, since: S.parseWhenInput(calOf(undefined), true, s), until: 9 }; doc.activeElement = null; } }; r.click(x, y); };
    try {
      S.toastSig.value = null; typed("不是日期"); await new Promise(q => setTimeout(q, 5));
      assert.equal(r.world().terrainOverrides.length, 0); assert.equal(S.toastSig.value!.text, "日期无法识别：不是日期　该项已清空　这一下没有画");
      typed("0-1-3");
      assert.ok(r.world().terrainOverrides.length > 0); assert.deepEqual([...new Set(r.world().terrainOverrides.map(o => `${o.since}–${o.until}`))], ["2–9"]);
    } finally { delete (doc as Partial<typeof doc>).activeElement; S.eraNewSig.value = { on: false, since: null, until: null }; }
  });
  it("落点类型选了事件点：点空白落一个战役事件点，年份取当前，不带 ⏳ 时段；事件层顺带亮出来", () => {
    const r = bootPointer(tacWorld()); S.setRailTool("draw");
    S.layersSig.value = { ...S.layersSig.value, events: false };
    S.startAddEvent();
    assert.deepEqual([S.editSubSig.value, S.layersSig.value.events], ["add", true]);
    S.yearSig.value = 7; S.eraNewSig.value = { on: true, since: 1, until: 2 };
    r.click(300, 300);
    const n = r.world().nodes[0];
    assert.deepEqual([n.type, n.evtype, n.year, n.since], ["event", "battle", 7, undefined]);
    assert.deepEqual(sel(), { kind: "node", id: n.id });
    S.addTypeSig.value = "city";
  });
  it("高程笔：来回拖也只加一次，松手再画才再加；下切与「擦回原样」照旧，各一步可撤销", () => {
    const r = bootPointer(tacWorld()); S.setRailTool("draw"); S.pickEditSub("terrain"); S.terrainAxisSig.value = "height"; S.heightStepMSig.value = 10; S.brushSizeSig.value = 8;
    const rub = (): void => { r.move(300, 300); r.down(300, 300); for (const x of [360, 300, 360, 300]) r.move(x, 300); r.up(300, 300); }, dhs = (): number[] => [...new Set(r.world().heightOverrides!.map(o => o.dh))];
    rub(); const [one, ...rest] = dhs(), n = r.world().heightOverrides!.length;
    assert.ok(one > 0); assert.deepEqual(rest, []);
    rub(); assert.deepEqual(dhs(), [+(2 * one).toFixed(6)]);
    r.key("e"); rub(); assert.deepEqual(dhs(), [one]); S.undoWorld(); S.undoWorld(); assert.deepEqual([dhs(), r.world().heightOverrides!.length], [[one], n]);
    S.heightWipeSig.value = true; rub(); assert.equal(r.world().heightOverrides!.length, 0);
    S.undoWorld(); assert.equal(r.world().heightOverrides!.length, n);
    S.heightWipeSig.value = true; r.key("e"); assert.equal(S.heightWipeSig.value, false, "E 换向＝回到抬升 / 下切");
    S.heightStepMSig.value = 0;
  });
  it("高程笔：同一趟快拖与慢拖落下的逐条相同，最小的笔一下拖过整幅也不丢尾巴；停着抖几下不加", () => {
    const run = (n: number, notch: number, shake = 0): string[] => {
      const r = bootPointer(tacWorld(), { degPerPx: 0.0005 }); S.setRailTool("draw"); S.pickEditSub("terrain"); S.terrainAxisSig.value = "height"; S.heightStepMSig.value = 50; S.brushSizeSig.value = notch;
      r.down(230, 100); for (let i = 1; i <= n; i++) r.move(230 + 540 * i / n, 100 + 500 * i / n);
      for (let i = 0; i < shake; i++) r.move(770 - i % 2, 600 + i % 3);
      r.up(770, 600);
      return r.world().heightOverrides!.map(o => `${o.lon},${o.lat},${o.dh}`).sort();
    };
    for (const notch of [1, 8]) { const slow = run(250, notch); assert.ok(slow.length > 500); assert.deepEqual(run(10, notch), slow); assert.deepEqual(run(1, notch), slow); }
    assert.equal(new Set(run(10, 8, 30).map(s => s.split(",")[2])).size, 1);
    S.heightStepMSig.value = 0;
  });
  it("带时段的地貌笔与生态笔：手雕高程与树都只在时段里撤下，回执说明只在时段里；一步撤得回来", () => {
    const r = bootPointer(tacWorld({ decor: [{ id: "t", kind: "tree", lon: 100.2, lat: 30.2, size: 1 }] })), [x, y] = r.xy(100.2, 30.2);
    S.setRailTool("draw"); S.pickEditSub("terrain"); S.brushSizeSig.value = 8; S.yearSig.value = 5;
    S.terrainAxisSig.value = "height"; S.heightStepMSig.value = 10; r.drag(x, y, x + 6, y);
    const n = r.world().heightOverrides!.length, spans = (a: readonly { since?: number | null; until?: number | null }[]): string[] => [...new Set(a.map(o => (o.since ?? "") + "–" + (o.until ?? "")))].sort();
    assert.ok(n > 0);
    S.eraNewSig.value = { on: true, since: 5, until: 9 }; S.terrainAxisSig.value = "lf"; S.paintTerrainSig.value = "water"; r.drag(x, y, x + 6, y);
    assert.deepEqual(spans(r.world().heightOverrides!), ["9–", "–5"]);
    assert.match(S.toastSig.value!.text, /只在新画的时段里，时段之外原样/);
    S.terrainAxisSig.value = "eco"; S.paintTerrainSig.value = "plain/desert"; r.drag(x, y, x + 6, y);
    assert.deepEqual(spans(r.world().decor.filter(d => d.kind === "tree")), ["9–", "–5"]);
    S.undoWorld(); assert.deepEqual(r.world().decor.map(d => [d.id, d.since]), [["t", undefined]]);
    S.undoWorld(); assert.deepEqual(spans(r.world().heightOverrides!), ["–"]);
    S.heightStepMSig.value = 0; S.eraNewSig.value = { on: false, since: null, until: null };
  });
  it("橡皮：没勾 ⏳ 来回拖一笔只擦一层，再拖一笔才擦下一层；勾着时地形、手雕高程与树都只擦那段时间", () => {
    const r = bootPointer(tacWorld({ decor: [{ id: "t", kind: "tree", lon: 100.2, lat: 30.2, size: 1 }] })), [x, y] = r.xy(100.2, 30.2);
    const era = (on: boolean): void => { S.eraNewSig.value = { on, since: 5, until: 9 }; }, rub = (): void => { r.move(x, y); r.down(x, y); for (const d of [6, 0, 6, 0]) r.move(x + d, y); r.up(x, y); };
    const at = (yr: number): string => { const t = buildGridCells(r.world().meta, r.world().terrainOverrides, yr).cells.flat().join(); return t.includes("mountain") ? "山" : t.includes("water") ? "水" : "平"; };
    S.setRailTool("draw"); S.pickEditSub("terrain"); S.brushSizeSig.value = 8; S.yearSig.value = 7; era(false);
    S.terrainAxisSig.value = "lf"; S.paintTerrainSig.value = "mountain"; rub(); era(true); S.paintTerrainSig.value = "water"; rub(); era(false);
    assert.deepEqual([3, 7, 12].map(at), ["山", "水", "山"]);
    S.brushEraseSig.value = true; rub(); assert.deepEqual([3, 7, 12].map(at), ["山", "山", "山"]);
    rub(); assert.deepEqual([3, 7, 12].map(at), ["平", "平", "平"]);
    S.undoWorld(); era(true); rub(); assert.deepEqual([3, 7, 12].map(at), ["山", "平", "山"]);
    S.terrainAxisSig.value = "eco"; rub();
    assert.deepEqual(r.world().decor.map(d => [d.since, d.until]), [[undefined, 5], [9, undefined]]);
    S.brushEraseSig.value = false; era(false); S.terrainAxisSig.value = "height"; S.heightStepMSig.value = 10; rub();
    era(true); S.heightWipeSig.value = true; rub();
    assert.deepEqual([...new Set(r.world().heightOverrides!.map(o => (o.since ?? "") + "–" + (o.until ?? "")))].sort(), ["9–", "–5"]);
    S.heightWipeSig.value = false; S.heightStepMSig.value = 0; S.eraNewSig.value = { on: false, since: null, until: null };
  });
  it("生态橡皮按笔刷的圈撤树，点一下与拖到底都一样，手摆的山峰留着；布景工具的橡皮照旧用自己的滑杆", () => {
    const trees = [-0.02, 0, 0.02, 0.05].map((d, i) => ({ id: "t" + i, kind: i % 2 ? "pine" : "tree", lon: 100.15 + d, lat: 30.15, size: 1 }));
    const boot = (): PointerRig => { const r = bootPointer(tacWorld({ decor: [...trees, { id: "山", kind: "peak", lon: 100.151, lat: 30.15, size: 1 }] })); S.setRailTool("draw"); return r; };
    const left = (r: PointerRig): string[] => r.world().decor.map(d => d.id);
    let r = boot(), [x, y] = r.xy(100.15, 30.15);
    S.pickEditSub("terrain"); S.terrainAxisSig.value = "eco"; S.paintTerrainSig.value = "plain/forest"; S.brushEraseSig.value = true; S.brushEraseSig.value = true;
    S.brushSizeSig.value = 14; const R = brushRadiusCells(r.world().meta, "terrain", 14) * r.ctx.grid!.step;
    near(R, 0.0315, 1e-3, "这一档的半径");
    r.click(x, y); assert.deepEqual(left(r), ["t3", "山"]);
    S.undoWorld(); assert.equal(left(r).length, 5);
    r.drag(...r.xy(100.085, 30.15), ...r.xy(100.115, 30.15), {}, 3);
    assert.deepEqual(left(r), ["t1", "t2", "t3", "山"], "拖不到一个半径就停手：末点的圈里也干净");
    r = boot(); [x, y] = r.xy(100.15, 30.15);
    S.pickEditSub("decor"); S.brushEraseSig.value = true; S.brushEraseSig.value = true; r.click(x, y);
    assert.deepEqual(left(r), ["t0", "t2", "t3"]);
  });
});

describe("各种手势：被打断就收住，Esc 作罢退回按下之前，按着的时候换不了工具", () => {
  type XY = [number, number];
  /** 换好工具、选好对象之后，自 from 按着拖到 to；cursor＝from 处该是这个光标（手柄就在底下） */
  interface Gesture { world: object; prep: () => void; from: (r: PointerRig) => XY; to: (r: PointerRig) => XY; cursor?: string }
  const off = (dx: number, dy: number, of: (r: PointerRig) => XY) => (r: PointerRig): XY => { const [x, y] = of(r); return [x + dx, y + dy]; };
  const at = (lon: number, lat: number) => (r: PointerRig): XY => r.xy(lon, lat), px = (x: number, y: number) => (): XY => [x, y];
  const draw = (s?: S.EditSub, then = (): void => {}) => (): void => { S.setRailTool("draw"); if (s) S.pickEditSub(s); then(); };
  const a = city("a", 100.1, 30.1), bent = { id: "r", type: "wall", pts: [[100.1, 30.1], [100.15, 30.2], [100.2, 30.1]] }, ringed = { units: [unit("u", 100.15, 30.15, { vision: 3, track: [{ t: 0, lon: 100.15, lat: 30.15, facing: 90 }] })] };
  const pickU = draw(undefined, () => { S.layersSig.value = { ...S.layersSig.value, vision: true }; S.selSig.value = { kind: "unit", id: "u" }; });
  /** 视野圈左缘、朝向箭头尖外的手柄 */
  const ringAt = (r: PointerRig): XY => { const [x, y] = r.xy(100.15, 30.15); return [x - 3 / 111.19 / r.ctx.view.degPerPx, y]; };
  const faceAt = (r: PointerRig): XY => facingHandlePx(spotArrow(r.host.cam(), r.ctx.meta, layoutUnits(r.host.cam(), r.ctx.meta, r.world(), 0).singles[0], 0, true)!);
  const G: Record<string, Gesture> = {
    拖对象: { world: { nodes: [a] }, prep: draw(), from: at(100.1, 30.1), to: off(120, 30, at(100.1, 30.1)) },
    拖圈的半径: { world: ringed, prep: pickU, from: ringAt, to: off(-90, 0, ringAt), cursor: "ew-resize" },
    拖朝向箭头: { world: ringed, prep: pickU, from: faceAt, to: off(-60, 120, at(100.15, 30.15)), cursor: "grab" },
    拖折点: { world: { edges: [bent] }, prep: draw(undefined, () => { S.selSig.value = { kind: "edge", id: "r" }; }), from: at(100.15, 30.2), to: off(60, 80, at(100.15, 30.2)), cursor: "move" },
    拖出新折点: { world: { edges: [bent] }, prep: draw(undefined, () => { S.selSig.value = { kind: "edge", id: "r" }; }), from: at(100.125, 30.15), to: off(-60, 80, at(100.125, 30.15)), cursor: "move" },
    框选: { world: { nodes: [a] }, prep: draw(), from: off(-40, -40, at(100.1, 30.1)), to: off(40, 40, at(100.1, 30.1)) },
    拉连线: { world: { nodes: [a, city("b", 100.2, 30.1)] }, prep: draw("link"), from: at(100.1, 30.1), to: at(100.2, 30.1) },
    点一下量距: { world: {}, prep: () => S.setRailTool("measure"), from: px(300, 300), to: px(300, 300) },
    涂域: { world: { factions: [{ id: "f", 名称: "红", color: "#cc3333" }] }, prep: draw("paint", () => { S.paintFactionSig.value = "f"; }), from: px(300, 300), to: px(420, 330) },
    地貌笔: { world: {}, prep: draw("terrain", () => { S.paintTerrainSig.value = "hills"; }), from: px(300, 300), to: px(420, 330) },
    落印章: { world: {}, prep: draw("decor"), from: px(300, 300), to: px(420, 330) },
    画河: { world: {}, prep: draw("link", () => S.pickLinkType("river")), from: px(300, 300), to: px(420, 330) }
  };
  /** 手势会改到的一切：世界、选中、连线起点与量距的点 */
  const state = (r: PointerRig): string => JSON.stringify([r.world(), S.selSig.value, S.linkFromSig.value, S.routePtsSig.value]);
  for (const [名, g] of Object.entries(G)) {
    /** 按下、拖到半路。w0＝按下之前的世界；finish＝左键没松，接着拖完再松手 */
    const begin = (): { r: PointerRig; end: XY; w0: string; finish: () => void } => {
      const r = bootPointer(tacWorld(g.world));
      S.routePtsSig.value = []; S.linkFromSig.value = null; g.prep();
      const w0 = JSON.stringify(r.world()), p = g.from(r), q = g.to(r), walk = (k0: number): void => { for (let i = 1; i <= 6; i++) { const k = k0 + i / 12; r.move(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k); } };
      r.move(...p); if (g.cursor) assert.equal(r.cursor(), g.cursor, "前提：手柄就在光标下");
      r.down(...p); walk(0);
      return { r, end: q, w0, finish: () => { walk(0.5); r.up(...q); } };
    };
    it(`${名}：被打断之后接着动不再写，松手什么都不成交`, () => {
      const free = begin(), was = state(free.r); free.finish();
      assert.notEqual(state(free.r), was, "前提：没被打断时，后半程与松手会改到东西");
      for (const cut of ["pointercancel", "中键"]) {
        const { r, end, finish } = begin();
        if (cut === "中键") { r.fire("pointerdown", ...end, { button: 1, buttons: 5 }); r.fire("pointerup", ...end, { button: 1, buttons: 1 }); } else r.fire(cut, ...end);
        const kept = state(r); finish();
        assert.equal(state(r), kept, cut);
      }
    });
    it(`${名}：按 Esc 作罢，世界回到按下之前、不占撤销；接着动也不再写`, () => {
      const { r, w0, finish } = begin();
      r.key("Escape"); finish();
      assert.equal(JSON.stringify(r.world()), w0); assert.equal(S.canUndoSig.value, false);
    });
    it(`${名}：按着的时候按 1 不换工具，松手之后才换`, () => {
      const { r, finish } = begin(), mode = S.modeSig.value;
      r.key("1"); assert.equal(S.modeSig.value, mode);
      finish(); r.key("1"); assert.equal(S.modeSig.value, "browse");
    });
  }
});

describe("改线的形状：选中之后拖折点", () => {
  const road = { id: "r", type: "road", pts: [[100.1, 30.1], [100.15, 30.2], [100.2, 30.1]] }, line = (r: PointerRig) => r.world().edges[0].pts!;
  const boot = (over: object = {}, then = (): void => { S.selSig.value = { kind: "edge", id: "r" }; }): PointerRig => { const r = bootPointer(tacWorld({ edges: [road], ...over })); S.setRailTool("draw"); then(); return r; };
  const to = (r: PointerRig, from: [number, number], lon: number, lat: number): void => { const [x, y] = r.xy(...from), [u, v] = r.xy(lon, lat); r.drag(x + 2, y - 1, u + 2, v - 1); };
  it("拖一个折点：跟着光标走多少挪多少，别的点不动，一步撤销，撤了还选着它", () => {
    const r = boot(); to(r, [100.15, 30.2], 100.17, 30.22);
    assert.deepEqual(line(r), [[100.1, 30.1], [100.17, 30.22], [100.2, 30.1]]); assert.equal(S.canUndoSig.value, true);
    S.undoWorld(); assert.deepEqual(line(r), road.pts); assert.equal(S.canUndoSig.value, false); assert.deepEqual(sel(), { kind: "edge", id: "r" });
  });
  it("拖段中间的小点添一个折点；右键删一个，只剩两头就不删、说一声、不占撤销", () => {
    const r = boot(); to(r, [100.125, 30.15], 100.11, 30.17);
    assert.deepEqual(line(r), [[100.1, 30.1], [100.11, 30.17], [100.15, 30.2], [100.2, 30.1]]);
    for (const p of [[100.11, 30.17], [100.15, 30.2]] as [number, number][]) { r.fire("contextmenu", ...r.xy(...p), { button: 2 }); assert.equal(S.toastSig.value!.text, "已删除折点"); }
    assert.deepEqual(line(r), [[100.1, 30.1], [100.2, 30.1]]);
    const w = r.world(); r.fire("contextmenu", ...r.xy(100.1, 30.1), { button: 2 });
    assert.match(S.toastSig.value!.text, /只剩两头/); assert.equal(r.world(), w); assert.equal(line(r).length, 2);
    S.undoWorld(); assert.equal(line(r).length, 3);
  });
  it("没拖开就松手＝点了底下那个：线没变、不占撤销；压在线头上的地点点得中", () => {
    const r = boot({ nodes: [city("a", 100.1, 30.1)] });
    r.click(...r.xy(100.15, 30.2)); assert.deepEqual([line(r), sel(), S.canUndoSig.value], [road.pts, { kind: "edge", id: "r" }, false]);
    r.click(...r.xy(100.1, 30.1)); assert.deepEqual(sel(), { kind: "node", id: "a" });
  });
  it("道路的一头拖到地点上就接到它的坐标；中间的折点与河不接", () => {
    const at = city("a", 100.25, 30.15), near = [100.2505, 30.1505] as const;
    let r = boot({ nodes: [at] }); to(r, [100.2, 30.1], near[0], near[1]); assert.deepEqual(line(r)[2], [100.25, 30.15]);
    r = boot({ nodes: [at] }); to(r, [100.15, 30.2], near[0], near[1]); assert.deepEqual(line(r)[1], [...near]);
    r = boot({ nodes: [at] }); to(r, [100.175, 30.15], near[0], near[1]); assert.deepEqual([line(r).length, line(r)[2]], [4, [...near]], "新添的也是中间的");
    r = boot({ nodes: [at], edges: [{ ...road, type: "river" }] }); to(r, [100.2, 30.1], near[0], near[1]); assert.deepEqual(line(r)[2], [...near]);
  });
  it("作战线同一套；悬浮框里改字、拖折点、再改字，各是一步撤销", () => {
    const op = { id: "o", kind: "defense", pts: road.pts, label: "" }, r = boot({ edges: [], ops: [op] }, () => S.selectOp("o")), now = () => r.world().ops![0];
    S.opEdit(o => { o.label = "甲"; }); to(r, [100.15, 30.2], 100.15, 30.22); S.opEdit(o => { o.label = "乙"; });
    assert.deepEqual([now().label, now().pts[1]], ["乙", [100.15, 30.22]]);
    S.undoWorld(); assert.deepEqual([now().label, now().pts[1]], ["甲", [100.15, 30.22]]);
    S.undoWorld(); assert.deepEqual([now().label, now().pts[1]], ["甲", [100.15, 30.2]]);
    S.undoWorld(); assert.equal(now().label, "");
  });
  it("拖不得的时候按下去照旧是那件工具的事：连两地的连线、战术图里的旧攻势线、别的子工具、浏览、关了图层、不在时段里", () => {
    const [x, y] = [100.15, 30.2], still = (r: PointerRig, pts: () => unknown): void => { assert.equal(S.reshapeLine(), null); r.move(...r.xy(x, y)); assert.notEqual(r.cursor(), "move"); to(r, [x, y], 100.17, 30.22); assert.deepEqual(pts(), road.pts); };
    let r = boot(); S.setRailTool("units"); S.selSig.value = { kind: "edge", id: "r" }; assert.ok(S.reshapeLine()); S.opDrawSig.value = { evId: null, kind: "trail" }; assert.equal(S.reshapeLine(), null); S.opDrawSig.value = null;
    r = boot(); S.pickEditSub("add"); still(r, () => line(r));
    r = boot(); S.setRailTool("browse"); S.selSig.value = { kind: "edge", id: "r" }; still(r, () => line(r));
    r = boot(); S.layersSig.value = { ...S.layersSig.value, road: false }; still(r, () => line(r));
    r = boot({ edges: [{ ...road, since: 5 }] }); still(r, () => line(r));
    const ev = { id: "e", 名称: "会战", type: "event", evtype: "battle", year: 0, lon: 100.1, lat: 30.05, ops: [{ id: "o", kind: "attack", pts: road.pts }] };
    r = boot({ edges: [], nodes: [ev] }, () => S.selectOp("o")); still(r, () => r.world().nodes[0].ops![0].pts);
    r = boot({ nodes: [city("a", 100.1, 30.1), city("b", 100.2, 30.1)], edges: [{ id: "r", type: "road", from: "a", to: "b" }] }); assert.equal(S.reshapeLine(), null);
  });
});

describe("播放中改图：写进存档的是停下来的那一刻", () => {
  /** 正放到一个落在两分钟之间的时刻 */
  const playing = (over: object): PointerRig => { const r = bootPointer(tacWorld(over, { phases: [{ t: 10 }, { t: 12 }] })); S.yearSig.value = 10.12345; S.togglePlay(); assert.ok(S.playingSig.value && S.yearSig.value === 10.12345, "前提：在放，时刻没动"); return r; };
  const landed = (t: number | null | undefined): void => { assert.equal(S.playingSig.value, false); assert.equal(t, S.yearSig.value); assert.ok(Math.abs(t! * 1440 - Math.round(t! * 1440)) < 1e-6, `${t} 不在整分上`); };
  it("把部队从列表拖进地图：入场航点的时刻", () => {
    const r = playing({ units: [unit("u", 0, 0, { track: [] })] });
    r.fire("drop", 400, 300, { dataTransfer: { types: ["text/unit-id"], getData: () => "u" } });
    landed(r.world().units![0].track![0].t);
  });
  it("落一个事件点：它的时刻", () => {
    const r = playing({}); S.setRailTool("draw"); S.pickEditSub("add"); S.addTypeSig.value = "event";
    try { r.click(400, 300); } finally { S.addTypeSig.value = "city"; }
    landed(r.world().nodes[0].year);
  });
});
