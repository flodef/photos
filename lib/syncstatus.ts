// Computes per-media sync state: is the file certainly on the Storage Box?
import { db } from "@/db";
import { syncState } from "@/db/schema";

export type SyncRow = {
  prefix: string;
  lastSyncAt: Date | null;
  phonePending: number;
};

let cache: { rows: SyncRow[]; at: number } | null = null;

export async function getSyncRows(): Promise<SyncRow[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.rows;
  const rows = await db.select().from(syncState);
  cache = { rows, at: Date.now() };
  return rows;
}

function prefixFor(path: string, rows: SyncRow[]): SyncRow | null {
  let best: SyncRow | null = null;
  for (const r of rows) {
    if (r.prefix === "__phone__") continue;
    if (path === r.prefix || path.startsWith(r.prefix + "/")) {
      if (!best || r.prefix.length > best.prefix.length) best = r;
    }
  }
  return best;
}

// true = the file existed locally before the last successful sync of its prefix
// started, so it is certainly on the box. false = may still be only on the PC/phone.
// Uses the indexed-at time (createdAt), not the file mtime: mtime is the photo's
// creation date, which predates its actual arrival on the PC for late-synced files.
export function isSynced(path: string, createdAt: Date, rows: SyncRow[]): boolean {
  const r = prefixFor(path, rows);
  if (!r || !r.lastSyncAt) return false;
  return createdAt.getTime() <= r.lastSyncAt.getTime();
}

export async function annotateSynced<T extends { path: string; createdAt: Date }>(
  items: T[],
): Promise<(T & { synced: boolean })[]> {
  const rows = await getSyncRows();
  return items.map((m) => ({ ...m, synced: isSynced(m.path, m.createdAt, rows) }));
}

export async function phonePending(): Promise<number> {
  const rows = await getSyncRows();
  return rows.find((r) => r.prefix === "__phone__")?.phonePending ?? 0;
}
