/* 弹层与小浮层的焦点：进场收进来、Tab 在里面绕圈、退场还原到原来的地方；Esc 关弹层在 shell/pointer.ts。
   弹层挂在 #app 最末，不收＝Tab 穿过整个被盖住的界面。用 useModalFocus 的组件关闭时必须真正卸载（父件 return null、
   卡片另成子件），否则清理不跑、焦点不还原；role 与 aria-labelledby 由各弹层标在 .modal 上。 */
import { useEffect } from "preact/hooks";
import { libViewSig } from "../app/state.ts";

/** 可能停得住焦点的（折叠节头也算一站）；真停不停得住再过 canFocus */
export const FOCUSABLE = 'summary,a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';
/** 看得见、停得住焦点。收着的 <details> 里除了节头都不算：浏览器照样给它们布局矩形，只看矩形会把它们当成最后一站，焦点就漏到弹层底下 */
export const canFocus = (n: HTMLElement): boolean => n.checkVisibility ? n.checkVisibility({ visibilityProperty: true })
  : n.getClientRects().length > 0 && !n.closest("details:not([open]) > :not(summary)");
/** 按下 Tab 该由弹层接管时要去的那一站；不会跨出弹层的＝null，交回浏览器原生次序（同组 radio 只停一个等语义不动）。
    进场焦点在弹层自己（box）上时，往前会走到弹层外面，一并收进来 */
export function tabTarget<T>(items: readonly T[], at: T | null, box: T, back: boolean): T | null {
  if (!items.length) return box;
  const first = items[0], last = items[items.length - 1];
  return back ? (at === first || at === box ? last : null) : at === last ? first : null;
}

export function useModalFocus<T extends HTMLElement>(box: { current: T | null }): void {
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    el.focus();   // 落在容器（tabindex=-1）而非首个控件：读屏先读出标题与正文，也不会把焦点摁在关闭钮上
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const to = tabTarget(Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(canFocus), document.activeElement as HTMLElement | null, el, e.shiftKey);
      if (to) { e.preventDefault(); to.focus(); }
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
      // 还原到唤起弹层的那个钮；它可能已随界面切走（如图库里新建后图库收起），失联就不强夺焦点
      if (prev && prev.isConnected && canFocus(prev)) prev.focus();
    };
  }, []);
}

/** 就地小浮层的 Esc 关闭：焦点不在里面也关得掉（拨过时间轴，焦点就不在里面了）；上面盖着弹层或图库时让给它们 */
export function useEscClose(close: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || libViewSig.peek().open || document.querySelector(".scrim")) return;
      e.stopPropagation();   // 不再往下传：否则同一下还会清掉画布上的选中
      close();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);
}
let onScrim = false;   // 最近一次按下是不是落在遮罩上
/** 点遮罩关弹层：挂在 .scrim 上，按下的那一下就在遮罩上才算。
    从输入框往外拖选文字、在遮罩上松手，click 也落在遮罩上（两头的共同祖先），只看 click 会把弹层连同填的内容一起关掉 */
export const scrimProps = (close: () => void) => ({
  onPointerDown: (e: Event): void => { onScrim = e.target === e.currentTarget; },
  onClick: (e: Event): void => { if (onScrim && e.target === e.currentTarget) close(); }
});
