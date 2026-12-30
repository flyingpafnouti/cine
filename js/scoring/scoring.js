import { mean, fold } from "../utils/values.js?v=pwa-3";
export const clamp = (n) => Math.max(0, Math.min(1, n));
export function normalizeWeights(w) {
  const a = Object.fromEntries(
    [
      "rating",
      "genre",
      "year",
      "votes",
      "press",
      "duration",
      "country",
      "director",
      "actor",
    ].map((k) => [k, Math.max(0, Number(w[k]) || 0)]),
  );
  const s = Object.values(a).reduce((a, b) => a + b, 0);
  return Object.fromEntries(
    Object.entries(a).map(([k, v]) => [k, s ? v / s : 0]),
  );
}
export function context(movies) {
  const years = movies.map((m) => m.year).filter((v) => v !== null);
  return {
    maxVotes: movies.reduce(
      (max, m) => Math.max(max, m.audienceRatingCount ?? 0),
      1,
    ),
    C: mean(movies.map((m) => m.audienceRating).filter((v) => v !== null)) ?? 0,
    minYear: years.length ? years.reduce((a, b) => Math.min(a, b)) : 0,
    maxYear: years.length ? years.reduce((a, b) => Math.max(a, b)) : 0,
  };
}
export function bayesianRating(R, v, C, m) {
  if (R === null) return null;
  return m > 0 ? ((v ?? 0) * R + m * C) / ((v ?? 0) + m) : R;
}
export const score = (movie, s, ctx) => scorer(s, ctx)(movie);
// Prepares what is common to every film once, then scores them one by one.
export function scorer(s, ctx) {
  const w = normalizeWeights(s.weights);
  const wanted = Object.fromEntries(
    ["country", "director", "actor"].map((k) => [k, s[k] ? fold(s[k]) : ""]),
  );
  const includes = (values, text) =>
    text && values.some((v) => fold(v).includes(text)) ? 1 : 0;
  return (movie) => scoreMovie(movie, s, ctx, w, wanted, includes);
}
function scoreMovie(movie, s, ctx, w, wanted, includes) {
  const corrected = s.bayesian
      ? bayesianRating(
          movie.audienceRating,
          movie.audienceRatingCount,
          ctx.C,
          s.m,
        )
      : movie.audienceRating;
  const rating = (corrected ?? 0) / 5;
  let year = 0;
  const y = movie.year,
    span = ctx.maxYear - ctx.minYear;
  if (y !== null) {
    if (s.yearMode === "recent")
      year = span ? clamp((y - ctx.minYear) / span) : 1;
    else if (s.yearMode === "old")
      year = span ? clamp((ctx.maxYear - y) / span) : 1;
    else {
      const distance =
        s.yearMode === "target"
          ? Math.abs(y - s.targetYear)
          : Math.max(s.yearMin - y, 0, y - s.yearMax);
      year = clamp(1 - distance / Math.max(1, s.falloff));
    }
  }
  const gs = movie.genres.map((g) =>
    clamp((Object.hasOwn(s.preferences, g) ? s.preferences[g] : 5) / 10),
  );
  const genre = gs.length
    ? s.genreMode === "max"
      ? Math.max(...gs)
      : mean(gs)
    : 0;
  const part = (value, weight) => value * weight * 100;
  const parts = {
    rating: part(rating, w.rating),
    genre: part(genre, w.genre),
    year: part(year, w.year),
    votes: part(
      Math.log1p(movie.audienceRatingCount ?? 0) / Math.log1p(ctx.maxVotes),
      w.votes,
    ),
    press: part((movie.pressRating ?? 0) / 5, w.press),
    duration: part(
      movie.duration === null
        ? 0
        : clamp(
            1 -
              Math.abs(movie.duration - s.durationTarget) /
                Math.max(1, s.durationFalloff),
          ),
      w.duration,
    ),
    country: part(includes(movie.countries, wanted.country), w.country),
    director: part(includes(movie.directors, wanted.director), w.director),
    actor: part(includes(movie.actors, wanted.actor), w.actor),
  };
  let total = 0;
  for (const k in parts) total += parts[k];
  return { score: total, parts, corrected };
}
