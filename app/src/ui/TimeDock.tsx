/* 时间坞：战略图一条年轨；战术图一条日轨，「时」档下面再滑出一条时轨（当前日 ±1）。播放钮、填充、刻度、游标一律金＝时间语法。
   时刻、格子、范围、播放都归 core/time 与 app/state，这里只画、只接指针（按下即停播并落点，拖动跟随）。
   时轨拖着时窗口冻结（dragSub），否则跨过日界会重取窗口、光标下的时刻跳来跳去；抬手 subBump 重取 */
import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { eraPh, fmtMD, fmtT, fmtWhen, fmtWhenForm, fmtYear, fromT, monthsOf } from "../core/calendar.ts";
import { dragTo, evCurrentAt, fineInCell, phaseIndexAt, phasesIn, phasesOf } from "../core/time.ts";
import { addPhaseHere, dropPhase, fineTimesSig, libActionsSig, libViewSig, namePhase, playingSig, rangeSig, readOnlySig, setGrain, setSpan, slotsSig, stepTime, stopPlay,
  subDaySig, togglePlay, worldSig, yearSig } from "../app/state.ts";
import { useEscClose, useModalFocus } from "./modal.ts";
import { buildMarks, dockRead, hourWindow, shortWhen, subTicks, type EvMark } from "./timedock.ts";

/** 主轨实测宽（聚簇/避让的像素判定；ResizeObserver 更新，未测得前用 800 估） */
const trackW = signal(800);
/** 时轨拖拽结束后 +1：强制重渲以解冻窗口 */
const subBump = signal(0);
/** 开着的浮层：相位 / 改起止 */
const popSig = signal<"phases" | "span" | null>(null);
const closePop = (): void => { popSig.value = null; };
const jump = (t: number): void => { stopPlay(); yearSig.value = t; };

/** 相位浮层：点时刻跳转、就地改名、删除、在此刻新增、逐相位出图。只读态不给写的那几样 */
function PhasePop() {
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box); useEscClose(closePop);
  const { cal } = slotsSig.value, ro = readOnlySig.value, list = phasesOf(worldSig.value?.meta), shown = phasesIn(worldSig.value?.meta, rangeSig.value);
  const cur = phaseIndexAt(list, yearSig.value);
  return (
    <div class="dk-pop ph" role="dialog" aria-label="相位" ref={box} tabIndex={-1}>
      <div class="sec">相位<span class="cnt">{list.length}</span>
        <button type="button" class="mini tr" aria-label="关闭相位" title="关闭（Esc）" onClick={closePop}>✕</button></div>
      {list.length === 0 && <div class="hint">相位＝战役分帧的命名时刻{ro ? "，这张图里还没有。" : <>：把时间轴拨到要出帧的一刻，点「＋ 在此刻新增相位」。播放到相位停一拍，<kbd>PgUp</kbd>/<kbd>PgDn</kbd> 上下跳，分帧出图每个相位各出一张。</>}</div>}
      {list.map((p, i) => {
        const nm = p.名称 || `相位 ${i + 1}`, off = !shown.includes(p);
        return (
          <div key={p.t} class={"phrow" + (off ? " off" : "")} title={off ? "在时间轴的起止之外：轴上不画，播放与分帧出图跳过它" : undefined}>
            <span class={"phdot" + (i === cur ? " cur" : "")} aria-hidden="true" />
            <button type="button" class="link time" aria-current={i === cur ? "time" : undefined} aria-label={`跳到${nm}`} title={`拨时间轴到该相位 · ${fmtT(cal, p.t)}`} onClick={() => jump(p.t)}>{shortWhen(cal, p.t)}</button>
            {ro ? <span class="phname">{nm}</span> : <>
              <input class="fld" type="text" placeholder={`相位 ${i + 1}`} defaultValue={p.名称 || ""} key={p.t + ":" + (p.名称 || "")}
                aria-label={`${nm}的名字`} title="相位名（改完失焦即存）" onChange={e => namePhase(p.t, e.currentTarget.value)} />
              <button type="button" class="link del" aria-label={`删除${nm}`} title="删此相位" onClick={() => dropPhase(p.t)}>✕</button>
            </>}
          </div>
        );
      })}
      <div class="seg">
        {!ro && <button type="button" class="tbtn" title="把当前时刻记为一个相位（战役分帧锚点）" onClick={addPhaseHere}>＋ 在此刻新增相位</button>}
        <button type="button" class="tbtn" disabled={!shown.length} title="每个相位各出一张 PNG（当前视角与图层；浏览器会请求一次连续下载授权）" onClick={() => libActionsSig.peek()?.exportFrames()}>🎞 分帧出图</button>
      </div>
    </div>
  );
}

