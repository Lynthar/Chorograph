/* 旧部队数据换成现在的写法：按时代分的兵种、雷达、时代本身。只在打开与入库时跑（core/world.normalizeWorld），换过的不再认得、跑几遍都一样。
   旧兵种自带的速度、射击方式与观察高度写成部队自己的值——不写的话，没填过的部队行程账与各圈会跟着新的缺省变。 */
import { UNIT_KINDS } from "./constants.ts";
import { eyeDefault, speedDefault, unitFireDirect } from "./units.ts";
import { tget } from "./util.ts";
import type { Arm, GearType, Meta, Unit, WorldNode } from "./types.ts";

/** to 换成哪一类 · 名 旧名字 · v 旧的缺省速度 · arm 旧的缺省移动方式 · gear 对应的装备类型 · keep 旧名字留在哪（model 型号，note 说明；缺＝新类别已经说清）
    noFire 旧规则不画火力圈 · direct 旧的缺省是直射 · eye 旧的缺省观察高度（米，缺＝2） */
interface OldKind { to: string; 名: string; v: number; arm: Arm; gear?: GearType; keep?: "model" | "note"; noFire?: true; direct?: true; eye?: number }
const K = (to: string, 名: string, v: number, more: Partial<OldKind> = {}): OldKind => ({ to, 名, v, arm: UNIT_KINDS[to].arm || "land", ...more });
const ship = (名: string, v: number, eye: number, more: Partial<OldKind> = {}): OldKind => K("fleet", 名, v, { arm: "water", gear: "ship", keep: "model", eye, ...more });
const plane = (名: string, v: number, more: Partial<OldKind> = {}): OldKind => K("airforce", 名, v, { arm: "air", gear: "aircraft", keep: "model", ...more });

export const OLD_KINDS: Record<string, OldKind> = {
  /* 古代十四类 */
  linf: K("army", "轻步兵", 30, { keep: "note", noFire: true }), hinf: K("army", "重步兵", 24, { keep: "note", noFire: true }),
  lcav: K("army", "轻骑兵", 60, { gear: "vehicle", keep: "model", noFire: true }), hcav: K("army", "重骑兵", 45, { gear: "armor", keep: "model", noFire: true }),
  rng: K("army", "远程部队", 30, { keep: "note" }), log: K("supply", "后勤部队", 20, { noFire: true }), trans: K("supply", "运输", 20, { keep: "note", noFire: true }),
  navy: K("fleet", "舰船", 35, { gear: "ship", eye: 15 }), air: K("airforce", "飞行部队", 200, { gear: "aircraft" }), scout: K("recon", "侦察", 75, { noFire: true }),
  siege: K("army", "重型装备", 15, { gear: "fires", keep: "model" }), comb: K("army", "合成部队", 24, { keep: "note" }), spec: K("army", "特殊", 30, { keep: "note" }), cmd: K("hq", "指挥", 60),
  /* 更早的五类 */
  inf: K("army", "轻步兵", 30, { keep: "note", noFire: true }), cav: K("army", "轻骑兵", 60, { gear: "vehicle", keep: "model", noFire: true }), bow: K("army", "远程部队", 30, { keep: "note" }),
  sup: K("supply", "后勤部队", 20, { noFire: true }), mage: K("airforce", "特殊", 150, { keep: "note" }),
  /* 现代三十类 */
  mcomb: K("army", "合成部队", 100, { keep: "note" }), minf: K("army", "轻步兵", 40, { keep: "note", direct: true }), mmech: K("army", "机械化步兵", 150, { gear: "vehicle", keep: "model", direct: true, eye: 2.5 }),
  marmor: K("army", "装甲部队", 150, { gear: "armor", keep: "model", direct: true, eye: 2.5 }), mart: K("army", "火炮部队", 100, { gear: "fires", keep: "model" }), maa: K("army", "防空部队", 100, { gear: "fires", keep: "model", direct: true, eye: 3 }),
  mmsl: K("army", "导弹部队", 80, { gear: "fires", keep: "model" }), meng: K("army", "工兵部队", 80, { keep: "note", noFire: true }),
  mavn: plane("陆军航空兵", 600), mftr: plane("战斗机", 1500), mbmb: plane("轰炸机", 2000), muav: plane("无人机", 1000), mawc: plane("预警机", 1200, { to: "recon", noFire: true }), mtkr: plane("加油机", 1200, { to: "supply", noFire: true }),
  mcv: ship("航空母舰", 700, 40), mddg: ship("驱逐舰", 800, 20), mbb: ship("战列舰", 600, 25), mcg: ship("巡洋舰", 750, 22), mffg: ship("护卫舰", 700, 18), mpgg: ship("导弹艇", 900, 8), mpat: ship("巡逻舰", 700, 10, { direct: true }),
  mssbn: ship("战略核潜艇", 600, 8), mssn: ship("攻击核潜艇", 750, 8), mssk: ship("常规潜艇", 400, 8), mlha: ship("两栖攻击舰", 600, 30), mlst: ship("登陆舰", 500, 12, { direct: true }), mmcm: ship("扫雷舰", 350, 10, { direct: true }),
  msup: ship("补给舰", 550, 18, { to: "supply", noFire: true }), moil: ship("油船", 500, 18, { to: "supply", noFire: true }), mhosp: ship("医疗船", 500, 18, { to: "supply", noFire: true })
};
/** 移动方式对应的军种 */
const BY_ARM: Record<Arm, string> = { land: "army", water: "fleet", air: "airforce" };
/** 自己填过的装备名归哪一类；认不得的不猜（「架次」不是一种装备，归进飞行器就和飞机数加到一起了） */
const GEAR_WORD: Record<string, GearType> = { 坦克: "armor", 战车: "armor", 车辆: "vehicle", 船: "ship", 舰艇: "ship", 飞机: "aircraft", 直升机: "aircraft", 火炮: "fires" };

