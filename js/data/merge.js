import { fold } from "../utils/values.js?v=pwa-5";

const key = (m) =>
  m.year !== null && m.directors.length
    ? [
        fold(m.title).trim(),
        m.year,
        ...new Set(m.directors.map((v) => fold(v).trim()).sort()),
      ].join("\0")
    : null;
function indexUnique(keys) {
  const index = new Map();
  keys.forEach((k, i) => {
    if (k !== null) index.set(k, index.has(k) ? -1 : i);
  });
  return index;
}
// Only unique, corroborated matches. Never deduplicate by title alone.
export function mergeMovies(existing, incoming) {
  const byId = indexUnique(existing.map((m) => m.sourceId));
  const keys = incoming.map(key);
  const incomingKeys = indexUnique(keys);
  // A match requires the same year: a small update skips most of the collection.
  const years = new Set(incoming.map((m) => m.year));
  const byKey = indexUnique(existing.map((m) => (years.has(m.year) ? key(m) : null)));
  const merged = [...existing],
    used = new Set();
  let matched = 0;
  for (const [position, fresh] of incoming.entries()) {
    let i = fresh.sourceId ? byId.get(fresh.sourceId) : undefined;
    if (i === undefined) {
      const k = keys[position];
      if (k && incomingKeys.get(k) !== -1) i = byKey.get(k);
      if (
        i !== undefined &&
        i >= 0 &&
        existing[i].sourceId &&
        fresh.sourceId &&
        existing[i].sourceId !== fresh.sourceId
      )
        i = undefined;
    }
    if (i === undefined || i < 0 || used.has(i)) {
      merged.push(fresh);
      continue;
    }
    used.add(i);
    matched++;
    const old = existing[i];
    const result = {
      ...old,
      sourceId: fresh.sourceId ?? old.sourceId,
      synopsis: fresh.synopsis || old.synopsis,
      sources: [...new Set([...old.sources, ...fresh.sources])],
      frenchReleaseDate: fresh.frenchReleaseDate ?? old.frenchReleaseDate,
    };
    // Retain original historical date and metadata; update each rating together with its votes.
    for (const prefix of ["audience", "press"])
      if (fresh[prefix + "Rating"] !== null) {
        result[prefix + "Rating"] = fresh[prefix + "Rating"];
        result[prefix + "RatingCount"] = fresh[prefix + "RatingCount"];
      }
    for (const field of ["genres", "directors", "actors", "countries"])
      if (!result[field].length) result[field] = fresh[field];
    if (!result.locations?.length && fresh.locations?.length)
      result.locations = fresh.locations;
    else if (result.locations?.length && fresh.locations?.length) {
      const seen = new Set(result.locations.map((l) => l.name + "|" + l.latitude + "|" + l.longitude));
      for (const loc of fresh.locations)
        if (!seen.has(loc.name + "|" + loc.latitude + "|" + loc.longitude))
          result.locations.push(loc);
    }
    if (result.duration === null) result.duration = fresh.duration;
    if (fresh.vodAvailable !== null)
      for (const field of [
        "vodAvailable",
        "vodProviders",
        "vodCountry",
        "vodCheckedAt",
      ])
        result[field] = fresh[field];
    result.search = fold(
      [result.title, ...result.directors, ...result.actors].join(" "),
    );
    merged[i] = result;
  }
  // Hash collisions or repeated source IDs must never break row selection.
  const ids = new Set();
  for (let i = 0; i < merged.length; i++) {
    const m = merged[i];
    let id = m.id,
      n = 1;
    while (ids.has(id)) id = m.id + "-merged-" + n++;
    ids.add(id);
    if (id !== m.id) merged[i] = { ...m, id };
  }
  return { movies: merged, matched };
}
