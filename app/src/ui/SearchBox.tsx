/* 顶栏搜索：下拉至多九项，上下键选、回车跳过去；搜得到什么、落在哪见 ./search。 */
import { signal } from "@preact/signals";
import { flyReqSig, selSig, watersSig, worldSig, yearSig } from "../app/state.ts";
import { landing, searchAll, type Hit } from "./search.ts";
import type { World } from "../core/types.ts";

const itemsSig = signal<Hit[]>([]);
/** 搜了却一项都没有时的那个词；空串＝没在搜或搜得到 */
const missSig = signal("");
/* 键盘高亮项：每次重算候选都归零（否则换个词还沿用旧下标） */
const activeSig = signal(0);

function gotoResult(w: World, r: Hit): void {
  const { fly, sel, year } = landing(w, r, yearSig.peek());
  if (fly) flyReqSig.value = r.kind === "node" ? { ...fly, degPerPx: 0.045, ifAbove: 0.05 } : fly;
  selSig.value = sel;
  if (year != null) yearSig.value = year;
}

const ICO: Record<string, string> = { node: "●", faction: "⬢", edge: "〰", water: "≈" };

export function SearchBox() {
  const items = itemsSig.value, active = activeSig.value;
  const miss = missSig.value;
  const close = () => { itemsSig.value = []; missSig.value = ""; activeSig.value = 0; };
  const go = (r: Hit, box: HTMLInputElement | null) => {
    const w = worldSig.peek();
    if (w) gotoResult(w, r);
    close();
    if (box) { box.value = ""; box.blur(); }
  };
  return (
    <>
      <input id="searchBox" type="text" placeholder="🔎 搜地点/派系/战役/河湖" aria-label="搜地点、派系、战役、河湖" autocomplete="off"
        role="combobox" aria-expanded={items.length > 0} aria-controls="searchDrop" aria-autocomplete="list"
        aria-activedescendant={items.length ? `sd-${active}` : undefined}
        onInput={e => {
          const q = (e.currentTarget as HTMLInputElement).value, got = searchAll(worldSig.peek(), q, watersSig.peek());
          itemsSig.value = got;
          missSig.value = got.length || !worldSig.peek() ? "" : q.trim();
          activeSig.value = 0;
        }}
        onKeyDown={e => {
          const box = e.currentTarget as HTMLInputElement;
          // 输入法组字中：回车/Esc/上下键都是候选词操作（选字、翻页），一概不截（中文用户高频操作）
          if (e.isComposing || (e as unknown as { keyCode: number }).keyCode === 229) { e.stopPropagation(); return; }
          const n = itemsSig.peek().length;
          if (n && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();   // 否则光标窜到输入框首/末
            activeSig.value = (activeSig.peek() + (e.key === "ArrowDown" ? 1 : n - 1)) % n;   // 上下成环
          }
          else if (e.key === "Enter" && n) go(itemsSig.peek()[Math.min(activeSig.peek(), n - 1)], box);
          else if (e.key === "Escape") { close(); box.blur(); }
          e.stopPropagation();
        }}
        onBlur={() => setTimeout(close, 150)} />
      <span class="sk-hint" aria-hidden="true">{/Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</span>
      <div id="searchDrop" role={miss ? "status" : "listbox"} aria-label="搜索结果" style={{ display: items.length || miss ? "block" : "none" }}>
        {miss && <div class="sd-item" style={{ cursor: "default" }}>没有找到「{miss}」</div>}
        {items.map((r, i) => (
          <div key={i} id={`sd-${i}`} role="option" aria-selected={i === active}
            class={"sd-item" + (i === active ? " on" : "")}
            onMouseDown={e => { e.preventDefault(); go(r, document.getElementById("searchBox") as HTMLInputElement); }}>
            <span class="sd-k">{ICO[r.kind]}</span>{r.label}<span class="sub" style={{ float: "right" }}>{r.sub}</span>
          </div>
        ))}
      </div>
    </>
  );
}
