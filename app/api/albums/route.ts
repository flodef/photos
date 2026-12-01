import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { albums } from "@/db/schema";
import { desc } from "drizzle-orm";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const rows = await db.select().from(albums).orderBy(desc(albums.updatedAt));
  return NextResponse.json({ albums: rows });
}

export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  const { title } = await req.json();
  if (!title || typeof title !== "string") {
    return new NextResponse("bad title", { status: 400 });
  }
  const rows = await db
    .insert(albums)
    .values({ title: title.trim(), kind: "user" })
    .returning({ id: albums.id });
  return NextResponse.json({ id: rows[0].id });
}
