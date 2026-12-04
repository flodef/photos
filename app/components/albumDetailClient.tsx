"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { MediaTile, useSelection, GridMedia } from "./mediaGrid";
import { Button } from "./button";
import { Input } from "./input";
import {
  IconShare,
  IconTrash,
  IconCheck,
  IconCopy,
  IconArrowLeft,
} from "@tabler/icons-react";
import Link from "next/link";

type Album = {
  id: string;
  title: string;
  kind: "takeout" | "user";
  coverMediaId: string | null;
};

type ShareRow = { token: string; createdAt: string };

export function AlbumDetailClient({
  album,
  items,
}: {
  album: Album;
  items: GridMedia[];
}) {
  const router = useRouter();
  const [title, setTitle] = useState(album.title);
  const [editing, setEditing] = useState(false);
  const { selected, toggle, clear, count } = useSelection();
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [showShare, setShowShare] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  async function rename() {
    await fetch(`/api/albums/${album.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    setEditing(false);
    router.refresh();
  }

  async function removeAlbum() {
    if (!confirm("Supprimer cet album ? Les photos ne seront pas supprimées."))
      return;
    await fetch(`/api/albums/${album.id}`, { method: "DELETE" });
    router.push("/albums");
    router.refresh();
  }

  async function removeSelected() {
    await fetch(`/api/albums/${album.id}/media`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaIds: [...selected] }),
    });
    clear();
    router.refresh();
  }

  async function setCover(mediaId: string) {
    await fetch(`/api/albums/${album.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coverMediaId: mediaId }),
    });
    clear();
    router.refresh();
  }

  async function loadShares() {
    const res = await fetch(`/api/albums/${album.id}/share`);
    const data = await res.json();
    setShares(data.shares ?? []);
  }

  async function createShare() {
    const res = await fetch(`/api/albums/${album.id}/share`, {
      method: "POST",
    });
    await res.json();
    await loadShares();
  }

  async function revoke(token: string) {
    await fetch(`/api/albums/${album.id}/share`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    await loadShares();
  }

  function shareUrl(token: string) {
    return `${window.location.origin}/s/${token}`;
  }

  return (
    <div className="p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Link
          href="/albums"
          aria-label="Retour aux albums"
          className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm text-gray-400 transition hover:text-gray-200"
        >
          <IconArrowLeft size={18} />
          <span className="hidden sm:inline">Albums</span>
        </Link>
        {editing ? (
          <>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="max-w-xs"
            />
            <Button onClick={rename}>Renommer</Button>
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Annuler
            </Button>
          </>
        ) : (
          <>
            <h1 className="text-xl font-semibold">{title}</h1>
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Renommer
            </Button>
          </>
        )}
        <div className="ml-auto flex gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setShowShare((v) => !v);
              if (!showShare) loadShares();
            }}
          >
            <IconShare size={16} /> Partager
          </Button>
          <Button variant="danger" onClick={removeAlbum}>
            <IconTrash size={16} /> Supprimer
          </Button>
        </div>
      </div>

      {showShare && (
        <div className="mb-4 rounded-xl bg-surface-2 p-3">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Liens de partage</h2>
            <Button variant="secondary" onClick={createShare}>
              Créer un lien
            </Button>
          </div>
          {shares.length === 0 && (
            <p className="text-sm text-gray-500">Aucun lien actif</p>
          )}
          {shares.map((s) => (
            <div key={s.token} className="mb-1 flex items-center gap-2 text-sm">
              <code className="min-w-0 flex-1 truncate rounded bg-surface-3 px-2 py-1 text-xs">
                {typeof window !== "undefined"
                  ? shareUrl(s.token)
                  : `/s/${s.token}`}
              </code>
              <button
                aria-label="Copier"
                className="rounded-lg p-1.5 hover:bg-surface-3"
                onClick={() => {
                  navigator.clipboard.writeText(shareUrl(s.token));
                  setCopied(s.token);
                  setTimeout(() => setCopied(null), 1500);
                }}
              >
                {copied === s.token ? (
                  <IconCheck size={16} className="text-green-400" />
                ) : (
                  <IconCopy size={16} />
                )}
              </button>
              <Button variant="danger" onClick={() => revoke(s.token)}>
                Révoquer
              </Button>
            </div>
          ))}
        </div>
      )}

      {count > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 p-2">
          <span className="text-sm text-gray-400">{count} sélectionnée(s)</span>
          {count === 1 && (
            <Button
              variant="secondary"
              onClick={() => setCover([...selected][0])}
            >
              Définir comme couverture
            </Button>
          )}
          <Button variant="secondary" onClick={removeSelected}>
            Retirer de l&apos;album
          </Button>
          <Button variant="secondary" onClick={clear}>
            Annuler
          </Button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
        {items.map((it) => (
          <MediaTile
            key={it.id}
            item={it}
            selectable={true}
            selected={selected.has(it.id)}
            onSelect={toggle}
            hrefBase="/media"
          />
        ))}
      </div>
      {items.length === 0 && (
        <p className="py-10 text-center text-gray-500">Album vide</p>
      )}
    </div>
  );
}
