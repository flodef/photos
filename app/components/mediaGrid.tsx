"use client";
import { useState, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  IconPlayerPlayFilled,
  IconCheck,
  IconCloudUpload,
} from "@tabler/icons-react";
import { formatDuration } from "@/lib/format";

export type GridMedia = {
  id: string;
  kind: "photo" | "video";
  takenAt: string;
  durationMs: number | null;
  source?: string;
  synced?: boolean;
};

export function MediaTile({
  item,
  shareToken,
  selectable,
  selected,
  onSelect,
  hrefBase,
}: {
  item: GridMedia;
  shareToken?: string;
  selectable: boolean;
  selected: boolean;
  onSelect: (id: string, additive: boolean) => void;
  hrefBase: string;
}) {
  const router = useRouter();
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  const q = shareToken ? `?s=${shareToken}` : "";

  function handleClick() {
    if (longPressed.current) {
      longPressed.current = false;
      return;
    }
    if (selected) {
      onSelect(item.id, true);
    } else {
      router.push(`${hrefBase}/${item.id}${q}`);
    }
  }

  const startPress = useCallback(() => {
    longPressed.current = false;
    pressTimer.current = setTimeout(() => {
      longPressed.current = true;
      onSelect(item.id, true);
    }, 450);
  }, [item.id, onSelect]);
  const endPress = useCallback(() => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
  }, []);

  return (
    <div
      className="group relative aspect-square cursor-pointer overflow-hidden bg-surface-3"
      onClick={handleClick}
      onTouchStart={startPress}
      onTouchEnd={endPress}
      onMouseDown={startPress}
      onMouseUp={endPress}
      onMouseLeave={endPress}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/media/${item.id}/sm${q}`}
        alt=""
        loading="lazy"
        className="size-full object-cover"
        draggable={false}
      />
      {item.synced === false && (
        <div
          title="Pas encore sauvegardée sur la box"
          className="absolute left-1 top-1 rounded-md bg-black/60 p-1 text-amber-400"
        >
          <IconCloudUpload size={14} />
        </div>
      )}
      {item.kind === "video" && (
        <div className="absolute bottom-1 left-1 flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-xs text-white">
          <IconPlayerPlayFilled size={12} />
          {formatDuration(item.durationMs)}
        </div>
      )}
      <button
        type="button"
        hidden={!selectable}
        aria-label="Sélectionner"
        onClick={(e) => {
          e.stopPropagation();
          onSelect(item.id, true);
        }}
        className={`absolute right-1 top-1 flex size-6 items-center justify-center rounded-full border transition
          ${selected ? "border-primary bg-primary text-white" : "border-white/70 bg-black/40 text-transparent opacity-0 group-hover:opacity-100"}
          ${selected ? "!opacity-100" : ""}`}
      >
        <IconCheck size={14} />
      </button>
      {selected && <div className="absolute inset-0 bg-primary/25" />}
    </div>
  );
}

export function useSelection() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = useCallback((id: string, additive: boolean) => {
    setSelected((prev) => {
      const next = additive ? new Set(prev) : new Set<string>();
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const clear = useCallback(() => setSelected(new Set()), []);
  return { selected, toggle, clear, count: selected.size };
}
