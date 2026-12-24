/* 帮助弹层的分节折叠：展开着哪几节、下次打开时展开哪一节。纯状态，组件在 HelpOverlay。 */

/** 上次看的那一节（本次会话内记着）；没看过＝null */
export const lastHelpSec: { at: string | null } = { at: null };
/** 打开帮助时：只展开上次看的那一节，没有（或那一节已不存在）就展开第一节 */
export const foldStart = (ids: readonly string[], last: string | null): ReadonlySet<string> => new Set([last && ids.includes(last) ? last : ids[0]]);
/** 点节头：展开或收起这一节，别的不动 */
export const foldToggle = (open: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
  const s = new Set(open);
  if (on) s.add(id); else s.delete(id);
  return s;
};
/** 点目录：展开那一节、别的不动。恒返回新集合——那一节本来就开着时也要重绘一遍，滚动才会发生 */
export const foldJump = (open: ReadonlySet<string>, id: string): ReadonlySet<string> => foldToggle(open, id, true);
