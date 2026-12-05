/** Text completion used by modules (classification, summaries). null = AI unavailable; callers fall back. */
export interface Ai {
  complete(system: string, user: string, opts?: { json?: boolean; maxTokens?: number }): Promise<string | null>;
}

export const nullAi: Ai = { complete: async () => null };
