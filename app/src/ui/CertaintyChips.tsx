/* 可靠性档位 chips（2026-07 特化柱B）：地点表单与连线表单共用。
   三档＝确证（缺省，不落盘）/ 推断 / 传说；渲染映射见 core/constants.certaintyStyle。点一下即存。 */
import { CERTAINTY, CERTAINTY_ORDER } from "../core/constants.ts";
import { tget } from "../core/util.ts";

const OPTS: [string, string][] = [["", "确证"], ...CERTAINTY_ORDER.map(k => [k, CERTAINTY[k].名] as [string, string])];

export function CertaintyChips({ id, value, onSet }: { id: string; value?: string; onSet(v: string): void }) {
  const cur = value && tget(CERTAINTY, value) ? value : "";
  return (
    <div class="frow"><label id={id + "_lab"}>可靠性（史料/考据把握；缺省＝确证，不写入存档）</label>
      <div class="chips" id={id} role="group" aria-labelledby={id + "_lab"}>
        {OPTS.map(([v, 名]) => (
          <button key={v || "sure"} type="button" class="ch tr" aria-pressed={cur === v}
            onClick={() => { if (v !== cur) onSet(v); }}>{名}</button>
        ))}
      </div>
    </div>
  );
}
