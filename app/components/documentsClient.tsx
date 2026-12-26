"use client";
import { useEffect, useState, useCallback, useRef } from "react";
import { MediaTile, useSelection, GridMedia } from "./mediaGrid";
import { IconFileText } from "@tabler/icons-react";

type Item = GridMedia & { takenAt: string };

// Documents (scans déplacés hors de la galerie) — grille plate triée par date,
// sans le regroupement par mois/jour de la chronologie : peu de fichiers,
// usage "retrouver un papier", pas navigation nostalgique.
export function DocumentsClient() {
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const { selected, toggle, clear } = useSelection();

  const load = useCallback(
    async (reset: boolean, cur: string | null) => {
      if (loading) return;
      setLoading(true);
      const params = new URLSearchParams({ limit: "200", source: "documents" });
      if (cur && !reset) params.set("cursor", cur);
      const res = await fetch(`/api/timeline?${params}`);
      if (!res.ok) {
        setLoading(false);
        return;
      }
      const data = await res.json();
      setItems((prev) => (reset ? data.items : [...prev, ...data.items]));
      setCursor(data.nextCursor);
      setDone(!data.nextCursor);
      setLoading(false);
    },
    [loading],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load(true, null);
    return clear;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !done && !loading && cursor) {
        load(false, cursor);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [cursor, done, loading, load]);

  return (
    <div className="p-3">
      <div className="mb-3 flex items-center gap-2">
        <IconFileText size={20} className="text-primary" />
        <h1 className="text-lg font-semibold">Documents</h1>
        <span className="text-sm text-gray-500">
          {items.length > 0 ? `${items.length}${done ? "" : "+"} document(s)` : ""}
        </span>
      </div>
      {items.length === 0 && !loading && done && (
        <p className="mt-8 text-center text-gray-500">
          Aucun document pour le moment. Les photos de papiers détectées sur le
          téléphone sont rangées ici automatiquement.
        </p>
      )}
      <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
        {items.map((it) => (
          <MediaTile
            key={it.id}
            item={it}
            selectable={selected.size > 0}
            selected={selected.has(it.id)}
            onSelect={toggle}
            hrefBase="/media"
          />
        ))}
      </div>
      <div ref={sentinel} className="h-8" />
      {loading && (
        <p className="py-4 text-center text-sm text-gray-500">Chargement…</p>
      )}
    </div>
  );
}
