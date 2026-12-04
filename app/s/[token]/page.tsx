import { notFound } from "next/navigation";
import { db } from "@/db";
import { shares, albums, albumMedia, media } from "@/db/schema";
import { eq, and, isNull, asc } from "drizzle-orm";
import { ShareAlbumClient } from "@/app/components/shareAlbumClient";

export default async function SharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const rows = await db
    .select({ albumId: shares.albumId })
    .from(shares)
    .where(and(eq(shares.token, token), isNull(shares.revokedAt)))
    .limit(1);
  if (rows.length === 0) notFound();
  const albumRows = await db
    .select()
    .from(albums)
    .where(eq(albums.id, rows[0].albumId))
    .limit(1);
  if (albumRows.length === 0) notFound();
  const items = await db
    .select({
      id: media.id,
      kind: media.kind,
      takenAt: media.takenAt,
      durationMs: media.durationMs,
    })
    .from(albumMedia)
    .innerJoin(media, eq(media.id, albumMedia.mediaId))
    .where(eq(albumMedia.albumId, rows[0].albumId))
    .orderBy(asc(media.takenAt));

  return (
    <ShareAlbumClient
      title={albumRows[0].title}
      token={token}
      items={items.map((i) => ({
        ...i,
        takenAt: i.takenAt.toISOString(),
        source: "",
      }))}
    />
  );
}