/** 改时间轴起止的浮层 */
function SpanPop() {
  const box = useRef<HTMLDivElement>(null), from = useRef<HTMLInputElement>(null), to = useRef<HTMLInputElement>(null);
  useModalFocus(box); useEscClose(closePop);
  const { cal, tac } = slotsSig.value;
  const [init] = useState(() => { const r = rangeSig.peek(); return [fmtWhenForm(cal, tac, r.min), fmtWhenForm(cal, tac, r.max)]; });
  const submit = (e: Event): void => {
    e.preventDefault();
    if (setSpan({ from: from.current!.value, to: to.current!.value })) closePop();
  };
  return (
    <div class="dk-pop span" role="dialog" aria-label="时间轴的起止" ref={box} tabIndex={-1}>
      <div class="sec">时间轴的起止
        <button type="button" class="mini tr" aria-label="关闭起止" title="关闭（Esc）" onClick={closePop}>✕</button></div>
      <form onSubmit={submit}>
        <div class="fx2">
          <div class="frow"><label for="dk_from">起</label><input class="fld" type="text" id="dk_from" ref={from} placeholder={eraPh(cal, tac)} defaultValue={init[0]} /></div>
          <div class="frow"><label for="dk_to">止</label><input class="fld" type="text" id="dk_to" ref={to} placeholder={eraPh(cal, tac)} defaultValue={init[1]} /></div>
        </div>
        <div class="seg">
          <button type="submit" class="tbtn">✔ 改起止</button>
          <button type="button" class="tbtn" disabled={!worldSig.value?.meta.span} title="撤掉自己定的起止，范围按图里的内容定" onClick={() => { if (setSpan(null)) closePop(); }}>按内容</button>
        </div>
      </form>
      <div class="hint">图里有内容落在外面时，时间轴自动撑开到它。{tac && "「止」只写日期＝那天零点；当天还有仗要打，就连钟点一起写。"}</div>
    </div>
  );
}

/** 时间轴一头的读数，点开改起止；只读态只是字 */
function EndLabel({ side, text }: { side: "left" | "right"; text: string }) {
  return readOnlySig.value ? <span class="mm" style={{ [side]: "0" }}>{text}</span>
    : <button type="button" class="mm tr" style={{ [side]: "0" }} title={`时间轴${side === "left" ? "起于" : "止于"} ${text}：点一下改起止`} aria-haspopup="dialog" aria-expanded={popSig.value === "span"}
        onPointerDown={e => e.stopPropagation()} onClick={() => { popSig.value = popSig.peek() === "span" ? null : "span"; }}>{text}</button>;
}

