import { db } from "../db";
import { media, albums, albumMedia, dupOverrides } from "../db/schema";
import { eq, isNull, inArray, sql } from "drizzle-orm";
import { choosePrimary, hammingDistance } from "../lib/dedup";
import { computeDeletions, WalkedRoot } from "./softdelete";
import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { execFileSync, execSync } from "child_process";
import sharp from "sharp";
import exifr from "exifr";

function phashParam(h: bigint | null): unknown {
  if (h === null) return null;
  // postgres bigint is signed 64-bit; convert unsigned bits to two's complement decimal string
  const signed = BigInt.asIntN(64, h);
  return signed.toString();
}

const FFPROBE = "/home/flo/bin/ffprobe";
const FFMPEG = "/home/flo/bin/ffmpeg";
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

type SourceName = "phone" | "whatsapp" | "telegram" | "takeout";

const ROOTS: { local: string; prefix: string; source: SourceName }[] = [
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
  { local: "/home/flo/Pictures/Google", prefix: "takeout", source: "takeout" },
];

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

async function dhashFromImage(
  input: ReturnType<typeof sharp>,
): Promise<bigint | null> {
  try {
    const { data } = await input
      .clone()
      .rotate()
      .resize(9, 8, { fit: "fill" })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let hash = 0n;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = data[y * 9 + x];
        const right = data[y * 9 + x + 1];
        hash = (hash << 1n) | BigInt(left > right ? 1 : 0);
      }
    }
    return hash;
  } catch {
    return null;
  }
}

