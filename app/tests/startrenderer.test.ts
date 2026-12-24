/* 地形渲染器建不成时的去路（shell/startrenderer）：画布取过 webgl2 上下文就再也取不到 2d，兜底无处可画，只能刷新。
   GL 与画布用替身：着色器编不编得过、上下文丢不丢由测试拨。 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { startRenderer } from "../src/shell/startrenderer.ts";
import { toastSig } from "../src/app/state.ts";
import type { TerrainRenderer } from "../src/render/renderer.ts";

/** 哪块画布上编得过：探针（一次性画布）与真画布分开拨 */
let probeOk = true, realOk = true, has2d = true;
const noop = (): undefined => undefined;
function fakeGL(ok: () => boolean): WebGL2RenderingContext {
  const own: Record<string, unknown> = {
    getExtension: (n: string) => n === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: "DONE" } : null,
    getProgramParameter: (_: unknown, k: string) => k === "DONE" || ok(), getShaderParameter: () => true, getProgramInfoLog: () => "", getShaderInfoLog: () => "",
    getParameter: () => 8192, isContextLost: () => false, createShader: () => ({}), createProgram: () => ({}), createTexture: () => ({})
  };
  return new Proxy(own, { get: (o, k) => typeof k !== "string" ? undefined : k in o ? o[k] : /^[A-Z][A-Z0-9_]*$/.test(k) ? k : noop }) as unknown as WebGL2RenderingContext;
}
/** 同浏览器的规矩：头一次取到哪种上下文就锁在哪种，另一种此后恒 null */
function fakeCanvas(ok: () => boolean): HTMLCanvasElement & { fire(type: string): void } {
  let mode = "";
  const on: Record<string, ((e: unknown) => void)[]> = {};
  return {
    width: 300, height: 150, style: {},
    getContext(kind: string) { if (mode && mode !== kind) return null; if (kind === "2d" && !has2d) return null; mode = kind; return kind === "2d" ? {} : fakeGL(ok); },
    addEventListener(t: string, f: (e: unknown) => void) { (on[t] ||= []).push(f); },
    fire(t: string) { for (const f of on[t] || []) f({ preventDefault: noop }); }
  } as unknown as HTMLCanvasElement & { fire(type: string): void };
}
const store = (): Record<string, unknown> & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
};
const G = globalThis as Record<string, unknown>;
const err = { textContent: "" };
let reloads = 0, session = store(), warned: unknown[][] = [];
G.document = { createElement: () => fakeCanvas(() => probeOk), getElementById: () => err };
G.location = { reload: () => { reloads++; } };
console.warn = (...a: unknown[]) => { warned.push(a); };

beforeEach(() => { probeOk = realOk = has2d = true; reloads = 0; err.textContent = ""; warned = []; session = store(); G.sessionStorage = session; G.localStorage = store(); });
/** 开一回页：同一个会话里换一块新的真画布 */
async function open(force?: "cpu" | "webgl2"): Promise<{ got: TerrainRenderer[]; canvas: ReturnType<typeof fakeCanvas> }> {
  const got: TerrainRenderer[] = [], canvas = fakeCanvas(() => realOk);
  await startRenderer(canvas, force, R => { got.push(R); });
  return { got, canvas };
}

describe("地形渲染器建不成时的去路", () => {
  it("编得过走 WebGL；探针就没编过的退 CPU，不刷新", async () => {
    assert.deepEqual((await open()).got.map(r => r.kind), ["webgl2"]);
    probeOk = false;
    assert.deepEqual((await open()).got.map(r => r.kind), ["cpu"]);
    assert.equal(reloads, 0);
  });

  for (const trusted of [false, true]) it(`探针编得过、真画布编不过${trusted ? "（信了上回的记号，没跑探针）" : ""}：刷新一次，刷完用 CPU 开得起来`, async () => {
    if (trusted) {   // 记号的值由渲染器自己写：真画布那一遍慢过门槛才记
      const now = performance.now.bind(performance); let t = 0;
      performance.now = () => (t += 1000);
      try { await open(); } finally { performance.now = now; }
      assert.equal((G.localStorage as ReturnType<typeof store>).m.size, 1, "前置：记下了记号");
    }
    realOk = false;
    assert.deepEqual((await open()).got, [], "锁进 GL 的画布上不建 CPU 渲染器（每帧抛错）");
    assert.equal(reloads, 1);
    assert.deepEqual((await open()).got.map(r => r.kind), ["cpu"]);
    assert.equal(reloads, 1, "不再刷");
    assert.match(toastSig.peek()!.text, /CPU 渲染/, "降成 CPU 要说一声");
    realOk = true;
    assert.deepEqual((await open()).got.map(r => r.kind), ["webgl2"], "用户下回自己刷新：照旧先试 WebGL");
  });

  it("深链点名 webgl2 时也只刷一次", async () => {
    realOk = false;
    await open("webgl2");
    assert.deepEqual((await open("webgl2")).got.map(r => r.kind), ["cpu"]);
    assert.equal(reloads, 1);
  });

  it("记不下「刷过了」就不刷，改在错误条上请用户刷新", async () => {
    realOk = false;
    G.sessionStorage = { getItem() { throw new Error("不给用"); }, setItem() { throw new Error("不给用"); } };
    assert.deepEqual((await open()).got, []);
    assert.equal(reloads, 0);
    assert.match(err.textContent, /刷新页面/);
  });

  it("上下文恢复后重编没成：错误条请用户刷新；编得过就什么都不说", async () => {
    const { canvas } = await open();
    const lose = async (): Promise<void> => { canvas.fire("webglcontextlost"); canvas.fire("webglcontextrestored"); await new Promise(r => setTimeout(r, 40)); };
    await lose();
    assert.equal(err.textContent, "");
    realOk = false;
    await lose();
    assert.match(err.textContent, /刷新页面/);
    assert.equal(reloads, 0, "图开着、可能有没存的改动：不替用户刷");
  });
});
