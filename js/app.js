import { writeFavorites } from "./storage/favorites.js?v=pwa-5";
import { writeWatched } from "./storage/watched.js?v=pwa-5";
import { writeRatings } from "./storage/ratings.js?v=pwa-5";
import { writeWatchDates } from "./storage/watch-dates.js?v=pwa-5";
import { clearFirstPage, firstPage, readFirstPage, withPersonalData, writeFirstPage } from "./storage/first-page.js?v=pwa-5";
import { writeSidebarOpen } from "./storage/ui.js?v=pwa-5";
import {
  deleteImportedDataset,
  readHashedDatasets,
  saveImportedDataset,
} from "./storage/datasets.js?v=pwa-5";
import { CATALOG_PATH, datasetUrl, parseCatalog, reconcile } from "./data/catalog.js?v=pwa-5";
import { readGithubToken, sha256 } from "./storage/github.js?v=pwa-5";
import { replacementSelect, setupGithubSync } from "./ui/github-sync.js?v=pwa-5";
import { exportLists, parseLists, readListMetadata, saveImportedLists } from "./storage/lists.js?v=pwa-5";
import { showDatasetInfo } from "./ui/dataset-ui.js?v=pwa-5";
import { state, defaults } from "./state.js?v=pwa-5";
import { $, el, fmt, modal, notice } from "./ui/dom.js?v=pwa-5";
import { setupControls, syncControls, renderGenres } from "./ui/controls.js?v=pwa-5";
import { renderResults, showDetails, renderPivot, renderTrackingStatistics, renderMusicView, setSoundtrackListener, soundtrackShortcut } from "./ui/results.js?v=pwa-5";
import { loadLeaflet, renderMap, invalidateMap, resetMapView, centerOnData } from "./ui/map.js?v=pwa-5";
import { importDialog, mappingDialog } from "./ui/import.js?v=pwa-5";
import { setupPresets } from "./ui/presets-ui.js?v=pwa-5";
import { setupApiSettings } from "./ui/api-settings.js?v=pwa-5";
import { setupCloudLists } from "./ui/cloud-lists.js?v=pwa-5";
import { createCloudLists } from "./storage/cloud-lists.js?v=pwa-5";
import { createCloudKeys } from "./storage/youtube.js?v=pwa-5";
import {
  createCloudMusic,
  musicFavorite,
  musicFavoriteFrom,
  musicKey,
  sortedMusicFavorites,
  toggledMusicFavorites,
  writeMusicFavorites,
} from "./storage/music-favorites.js?v=pwa-5";
import {
  RANKING_SIZE,
  countedPlays,
  createCloudPlays,
  frozenRanking,
  writeMusicPlays,
} from "./storage/music-plays.js?v=pwa-5";
import { csv, download } from "./export/export.js?v=pwa-5";
import { ratingBandFilters } from "./analysis/tracking.js?v=pwa-5";
import { formatDate } from "./utils/values.js?v=pwa-5";
const worker = new Worker(new URL("./worker.js?v=pwa-5", import.meta.url), {
  type: "module",
});
const requests = new Map();
let sequence = 0,
  revision = 0,
  timer,
  datasetName = "";
// Until the startup datasets are loaded, `preview` holds the list saved at the last
// visit, and what the user asks for waits for `catalogReady`.
let starting = true,
  preview = null,
  startupFinished;
const catalogReady = new Promise((resolve) => (startupFinished = resolve));
const LOADING = ["load", "loadCollection", "merge"];
const PREPARING = "Préparation du catalogue, un instant…";
worker.onmessage = ({ data }) => {
  const p = requests.get(data.id);
  if (!p) return;
  requests.delete(data.id);
  data.error ? p.reject(Error(data.error)) : p.resolve(data.result);
};
worker.onerror = () => {
  notice(
    "Le moteur de calcul n’a pas démarré. Ouvrez l’application avec un serveur HTTP et un navigateur récent.",
  );
  for (const p of requests.values())
    p.reject(Error("Erreur du moteur de calcul."));
  requests.clear();
};
async function request(type, payload = {}) {
  if (starting && !LOADING.includes(type)) await catalogReady;
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    requests.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload });
  });
}
function schedule() {
  state.page = 1;
  revision++;
  clearTimeout(timer);
  timer = setTimeout(refresh, 180);
}
const isFirstPage = () =>
  state.page === 1 && !state.favoritesOnly && !state.watchedOnly &&
  JSON.stringify(state.config) === JSON.stringify(defaults());
