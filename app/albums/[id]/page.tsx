import { getSession } from "@/lib/session";
import { redirect, notFound } from "next/navigation";
import { db } from "@/db";
import { albums, albumMedia, media } from "@/db/schema";
import { eq, asc } from "drizzle-orm";
import { annotateSynced } from "@/lib/syncstatus";
import { AppHeader } from "@/app/components/appHeader";
import { AlbumDetailClient } from "@/app/components/albumDetailClient";

export default async function AlbumPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { id } = await params;
  const rows = await db.select().from(albums).where(eq(albums.id, id)).limit(1);
  if (rows.length === 0) notFound();
  const items = await db
    .select({
      id: media.id,
      kind: media.kind,
      takenAt: media.takenAt,
      durationMs: media.durationMs,
      source: media.source,
      path: media.path,
      createdAt: media.createdAt,
      mtime: media.mtime,
    })
    .from(albumMedia)
    .innerJoin(media, eq(media.id, albumMedia.mediaId))
    .where(eq(albumMedia.albumId, id))
    .orderBy(asc(media.takenAt));

  return (
    <>
      <AppHeader />
      <AlbumDetailClient
        album={rows[0]}
        items={(await annotateSynced(items)).map((i) => ({
          ...i,
          takenAt: i.takenAt.toISOString(),
          mtime: i.mtime.toISOString(),
        }))}
      />
    </>
  );
}
