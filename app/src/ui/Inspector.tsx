/* 检查器：无选中即收起；卡片自带标题行与 ✕（InfoPanel 各卡）。
   「编辑」随时开表单（inspEditSig，不再锁编辑模式；编辑模式下恒开＝旧语义保留）。 */
import { useLayoutEffect, useRef } from "preact/hooks";
import { InfoPanel } from "./InfoPanel.tsx";
import { selSig, selTurnSig, worldSig } from "../app/state.ts";

export function Inspector() {
  const open = !!(worldSig.value && selSig.value), body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = 0; }, [selTurnSig.value]);   // 换选对象从头看起
  return (
    <aside class={"insp" + (open ? "" : " closed")}>
      <div class="in-body" ref={body}>
        <InfoPanel />
      </div>
    </aside>
  );
}