const some = (v: unknown): boolean => +(v as number) > 0;
const addNote = (o: { note?: unknown }, line: string): void => { o.note = (typeof o.note === "string" && o.note ? o.note + "\n" : "") + line; };
const kmOf = (u: Unit, k: string): number => Math.max(0, ...[u, ...u.track].map(q => +((q as Record<string, unknown>)[k] as number) || 0));

/** 一支部队（u.track 已是数组）：旧兵种、旧雷达就地换掉 */
export function upgradeUnit(u: Unit): void {
  const old = tget(OLD_KINDS, u.kind);
  if (old) {
    const arm: Arm = u.arm || old.arm, fixed = UNIT_KINDS[old.to].arm;
    u.arm = arm;
    u.kind = fixed && fixed !== arm ? BY_ARM[arm] || old.to : old.to;   // 陆海空三类的移动方式是定死的：旧档里改过的照移动方式归
    if (!some(u.speed) && speedDefault(u.kind, arm) !== old.v) u.speed = old.v;
    if (old.noFire) { delete u.range; delete u.ranges; delete u.fire; delete u.arcDeg; for (const q of u.track) delete q.range; }
    const fires = kmOf(u, "range") > 0 || some((u.ranges || [])[0]?.km);
    if (fires && old.direct && u.fire == null) u.fire = "direct";
    if (u.eyeM == null && (fires || kmOf(u, "vision") > 0) && eyeDefault(arm) !== (old.eye ?? 2)) u.eyeM = old.eye ?? 2;
    const word = typeof u.gear === "string" ? u.gear.trim() : "", type = word ? tget(GEAR_WORD, word) : old.gear;
    if (!u.gearT && type) u.gearT = type;
    if (old.keep === "model" && !word) u.gear = old.名;
    else if (old.keep === "note") addNote(u, `兵种：${old.名}`);
  }
  const radar = kmOf(u, "radar"), vision = kmOf(u, "vision");
  if (radar > 0) {
    /* 雷达并进视野：两样都有的留大的那一圈，小的记进说明。观察高度与直射火力共用，有直射的不动它 */
    if (radar > vision) {
      if (vision > 0) addNote(u, `视野：${vision} km`);
      for (const q of [u, ...u.track] as { radar?: number; vision?: number }[]) if (q.radar != null) q.vision = q.radar; else delete q.vision;
      if (!(unitFireDirect(u) && kmOf(u, "range") > 0)) u.eyeM = heightOf(u.radarM, 10);
      u.tgtM = heightOf(u.radarTgtM, 100);
    } else addNote(u, `雷达：${radar} km`);
  }
  for (const q of [u, ...u.track] as Record<string, unknown>[]) for (const k of RADAR_KEYS) delete q[k];
}

/** 一个地点：旧雷达并进视野，规则同部队 */
export function upgradeNode(n: WorldNode): void {
  const radar = +(n.radar as number) || 0, vision = +(n.vision as number) || 0;
  if (radar > vision) {
    if (vision > 0) addNote(n, `视野：${vision} km`);
    n.vision = radar;
    if (!(n.ranges || []).some(r => r.fire === "direct" && some(r.km))) n.eyeM = heightOf(n.radarM, 10);
    n.tgtM = heightOf(n.radarTgtM, 100);
  } else if (radar > 0) addNote(n, `雷达：${radar} km`);
  for (const k of RADAR_KEYS) delete n[k];
}

/** 时代：现代图的正面一直画成方框，照旧 */
export function upgradeMeta(m: Meta & { period?: unknown }): void {
  if (m.period === "modern" && m.frontStyle == null) m.frontStyle = "zone";
  delete m.period;
}

const RADAR_KEYS = ["radar", "radarM", "radarTgtM"] as const;
/** 雷达的天线与目标高度：0 合法，没填取旧的缺省 */
const heightOf = (v: unknown, dflt: number): number => { const x = +(v as number); return v != null && isFinite(x) && x >= 0 ? x : dflt; };
