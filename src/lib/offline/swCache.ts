/**
 * Service-worker cache hygiene.
 *
 * Offline data (products, customers, queued sales) lives in IndexedDB, not here. The SW caches
 * only page shells (see next.config.js `pages` cache) so a page can open with no network.
 * Those shells are rendered for the signed-in user, so they must not outlive the session on a
 * shared counter terminal.
 */

/** Runtime caches that hold per-user HTML. Precached build assets are left alone. */
const SESSION_CACHES = ['pages', 'start-url']

/** Caches written by the old catch-all config (every URL incl. /api for 24h). Never written again. */
const LEGACY_CACHES = ['offlineCache', 'apiCache']

async function deleteCaches(names: string[]): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return
  try {
    await Promise.all(names.map((name) => caches.delete(name)))
  } catch {
    // Cache Storage can be unavailable (private mode, storage pressure). Nothing to clean then.
  }
}

/** Call on logout and whenever the session is found to be gone. */
export function clearSessionCaches(): Promise<void> {
  return deleteCaches([...SESSION_CACHES, ...LEGACY_CACHES])
}

/** One-shot cleanup of caches left by older builds on already-installed devices. */
export function purgeLegacyCaches(): Promise<void> {
  return deleteCaches(LEGACY_CACHES)
}
