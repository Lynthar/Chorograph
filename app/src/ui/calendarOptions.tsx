/* 历法下拉的选项（新建面板与 GeoJSON 导入共用）：内置默认、本机模板、真实地球。选中的值交 calstore.calendarOf 折成历法。
   普通函数直接返回节点，不是组件；选中态落在 option 的 selected 上——核心 Preact 的 <select defaultValue> 不生效。 */
import { calTemplatesSig } from "../app/state.ts";

export const calendarOptions = (sel: string) => <>
  <option value="default" selected={sel === "default"}>默认架空历法（12 月 × 30 日）</option>
  {calTemplatesSig.value.map(t => <option key={t.id} value={t.id} selected={sel === t.id}>{t.名称}</option>)}
  <option value="earth" selected={sel === "earth"}>真实地球历法（公元）</option>
</>;
