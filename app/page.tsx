import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";
import { TimelineClient } from "./components/timelineClient";
import { AppHeader } from "./components/appHeader";

export default async function HomePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <>
      <AppHeader />
      <TimelineClient />
    </>
  );
}
