// keep.js - the published data files are kept in this browser (Cache Storage), so a later visit reads them from the
// phone or computer and not from the network.  Used by both workers.
//
// files.json (always asked for again) gives each file's hash, the first 16 characters of its SHA-256 (see
// tools/make-manifest.ps1).  A copy is stored under the file's address and hash, and only when its bytes have that hash:
// so a changed file is downloaded again, and a half-published or broken one is used once but not kept.  Without a hash
// (a folder of the user's own, the test server) or without room, files are read from the network as before.

// DrawMapPhone2_Names and DrawMapWeb2_Names are on the same site and read the same files, so they share the copies: keep the name the same in both.
const STORE = 'drawmap-phone-names2-data';

/** The whole file as a Response: the copy kept here, or from the network (and then kept). */
export async function keptFetch(desc) {
  const key = desc.hash && globalThis.caches && globalThis.crypto?.subtle ? `${desc.url}?kept=${desc.hash}` : '';
  if (key) {
    try {
      const hit = await (await caches.open(STORE)).match(key);
      if (hit) return hit;
    } catch { /* No storage (for example a private window): read it from the network. */ }
  }
  const r = await fetch(desc.url, { cache: 'no-cache' });     // The browser's own copy is used when it is still current.
  if (!r.ok) throw new Error(`${desc.url} (${r.status})`);
  if (key) keep(key, desc, r.clone());
  return r;
}

/** Keep a copy, in place of an older one of the same file.  Nothing waits for it, and failing does not matter. */
async function keep(key, desc, response) {
  try {
    const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!hash.startsWith(desc.hash)) return;
    const store = await caches.open(STORE);
    // Older copies of this file go, and those kept under the address used before DrawMapWeb2_Names got its name (2026-12-24).
    for (const old of await store.keys()) if ((old.url.startsWith(`${desc.url}?`) && old.url !== key) || old.url.includes("/DrawMapWeb_Names2/")) await store.delete(old);
    await store.put(key, new Response(bytes));
  } catch { /* No room, or no storage. */ }
}

/** The first bytes of a file, when files.json gives them (its head: a Shape file's or a .DBF's header, or all of a tiny file). */
export function headBytes(desc) {
  return desc.head ? Uint8Array.from(atob(desc.head), (c) => c.charCodeAt(0)) : null;
}
