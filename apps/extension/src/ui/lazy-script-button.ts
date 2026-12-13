interface ScriptButtonDomain {
  removeScriptButton(): void;
}

import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";

const loader = createLazyLoader<ScriptButtonDomain>(() => import("./script-button.js"));

export function loadScriptButton(): Promise<ScriptButtonDomain> {
  return loader.load();
}
