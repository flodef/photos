// Clears the service worker's data cache after mutations (delete, dup decisions),
// so stale entries (e.g. a deleted photo) are not served on the next visit.
export async function invalidateDataCache() {
  if (typeof caches !== "undefined") {
    try {
      await caches.delete("data-v1");
    } catch {
      // ignore
    }
  }
}
