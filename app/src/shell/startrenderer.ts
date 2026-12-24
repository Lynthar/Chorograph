/* 建地形渲染器并交给宿主；建不成、或上下文恢复后没能重建时的去路都在这。 */
import { createTerrainRenderer, type TerrainRenderer } from "../render/renderer.ts";
import { showToast } from "../app/state.ts";
import { $ } from "./dom.ts";

/** 「刚替用户刷过一次」的记号（只活在本标签的会话里，读到就清）：刷完这一回直接用 CPU，不再碰 WebGL——
    否则探针恒过、真画布恒败的机器会没完没了地刷 */
const RETRY_KEY = "yutu2.glretry";

export async function startRenderer(canvas: HTMLCanvasElement, force: "cpu" | "webgl2" | undefined, attach: (R: TerrainRenderer) => void): Promise<void> {
  const say = (m: string): void => { $("err").textContent = "⚠ " + m; };
  let retried = false;
  try { retried = sessionStorage.getItem(RETRY_KEY) != null; sessionStorage.removeItem(RETRY_KEY); } catch { /* 存储不可用：当没刷过，下面也就记不下、不刷 */ }
  /* 恢复失败只提示、不替用户刷新：图开着，可能有没存下的改动 */
  const R = await createTerrainRenderer(canvas, { force: retried ? "cpu" : force, onRestoreFail: () => say("显卡重置后地形没能恢复，请刷新页面") });
  if (R) { attach(R); if (retried) showToast("WebGL 没能建成，这次用 CPU 渲染，会慢一些；刷新页面可再试", { err: true }); return; }
  try { sessionStorage.setItem(RETRY_KEY, "1"); } catch { say("地形渲染没能建成，请刷新页面"); return; }
  location.reload();   // 图还没显示，没有可丢的改动
}
