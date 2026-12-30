/* 地点/事件点编辑表单（UI 1:1 还原 v0.14 nodeEditForm/bindNodeInfo）：
   · 改完一格即存（ui/liveform），一步可撤销；空值删键，没动过的格与没渲染的行不传字段；
   · 字段框未填过时按类型模板预填，值留空的行不保存；
   · 战术图：年份/存在时段用「年-月-日」文本（parseYMD/fmtYMD），另有视域栏（火力逐圈 / 视野 / 现代图雷达）。
   输入用非受控 + key=节点id：换选中即重置，重渲不丢输入。 */
import { useRef, useState } from "preact/hooks";
import type { Ref } from "preact";
import { ARC_DEG, EVENT_TMPL, EVENT_TYPES, NODE_CATS, NODE_CAT_ORDER, NODE_STYLE, NODE_TMPL, NODE_TYPES, RADAR_M, RADAR_TGT_M, nodeCatOf, noteMarkChoices } from "../core/constants.ts";
import { TAC_CARRY_TIP, TAC_DIA_KM, TAC_DIA_TIP } from "../core/tactical.ts";
import { calOf, eraTy, fmtWhenForm } from "../core/calendar.ts";
import { SPAN_NOTE, fmtPeriod } from "../core/time.ts";
import { isModern, nodeEyeM } from "../core/units.ts";
import { commitEdit, deleteNodeAt, eventReqSig, isTacSig, modeSig, noteFormWarn, opDrawSig, pickFaction, selectOp, setMode, startOpDraw, tacReqSig, worldSig, yearSig } from "../app/state.ts";
import { inFrame, mapFrame } from "../core/frame.ts";
import { addOwner, applyNodeForm, changeNodeType, draftOfRange, moveNode, removeOwner, shownLon, updateOwner, type NodeFormValues, type NodeRangeDraft } from "../app/editops.ts";
import { mapLon } from "../core/geo.ts";
import { CertaintyChips } from "./CertaintyChips.tsx";
import { FactionOptions, FormActions, SpanInputs, SpanOwn } from "./FormParts.tsx";
import { kvShown, useLiveForm } from "./liveform.ts";
import { ERODE_MODES, erodeMode, type ErodeMode } from "../core/erode.ts";
import type { Meta, World, WorldNode } from "../core/types.ts";
import { tget } from "../core/util.ts";

/** 战役事件点的作战线列表 + 画线按钮（对齐旧 nodeEditForm 作战线段）。
    每条线的编辑（派系/部队/标注/粗细/翻转/删除）在地图上的悬浮框 OpBox。 */
function OpList({ n }: { n: WorldNode }) {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const cal = calOf((world.meta || {}).calendar);
  const draw = opDrawSig.value;
  return (
    <>
      <div class="sub" style={{ marginTop: "4px" }}>作战线（点一条，在图上的悬浮框里改）</div>
      {(n.ops || []).map((op, i) => {
        const of = op.side ? world.factions.find(f => f.id === op.side) : null;
        const span = (op.since != null || op.until != null) ? ` · ${fmtPeriod(cal, tac, op)}` : "";
        return (
          <div key={i} class="kv">
            <button type="button" class="link" onClick={() => selectOp(op.id!)}>{op.kind === "defense" ? "🛡" : "⚔"} {op.troop || op.label || `作战线 ${i + 1}`}</button>
            {" "}<span class="sub">粗{op.w || 3}{of ? " · " + (of.名称 || of.id) : ""}{span}{op.dash ? " · 虚线" : ""}</span>
          </div>
        );
      })}
      {/* 战略的归战略图：攻势线与防线挂在战役事件点上、只在战略图上新画；战术图的防线、轨迹与补给线是独立的线，在「军」面板里画 */}
      {tac ? <div class="hint">战术图的线在「军」面板里画。攻势线只在战略图上新画，这里已有的可以删</div>
        : <div class="seg">
          {/* 浏览态「随时编辑」里也可点：先入编辑模式（指针链只在 edit 消费画线态，工具轨随之自明），再武装 */}
          <button type="button" class="tbtn" onClick={() => { if (modeSig.peek() !== "edit") setMode("edit"); startOpDraw(n.id, "attack"); }}>⚔ 画攻势线</button>
          <button type="button" class="tbtn" onClick={() => { if (modeSig.peek() !== "edit") setMode("edit"); startOpDraw(n.id, "defense"); }}>🛡 画防线</button>
        </div>}
      {draw && draw.evId === n.id && (
        <div class="hint">画线中（{draw.kind === "defense" ? <>🛡防线：正面＝画线方向<b>左侧</b>，画完可翻转</> : <>⚔攻势线：末端＝箭头</>}）——在地图上<b>按住拖一笔</b>，松手成线；Esc/右键取消。</div>
      )}
    </>
  );
}

