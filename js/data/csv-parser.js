const QUOTE = 34,
  NEWLINE = 10,
  RETURN = 13;
const endsCell = (c, separator) =>
  c === separator || c === NEWLINE || c === RETURN;

export function parseCSV(text) {
  text = text.replace(/^\uFEFF/, "");
  if (!text.trim()) throw Error("Le fichier est vide.");
  const lineEnd = text.indexOf("\n");
  const line = (lineEnd < 0 ? text : text.slice(0, lineEnd)).replace(/\r$/, "");
  const separators = [",", ";", "\t"];
  const delimiter = separators.sort(
    (a, b) => line.split(b).length - line.split(a).length,
  )[0];
  const separator = delimiter.charCodeAt(0);
  const rows = [];
  let row = [],
    i = 0;
  // Cells are sliced out of the text rather than built character by character.
  while (true) {
    let cell;
    if (text.charCodeAt(i) === QUOTE) {
      cell = "";
      let start = ++i;
      while (true) {
        const end = text.indexOf('"', start);
        if (end < 0) throw Error("CSV invalide : guillemet non fermé.");
        cell += text.slice(start, end);
        i = end + 1;
        if (text.charCodeAt(i) !== QUOTE) break;
        cell += '"';
        start = i + 1;
      }
      const closed = i;
      while (i < text.length && !endsCell(text.charCodeAt(i), separator)) {
        if (text[i].trim())
          throw Error("CSV invalide : caractère après un guillemet.");
        i++;
      }
      if (i > closed) cell += text.slice(closed, i);
    } else {
      const start = i;
      while (i < text.length && !endsCell(text.charCodeAt(i), separator)) i++;
      cell = text.slice(start, i);
    }
    row.push(cell);
    const c = text.charCodeAt(i);
    if (c !== separator) {
      if (row.some((v) => v.trim())) rows.push(row);
      if (i >= text.length) break;
      row = [];
      if (c === RETURN && text.charCodeAt(i + 1) === NEWLINE) i++;
    }
    i++;
  }
  const headers = rows.shift()?.map((h, i) => h.trim() || "_index" + i);
  if (!headers || !rows.length) throw Error("Aucun film dans le fichier.");
  if (new Set(headers).size !== headers.length)
    throw Error("CSV invalide : colonnes dupliquées.");
  return {
    headers,
    rows: rows.map((r, i) => {
      if (r.length !== headers.length)
        throw Error(
          `CSV invalide : ligne logique ${i + 2}, ${r.length} champs au lieu de ${headers.length}.`,
        );
      const record = {};
      for (let j = 0; j < headers.length; j++) record[headers[j]] = r[j];
      return record;
    }),
  };
}
