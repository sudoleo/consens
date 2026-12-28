/** Asks consens beside the line, with this computer's token, for as long as it takes: the line may be opened anew right now, or consens restarts. */
const AGAIN = 1000;
const BUSY = [429, 502, 503, 504];
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * What `read` makes of the answer; `{code: "failed"}` for one that is none, for
 * which `read` throws, and `{code: "unheard"}` where none came. Whoever asks
 * for a change gives the request a name consens knows again.
 */
export async function askConsens({ base, token }, path, body, { longest, once, again = AGAIN, gone, read }) {
  const until = Date.now() + longest;
  for (;;) {
    let response = null, said;
    try {
      const signal = AbortSignal.timeout(Math.max(1, Math.min(once, until - Date.now())));
      response = await fetch(`${base}${path}`, {
        method: "POST", redirect: "error", signal: gone ? AbortSignal.any([signal, gone]) : signal,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      if (response.ok) said = await response.json();
      else await response.body?.cancel();
    } catch {
      response = null;
    }
    if (said !== undefined) {
      try { return read(said); } catch { return { code: "failed" }; }
    }
    if (response && !BUSY.includes(response.status)) return { code: "failed" };
    if (gone?.aborted || Date.now() + again > until) return { code: "unheard" };
    await pause(again);
  }
}
