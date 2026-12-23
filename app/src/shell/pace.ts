/* 归并连发：平时防抖（停下 ms 才跑一次）。战术图播放时每帧都换时刻，防抖会一直被推后、整段一次都不跑，
   所以放的时候改成每 playMs 跑一次。视域与腿账共用。 */
import { playingSig } from "../app/state.ts";

export interface Pace { poke(): void; cancel(): void }

export function pace(fn: () => void, ms: number, playMs: number): Pace {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => { clearTimeout(timer); timer = undefined; };
  return {
    poke() {
      const playing = playingSig.peek();
      if (playing && timer !== undefined) return;
      cancel();
      timer = setTimeout(() => { timer = undefined; fn(); }, playing ? playMs : ms);
    },
    cancel
  };
}
