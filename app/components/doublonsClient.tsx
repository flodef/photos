"use client";
import { useEffect, useState } from "react";
import { Button } from "./button";
import { formatSize, formatDuration, SOURCE_LABELS } from "@/lib/format";
import { IconPlayerPlayFilled, IconStar, IconEdit } from "@tabler/icons-react";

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

export function DoublonsClient() {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/dupes");
    const data = await res.json();
    setGroups(data.groups ?? []);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, []);

  async function act(mediaId: string, decision: "primary" | "not_duplicate") {
    setBusy(mediaId + decision);
    await fetch("/api/dupes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaId, decision }),
    });
    await load();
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
        Doublons ({groups.length} groupes)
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
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
