"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  IconPhoto,
  IconAlbum,
  IconCopy,
  IconLogout,
} from "@tabler/icons-react";
import { authClient } from "@/lib/auth-client";

export function AppHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const links = [
    { href: "/", label: "Photos", icon: IconPhoto },
    { href: "/albums", label: "Albums", icon: IconAlbum },
    { href: "/doublons", label: "Doublons", icon: IconCopy },
  ];
  return (
    <header className="sticky top-0 z-20 flex items-center gap-1 border-b border-white/10 bg-surface/95 px-3 py-2 backdrop-blur">
      <span className="mr-2 flex items-center gap-1.5 font-semibold">
        <IconPhoto className="text-primary" size={22} /> Photos
      </span>
      {links.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={`flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm transition ${
            pathname === l.href
              ? "bg-surface-3 text-white"
              : "text-gray-400 hover:text-gray-200"
          }`}
        >
          <l.icon size={16} />
          <span className="hidden sm:inline">{l.label}</span>
        </Link>
      ))}
      <button
        className="ml-auto rounded-lg p-1.5 text-gray-400 hover:text-gray-200"
        aria-label="Se déconnecter"
        onClick={async () => {
          await authClient.signOut();
          router.push("/login");
          router.refresh();
        }}
      >
        <IconLogout size={18} />
      </button>
    </header>
  );
}
