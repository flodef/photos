// Pure logic deciding which DB rows get soft-deleted after a scan.
// Extracted for testability — no db access here.

export type DeleteCandidate = { id: string; path: string };

export type WalkedRoot = {
  prefix: string;
  limited: boolean; // scan was partial (subset filter/limit) — never delete from these
};

export type DeletionPlan = {
  toDelete: string[];
  warnings: string[];
};

export function computeDeletions(
  rows: DeleteCandidate[],
  walkedRoots: WalkedRoot[],
  foundPaths: Set<string>,
): DeletionPlan {
  const plan: DeletionPlan = { toDelete: [], warnings: [] };

  for (const root of walkedRoots) {
    if (root.limited) continue;
    const prefix = root.prefix + "/";
    const rootRows = rows.filter((r) => r.path.startsWith(prefix));
    const missing = rootRows.filter((r) => !foundPaths.has(r.path));
    if (missing.length === 0) continue;
    if (missing.length > 50 && missing.length / rootRows.length > 0.2) {
      plan.warnings.push(
        `WARNING: skipping soft-delete for "${root.prefix}": ${missing.length}/${rootRows.length} rows missing (>20% and >50) — this looks like a scanning problem, not real deletions`,
      );
      continue;
    }
    plan.toDelete.push(...missing.map((r) => r.id));
  }
  return plan;
}
