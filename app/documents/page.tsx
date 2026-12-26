import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { DocumentsClient } from "../components/documentsClient";
import { AppHeader } from "../components/appHeader";

export default async function DocumentsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <>
      <AppHeader />
      <DocumentsClient />
    </>
  );
}
