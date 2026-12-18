import { prefersReducedMotion } from "@biliscript/reader/ui/spring-motion";

const TRACK_SWITCH_CLASS = "is-track-switching";

export function playTrackSwitchAnimation(listEl: HTMLElement | null | undefined): void {
  if (!listEl?.isConnected || prefersReducedMotion(listEl)) {
    return;
  }
  if (listEl.classList.contains(TRACK_SWITCH_CLASS)) {
    for (const animation of listEl.getAnimations?.() ?? []) {
      if ("animationName" in animation && animation.animationName === "biliscript-tab-body-in") {
        animation.currentTime = 0;
      }
    }
    return;
  }
  listEl.classList.add(TRACK_SWITCH_CLASS);
  const finish = (event: AnimationEvent) => {
    if (event.target !== listEl || event.animationName !== "biliscript-tab-body-in") return;
    listEl.classList.remove(TRACK_SWITCH_CLASS);
    listEl.removeEventListener("animationend", finish);
    listEl.removeEventListener("animationcancel", finish);
  };
  listEl.addEventListener("animationend", finish);
  listEl.addEventListener("animationcancel", finish);
}
