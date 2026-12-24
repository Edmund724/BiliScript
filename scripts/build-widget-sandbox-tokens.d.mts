export const WIDGET_SANDBOX_TOKENS_PLACEHOLDER: "__BILISCRIPT_SANDBOX_TOKENS__";

export const SANDBOX_TOKEN_SOURCE_PATHS: {
  readonly spacing: "packages/reader/src/styles/tokens/spacing.css";
  readonly primitive: "packages/reader/src/styles/tokens-primitive.css";
  readonly gate: "packages/reader/src/styles/reader-gate.css";
};

export function stripCssComments(css: string): string;

export function buildWidgetSandboxTokensCssFromSources(sources: {
  spacingCss: string;
  primitiveCss: string;
  gateCss: string;
}): string;

export function buildWidgetSandboxTokensCss(repoRoot: string): string;

export function injectWidgetSandboxTokens(templateHtml: string, repoRoot: string): string;

export function resolveTokenValueFromCss(cssText: string, tokenName: string, scopeSelector?: string): string | undefined;
