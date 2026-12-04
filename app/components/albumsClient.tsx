"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "./button";
import { Input } from "./input";
import { IconPhoto } from "@tabler/icons-react";

type Album = {
  id: string;
  title: string;
  kind: "takeout" | "user";
  coverMediaId: string | null;
};

export function AlbumsClient({ initialAlbums }: { initialAlbums: Album[] }) {
  const [albums, setAlbums] = useState(initialAlbums);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  async function create() {
    if (!title.trim()) return;
    setBusy(true);
    const res = await fetch("/api/albums", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    const data = await res.json();
    setAlbums((prev) => [
      { id: data.id, title: title.trim(), kind: "user", coverMediaId: null },
      ...prev,
    ]);
    setTitle("");
    setBusy(false);
  }

  return (
    <div className="p-3">
      <div className="mb-4 flex gap-2">
        <Input
          placeholder="Nouvel album…"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        <Button onClick={create} loading={busy} disabled={!title.trim()}>
          Créer
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
        {albums.map((a) => (
          <Link key={a.id} href={`/albums/${a.id}`} className="group">
            <div className="relative aspect-square overflow-hidden rounded-xl bg-surface-3">
              {a.coverMediaId ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/media/${a.coverMediaId}/sm`}
                  alt=""
                  loading="lazy"
                  className="size-full object-cover transition group-hover:scale-105"
                />
              ) : (
                <div className="flex size-full items-center justify-center text-gray-600">
                  <IconPhoto size={32} />
                </div>
              )}
              {a.kind === "takeout" && (
                <span className="absolute left-1 top-1 rounded-md bg-black/60 px-1.5 py-0.5 text-xs text-gray-300">
                  Archives
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-sm">{a.title}</p>
          </Link>
        ))}
      </div>
      {albums.length === 0 && (
        <p className="py-10 text-center text-gray-500">Aucun album</p>
      )}
    </div>
  );
}