function renderList(data) {
  renderResults(data, state, {
    detail,
    favorite: toggleFavorite,
    watch: toggleWatched,
    sort: (field) => {
      const s = state.config.sorting;
      state.config.sorting = {
        field,
        direction:
          s.field === field && s.direction === "desc" ? "asc" : "desc",
      };
      syncControls(state);
      schedule();
    },
  });
}
const renderPreview = () =>
  renderList(withPersonalData(preview.data, state.ratings, state.watchDates));
function showStatus() {
  $("#dataset-status").textContent =
    fmt(state.summary.count) + " films · " + (formatDate(state.summary.maxReleaseDate) || datasetName);
}
async function refresh() {
  if (!state.summary) return;
  const rev = ++revision;
  if (starting && preview) {
    if (isFirstPage()) renderPreview();
    else notice(PREPARING);
  }
  // Settings may still change while the catalogue is being prepared.
  if (starting) await catalogReady;
  if (rev !== revision) return;
  try {
    const data = await request("query", {
      config: state.config,
      page: state.page,
      favoritesOnly: state.favoritesOnly,
      favorites: [...state.favorites],
      watchedOnly: state.watchedOnly,
      watched: [...state.watched],
      ratings: [...state.ratings],
      watchDates: [...state.watchDates],
    });
    if (rev !== revision) return;
    state.page = data.page;
    if (isFirstPage()) {
      const saved = { data: firstPage(data), summary: state.summary, datasetName };
      // An identical list stays in place, with its focus and scroll position.
      if (!preview || JSON.stringify(preview.data) !== JSON.stringify(saved.data)) renderList(data);
      if (state.summary.count) writeFirstPage(saved);
    } else renderList(data);
    preview = null;
    activeFilters();
    if (state.config.view === "analysis") await updatePivot();
    if (state.config.view === "map") scheduleMapUpdate();
    renderMusic();
  } catch (e) {
    notice(e.message);
  }
}
const cloudLists = createCloudLists({
  readLocal: () => ({ favorites: new Set(state.favorites), watched: new Set(state.watched), ratings: new Map(state.ratings), watchDates: new Map(state.watchDates) }),
  replaceLocal: (favorites, watched, ratings, watchDates) => {
    writeFavorites(favorites);
    writeWatched(watched);
    writeRatings(ratings);
    writeWatchDates(watchDates);
    state.favorites = favorites;
    state.watched = watched;
    state.ratings = ratings;
    state.watchDates = watchDates;
    state.page = 1;
  },
  changed: () => refresh(),
  status: (text) => { $("#cloud-status").textContent = text; },
});
const cloudMusic = createCloudMusic({
  readLocal: () => state.musicFavorites,
  replaceLocal: (favorites) => {
    writeMusicFavorites(favorites);
    state.musicFavorites = favorites;
  },
  changed: () => renderMusic(),
  status: (text) => { $("#cloud-status").textContent = text; },
});
const cloudPlays = createCloudPlays({
  readLocal: () => state.musicPlays,
  replaceLocal: (plays) => {
    writeMusicPlays(plays);
    state.musicPlays = plays;
  },
  changed: () => renderMusic(),
  status: (text) => { $("#cloud-status").textContent = text; },
});
const cloudKeys = createCloudKeys({
  changed: () => refreshApiKeys(),
  status: (text) => { $("#cloud-status").textContent = text; },
});
// Films et musiques sont synchronisés l'un après l'autre, pour ne jamais
// rafraîchir deux fois en parallèle le jeton de session.
let cloudTimer = null;
const cloudSync = {
  async pull(options) {
    await cloudLists.pull(options);
    await cloudMusic.pull(options);
    await cloudPlays.pull(options);
    await cloudKeys.pull();
  },
  start() {
    clearInterval(cloudTimer);
    cloudTimer = setInterval(() => cloudSync.pull(), 30_000);
    return cloudSync.pull({ initial: true });
  },
  stop() {
    clearInterval(cloudTimer);
    cloudTimer = null;
  },
};
let catalog = [];
const githubSync = setupGithubSync(() => catalog);
async function load(source, merge = false, persist = false, publish = false) {
  // A file imported by the user is added to the startup datasets, never before them.
  if (starting && persist) {
    notice(PREPARING);
    await catalogReady;
  }
  if (!preview) notice("Lecture et normalisation du fichier…");
  try {
    const result = await request(
      source.sources ? "loadCollection" : merge ? "merge" : "load",
      source,
    );
    if (result.mappingRequired) {
      notice("Ce fichier nécessite une association des colonnes.");
      mappingDialog(result.headers, (map) =>
        load({ ...source, mapping: map }, merge, persist, publish),
      );
      return;
    }
    let persistenceFailed = false;
    let savedId;
    if (persist) {
      try {
        savedId = await saveImportedDataset({ ...source, sha256: await sha256(source.text) });
      } catch {
        persistenceFailed = true;
      }
    }
    const sameGenres = starting && preview &&
      JSON.stringify([result.genres, result.countries]) ===
        JSON.stringify([state.summary.genres, state.summary.countries]);
    state.summary = result;
    // At launch, a search typed before the end of the loading is kept.
    if (!starting) {
      state.config = defaults();
      state.page = 1;
    }
    datasetName = merge && datasetName
      ? datasetName + " + " + source.name
      : source.name;
    if (!sameGenres) {
      renderGenres(state);
      syncControls(state);
    }
    showStatus();
    if (!starting) $("#modal").close();
    notice(
      persistenceFailed
        ? "Dataset fusionné, mais sa conservation après rechargement a échoué."
        : result.skipped
        ? fmt(result.skipped) + " lignes sans titre ignorées."
        : "",
    );
    if (!starting) await refresh();
    if (publish && savedId !== undefined) {
      $("#github-sync").open = true;
      await githubSync.publish(savedId, source.replaces);
    }
  } catch (e) {
    notice("Import impossible : " + e.message);
  }
}
function activeFilters() {
  const f = state.config.filters,
    nodes = [];
  const names = {
    query: "Recherche",
    synopsis: "Synopsis contient :",
    yearMin: "Année ≥",
    yearMax: "Année ≤",
    ratingMin: "Note ≥",
    ratingMax: "Note ≤",
    votesMin: "Votes ≥",
    director: "Réalisateur",
    actor: "Acteur",
    country: "Nationalité",
    durationMin: "Durée ≥",
    durationMax: "Durée ≤",
    pressMin: "Presse ≥",
    ageMonthsMin: "Ancienneté ≥",
    ageMonthsMax: "Ancienneté ≤",
  };
  for (const [k, label] of Object.entries(names))
    if (f[k] != null && String(f[k]).trim() !== "")
      nodes.push(
        el(
          "button",
          {
            onclick: () => {
              f[k] = typeof f[k] === "string" ? "" : null;
              syncControls(state);
              schedule();
            },
          },
          label + " " + f[k] + " ×",
        ),
      );
  if (f.onlyRated)
    nodes.push(
      el(
        "button",
        {
          onclick: () => {
            f.onlyRated = false;
            syncControls(state);
            schedule();
          },
        },
        "Films notés ×",
      ),
    );
  if (f.watched !== "all")
    nodes.push(
      el(
        "button",
        {
          onclick: () => {
            f.watched = "all";
            syncControls(state);
            schedule();
          },
        },
        (f.watched === "seen" ? "Vus uniquement" : "Masquer les vus") + " ×",
      ),
    );
  for (const g of f.genres)
    nodes.push(
      el(
        "button",
        {
          onclick: () => {
            f.genres = f.genres.filter((v) => v !== g);
            syncControls(state);
            schedule();
          },
        },
        (f.genreMode === "exclude" ? "Sans " : "") + g + " ×",
      ),
    );
  for (const c of f.countries)
    nodes.push(
      el(
        "button",
        {
          onclick: () => {
            f.countries = f.countries.filter((v) => v !== c);
            syncControls(state);
            schedule();
          },
        },
        (f.countryMode === "exclude" ? "Sans " : "") + c + " ×",
      ),
    );
  for (const [i, p] of f.pivot.entries())
    nodes.push(
      el(
        "button",
        {
          onclick: () => {
            f.pivot.splice(i, 1);
            schedule();
          },
        },
        p.value + " ×",
      ),
    );
  $("#active-filters").replaceChildren(...nodes);
}
$("#lists-export").onclick = async () => {
  if (!state.summary) {
    notice("Attendez la fin du chargement du catalogue pour exporter les titres et les années.");
    return;
  }
  $("#lists-export").disabled = true;
  try {
    const favorites = new Set(state.favorites), watched = new Set(state.watched);
    const ids = [...new Set([...favorites, ...watched])];
    let films;
    try {
      films = await request("listMetadata", { ids });
    } catch (error) {
      if (error.message !== "Opération inconnue.") throw error;
      // An older cached engine still supports the details operation.
      const details = await request("details", { ids, scoring: state.config.scoring });
      films = details.map(({ id, title, year }) => ({ id, titre: title, annee: year ?? null }));
    }
    const metadata = new Map(readListMetadata().map((film) => [film.id, film]));
    for (const film of films) {
      const old = metadata.get(film.id);
      metadata.set(film.id, { ...film, annee: film.annee ?? old?.annee ?? null });
    }
    download(exportLists(favorites, watched, [...metadata.values()]),
      `cinescope-mes-listes-${new Date().toISOString().slice(0, 10)}.json`, "application/json");
  } catch (error) {
    notice("Export impossible : " + error.message);
  } finally {
    $("#lists-export").disabled = false;
  }
};
$("#lists-import").onclick = () => $("#lists-file").click();
$("#lists-file").onchange = async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  $("#lists-import").disabled = true;
  try {
    if (file.size > 10 * 1024 * 1024) throw Error("Ce fichier est trop volumineux (maximum 10 Mo).");
    const imported = parseLists(await file.text());
    const favorites = new Set([...state.favorites, ...imported.favorites]);
    const watched = new Set([...state.watched, ...imported.watched]);
    const addedFavorites = favorites.size - state.favorites.size;
    const addedWatched = watched.size - state.watched.size;
    try {
      saveImportedLists(favorites, watched, imported.films);
    } catch {
      throw Error("Impossible d’enregistrer les listes : le stockage du navigateur est indisponible ou plein.");
    }
    state.favorites = favorites;
    state.watched = watched;
    await cloudLists.pushSnapshot({ favorites, watched, ratings: state.ratings, watchDates: state.watchDates });
    state.page = 1;
    await refresh();
    notice(`Listes fusionnées : ${addedFavorites} favori(s) et ${addedWatched} film(s) déjà vu(s) ajoutés. Les films absents du catalogue restent mémorisés.`);
  } catch (error) {
    notice(error.message);
  } finally {
    event.target.value = "";
    $("#lists-import").disabled = false;
  }
};

