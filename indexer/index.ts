import { db } from "../db";
import {
  media,
  albums,
  albumMedia,
  dupOverrides,
  syncState,
} from "../db/schema";
import { eq, isNull, inArray, sql } from "drizzle-orm";
import { choosePrimary, phashToHalves, hammingHalves } from "../lib/dedup";
import { computeDeletions, WalkedRoot } from "./softdelete";
import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { execSync } from "child_process";
import { WorkerPool, loadSkipList, addToSkipList } from "./pool";

function phashParam(h: bigint | null): unknown {
  if (h === null) return null;
  // postgres bigint is signed 64-bit; convert unsigned bits to two's complement decimal string
  const signed = BigInt.asIntN(64, h);
  return signed.toString();
}

const THUMB_BASE = "/home/flo/.cache/photos/thumbs";

const PHOTO_EXT = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
  ".bmp",
  ".dng",
]);
const VIDEO_EXT = new Set([
  ".mp4",
  ".mov",
  ".3gp",
  ".mkv",
  ".avi",
  ".webm",
  ".mts",
  ".m4v",
  ".mpg",
  ".mpeg",
]);

const IGNORED_NAMES = new Set([
  ".stfolder",
  ".stversions",
  ".stignore",
  ".nomedia",
]);

import { ROOTS, SourceName } from "./roots";
import { updateSyncState } from "./syncstate";
import { processDeletions } from "./process-deletions";
import { processMoves, loadMovesLog } from "./process-moves";

// Optional filters for testing: INDEX_SOURCES=whatsapp,takeout INDEX_TAKEOUT_LIMIT=200
const sourceFilter = process.env.INDEX_SOURCES
  ? new Set(process.env.INDEX_SOURCES.split(","))
  : null;
const takeoutLimit = process.env.INDEX_TAKEOUT_LIMIT
  ? parseInt(process.env.INDEX_TAKEOUT_LIMIT)
  : null;

function isTransientDbError(err: unknown): boolean {
  const e = err as {
    cause?: { code?: string; errno?: number; message?: string };
    message?: string;
  };
  const code = e?.cause?.code;
  const msg = (e?.cause?.message || e?.message || "").toLowerCase();
  return (
    code === "ETIMEOUT" ||
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    msg.includes("timeout") ||
    msg.includes("fetch failed") ||
    msg.includes("econnreset")
  );
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientDbError(err) || i === attempts - 1) throw err;
      const wait = 2000 * (i + 1);
      log(`transient db error, retrying in ${wait / 1000}s...`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

function log(...args: unknown[]) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function shouldIgnoreName(name: string): boolean {
  if (IGNORED_NAMES.has(name)) return true;
  if (name.startsWith(".syncthing.")) return true;
  if (name.startsWith(".")) return true;
  return false;
}

type FoundFile = {
  absPath: string;
  boxPath: string; // relative to box photos/
  source: SourceName;
  size: number;
  mtime: Date;
  kind: "photo" | "video";
};

function* walk(dir: string): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (shouldIgnoreName(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      yield* walk(full);
    } else if (e.isFile()) {
      yield full;
    }
  }
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    const s = fs.createReadStream(file);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
    s.on("error", reject);
  });
}

