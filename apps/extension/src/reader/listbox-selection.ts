import type { SuggestionNavSource } from "@biliscript/reader/ui/suggestion-menu-motion";

export function activateListboxOption(
  buttons: readonly HTMLButtonElement[],
  previousIndex: number,
  nextIndex: number,
  source: SuggestionNavSource
): HTMLButtonElement | undefined {
  const next = buttons[nextIndex];
  if (!next) return;
  const previous = buttons[previousIndex];
  if (previous !== next) {
    previous?.classList.remove("is-active");
    previous?.setAttribute("aria-selected", "false");
    next.classList.add("is-active");
    next.setAttribute("aria-selected", "true");
  }
  if (source === "keyboard") next.scrollIntoView?.({ block: "nearest" });
  return next;
}
