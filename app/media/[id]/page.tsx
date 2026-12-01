import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { Viewer } from "@/app/components/viewer";

export default async function MediaPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { id } = await params;
  return <Viewer id={id} backHref="/" />;
}
