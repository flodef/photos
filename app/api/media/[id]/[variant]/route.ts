import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media, shares, albumMedia } from "@/db/schema";
import { eq, and, isNull } from "drizzle-orm";
import { webdavGet } from "@/lib/webdav";
import path from "path";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; variant: string }> };

async function authorized(req: NextRequest, mediaId: string): Promise<boolean> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (session) return true;
  const token = req.nextUrl.searchParams.get("s");
  if (!token) return false;
  const rows = await db
    .select({ id: shares.id })
    .from(shares)
    .innerJoin(albumMedia, eq(albumMedia.albumId, shares.albumId))
    .where(
      and(
        eq(shares.token, token),
        isNull(shares.revokedAt),
        eq(albumMedia.mediaId, mediaId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function GET(req: NextRequest, { params }: Params) {
  const { id, variant } = await params;
  if (!["sm", "lg", "original"].includes(variant)) {
    return new NextResponse("bad variant", { status: 400 });
  }
  if (!(await authorized(req, id))) {
    return new NextResponse("unauthorized", { status: 401 });
  }
  const rows = await db.select().from(media).where(eq(media.id, id)).limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  const m = rows[0];

  let davPath: string;
  if (variant === "original") {
    davPath = m.path;
  } else {
    if (!m.hasThumbs) return new NextResponse("no thumbs", { status: 404 });
    davPath = `.thumbs/${variant}/${id}.webp`;
  }

  const range = req.headers.get("range");
  const upstream = await webdavGet(davPath, range);
  if (upstream.status === 404)
    return new NextResponse("not found", { status: 404 });
  if (!upstream.ok && upstream.status !== 206) {
    return new NextResponse("upstream error", { status: 502 });
  }

  const headers = new Headers();
  headers.set(
    "Content-Type",
    variant === "original"
      ? m.mime || "application/octet-stream"
      : "image/webp",
  );
  const len = upstream.headers.get("content-length");
  if (len) headers.set("Content-Length", len);
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) headers.set("Content-Range", contentRange);
  headers.set("Accept-Ranges", "bytes");
  // thumbnails: cacheable by the Vercel CDN (s-maxage) — media ids are unguessable
  // uuids, same model as Google Photos shared urls. originals stay browser-only
  // (private): they are large, often ranged (video), and more sensitive.
  headers.set(
    "Cache-Control",
    variant === "original"
      ? "private, max-age=86400"
      : "public, max-age=31536000, s-maxage=31536000, immutable",
  );
  if (req.nextUrl.searchParams.get("download") === "1") {
    headers.set(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(m.path))}`,
    );
  }

  return new NextResponse(upstream.body, {
    status: upstream.status === 206 ? 206 : 200,
    headers,
  });
}
