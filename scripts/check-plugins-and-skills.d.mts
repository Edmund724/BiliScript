export interface SchemaValidationError {
  readonly path: string;
  readonly message: string;
}

export interface ValidationIssue {
  readonly target: string;
  readonly path: string;
  readonly message: string;
}

export function crc32(buffer: Buffer): number;

export function validateSchema(
  value: unknown,
  schema: Record<string, unknown>,
  rootSchema?: Record<string, unknown>,
  jsonPath?: string,
  activeRefs?: Set<string>
): SchemaValidationError[];

export interface ParsedFrontmatter {
  readonly data: Record<string, unknown>;
  readonly body: string;
}

export function parseFrontmatter(markdown: string): ParsedFrontmatter;

export function readZipEntries(buffer: Buffer): Map<string, Buffer>;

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
