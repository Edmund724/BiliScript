export type AuthSite = "bilibili" | "youtube";

export type AuthSessionStatus = "authenticated" | "anonymous" | "expired" | "unavailable";

export interface AuthStateSnapshot {
  readonly site: AuthSite;
  readonly status: AuthSessionStatus;
  readonly accountId?: string;
  readonly expiresAtMs?: number;
}

export interface AuthRequestHeadersOptions {
  readonly site: AuthSite;
  readonly url: string;
  readonly includeAnonymousTicket?: boolean;
  readonly forceRefresh?: boolean;
}

export interface AuthPort {
  getAuthState(site: AuthSite): Promise<AuthStateSnapshot>;
  getRequestHeaders(options: AuthRequestHeadersOptions): Promise<Readonly<Record<string, string>>>;
  refreshAnonymousTicket?(site: AuthSite, force?: boolean): Promise<string | null>;
  clearAuth?(site: AuthSite): Promise<void>;
}
