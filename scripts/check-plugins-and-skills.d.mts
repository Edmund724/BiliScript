export interface ValidationIssue {
  readonly target: string;
  readonly path: string;
  readonly message: string;
}

export function crc32(buffer: Uint8Array): number;

export function validateSchema(
  value: unknown,
  schema: Record<string, unknown>,
  rootSchema?: Record<string, unknown>,
  jsonPath?: string,
  activeRefs?: Set<string>
): string[];

export interface ParsedFrontmatter {
  readonly data: Record<string, unknown>;
  readonly body: string;
}

export function parseFrontmatter(markdown: string): ParsedFrontmatter;

export function readZipEntries(buffer: Uint8Array): Map<string, Uint8Array>;

export interface ValidateAllOptions {
  readonly skillsDir: string;
  readonly pluginsDir: string;
  readonly schemasDir: string;
}

export interface ValidateAllResult {
  readonly ok: boolean;
  readonly skillCount: number;
  readonly pluginCount: number;
  readonly errors: ValidationIssue[];
}

export function validateAll(options: ValidateAllOptions): ValidateAllResult;
