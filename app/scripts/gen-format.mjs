/* 把 docs/format.md 里 <!-- gen:名 --> 与 <!-- /gen --> 之间的表按代码里的键表与枚举重写。cli.test 比对，过期就红 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CERTAINTY, CLIMATE, DECOR, ECO, ECO_ORDER, EDGE_STYLE, LANDFORM, LANDFORM_ORDER, MODERN_KINDS, NODE_STYLE, NOTE_MARKS, OP_KIND, UNIT_KINDS, UNIT_STATUS, ARM_NAME } from "../src/core/constants.ts";
import { KEYS as MAP_KEYS, SHAPE_KEYS } from "../cli/keys.ts";

const KEYS = { ...MAP_KEYS, ...SHAPE_KEYS };
export const FORMAT = path.join(import.meta.dirname, "../../docs/format.md");
const cell = s => String(s).replace(/\|/g, "\\|");
const table = (head, rows) => ["", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map(r => `| ${r.map(cell).join(" | ")} |`), ""].join("\n");
const words = t => Object.entries(t).map(([k, v]) => `\`${k}\` ${v.名}`).join("、");
const kinds = t => Object.entries(t).map(([k, v]) => [`\`${k}\``, v.名, ARM_NAME[v.arm], v.v, v.noFire ? "否" : "能"]);
const GEN = {
  nodetype: () => table(["写法", "意思"], Object.entries(NODE_STYLE).map(([k, v]) => [`\`${k}\``, v.名])),
  landform: () => table(["写法", "意思", "陆路代价"], [...LANDFORM_ORDER.map(k => [`\`${k}\``, LANDFORM[k].名, k === "water" ? "9（船只能走水域）" : LANDFORM[k].land]), ...ECO_ORDER.slice(1).map(k => [`\`…/${k}\``, `加在地貌后面：${ECO[k].名}，如 \`hill/${k}\``, `再乘 ${ECO[k].costMul}`])]),
  certainty: () => `${words(CERTAINTY)}；不写是确证`, mark: () => words(NOTE_MARKS), edgetype: () => words(EDGE_STYLE), opkind: () => words(OP_KIND),
  status: () => Object.entries(UNIT_STATUS).filter(([, v]) => !v.old).map(([k, v]) => `\`${k}\` ${v.名}`).join("、"),
  unitkind: () => table(["写法", "兵种", "移动", "km/日", "火力圈"], kinds(UNIT_KINDS)) + "\n现代战场（`meta.period: \"modern\"`）的兵种：\n" + table(["写法", "兵种", "移动", "km/日", "火力圈"], kinds(MODERN_KINDS)),
  climate: () => words(CLIMATE), decorkind: () => words(DECOR)
};
/** @returns 换好表格的全文 @throws 认不出的表名 */
export function render(src) {
  return src.replace(/<!-- gen:(\w+) -->[\s\S]*?<!-- \/gen -->/g, (_, k) => {
    const body = GEN[k] ? GEN[k]() : KEYS[k] ? table(["键", "写什么", "说明"], Object.entries(KEYS[k]).map(([a, [t, n]]) => [`\`${a}\``, t, n])) : null;
    if (body == null) throw new Error(`docs/format.md 里的表 ${k} 没有来源`);
    return `<!-- gen:${k} -->${body}<!-- /gen -->`;
  });
}
if (import.meta.main) { const s = readFileSync(FORMAT, "utf8").replace(/\r\n/g, "\n"); writeFileSync(FORMAT, render(s)); console.log(`已写 ${FORMAT}`); }
