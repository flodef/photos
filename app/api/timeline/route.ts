import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media } from "@/db/schema";
import { and, eq, isNull, desc, or, sql, SQL } from "drizzle-orm";
import { annotateSynced } from "@/lib/syncstatus";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });

  const sp = req.nextUrl.searchParams;
  const cursor = sp.get("cursor");
  const source = sp.get("source");
  const limit = Math.min(parseInt(sp.get("limit") || "200"), 500);

  const conds: SQL[] = [eq(media.isPrimary, true), isNull(media.deletedAt)];
  if (
    source &&
    ["phone", "whatsapp", "telegram", "takeout", "import", "documents"].includes(
      source,
    )
  ) {
    conds.push(eq(media.source, source as never));
  } else {
    // documents live in their own section — never in the main timeline
    conds.push(sql`${media.source} <> 'documents'`);
  }
  if (cursor) {
    // composite keyset cursor "<iso>|<id>" — media sharing the exact same
    // takenAt across a page boundary must not be skipped
    const sep = cursor.lastIndexOf("|");
    if (sep === -1) return new NextResponse("bad cursor", { status: 400 });
    const cTime = new Date(cursor.slice(0, sep));
    const cId = cursor.slice(sep + 1);
    conds.push(
      or(
        sql`${media.takenAt} < ${cTime}`,
        and(sql`${media.takenAt} = ${cTime}`, sql`${media.id} < ${cId}`),
      )!,
    );
  }

  const rows = await db
    .select({
      id: media.id,
      kind: media.kind,
      takenAt: media.takenAt,
      durationMs: media.durationMs,
      hasThumbs: media.hasThumbs,
      source: media.source,
      path: media.path,
      createdAt: media.createdAt,
      mtime: media.mtime,
    })
    .from(media)
    .where(and(...conds))
    .orderBy(desc(media.takenAt), desc(media.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = hasMore
    ? `${last.takenAt.toISOString()}|${last.id}`
    : null;

  return NextResponse.json({ items: await annotateSynced(page), nextCursor });
}
