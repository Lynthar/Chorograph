/* 一条 Worker 车道：懒建、按单号收回执。崩了或撤了，在飞的单一律以 null 收场——调用方的 promise 不许悬着 */
import type { RouteReply, RouteRequest } from "./routeProto.ts";

type Ask = RouteRequest & { id: number };

export interface Lane {
  /** 手里这条 Worker；没建、崩了、撤了＝null */
  readonly w: Worker | null;
  /** 在飞的单数 */
  readonly busy: number;
  /** 手里这条，没有就建。建不出来、或崩过而 crashFinal 的返 null，revive 之前都不再试 */
  ensure(): Worker | null;
  /** 发一单。拿不到 Worker 或车道半路没了＝null；postMessage 同步抛（克隆不了）以拒绝收场 */
  ask(msg: Ask, transfer?: Transferable[]): Promise<RouteReply | null>;
  /** 丢掉手里这条：撤单与收摊用，下一单照样懒建新的 */
  kill(): void;
  /** 清掉「不再建」的记号 */
  revive(): void;
}

/**
 * @param spawn 建 Worker；抛＝建不出来
 * @param crashFinal 崩了就不再建（退路另有的车道）；false＝下一单懒建新的
 */
export function createLane(spawn: () => Worker, crashFinal: boolean): Lane {
  let w: Worker | null = null, dead = false;
  const pend = new Map<number, (r: RouteReply | null) => void>();
  const kill = (): void => {
    try { w?.terminate(); } catch { /* 已死 */ }
    w = null;
    for (const res of pend.values()) res(null);
    pend.clear();
  };
  const ensure = (): Worker | null => {
    if (w || dead) return w;
    try {
      const nw = spawn(), crash = (): void => { if (w === nw) { dead = crashFinal; kill(); } };   // 只认自己：换掉的 Worker 迟到的错误不许杀新车道
      w = nw;
      nw.onmessage = e => { const r = e.data as RouteReply, f = pend.get(r.id); if (f) { pend.delete(r.id); f(r); } };
      nw.onerror = crash;
      nw.onmessageerror = crash;   // 回程克隆失败同样判崩，否则那一单永不收场
    } catch { w = null; dead = true; }
    return w;
  };
  return {
    get w() { return w; },
    get busy() { return pend.size; },
    ensure,
    ask(msg, transfer = []) {
      const to = ensure();
      if (!to) return Promise.resolve(null);
      return new Promise(res => { pend.set(msg.id, res); to.postMessage(msg, transfer); });
    },
    kill,
    revive() { dead = false; }
  };
}
