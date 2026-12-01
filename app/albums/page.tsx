import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { albums } from "@/db/schema";
import { desc } from "drizzle-orm";
import { AppHeader } from "@/app/components/appHeader";
import { AlbumsClient } from "@/app/components/albumsClient";

export default async function AlbumsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const rows = await db.select().from(albums).orderBy(desc(albums.updatedAt));
  return (
    <>
      <AppHeader />
      <AlbumsClient
        initialAlbums={rows.map((a) => ({
          id: a.id,
          title: a.title,
          kind: a.kind,
          coverMediaId: a.coverMediaId,
        }))}
      />
    </>
  );
}
