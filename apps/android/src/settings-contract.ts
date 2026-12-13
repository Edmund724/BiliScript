import type { ReaderProvider, ReaderProviderKind } from "@biliscript/reader/host/contracts";

declare module "./plugins/reader" {
  interface Commands {
    listPresets(kind: ReaderProviderKind): Promise<ReaderProvider[]>;
    importSettings(jsonText: string): Promise<void>;
  }
}