function filenameDate(name: string): Date | null {
  // IMG_20140512_153045, VID_..., PXL_20140512_153045000, IMG-20140512-WA0001, Screenshot_20140512-153045
  let m = name.match(/(?:IMG|VID|PXL|MVIMG|BURST)_?(\d{8})[_-]?(\d{6})/);
  if (!m) m = name.match(/(?:IMG|VID)-(\d{8})-WA\d+/);
  if (!m) m = name.match(/Screenshot_(\d{8})-(\d{6})/);
  if (!m) return null;
  const d = m[1];
  const t = m[2] || "000000";
  const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`;
  const date = new Date(iso);
  return isNaN(date.getTime()) ? null : date;
}

// ---- Takeout sidecar matching ----
type Sidecar = {
  photoTakenTime?: { timestamp?: string | number };
  geoData?: { latitude?: number; longitude?: number };
  description?: string;
  title?: string;
};

function readJsonSafe(file: string): Sidecar | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function googleTrunc(name: string): string {
  // Google truncates so that `<truncated>.supplemental-metadata.json` (or .json) <= 51 chars
  // ".supplemental-metadata.json" is 27 chars, ".json" is 5
  if ((name + ".json").length <= 51) return name;
  return name.slice(0, 51 - 27);
}

function findSidecar(dirFiles: Set<string>, mediaName: string): string | null {
  const candidates: string[] = [];
  const base = mediaName;
  const ext = path.extname(base);
  const noExt = base.slice(0, base.length - ext.length);

  // strip trailing (n) duplicates marker from the media name for inverse matching
  const parenMatch = noExt.match(/^(.*)\((\d+)\)$/);
  const strippedNoExt = parenMatch ? parenMatch[1] : null;

  const variants: string[] = [base];
  // for name(1).jpg, Google writes name.jpg(1).json or name.supplemental-metadata(1).json
  if (parenMatch) {
    variants.push(
      `${parenMatch[1]}(${parenMatch[2]})${ext}`.replace(
        `(${parenMatch[2]})`,
        "",
      ) + ext,
    );
  }

  const jsonSuffixes = [
    ".supplemental-metadata.json",
    ".supplemental-metadat.json",
    ".supplemental-meta.json",
    ".json",
  ];

  for (const v of [base, noExt]) {
    for (const suf of jsonSuffixes) {
      candidates.push(v + suf);
    }
  }
  // name(1).jpg -> name.jpg(1).json / name.supplemental-metadata(1).json
  if (strippedNoExt !== null && parenMatch) {
    const n = parenMatch[2];
    candidates.push(`${strippedNoExt}${ext}(${n}).json`);
    candidates.push(`${strippedNoExt}.supplemental-metadata(${n}).json`);
    candidates.push(`${strippedNoExt}${ext}.supplemental-metadata(${n}).json`);
  }
  // -edited/-modifié files use the original's sidecar
  const editedBase = noExt.replace(/-(edited|modifié|modifie)$/i, "");
  if (editedBase !== noExt) {
    for (const suf of jsonSuffixes) {
      candidates.push(editedBase + ext + suf);
      candidates.push(editedBase + suf);
    }
  }

  for (const c of candidates) {
    if (dirFiles.has(c)) return c;
  }
  // truncated variants: match by prefix — find json files starting with the truncated stem
  const stems = new Set<string>();
  for (const v of [base, noExt]) {
    const full = v + ".supplemental-metadata.json";
    if (full.length > 51) stems.add(googleTrunc(v));
    const full2 = v + ".json";
    if (full2.length > 51) stems.add(v.slice(0, 51 - 5));
  }
  for (const stem of stems) {
    for (const f of dirFiles) {
      if (f.endsWith(".json") && f.startsWith(stem) && f.length <= 51 + 5) {
        return f;
      }
    }
  }
  // last resort: exact-truncated names for base
  for (const c of candidates) {
    if (c.length > 51) {
      const trunc = c.slice(0, 51);
      if (dirFiles.has(trunc)) return trunc;
    }
  }
  return null;
}

const MIME_MAP: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".bmp": "image/bmp",
  ".dng": "image/x-adobe-dng",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".3gp": "video/3gpp",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".webm": "video/webm",
  ".mts": "video/mp2t",
  ".m4v": "video/x-m4v",
  ".mpg": "video/mpeg",
  ".mpeg": "video/mpeg",
};

// --- local index state: change detection without touching the DB ---
// Neon free tier = 100 CU-hours + 5 GB transfer per month. Querying per-file
// (31k rows) every hour blows both, so unchanged files are never re-queried:
// the state file is the change detector, the DB is only written on real changes.
const STATE_FILE = "/home/flo/.cache/photos/index-state.json";
// [mtimeMs, size, mediaId]
type StateEntry = [number, number, string];
type IndexState = {
  files: Record<string, StateEntry>;
  overridesFp: string | null;
};

function loadState(): IndexState | null {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (raw && typeof raw.files === "object") return raw as IndexState;
  } catch {
    // missing or corrupt — treated as first run
  }
  return null;
}

function saveState(state: IndexState): void {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE_FILE);
}

type ExistingRow = {
  id: string;
  size: number;
  mtime: Date;
  deletedAt: Date | null;
};

async function processFile(
  f: FoundFile,
  existingByPath: Map<string, ExistingRow>,
  sidecarByDir: Map<string, Set<string>>,
  lane: import("./pool").WorkerPool["lanes"][number],
): Promise<{ status: "inserted" | "skipped" | "error"; id?: string }> {
  try {
    const row = existingByPath.get(f.boxPath);
    const existing = row ? [row] : [];
    if (
      row &&
      row.size === f.size &&
      row.mtime.getTime() === f.mtime.getTime() &&
      row.deletedAt === null
    ) {
      // unchanged and not soft-deleted — nothing to do.
      // (a soft-deleted row always falls through to full reprocessing,
      // which clears deletedAt and regenerates thumbs)
      return { status: "skipped", id: row.id };
    }

    const ext = path.extname(f.absPath).toLowerCase();
    const sha = await sha256File(f.absPath);

    // heavy work (exif/sharp/ffprobe/thumbs) in the Node child worker —
    // watchdog inside the lane guarantees we never wedge
    const mediaId = existing[0]?.id ?? crypto.randomUUID();
    const smOut = path.join(THUMB_BASE, "sm", `${mediaId}.webp`);
    const lgOut = path.join(THUMB_BASE, "lg", `${mediaId}.webp`);
    const job = await lane.runJob({
      id: mediaId,
      file: f.absPath,
      kind: f.kind,
      smOut,
      lgOut,
    });
    if (job.error) {
      console.error(`  worker issue on ${f.boxPath}: ${job.error}`);
    }

    let takenAt: Date | null = null;
    let takenAtSource: "exif" | "sidecar" | "filename" | "mtime" = "mtime";
    let width: number | null = job.width;
    let height: number | null = job.height;
    const durationMs = job.durationMs;
    let lat: number | undefined;
    let lon: number | undefined;
    let camera: string | undefined;
    let description: string | undefined;
    let modifyDate: Date | undefined;

    if (job.exif) {
      if (job.exif.takenAt) {
        const d = new Date(job.exif.takenAt);
        if (!isNaN(d.getTime())) {
          takenAt = d;
          takenAtSource = "exif";
        }
      }
      if (job.exif.modifyDate) {
        const d = new Date(job.exif.modifyDate);
        if (!isNaN(d.getTime())) modifyDate = d;
      }
      lat = job.exif.lat;
      lon = job.exif.lon;
      camera = job.exif.camera;
      if (!width && job.exif.width) width = job.exif.width;
      if (!height && job.exif.height) height = job.exif.height;
    }

    // Sidecar (takeout)
    if (f.source === "takeout") {
      const dir = path.dirname(f.absPath);
      if (!sidecarByDir.has(dir)) {
        sidecarByDir.set(dir, new Set(fs.readdirSync(dir)));
      }
      const dirFiles = sidecarByDir.get(dir)!;
      const scName = findSidecar(dirFiles, path.basename(f.absPath));
      if (scName) {
        const sc = readJsonSafe(path.join(dir, scName));
        if (sc) {
          if (!takenAt && sc.photoTakenTime?.timestamp) {
            const ts = Number(sc.photoTakenTime.timestamp);
            if (ts > 0) {
              takenAt = new Date(ts * 1000);
              takenAtSource = "sidecar";
            }
          }
          if (
            sc.geoData &&
            typeof sc.geoData.latitude === "number" &&
            typeof sc.geoData.longitude === "number"
          ) {
            if (!(sc.geoData.latitude === 0 && sc.geoData.longitude === 0)) {
              lat = lat ?? sc.geoData.latitude;
              lon = lon ?? sc.geoData.longitude;
            }
          }
          if (sc.description) description = String(sc.description);
        }
      }
    }

    if (!takenAt) {
      const fd = filenameDate(path.basename(f.absPath));
      if (fd) {
        takenAt = fd;
        takenAtSource = "filename";
      }
    }
    if (!takenAt) {
      takenAt = f.mtime;
      takenAtSource = "mtime";
    }

    const name = path.basename(f.absPath);
    let isEdited =
      /-(edited|modifié|modifie)\./i.test(name) ||
      /-(edited|modifié|modifie)\(\d+\)\./i.test(name);
    if (!isEdited && modifyDate && takenAtSource === "exif") {
      if (modifyDate.getTime() - takenAt.getTime() > 60_000) isEdited = true;
    }

    const phash = job.phash ? BigInt(job.phash) : null;
    const hasThumbs = job.ok;

    const values = {
      path: f.boxPath,
      source: f.source,
      kind: f.kind,
      mime: MIME_MAP[ext] || null,
      size: f.size,
      mtime: f.mtime,
      sha256: sha,
      phash: phashParam(phash) as never,
      width: width ?? null,
      height: height ?? null,
      durationMs: durationMs ?? null,
      takenAt,
      takenAtSource,
      lat: lat ?? null,
      lon: lon ?? null,
      camera: camera ?? null,
      description: description ?? null,
      isEdited,
      hasThumbs,
      deletedAt: null,
      updatedAt: new Date(),
    };

    if (existing[0]?.id) {
      await db.update(media).set(values).where(eq(media.id, existing[0].id));
    } else {
      await db
        .insert(media)
        .values({ ...values, id: mediaId })
        .returning({ id: media.id });
    }

    return { status: "inserted", id: mediaId };
  } catch (err) {
    console.error(`  error processing ${f.boxPath}:`, (err as Error).message);
    return { status: "error" };
  }
}

async function dedupe() {
  const t0 = Date.now();
  log("recomputing duplicate groups...");
  const all = await db
    .select({
      id: media.id,
      sha256: media.sha256,
      phash: media.phash,
      takenAt: media.takenAt,
      takenAtSource: media.takenAtSource,
      isEdited: media.isEdited,
      width: media.width,
      height: media.height,
      mtime: media.mtime,
      source: media.source,
      path: media.path,
    })
    .from(media)
    .where(isNull(media.deletedAt));

  const overrides = await db.select().from(dupOverrides);
  const overrideMap = new Map(overrides.map((o) => [o.mediaId, o.decision]));
  // most recent "primary" override per media wins (dup_overrides.createdAt)
  const primaryOverrideTime = new Map<string, number>();
  for (const o of overrides) {
    if (o.decision === "primary") {
      primaryOverrideTime.set(o.mediaId, new Date(o.createdAt).getTime());
    }
  }
  const excluded = new Set(
    overrides
      .filter((o) => o.decision === "not_duplicate")
      .map((o) => o.mediaId),
  );

  type Row = (typeof all)[number];
  const eligible = all.filter((m) => !excluded.has(m.id));
  const groups = new Map<string, Row[]>();

  // exact sha256 matches
  const bySha = new Map<string, Row[]>();
  for (const m of eligible) {
    if (!m.sha256) continue;
    const arr = bySha.get(m.sha256) || [];
    arr.push(m);
    bySha.set(m.sha256, arr);
  }
  const assigned = new Map<string, string>(); // media id -> group key
  let groupCounter = 0;
  for (const [sha, arr] of bySha) {
    if (arr.length < 2) continue;
    const key = `sha:${sha}`;
    for (const m of arr) {
      assigned.set(m.id, key);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(m);
    }
  }

  // takeout edited pairs: X-edited.jpg <-> X.jpg in same folder
  const byFolderBase = new Map<string, Row[]>();
  for (const m of eligible) {
    if (m.source !== "takeout") continue;
    const dir = path.posix.dirname(m.path);
    const base = path.posix
      .basename(m.path)
      .replace(/-(edited|modifié|modifie)(\(\d+\))?(\.[^.]+)$/i, "$3");
    const key = `${dir}/${base}`;
    if (!byFolderBase.has(key)) byFolderBase.set(key, []);
    byFolderBase.get(key)!.push(m);
  }
  for (const [key, arr] of byFolderBase) {
    if (arr.length < 2) continue;
    const gkey = `pair:${key}`;
    for (const m of arr) {
      if (assigned.has(m.id)) continue;
      assigned.set(m.id, gkey);
      if (!groups.has(gkey)) groups.set(gkey, []);
      groups.get(gkey)!.push(m);
    }
  }

  // near-duplicates via phash — precomputed uint32 halves + integer popcount.
  // candidates sorted by takenAt: sliding 36h window (two-pointer) covers all
  // "both within 36h" pairs; items with takenAtSource "mtime" are compared
  // against everything separately (there are few of them).
  type Cand = {
    row: Row;
    halves: [number, number];
    t: number;
    mtimeSrc: boolean;
  };
  const withPhash: Cand[] = eligible
    .filter((m) => m.phash !== null && !assigned.has(m.id))
    .map((m) => ({
      row: m,
      halves: phashToHalves(String(m.phash)),
      t: m.takenAt.getTime(),
      mtimeSrc: m.takenAtSource === "mtime",
    }))
    .sort((a, b) => a.t - b.t);

  const WINDOW = 36 * 3600 * 1000;
  function link(a: Row, b: Row) {
    const keyA = assigned.get(a.id);
    const keyB = assigned.get(b.id);
    if (!keyA && !keyB) {
      const key = `phash:${groupCounter++}`;
      assigned.set(a.id, key);
      assigned.set(b.id, key);
      groups.set(key, [a, b]);
    } else if (keyA && !keyB) {
      assigned.set(b.id, keyA);
      groups.get(keyA)!.push(b);
    } else if (!keyA && keyB) {
      assigned.set(a.id, keyB);
      groups.get(keyB)!.push(a);
    }
  }

  const n = withPhash.length;
  for (let i = 0; i < n; i++) {
    const a = withPhash[i];
    for (let j = i + 1; j < n; j++) {
      const b = withPhash[j];
      if (b.t - a.t > WINDOW) break; // sorted — no later item can be within 36h
      if (hammingHalves(a.halves, b.halves) <= 6) link(a.row, b.row);
    }
  }
  // mtime-source items vs everything (their date is unreliable by definition)
  const mtimeItems = withPhash.filter((c) => c.mtimeSrc);
  for (const m of mtimeItems) {
    for (const b of withPhash) {
      if (b === m) continue;
      if (hammingHalves(m.halves, b.halves) <= 6) link(m.row, b.row);
    }
  }

  // clear old grouping (single statement) then write new in batched VALUES updates
  await db
    .update(media)
    .set({ dupGroup: null, isPrimary: true })
    .where(isNull(media.deletedAt));
  const crypto = await import("crypto");
  type Write = { id: string; uuid: string; primary: boolean };
  const writes: Write[] = [];
  const uuidRe = /^[0-9a-f-]{36}$/;
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    const groupUuid = crypto.createHash("md5").update(key).digest("hex");
    const uuid = `${groupUuid.slice(0, 8)}-${groupUuid.slice(8, 12)}-${groupUuid.slice(12, 16)}-${groupUuid.slice(16, 20)}-${groupUuid.slice(20, 32)}`;
    if (!uuidRe.test(uuid)) continue;
    // deterministic forced primary: most recent override wins
    const forced = members
      .filter((m) => overrideMap.get(m.id) === "primary")
      .sort(
        (a, b) =>
          (primaryOverrideTime.get(b.id) ?? 0) -
          (primaryOverrideTime.get(a.id) ?? 0),
      )[0];
    const primary = forced || choosePrimary(members);
    for (const m of members) {
      if (!uuidRe.test(m.id)) continue;
      writes.push({ id: m.id, uuid, primary: m.id === primary?.id });
    }
  }
  const CHUNK = 500;
  for (let i = 0; i < writes.length; i += CHUNK) {
    const chunk = writes.slice(i, i + CHUNK);
    const values = chunk
      .map((w) => `('${w.id}'::uuid, '${w.uuid}'::uuid, ${w.primary})`)
      .join(",");
    await db.execute(
      sql.raw(
        `UPDATE media m SET dup_group = v.g, is_primary = v.p FROM (VALUES ${values}) AS v(id, g, p) WHERE m.id = v.id`,
      ),
    );
  }
  log(
    `duplicate grouping done: ${groups.size} groups in ${Math.round((Date.now() - t0) / 1000)}s`,
  );
}

async function takeoutAlbums() {
  log("building takeout albums...");
  const takeoutRows = await db
    .select({
      id: media.id,
      path: media.path,
      takenAt: media.takenAt,
      isPrimary: media.isPrimary,
    })
    .from(media)
    .where(sql`${media.source} = 'takeout' AND ${media.deletedAt} IS NULL`);

  const byFolder = new Map<string, typeof takeoutRows>();
  for (const m of takeoutRows) {
    const parts = m.path.split("/");
    if (parts.length < 3) continue; // takeout/<folder>/<file> — loose files have no album
    // albums live under takeout/Albums/<folder>/ since the Dec 2026 reorg;
    // year folders stay at takeout/Photos from YYYY/
    const folder = parts[1] === "Albums" ? parts[2] : parts[1];
    if (!folder) continue;
    if (/^Photos from \d{4}$/i.test(folder)) continue;
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder)!.push(m);
  }

  for (const [folder, rows] of byFolder) {
    let title = folder;
    const metaPath = path.join(
      "/home/flo/Pictures/Albums",
      folder,
      "metadata.json",
    );
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (meta?.albumData?.title) title = meta.albumData.title;
      else if (meta?.title) title = meta.title;
    } catch {
      // no metadata
    }
    const existing = await db
      .select()
      .from(albums)
      .where(eq(albums.takeoutFolder, folder))
      .limit(1);
    let albumId: string;
    if (existing.length > 0) {
      albumId = existing[0].id;
      await db
        .update(albums)
        .set({ title, updatedAt: new Date() })
        .where(eq(albums.id, albumId));
      await db.delete(albumMedia).where(eq(albumMedia.albumId, albumId));
    } else {
      const ins = await db
        .insert(albums)
        .values({ title, kind: "takeout", takeoutFolder: folder })
        .returning({ id: albums.id });
      albumId = ins[0].id;
    }
    if (rows.length > 0) {
      await db
        .insert(albumMedia)
        .values(rows.map((r) => ({ albumId, mediaId: r.id })))
        .onConflictDoNothing();
      const primarySorted = rows
        .filter((r) => r.isPrimary)
        .sort((a, b) => a.takenAt.getTime() - b.takenAt.getTime());
      const cover = primarySorted[0] || rows[0];
      await db
        .update(albums)
        .set({ coverMediaId: cover.id })
        .where(eq(albums.id, albumId));
    }
  }
  log(`takeout albums done: ${byFolder.size}`);
}

function syncThumbs(log: (msg: string) => void): void {
  log("syncing thumbs to storagebox...");
  try {
    execSync(`rsync -a --delete ${THUMB_BASE}/ storagebox:photos/.thumbs/`, {
      stdio: "pipe",
    });
    log("thumbs synced");
  } catch (e) {
    console.error("thumbs rsync failed:", (e as Error).message);
  }
}


// --- one-time migration (Dec 2026): album folders moved from ~/Pictures/<album>
// to ~/Pictures/Albums/<album>. Rewrite DB paths and state keys so rows keep
// their ids (and thumbs) instead of being soft-deleted + reindexed from scratch.
// Guarded by a marker row IN THE DATABASE (sync_state) — a local file marker
// would wrongly skip the migration when pointing the indexer at a different
// database (e.g. scratch test DB vs production). The rewrite is NOT safe as a
// permanent rule: a folder the user later drops at ~/Pictures root would get
// its rows rewritten to a location where no file exists.
const REORG_PREFIX = "migration:albums-reorg-v1";

function reorgPath(p: string): string | null {
  const parts = p.split("/");
  if (parts[0] !== "takeout" || parts.length < 3) return null;
  const folder = parts[1];
  if (folder === "Albums") return null;
  if (/^Photos from \d{4}$/i.test(folder)) return null;
  return ["takeout", "Albums", ...parts.slice(1)].join("/");
}

async function ensureSchema(log: (msg: string) => void): Promise<void> {
  // idempotent DDL — self-migrates production without drizzle-kit access
  await db.execute(
    sql`ALTER TYPE media_source ADD VALUE IF NOT EXISTS 'documents'`,
  );
  await db.execute(
    sql`ALTER TABLE media ADD COLUMN IF NOT EXISTS ocr_text text`,
  );
  await db.execute(
    sql`ALTER TABLE media ADD COLUMN IF NOT EXISTS moved_from text`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS move_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      media_id uuid NOT NULL REFERENCES media(id) ON DELETE cascade,
      direction text NOT NULL,
      requested_at timestamp with time zone DEFAULT now() NOT NULL,
      processed_at timestamp with time zone,
      error text
    )`,
  );
  log("schema ok");
}

