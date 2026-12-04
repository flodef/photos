"use client";
import { useEffect, useState } from "react";
import { Button } from "./button";
import { Input } from "./input";
import { IconX } from "@tabler/icons-react";

type Album = { id: string; title: string };

export function AlbumPicker({
  mediaIds,
  onDone,
  onClose,
}: {
  mediaIds: string[];
  onDone: () => void;
  onClose: () => void;
}) {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/albums")
      .then((r) => r.json())
      .then((d) =>
        setAlbums(
          d.albums?.filter(
            (a: Album & { kind: string }) => a.kind === "user",
          ) ?? [],
        ),
      );
  }, []);

  async function addTo(albumId: string) {
    setBusy(true);
    await fetch(`/api/albums/${albumId}/media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaIds }),
    });
    setBusy(false);
    onDone();
  }

  async function createAndAdd() {
    if (!newTitle.trim()) return;
    setBusy(true);
    const res = await fetch("/api/albums", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: newTitle.trim() }),
    });
    const data = await res.json();
    await fetch(`/api/albums/${data.id}/media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaIds }),
    });
    setBusy(false);
    onDone();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-surface-2 p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-semibold">Ajouter à un album</h3>
          <button onClick={onClose} aria-label="Fermer">
            <IconX size={20} />
          </button>
        </div>
        <div className="mb-3 flex gap-2">
          <Input
            placeholder="Nouvel album…"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <Button
            onClick={createAndAdd}
            loading={busy}
            disabled={!newTitle.trim()}
          >
            Créer
          </Button>
        </div>
        <div className="max-h-60 space-y-1 overflow-y-auto">
          {albums.map((a) => (
            <button
              key={a.id}
              disabled={busy}
              onClick={() => addTo(a.id)}
              className="w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-surface-3"
            >
              {a.title}
            </button>
          ))}
          {albums.length === 0 && (
            <p className="py-2 text-sm text-gray-500">
              Aucun album pour l&apos;instant
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
