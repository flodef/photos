import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media, dupOverrides } from "@/db/schema";
import { eq, isNotNull, isNull, and, asc, sql, inArray } from "drizzle-orm";
import { choosePrimary, DupMember } from "@/lib/dedup";

export const runtime = "nodejs";

const PAGE_GROUPS = 30;

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });

  // keyset pagination on the group id: stable even when groups disappear
  // after user actions (keep/delete), unlike offset pagination.
  const cursor = req.nextUrl.searchParams.get("cursor");

  const groupRows = await db
    .selectDistinct({ dupGroup: media.dupGroup })
    .from(media)
    .where(
      and(
        isNotNull(media.dupGroup),
        isNull(media.deletedAt),
        cursor ? sql`${media.dupGroup} > ${cursor}` : undefined,
      ),
    )
    .orderBy(asc(media.dupGroup))
    .limit(PAGE_GROUPS + 1);

  const groupIds = groupRows.map((r) => r.dupGroup!);
  const hasMore = groupIds.length > PAGE_GROUPS;
  const pageIds = groupIds.slice(0, PAGE_GROUPS);
  if (pageIds.length === 0) {
    return NextResponse.json({ groups: [], nextCursor: null, total: 0 });
  }

  let total: number | undefined;
  if (!cursor) {
    const c = await db
      .select({ n: sql<number>`count(distinct ${media.dupGroup})` })
      .from(media)
      .where(and(isNotNull(media.dupGroup), isNull(media.deletedAt)));
    total = Number(c[0]?.n ?? 0);
  }

  const rows = await db
    .select()
    .from(media)
    .where(
      and(
        inArray(media.dupGroup, pageIds),
        isNull(media.deletedAt),
      ),
    )
    .orderBy(asc(media.dupGroup), asc(media.takenAt));

  const groups = new Map<string, typeof rows>();
  for (const id of pageIds) groups.set(id, []);
  for (const r of rows) {
    groups.get(r.dupGroup!)?.push(r);
  }

  const result = [...groups.entries()]
    .filter(([, members]) => members.length > 1)
    .map(([groupId, members]) => {
      const primary = choosePrimary(members as unknown as DupMember[]);
      return {
        groupId,
        primaryId: members.find((m) => m.isPrimary)?.id ?? primary?.id,
        members: members.map((m) => ({
          id: m.id,
          path: m.path,
          source: m.source,
          kind: m.kind,
          width: m.width,
          height: m.height,
          size: m.size,
          takenAt: m.takenAt,
          isEdited: m.isEdited,
          isPrimary: m.isPrimary,
        })),
      };
    });

  return NextResponse.json({
    groups: result,
    nextCursor: hasMore ? pageIds[pageIds.length - 1] : null,
    total,
  });
}

export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { mediaId, decision } = await req.json();
  if (!mediaId || !["primary", "not_duplicate"].includes(decision)) {
    return new NextResponse("bad body", { status: 400 });
  }

  // when forcing a primary, drop other "primary" overrides in the same group
  // so the indexer never sees two forced primaries for one dup group
  if (decision === "primary") {
    const target = await db
      .select({ dupGroup: media.dupGroup })
      .from(media)
      .where(eq(media.id, mediaId))
      .limit(1);
    if (target[0]?.dupGroup) {
      const siblings = await db
        .select({ id: media.id })
        .from(media)
        .where(eq(media.dupGroup, target[0].dupGroup));
      const siblingIds = siblings.map((r) => r.id).filter((x) => x !== mediaId);
      if (siblingIds.length > 0) {
        await db
          .delete(dupOverrides)
          .where(
            and(
              inArray(dupOverrides.mediaId, siblingIds),
              eq(dupOverrides.decision, "primary"),
            ),
          );
      }
    }
  }

  await db
    .insert(dupOverrides)
    .values({ mediaId, decision })
    .onConflictDoUpdate({ target: dupOverrides.mediaId, set: { decision } });

  const rows = await db
    .select()
    .from(media)
    .where(eq(media.id, mediaId))
    .limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  const m = rows[0];

  if (decision === "not_duplicate") {
    // ungroup this media entirely
    const groupId = m.dupGroup;
    await db
      .update(media)
      .set({ dupGroup: null, isPrimary: true })
      .where(eq(media.id, mediaId));
    if (groupId) {
      // recompute remaining members
      const remaining = await db
        .select()
        .from(media)
        .where(and(eq(media.dupGroup, groupId), isNull(media.deletedAt)));
      if (remaining.length < 2) {
        for (const r of remaining) {
          await db
            .update(media)
            .set({ dupGroup: null, isPrimary: true })
            .where(eq(media.id, r.id));
        }
      } else {
        const primary = choosePrimary(remaining as unknown as DupMember[]);
        for (const r of remaining) {
          await db
            .update(media)
            .set({ isPrimary: r.id === primary?.id })
            .where(eq(media.id, r.id));
        }
      }
    }
  } else {
    // force this media as primary of its group
    if (m.dupGroup) {
      await db
        .update(media)
        .set({ isPrimary: sql`${media.id} = ${mediaId}` })
        .where(eq(media.dupGroup, m.dupGroup));
    } else {
      await db
        .update(media)
        .set({ isPrimary: true })
        .where(eq(media.id, mediaId));
    }
  }

  return NextResponse.json({ ok: true });
}
