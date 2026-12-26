// Shared primary-choice logic between the indexer and the /doublons page.
export type DupMember = {
  id: string;
  isEdited: boolean;
  width: number | null;
  height: number | null;
  mtime: Date | string;
  source:
    | "phone"
    | "whatsapp"
    | "telegram"
    | "takeout"
    | "import"
    | "documents";
};

const SOURCE_PRIORITY: Record<string, number> = {
  phone: 0,
  takeout: 1,
  import: 2,
  whatsapp: 3,
  telegram: 4,
  documents: 5,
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

// integer popcount for 32-bit values (bit tricks, no loops)
export function popcount32(x: number): number {
  x = x | 0;
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return (x * 0x01010101) >>> 24;
}

// split a 64-bit phash (bigint or decimal/hex string, possibly signed two's
// complement) into two uint32 halves — conversion happens ONCE per row,
// never inside comparison loops.
export function phashToHalves(h: bigint | string | number): [number, number] {
  const v = BigInt.asUintN(64, typeof h === "bigint" ? h : BigInt(h));
  const hi = Number((v >> 32n) & 0xffffffffn);
  const lo = Number(v & 0xffffffffn);
  return [hi >>> 0, lo >>> 0];
}

export function hammingHalves(a: [number, number], b: [number, number]): number {
  return popcount32((a[0] ^ b[0]) | 0) + popcount32((a[1] ^ b[1]) | 0);
}

export function hammingDistance(
  a0: bigint | string,
  b0: bigint | string,
): number {
  return hammingHalves(phashToHalves(a0), phashToHalves(b0));
}
