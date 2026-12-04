// Persistent child worker (Node.js — sharp deadlocks inside Bun).
// Protocol: newline-delimited JSON in/out.
// in:  { id, file, kind, smOut, lgOut }
// out: { id, ok, width, height, durationMs, phash, exif, error }
//   exif: { takenAt, modifyDate, lat, lon, camera, width, height }
import sharp from "sharp";
import exifr from "exifr";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as readline from "readline";

const FFPROBE = "/home/flo/bin/ffprobe";
const FFMPEG = "/home/flo/bin/ffmpeg";

function dhash(img) {
  return img
    .clone()
    .rotate()
    .resize(9, 8, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
    .then(({ data }) => {
      let hash = 0n;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          hash = (hash << 1n) | BigInt(data[y * 9 + x] > data[y * 9 + x + 1] ? 1 : 0);
        }
      }
      return hash.toString();
    })
    .catch(() => null);
}

function ffprobeVideo(file) {
  try {
    const out = execFileSync(FFPROBE, [
      "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file,
    ], { timeout: 30000 }).toString();
    const j = JSON.parse(out);
    const vstream = (j.streams || []).find((s) => s.codec_type === "video");
    let creationTime = null;
    const tags = { ...(j.format?.tags || {}), ...(vstream?.tags || {}) };
    const ct = tags.creation_time || tags["com.apple.quicktime.creationdate"];
    if (ct) {
      const d = new Date(ct);
      if (!isNaN(d.getTime())) creationTime = d.toISOString();
    }
    return {
      width: vstream?.width,
      height: vstream?.height,
      durationMs: j.format?.duration ? Math.round(parseFloat(j.format.duration) * 1000) : undefined,
      creationTime,
    };
  } catch {
    return null;
  }
}

async function extractFrame(file, id, ts) {
  const tmp = `/tmp/photos-frame-${id}-${ts}.jpg`;
  try {
    execFileSync(FFMPEG, ["-y", "-ss", ts, "-i", file, "-frames:v", "1", "-q:v", "3", tmp], {
      stdio: "pipe",
      timeout: 45000,
    });
    if (fs.existsSync(tmp) && fs.statSync(tmp).size > 0) return tmp;
  } catch {
    // no frame
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  return null;
}

async function writeThumbs(img, smOut, lgOut) {
  await img.clone().resize(360, 360, { fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toFile(smOut);
  await img.clone().resize(1920, 1920, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toFile(lgOut);
}

async function processJob(job) {
  const { id, file, kind, smOut, lgOut } = job;
  const result = { id, ok: false, phash: null, exif: null, width: null, height: null, durationMs: null };
  try {
    fs.mkdirSync(smOut.split("/").slice(0, -1).join("/"), { recursive: true });
    fs.mkdirSync(lgOut.split("/").slice(0, -1).join("/"), { recursive: true });

    if (kind === "photo") {
      // exif metadata
      try {
        // exifr is broken with file paths on Node >=22 — pass a buffer instead
        const ex = await exifr.parse(fs.readFileSync(file), {
          pick: ["DateTimeOriginal","CreateDate","ModifyDate","latitude","longitude","Make","Model","ExifImageWidth","ExifImageHeight","ImageWidth","ImageHeight","Orientation"],
        });
        if (ex) {
          const dto = ex.DateTimeOriginal || ex.CreateDate;
          const exif = {};
          if (dto instanceof Date && !isNaN(dto.getTime())) exif.takenAt = dto.toISOString();
          if (ex.ModifyDate instanceof Date) exif.modifyDate = ex.ModifyDate.toISOString();
          if (typeof ex.latitude === "number" && typeof ex.longitude === "number" && !(ex.latitude === 0 && ex.longitude === 0)) {
            exif.lat = ex.latitude;
            exif.lon = ex.longitude;
          }
          const make = (ex.Make || "").trim();
          const model = (ex.Model || "").trim();
          if (make || model) exif.camera = [make, model].filter(Boolean).join(" ").replace(/\s+/g, " ");
          exif.width = ex.ExifImageWidth || ex.ImageWidth;
          exif.height = ex.ExifImageHeight || ex.ImageHeight;
          if (ex.Orientation && ex.Orientation >= 5 && exif.width && exif.height) {
            [exif.width, exif.height] = [exif.height, exif.width];
          }
          result.exif = exif;
        }
      } catch {
        // no usable exif
      }

      // sharp: dims fallback + phash + thumbs
      let sharpOk = false;
      try {
        const img = sharp(file, { failOn: "none" }).rotate();
        const meta = await img.metadata();
        if (!result.width && meta.width) result.width = meta.width;
        if (!result.height && meta.height) result.height = meta.height;
        if (!result.width && result.exif?.width) result.width = result.exif.width;
        if (!result.height && result.exif?.height) result.height = result.exif.height;
        result.phash = await dhash(img);
        await writeThumbs(img, smOut, lgOut);
        sharpOk = true;
      } catch {
        sharpOk = false;
      }
      if (!sharpOk) {
        // heic / undecodable: try ffmpeg conversion then sharp
        const frame = await extractFrame(file, id, "0");
        if (frame) {
          try {
            const img = sharp(frame).rotate();
            if (!result.width) {
              const meta = await img.metadata();
              result.width = result.width || meta.width;
              result.height = result.height || meta.height;
            }
            if (!result.phash) result.phash = await dhash(img);
            await writeThumbs(img, smOut, lgOut);
            sharpOk = true;
          } catch {
            sharpOk = false;
          }
          try { fs.unlinkSync(frame); } catch { /* ignore */ }
        }
      }
      result.ok = sharpOk;
    } else {
      // video
      const probe = ffprobeVideo(file);
      if (probe) {
        result.width = probe.width ?? null;
        result.height = probe.height ?? null;
        result.durationMs = probe.durationMs ?? null;
        if (probe.creationTime) result.exif = { takenAt: probe.creationTime };
      }
      let frame = await extractFrame(file, id, "1");
      if (!frame) frame = await extractFrame(file, id, "0");
      if (frame) {
        try {
          const img = sharp(frame).rotate();
          result.phash = await dhash(img);
          await writeThumbs(img, smOut, lgOut);
          result.ok = true;
        } catch {
          result.ok = false;
        }
        try { fs.unlinkSync(frame); } catch { /* ignore */ }
      }
    }
  } catch (e) {
    result.error = String(e && e.message ? e.message : e).slice(0, 200);
  }
  return result;
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let job;
  try {
    job = JSON.parse(line);
  } catch {
    return;
  }
  const result = await processJob(job);
  process.stdout.write(JSON.stringify(result) + "\n");
});
