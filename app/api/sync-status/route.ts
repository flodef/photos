import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { phonePending } from "@/lib/syncstatus";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new NextResponse("unauthorized", { status: 401 });
  return NextResponse.json({ phonePending: await phonePending() });
}
