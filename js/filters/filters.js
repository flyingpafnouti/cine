import { fold, sortDate, monthsSince } from "../utils/values.js?v=pwa-4";
import { dimension } from "../analysis/pivot.js?v=pwa-4";
function matchesSynopsisTerms(value, query) {
  const normalize = (text) => fold(text).replace(/[‘’]/g, "'");
  const terms = [];
  // Quotes delimit phrases only at word boundaries, preserving French apostrophes.
  const remaining = normalize(query).replace(
    /(?:^|\s)'(.*?)'(?=\s|$)/g,
    (_, phrase) => {
      if (phrase) terms.push(phrase);
      return " ";
    },
  ).trim();
  if (remaining) terms.push(remaining);
  const synopsis = normalize(value);
  return terms.every((term) => synopsis.includes(term));
}
function matchesSynopsis(value, query) {
  const text = String(query).replace(/[‘’]/g, "'");
  const groups = [[]];
  let start = 0;
  // Match quoted phrases first so operators inside them stay literal.
  const tokens = /(?:^|\s)(?:'(.*?)'(?=\s|$)|(AND|OR)(?=\s|$))/g;
  for (const token of text.matchAll(tokens)) {
    const operator = token[2];
    if (!operator) continue;
    const clause = text.slice(start, token.index).trim();
    if (!clause) return false;
    groups[groups.length - 1].push(clause);
    if (operator === "OR") groups.push([]);
    start = token.index + token[0].length;
  }
  const last = text.slice(start).trim();
  if (start && !last) return false;
  groups[groups.length - 1].push(last);
  // AND binds more tightly than OR; adjacent quoted phrases also imply AND.
  return groups.some((group) =>
    group.every((clause) => matchesSynopsisTerms(value, clause)),
  );
}
const BOUNDS = [
  ["yearMin", "year", 1],
  ["yearMax", "year", -1],
  ["ratingMin", "audienceRating", 1],
  ["ratingMax", "audienceRating", -1],
  ["votesMin", "audienceRatingCount", 1],
  ["durationMin", "duration", 1],
  ["durationMax", "duration", -1],
  ["pressMin", "pressRating", 1],
];
export function matches(m, f) {
  if (f.query && !m.search.includes(fold(f.query).trim())) return false;
  if (f.synopsis && !matchesSynopsis(m.synopsis, f.synopsis)) return false;
  for (const [key, field, mode] of BOUNDS) {
    if (
      f[key] !== null &&
      f[key] !== "" &&
      (m[field] === null ||
        (mode === 1 ? m[field] < f[key] : m[field] > f[key]))
    )
      return false;
  }
  if (f.ageMonthsMin !== null || f.ageMonthsMax !== null) {
    const dateStr = m.frenchReleaseDate ?? m.releaseDate;
    const age = monthsSince(dateStr);
    if (age === null) return false;
    if (f.ageMonthsMin !== null && f.ageMonthsMin !== "" && age < f.ageMonthsMin)
      return false;
    if (f.ageMonthsMax !== null && f.ageMonthsMax !== "" && age > f.ageMonthsMax)
      return false;
  }
  if (f.onlyRated && m.audienceRating === null) return false;
  if (f.genres.length) {
    const n = f.genres.filter((g) => m.genres.includes(g)).length;
    if (
      f.genreMode === "all"
        ? n !== f.genres.length
        : f.genreMode === "exclude"
          ? n > 0
          : n === 0
    )
      return false;
  }
  if (f.countries && f.countries.length) {
    const n = f.countries.filter((c) => m.countries.includes(c)).length;
    if (
      f.countryMode === "all"
        ? n !== f.countries.length
        : f.countryMode === "exclude"
          ? n > 0
          : n === 0
    )
      return false;
  }
  for (const [key, field] of [
    ["director", "directors"],
    ["actor", "actors"],
    ["country", "countries"],
  ])
    if (f[key] && !m[field].some((v) => fold(v).includes(fold(f[key]))))
      return false;
  return (f.pivot || []).every((p) =>
    dimension(m, p.dimension).includes(p.value),
  );
}
const byText = new Intl.Collator("fr").compare;
const byId = new Intl.Collator().compare;
// `get` reads a field of a row, for rows that wrap a film.
export function sortMovies(movies, { field, direction }, get = (row, name) => row[name]) {
  const sign = direction === "asc" ? 1 : -1;
  const sortKey = (row) =>
    (field === "year"
      ? sortDate(get(row, "frenchReleaseDate") ?? get(row, "releaseDate")) ?? get(row, "year")
      : get(row, field)) ?? null;
  // Keys are read once per film, not at each of the million comparisons.
  const keyed = movies.map((row) => ({ row, key: sortKey(row), id: get(row, "id") }));
  keyed.sort((a, b) => {
    const x = a.key,
      y = b.key;
    if (x === null) return y === null ? byId(a.id, b.id) : 1;
    if (y === null) return -1;
    return (
      sign * (typeof x === "number" ? x - y : byText(String(x), String(y))) ||
      byId(a.id, b.id)
    );
  });
  keyed.forEach(({ row }, i) => {
    movies[i] = row;
  });
  return movies;
}
