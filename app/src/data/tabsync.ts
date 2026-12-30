/* 多标签提醒（BroadcastChannel 协议层）：同一浏览器里两个标签开着**同一张图**时互相告知。
   起因：图库写入是「整份覆盖」（library.save 无条件 put 整个 world），两边各自保存会**互相静默
   吃掉**对方的改动——2026-07-27 双标签实测：A 加的地点在 B 保存后从库里消失，全程零提示。
   ⚠ **只提醒不拦截**（用户拍板）：兜住陈旧覆盖的是 save 里的版本守卫（guard.ts）。
   离页那一刻的写不读版本号，写不写只看这里记的「收到过别的标签存这张图」（savedElsewhere）。
   本模块不碰 DOM——BroadcastChannel 的创建与 onmessage 接线在外壳，这里只有协议与纯判定，
   便于 node:test 锁语义（同 worker/routeProto.ts 之例）。 */

export type TabMsg =
  | { t: "open"; map: string; tab: string }     // 我打开了这张图
  | { t: "here"; map: string; tab: string }     // 回应：我也开着这张图
  | { t: "saved"; map: string; tab: string };   // 我刚把这张图写进了图库
/** 启动招呼：收到广播的往返缓存页会被浏览器丢弃——旧页若冻在建库中途，新页开库要排在它后面等几十秒。
    活着的标签不认它（isTabMsg 拒收），所以不带图键 */
export type TabHello = { t: "boot"; tab: string };

/** 图键带来源前缀：浏览器图库的 id 与文件夹图库的文件名各成一套，别互相误认 */
export const tabMapKey = (source: string, mapId: string | null): string | null => mapId ? source + ":" + mapId : null;

export const TAB_WARN_OPEN = "这张图在另一个标签页也开着　两边各自保存会互相覆盖";
export const TAB_WARN_SAVED = "这张图刚在另一个标签页被保存　这里显示的已不是最新";

/** 广播消息的形状校验（同源但仍可能来自旧版本页面／别的功能） */
function isTabMsg(v: unknown): v is TabMsg {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (m.t === "open" || m.t === "here" || m.t === "saved") && typeof m.map === "string" && typeof m.tab === "string";
}

export interface TabSync {
  /** 本标签启动：开图库之前喊一声，把留在往返缓存里的旧页逐出 */
  hello(): void;
  /** 开图/换图/回图库（null）：换图即重置「已提醒」并向别的标签打招呼 */
  setMap(map: string | null): void;
  /** 本标签刚把当前图写进图库 */
  saved(): void;
  /** 开着这张图以来收到过别的标签存它的广播（换图复位） */
  savedElsewhere(): boolean;
  /** 收到广播（raw 未校验）：他图与自己发的一律忽略。每类提醒每张图只弹一次——自动保存每次编辑都会广播 saved */
  receive(raw: unknown): void;
}

export function createTabSync(tab: string, post: (m: TabMsg | TabHello) => void, warn: (text: string) => void): TabSync {
  const st = { map: null as string | null, warned: { open: false, saved: false } };
  return {
    hello() { post({ t: "boot", tab }); },
    setMap(map) {
      if (map === st.map) return;
      st.map = map;
      st.warned = { open: false, saved: false };
      if (map) post({ t: "open", map, tab });
    },
    saved() { if (st.map) post({ t: "saved", map: st.map, tab }); },
    savedElsewhere() { return st.warned.saved; },
    receive(raw) {
      if (!isTabMsg(raw) || !st.map || raw.map !== st.map || raw.tab === tab) return;
      if (raw.t === "open") post({ t: "here", map: st.map, tab });
      const kind = raw.t === "saved" ? "saved" : "open";
      if (st.warned[kind]) return;
      st.warned[kind] = true;
      warn(kind === "saved" ? TAB_WARN_SAVED : TAB_WARN_OPEN);
    }
  };
}