function toggleFavorite(id) {
  const next = new Set(state.favorites);
  next.has(id) ? next.delete(id) : next.add(id);
  try {
    writeFavorites(next);
  } catch {
    notice("Impossible d’enregistrer les favoris : le stockage du navigateur est indisponible.");
    return;
  }
  state.favorites = next;
  cloudLists.saveMark(id, next.has(id), state.watched.has(id), state.ratings.get(id) ?? null, state.watchDates.get(id) ?? null);
  refresh();
}
$("#favorites-only").onclick = () => {
  state.favoritesOnly = !state.favoritesOnly;
  state.page = 1;
  refresh();
};
function toggleWatched(id) {
  const next = new Set(state.watched);
  const nextDates = new Map(state.watchDates);
  if (next.has(id)) {
    next.delete(id);
    nextDates.delete(id);
  } else {
    next.add(id);
    nextDates.set(id, new Date().toISOString().slice(0, 10));
  }
  try {
    writeWatched(next);
    writeWatchDates(nextDates);
  } catch {
    notice("Impossible d’enregistrer les films vus : le stockage du navigateur est indisponible.");
    return;
  }
  state.watched = next;
  state.watchDates = nextDates;
  cloudLists.saveMark(id, state.favorites.has(id), next.has(id), state.ratings.get(id) ?? null, nextDates.get(id) ?? null);
  refresh();
}
function toggleRating(id, value) {
  const next = new Map(state.ratings);
  if (next.get(id) === value) next.delete(id);
  else next.set(id, value);
  try {
    writeRatings(next);
  } catch {
    notice("Impossible d’enregistrer la note : le stockage du navigateur est indisponible.");
    return;
  }
  state.ratings = next;
  cloudLists.saveMark(id, state.favorites.has(id), state.watched.has(id), next.get(id) ?? null, state.watchDates.get(id) ?? null);
  refresh();
}
function toggleMusicFavorite(entry) {
  const next = toggledMusicFavorites(state.musicFavorites, entry);
  try {
    writeMusicFavorites(next);
  } catch {
    notice("Impossible d’enregistrer la musique favorite : le stockage du navigateur est indisponible.");
    return;
  }
  state.musicFavorites = next;
  cloudMusic.save(entry, !next.has(musicKey(entry.filmId, entry.deezerId)));
  renderMusic();
}
function recordListen(entry) {
  const at = new Date().toISOString();
  const next = countedPlays(state.musicPlays, entry, 1, at);
  try {
    writeMusicPlays(next);
  } catch {
    return; // stockage plein : l'écoute n'est simplement pas comptée
  }
  state.musicPlays = next;
  cloudPlays.add(entry, at);
  if (state.musicTab === "plays") renderMusic();
}
setSoundtrackListener(recordListen);
// Ordre du classement des écoutes, figé tant que le sous-onglet reste affiché ;
// recalculé quand on ouvre l'onglet Musiques ou clique sur le sous-onglet.
let rankingOrder = null;
function renderMusic() {
  if (state.config.view !== "music") return;
  const favorites = sortedMusicFavorites(state.musicFavorites);
  const ranking = frozenRanking(state.musicPlays, rankingOrder);
  if (state.musicTab === "plays") rankingOrder = ranking.map((entry) => musicKey(entry.filmId, entry.deezerId));
  // ← → dans la fiche parcourent les films de la liste affichée.
  const shown = state.musicTab === "plays" ? ranking : favorites;
  const order = [...new Set(shown.map((entry) => entry.filmId))];
  renderMusicView({
    tab: state.musicTab,
    favorites,
    ranking,
    rankingSize: RANKING_SIZE,
    isFavorite: (entry) => state.musicFavorites.has(musicKey(entry.filmId, entry.deezerId)),
    open: (id) => detail(id, order),
    toggle: (entry) => toggleMusicFavorite(musicFavorite({ ...entry, addedAt: new Date().toISOString() })),
    selectTab: (tab) => {
      state.musicTab = tab;
      rankingOrder = null;
      renderMusic();
    },
  });
}
$("#watched-only").onclick = () => {
  state.watchedOnly = !state.watchedOnly;
  state.page = 1;
  refresh();
};
let detailRevision = 0;
async function detail(id, order = null) {
  const revision = ++detailRevision;
  try {
    const movies = await request("details", { ids: [id], scoring: state.config.scoring, navigation: true, order });
    if (revision !== detailRevision) return;
    if (!movies.length) {
      notice("Ce film ne figure pas dans le catalogue chargé.");
      return;
    }
    showDetails(movies, (nextId) => detail(nextId, order), {
      isFavorite: (movieId) => state.favorites.has(movieId),
      isWatched: (movieId) => state.watched.has(movieId),
      getRating: (movieId) => state.ratings.get(movieId) ?? null,
      favorite: toggleFavorite,
      watch: toggleWatched,
      rate: toggleRating,
      isMusicFavorite: (movieId, deezerId) => state.musicFavorites.has(musicKey(movieId, deezerId)),
      musicFavorite: (movie, track) => toggleMusicFavorite(musicFavoriteFrom(movie, track)),
    }, (kind, name) => {
      state.favoritesOnly = false;
      state.watchedOnly = false;
      state.config = defaults();
      state.config.filters[kind] = name;
      state.config.view = "table";
      state.page = 1;
      syncControls(state);
      $("#modal").close();
      refresh();
    });
    $("#modal-close").focus({ preventScroll: true });
  } catch (e) {
    if (revision === detailRevision) notice(e.message);
  }
}
async function updatePivot() {
  const row = $("#pivot-row").value,
    col = $("#pivot-col").value,
    metric = $("#pivot-metric").value;
  const data = await request("pivot", { row, col, metric });
  renderPivot(data, (r, c) => {
    state.config.filters.pivot = [
      ...state.config.filters.pivot,
      { dimension: row, value: r },
      { dimension: col, value: c },
    ];
    state.config.view = "table";
    state.page = 1;
    refresh();
  });
}

