import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { AppHeader } from "@/app/components/appHeader";
import { DoublonsClient } from "@/app/components/doublonsClient";

export default async function DoublonsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <>
      <AppHeader />
      <DoublonsClient />
    </>
  );
}
