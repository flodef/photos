"use client";
import { MediaTile, GridMedia } from "./mediaGrid";
import { IconPhoto } from "@tabler/icons-react";

export function ShareAlbumClient({
  title,
  token,
  items,
}: {
  title: string;
  token: string;
  items: GridMedia[];
}) {
  return (
    <div className="min-h-dvh">
      <header className="flex items-center gap-2 border-b border-white/10 px-3 py-3">
        <IconPhoto className="text-primary" size={22} />
        <h1 className="text-lg font-semibold">{title}</h1>
        <span className="text-sm text-gray-500">{items.length} élément(s)</span>
      </header>
      <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
        {items.map((it) => (
          <MediaTile
            key={it.id}
            item={it}
            shareToken={token}
            selectable={false}
            selected={false}
            onSelect={() => {}}
            hrefBase={`/s/${token}/media`}
          />
        ))}
      </div>
    </div>
  );
}