let mapRevision = 0;
let mapTimer = null;
async function updateMap() {
  const revision = ++mapRevision;
  $("#map-view").classList.add("map-loading");
  try {
    const [movies] = await Promise.all([request("export"), loadLeaflet()]);
    if (revision !== mapRevision || state.config.view !== "map") return;
    renderMap(movies, detail);
  } catch (e) {
    if (revision === mapRevision) notice(e.message);
  } finally {
    if (revision === mapRevision) $("#map-view").classList.remove("map-loading");
  }
}
function scheduleMapUpdate() {
  clearTimeout(mapTimer);
  mapTimer = setTimeout(updateMap, 300);
}
setupControls(state, schedule);
const refreshApiKeys = setupApiSettings(() => cloudKeys.save());
setupCloudLists(cloudSync);
syncControls(state);
function applySidebar(open) {
  state.sidebarOpen = open;
  writeSidebarOpen(open);
  document.body.classList.toggle("sidebar-closed", !open);
  $("#sidebar-open").hidden = open;
  $("#sidebar-close").hidden = !open;
}
$("#sidebar-open").onclick = () => applySidebar(true);
$("#sidebar-close").onclick = () => applySidebar(false);
applySidebar(state.sidebarOpen);
$("#modal-close").onclick = () => $("#modal").close();
$("#modal").addEventListener("close", () => {
  detailRevision++;
  $("#modal-body").replaceChildren();
});
let backdropPointerDown = false;
function outsideDialog(event) {
  const box = $("#modal").getBoundingClientRect();
  return event.clientX < box.left || event.clientX > box.right ||
    event.clientY < box.top || event.clientY > box.bottom;
}
$("#modal").addEventListener("pointerdown", (event) => {
  backdropPointerDown = event.target === $("#modal") && outsideDialog(event);
});
$("#modal").addEventListener("click", (event) => {
  if (backdropPointerDown && event.target === $("#modal") && outsideDialog(event) &&
      $("#modal").dataset.film === "true") $("#modal").close();
  backdropPointerDown = false;
});
$("#modal").addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.target.closest("input, textarea, select, [contenteditable], video")) return;
  const direction = event.key === "ArrowLeft" ? "previous" :
    event.key === "ArrowRight" ? "next" : null;
  if (direction && $("#modal").navigateFilm?.(direction)) event.preventDefault();
});
let swipeStart = null;
$("#modal").addEventListener("touchstart", (event) => {
  swipeStart = null;
  if (event.touches.length !== 1 ||
      event.target.closest("input, textarea, select, [contenteditable], video, iframe, button, a")) return;
  const touch = event.touches[0];
  swipeStart = { x: touch.clientX, y: touch.clientY };
}, { passive: true });
$("#modal").addEventListener("touchcancel", () => { swipeStart = null; });
$("#modal").addEventListener("touchend", (event) => {
  const start = swipeStart;
  swipeStart = null;
  if (!start || event.touches.length || event.changedTouches.length !== 1) return;
  const touch = event.changedTouches[0];
  const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
  if (Math.abs(dx) >= 70 && Math.abs(dx) > Math.abs(dy) * 2) {
    $("#modal").navigateFilm?.(dx < 0 ? "next" : "previous");
  }
}, { passive: true });
$("#search").oninput = (e) => {
  state.config.filters.query = e.target.value;
  schedule();
};
// Alt + flèches pilotent la musique ; Alt + ← ne revient donc plus à la page précédente.
const soundtrackKeys = { ArrowRight: "next", ArrowLeft: "previous", ArrowDown: "pause", ArrowUp: "play" };
document.addEventListener("keydown", (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && soundtrackKeys[e.key]) {
    e.preventDefault();
    soundtrackShortcut(soundtrackKeys[e.key]);
    return;
  }
  const pageShortcut = document.activeElement === document.body &&
    !$("#modal").open && !e.altKey && !e.ctrlKey && !e.metaKey;
  if (pageShortcut && ["f", "v"].includes(e.key.toLowerCase())) {
    e.preventDefault();
    $(e.key.toLowerCase() === "f" ? "#favorites-only" : "#watched-only").click();
    return;
  }
  if (e.key === "Backspace" && document.activeElement === document.body && !$("#modal").open) {
    e.preventDefault();
    resetFilters();
    return;
  }
  if (
    e.key === "/" &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  ) {
    e.preventDefault();
    $("#search").focus();
  }
});
function resetFilters() {
  state.favoritesOnly = false;
  state.watchedOnly = false;
  state.config = defaults();
  state.page = 1;
  syncControls(state);
  notice("");
  refresh();
}
$("#reset").onclick = resetFilters;
$("#import-open").onclick = () =>
  importDialog((source, publish) => load(source, true, true, publish), {
    canPublish: Boolean(readGithubToken()),
    replacement: replacementSelect(catalog),
  });
