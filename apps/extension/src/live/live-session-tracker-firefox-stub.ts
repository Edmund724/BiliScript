export async function clearMossLiveWsAuthRule(): Promise<void> {}

export const liveSessionTracker = {
  async prepare(_sessionId?: string, _tabId?: number): Promise<{ ok: false; error: string }> {
    return {
      ok: false,
      error: "Live companion is unsupported on Firefox."
    };
  },
  async cleanup(_sessionId?: string): Promise<{ ok: true }> {
    return { ok: true };
  }
};