function ffprobeVideo(file: string): {
  width?: number;
  height?: number;
  durationMs?: number;
  creationTime?: Date;
} | null {
  try {
    const out = execFileSync(FFPROBE, [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      file,
    ]).toString();
    const j = JSON.parse(out);
    const vstream = (j.streams || []).find(
      (s: { codec_type: string }) => s.codec_type === "video",
    );
    let creationTime: Date | undefined;
    const tags = { ...(j.format?.tags || {}), ...(vstream?.tags || {}) };
    const ct = tags.creation_time || tags["com.apple.quicktime.creationdate"];
    if (ct) {
      const d = new Date(ct);
      if (!isNaN(d.getTime())) creationTime = d;
    }
    return {
      width: vstream?.width,
      height: vstream?.height,
      durationMs: j.format?.duration
        ? Math.round(parseFloat(j.format.duration) * 1000)
        : undefined,
      creationTime,
    };
  } catch {
    return null;
  }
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

async function makeThumbs(
  id: string,
  file: string,
  kind: "photo" | "video",
): Promise<boolean> {
  const smDir = path.join(THUMB_BASE, "sm");
  const lgDir = path.join(THUMB_BASE, "lg");
  fs.mkdirSync(smDir, { recursive: true });
  fs.mkdirSync(lgDir, { recursive: true });
  const smOut = path.join(smDir, `${id}.webp`);
  const lgOut = path.join(lgDir, `${id}.webp`);

  let inputFile = file;
  let tmpFrame: string | null = null;

  async function trySharp(src: string): Promise<boolean> {
    try {
      const img = sharp(src, { failOn: "none" }).rotate();
      await img
        .clone()
        .resize(360, 360, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 72 })
        .toFile(smOut);
      await img
        .clone()
        .resize(1920, 1920, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(lgOut);
      return true;
    } catch {
      return false;
    }
  }

  if (kind === "video") {
    tmpFrame = path.join("/tmp", `photos-frame-${id}.jpg`);
    for (const ts of ["1", "0"]) {
      try {
        execFileSync(
          FFMPEG,
          [
            "-y",
            "-ss",
            ts,
            "-i",
            file,
            "-frames:v",
            "1",
            "-q:v",
            "3",
            tmpFrame,
          ],
          { stdio: "pipe" },
        );
        if (fs.existsSync(tmpFrame) && fs.statSync(tmpFrame).size > 0) break;
      } catch {
        // try next timestamp
      }
    }
    if (!fs.existsSync(tmpFrame) || fs.statSync(tmpFrame).size === 0) {
      return false;
    }
    inputFile = tmpFrame;
  }

  let ok = await trySharp(inputFile);
  if (!ok && kind === "photo") {
    // HEIC etc: fall back to ffmpeg conversion
    tmpFrame = tmpFrame || path.join("/tmp", `photos-frame-${id}.jpg`);
    try {
      execFileSync(
        FFMPEG,
        ["-y", "-i", file, "-frames:v", "1", "-q:v", "3", tmpFrame],
        { stdio: "pipe" },
      );
      if (fs.existsSync(tmpFrame) && fs.statSync(tmpFrame).size > 0) {
        ok = await trySharp(tmpFrame);
      }
    } catch {
      // give up
    }
  }
  if (tmpFrame && fs.existsSync(tmpFrame)) fs.unlinkSync(tmpFrame);
  return ok;
}

async function processFile(
  f: FoundFile,
  sidecarByDir: Map<string, Set<string>>,
): Promise<{ status: "inserted" | "skipped" | "error"; id?: string }> {
  try {
    const existing = await withRetry(() =>
      db
        .select({
          id: media.id,
          size: media.size,
          mtime: media.mtime,
          deletedAt: media.deletedAt,
        })
        .from(media)
        .where(eq(media.path, f.boxPath))
        .limit(1),
    );
    if (
      existing.length > 0 &&
      existing[0].size === f.size &&
      existing[0].mtime.getTime() === f.mtime.getTime() &&
      existing[0].deletedAt === null
    ) {
      // unchanged and not soft-deleted — nothing to do.
      // (a soft-deleted row always falls through to full reprocessing,
      // which clears deletedAt and regenerates thumbs)
      return { status: "skipped", id: existing[0].id };
    }

    const ext = path.extname(f.absPath).toLowerCase();
    const sha = await sha256File(f.absPath);

    let takenAt: Date | null = null;
    let takenAtSource: "exif" | "sidecar" | "filename" | "mtime" = "mtime";
    let width: number | undefined;
    let height: number | undefined;
    let durationMs: number | undefined;
    let lat: number | undefined;
    let lon: number | undefined;
    let camera: string | undefined;
    let description: string | undefined;
    let modifyDate: Date | undefined;
    let phash: bigint | null = null;

    // EXIF / ffprobe
    if (f.kind === "photo") {
      try {
        const ex = await exifr.parse(f.absPath, {
          pick: [
            "DateTimeOriginal",
            "CreateDate",
            "ModifyDate",
            "latitude",
            "longitude",
            "Make",
            "Model",
            "ExifImageWidth",
            "ExifImageHeight",
            "ImageWidth",
            "ImageHeight",
            "Orientation",
          ],
        });
        if (ex) {
          const dto = ex.DateTimeOriginal || ex.CreateDate;
          if (dto instanceof Date && !isNaN(dto.getTime())) {
            takenAt = dto;
            takenAtSource = "exif";
          }
          if (ex.ModifyDate instanceof Date) modifyDate = ex.ModifyDate;
          if (
            typeof ex.latitude === "number" &&
            typeof ex.longitude === "number"
          ) {
            if (!(ex.latitude === 0 && ex.longitude === 0)) {
              lat = ex.latitude;
              lon = ex.longitude;
            }
          }
          const make = (ex.Make || "").trim();
          const model = (ex.Model || "").trim();
          if (make || model)
            camera = [make, model]
              .filter(Boolean)
              .join(" ")
              .replace(/\s+/g, " ");
          width = ex.ExifImageWidth || ex.ImageWidth;
          height = ex.ExifImageHeight || ex.ImageHeight;
          // orientation correction: swap dims for rotated 90/270
          if (ex.Orientation && ex.Orientation >= 5 && width && height) {
            [width, height] = [height, width];
          }
        }
      } catch {
        // no exif
      }
      // ensure dims + phash via sharp
      try {
        const img = sharp(f.absPath, { failOn: "none" }).rotate();
        const meta = await img.metadata();
        if (!width && meta.width) width = meta.width;
        if (!height && meta.height) height = meta.height;
        phash = await dhashFromImage(img);
      } catch {
        // sharp can't decode (some heic) — try ffmpeg frame for phash
      }
    } else {
      const probe = ffprobeVideo(f.absPath);
      if (probe) {
        width = probe.width;
        height = probe.height;
        durationMs = probe.durationMs;
        if (probe.creationTime) {
          takenAt = probe.creationTime;
          takenAtSource = "exif";
        }
      }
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

    const id = existing[0]?.id;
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
      deletedAt: null,
      updatedAt: new Date(),
    };

    let mediaId: string;
    if (id) {
      await db.update(media).set(values).where(eq(media.id, id));
      mediaId = id;
    } else {
      const inserted = await db
        .insert(media)
        .values(values)
        .returning({ id: media.id });
      mediaId = inserted[0].id;
    }

    // thumbs
    const hasThumbs = await makeThumbs(mediaId, f.absPath, f.kind);
    // video phash from the generated thumb
    if (f.kind === "video" && hasThumbs && phash === null) {
      try {
        const img = sharp(path.join(THUMB_BASE, "sm", `${mediaId}.webp`));
        phash = await dhashFromImage(img);
      } catch {
        // ignore
      }
    }
    await db
      .update(media)
      .set({ hasThumbs, phash: phashParam(phash) as never })
      .where(eq(media.id, mediaId));

    return { status: "inserted", id: mediaId };
  } catch (err) {
    console.error(`  error processing ${f.boxPath}:`, (err as Error).message);
    return { status: "error" };
  }
}

async function dedupe() {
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
      .replace(/-(edited|modifié|modifie)(\(\d+\)?)(\.[^.]+)$/i, "$3");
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

  // near-duplicates via phash
  const withPhash = eligible.filter(
    (m) => m.phash !== null && !assigned.has(m.id),
  );
  for (let i = 0; i < withPhash.length; i++) {
    for (let j = i + 1; j < withPhash.length; j++) {
      const a = withPhash[i];
      const b = withPhash[j];
      if (hammingDistance(BigInt(a.phash!), BigInt(b.phash!)) > 6) continue;
      const dt = Math.abs(a.takenAt.getTime() - b.takenAt.getTime());
      const timeOk =
        dt <= 36 * 3600 * 1000 ||
        a.takenAtSource === "mtime" ||
        b.takenAtSource === "mtime";
      if (!timeOk) continue;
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
  }

  // clear old grouping then write new
  await db
    .update(media)
    .set({ dupGroup: null, isPrimary: true })
    .where(isNull(media.deletedAt));
  const crypto = await import("crypto");
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    const groupUuid = crypto.createHash("md5").update(key).digest("hex");
    const uuid = `${groupUuid.slice(0, 8)}-${groupUuid.slice(8, 12)}-${groupUuid.slice(12, 16)}-${groupUuid.slice(16, 20)}-${groupUuid.slice(20, 32)}`;
    const forcedPrimary = members.find(
      (m) => overrideMap.get(m.id) === "primary",
    );
    const primary = forcedPrimary || choosePrimary(members);
    for (const m of members) {
      await db
        .update(media)
        .set({ dupGroup: uuid, isPrimary: m.id === primary?.id })
        .where(eq(media.id, m.id));
    }
  }
  log(`duplicate grouping done: ${groups.size} groups`);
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
    const folder = parts[1];
    if (/^Photos from \d{4}$/i.test(folder)) continue;
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder)!.push(m);
  }

  for (const [folder, rows] of byFolder) {
    let title = folder;
    const metaPath = path.join(
      "/home/flo/Pictures/Google",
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

async function main() {
  const start = Date.now();
  log("indexer starting");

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
      const boxPath = `${root.prefix}/${rel.split(path.sep).join("/")}`;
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
  log(`found ${found.length} media files`);

  const sidecarByDir = new Map<string, Set<string>>();
  let inserted = 0,
    skipped = 0,
    errors = 0;
  const CONCURRENCY = 4;
  let idx = 0;
  async function worker() {
    while (idx < found.length) {
      const f = found[idx++];
      const r = await processFile(f, sidecarByDir);
      if (r.status === "inserted") inserted++;
      else if (r.status === "skipped") skipped++;
      else errors++;
      if ((inserted + skipped + errors) % 200 === 0) {
        log(
          `progress: ${inserted + skipped + errors}/${found.length} (inserted ${inserted}, skipped ${skipped}, errors ${errors})`,
        );
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  log(`scan done: inserted ${inserted}, skipped ${skipped}, errors ${errors}`);

  // soft-delete files gone locally — only under roots that were fully walked
  const foundPaths = new Set(found.map((f) => f.boxPath));
  const dbRows = await db
    .select({ id: media.id, path: media.path, source: media.source })
    .from(media)
    .where(isNull(media.deletedAt));
  const plan = computeDeletions(dbRows, walkedRoots, foundPaths);
  for (const w of plan.warnings) log(w);
  let deleted = 0;
  const missingIds = plan.toDelete;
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

  // sync thumbs to the box
  log("syncing thumbs to storagebox...");
  try {
    execSync(`rsync -a --delete ${THUMB_BASE}/ storagebox:photos/.thumbs/`, {
      stdio: "pipe",
    });
    log("thumbs synced");
  } catch (e) {
    console.error("thumbs rsync failed:", (e as Error).message);
  }

  log(`indexer done in ${Math.round((Date.now() - start) / 1000)}s`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("fatal:", err);
    process.exit(1);
  },
);
