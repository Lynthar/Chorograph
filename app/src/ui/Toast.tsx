/* toast：底部居中（时间坞上方），停留 2.6s；成功绿点/错误朱点；
   「撤销」金键＝把时间倒回去，只撤回执说的那一步，那一步不在栈顶了就收起；action＝逃生门（如保存失败→立即导出）。 */
import { useEffect, useState } from "preact/hooks";
import { canUndoSig, editVerSig, toastSig, toastUndoable, undoToast } from "../app/state.ts";

export function Toast() {
  const msg = toastSig.value;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!msg) return;
    setShown(true);
    const t = setTimeout(() => setShown(false), 2600);
    return () => clearTimeout(t);
  }, [msg && msg.token]);
  if (!msg) return null;
  void editVerSig.value; void canUndoSig.value;   // 栈顶换没换随这两样重算
  return (
    <div class={"toast" + (msg.err ? " err" : "") + (shown ? " show" : "")} role="status" aria-live="polite">
      <span class="okdot" />
      <span class="msg">{msg.text}</span>
      {toastUndoable(msg) && <button type="button" class="und" onClick={() => { undoToast(msg); setShown(false); }}>撤销</button>}
      {msg.action && <button type="button" class="und" onClick={() => { msg.action!.run(); setShown(false); }}>{msg.action.label}</button>}
    </div>
  );
}