/** 归属沿革编辑器（净新——v0.14 仅提示改 JSON）：分时段归属的增删改，段序保持用户编排。 */
function OwnersEditor({ n }: { n: WorldNode }) {
  const owners = n.owners || [];
  const mut = (fn: (x: WorldNode, w: World) => void): boolean => commitEdit("node", w => w.nodes.find(y => y.id === n.id), fn);
  return (
    <div data-own="" style={{ display: "contents" }}>
      <div class="sub" style={{ marginTop: "4px" }}>归属沿革（分时段归属，覆盖上方固定归属；{SPAN_NOTE}）</div>
      {owners.map((o, i) => (
        <div key={n.id + ":o" + i}>
          <select class="fld" value={o.faction || ""} aria-label={`归属沿革 ${i + 1} · 派系`} onChange={e => { const v = (e.currentTarget as HTMLSelectElement).value; mut((x, w) => updateOwner(x, i, { faction: pickFaction(w, v) })); }}>
            <option value="">中立/自由</option>
            <FactionOptions cur={o.faction} />
          </select>
          <div class="seg">
            <SpanOwn id={`ef_ow${i}_`} name={`归属沿革 ${i + 1}`} span={o} onSet={v => mut(x => updateOwner(x, i, v))} />
            <button type="button" class="link" style={{ color: "var(--q-zhu)", alignSelf: "center" }} title="删除此段" aria-label={`删除归属沿革 ${i + 1}`} onClick={() => mut(x => removeOwner(x, i))}>✕</button>
          </div>
        </div>
      ))}
      <div class="seg"><button type="button" class="tbtn" onClick={() => mut(x => addOwner(x, yearSig.peek()))}>＋ 加一段归属</button></div>
    </div>
  );
}

/** 雷达站只在现代图的下拉里出；当前就是它时照列（否则改别的格时会被换成清单第一项） */
const offEraType = (t: string, modern: boolean, cur: string) => t === "radarsite" && !modern && cur !== t;

type RangeRow = NodeRangeDraft & { key: string };
let draftNo = 0;

