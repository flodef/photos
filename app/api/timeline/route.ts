import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media } from "@/db/schema";
import { and, eq, isNull, lt, desc, inArray, SQL } from "drizzle-orm";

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
    ["phone", "whatsapp", "telegram", "takeout", "import"].includes(source)
  ) {
    conds.push(eq(media.source, source as never));
  }
  if (cursor) {
    conds.push(lt(media.takenAt, new Date(cursor)));
  }

  const rows = await db
    .select({
      id: media.id,
      kind: media.kind,
      takenAt: media.takenAt,
      durationMs: media.durationMs,
      hasThumbs: media.hasThumbs,
      source: media.source,
    })
    .from(media)
    .where(and(...conds))
    .orderBy(desc(media.takenAt))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const nextCursor = hasMore
    ? page[page.length - 1].takenAt.toISOString()
    : null;

  return NextResponse.json({ items: page, nextCursor });
}