$("#sort").onchange = (e) => {
  const [field, direction] = e.target.value.split(":");
  state.config.sorting = { field, direction };
  schedule();
};
$("#top").onchange = (e) => {
  state.config.top = Number(e.target.value);
  schedule();
};
$("#page-size").onchange = (e) => {
  state.config.pageSize = Number(e.target.value);
  schedule();
};
$("#previous").onclick = () => {
  state.page--;
  refresh();
};
$("#next").onclick = () => {
  state.page++;
  refresh();
};
for (const view of ["table", "analysis"])
  $("#view-" + view).onclick = () => {
    state.config.view = view;
    $("#results").classList.remove("tracking-mode");
    refresh();
  };
$("#view-map").onclick = () => {
  state.config.view = "map";
  $("#results").classList.remove("tracking-mode");
  for (const view of ["table", "analysis", "tracking", "map", "music"]) {
    $("#" + view + "-view").hidden = view !== "map";
    $("#view-" + view).classList.toggle("active", view === "map");
    $("#view-" + view).setAttribute("aria-pressed", view === "map");
  }
  resetMapView();
  refresh();
};
$("#map-reset-view").onclick = () => centerOnData();
$("#view-music").onclick = () => {
  state.config.view = "music";
  $("#results").classList.add("tracking-mode");
  for (const view of ["table", "analysis", "tracking", "map", "music"]) {
    $("#" + view + "-view").hidden = view !== "music";
    $("#view-" + view).classList.toggle("active", view === "music");
    $("#view-" + view).setAttribute("aria-pressed", view === "music");
  }
  rankingOrder = null;
  renderMusic();
};
let trackingRevision = 0;
function applyTrackingFilter(group, label) {
  const filters = defaults().filters;
  if (group === "genres") {
    filters.genres = [label];
    filters.genreMode = "any";
  } else if (group === "countries") {
    filters.countries = [label];
    filters.countryMode = "any";
  } else if (group === "directors") filters.director = label;
  else if (group === "actors") filters.actor = label;
  else if (group === "decades" || group === "chronology") {
    const [yearMin, yearMax] = label.split("–").map(Number);
    filters.yearMin = yearMin;
    filters.yearMax = yearMax;
  } else if (group === "ratings") Object.assign(filters, ratingBandFilters[label]);
  state.favoritesOnly = false;
  state.watchedOnly = false;
  state.config = { ...defaults(), filters };
  state.page = 1;
  $("#results").classList.remove("tracking-mode");
  syncControls(state);
  refresh();
}
$("#view-tracking").onclick = async () => {
  state.config.view = "tracking";
  $("#results").classList.add("tracking-mode");
  for (const view of ["table", "analysis", "tracking", "map", "music"]) {
    $("#" + view + "-view").hidden = view !== "tracking";
    $("#view-" + view).classList.toggle("active", view === "tracking");
    $("#view-" + view).setAttribute("aria-pressed", view === "tracking");
  }
  const revision = ++trackingRevision;
  $("#tracking-view").replaceChildren(el("p", { class: "tracking-loading" }, "Calcul des statistiques de suivi…"));
  try {
    const data = await request("trackingStatistics", {
      favorites: [...state.favorites],
      watched: [...state.watched],
      ratings: [...state.ratings],
    });
    if (revision === trackingRevision && state.config.view === "tracking")
      renderTrackingStatistics(data, applyTrackingFilter, detail);
  } catch (error) {
    if (revision === trackingRevision) {
      $("#tracking-view").replaceChildren(
        el("div", { class: "empty" },
          el("strong", {}, "Les statistiques n’ont pas pu être calculées."),
          el("p", {}, error.message),
        ),
      );
      notice(error.message);
    }
  }
};
for (const id of ["pivot-row", "pivot-col"]) {
  for (const [value, label] of [
    ["genres", "Genre"],
    ["decade", "Décennie"],
    ["year", "Année"],
    ["rating", "Tranche de note"],
    ["countries", "Nationalité"],
  ])
    $("#" + id).append(el("option", { value }, label));
  $("#" + id).onchange = () => updatePivot().catch((e) => notice(e.message));
}
$("#pivot-row").value = "decade";
$("#pivot-metric").onchange = () =>
  updatePivot().catch((e) => notice(e.message));