export function NodeForm({ n }: { n: WorldNode }) {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const modern = isModern(world.meta);
  const cal = calOf((world.meta || {}).calendar);
  const isEv = n.type === "event";
  const isLabel = n.type === "label";
  const sight = tac && !isEv && !isLabel;   // 视域栏：战术图的普通地点
  /* 火力圈的行＝存着的圈 + 还没填半径的新行（只在本机，填上正数半径才存）。行按 key 认：后面的新行先填好就排到前面去，
     没填的那行换了行号，正按着的 ✕ 得跟着它走 */
  const saved: RangeRow[] = (n.ranges || []).map((r, i) => ({ ...draftOfRange(r), key: "s" + i }));
  const [drafts, setDrafts] = useState<RangeRow[]>([]);
  const rows = [...saved, ...drafts];
  const kvTyped = useRef<string | null>(null);
  const cat = nodeCatOf(n.type);   // 类型两级选择的当前类别；null=事件/标注/未知型
  const evt = tget(EVENT_TYPES, String(n.evtype)) ? String(n.evtype) : "battle";
  const isBattle = isEv && evt === "battle";
  const fsCur = String(n.fs || 13);
  const kvText = kvShown(n.字段, isEv ? (EVENT_TMPL[evt] || "") : (NODE_TMPL[n.type] || ""), kvTyped.current);
  const find = (w: World) => w.nodes.find(x => x.id === n.id);

  const { form, commit } = useLiveForm<Partial<NodeFormValues>>((r, over) => {
    /* 经纬度（战役复原按文档坐标表精确落点）：两格都得是数，否则坐标不动 */
    const ll = r.touched("ef_lon", "ef_lat"), lonIn = parseFloat(r.raw("ef_lon")), lat = parseFloat(r.raw("ef_lat"));
    const lon = lonIn === shownLon(world.meta, n.lon) ? n.lon : mapLon(world.meta, lonIn);   // 框里显示的是真实经度：没改就留原值，免得换算的末位把点挪一下
    const move = ll && isFinite(lon) && isFinite(lat);
    if (ll && !move) noteFormWarn("经纬度需成对填有效数字　坐标未改");
    if (move && !inFrame(mapFrame(world.meta), lon, lat)) noteFormWarn("坐标在图幅外　已移到图廓边上");   // moveNode 会钳进图幅，键入的数不能静默变
    /* 火力圈：半径不是正数的行不存——存着的圈留着原半径（要去掉它点 ✕），新行留在本机接着填 */
    let ranges: RangeRow[] | undefined;
    if (r.ids.some(id => id.startsWith("ef_rg"))) {
      const read = rows.map((d, i): RangeRow => ({ key: d.key, 名称: r.raw("ef_rgn" + i), km: r.raw("ef_rgk" + i),
        fire: r.raw("ef_rgf" + i) === "direct" ? "direct" : "arc", arcDeg: r.val("ef_rga" + i) ?? d.arcDeg }));
      read.forEach((d, i) => {
        if (parseFloat(d.km) > 0) return;
        if (r.touched("ef_rgk" + i)) noteFormWarn(`第 ${i + 1} 个火力圈的半径须为正数　${i < saved.length ? "半径未改" : "该圈未保存"}`);
        d.km = i < saved.length ? saved[i].km : "";
      });
      rows.forEach((_, i) => r.warn("ef_rga" + i, `第 ${i + 1} 个火力圈的射角`, `已回落 ${ARC_DEG}°`));
      ranges = read.filter(d => d.km);
      setDrafts(read.filter(d => !d.km));
    }
    r.warn("ef_r", "范围半径", "该项已清空");
    r.warn("ef_vision", "视野半径", "该项已清空");
    r.warn("ef_eye", "观察高度", "已回落类型缺省", true);
    r.warn("ef_radar", "雷达探测半径", "该项已清空");
    r.warn("ef_radarm", "天线高度", `已回落 ${RADAR_M} m`, true);
    r.warn("ef_radartgt", "雷达目标高度", `已回落 ${RADAR_TGT_M} m`, true);
    const kv = r.val("ef_kv"), fac = r.val("ef_fac");
    if (kv !== undefined) kvTyped.current = kv;
    const done = commitEdit("node", find, (t, w) => {
      if (move) moveNode(w, n.id, lon, lat);
      applyNodeForm(t, {
        名称: r.val("ef_name"), note: r.val("ef_note"), link: r.val("ef_link"), kv,
        faction: fac === undefined ? undefined : pickFaction(w, fac), radiusKm: r.val("ef_r"),
        since: r.when(cal, tac, "ef_since"), until: r.when(cal, tac, "ef_until"),
        ranges, vision: r.val("ef_vision"), eyeM: r.val("ef_eye"),
        radar: r.val("ef_radar"), radarM: r.val("ef_radarm"), radarTgtM: r.val("ef_radartgt"),
        year: r.when(cal, tac, "ef_year"), sides: r.val("ef_sides"), result: r.val("ef_result"),
        fs: r.val("ef_fs"), pin: r.val("ef_pin"), mark: r.val("ef_mark"), ...over
      });
    });
    return done || ranges !== undefined;   // 新行收进了本机草稿：会重绘，别先把框还原
  });
  const setType = (t: string) => {
    kvTyped.current = null;   // 属性模板跟着类型换
    commitEdit("node", find, x => changeNodeType(x, t, yearSig.peek(), v => !!tget(EVENT_TYPES, String(v))));
  };
  const dropRange = (i: number) => {
    if (i >= saved.length) setDrafts(drafts.filter((_, j) => j !== i - saved.length));
    else commitEdit("node", find, x => { x.ranges!.splice(i, 1); if (!x.ranges!.length) delete x.ranges; });
  };
  const genTac = () => {
    const at = (id: string) => form.ref.current?.querySelector<HTMLInputElement | HTMLSelectElement>("#" + id);
    tacReqSig.value = { type: "gen", evId: n.id, dia: Math.max(1, +(at("ef_tacdia")?.value ?? "") || 60), erode: readTacErode(at("ef_tacerode") as HTMLSelectElement) };
  };

  return (
    <div {...form} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      <div class="frow"><label for="ef_name">{isLabel ? "标注文本" : "名称"}</label>
        {isLabel
          ? <textarea class="fld" id="ef_name" rows={3} defaultValue={n.名称 || ""}
              placeholder="可多行；风向用箭头字符如 ↗；不确定加「？」「（一说…）」" />
          : <input class="fld" id="ef_name" defaultValue={n.名称 || ""} placeholder="地点名称" />}</div>
      {!isEv && !isLabel && (
        <div class="frow" data-own=""><label for="ef_type">类型</label>
          {/* 两级（2026-07-30）：类别 chips + 只列本类的下拉。换类别＝换成该类默认型（各记一步撤销）。
              未知/旧类型（nodeCatOf 取不到）回退全量下拉，免得归不了类的地点被锁死改不了型。 */}
          {cat && (
            <div class="chips" role="group" aria-label="类型 · 类别" style={{ marginBottom: "5px" }}>
              {NODE_CAT_ORDER.map(k => (
                <button key={k} type="button" class="ch tr" aria-pressed={cat === k}
                  title={NODE_CATS[k].types.map(t => NODE_STYLE[t].名).join(" / ")}
                  onClick={() => { if (k !== cat) setType(NODE_CATS[k].def); }}>{NODE_CATS[k].名}</button>
              ))}
            </div>
          )}
          <select class="fld" id="ef_type" title="改类型，表单随之切换" value={n.type}
            onChange={e => setType((e.currentTarget as HTMLSelectElement).value)}>
            {(cat ? NODE_CATS[cat].types : NODE_TYPES).filter(t => !offEraType(t, modern, n.type))
              .map(t => <option key={t} value={t}>{NODE_STYLE[t].sym} {NODE_STYLE[t].名}</option>)}
          </select></div>
      )}
      <div class="frow"><label>经纬度°（东经 / 北纬为正，±85）</label>
        <div class="fx2">
          <input class="fld" id="ef_lon" type="number" step={0.0001}
            defaultValue={String(shownLon(world.meta, n.lon))} placeholder="经度°" aria-label="经度°" title="经度（东经为正）——按坐标精确落点；拖动地点亦可" />
          <input class="fld" id="ef_lat" type="number" step={0.0001}
            defaultValue={String(n.lat)} placeholder="纬度°" aria-label="纬度°" title="纬度（北纬为正，±85）" />
        </div></div>
      {isEv && (
        <div class="frow" data-own=""><label for="ef_evtype">事件子类型（仅战役带 对阵/结果/作战线）</label>
          <select class="fld" id="ef_evtype" title="事件子类型：只有战役带 对阵/结果/作战线" value={evt}
            onChange={e => {
              const v = (e.currentTarget as HTMLSelectElement).value;
              kvTyped.current = null;
              commitEdit("node", find, x => { x.evtype = v; });
            }}>
            {Object.keys(EVENT_TYPES).map(k => <option key={k} value={k}>{EVENT_TYPES[k].sym} {EVENT_TYPES[k].名}</option>)}
          </select></div>
      )}
      {isEv && <div class="frow"><label for="ef_year">{tac ? "发生日" : "发生年份"} · 时间轴据此定位</label>
        <input class="fld" id="ef_year" type={eraTy(cal, tac)}
          placeholder={tac
            ? (cal.kind === "earth" ? "年-月-日，可带时刻 13:30；前N＝公元前" : "年-月-日，如 3107-3-7")
            : (cal.kind === "earth" ? "公元年 或 年-月；前N＝公元前" : `${cal.era} 纪年，可带 -月`)}
          defaultValue={n.year != null ? fmtWhenForm(cal, tac, n.year) : ""} /></div>}
      {isEv && (n.tacmap || !tac) && (
        <div class="seg" data-own="" style={{ alignItems: "center" }}>
          <button type="button" class="tbtn" title={n.tacmap ? "重新生成一张战术图并改链到它（旧图保留在图库）" : "以此事件为中心，生成一张小范围的战场图"} onClick={genTac}>{n.tacmap ? "⟳ 重新生成战术图" : "⚔ 生成战术图"}</button>
          <input class="fld" id="ef_tacdia" type="number" min={TAC_DIA_KM[0]} max={TAC_DIA_KM[1]} step={10} defaultValue="60" style={{ width: "6em" }} title={TAC_DIA_TIP} aria-label="战场直径 km" />
          <span class="sub">km 直径</span>
          <TacErodeSelect id="ef_tacerode" meta={worldSig.value?.meta} />
          <span class="sub" style={{ flexBasis: "100%" }}>{TAC_CARRY_TIP}</span>
        </div>
      )}
      {isBattle && <div class="frow"><label for="ef_sides">对阵</label>
        <input class="fld" id="ef_sides" defaultValue={typeof n.sides === "string" ? n.sides : ""} placeholder="如 起义军 vs 帝国" /></div>}
      {isBattle && <div class="frow"><label for="ef_result">结果</label>
        <input class="fld" id="ef_result" defaultValue={typeof n.result === "string" ? n.result : ""} placeholder="如 官军克偃师" /></div>}
      {isBattle && <OpList n={n} />}
      {isLabel && (tac || n.mark) && (
        <div class="frow"><label for="ef_mark">战场记号（画在落点上，文字排到右边、可以不写）</label>
          <select class="fld" id="ef_mark" title="留在地上的事；跟着部队走的（交战、溃退、起火）在部队动向里设">
            <option value="" selected={!n.mark}>（无，只有文字）</option>
            {noteMarkChoices(modern, n.mark).map(([k, t]) => <option key={k} value={k} selected={n.mark === k}>{t}</option>)}
          </select></div>
      )}
      {isLabel && (
        <div class="frow"><label>字号 · 屏幕锚定</label>
          <div class="fx2">
            <select class="fld" id="ef_fs" aria-label="字号" title="字号（图面文字大小）">
              {![11, 13, 17].includes(+fsCur) && <option value={fsCur} selected>{fsCur}px（自定义）</option>}
              <option value="11" selected={+fsCur === 11}>小注 11px</option>
              <option value="13" selected={+fsCur === 13}>正文 13px</option>
              <option value="17" selected={+fsCur === 17}>标题 17px</option>
            </select>
            <select class="fld" id="ef_pin" aria-label="屏幕锚定" title="屏幕角固定：帧标题/图注块不随地图平移，同角多条按时段轮换；固定后画布不可点选，经搜索或撤销管理">
              <option value="" selected={!n.pin}>📍 地图锚定</option>
              <option value="nw" selected={n.pin === "nw"}>⌜ 左上角固定</option>
              <option value="ne" selected={n.pin === "ne"}>⌝ 右上角固定</option>
              <option value="sw" selected={n.pin === "sw"}>⌞ 左下角固定</option>
              <option value="se" selected={n.pin === "se"}>⌟ 右下角固定</option>
            </select>
          </div></div>
      )}
      {!isEv && (
        <div class="frow"><label for="ef_fac">归属</label>
          <select class="fld" id="ef_fac">
            <option value="" selected={!n.faction}>（无/中立）</option>
            <FactionOptions cur={n.faction} />
          </select></div>
      )}
      {!isEv && !isLabel && (
        <details class="fgroup" open>
          <summary>归属沿革</summary>
          <div class="fin"><OwnersEditor n={n} /></div>
        </details>
      )}
      {!isEv && !isLabel && <div class="frow"><label for="ef_r">范围半径 km（{n.type === "resource" ? "矿脉/产区幅员" : "城郊/地域幅员"}，留空＝仅一点）</label>
        <input class="fld" id="ef_r" type="number" min={0} step={1} defaultValue={n.radiusKm ? String(n.radiusKm) : ""} placeholder="如 120" /></div>}
      {!isLabel && <CertaintyChips id="ef_cert" value={typeof n.certainty === "string" ? n.certainty : ""} onSet={certainty => commit({ certainty })} />}
      {!isEv && (
        <div class="frow"><label>存在 · 起 / 止（{SPAN_NOTE}）</label>
          <div class="fx2">
            <SpanInputs id="ef_" name="存在" span={n} />
          </div></div>
      )}
      {sight && (
        <details class="fgroup" open>
          <summary>视域 · 火力 / 视野{modern ? " / 雷达" : ""}</summary>
          <div class="fin">
            <div class="sub">火力圈可多个，各自选直射（按视线裁）或曲射（按射角弹道裁）；圈线是名义半径，图上只填打得到的格</div>
            {rows.map((r, i) => (
              <div key={r.key} class="frow"><label>火力圈 {i + 1} · 名称 / 半径 km · 直射 / 曲射{r.fire === "arc" ? " · 射角°" : ""}</label>
                <div class="fx2">
                  <input class="fld" id={"ef_rgn" + i} defaultValue={r.名称} placeholder="如 岸炮 / 床弩" aria-label={`火力圈 ${i + 1} · 名称`} />
                  <button type="button" class="link" style={{ color: "var(--q-zhu)", alignSelf: "center" }} title="删除此圈" aria-label={`删除火力圈 ${i + 1}`}
                    onClick={() => dropRange(i)}>✕</button>
                </div>
                <div class="fx2">
                  <input class="fld" id={"ef_rgk" + i} type="number" min={0} step={0.1} defaultValue={r.km} placeholder="半径 km" aria-label={`火力圈 ${i + 1} · 半径 km`} />
                  <select class="fld" id={"ef_rgf" + i} aria-label={`火力圈 ${i + 1} · 直射 / 曲射`} title="直射＝按视线裁（眼位＝所在处高程＋观察高度）；曲射＝按固定射角的弹道裁，挡在弹道之上的山打不过去">
                    <option value="arc" selected={r.fire === "arc"}>曲射</option>
                    <option value="direct" selected={r.fire === "direct"}>直射</option>
                  </select>
                  {r.fire === "arc" && <input class="fld" id={"ef_rga" + i} type="number" min={5} max={85} step={1} defaultValue={r.arcDeg} aria-label={`火力圈 ${i + 1} · 射角°`}
                    placeholder={`自动 ${ARC_DEG}°`} title={`曲射射角（度）：${ARC_DEG}° 是最大射程射角；迫击炮 45～85、投石机约 45。留空＝${ARC_DEG}°`} />}
                </div></div>
            ))}
            <div class="seg"><button type="button" class="tbtn" onClick={() => setDrafts([...drafts, { key: "d" + ++draftNo, 名称: "", km: "", fire: "arc", arcDeg: "" }])}>＋ 加一个火力圈</button></div>
            <div class="frow"><label>视野半径 km（留空＝不画）· 观察高度 m</label>
              <div class="fx2">
                <input class="fld" id="ef_vision" type="number" min={0} step={0.1} defaultValue={typeof n.vision === "number" && n.vision > 0 ? String(n.vision) : ""}
                  placeholder="不画" aria-label="视野半径 km" title="瞭望半径：圈内只填视线可达的格（地形遮挡与地平线都计入）；编辑态选中后可拖圈左侧手柄调节" />
                <input class="fld" id="ef_eye" type="number" min={0} step="any" defaultValue={typeof n.eyeM === "number" && n.eyeM >= 0 ? String(n.eyeM) : ""}
                  placeholder={`自动 ${nodeEyeM({ ...n, eyeM: undefined })}`} aria-label="观察高度 m"
                  title="眼位离地面的高度（米）：城楼、望楼、炮台胸墙；留空＝按类型缺省。视野圈与直射火力圈共用" />
              </div></div>
            {modern && <div class="frow"><label>雷达 探测半径 km（留空＝无）· 天线高度 m · 目标高度 m</label>
              <div class="fx2">
                <input class="fld" id="ef_radar" type="number" min={0} step={1} defaultValue={typeof n.radar === "number" && n.radar > 0 ? String(n.radar) : ""}
                  placeholder="如 80" aria-label="雷达 探测半径 km" title="雷达探测半径：图上只填雷达视线可达的格（折射按 4/3 地球半径），圈线点划" />
                <input class="fld" id="ef_radarm" type="number" min={0} step="any" defaultValue={typeof n.radarM === "number" && n.radarM >= 0 ? String(n.radarM) : ""}
                  placeholder={`自动 ${RADAR_M}`} aria-label="天线高度 m" title={`天线离地面的高度（米）；留空＝${RADAR_M} m`} />
                <input class="fld" id="ef_radartgt" type="number" min={0} step="any" defaultValue={typeof n.radarTgtM === "number" && n.radarTgtM >= 0 ? String(n.radarTgtM) : ""}
                  placeholder={`自动 ${RADAR_TGT_M}`} aria-label="目标高度 m" title={`假定目标离地面的高度（米）：低空 ${RADAR_TGT_M}、中空数千；目标越高，地平线越远。留空＝${RADAR_TGT_M} m`} />
              </div></div>}
          </div>
        </details>
      )}
      <details class="fgroup" open>
        <summary>属性 · 说明 · 双链</summary>
        <div class="fin">
          <div class="frow"><label for="ef_kv">属性（每行「键：值」，值留空的行不保存）</label>
            <textarea class="fld" id="ef_kv" rows={5} defaultValue={kvText} /></div>
          <div class="frow"><label for="ef_note">说明</label>
            <textarea class="fld" id="ef_note" rows={3} defaultValue={typeof n.note === "string" ? n.note : ""} placeholder="说明" /></div>
          <div class="frow"><label for="ef_link">Obsidian 双链（不含 [[]]）</label>
            <input class="fld" id="ef_link" defaultValue={n.link || ""} placeholder={isLabel ? "目标笔记名" : `自动（${n.名称 || "当前名称"}）`} /></div>
        </div>
      </details>
      <FormActions del={() => deleteNodeAt(n.id)} what={isEv ? "事件点" : isLabel ? "标注" : "地点"}>
        {!isEv && !isLabel && <button class="bt ghost tr" onClick={() => { eventReqSig.value = n.id; }}>▽ 在此地新增事件点</button>}
      </FormActions>
    </div>
  );
}

