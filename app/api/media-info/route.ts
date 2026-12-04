import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media, albumMedia, albums, shares } from "@/db/schema";
import { eq, and, isNull, desc, asc, sql, or } from "drizzle-orm";
import { getSyncRows, isSynced } from "@/lib/syncstatus";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const id = sp.get("id");
  if (!id) return new NextResponse("bad request", { status: 400 });

  const session = await auth.api.getSession({ headers: req.headers });
  let shareAlbumId: string | null = null;
  if (!session) {
    const token = sp.get("s");
    if (!token) return new NextResponse("unauthorized", { status: 401 });
    const rows = await db
      .select({ albumId: shares.albumId })
      .from(shares)
      .innerJoin(albumMedia, eq(albumMedia.albumId, shares.albumId))
      .where(
        and(
          eq(shares.token, token),
          isNull(shares.revokedAt),
          eq(albumMedia.mediaId, id),
        ),
      )
      .limit(1);
    if (rows.length === 0)
      return new NextResponse("unauthorized", { status: 401 });
    shareAlbumId = rows[0].albumId;
  }

  const rows = await db.select().from(media).where(eq(media.id, id)).limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  const m = rows[0];

  // prev/next within timeline (primary, not deleted) or within the shared album
  let prevId: string | null = null;
  let nextId: string | null = null;
  if (shareAlbumId) {
    const albumRows = await db
      .select({ mediaId: albumMedia.mediaId, takenAt: media.takenAt })
      .from(albumMedia)
      .innerJoin(media, eq(media.id, albumMedia.mediaId))
      .where(eq(albumMedia.albumId, shareAlbumId))
      .orderBy(asc(media.takenAt));
    const idx = albumRows.findIndex((r) => r.mediaId === id);
    if (idx > 0) prevId = albumRows[idx - 1].mediaId;
    if (idx >= 0 && idx < albumRows.length - 1)
      nextId = albumRows[idx + 1].mediaId;
  } else {
    const prev = await db
      .select({ id: media.id })
      .from(media)
      .where(
        and(
          eq(media.isPrimary, true),
          isNull(media.deletedAt),
          or(
            sql`${media.takenAt} > ${m.takenAt}`,
            and(sql`${media.takenAt} = ${m.takenAt}`, sql`${media.id} > ${id}`),
          ),
        ),
      )
      .orderBy(asc(media.takenAt), asc(media.id))
      .limit(1);
    const next = await db
      .select({ id: media.id })
      .from(media)
      .where(
        and(
          eq(media.isPrimary, true),
          isNull(media.deletedAt),
          or(
            sql`${media.takenAt} < ${m.takenAt}`,
            and(sql`${media.takenAt} = ${m.takenAt}`, sql`${media.id} < ${id}`),
          ),
        ),
      )
      .orderBy(desc(media.takenAt), desc(media.id))
      .limit(1);
    prevId = prev[0]?.id ?? null;
    nextId = next[0]?.id ?? null;
  }

  const albumRows = session
    ? await db
        .select({ id: albums.id, title: albums.title })
        .from(albumMedia)
        .innerJoin(albums, eq(albums.id, albumMedia.albumId))
        .where(eq(albumMedia.mediaId, id))
    : [];

  const syncRows = await getSyncRows();
  return NextResponse.json({
    media: {
      ...m,
      phash: m.phash === null ? null : String(m.phash),
      size: Number(m.size),
      synced: isSynced(m.path, m.createdAt, syncRows),
    },
    prevId,
    nextId,
    albums: albumRows,
  });
}
