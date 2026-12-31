export interface ParsedPromptTemplate {
  readonly text: string;
  readonly variables: readonly string[];
}

export function parseTemplate(rawContent: string, sourceName?: string): ParsedPromptTemplate;

export function generatePromptsModule(promptsDir?: string): string;

export interface SyncPromptsOptions {
  readonly promptsDir?: string;
  readonly outPath?: string;
  readonly check?: boolean;
}

export interface SyncPromptsResult {
  readonly ok: true;
  readonly changed: boolean;
  readonly outPath: string;
}

export function syncPrompts(options?: SyncPromptsOptions): SyncPromptsResult;
