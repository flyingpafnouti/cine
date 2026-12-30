// First page of the default list, shown at launch while the catalogue is prepared.
// Change the key whenever the stored shape changes.
const KEY = "cine-scope-first-page-v1";
const FIELDS = [
  "id",
  "title",
  "directors",
  "year",
  "genres",
  "audienceRating",
  "audienceRatingCount",
  "pressRating",
  "score",
  "duration",
];

// Personal ratings and dates are left out: they are read from the lists on display.
export function firstPage({ rows, page, pages, total, stats }) {
  return {
    rows: rows.map((row) => Object.fromEntries(FIELDS.map((k) => [k, row[k]]))),
    page,
    pages,
    total,
    stats,
  };
}

export function withPersonalData(data, ratings, watchDates) {
  return {
    ...data,
    rows: data.rows.map((row) => ({
      ...row,
      userRating: ratings.get(row.id) ?? null,
      watchDate: watchDates.get(row.id) ?? null,
    })),
  };
}

export function readFirstPage() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    return saved?.data?.rows?.length && saved.summary?.genres && saved.summary?.countries ? saved : null;
  } catch {
    return null;
  }
}

export function writeFirstPage(value) {
  try {
    const text = JSON.stringify(value);
    if (localStorage.getItem(KEY) !== text) localStorage.setItem(KEY, text);
  } catch {
    // Storage full or unavailable: the next launch simply waits for the catalogue.
  }
}

export function clearFirstPage() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
