interface Link {
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
}

/** Why a link no longer works, or null while it does. */
export function whyEnded({ expiresAt, maxUses, useCount }: Link, now = new Date()): string | null {
  if (expiresAt && new Date(expiresAt) <= now) return "Expired";
  if (maxUses !== null && useCount >= maxUses) return "Used up";
  return null;
}

/** Reads the "how many downloads" field. Empty means no limit, and anything unclear is refused. */
export function readDownloadLimit(input: string): { maxUses?: number; error?: string } {
  const text = input.trim();
  if (!text) return {};
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000_000) {
    return { error: "Enter a whole number from 1, or leave it empty for no limit." };
  }
  return { maxUses: limit };
}
