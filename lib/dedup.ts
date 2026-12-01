// Shared primary-choice logic between the indexer and the /doublons page.
export type DupMember = {
  id: string;
  isEdited: boolean;
  width: number | null;
  height: number | null;
  mtime: Date | string;
  source: "phone" | "whatsapp" | "telegram" | "takeout" | "import";
};

const SOURCE_PRIORITY: Record<string, number> = {
  phone: 0,
  takeout: 1,
  import: 2,
  whatsapp: 3,
  telegram: 4,
};

export function choosePrimary<T extends DupMember>(members: T[]): T | null {
  if (members.length === 0) return null;
  const edited = members.filter((m) => m.isEdited);
  if (edited.length > 0) {
    return edited.reduce((a, b) =>
      new Date(b.mtime) > new Date(a.mtime) ? b : a,
    );
  }
  return members.reduce((a, b) => {
    const ra = (a.width ?? 0) * (a.height ?? 0);
    const rb = (b.width ?? 0) * (b.height ?? 0);
    if (rb !== ra) return rb > ra ? b : a;
    const ta = new Date(a.mtime).getTime();
    const tb = new Date(b.mtime).getTime();
    if (tb !== ta) return tb > ta ? b : a;
    return (SOURCE_PRIORITY[b.source] ?? 9) < (SOURCE_PRIORITY[a.source] ?? 9)
      ? b
      : a;
  });
}

export function hammingDistance(a0: bigint, b0: bigint): number {
  const a = BigInt.asUintN(64, a0);
  const b = BigInt.asUintN(64, b0);
  let x = a ^ b;
  let count = 0;
  while (x) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}
