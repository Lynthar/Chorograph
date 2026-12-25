/* 部队编辑表单：改完一格即存（ui/liveform）。名称与动向（检查器从 children 传进来）在前，随后是整场不变的兵种与记号，
   再是「出场时」的值——动向里改过之后此刻是另一个数，旁边写「此刻 …」（ui/unitnow）。
   没动过的格与没渲染的行（战略图上的士气、火力、视野、阵形）不传字段：传空串＝把手编档里的键清掉。 */
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { ALL_KINDS, ARC_DEG, ARM_NAME, MARK_SHAPES, MODERN_KINDS, RADAR_M, RADAR_TGT_M, UNIT_KINDS, armOptional } from "../core/constants.ts";
import { DEPTH_RATIO, hasGear, isModern, marchStamped, unitArm, unitEyeM, unitFireDirect, unitFireKm, unitFootKm, unitOrg, unitShape, unitSpeed } from "../core/units.ts";
import { applyUnitForm, type UnitFormValues } from "../app/editops.ts";
import { commitEdit, deleteUnitAt, isTacSig, noteFormWarn, pickFaction, worldSig, yearSig } from "../app/state.ts";
import type { Arm, MarkShape, Unit } from "../core/types.ts";
import { tget } from "../core/util.ts";
import { FactionOptions, Fold, FormActions } from "./FormParts.tsx";
import { useLiveForm } from "./liveform.ts";
import { unitNow } from "./unitnow.ts";
import { dayNote, marchKmh } from "./marchread.ts";
import { calOf } from "../core/calendar.ts";

/** 正数（或 allowZero 时的非负数）→ 框里的字；别的＝空 */
const numText = (v: unknown, allowZero = false): string => typeof v === "number" && isFinite(v) && (allowZero ? v >= 0 : v > 0) ? String(v) : "";

