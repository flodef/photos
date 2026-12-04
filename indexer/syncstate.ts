// Records per-prefix last successful backup-sync time into the DB (sync_state),
// plus the count of files still waiting on the phone (from the local Syncthing API).
import { db } from "../db";
import { syncState } from "../db/schema";
import { ROOTS } from "./roots";
import * as fs from "fs";

const STATUS_DIR = "/home/flo/.cache/backup-sync";
const SYNCTHING_CONFIG = "/home/flo/.config/syncthing/config.xml";
const PHONE_FOLDERS = [
  "phone-camera",
  "phone-whatsapp",
  "phone-whatsapp-videos",
  "phone-telegram",
  "phone-telegram-videos",
];

export async function updateSyncState(
  log: (msg: string) => void,
): Promise<void> {
  try {
    // per-prefix last successful rsync time, written by backup-sync.sh
    for (const root of ROOTS) {
      const slug = root.prefix.replace(/\//g, "_");
      const file = `${STATUS_DIR}/last-${slug}`;
      if (!fs.existsSync(file)) continue;
      const iso = fs.readFileSync(file, "utf8").trim();
      const at = new Date(iso);
      if (isNaN(at.getTime())) continue;
      await db
        .insert(syncState)
        .values({ prefix: root.prefix, lastSyncAt: at, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: syncState.prefix,
          set: { lastSyncAt: at, updatedAt: new Date() },
        });
    }

    // files still only on the phone (announced to Syncthing but not yet on the PC)
    let pending = 0;
    try {
      const xml = fs.readFileSync(SYNCTHING_CONFIG, "utf8");
      const apikey = xml.match(/<apikey>([^<]+)/)?.[1];
      const guiBlock = xml.match(/<gui[\s\S]*?<\/gui>/)?.[0] ?? "";
      const address = guiBlock.match(/<address>([^<]+)/)?.[1];
      if (apikey && address) {
        for (const folder of PHONE_FOLDERS) {
          const res = await fetch(
            `http://${address}/rest/db/status?folder=${folder}`,
            { headers: { "X-API-Key": apikey }, signal: AbortSignal.timeout(8000) },
          );
          if (!res.ok) continue;
          const st = (await res.json()) as { needFiles?: number };
          pending += st.needFiles ?? 0;
        }
      }
    } catch {
      log("syncthing status unavailable, keeping previous phone_pending");
      return;
    }
    await db
      .insert(syncState)
      .values({ prefix: "__phone__", phonePending: pending, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: syncState.prefix,
        set: { phonePending: pending, updatedAt: new Date() },
      });
    log(`sync state updated (phone pending: ${pending})`);
  } catch (e) {
    log(`sync state update failed: ${(e as Error).message}`);
  }
}