async function migrateAlbumsReorg(log: (msg: string) => void): Promise<void> {
  const done = await db
    .select({ prefix: syncState.prefix })
    .from(syncState)
    .where(eq(syncState.prefix, REORG_PREFIX))
    .limit(1);
  if (done.length > 0) return;
  log("running albums-reorg path migration...");
  const res: unknown = await db.execute(sql`
    UPDATE media SET path = 'takeout/Albums/' || substring(path from 9)
    WHERE path LIKE 'takeout/%'
      AND split_part(path, '/', 2) <> 'Albums'
      AND split_part(path, '/', 2) !~ '^Photos from [0-9]{4}$'
      AND split_part(path, '/', 3) <> ''
  `);
  log(`migration: media rows updated (${JSON.stringify(res ?? "ok")})`);
  // state file keys: same rewrite so the change detector stays accurate
  const st = loadState();
  if (st) {
    const files: Record<string, StateEntry> = {};
    let moved = 0;
    for (const [k, v] of Object.entries(st.files)) {
      const np = reorgPath(k);
      if (np) {
        files[np] = v;
        moved++;
      } else files[k] = v;
    }
    st.files = files;
    saveState(st);
    log(`migration: ${moved} state keys rewritten`);
  }
  await db
    .insert(syncState)
    .values({ prefix: REORG_PREFIX, lastSyncAt: new Date() })
    .onConflictDoNothing();
  log("albums-reorg migration done");
}

