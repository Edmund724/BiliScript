export interface ConfirmDialogHost {
  ensureReaderStyles(): Promise<void>;
  isFullscreen(doc: Document): boolean;
  getFullscreenHost(): HTMLElement | null;
  resolveTheme(doc: Document): "light" | "dark";
}

export let confirmDialogHost: ConfirmDialogHost | undefined;

export function setConfirmDialogHost(host: ConfirmDialogHost | undefined): void {
  confirmDialogHost = host;
}