export function UnitForm({ u, children }: { u: Unit; children?: ComponentChildren }) {
  const world = worldSig.value!;
  const tac = isTacSig.value;
  const modern = isModern(world.meta);
  const kind = u.kind || (modern ? "mcomb" : "linf"), arm = unitArm(u), direct = unitFireDirect(u);
  const fw = modern ? "防区" : "阵形";   // 现代图的正面·纵深叫防区（防御地段，不是战列），数据键不变
  const col = typeof u.color === "string" ? u.color : "";   // 空＝跟出场时的派系（拾色框里显示派系色）
  const facCol = world.factions.find(x => x.id === u.faction)?.color || "#a03030";
  const names = world.meta.markNames || {}, hpd = calOf(world.meta.calendar).hpd;
  /* 兵种下拉按时代给清单（古代表被平价基线锁着，现代另立一张）；查表仍走合表。
     当前兵种不在本代清单里时**必须另立一项**——否则改别的格时会把它静默换成清单第一项。 */
  const kindList = modern ? MODERN_KINDS : UNIT_KINDS;
  const kd = tget(ALL_KINDS, kind) || UNIT_KINDS.linf;
  const offEra = tget(kindList, kind) ? null : tget(ALL_KINDS, kind);
  /* 飞行部队：眼位与天线＝飞行高度（观察高度、天线高度两格不出），火力恒直射（射击方式不出） */
  const air = (armOptional(kind) ? arm : kd.arm) === "air";
  const foot = unitFootKm(u);
  /* 本图已有的上级（下拉提示）：同名才算一组，手敲容易差一个字 */
  const orgs = [...new Set((world.units || []).flatMap(x => [unitOrg(x), ...(x.track || []).map(q => typeof q.org === "string" ? q.org.trim() : "")]).filter(Boolean))].sort();
  /* 装备名的下拉提示：本图用过的在前（同名才合计到一起），再是这个时代常用的几样 */
  const gears = [...new Set([...(world.units || []).map(x => typeof x.gear === "string" ? x.gear.trim() : "").filter(Boolean).sort(), ...(modern ? ["坦克", "车辆", "飞机", "火炮", "舰艇"] : ["船", "战车", "战马", "火炮"])])];
  /* 兵力的输入单位：开表单时按出场兵力取（≥1 万用「万」，同 fmtStrength），之后由用户换 */
  const [mul, setMul] = useState(() => (u.strength as number) >= 10000 ? 10000 : 1);
  const inUnit = (v: unknown): string => typeof v === "number" && isFinite(v) && v > 0 ? String(+(v / mul).toFixed(4)) : "";

  const now = unitNow(u, yearSig.value, id => world.factions.find(x => x.id === id)?.名称 || id);
  /** 这一格此刻的值与出场时不同：写在标签下面 */
  const nowRow = (...ks: (keyof typeof now)[]) => { const s = ks.map(k => now[k]).filter(Boolean); return s.length > 0 && <div class="sub">此刻 {s.join(" · ")}</div>; };

  const { form, commit } = useLiveForm<Partial<UnitFormValues>>((r, over) => {
    r.warn("uf_str", "兵力", "该项已清空");
    r.warn("uf_full", "满编", "已回落兵力");
    r.warn("uf_gearn", "装备数量", "该项已清空");
    r.warn("uf_gearfull", "装备满编", "已回落装备数量");
    /* 是正数但凑不满一人（一件）：取整成 0 存不下，当没填——照样要说一声 */
    for (const [id, 名, tail] of [["uf_gearn", "装备数量", "该项已清空"], ["uf_gearfull", "装备满编", "已回落装备数量"]] as const) {
      const n = parseFloat(r.val(id) ?? "");
      if (n > 0 && Math.round(n) < 1) noteFormWarn(`${名}不足一件　${tail}`);
    }
    const strengthUnit = r.raw("uf_strunit"), unitHit = r.touched("uf_strunit");
    for (const [id, 名, tail] of [["uf_str", "兵力", "该项已清空"], ["uf_full", "满编", "已回落兵力"]] as const) {
      const n = parseFloat(r.val(id) ?? "") * +strengthUnit;
      if (n > 0 && Math.round(n) < 1) noteFormWarn(`${名}不足一人　${tail}`);
    }
    r.warn("uf_speed", "速度", "已回落兵种默认");
    r.warn("uf_morale", "士气", "该项已清空", true);
    r.warn("uf_range", "火力半径", "该项已清空");
    r.warn("uf_arc", "射角", `已回落 ${ARC_DEG}°`);
    r.warn("uf_vision", "视野半径", "该项已清空");
    r.warn("uf_eye", "观察高度", "已回落兵种缺省", true);
    r.warn("uf_radar", "雷达探测半径", "该项已清空");
    r.warn("uf_radarm", "天线高度", `已回落 ${RADAR_M} m`, true);
    r.warn("uf_radartgt", "雷达目标高度", `已回落 ${RADAR_TGT_M} m`, true);
    r.warn("uf_alt", "飞行高度", "该项已清空", true);
    r.warn("uf_front", `${fw}正面`, "该项已清空");
    r.warn("uf_depth", `${fw}纵深`, "该项已清空");
    /* 换兵种：移动方式与射击方式都回新兵种的缺省。射击方式显式落键——沿用旧兵种的档，火炮改成装甲就静默成了曲射 */
    const k = r.val("uf_kind"), nk = k === undefined ? null : tget(ALL_KINDS, k), fac = r.val("uf_fac");
    const fire = !nk ? r.val("uf_fire") : tac && !nk.noFire && nk.arm !== "air" ? (unitFireDirect({ kind: k } as Unit) ? "direct" : "arc") : undefined;
    return commitEdit("unit", w => (w.units || []).find(x => x.id === u.id), (t, w) => applyUnitForm(t, {
      名称: r.val("uf_name"), faction: fac === undefined ? undefined : pickFaction(w, fac), kind: k, arm: r.val("uf_arm"),
      strength: unitHit ? r.raw("uf_str") : r.val("uf_str"), strengthUnit, full: unitHit ? r.raw("uf_full") : r.val("uf_full"), shape: r.val("uf_shape"), color: r.val("uf_color"),
      gear: r.val("uf_gear"), gearN: r.val("uf_gearn"), gearFull: r.val("uf_gearfull"),
      speed: r.val("uf_speed"), morale: r.val("uf_morale"),
      range: r.val("uf_range"), fire, arcDeg: r.val("uf_arc"), vision: r.val("uf_vision"), eyeM: r.val("uf_eye"),
      radar: r.val("uf_radar"), radarM: r.val("uf_radarm"), radarTgtM: r.val("uf_radartgt"), altM: r.val("uf_alt"), note: r.val("uf_note"),
      frontKm: r.val("uf_front"), depthKm: r.val("uf_depth"), org: r.val("uf_org"), ...over
    }));
  });

  return (
    <div {...form} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      <div class="frow"><label for="uf_name">名称</label>
        <input class="fld" id="uf_name" defaultValue={u.名称 || ""} placeholder="部队名称" /></div>
      {children}
      <Fold name="兵种与记号">
        <div class="frow"><label for="uf_kind">兵种（定默认速度 · 默认移动方式 · 有无火力）</label>
          <select class="fld" id="uf_kind" title="兵种：决定默认速度、默认移动方式、有无火力投射与观察高度缺省；图上的记号形状另在下面一栏选">
            {offEra && <option value={kind} selected>{offEra.glyph} {offEra.名}（他代 · {offEra.v}km/日）</option>}
            {Object.entries(kindList).map(([k, d]) => <option key={k} value={k} selected={kind === k}>{d.glyph} {d.名}（{d.v}km/日）</option>)}
          </select></div>
        {armOptional(kind) && (
          <div class="frow"><label for="uf_arm">移动方式（换兵种即回默认，可另择）</label>
            <select class="fld" id="uf_arm" title="移动方式决定寻路：陆行翻山绕水、水行只走水域、飞行走直线">
              {(Object.keys(ARM_NAME) as Arm[]).map(a => <option key={a} value={a} selected={arm === a}>{ARM_NAME[a]}</option>)}
            </select></div>
        )}
        <div class="frow"><label>记号 · 形状与颜色（形状代表什么在设置里约定）</label>
          <div class="fx2">
            <select class="fld" id="uf_shape" aria-label="记号形状" title="图上记号的形状：方块 / 圆 / 三角，各代表什么由你约定（设置里填了的进出图图例）">
              {(Object.keys(MARK_SHAPES) as MarkShape[]).map(k => <option key={k} value={k} selected={unitShape(u) === k}>{MARK_SHAPES[k]}{names[k] ? `（${names[k]}）` : ""}</option>)}
            </select>
            <input class="fld" id="uf_color" type="color" aria-label="记号颜色" defaultValue={col || facCol} style={{ flex: "0 0 3em", padding: "1px" }}
              title="这支部队自己的颜色：记号、箭头与标签都用它；不设＝所属派系色" />
            <button type="button" class="bt ghost" style={{ flex: "none", padding: "0 6px" }} disabled={!col} title="回到所属派系的颜色" onClick={() => commit({ color: "" })}>用派系色</button>
          </div></div>
      </Fold>
      <Fold name="出场时">
        <div class="sub">部队入场那一刻的值，动向里没改过就一直用它。拖时间轴不改这里；中途的变化在上面「动向」里填。</div>
        <div class="frow"><label for="uf_fac">所属派系</label>{nowRow("faction")}
          <select class="fld" id="uf_fac">
            <option value="" selected={!world.factions.some(x => x.id === u.faction)}>（无所属）</option>
            <FactionOptions cur={u.faction} />
          </select></div>
        <div class="frow"><label for="uf_org">上级（留空＝没有）</label>{nowRow("org")}
          <input class="fld" id="uf_org" defaultValue={unitOrg(u)} placeholder="如 第 I 军" list="uf_orgs"
            title="上级编制：同一派系里上级相同的部队，图上挨着时并成一个军级记号或圈成一组，只出一个标签" />
          <datalist id="uf_orgs">{orgs.map(o => <option key={o} value={o} />)}</datalist></div>
        <div class="frow"><label>兵力 · 满编（数值 · 存档统一记人数；满编留空＝取兵力）</label>{nowRow("strength")}
          <div class="fx2">
            <input class="fld" id="uf_str" aria-label="兵力" type="number" min={0} step="any" defaultValue={inUnit(u.strength)} placeholder="如 45"
              title="只收数值：图上标签与列表按人数自动折算显示（≥1 万记作「45万」）。这是出场时的，动向里逐航点可改" />
            <input class="fld" id="uf_full" aria-label="满编" type="number" min={0} step="any" defaultValue={inUnit(u.full)} placeholder="自动"
              title="满编：图上的记号按「当前兵力 ÷ 满编」自下往上填色，打掉多少留白多少；留空＝取左边的兵力" />
            <select class="fld" id="uf_strunit" aria-label="兵力 · 输入单位" title="输入单位：仅为免数零，存档一律折成人数。换单位＝左边的数按新单位算"
              onChange={e => setMul(+(e.currentTarget as HTMLSelectElement).value)}>
              <option value="1" selected={mul === 1}>人</option>
              <option value="1000" selected={mul === 1000}>千</option>
              <option value="10000" selected={mul === 10000}>万</option>
            </select>
          </div></div>
        <div class="frow"><label>装备 · 数量 · 满编（坦克、船、飞机……不与人数相加）</label>{nowRow("gearN")}
          <div class="fx2">
            <input class="fld" id="uf_gear" aria-label="装备名称" defaultValue={typeof u.gear === "string" ? u.gear : ""} placeholder="如 坦克" list="uf_gears"
              title="装备叫什么由你定。合计时名字相同的加在一起，不同的分开写" />
            <datalist id="uf_gears">{gears.map(g => <option key={g} value={g} />)}</datalist>
            <input class="fld" id="uf_gearn" aria-label="装备数量" type="number" min={0} step={1} defaultValue={numText(u.gearN)} placeholder="如 160"
              title="出场时有多少件，动向里逐航点可改" />
            <input class="fld" id="uf_gearfull" aria-label="装备满编" type="number" min={0} step={1} defaultValue={numText(u.gearFull)} placeholder="自动"
              title="装备的满编；留空＝取左边的数量" />
          </div>
          {hasGear(u) && <label><input type="checkbox" id="uf_lead" checked={u.lead === "gear"}
            onChange={e => commit({ lead: e.currentTarget.checked ? "gear" : "" })} /> 以装备为主：记号填充与标签看它</label>}</div>
        <div class="frow"><label for="uf_speed">速度 km/日（留空＝兵种默认 {kd.v}）</label>{nowRow("speed")}
          <input class="fld" id="uf_speed" type="number" min={1} step="any" defaultValue={u.speed ? String(u.speed) : ""} placeholder={`自动 ${kd.v}`}
            title={tac ? "行军可达性按它逐段校验（超速段在图上标红）" : "战略图只记不算：年尺度的行军账目不做逐段校验"} />
          {tac && arm === "land" && marchStamped(world.meta) && <div class="sub">{marchKmh(unitSpeed(u), hpd)}（{dayNote(hpd)}）</div>}</div>
        {tac && <>
          <div class="frow"><label for="uf_morale">士气 0–100（留空＝不记）</label>{nowRow("morale")}
            <input class="fld" id="uf_morale" type="number" min={0} max={100} step={1} defaultValue={numText(u.morale, true)} placeholder="如 70"
              title="出场时的士气：逐航点可在「动向」里改写（自该航点起生效）。工具只记账，不参与任何胜负推演" /></div>
          {kd.noFire
            ? <div class="frow"><label>火力投射半径</label>
                <div class="sub">「{kd.名}」无远程投射能力，不设火力圈——视野/侦察圈照常可用</div></div>
            : <div class="frow"><label>火力投射半径 km（留空＝不画）· {air ? "飞行部队恒直射" : <>直射 / 曲射{direct ? "" : " · 射角°"}</>}</label>{nowRow("range")}
                <div class="fx2">
                  <input class="fld" id="uf_range" aria-label="火力投射半径 km" type="number" min={0} step={0.1} defaultValue={numText(unitFireKm(u))}
                    placeholder="不画"
                    title="弓弩/火炮等投射半径：图上只填打得到的格，圈线是名义半径；「军」工具下选中部队可直接拖动圈右侧手柄调节（与视野同机制）" />
                  {!air && <select class="fld" id="uf_fire" aria-label="直射 / 曲射"
                    title="直射＝按视线裁（眼位＝所在处高程＋观察高度）；曲射＝按固定射角的弹道裁，弹道最高点＝射程×tan(射角)/4，挡在弹道之上的山打不过去">
                    <option value="arc" selected={!direct}>曲射</option>
                    <option value="direct" selected={direct}>直射</option>
                  </select>}
                  {!air && !direct && <input class="fld" id="uf_arc" aria-label="射角°" type="number" min={5} max={85} step={1}
                    defaultValue={(u.arcDeg as number) < 90 ? numText(u.arcDeg) : ""} placeholder={`自动 ${ARC_DEG}°`}
                    title={`曲射射角（度）：${ARC_DEG}° 是最大射程射角；迫击炮 45～85、榴弹炮高角 45、投石机约 45。留空＝${ARC_DEG}°`} />}
                </div></div>}
          {air && <div class="frow"><label for="uf_alt">飞行高度 m（海拔；留空＝三种圈都不判视线）</label>{nowRow("altM")}
            <input class="fld" id="uf_alt" type="number" min={0} step="any" defaultValue={numText(u.altM, true)} placeholder="如 8000"
              title="海拔高度：低于地面按地面算。动向里逐航点可改，航点之间按两端的高度线性过渡（爬升 / 下滑）" /></div>}
          <div class="frow"><label>视野/侦察半径 km（留空＝不画）{air ? " · 眼位＝飞行高度" : " · 观察高度 m"}</label>{nowRow("vision")}
            <div class="fx2">
              <input class="fld" id="uf_vision" aria-label="视野/侦察半径 km" type="number" min={0} step={0.1} defaultValue={numText(u.vision)}
                placeholder="不画"
                title="斥候瞭望/侦骑警戒半径：圈内只填视线可达的格（地形遮挡与地平线都计入），圈线是名义半径；「军」工具下选中部队可直接拖动圈左侧手柄调节" />
              {!air && <input class="fld" id="uf_eye" aria-label="观察高度 m" type="number" min={0} step="any" defaultValue={numText(u.eyeM, true)}
                placeholder={`自动 ${unitEyeM({ ...u, eyeM: undefined })}`}
                title="眼位离地面的高度（米）：瞭望塔/桅顶/高地上的哨位填高些；留空＝兵种缺省（陆行 2 m、舰船 15 m）。视野圈与直射火力圈共用" />}
            </div></div>
          {modern && <div class="frow"><label>雷达 探测半径 km（留空＝无）{air ? "" : " · 天线高度 m"} · 目标高度 m</label>{nowRow("radar")}
            <div class="fx2">
              <input class="fld" id="uf_radar" aria-label="雷达 探测半径 km" type="number" min={0} step={1} defaultValue={numText(u.radar)} placeholder="如 40"
                title="雷达探测半径：图上只填雷达视线可达的格（折射按 4/3 地球半径），圈线点划。飞行部队的天线在飞行高度上" />
              {!air && <input class="fld" id="uf_radarm" aria-label="天线高度 m" type="number" min={0} step="any" defaultValue={numText(u.radarM, true)}
                placeholder={`自动 ${RADAR_M}`} title={`天线离地面的高度（米）；留空＝${RADAR_M} m`} />}
              <input class="fld" id="uf_radartgt" aria-label="目标高度 m" type="number" min={0} step="any" defaultValue={numText(u.radarTgtM, true)}
                placeholder={`自动 ${RADAR_TGT_M}`}
                title={`假定目标离地面的高度（米）：低空 ${RADAR_TGT_M}、中空数千；目标越高，地平线越远。留空＝${RADAR_TGT_M} m`} />
            </div></div>}
          <div class="frow"><label>{fw}正面 · 纵深 km（留空＝只有记号；纵深留空＝正面÷{DEPTH_RATIO}）</label>{nowRow("frontKm", "depthKm")}
            <div class="fx2">
              <input class="fld" id="uf_front" aria-label={`${fw}正面 km`} type="number" min={0} step={0.1} defaultValue={numText(u.frontKm)} placeholder="如 2"
                title={`${fw}正面宽 km：放大到正面够宽时另画按比例的${modern ? "防区轮廓" : "前沿线"}，记号贴在线后（朝向取航点的朝向，留空＝行进方向）；视线眼位可在其长边一半内挑最高处`} />
              <input class="fld" id="uf_depth" aria-label={`${fw}纵深 km`} type="number" min={0} step={0.1} defaultValue={numText(u.depthKm)}
                placeholder={foot ? `自动 ${+(foot.front / DEPTH_RATIO).toFixed(2)}` : "自动"}
                title={`${fw}纵深 km：留空按正面派生${modern ? "" : "（战列常见观感）"}`} />
            </div></div>
        </>}
      </Fold>
      <div class="frow"><label for="uf_note">说明</label>
        <textarea class="fld" id="uf_note" rows={3} placeholder="编制 / 主将 / 状态" defaultValue={typeof u.note === "string" ? u.note : ""} /></div>
      <FormActions del={() => deleteUnitAt(u.id)} what="部队" />
    </div>
  );
}
