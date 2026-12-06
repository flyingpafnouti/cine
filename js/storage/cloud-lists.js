const URL = "https://gnayyrrvlpgkdfifauuw.supabase.co";
const KEY = "sb_publishable_uXo-gjO6Kg46xS1n6goJqg_4prRY5KX";
const SESSION_KEY = "cine-scope-supabase-session-v1";
const PENDING_KEY = "cine-scope-supabase-pending-v1";
// Refresh a few minutes before the access token expires, so a slow network
// never leaves a request holding an expired token.
const REFRESH_MARGIN_MS = 5 * 60_000;
const REFRESH_LOCK = "cine-scope-supabase-refresh";

const authListeners = new Set();
let refreshFailed = false;
let refreshing = null;

function readSession() {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    return session?.access_token && session?.user?.id ? session : null;
  } catch {
    return null;
  }
}

function storeSession(session) {
  if (session) {
    if (!session.expires_at && session.expires_in) session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } else {
    localStorage.removeItem(SESSION_KEY);
  }
  refreshFailed = false;
  notifyAuth();
}

function setRefreshFailed(value) {
  if (refreshFailed === value) return;
  refreshFailed = value;
  notifyAuth();
}

// "connected": valid session; "offline": session kept but the server could not be
// reached; "signed-out": no session on this device.
export function authStatus() {
  if (!readSession()) return "signed-out";
  return refreshFailed ? "offline" : "connected";
}

export function onAuthChange(listener) {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

function notifyAuth() {
  const status = authStatus();
  const user = currentUser();
  authListeners.forEach((listener) => listener(status, user));
}

// Another tab signed in, refreshed the token or signed out.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === SESSION_KEY || event.key === null) {
      refreshFailed = false;
      notifyAuth();
    }
  });
}

