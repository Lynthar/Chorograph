/* 界面偏好弹层：本机偏好（存 localStorage、不入存档、所有地图共用），图库页与图内设置两处进。
   从设置弹层进来时叠在它上面，关掉回到设置。 */
import { useRef } from "preact/hooks";
import { scrimProps, useModalFocus } from "./modal.ts";
import { prefsOpenSig, RELIEF_STEPS, setUiPrefs, uiPrefsSig } from "../app/state.ts";

const close = (): void => { prefsOpenSig.value = false; };

function PrefsCard() {
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);
  const uiP = uiPrefsSig.value;
  return (
    <div class="modal" ref={box} role="dialog" aria-modal="true" aria-labelledby="prefsTitle" tabIndex={-1}>
      <div class="mo-head">
        <span class="t" id="prefsTitle">⚙ 界面偏好</span>
        <span class="s">本机偏好 · 不入存档 · 所有地图共用</span>
        <button class="x tr" aria-label="关闭" onClick={close}>✕</button>
      </div>
      <div class="mo-body">
        <h4>界面</h4>
        <div class="setrow"><label id="sw_theme_lab">主题</label>
          <div class="seg" role="group" aria-labelledby="sw_theme_lab">
            <button type="button" class={"tbtn" + (uiP.theme === "light" ? " on" : "")} aria-pressed={uiP.theme === "light"} onClick={() => setUiPrefs({ theme: "light" })}>亮 · 素笺</button>
            <button type="button" class={"tbtn" + (uiP.theme === "dark" ? " on" : "")} aria-pressed={uiP.theme === "dark"} onClick={() => setUiPrefs({ theme: "dark" })}>暗 · 漆</button>
          </div>
        </div>
        <div class="setrow"><label id="sw_den_lab">密度</label>
          <div class="seg" role="group" aria-labelledby="sw_den_lab">
            <button type="button" class={"tbtn" + (uiP.den === "loose" ? " on" : "")} aria-pressed={uiP.den === "loose"} onClick={() => setUiPrefs({ den: "loose" })}>浏览 · 松</button>
            <button type="button" class={"tbtn" + (uiP.den === "tight" ? " on" : "")} aria-pressed={uiP.den === "tight"} onClick={() => setUiPrefs({ den: "tight" })}>兵棋 · 紧</button>
          </div>
          <span class="sub">紧凑档让侧栏同屏多放几行</span>
        </div>
        <div class="setrow"><label id="sw_shade_lab">山影深浅</label>
          <div class="seg" role="group" aria-labelledby="sw_shade_lab">
            {RELIEF_STEPS.map(n => (
              <button type="button" class={"tbtn" + (uiP.relief === n ? " on" : "")} aria-pressed={uiP.relief === n}
                title="山坡明暗按此倍数加深或减淡（×1 已含随比例尺的坡度夸张），不改高程；屏幕与出图同用"
                onClick={() => setUiPrefs({ relief: n })}>{n === 1 ? "×1 默认" : `×${n}`}</button>
            ))}
          </div>
          <span class="sub">山坡明暗的倍数，跟着这台机器走；图内设置里的「晕渲夸张」跟着图走，两个相乘</span>
        </div>
      </div>
      <div class="mo-foot">
        <button class="bt ghost tr" onClick={close}>关闭</button>
      </div>
    </div>
  );
}

export function PrefsOverlay() {
  if (!prefsOpenSig.value) return null;   // 真卸载：useModalFocus 的清理靠它跑
  return (
    <div id="prefs" class="scrim open" {...scrimProps(close)}>
      <PrefsCard />
    </div>
  );
}
