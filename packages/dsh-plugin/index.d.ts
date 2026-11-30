export const name: string;
export const inject: readonly string[];
export const Config: unknown;
export function apply(ctx: unknown, rawConfig?: Record<string, unknown>): Promise<void>;