export async function api(path, { method = "GET", body, token, prefer } = {}) {
  const headers = { apikey: KEY };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(URL + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = Error(data?.msg || data?.message || data?.error_description || `Erreur Supabase (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function expiresSoon(session) {
  return !session.expires_at || session.expires_at * 1000 < Date.now() + REFRESH_MARGIN_MS;
}

// Only a refusal from the auth server (revoked or unknown refresh token) ends the
// session. Network errors, timeouts and server errors keep it for the next attempt.
function isRejection(error) {
  return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

async function refreshSession() {
  // Re-read inside the lock: another tab may have refreshed the token meanwhile.
  const session = readSession();
  if (!session) return null;
  if (!expiresSoon(session)) {
    setRefreshFailed(false);
    return session;
  }
  try {
    const fresh = await api("/auth/v1/token?grant_type=refresh_token", {
      method: "POST", body: { refresh_token: session.refresh_token },
    });
    storeSession(fresh);
    return readSession();
  } catch (error) {
    const latest = readSession();
    if (latest && latest.refresh_token !== session.refresh_token) return latest;
    if (isRejection(error)) {
      storeSession(null);
      return null;
    }
    setRefreshFailed(true);
    // The access token may still be valid for a few minutes.
    return session.expires_at * 1000 > Date.now() + 10_000 ? session : null;
  }
}

// One refresh at a time, across every module of this tab and every open tab:
// Supabase rotates refresh tokens, and reusing an old one revokes the session.
export async function validSession() {
  const session = readSession();
  if (!session) return null;
  if (!expiresSoon(session)) return session;
  if (!refreshing) {
    const run = () => refreshSession();
    refreshing = (navigator.locks?.request ? navigator.locks.request(REFRESH_LOCK, run) : run())
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

// Ask the browser not to evict localStorage, which holds the session.
export function persistStorage() {
  navigator.storage?.persist?.().catch(() => {});
}

export async function signUp(email, password) {
  const data = await api("/auth/v1/signup", { method: "POST", body: { email, password } });
  if (data.access_token) storeSession(data);
  return data;
}

export async function signIn(email, password) {
  const session = await api("/auth/v1/token?grant_type=password", {
    method: "POST", body: { email, password },
  });
  storeSession(session);
  return session;
}

export async function signOut() {
  const session = readSession();
  storeSession(null);
  // scope=local: signing out here must not revoke the sessions of the other devices.
  if (session) await api("/auth/v1/logout?scope=local", { method: "POST", token: session.access_token }).catch(() => {});
}

export async function resetPassword(email) {
  await api("/auth/v1/recover", { method: "POST", body: { email } });
}

export function currentUser() {
  return readSession()?.user || null;
}

export function createCloudLists({ readLocal, replaceLocal, changed, status }) {
  let timer = null;
  let syncing = false;

  async function rows(session) {
    return api("/rest/v1/film_marks?select=film_id,favorite,watched,user_rating,watched_at", { token: session.access_token });
  }

  async function pull({ initial = false } = {}) {
    if (syncing) return;
    syncing = true;
    try {
      const session = await validSession();
      if (!session) return;
      await flushPending(session);
      const remote = await rows(session);
      const local = readLocal();
      if (initial && remote.length === 0 && (local.favorites.size || local.watched.size || local.ratings.size || local.watchDates.size)) {
        await pushSnapshot(local, session);
        status("Listes locales sauvegardées dans le cloud.");
        return;
      }
      const favorites = new Set(remote.filter((row) => row.favorite).map((row) => row.film_id));
      const watched = new Set(remote.filter((row) => row.watched).map((row) => row.film_id));
      const ratings = new Map(remote.filter((row) => row.user_rating !== null).map((row) => [row.film_id, row.user_rating]));
      const watchDates = new Map(remote.filter((row) => row.watched_at !== null).map((row) => [row.film_id, row.watched_at]));
      replaceLocal(favorites, watched, ratings, watchDates);
      changed();
      if (initial) status("Listes synchronisées.");
    } catch (error) {
      status("Synchronisation suspendue : " + error.message);
    } finally {
      syncing = false;
    }
  }

  async function pushSnapshot(lists, providedSession) {
    const session = providedSession || await validSession();
    if (!session) return;
    const ids = [...new Set([...lists.favorites, ...lists.watched, ...lists.ratings.keys(), ...lists.watchDates.keys()])];
    if (!ids.length) return;
    await api("/rest/v1/film_marks?on_conflict=user_id,film_id", {
      method: "POST", token: session.access_token, prefer: "resolution=merge-duplicates",
      body: ids.map((filmId) => ({
        user_id: session.user.id,
        film_id: filmId,
        favorite: lists.favorites.has(filmId),
        watched: lists.watched.has(filmId),
        user_rating: lists.ratings.get(filmId) ?? null,
        watched_at: lists.watchDates.get(filmId) ?? null,
      })),
    });
  }

  async function saveMark(filmId, favorite, watched, userRating, watchedAt) {
    if (!currentUser()) return;
    const pending = readPending();
    pending[filmId] = { favorite, watched, userRating, watchedAt };
    savePending(pending);
    try {
      const session = await validSession();
      if (!session) return;
      await flushPending(session);
      status("Modification synchronisée.");
    } catch (error) {
      status("Modification conservée localement ; synchronisation impossible : " + error.message);
    }
  }

  function readPending() {
    try {
      const value = JSON.parse(localStorage.getItem(pendingKey()) || "{}");
      return value && typeof value === "object" ? value : {};
    } catch {
      return {};
    }
  }

  function savePending(value) {
    if (Object.keys(value).length) localStorage.setItem(pendingKey(), JSON.stringify(value));
    else localStorage.removeItem(pendingKey());
  }

  function pendingKey() {
    return `${PENDING_KEY}-${currentUser()?.id || "anonymous"}`;
  }

  async function flushPending(session) {
    const pending = readPending();
    const entries = Object.entries(pending);
    if (!entries.length) return;
    await api("/rest/v1/film_marks?on_conflict=user_id,film_id", {
      method: "POST", token: session.access_token, prefer: "resolution=merge-duplicates",
      body: entries.map(([filmId, mark]) => ({
        user_id: session.user.id,
        film_id: filmId,
        favorite: Boolean(mark.favorite),
        watched: Boolean(mark.watched),
        user_rating: mark.userRating ?? null,
        watched_at: mark.watchedAt ?? null,
      })),
    });
    savePending({});
  }

  function start() {
    clearInterval(timer);
    timer = setInterval(() => pull(), 30_000);
    return pull({ initial: true });
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return { pull, pushSnapshot, saveMark, start, stop };
}
