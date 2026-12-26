import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media, moveRequests, dupOverrides } from "@/db/schema";
import { eq, and, ne, isNull, asc } from "drizzle-orm";
import { choosePrimary, DupMember } from "@/lib/dedup";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

// Manual move buttons — owner-only, never on public shares. The physical move
// is executed by the PC indexer within the hour (move_requests queue), exactly
// like deletions. Source is updated immediately so the UI feels instant; the
// file bytes keep loading in the meantime because the path only changes when
// the processor runs.
export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const direction = body?.direction;
  if (direction !== "to_documents" && direction !== "to_photos") {
    return NextResponse.json({ error: "direction invalide" }, { status: 400 });
  }

  const rows = await db.select().from(media).where(eq(media.id, id)).limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  const m = rows[0];
  if (m.deletedAt) return new NextResponse("gone", { status: 410 });

  if (direction === "to_documents" && m.source === "documents") {
    return NextResponse.json({ ok: true, already: true });
  }
  if (direction === "to_photos") {
    if (m.source !== "documents") {
      return NextResponse.json({ ok: true, already: true });
    }
    if (!m.movedFrom) {
      return NextResponse.json(
        { error: "origine inconnue — impossible de remettre automatiquement" },
        { status: 409 },
      );
    }
  }

  await db.insert(moveRequests).values({ mediaId: id, direction });

  // immediate UI feedback: the photo switches section right away. For
  // to_photos the exact target source is resolved by the processor — using
  // "takeout" as the generic non-documents value only affects timeline
  // filtering, which treats all non-documents sources the same.
  const newSource = direction === "to_documents" ? "documents" : "takeout";
  await db
    .update(media)
    .set({ source: newSource as never, updatedAt: new Date() })
    .where(eq(media.id, id));

  // a photo leaving the timeline must not make its dup group invisible:
  // promote a remaining gallery member, same as deletion does
  if (direction === "to_documents" && m.dupGroup && m.isPrimary) {
    const remaining = await db
      .select()
      .from(media)
      .where(
        and(
          eq(media.dupGroup, m.dupGroup),
          isNull(media.deletedAt),
          ne(media.id, id),
          ne(media.source, "documents" as never),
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