$("#dataset-info").onclick = () => showDatasetInfo(state.summary, datasetName);
async function exportResults(format) {
  try {
    clearTimeout(timer);
    await refresh();
    const movies = await request("export");
    if (format === "csv")
      download(
        csv(movies),
        "cinescope-selection.csv",
        "text/csv;charset=utf-8",
      );
    else if (format === "json")
      download(
        JSON.stringify(movies, null, 2),
        "cinescope-selection.json",
        "application/json",
      );
    else {
      const text = movies
        .map(
          (m, i) =>
            i +
            1 +
            ". " +
            m.title +
            " — " +
            (m.year ?? "—") +
            " — " +
            fmt(m.audienceRating, 1) +
            "/5",
        )
        .join("\n");
      try {
        await navigator.clipboard.writeText(text);
        notice(fmt(movies.length) + " films copiés.");
      } catch {
        modal(
          "Copier la liste",
          el("textarea", {
            value: text,
            rows: 15,
            style: "width:100%",
            "aria-label": "Liste à copier",
          }),
        );
      }
    }
  } catch (e) {
    notice(e.message);
  }
}
async function downloadDataset() {
  try {
    const movies = await request("exportAll");
    if (!movies.length) {
      notice("Aucun dataset chargé.");
      return;
    }
    const date = new Date().toISOString().slice(0, 10);
    download(
      csv(movies),
      "cinescope-dataset-" + date + ".csv",
      "text/csv;charset=utf-8",
    );
    notice(fmt(movies.length) + " films téléchargés.");
  } catch (e) {
    notice(e.message);
  }
}
$("#export-csv").onclick = () => exportResults("csv");
$("#export-json").onclick = () => exportResults("json");
$("#copy").onclick = () => exportResults("copy");
$("#download-dataset").onclick = downloadDataset;
setupPresets(state, refresh);
preview = readFirstPage();
if (preview) {
  try {
    state.summary = preview.summary;
    datasetName = preview.datasetName;
    renderPreview();
    renderGenres(state);
    syncControls(state);
    showStatus();
  } catch {
    preview = null;
    state.summary = null;
    clearFirstPage();
  }
}
navigator.serviceWorker?.register("./sw.js").catch(() => {
  // The app works the same without offline support.
});
try {
  // Revalidated so that a freshly published dataset is seen at the next launch.
  const response = await fetch("./" + CATALOG_PATH, { cache: "no-cache" });
  if (!response.ok) throw Error(CATALOG_PATH);
  catalog = parseCatalog(await response.text());
} catch {
  catalog = [];
}
let imported = { remote: catalog, local: [], obsolete: [] };
try {
  imported = reconcile(catalog, await readHashedDatasets(sha256));
  await Promise.all(imported.obsolete.map((record) => deleteImportedDataset(record.id)));
} catch {
  notice("Les datasets importés enregistrés n’ont pas pu être relus.");
}
const downloaded = await Promise.allSettled(
  imported.remote.map(async (entry) => {
    const response = await fetch(datasetUrl(entry));
    if (!response.ok) throw Error(entry.name);
    return { ...entry, text: await response.text() };
  }),
);
const sources = downloaded
  .filter((r) => r.status === "fulfilled")
  .map((r) => r.value);
