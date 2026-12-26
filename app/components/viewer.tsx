"use client";
import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { invalidateDataCache } from "@/lib/swCache";
import {
  IconX,
  IconChevronLeft,
  IconChevronRight,
  IconInfoCircle,
  IconDownload,
  IconMapPin,
  IconLibraryPlus,
  IconTrash,
  IconCloudCheck,
  IconCloudUpload,
  IconScan,
  IconCopy,
  IconCheck,
  IconArchive,
  IconArchiveRestore,
} from "@tabler/icons-react";
import {
  dayLabel,
  formatDuration,
  formatSize,
  SOURCE_LABELS,
} from "@/lib/format";
import { AlbumPicker } from "./albumPicker";

type MediaInfo = {
  id: string;
  kind: "photo" | "video";
  takenAt: string;
  width: number | null;
  height: number | null;
  size: number;
  durationMs: number | null;
  camera: string | null;
  lat: number | null;
  lon: number | null;
  description: string | null;
  source: string;
  path: string;
  synced?: boolean;
};

export function Viewer({
  id,
  shareToken,
  backHref,
}: {
  id: string;
  shareToken?: string;
  backHref: string;
}) {
  const router = useRouter();
  const [info, setInfo] = useState<{
    media: MediaInfo;
    prevId: string | null;
    nextId: string | null;
    albums: { id: string; title: string }[];
  } | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [ocr, setOcr] = useState<
    | { state: "idle" }
    | { state: "loading" }
    | { state: "done"; text: string }
    | { state: "error"; message: string }
  >({ state: "idle" });
  const [copied, setCopied] = useState(false);
  const [showAlbumPicker, setShowAlbumPicker] = useState(false);
  const touchX = useRef<number | null>(null);
  const ocrId = useRef<string | null>(null);

  const q = shareToken ? `?s=${shareToken}` : "";
  const mediaHref = useCallback(
    (mid: string) =>
      shareToken ? `/s/${shareToken}/media/${mid}` : `/media/${mid}`,
    [shareToken],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInfo(null);
    setOcr({ state: "idle" });
    ocrId.current = null; // invalidate any in-flight OCR from the previous photo
    fetch(`/api/media-info?id=${id}${shareToken ? `&s=${shareToken}` : ""}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setInfo);
  }, [id, shareToken]);

  const nav = useCallback(
    (target: string | null) => {
      if (target) router.push(mediaHref(target));
    },
    [router, mediaHref],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!info) return;
      if (e.key === "ArrowLeft") nav(info.prevId);
      if (e.key === "ArrowRight") nav(info.nextId);
      if (e.key === "Escape") router.push(backHref);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [info, nav, router, backHref]);

  const m = info?.media;

  async function remove() {
    if (
      !confirm(
        "Supprimer définitivement ? Elle sera effacée du PC, du téléphone et de la box (corbeille 7 jours).",
      )
    )
      return;
    await fetch(`/api/media/${id}/delete`, { method: "POST" });
    invalidateDataCache();
    router.push(backHref);
    router.refresh();
  }

  async function runOcr() {
    ocrId.current = id;
    setOcr({ state: "loading" });
    setCopied(false);
    try {
      const res = await fetch(`/api/media/${id}/ocr`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (ocrId.current !== id) return; // user navigated away mid-run
      if (!res.ok) {
        setOcr({
          state: "error",
          message: data?.error ?? `erreur ${res.status}`,
        });
        return;
      }
      setOcr({ state: "done", text: data?.text ?? "" });
    } catch {
      if (ocrId.current === id) setOcr({ state: "error", message: "réseau indisponible" });
    }
  }

  async function moveMedia(direction: "to_documents" | "to_photos") {
    const msg =
      direction === "to_documents"
        ? "Déplacer vers Documents ? Elle quittera la galerie (déplacement effectif dans l'heure)."
        : "Remettre dans la galerie photos ? (déplacement effectif dans l'heure)";
    if (!confirm(msg)) return;
    const res = await fetch(`/api/media/${id}/move`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      alert(data?.error ?? `erreur ${res.status}`);
      return;
    }
    invalidateDataCache();
    router.push(backHref);
    router.refresh();
  }

  async function copyOcr(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // presse-papier indisponible — le texte reste sélectionnable
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col bg-black"
      onTouchStart={(e) => {
        touchX.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        if (touchX.current === null || !info) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        if (Math.abs(dx) > 60) {
          nav(dx > 0 ? info.prevId : info.nextId);
        }
        touchX.current = null;
      }}
    >
      <div className="flex items-center gap-1 p-2 text-white">
        <button
          aria-label="Fermer"
          onClick={() => router.push(backHref)}
          className="rounded-lg p-2 hover:bg-white/10"
        >
          <IconX size={22} />
        </button>
        <div className="ml-auto flex items-center">
          {!shareToken && (
            <>
              <button
                aria-label="Ajouter à un album"
                onClick={() => setShowAlbumPicker(true)}
                className="rounded-lg p-2 hover:bg-white/10"
              >
                <IconLibraryPlus size={22} />
              </button>
              {m?.kind === "photo" && (
                <button
                  aria-label="Extraire le texte (OCR)"
                  title="Extraire le texte (OCR)"
                  onClick={() => {
                    if (ocr.state === "idle") runOcr();
                    else setOcr({ state: "idle" });
                  }}
                  className={`rounded-lg p-2 hover:bg-white/10 ${
                    ocr.state !== "idle" ? "text-primary" : ""
                  }`}
                >
                  <IconScan size={22} />
                </button>
              )}
              {m?.source === "documents" ? (
                <button
                  aria-label="Remettre dans Photos"
                  title="Remettre dans Photos"
                  onClick={() => moveMedia("to_photos")}
                  className="rounded-lg p-2 hover:bg-white/10"
                >
                  <IconArchiveRestore size={22} />
                </button>
              ) : (
                <button
                  aria-label="Déplacer vers Documents"
                  title="Déplacer vers Documents"
                  onClick={() => moveMedia("to_documents")}
                  className="rounded-lg p-2 hover:bg-white/10"
                >
                  <IconArchive size={22} />
                </button>
              )}
              <button
                aria-label="Supprimer"
                onClick={remove}
                className="rounded-lg p-2 text-red-400 hover:bg-white/10"
              >
                <IconTrash size={22} />
              </button>
            </>
          )}
          <a
            aria-label="Télécharger"
            href={`/api/media/${id}/original${q ? q + "&" : "?"}download=1`}
            className="rounded-lg p-2 hover:bg-white/10"
          >
            <IconDownload size={22} />
          </a>
          <button
            aria-label="Informations"
            onClick={() => setShowInfo((v) => !v)}
            className="rounded-lg p-2 hover:bg-white/10"
          >
            <IconInfoCircle size={22} />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {m?.kind === "video" ? (
          <video
            key={id}
            controls
            autoPlay
            className="max-h-full max-w-full"
            src={`/api/media/${id}/original${q}`}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={id}
            src={`/api/media/${id}/lg${q}`}
            alt=""
            className="max-h-full max-w-full object-contain"
          />
        )}
        {info?.prevId && (
          <button
            aria-label="Précédent"
            onClick={() => nav(info.prevId)}
            className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/80"
          >
            <IconChevronLeft size={24} />
          </button>
        )}
        {info?.nextId && (
          <button
            aria-label="Suivant"
            onClick={() => nav(info.nextId)}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/80"
          >
            <IconChevronRight size={24} />
          </button>
        )}
      </div>

      {ocr.state !== "idle" && (
        <div className="absolute inset-x-0 bottom-0 max-h-[50%] overflow-y-auto bg-black/85 p-4 text-sm text-gray-200 backdrop-blur sm:left-auto sm:w-96 sm:rounded-tl-2xl">
          <div className="mb-2 flex items-center gap-2">
            <IconScan size={16} className="text-primary" />
            <span className="font-medium">Texte extrait</span>
            {ocr.state === "done" && ocr.text && (
              <button
                onClick={() => copyOcr(ocr.text)}
                className="ml-auto flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-xs hover:bg-white/20"
              >
                {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                {copied ? "Copié !" : "Copier"}
              </button>
            )}
            <button
              aria-label="Fermer"
              onClick={() => setOcr({ state: "idle" })}
              className={`${ocr.state === "done" && ocr.text ? "" : "ml-auto"} rounded-lg p-1 hover:bg-white/10`}
            >
              <IconX size={16} />
            </button>
          </div>
          {ocr.state === "loading" && (
            <p className="py-3 text-center text-gray-400">
              Analyse en cours (quelques secondes)…
            </p>
          )}
          {ocr.state === "error" && (
            <p className="py-2 text-red-400">Échec de l&apos;extraction : {ocr.message}</p>
          )}
          {ocr.state === "done" &&
            (ocr.text ? (
              <pre className="whitespace-pre-wrap font-sans leading-relaxed">
                {ocr.text}
              </pre>
            ) : (
              <p className="py-2 text-gray-400">
                Aucun texte détecté sur cette photo.
              </p>
            ))}
        </div>
      )}

      {showInfo && m && (
        <div className="absolute inset-x-0 bottom-0 max-h-[60%] overflow-y-auto bg-black/85 p-4 text-sm text-gray-200 backdrop-blur sm:left-auto sm:w-80 sm:rounded-tl-2xl">
          <dl className="space-y-2">
            <div>
              <dt className="text-gray-500">Date</dt>
              <dd>{dayLabel(new Date(m.takenAt))}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Source</dt>
              <dd>{SOURCE_LABELS[m.source] ?? m.source}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Sauvegarde</dt>
              <dd className="flex items-center gap-1">
                {m.synced ? (
                  <>
                    <IconCloudCheck size={16} className="text-green-400" />
                    Sauvegardée sur la box
                  </>
                ) : (
                  <>
                    <IconCloudUpload size={16} className="text-amber-400" />
                    Pas encore sur la box (synchro en cours)
                  </>
                )}
              </dd>
            </div>
            {m.width && m.height && (
              <div>
                <dt className="text-gray-500">Dimensions</dt>
                <dd>
                  {m.width} × {m.height}
                </dd>
              </div>
            )}
            <div>
              <dt className="text-gray-500">Taille</dt>
              <dd>{formatSize(m.size)}</dd>
            </div>
            {m.durationMs != null && (
              <div>
                <dt className="text-gray-500">Durée</dt>
                <dd>{formatDuration(m.durationMs)}</dd>
              </div>
            )}
            {m.camera && (
              <div>
                <dt className="text-gray-500">Appareil</dt>
                <dd>{m.camera}</dd>
              </div>
            )}
            {m.lat != null && m.lon != null && (
              <div>
                <dt className="text-gray-500">Position</dt>
                <dd>
                  <a
                    className="flex items-center gap-1 text-primary underline"
                    href={`https://www.openstreetmap.org/?mlat=${m.lat}&mlon=${m.lon}#map=15/${m.lat}/${m.lon}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <IconMapPin size={14} /> Voir sur OpenStreetMap
                  </a>
                </dd>
              </div>
            )}
            {m.description && (
              <div>
                <dt className="text-gray-500">Description</dt>
                <dd>{m.description}</dd>
              </div>
            )}
            {info!.albums.length > 0 && (
              <div>
                <dt className="text-gray-500">Albums</dt>
                <dd>{info!.albums.map((a) => a.title).join(", ")}</dd>
              </div>
            )}
            <div>
              <dt className="text-gray-500">Fichier</dt>
              <dd className="break-all text-xs">{m.path}</dd>
            </div>
          </dl>
        </div>
      )}

      {showAlbumPicker && (
        <AlbumPicker
          mediaIds={[id]}
          onDone={() => setShowAlbumPicker(false)}
          onClose={() => setShowAlbumPicker(false)}
        />
      )}
    </div>
  );
}
