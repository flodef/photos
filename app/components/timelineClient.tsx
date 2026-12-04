"use client";
import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { MediaTile, useSelection, GridMedia } from "./mediaGrid";
import { monthLabel, dayLabel } from "@/lib/format";
import { AlbumPicker } from "./albumPicker";
import { Button } from "./button";

const SOURCES = [
  { key: "", label: "Tout" },
  { key: "phone", label: "Appareil" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "telegram", label: "Telegram" },
  { key: "takeout", label: "Archives" },
];

type Item = GridMedia & { takenAt: string };

export function TimelineClient() {
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const { selected, toggle, clear, count } = useSelection();
  const [showAlbumPicker, setShowAlbumPicker] = useState(false);
  const router = useRouter();

  const load = useCallback(
    async (reset: boolean, cur: string | null, src: string) => {
      if (loading) return;
      setLoading(true);
      const params = new URLSearchParams({ limit: "200" });
      if (cur && !reset) params.set("cursor", cur);
      if (src) params.set("source", src);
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
    setItems([]);
    setCursor(null);
    setDone(false);
    clear();
    load(true, null, source);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !done && !loading && cursor) {
        load(false, cursor, source);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [cursor, done, loading, load, source]);

  // group by month then day
  type DayGroup = { key: string; label: string; items: Item[] };
  type MonthGroup = { key: string; label: string; days: DayGroup[] };
  const months: MonthGroup[] = [];
  for (const it of items) {
    const d = new Date(it.takenAt);
    const mk = `${d.getFullYear()}-${d.getMonth()}`;
    const dk = `${mk}-${d.getDate()}`;
    let mo = months.find((m) => m.key === mk);
    if (!mo) {
      mo = { key: mk, label: monthLabel(d), days: [] };
      months.push(mo);
    }
    let dg = mo.days.find((x) => x.key === dk);
    if (!dg) {
      dg = { key: dk, label: dayLabel(d), items: [] };
      mo.days.push(dg);
    }
    dg.items.push(it);
  }

  return (
    <div>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-surface/95 px-3 py-2 backdrop-blur">
        {SOURCES.map((s) => (
          <button
            key={s.key}
            onClick={() => setSource(s.key)}
            className={`rounded-full px-3 py-1.5 text-sm transition ${
              source === s.key
                ? "bg-primary text-white"
                : "bg-surface-3 text-gray-300 hover:bg-surface-3/70"
            }`}
          >
            {s.label}
          </button>
        ))}
        {count > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm text-gray-400">
              {count} sélectionnée(s)
            </span>
            <Button
              variant="secondary"
              onClick={() => setShowAlbumPicker(true)}
            >
              Ajouter à un album
            </Button>
            <Button variant="secondary" onClick={clear}>
              Annuler
            </Button>
          </div>
        )}
      </div>

      {months.map((mo) => (
        <section key={mo.key}>
          <h2 className="px-3 pt-4 pb-1 text-lg font-semibold">{mo.label}</h2>
          {mo.days.map((dg) => (
            <div key={dg.key}>
              <h3 className="px-3 py-1 text-sm text-gray-400">{dg.label}</h3>
              <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
                {dg.items.map((it) => (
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
            </div>
          ))}
        </section>
      ))}

      <div ref={sentinel} className="h-8" />
      {loading && (
        <div className="flex justify-center py-6">
          <span className="size-6 animate-spin rounded-full border-2 border-white/20 border-t-primary" />
        </div>
      )}
      {done && items.length === 0 && (
        <p className="px-3 py-10 text-center text-gray-500">
          Aucune photo pour le moment — l&apos;indexeur est peut-être encore en
          train de tourner.
        </p>
      )}

      {showAlbumPicker && (
        <AlbumPicker
          mediaIds={[...selected]}
          onDone={() => {
            setShowAlbumPicker(false);
            clear();
            router.refresh();
          }}
          onClose={() => setShowAlbumPicker(false)}
        />
      )}
    </div>
  );
}
