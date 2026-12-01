import { notFound } from "next/navigation";
import { db } from "@/db";
import { shares } from "@/db/schema";
import { eq, and, isNull } from "drizzle-orm";
import { Viewer } from "@/app/components/viewer";

export default async function ShareMediaPage({
  params,
}: {
  params: Promise<{ token: string; id: string }>;
}) {
  const { token, id } = await params;
  const rows = await db
    .select({ id: shares.id })
    .from(shares)
    .where(and(eq(shares.token, token), isNull(shares.revokedAt)))
    .limit(1);
  if (rows.length === 0) notFound();
  return <Viewer id={id} shareToken={token} backHref={`/s/${token}`} />;
}