export function TimeDock() {
  subBump.value;
  const { min, max } = rangeSig.value;
  const y = yearSig.value;
  const slots = slotsSig.value, { cal, tac, fine } = slots;
  const playing = playingSig.value;
  const sub = tac && fine;   // 下层时轨只属战术图
  const span = max - min;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((y - min) / span) * 100)) : 0;

  const trackRef = useRef<HTMLDivElement>(null);
  const dragMain = useRef(false);
  const dragSub = useRef<{ w0: number; w1: number } | null>(null);
  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { const w = el.clientWidth; if (w && w !== trackW.peek()) trackW.value = w; });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(closePop, [libViewSig.value.mapId, libViewSig.value.open]);   // 换图、回图库就收起浮层

  const evs: EvMark[] = (worldSig.value ? worldSig.value.nodes : [])
    .filter(n => n.type === "event" && n.year != null)
    .map(n => ({ t: n.year as number, label: n.名称 || n.id }));
  const marks = buildMarks(evs, min, max, y, trackW.value, evCurrentAt);   // 同槽判定＝画布红圈/览面金显同一真源
  /* 相位金标记（战术分帧命名时刻）：轨下带小金菱,点击即跳（金＝时间语义正当用途）。
     须 stopPropagation 否则按下会落进主轨 scrub。 */
  const phasesL = tac ? phasesIn(worldSig.value?.meta, { min, max }) : [];
  const curPh = phaseIndexAt(phasesL, y);

  const read = dockRead(slots, y, playing);
  const fineTimes = fine ? [] : fineTimesSig.value, more = fineInCell(fineTimes, y);   // 粗档底下还有没有东西
  const endText = (t: number): string => tac ? shortWhen(cal, t) : fmtYear(cal, t, true);
  const cell = tac ? (fine ? "一时" : "一日") : (fine ? "一月" : "一年");

  const scrubMain = (el: HTMLElement, clientX: number): void => {
    const r = rangeSig.peek(), rect = el.getBoundingClientRect();
    if (!(rect.width > 0) || !(r.max > r.min)) return;
    const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    yearSig.value = dragTo(slotsSig.peek(), r.min + f * (r.max - r.min), r);
  };
  const endMain: JSX.PointerEventHandler<HTMLDivElement> = e => {
    dragMain.current = false;
    e.currentTarget.classList.remove("dragging");
  };

  /* —— 战术「时」细轨（V1 下层）——拖拽映射用冻结窗口，渲染窗口同源 —— */
  const win = dragSub.current || hourWindow(y, min, max);
  const wspan = win.w1 - win.w0;
  const dayLab = (d: number): string => {
    const p = fromT(cal, d);
    const withMonth = p.d === 1 || d === win.w0;
    return withMonth ? fmtMD(cal, p.m, p.d) : `${p.d}日`;
  };
  const ticks = sub ? subTicks(win.w0, win.w1, cal.hpd, dayLab) : [];
  const d0 = Math.floor(y);
  const tp = Math.min(100, Math.max(0, ((y - win.w0) / wspan) * 100));
  const scrubSub = (el: HTMLElement, clientX: number): void => {
    const w = dragSub.current;
    if (!w) return;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const r = rangeSig.peek();
    yearSig.value = dragTo(slotsSig.peek(), w.w0 + f * (w.w1 - w.w0), { min: Math.max(w.w0, r.min), max: Math.min(w.w1, r.max) });
  };
  const endSub: JSX.PointerEventHandler<HTMLDivElement> = e => {
    dragSub.current = null;
    e.currentTarget.classList.remove("dragging");
    subBump.value++;
  };

  return (
    <>
      <button class="dk-play tr" title={tac && phasesL.length ? "按相位播放 (P)" : "播放时间轴 (P)"} aria-label={playing ? "暂停" : "播放"} onClick={togglePlay}>{playing ? "⏸" : "▶"}</button>
      <button class="dk-step tr" title={"后退" + cell} aria-label="后退一步" onClick={() => stepTime(-1)}>‹</button>
      <button class="dk-step tr" title={"前进" + cell} aria-label="前进一步" onClick={() => stepTime(1)}>›</button>
      <div class="dk-year" title="时间为基底：疆域·归属·战役·地点/道路/地形的存在时段，一切依纪年显示">
        <span class="y">{read.main}</span><span class="s">{read.sub}</span>
      </div>
      {/* 位子一直留着、没有就藏：拖动中途冒出来会把轨道挤窄，光标下的时刻跟着变 */}
      {fineTimes.length > 0 && <button type="button" class="dk-more tr" style={{ visibility: more != null ? "visible" : "hidden" }}
        title={more != null ? `切到「${tac ? "时" : "月"}」档，跳到 ${fmtWhen(cal, tac, more)}` : undefined}
        onClick={() => { if (more != null) { setGrain(true); jump(more); } }}>本{tac ? "日" : "年"}另有<br />按{tac ? "时" : "月"}的动向</button>}
      <div class="dk-mid">
        <div class={"dk-track" + (tac ? " tac" : "")} ref={trackRef}
          onPointerDown={e => {
            stopPlay();
            dragMain.current = true;
            const el = e.currentTarget;
            el.classList.add("dragging");
            try { el.setPointerCapture(e.pointerId); } catch (x) {}
            scrubMain(el, e.clientX);
          }}
          onPointerMove={e => { if (dragMain.current) scrubMain(e.currentTarget, e.clientX); }}
          onPointerUp={endMain} onPointerCancel={endMain}>
          <div class="dk-rail"></div>
          <div class="fill" style={{ width: pct + "%" }}></div>
          {marks.map((m, i) => m.kind === "cluster"
            ? <span key={i} class={"cl" + (m.cur ? " cur" : "") + (m.fut ? " fut" : "")} style={{ left: m.pct + "%" }}>×{m.n}</span>
            : <Fragment key={i}>
                <span class={"tick" + (m.fut ? " fut" : "")} style={{ left: m.pct + "%" }}></span>
                {m.label != null && <span class={"tlab" + (m.cur ? " cur" : "") + (m.fut ? " fut" : "")} style={{ left: m.pct + "%" }}>{m.label}</span>}
              </Fragment>)}
          <EndLabel side="left" text={endText(min)} />
          <EndLabel side="right" text={endText(max)} />
          {span > 0 && phasesL.map((p, i) => (   /* 排在两头读数之后：头一个相位常压在读数上，点到的得是相位 */
            <button key={"ph" + i} type="button" class={"phm tr" + (i === curPh ? " cur" : "")}
              style={{ left: ((p.t - min) / span) * 100 + "%" }}
              title={`${p.名称 || `相位 ${i + 1}`} · ${fmtT(cal, p.t)}（点击跳转；PgUp/PgDn 上下相位）`}
              aria-label={`跳到相位：${p.名称 || i + 1}`}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => jump(p.t)} />
          ))}
          <span class="thumb" style={{ left: pct + "%" }}></span>
        </div>
        {tac && (
          <div class={"dk-sub" + (sub ? " on" : "")}
            onPointerDown={sub ? e => {
              stopPlay();
              const r = rangeSig.peek();
              dragSub.current = hourWindow(yearSig.peek(), r.min, r.max);
              const el = e.currentTarget;
              el.classList.add("dragging");
              try { el.setPointerCapture(e.pointerId); } catch (x) {}
              scrubSub(el, e.clientX);
            } : undefined}
            onPointerMove={sub ? e => { if (dragSub.current) scrubSub(e.currentTarget, e.clientX); } : undefined}
            onPointerUp={sub ? endSub : undefined} onPointerCancel={sub ? endSub : undefined}>
            {sub && <>
              {d0 >= win.w0 && d0 < win.w1 && <span class="zone" style={{ left: ((d0 - win.w0) / wspan) * 100 + "%", width: (100 / wspan) + "%" }}></span>}
              {ticks.map((t, i) => <Fragment key={i}>
                <span class={"htk" + (t.kind === "day" ? " big" : t.kind === "noon" ? " noon" : "")} style={{ left: t.pct + "%" }}></span>
                {t.label != null && <span class={"hlb" + (t.kind === "noon" ? " noon" : "") + (t.pct === 0 ? " edge" : "")} style={{ left: t.pct + "%" }}>{t.label}</span>}
              </Fragment>)}
              <span class="hth" style={{ left: tp + "%" }}></span>
            </>}
          </div>
        )}
      </div>
      {/* 粒度段控件按图种给两钮：战略＝年/月、战术＝日/时 */}
      <div class="dk-seg">
        <button aria-pressed={!fine} title={tac ? "时间步进：按日" : "时间步进：按年"} onClick={() => setGrain(false)}>{tac ? "日" : "年"}</button>
        <button aria-pressed={fine} title={tac ? `时间步进：一时（1/${cal.hpd} 日）——小时级战役分帧` : `时间步进：按月（1/${monthsOf(cal)} 年）——时段与事件年份亦可填「3107-3」`}
          onClick={() => setGrain(true)}>{tac ? "时" : "月"}</button>
      </div>
      {tac && <button type="button" class="dk-ph tr" title={`相位：战役分帧的命名时刻，逐个跳、${readOnlySig.value ? "" : "改名、"}出图`} aria-haspopup="dialog" aria-expanded={popSig.value === "phases"}
        onClick={() => { popSig.value = popSig.peek() === "phases" ? null : "phases"; }}>相位{phasesL.length > 0 && <span class="cnt">{phasesL.length}</span>}</button>}
      {popSig.value === "phases" && tac && <PhasePop />}
      {popSig.value === "span" && worldSig.value && <SpanPop />}
    </>
  );
}
