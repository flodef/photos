// Shared mapping between local folders and box paths (prefixes).
export type SourceName =
  | "phone"
  | "whatsapp"
  | "telegram"
  | "takeout"
  | "documents";

export type Root = {
  local: string;
  prefix: string;
  source: SourceName;
  excludeTopLevel?: string[];
};

export const ROOTS: Root[] = [
  { local: "/home/flo/Pictures/Phone", prefix: "phone", source: "phone" },
  {
    local: "/home/flo/Pictures/WhatsApp",
    prefix: "whatsapp/pictures",
    source: "whatsapp",
  },
  {
    local: "/home/flo/Videos/WhatsApp",
    prefix: "whatsapp/videos",
    source: "whatsapp",
  },
  {
    local: "/home/flo/Pictures/Telegram",
    prefix: "telegram/pictures",
    source: "telegram",
  },
  {
    local: "/home/flo/Videos/Telegram",
    prefix: "telegram/videos",
    source: "telegram",
  },
  {
    local: "/home/flo/Pictures",
    prefix: "takeout",
    source: "takeout",
    excludeTopLevel: ["Phone", "WhatsApp", "Telegram", "Screenshots"],
  },
  {
    local: "/home/flo/Documents/Scans",
    prefix: "documents/scans",
    source: "documents",
  },
];

// Map a box path (e.g. "whatsapp/pictures/IMG.jpg") to its local absolute path.
// Returns null if no root matches.
export function boxPathToLocal(boxPath: string): string | null {
  // longest prefix match wins (e.g. "whatsapp/pictures" before nothing else conflicts)
  let best: Root | null = null;
  for (const root of ROOTS) {
    if (boxPath === root.prefix || boxPath.startsWith(root.prefix + "/")) {
      if (!best || root.prefix.length > best.prefix.length) best = root;
    }
  }
  if (!best) return null;
  const rel = boxPath.slice(best.prefix.length).replace(/^\//, "");
  return rel ? `${best.local}/${rel}` : null;
}

// Inverse of boxPathToLocal: map a local absolute path to its box path + source.
// Returns null if the path is outside every root.
export function localToBoxPath(
  local: string,
): { boxPath: string; source: SourceName } | null {
  let best: Root | null = null;
  for (const root of ROOTS) {
    if (local.startsWith(root.local + "/")) {
      if (!best || root.local.length > best.local.length) best = root;
    }
  }
  if (!best) return null;
  const rel = local.slice(best.local.length).replace(/^\//, "");
  return { boxPath: `${best.prefix}/${rel}`, source: best.source };
}
