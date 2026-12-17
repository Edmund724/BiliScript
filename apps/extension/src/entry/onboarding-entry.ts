import { mountOnboardingPage } from "./onboarding.js";
import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";

if (typeof document !== "undefined" && document.getElementById("onboardingAiForm")) {
  const menus = ".model-picker-dropdown,.custom-select-dropdown";
  bindOverlayScrollbars(document.body, menus + ",.key-guide-tabs,.key-guide-body", menus);
  void mountOnboardingPage(document);
}

export {};