if (sources.length) {
  await load({
    name: sources.map((source) => source.sourceLabel).join(" + "),
    sources,
  });
  if (sources.length < imported.remote.length)
    notice(
      "Une source locale manque : seul " +
        sources.map((source) => source.name).join(", ") +
        " a été chargé.",
    );
} else {
  notice(
    "Datasets locaux absents. Placez les CSV dans data/source/ ou utilisez « Importer un dataset ».",
  );
}
for (const source of imported.local) await load(source, true);
if (preview && state.summary === preview.summary) {
  // Nothing could be loaded: the saved list would have no film page behind it.
  preview = null;
  state.summary = null;
  clearFirstPage();
  $("#table-view").replaceChildren();
}
if (!state.summary) $("#dataset-status").textContent = "Aucun dataset chargé";
starting = false;
startupFinished();
if ($("#notice").textContent === PREPARING) notice("");
await refresh();

try {
  let response = await fetch("./data/locations-enriched.json");
  // Fallback to old format
  if (!response.ok) response = await fetch("./data/locations.json");
  if (response.ok) {
    // Parsed by the worker: several megabytes would freeze the page.
    await request("loadLocations", { text: await response.text() });
    // Only the map shows locations in the list views; film pages read them on opening.
    if (state.config.view === "map") scheduleMapUpdate();
  }
} catch {
  // Locations are optional
}
navigator.serviceWorker?.ready.then((registration) => {
  // Everything is loaded: a new release can now replace the files of the next launch.
  const activate = (update) => {
    if (!update) return;
    const send = () => update.state === "installed" && update.postMessage({ type: "activate" });
    update.addEventListener("statechange", send);
    send();
  };
  activate(registration.waiting);
  activate(registration.installing);
  registration.addEventListener("updatefound", () => activate(registration.installing));
  registration.active?.postMessage({
    type: "cache-data",
    urls: [...imported.remote.map(datasetUrl), "./data/locations-enriched.json"].map(
      (url) => new URL(url, location.href).href,
    ),
  });
});