async function main() {
  const start = Date.now();
  log("indexer starting");

  await ensureSchema(log);
  await migrateAlbumsReorg(log);

  // process pending deletion requests first — they delete local files,
  // so the walk below simply won't see them anymore
  let delCount = 0;
  try {
    delCount = await processDeletions(log);
  } catch (e) {
    log(`deletion processing failed (continuing): ${(e as Error).message}`);
  }

  // move requests (app buttons) before the walk for the same reason: files
  // are already at their new location when scanned. Renames are applied to
  // the state map below so moved media keep their id and thumbs.
  let moveRenames: { oldBox: string; newBox: string }[] = [];
  try {
    moveRenames = await processMoves(log);
  } catch (e) {
    log(`move processing failed (continuing): ${(e as Error).message}`);
  }

  const found: FoundFile[] = [];
  const walkedRoots: WalkedRoot[] = [];
  let takeoutCount = 0;
  for (const root of ROOTS) {
    if (sourceFilter && !sourceFilter.has(root.source)) continue;
    if (!fs.existsSync(root.local)) {
      log(`root missing, skipping: ${root.local}`);
      continue;
    }
    walkedRoots.push({
      prefix: root.prefix,
      limited:
        sourceFilter !== null ||
        (takeoutLimit !== null && root.source === "takeout"),
    });
    for (const file of walk(root.local)) {
      const ext = path.extname(file).toLowerCase();
      let kind: "photo" | "video" | null = null;
      if (PHOTO_EXT.has(ext)) kind = "photo";
      else if (VIDEO_EXT.has(ext)) kind = "video";
      if (!kind) continue;
      const rel = path.relative(root.local, file);
      const parts = rel.split(path.sep);
      if (root.excludeTopLevel && root.excludeTopLevel.includes(parts[0])) {
        continue;
      }
      const boxPath = `${root.prefix}/${parts.join("/")}`;
      if (boxPath.split("/")[1]?.startsWith("deleted")) continue;
      const st = fs.statSync(file);
      if (root.source === "takeout" && takeoutLimit !== null) {
        if (takeoutCount >= takeoutLimit) continue;
        takeoutCount++;
      }
      found.push({
        absPath: file,
        boxPath,
        source: root.source,
        size: st.size,
        mtime: new Date(Math.floor(st.mtimeMs)),
        kind,
      });
    }
  }
  const skipList = loadSkipList();
  let skippedByList = 0;
  for (let i = found.length - 1; i >= 0; i--) {
    if (skipList.has(found[i].boxPath)) {
      found.splice(i, 1);
      skippedByList++;
    }
  }
  log(
    `found ${found.length} media files (${skippedByList} excluded via skip list)`,
  );

  // --- change detection against local state: unchanged files never hit the DB ---
  const prevState = loadState();
  const firstRun = prevState === null;
  const prevFiles = prevState?.files ?? {};
  for (const r of moveRenames) {
    if (prevFiles[r.oldBox]) {
      prevFiles[r.newBox] = prevFiles[r.oldBox];
      delete prevFiles[r.oldBox];
    }
  }
  const changed: FoundFile[] = [];
  for (const f of found) {
    const e = prevFiles[f.boxPath];
    if (!e || e[0] !== f.mtime.getTime() || e[1] !== f.size) changed.push(f);
  }
  const foundPaths = new Set(found.map((f) => f.boxPath));

  // dup decisions made in the app must trigger a dedupe recompute even when
  // no file changed — fingerprint is one tiny query (count + max date)
  let overridesFp: string | null = null;
  try {
    const fpRows = await db
      .select({
        n: sql<number>`count(*)`,
        mx: sql<string | null>`max(${dupOverrides.createdAt})`,
      })
      .from(dupOverrides);
    overridesFp = `${fpRows[0]?.n ?? 0}|${fpRows[0]?.mx ?? ""}`;
  } catch (e) {
    log(`overrides fingerprint failed (continuing): ${(e as Error).message}`);
  }
  const fpChanged = overridesFp !== (prevState?.overridesFp ?? null);

  // state rows double as soft-delete candidates: path -> id is already known locally
  const stateRows = Object.entries(prevFiles).map(([p, e]) => ({
    id: e[2],
    path: p,
  }));
  const plan = computeDeletions(stateRows, walkedRoots, foundPaths);
  const missingCount = plan.toDelete.length;

  const mediaSetChanged =
    changed.length > 0 || missingCount > 0 || delCount > 0 || firstRun;

  if (!mediaSetChanged && !fpChanged) {
    // fast path: nothing to index, nothing to delete, no new dup decisions.
    // cost = the handful of tiny queries above; thumbs rsync still runs because
    // it does not touch Neon at all and self-heals missing thumbs on the box.
    log("no changes detected — fast path");
    saveState({ files: prevFiles, overridesFp });
    await updateSyncState(log);
    syncThumbs(log);
    log(
      `indexer done in ${Math.round((Date.now() - start) / 1000)}s (fast path)`,
    );
    return;
  }

  for (const w of plan.warnings) log(w);
  log(
    `changes: ${changed.length} new/updated, ${missingCount} missing, ${delCount} deletion request(s)${firstRun ? ", first run" : ""}`,
  );

  // preload existing DB rows for changed files in batched IN queries
  // (instead of one SELECT per file)
  const existingByPath = new Map<string, ExistingRow>();
  for (let i = 0; i < changed.length; i += 500) {
    const batch = changed.slice(i, i + 500).map((f) => f.boxPath);
    const rows = await withRetry(() =>
      db
        .select({
          id: media.id,
          size: media.size,
          mtime: media.mtime,
          deletedAt: media.deletedAt,
          path: media.path,
        })
        .from(media)
        .where(inArray(media.path, batch)),
    );
    for (const r of rows) existingByPath.set(r.path, r);
  }

  const sidecarByDir = new Map<string, Set<string>>();
  let inserted = 0,
    skipped = 0,
    errors = 0;
  const CONCURRENCY = 4;
  const pool = new WorkerPool(CONCURRENCY, (file) => {
    log(`WATCHDOG: file killed after timeout, adding to skip list: ${file}`);
    const rel = found.find((x) => x.absPath === file)?.boxPath;
    if (rel) addToSkipList(rel);
    else addToSkipList(file);
  });
  // unchanged files carry their previous entry over; processed ones are added by the workers
  const nextFiles: Record<string, StateEntry> = {};
  for (const f of found) {
    const e = prevFiles[f.boxPath];
    if (e) nextFiles[f.boxPath] = e;
  }
  let idx = 0;
  async function worker(workerIndex: number) {
    const lane = pool.lanes[workerIndex];
    while (idx < changed.length) {
      const f = changed[idx++];
      const r = await processFile(f, existingByPath, sidecarByDir, lane);
      if (r.status === "inserted") inserted++;
      else if (r.status === "skipped") skipped++;
      else errors++;
      // record successful processing into state (errors stay absent/stale -> retried next run)
      if (r.id) {
        nextFiles[f.boxPath] = [f.mtime.getTime(), f.size, r.id];
      }
      if ((inserted + skipped + errors) % 200 === 0) {
        log(
          `progress: ${inserted + skipped + errors}/${changed.length} (inserted ${inserted}, skipped ${skipped}, errors ${errors})`,
        );
      }
    }
  }
  await Promise.all(
    Array.from({ length: CONCURRENCY }, (_, i) => worker(i)),
  );
  pool.destroy();
  log(`scan done: inserted ${inserted}, skipped ${skipped}, errors ${errors}`);

  // backfill movedFrom for documents moved by docscan (the moves jsonl is the
  // only place that knows the origin — the app's move-back button needs it).
  // never overwrites: a non-null movedFrom is either already correct or set by
  // a fresher move. Cost when everything is filled: one small query.
  try {
    const docs = await db
      .select({ id: media.id, path: media.path })
      .from(media)
      .where(
        sql`${media.source} = 'documents' AND ${media.movedFrom} IS NULL AND ${media.deletedAt} IS NULL`,
      );
    if (docs.length > 0) {
      const moves = loadMovesLog();
      // index by basename: db paths are box-style, log entries absolute local
      const byName = new Map<string, string>();
      for (const [dest, origin] of moves) {
        byName.set(dest.split("/").pop()!, origin);
      }
      let filled = 0;
      for (const d of docs) {
        const origin = byName.get(d.path.split("/").pop()!);
        if (!origin) continue;
        await db
          .update(media)
          .set({ movedFrom: origin })
          .where(eq(media.id, d.id));
        filled++;
      }
      if (filled > 0) log(`movedFrom backfilled for ${filled} document(s)`);
    }
  } catch (e) {
    log(`movedFrom backfill failed (continuing): ${(e as Error).message}`);
  }

  // soft-delete files gone locally — only under roots that were fully walked.
  // on the very first run the state file is empty, so fall back to reading the
  // DB rows to detect files that disappeared while the indexer couldn't run.
  let missingIds = plan.toDelete;
  if (firstRun) {
    const dbRows = await db
      .select({ id: media.id, path: media.path, source: media.source })
      .from(media)
      .where(isNull(media.deletedAt));
    const dbPlan = computeDeletions(dbRows, walkedRoots, foundPaths);
    for (const w of dbPlan.warnings) log(w);
    missingIds = dbPlan.toDelete;
  }
  let deleted = 0;
  if (missingIds.length > 0) {
    for (let i = 0; i < missingIds.length; i += 100) {
      await db
        .update(media)
        .set({ deletedAt: new Date(), hasThumbs: false })
        .where(inArray(media.id, missingIds.slice(i, i + 100)));
    }
    deleted = missingIds.length;
    // remove thumbs locally
    for (const id of missingIds) {
      for (const v of ["sm", "lg"]) {
        const p = path.join(THUMB_BASE, v, `${id}.webp`);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  }
  log(`soft-deleted ${deleted} missing files`);

  await dedupe();
  await takeoutAlbums();
  saveState({ files: nextFiles, overridesFp });

  await updateSyncState(log);
  syncThumbs(log);

  log(`indexer done in ${Math.round((Date.now() - start) / 1000)}s`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("fatal:", err);
    process.exit(1);
  },
);
