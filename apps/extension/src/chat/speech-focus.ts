let interruptCloud: (() => void) | undefined;
let interruptSystem: (() => void) | undefined;

export function registerCloudInterrupt(interrupt: () => void): void {
  interruptCloud = interrupt;
}

export function interruptSystemSpeech(): void {
  interruptSystem?.();
}

export function claimSystemSpeech(interrupt: () => void): void {
  interruptCloud?.();
  interruptSystem?.();
  interruptSystem = interrupt;
}
