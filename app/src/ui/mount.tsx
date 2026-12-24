/* UI 挂载器：工具轨/上下文抽屉/检查器渲染进 .main 的透明挂点（.mount，
   display:contents 使组件根节点直接参与弹性布局）；抽屉重开页签在画布区 #cvTabMount；
   时间坞组件直渲 footer#dock、搜索进顶栏 #searchWrap；悬浮笔刷框/作战线框仍在画布容器；
   开始界面（图库）/帮助/设置弹层/开图加载舞台为全屏覆盖层挂点。每个挂点包一层 Guard：一栏出错只换掉这一栏（提示条 + 重试）。 */
import { render } from "preact";
import { ToolRail } from "./ToolRail.tsx";
import { Drawer, DrawerTab } from "./Drawer.tsx";
import { Inspector } from "./Inspector.tsx";
import { TimeDock } from "./TimeDock.tsx";
import { LoadStage } from "./LoadStage.tsx";
import { SearchBox } from "./SearchBox.tsx";
import { OpBox } from "./OpBox.tsx";
import { FpropsBar } from "./FpropsBar.tsx";
import { Toast } from "./Toast.tsx";
import { HomePanel } from "./HomePanel.tsx";
import { HelpOverlay } from "./HelpOverlay.tsx";
import { SettingsOverlay } from "./SettingsOverlay.tsx";
import { SaveConflictOverlay } from "./SaveConflictOverlay.tsx";
import { CalendarOverlay } from "./CalendarOverlay.tsx";
import { GeoImportOverlay } from "./GeoImportOverlay.tsx";
import { PrefsOverlay } from "./PrefsOverlay.tsx";
import { ImportOverlay } from "./ImportOverlay.tsx";
import { DemImportOverlay } from "./DemImportOverlay.tsx";
import { Guard } from "./Guard.tsx";
import { wireForms } from "./liveform.ts";
export { fieldDraft } from "./liveform.ts";   // 给 shell/pointer 问，经 boot 递过去

export function mountUI(): void {
  wireForms();
  const rail = document.getElementById("railMount");
  if (rail) render(<Guard name="工具轨"><ToolRail /></Guard>, rail);
  const dw = document.getElementById("drawerMount");
  if (dw) render(<Guard name="抽屉"><Drawer /></Guard>, dw);
  const insp = document.getElementById("inspMount");
  if (insp) render(<Guard name="检查器"><Inspector /></Guard>, insp);
  const tab = document.getElementById("cvTabMount");
  if (tab) render(<Guard name="抽屉页签"><DrawerTab /></Guard>, tab);
  const tb = document.getElementById("dock");
  if (tb) render(<Guard name="时间轴"><TimeDock /></Guard>, tb);
  const ls = document.getElementById("stageMount");
  if (ls) render(<Guard name="开图进度"><LoadStage /></Guard>, ls);
  const sw = document.getElementById("searchWrap");
  if (sw) render(<Guard name="搜索"><SearchBox /></Guard>, sw);
  const bm = document.getElementById("fpropsMount");
  if (bm) render(<Guard name="笔刷属性条"><FpropsBar /></Guard>, bm);
  const om = document.getElementById("opMount");
  if (om) render(<Guard name="作战线框"><OpBox /></Guard>, om);
  const tm = document.getElementById("toastMount");
  if (tm) render(<Guard name="回执"><Toast /></Guard>, tm);
  const hm = document.getElementById("homeMount");
  if (hm) render(<Guard name="图库"><HomePanel /></Guard>, hm);
  const ovl = document.getElementById("ovlMount");
  if (ovl) render(<><Guard name="帮助"><HelpOverlay /></Guard><Guard name="设置"><SettingsOverlay /></Guard><Guard name="冲突处置"><SaveConflictOverlay /></Guard><Guard name="历法"><CalendarOverlay /></Guard><Guard name="GeoJSON 导入"><GeoImportOverlay /></Guard><Guard name="界面偏好"><PrefsOverlay /></Guard><Guard name="导入"><ImportOverlay /></Guard><Guard name="导入高程栅格"><DemImportOverlay /></Guard></>, ovl);
}
