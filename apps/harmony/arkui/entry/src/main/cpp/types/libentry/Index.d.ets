import { ArkUIViewController } from '@cpf-kmp-cmp/compose'

export const MainArkUIViewController: (mode: string, directory: string, bundle: string) => ArkUIViewController
export const runReplay: (worker: Uint8Array, scenario: Uint8Array, rounds: number, network?: string) => Promise<string>
export const runArchiveReplay: (directory: string, bundle: string, phase: string) => Promise<string>
