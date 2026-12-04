// Processes deletion requests created by the web app.
// Files are deleted LOCALLY: Syncthing propagates to the phone, backup-sync to the box (with trash).
import { db } from "../db";
import { deletionRequests, media } from "../db/schema";
import { eq, isNull } from "drizzle-orm";
import { boxPathToLocal } from "./roots";
import * as fs from "fs";
import * as path from "path";

const THUMB_BASE = "/home/flo/.cache/photos/thumbs";

function log(msg: string) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

async function main() {
  const rows = await db
    .select({
      id: deletionRequests.id,
      mediaId: deletionRequests.mediaId,
      path: media.path,
    })
    .from(deletionRequests)
    .innerJoin(media, eq(media.id, deletionRequests.mediaId))
    .where(isNull(deletionRequests.processedAt))
    .limit(200);

  if (rows.length === 0) return;
  log(`${rows.length} deletion request(s)`);

  for (const r of rows) {
    try {
      const local = boxPathToLocal(r.path);
      if (!local) {
        throw new Error(`no local root for ${r.path}`);
      }
      if (fs.existsSync(local)) {
        fs.unlinkSync(local);
        log(`deleted ${local}`);
      } else {
        log(`already gone locally: ${local}`);
      }
      for (const v of ["sm", "lg"]) {
        const t = path.join(THUMB_BASE, v, `${r.mediaId}.webp`);
        if (fs.existsSync(t)) fs.unlinkSync(t);
      }
      await db
        .update(deletionRequests)
        .set({ processedAt: new Date(), error: null })
        .where(eq(deletionRequests.id, r.id));
    } catch (e) {
      const msg = (e as Error).message;
      log(`ERROR for ${r.path}: ${msg}`);
      await db
        .update(deletionRequests)
        .set({ processedAt: new Date(), error: msg })
        .where(eq(deletionRequests.id, r.id));
    }
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
