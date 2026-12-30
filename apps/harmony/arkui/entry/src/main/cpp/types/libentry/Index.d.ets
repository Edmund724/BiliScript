import { ArkUIViewController } from '@cpf-kmp-cmp/compose'

export const MainArkUIViewController: (mode: string, directory: string, bundle: string) => ArkUIViewController
export const registerHostBridge: (
  databaseDir: string,
  cacheDir: string,
  bundleName: string,
  versionName: string,
  versionCode: number,
  handler: (requestId: number, actionJson: string) => void
) => void
export const completeHostAction: (requestId: number, resultJson: string) => void
export const deliverSharedPayload: (rawText: string) => void
export const updateForeground: (foreground: boolean) => void
export const runReplay: (worker: Uint8Array, scenario: Uint8Array, rounds: number, network?: string) => Promise<string>
export const runArchiveReplay: (directory: string, bundle: string, phase: string) => Promise<string>
export const runModelReplay: (worker: Uint8Array, directory: string, bundle: string, phase: string) => Promise<string>
export const runReaderReplay: (worker: Uint8Array, directory: string, bundle: string, scenario: string, phase: string) => Promise<string>
export const runShareReplay: (worker: Uint8Array, cacheDir: string, directory: string, bundle: string) => Promise<string>
export const runAuthReplay: (worker: Uint8Array, directory: string, bundle: string, phase: string) => Promise<string>
export const runAsrReplay: (directory: string, bundle: string, phase: string) => Promise<string>
