/**
 * What the file tools of a provider program report about the files they
 * changed, for the log of the work a reviewer reads (worklog.mjs).
 *
 * A step is `{path, was?, text}` for a whole file (null: there is none, and
 * without `was` nobody knows what stood there),
 * `{path, was?, hunks}` for lines in it, and `from` where it was moved.
 */
const lines = (text) => text.match(/[^\n]*\n|[^\n]+$/g) || [];

/** From the `tool_use_result` of Claude Code's Write and Edit. It reads and reports every line end as a plain one. */
export function claudeWrote(result) {
  const { filePath, structuredPatch, originalFile, content, type } = result && typeof result === "object" ? result : {};
  if (typeof filePath !== "string" || !Array.isArray(structuredPatch)) return [];
  const was = typeof originalFile === "string" || originalFile === null ? { was: originalFile } : {};
  if (type === "update" && was.was === null) delete was.was;
  if (type === "create" || type === "update") return typeof content === "string" ? [{ path: filePath, ...was, text: content }] : [];
  return [{ path: filePath, ...was, hunks: structuredPatch.map(({ oldStart, lines: marked }) => ({ start: oldStart, marked })) }];
}

/** From a `fileChange` item of Codex that is completed. */
export function codexWrote({ changes, status }) {
  if (status !== "completed" || !Array.isArray(changes)) return [];
  return changes.map(({ path: file, kind, diff = "" }) => {
    if (kind?.type === "add") return { path: file, was: null, text: diff };
    if (kind?.type === "delete") return { path: file, was: diff, text: null };
    const to = kind?.move_path;
    const end = to ? `\n\nMoved to: ${to}` : "";
    const marked = lines(end && diff.endsWith(end) ? diff.slice(0, -end.length) : diff).map((line) => line.replace(/\r?\n$/, ""));
    const hunks = [];
    for (const line of marked) {
      const [, start] = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line) || [];
      if (start) hunks.push({ start: Number(start), marked: [] });
      else if (line || hunks.length) hunks.at(-1)?.marked.push(line);
    }
    return { path: to || file, ...(to ? { from: file } : {}), hunks };
  });
}
