import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { albumMedia } from "@/db/schema";
import { eq, and, inArray } from "drizzle-orm";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const { mediaIds } = await req.json();
  const uuidRe =
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  if (
    !Array.isArray(mediaIds) ||
    mediaIds.length > 1000 ||
    mediaIds.some((x) => typeof x !== "string" || !uuidRe.test(x))
  )
    return new NextResponse("bad body", { status: 400 });
  if (mediaIds.length > 0) {
    await db
      .insert(albumMedia)
      .values(mediaIds.map((mediaId: string) => ({ albumId: id, mediaId })))
      .onConflictDoNothing();
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const { mediaIds } = await req.json();
  const uuidRe =
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  if (
    !Array.isArray(mediaIds) ||
    mediaIds.length > 1000 ||
    mediaIds.some((x) => typeof x !== "string" || !uuidRe.test(x))
  )
    return new NextResponse("bad body", { status: 400 });
  await db
    .delete(albumMedia)
    .where(
      and(eq(albumMedia.albumId, id), inArray(albumMedia.mediaId, mediaIds)),
    );
  return NextResponse.json({ ok: true });
}
