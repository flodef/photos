// Processes move requests created by the web app ("move to Documents" /
// "move back to Photos" buttons). Physical moves happen LOCALLY: Syncthing and
// backup-sync propagate everywhere else, exactly like docscan moves.
//
// For a move to be invisible to the indexer (no soft-delete + reindex), the
// caller applies the returned renames to its state map: same media id, same
// thumbs, no reprocessing — the runtime version of the albums-reorg migration.
import { db } from "../db";
import { moveRequests, media } from "../db/schema";
import { eq, isNull } from "drizzle-orm";
import { boxPathToLocal, localToBoxPath } from "./roots";
import * as fs from "fs";
import * as path from "path";

const SCANS_DIR = "/home/flo/Documents/Scans";
const MOVES_LOG = "/home/flo/.cache/photos/docscan-moves.jsonl";

export type MoveRename = { oldBox: string; newBox: string };

// docscan records every move it makes in a jsonl log — this is how the indexer
// learns the origin of documents that were moved outside the app.
export function loadMovesLog(): Map<string, string> {
  const out = new Map<string, string>(); // dest absolute local path -> origin absolute local path
  try {
    for (const line of fs.readFileSync(MOVES_LOG, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e.dest && e.origin) out.set(e.dest, e.origin);
      } catch {
        // skip malformed line
      }
    }
  } catch {
    // no log yet — fine
  }
  return out;
}

function uniqueDest(dir: string, name: string): string {
  let candidate = path.join(dir, name);
  if (!fs.existsSync(candidate)) return candidate;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    candidate = path.join(dir, `${stem}_${i}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

function moveWithSidecar(src: string, dest: string, log: (m: string) => void) {
  fs.renameSync(src, dest);
  const sidecar = `${src}.supplemental-metadata.json`;
  if (fs.existsSync(sidecar)) {
    const destSidecar = `${dest}.supplemental-metadata.json`;
    try {
      fs.renameSync(sidecar, destSidecar);
    } catch (e) {
      log(`sidecar move failed (continuing): ${(e as Error).message}`);
    }
  }
}

export async function processMoves(
  log: (msg: string) => void,
): Promise<MoveRename[]> {
  const rows = await db
    .select({
      id: moveRequests.id,
      mediaId: moveRequests.mediaId,
      direction: moveRequests.direction,
      path: media.path,
      movedFrom: media.movedFrom,
    })
    .from(moveRequests)
    .innerJoin(media, eq(media.id, moveRequests.mediaId))
    .where(isNull(moveRequests.processedAt))
    .limit(100);

  const renames: MoveRename[] = [];
  if (rows.length === 0) return renames;
  log(`${rows.length} move request(s)`);

  for (const r of rows) {
    const finish = async (error: string | null) => {
      await db
        .update(moveRequests)
        .set({ processedAt: new Date(), error })
        .where(eq(moveRequests.id, r.id));
    };
    try {
      const srcLocal = boxPathToLocal(r.path);
      if (!srcLocal) throw new Error(`no local root for ${r.path}`);
      if (!fs.existsSync(srcLocal)) throw new Error(`already gone: ${srcLocal}`);

      let destLocal: string;
      let movedFrom: string | null;
      if (r.direction === "to_documents") {
        destLocal = uniqueDest(SCANS_DIR, path.basename(srcLocal));
        movedFrom = srcLocal;
      } else if (r.direction === "to_photos") {
        if (!r.movedFrom) throw new Error("origine inconnue — déplacement manuel requis");
        const dir = path.dirname(r.movedFrom);
        fs.mkdirSync(dir, { recursive: true });
        destLocal = fs.existsSync(r.movedFrom)
          ? uniqueDest(dir, path.basename(r.movedFrom))
          : r.movedFrom;
        movedFrom = null;
      } else {
        throw new Error(`direction inconnue: ${r.direction}`);
      }

      const mapped = localToBoxPath(destLocal);
      if (!mapped) throw new Error(`destination outside roots: ${destLocal}`);
      moveWithSidecar(srcLocal, destLocal, log);

      await db
        .update(media)
        .set({
          path: mapped.boxPath,
          source: mapped.source,
          movedFrom,
          updatedAt: new Date(),
        })
        .where(eq(media.id, r.mediaId));
      renames.push({ oldBox: r.path, newBox: mapped.boxPath });
      log(`moved ${r.direction}: ${r.path} -> ${mapped.boxPath}`);
      await finish(null);
    } catch (e) {
      const msg = (e as Error).message;
      log(`ERROR moving ${r.path}: ${msg}`);
      await finish(msg);
    }
  }
  return renames;
}
