import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media, deletionRequests, dupOverrides } from "@/db/schema";
import { eq, and, isNull, ne, asc } from "drizzle-orm";
import { choosePrimary, DupMember } from "@/lib/dedup";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;

  const rows = await db.select().from(media).where(eq(media.id, id)).limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  const m = rows[0];
  if (m.deletedAt) return NextResponse.json({ ok: true, already: true });

  await db.insert(deletionRequests).values({ mediaId: id });
  await db
    .update(media)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(media.id, id));

  // if the deleted media was the visible member of a dup group, promote another one
  if (m.dupGroup && m.isPrimary) {
    const remaining = await db
      .select()
      .from(media)
      .where(
        and(
          eq(media.dupGroup, m.dupGroup),
          isNull(media.deletedAt),
          ne(media.id, id),
        ),
      )
      .orderBy(asc(media.takenAt));
    if (remaining.length === 1) {
      await db
        .update(media)
        .set({ dupGroup: null, isPrimary: true })
        .where(eq(media.id, remaining[0].id));
      await db
        .delete(dupOverrides)
        .where(eq(dupOverrides.mediaId, remaining[0].id));
    } else if (remaining.length > 1) {
      const primary = choosePrimary(remaining as unknown as DupMember[]);
      for (const r of remaining) {
        await db
          .update(media)
          .set({ isPrimary: r.id === primary?.id })
          .where(eq(media.id, r.id));
      }
    }
  }

  return NextResponse.json({ ok: true });
}
