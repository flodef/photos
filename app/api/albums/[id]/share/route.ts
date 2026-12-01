import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { shares } from "@/db/schema";
import { eq, and, isNull } from "drizzle-orm";
import { randomBytes } from "crypto";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const rows = await db
    .select()
    .from(shares)
    .where(and(eq(shares.albumId, id), isNull(shares.revokedAt)));
  return NextResponse.json({ shares: rows });
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const token = randomBytes(24).toString("base64url");
  const rows = await db
    .insert(shares)
    .values({ albumId: id, token })
    .returning({ token: shares.token });
  return NextResponse.json({ token: rows[0].token });
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const body = await req.json();
  if (!body.token) return new NextResponse("bad body", { status: 400 });
  await db
    .update(shares)
    .set({ revokedAt: new Date() })
    .where(eq(shares.token, body.token));
  return NextResponse.json({ ok: true });
}