/** 生成战术图的侵蚀计算档（事件卡片与事件表单共用）：预选母图的档——母图上还没侵蚀的涂改，子图缺省也不侵蚀 */
export function TacErodeSelect({ id, meta, sref }: { id?: string; meta: Meta | undefined; sref?: Ref<HTMLSelectElement> }) {
  const cur = erodeMode(meta);
  return (
    <select class="fld" id={id} ref={sref} style={{ width: "auto" }} aria-label="子图侵蚀计算"
      title="子图的侵蚀计算：自动＝带过去的涂改都被侵蚀，之后每次涂改自动重算；手动＝母图上侵蚀过的涂改在子图上照样侵蚀、没侵蚀的原样保留，之后笔落即最终、点「侵蚀」才重算；关闭＝不侵蚀。预选与母图相同，生成后可在设置里改">
      {(Object.keys(ERODE_MODES) as ErodeMode[]).map(k => <option key={k} value={k} selected={cur === k}>侵蚀 · {ERODE_MODES[k].名}</option>)}
    </select>
  );
}
/** 下拉的值 → 档；读不到＝不传（core 按母图定） */
export function readTacErode(el: HTMLSelectElement | null | undefined): ErodeMode | undefined {
  const v = el?.value;
  return v === "all" || v === "base" || v === "none" ? v : undefined;
}
