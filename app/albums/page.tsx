import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { albums, albumMedia, media } from "@/db/schema";
import { eq, isNull, sql, and } from "drizzle-orm";
import { AppHeader } from "@/app/components/appHeader";
import { AlbumsClient } from "@/app/components/albumsClient";

export default async function AlbumsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const rows = await db
    .select({
      id: albums.id,
      title: albums.title,
      kind: albums.kind,
      coverMediaId: albums.coverMediaId,
      createdAt: albums.createdAt,
      latestAt: sql<Date | null>`max(${media.takenAt})`,
    })
    .from(albums)
    .leftJoin(albumMedia, eq(albumMedia.albumId, albums.id))
    .leftJoin(
      media,
      and(eq(media.id, albumMedia.mediaId), isNull(media.deletedAt)),
    )
    .groupBy(albums.id);
  return (
    <>
      <AppHeader />
      <AlbumsClient
        initialAlbums={rows.map((a) => ({
          id: a.id,
          title: a.title,
          kind: a.kind,
          coverMediaId: a.coverMediaId,
          date: a.latestAt
            ? new Date(a.latestAt as unknown as string).toISOString()
            : a.createdAt.toISOString(),
        }))}
      />
    </>
  );
}
