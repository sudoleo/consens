/**
 * How many notes a check has, as the chat counts them: one place is one note,
 * however many reviewers or sentences it has (`placesOf` in
 * static/js/agent-review.js, app/services/review_places.py; all three keep to
 * tests/fixtures/review_places.json).
 */
const rows = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : []);
const flat = (text) => String(text || "").replace(/[*_~`|\\#>]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** `open`: the places whose notes still stand; `total`: with those the agent corrected, the number under the answer. */
export function countPlaces(audit) {
  const corrected = new Set(rows(audit?.feedback?.findings).filter(({ state }) => state === "corrected").map(({ id }) => id));
  let places = [];
  const put = (items, own = "", work = "") => {
    const open = items.filter(({ finding }) => !finding || !corrected.has(finding));
    if (!open.length) return;
    // A note on the work never joins a place of the answer.
    const keys = new Set([own, ...open.flatMap(({ mark, finding }) => [mark == null ? "" : `mark ${mark}`, finding && !own ? `finding ${finding}` : ""])].filter(Boolean).map((key) => work + key));
    const met = places.filter((place) => [...keys].some((key) => place.has(key)));
    places = [...places.filter((place) => !met.includes(place)), new Set([...keys, ...met.flatMap((place) => [...place])])];
  };
  for (const claim of rows(audit?.claims)) put(rows(claim.dissent));
  for (const item of rows(audit?.unplaced)) put([item], item.quote ? `quote ${flat(item.quote)}` : "");
  for (const item of rows(audit?.process)) put([item], item.file ? `file ${item.file}:${item.line || ""}` : item.entry ? `entry ${item.entry}` : "", "work ");
  return { open: places.length, total: places.length + corrected.size };
}
