"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { formatSize, formatDuration, SOURCE_LABELS } from "@/lib/format";
import { invalidateDataCache } from "@/lib/swCache";
import {
  IconPlayerPlayFilled,
  IconStar,
  IconEdit,
  IconTrash,
} from "@tabler/icons-react";

type Member = {
  id: string;
  path: string;
  source: string;
  kind: "photo" | "video";
  width: number | null;
  height: number | null;
  size: number;
  takenAt: string;
  isEdited: boolean;
  isPrimary: boolean;
  durationMs?: number | null;
};

type Group = { groupId: string; primaryId: string; members: Member[] };

function dropMember(groups: Group[], mediaId: string): Group[] {
  return groups
    .map((g) => ({
      ...g,
      members: g.members.filter((m) => m.id !== mediaId),
    }))
    .filter((g) => g.members.length > 1);
}

export function DoublonsClient() {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (cur: string | null) => {
      if (loading) return;
      setLoading(true);
      const res = await fetch(`/api/dupes${cur ? `?cursor=${cur}` : ""}`);
      const data = await res.json();
      const batch: Group[] = data.groups ?? [];
      setGroups((prev) => {
        const seen = new Set((prev ?? []).map((g) => g.groupId));
        return [...(prev ?? []), ...batch.filter((g) => !seen.has(g.groupId))];
      });
      if (data.total !== undefined) setTotal(data.total);
      setCursor(data.nextCursor);
      setLoading(false);
    },
    [loading],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && cursor && !loading) load(cursor);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [cursor, loading, load]);

  async function remove(mediaId: string) {
    if (
      !confirm(
        "Supprimer définitivement cette photo ? Elle sera effacée du PC, du téléphone et de la box (corbeille 7 jours).",
      )
    )
      return;
    setBusy(mediaId + "delete");
    await fetch(`/api/media/${mediaId}/delete`, { method: "POST" });
    invalidateDataCache();
    setGroups((prev) => (prev ? dropMember(prev, mediaId) : prev));
    setBusy(null);
  }

  async function act(mediaId: string, decision: "primary" | "not_duplicate") {
    setBusy(mediaId + decision);
    await fetch("/api/dupes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaId, decision }),
    });
    invalidateDataCache();
    if (decision === "not_duplicate") {
      setGroups((prev) => (prev ? dropMember(prev, mediaId) : prev));
    } else {
      setGroups((prev) =>
        prev
          ? prev.map((g) => ({
              ...g,
              members: g.members.map((m) => ({
                ...m,
                isPrimary: m.id === mediaId ? true : g.members.some((x) => x.id === mediaId) ? false : m.isPrimary,
              })),
            }))
          : prev,
      );
    }
    setBusy(null);
  }

  if (groups === null) {
    return (
      <div className="flex justify-center py-10">
        <span className="size-6 animate-spin rounded-full border-2 border-white/20 border-t-primary" />
      </div>
    );
  }

  return (
    <div className="p-3">
      <h1 className="mb-3 text-xl font-semibold">
        Doublons{total !== null ? ` (${total} groupes)` : ""}
      </h1>
      {groups.length === 0 && (
        <p className="py-10 text-center text-gray-500">Aucun doublon détecté</p>
      )}
      <div className="space-y-6">
        {groups.map((g) => (
          <div key={g.groupId} className="rounded-xl bg-surface-2 p-3">
            <div className="flex flex-wrap gap-3">
              {g.members.map((m) => (
                <div
                  key={m.id}
                  className={`w-40 rounded-xl border p-2 ${
                    m.isPrimary ? "border-primary" : "border-white/10"
                  }`}
                >
                  <div className="relative aspect-square overflow-hidden rounded-lg bg-surface-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/media/${m.id}/sm`}
                      alt=""
                      loading="lazy"
                      className="size-full object-cover"
                    />
                    {m.kind === "video" && (
                      <div className="absolute bottom-1 left-1 flex items-center gap-1 rounded-md bg-black/60 px-1 py-0.5 text-xs text-white">
                        <IconPlayerPlayFilled size={10} />
                        {formatDuration(m.durationMs ?? null)}
                      </div>
                    )}
                    {m.isPrimary && (
                      <span className="absolute right-1 top-1 rounded-md bg-primary px-1.5 py-0.5 text-xs text-white">
                        <IconStar size={12} className="inline" /> principale
                      </span>
                    )}
                  </div>
                  <div className="mt-1 space-y-0.5 text-xs text-gray-400">
                    <p>{SOURCE_LABELS[m.source] ?? m.source}</p>
                    <p>
                      {m.width && m.height ? `${m.width}×${m.height}` : "?"} —{" "}
                      {formatSize(m.size)}
                    </p>
                    <p>{new Date(m.takenAt).toLocaleDateString("fr-FR")}</p>
                    {m.isEdited && (
                      <p className="flex items-center gap-1 text-amber-400">
                        <IconEdit size={12} /> modifiée
                      </p>
                    )}
                  </div>
                  <div className="mt-2 flex flex-col gap-1">
                    {!m.isPrimary && (
                      <Button
                        variant="secondary"
                        loading={busy === m.id + "primary"}
                        onClick={() => act(m.id, "primary")}
                        className="!px-2 !py-1 text-xs"
                      >
                        Garder celle-ci
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      loading={busy === m.id + "not_duplicate"}
                      onClick={() => act(m.id, "not_duplicate")}
                      className="!px-2 !py-1 text-xs"
                    >
                      Pas un doublon
                    </Button>
                    <Button
                      variant="danger"
                      loading={busy === m.id + "delete"}
                      onClick={() => remove(m.id)}
                      className="!px-2 !py-1 text-xs"
                    >
                      <IconTrash size={12} /> Supprimer
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div ref={sentinel} className="h-4" />
      {loading && (
        <div className="flex justify-center py-6">
          <span className="size-6 animate-spin rounded-full border-2 border-white/20 border-t-primary" />
        </div>
      )}
      {!cursor && groups.length > 0 && !loading && (
        <p className="py-6 text-center text-sm text-gray-500">
          Tous les doublons sont chargés
        </p>
      )}
    </div>
  );
}
