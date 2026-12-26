import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { media } from "@/db/schema";
import { eq } from "drizzle-orm";
import { webdavGet } from "@/lib/webdav";
import { getOcr, toText } from "@/lib/ocr";

export const runtime = "nodejs";
export const maxDuration = 60;

type Params = { params: Promise<{ id: string }> };

// OCR is owner-only: it extracts potentially sensitive document text and
// costs real compute. Never exposed on public shares.
async function owner(req: NextRequest): Promise<boolean> {
  const session = await auth.api.getSession({ headers: req.headers });
  return !!session;
}

export async function GET(req: NextRequest, { params }: Params) {
  if (!(await owner(req))) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const rows = await db
    .select({ ocrText: media.ocrText })
    .from(media)
    .where(eq(media.id, id))
    .limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  return NextResponse.json({ text: rows[0].ocrText ?? null });
}

export async function POST(req: NextRequest, { params }: Params) {
  if (!(await owner(req))) return new NextResponse("unauthorized", { status: 401 });
  const { id } = await params;
  const rows = await db.select().from(media).where(eq(media.id, id)).limit(1);
  if (rows.length === 0) return new NextResponse("not found", { status: 404 });
  const m = rows[0];
  if (m.deletedAt) return new NextResponse("gone", { status: 410 });
  if (m.kind !== "photo") {
    return NextResponse.json({ text: null, error: "photos uniquement" }, { status: 400 });
  }

  // cached: OCR never re-runs unless explicitly forced — note the null check:
  // an empty string IS a valid cached result (no text on the photo) and must
  // not trigger a re-run on every click
  const force = req.nextUrl.searchParams.get("refresh") === "1";
  if (m.ocrText !== null && !force) {
    return NextResponse.json({ text: m.ocrText, cached: true });
  }

  if (!m.hasThumbs) {
    return NextResponse.json({ text: null, error: "miniature indisponible" }, { status: 409 });
  }

  // OCR the large thumb (1600px): same text quality as the original in
  // local tests, smaller download, often already CDN-cached.
  const upstream = await webdavGet(`.thumbs/lg/${id}.webp`, null);
  if (!upstream.ok || !upstream.body) {
    return new NextResponse("upstream error", { status: 502 });
  }
  const buf = Buffer.from(await upstream.arrayBuffer());

  const ocr = await getOcr();
  const result = await ocr.recognize(buf);
  const text = toText(result);

  await db.update(media).set({ ocrText: text }).where(eq(media.id, id));
  return NextResponse.json({ text, cached: false });
}
