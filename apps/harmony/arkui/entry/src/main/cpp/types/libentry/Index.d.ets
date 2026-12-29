import { ArkUIViewController } from '@cpf-kmp-cmp/compose'

export const MainArkUIViewController: () => ArkUIViewController
export const runReplay: (worker: Uint8Array, scenario: Uint8Array, rounds: number, network?: string) => Promise<string>
