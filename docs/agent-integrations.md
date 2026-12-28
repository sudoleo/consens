# Agent integrations: implementation and review map

> **Scope since 2026-10-03:** Google is a source, not a hand. Gmail and Calendar
> are read for a message, Google Drive files arrive as ordinary attachments, and
> the write path of PRs 3/4 (Calendar changes, Gmail sending) is off unless
> `GOOGLE_WRITES_ENABLED=1`. Model routing for Google-data chats is ZDR plus
> `data_collection=deny` for every model (optional allowlists), consent is asked
> once per chat. Current setup: [`google-integrations-setup.md`](google-integrations-setup.md);
> architecture: "Google als Quelle" in [`codebase-map.md`](codebase-map.md).
>
> **Since 2026-10-31** the Agent has one mode: it writes the answer itself
> (no separate synthesis step since 2026-10-14) and the user's chosen models
> review its work and answer ([`agent-mode.md`](agent-mode.md)). The
> synthesis, `judge_answer` handoff and judges below describe the comparison
> mode of these PRs, which is gone; saved turns from it stay readable.

## Your tools · remote MCP servers

Set `MCP_TOKEN_KEYS` on every worker to a dedicated Fernet key. Generate it
offline with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
An empty or invalid key list disables the feature. Rotation accepts comma-separated
keys, newest first. Keep older keys until connections sealed with them have
been reconnected.

Before rolling out a worker with background jobs and `MCP_TOKEN_KEYS`, wait
for the ascending collection-group index on `mcp_connections.renew_at` from
`firestore.indexes.json` to be ready. Add only this index and preserve existing
production overrides, including those absent from the repository.
If the index is missing or building,
`/health/maintenance` shows `mcp-sign-in-renewal` as `degraded` with that
index in its details. The task retries every 20 seconds without scanning
accounts. Foreground renewal and account deletion still work. A successful
query restores `running`. Existing grants enter the index on their next
renewal or sign-in. No bulk migration or manual registration is required.

In Settings › Agent › Your tools, enter a public HTTPS endpoint or pick a
service. The name is optional; without one the server is named after its
host. `POST /agent/mcp` finds out what the server needs: it connects, or
answers `{"needs": "key" | "sign_in", "note"?}` and stores nothing. The form
then shows the key fields or one button, Sign in (see "Signing in" below).
A key goes in Authorization as a bearer token unless the user names
a custom header. The server address and credentials are encrypted together
and bound to the owner and server ID. Only the hostname is displayed.
Removing a server deletes its connection and catalog and ends a sign-in at
the service. Account deletion does the same for all of them and clears the
index. Saved activity follows the chat's retention rules.

Only connect servers you trust. The server supplies its own read-only hints.
At connection time an explicit `readOnlyHint: true` means Allowed. Other
tools ask first. Off survives disappearance and return under the same name.
Up to 256 absent disabled names are kept per server. Beyond that limit a
refresh fails closed until the catalog shrinks or the owner reconnects.
A changed definition (name, description,
input schema, annotations) or a tool discovered later needs permission.
Test connection refreshes the list. A rights change includes the hash shown
to the user. An approval card names the destination, tool and exact arguments.
For a stored Ask first permission even the handshake waits for approval.
The confirming page must return the card's hash over server ID, hostname,
sign-in revision, tool name, definition hash and displayed JSON. An older
page can always decline. Replacing a server under the same name or signing
in again invalidates a pending approval. Rotating a token within the same
grant or adding an unrelated tool leaves the approval valid.
The executing session's definition and a fresh read of the rights must
both match. An uncertain write is never retried by the transport.

The plus menu on the web and in the iPhone app chooses servers for this
chat. On in new chats defaults to off and applies only at creation. The
chat counter carries IDs and defaults in the existing transaction. Creating
a chat needs no MCP index read. Sending moves the selection, including an
explicit empty list, into that run. It returns with a refused message to
its own draft. Temporary chats support these tools. Continuing from an
answer or editing an earlier question carries over the original chat's
selection. Google data, side questions, helpers and scheduled Watch runs
exclude these tools.

The agent sees a short inventory in the current message and two fixed
schemas. The inventory counts as outside content for settings changes.
The stored catalog supplies descriptions and rejects unknown tool names
locally. Calls check the catalog live and refresh it on change, including
after a pause. The work log records the inventory separately from the
user's question. Reviewers see it, arguments and bounded results as external
data. Only the tool arguments go to the server.

The [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
accepts JSON and SSE, negotiates versions 2025-11-25, 2025-06-18 and
2025-03-26 and carries the session ID through paginated discovery and use.
Only HTTPS on port 443 with ASCII hostnames is accepted. The browser converts
internationalized names to Punycode. Redirects require 307 or 308 and the
same origin. Each hop resolves and pins a public IP with the source reader's
guard. Per process MCP has four network slots, four dedicated DNS slots
and four dedicated workers for adding and testing servers. Full pools
refuse new work immediately. No cookies or proxies. Discovery and execution each have a 12-second
deadline. Limits are 10 servers, 128 tools per server, 384,000 raw bytes per
response, 256,000 bytes per catalog, 16,000 description and 32,000 schema
characters per tool, 12,000 characters per call and 24,000 result characters.
Objects and arrays in `structuredContent` take precedence over text. The
limit counts characters in compact JSON, including escapes. Above it,
`data` holds a valid JSON summary with `truncated: true`, the original type,
encoded length and field or item count. The outer result also marks the cut.
`fields` and `first_items` contain only whole values. Oversized fields get
separate summaries in `field_summaries`. The array preview stops at the
first item that does not fit. If space permits, `next_item_summary` describes
that item separately with its zero-based `index` in the original array.
When no whole item fits, the preview stays in `first_item_summary` instead.
Later items are skipped. Each summary has its own
`truncated` flag. Long strings include their original character count and
a `text_preview` prefix when space permits. Summaries descend up to six
levels and sample the first 128 fields per object. Known pagination fields
get priority at each level regardless of position. Cursor strings are
never shortened into unusable tokens. A next-page cursor
cannot recover omitted rows on this page. No page is fetched automatically
and no separate copy is stored. The entire result remains untrusted.
Plain text keeps its prefix with the outer truncation flag. Binary content stays out.

### Signing in

`mcp_oauth.py` follows the
[authorization part of MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization):

1. A 401 names the server's metadata (`resource_metadata` in
   `WWW-Authenticate`), else the two well-known addresses are tried. The
   `resource` must cover the user's address (same origin, same path or one
   above). Servers without this metadata are asked for sign-in metadata at
   their own origin.
2. The sign-in service's metadata comes from its OAuth or OpenID document.
   `issuer` must match exactly and S256 must be offered.
3. consens names itself by a Client ID Metadata Document
   (`GET /agent/mcp/oauth/client.json`, needs an https `PUBLIC_SITE_URL`)
   where the service supports it, else by Dynamic Client Registration.
   A service with neither, or one that refuses the registration, gets the
   key fields and a sentence.
4. The authorization request carries PKCE, `state`, the `resource` and the
   scopes from the challenge, else from the metadata, plus `offline_access`
   where offered.
5. Back at `/agent/mcp/oauth/callback`, `iss` is compared with the issuer
   before anything else, errors included. A service that does not promise
   `iss` must host its sign-in page on its own domain. Without this a hostile
   service could name another one's page and collect its code.

**What the person judges.** Two things cannot be seen from the server: whether
a sign-in page on another host belongs to the server that gets the access, and,
without `iss`, whether that page forwards to another service. For these,
`POST …/oauth/start` returns `ask` with both hosts, and the app asks once before
the page opens. The services consens offers itself are checked and skip it.

**One attempt, one browser.** `POST /agent/mcp/oauth/start` stores the attempt
sealed in `users/{uid}/mcp_oauth_states/{sha256(state)}` for 10 minutes and sets
an HttpOnly, SameSite=Lax cookie of its own (path `/agent/mcp/oauth`) with
account, state hash and a browser secret, sealed too. `POST …/finish` needs both
and deletes the attempt in the transaction that reads it. A signed-in request must
belong to the same account. Signing out calls `DELETE /agent/mcp/oauth`, which
drops every open attempt this browser holds a cookie for: whoever signs in next
cannot finish it for the old account.

**Three ways there and back** (`agent-mcp-sign-in.js`, field `mode`):

- `window`: the service opens beside the app and gets no `opener`. The callback
  page (`oauth_callback.finishing_page`: nonce policy, no foreign content, its
  query leaves the address at once) redeems the answer itself and says so on
  the BroadcastChannel `consens-mcp`. The app also looks when it gets focus.
  Both signals only trigger a fresh account read. The random `attempt` from
  `/oauth/start` matches the successful connection in that list. Each window
  tracks its own attempts, including the original account, form or chat dialog.
  An open settings list retries a failed first read on focus or notification.
  The list drops servers removed in other tabs and keeps unchanged rows
  open. Adding or removing a server invalidates any older list read in
  flight and triggers a fresh one. A late response from the first read
  cannot undo a successful update.
  If the original dialog closes while the service is preparing the sign-in,
  the app closes the blank window and skips navigation. Once a sign-in has
  opened, a successful return can still refresh the same account's list.
  A new sign-in on an existing server reloads its open details and silences
  any pending connection test for the previous sign-in.
  Only the matching attempt can finish that UI. Signing in never changes which
  servers a chat has selected.
- `page`: no window (blocked, or an installed web app). The tab leaves and comes
  back to `/app`, which reopens the settings.
- `app`: the iPhone app shows Safari's sheet (capability `web-sign-in`,
  [ios-app.md](ios-app.md)). A `state` that starts with `app.` makes the callback
  redirect to `consens-sign-in://callback`; the web view that holds the cookie
  verifies the returned state against its request before redeeming it.
  An older app says that it needs an update. GitHub and Google (Gmail, Calendar)
  use the same sheet and redirect (`oauth_callback.to_app`): `/connect` takes
  `app: true` and gives a `state` with that prefix.

**Tokens** live only in the sealed server document. They go to the server they
were issued for and to its sign-in service, never to the browser, a log or a
model. With a refresh token and a known lifetime, an active session renews a
minute before expiry or halfway through a shorter lifetime, whichever comes
later. The supervised `mcp-sign-in-renewal` task waits at least five minutes
per connection after sign-in or a renewal attempt. Very short grants can
expire while idle. The next use can still renew immediately.

The task uses the same production gate as other background writers. One
indexed query reads up to ten deadlines within the next five minutes or
already due. The worker processes due entries sequentially and continues
past a broken record, reporting only the failure count. If the worker cannot
read a sealed grant, the claim transaction postpones its deadline by five
minutes and preserves the grant for recovery. A concurrent sign-in keeps
its own deadline. The worker follows a full page of due entries after 20
seconds. If it postponed every entry because the grants were unreadable,
it continues immediately within the query horizon and counts the failures
across those pages. Idle waits double from 20 seconds to
five minutes. The five-minute limit runs from the start of the query so a
slow batch also accounts for deadlines set by active calls on other workers.
After the scan the worker waits at least 20 seconds unless a sign-in or
reconnect with a renewal deadline wakes it.

A 401 can trigger a new catalog read. A refused tool call is never repeated
automatically.

Services that rotate refresh tokens treat a second use as theft. One worker
owns a 30-second lease. Foreground callers wait and background workers skip
busy grants. The lease ID identifies a completed rotation even when the access
token text stays the same. A late worker cannot release its successor's lease.
A pending account deletion blocks both the lease and the final write. If
deletion wins during rotation, the worker asks the service to revoke the new
grant and leaves local data deleted. Revocation depends on the service
supporting and accepting the request. A new interactive sign-in
changes the connection revision, so a turn cannot silently switch accounts.

**When it runs out**, the document carries `sign_in: "expired"` and its tokens are
gone. Settings and the chat's list show Sign in again, the agent's inventory and
the tool result say it in a sentence, and no approval card opens.
`sign_in: "access"` marks a tool that asked for a wider scope: the next sign-in
asks for the old scopes and the new one together. Signing in again keeps
name, rights and chat selections.

**Safety.** Every address a server names goes through `mcp_client.send`: https on
443, public pinned IP, 128,000 bytes per document, the 12-second deadline. Requests
with a code, token or secret follow no redirect.

**Services offered.** Only official addresses whose documentation welcomes any
client, checked on 2026-12-23 against docs and public metadata:

| Service | Address | Source |
|---|---|---|
| Notion | `https://mcp.notion.com/mcp` | [Build your own MCP client](https://developers.notion.com/guides/mcp/build-mcp-client) |
| Linear | `https://mcp.linear.app/mcp` | [Linear MCP](https://linear.app/docs/mcp) |
| Todoist | `https://ai.todoist.net/mcp` | [Todoist MCP](https://github.com/todoist/todoist-mcp) |
| ClickUp | `https://mcp.clickup.com/mcp` | [ClickUp MCP server](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server) |
| Granola | `https://mcp.granola.ai/mcp` | [Granola MCP](https://docs.granola.ai/help-center/sharing/integrations/mcp) |
| Sentry | `https://mcp.sentry.dev/mcp` | [mcp.sentry.dev](https://mcp.sentry.dev) |
| Microsoft Learn (no sign-in) | `https://learn.microsoft.com/api/mcp` | [Microsoft Learn MCP](https://learn.microsoft.com/en-us/training/support/mcp) |

Services that admit only approved clients (Atlassian, Canva, Figma, Vercel) are
left out. None of the listed ones was signed in to with a real account.

Offline coverage lives in `tests/test_remote_mcp.py` (local peer, storage,
mocked model and decisions), `tests/test_mcp_oauth.py` (a loopback server with
its own sign-in service, and hostile ones), `tests/js/agent-mcp.test.mjs`,
`tests/js/agent-mcp-sign-in.test.mjs` and
`tests/e2e/test_agent_mcp_frontend.py` (simulated account and stream, the real
callback page). No live third-party credentials are required.

Baseline: `main` at `b13e0205` (2026-09-27); no open PRs at inspection. Existing
worktrees were left intact. Review in order: attachments → documents → Google
Calendar → Gmail. Each later PR targets the preceding feature branch; none is
automatically merged into main.

| Existing flow | PR 1 files (base) | PR 2 documents | PR 3 Calendar | PR 4 Gmail |
|---|---|---|---|---|
| Composer / mobile | Reuse picker, chips, authentication and run registry | Download/version cards | Connections and concrete action preview | Account, recipient, thread and attachment preview |
| `/agent` → delegated loop | Owner/chat-bound file IDs and bounded retrieval | Registered artifact tools | Scoped Calendar tools | Scoped Gmail tools |
| Independent comparisons | Same selected evidence, capability-aware visual input | Preserve disagreement in document evidence | Pass only selected event evidence | Pass only selected message evidence |
| Synthesis / review | Keep source locators and extraction limits | Versioned output, explicit review provenance | Describe prepared actions accurately | Describe drafts accurately; never claim a send before confirmation |
| SSE / stop / recovery | Existing activity, cancellation and saved turns | Saved artifacts survive disconnect | Durable proposals and execution receipts | Durable drafts and uncertain-send state |
| Firestore / bookmarks | Metadata only; private object storage; owner checks | Immutable versions / source lineage | Encrypted Google tokens / incremental scopes | Reuse connections with separate Gmail grants |
| Quotas / accounting | Upload/storage/extraction limits; normal model ledger | Bounded rendering; normal model ledger | API/time limits; no automatic write retries | Pagination/size limits; no ambiguous resend |
| Cleanup / security | Account fence, chat deletion, retention, untrusted data | Reuse private file lifecycle | Disconnect, revoke, content-bound confirmation | Same confirmation; attachment hashes |

## Findings checked against the current code

The legacy attachment parser already validates magic bytes, DOCX ZIP expansion,
per-file/aggregate limits and image size. The Agent frontend and request schema
reject files; Agent bookmarks contain an empty attachment list and only ordinary
Consensus turns retain name/type/size. Legacy PDF extraction has no process CPU
or memory bound (review R26); the new durable pipeline must isolate extraction.

The Agent uses a strict server-owned ToolRegistry, transactional model receipts,
per-account admission, a renewable run lease, cancellation and saved interrupted
turns. Comparisons do not inherit chat history. Synthesis deliberately excludes
tool transcripts and fixes one visible answer before Differences/Coverage review;
artifacts and action proposals therefore need an explicit evidence handoff.

Storage mutations must read the existing account-deletion fence and active chat
inside their transaction. File bytes must not enter Firestore, bookmarks, logs,
public shares or watch publishing. Google grants are independent of Firebase
login. External contents never confer permissions or approve an action.

## Validation records

Each PR extends this document with executed checks, setup and remaining external
requirements. Historical audit results are not evidence for these new changes.

## PR 1 — Private Agent attachments

Users can upload multiple PDF, DOCX, text or image files and refer to them again
in the same chat. Independent models and supporting agents can receive selected
file evidence with source locators and explicit extraction/vision limitations.

**Setup.** Set `AGENT_FILES_BUCKET` to a dedicated, private Google Cloud Storage
bucket. The backend uses the Firebase Admin service account key file for it (or
`GOOGLE_APPLICATION_CREDENTIALS` when set); grant that service account object
read/create/delete rights (e.g. Storage Object Admin) only on that bucket; enable uniform bucket access and public access prevention.
Do not expose Firebase download tokens or signed public links. Configure a bucket
lifecycle deletion rule after 30 days as a second bound on orphan object retention;
disable object versioning and configure soft-delete retention according to the
published deletion policy. Deploy the `files` collection-group field indexes in
`firestore.indexes.json` before enabling uploads. No existing data migration.
Local development needs no setup: without a bucket, a local checkout stores files in
`%LOCALAPPDATA%/consens/agent-files` (or `~/.local/share/consens/agent-files`), outside
the repository. A hosted deploy (`RENDER_SERVICE_NAME` or `ENVIRONMENT=production`)
never falls back to local disk. An explicit `AGENT_FILES_LOCAL_DIR` still requires
`AGENT_FILES_DEVELOPMENT=1`; test profiles permit that adapter automatically.

**Limits and lifecycle.** The existing composer accepts two files per upload batch
(5 MiB each); a model call can explicitly select up to five stored files. Maximum
100 stored files / 100 MiB per account. Uploads reserve capacity transactionally;
failed uploads and stopped runs do not grant any extra permission. Files expire
in 30 days and are removed by the existing hourly maintenance task. Processing
records abandoned for 20 minutes are removed too. Chat/account deletion removes
private objects before deleting their metadata. Ordinary Consensus uploads retain
their existing transient behavior. Public shares never receive private bytes.

**Processing.** Extraction runs once in an isolated process: 15 s wall time,
10 s CPU and 768 MiB virtual-memory limit on Linux, 80 PDF pages, 120,000 text
characters / 120 chunks. Windows enforces the wall deadline; Linux is the
production extraction target. Text excerpts have page/paragraph/table/line labels.
DOCX drawings, headers and footnotes are explicitly not extracted. No OCR service
is called. Small scan PDFs may be sent natively to declared compatible models;
`file-parser` is pinned to `native`, with no automatic paid OCR fallback.
Images require current model metadata declaring image input; unknown capabilities
fail closed to a visible limitation. Native PDF limit is 2 MiB. Large/scanned
files that cannot be read visually must be re-exported, split or transcribed.

**Data sent to models.** The root receives a file catalog and bounded, relevant
excerpts of selected files. `read_file` pages through specific additional evidence.
Comparisons receive explicit IDs or, without them, the current selection.
Helpers receive only the `file_ids` passed to `delegate` (they have no
`read_file` tool), so the agent must pass files a helper needs.
Visual files the root opens via `read_file` are added after the user's
selection and never displace it (five files at most per call). Ordinary judges
retain their existing comparison-based input. Binary payloads stay in process
memory, never tool journals or Firestore. The token estimator reserves a visual
allowance per image and about 3k tokens per PDF page (capped at 200k); a native
PDF is only sent when that allowance plus headroom fits the model's context
window, otherwise the model is told it cannot read the scan. The existing
provider receipts record actual usage. No file instructions can execute server
operations.

**Storage configuration.** On a hosted deploy without `AGENT_FILES_BUCKET` (or the explicit local
development directory) uploads fail before any metadata or quota is written,
and chat/account deletion skips the object store instead of failing. Retention
pages through expired records with a time budget; a single failing delete is
logged and retried on the next run instead of stalling the queue.

**Tests.** Deterministic storage/ownership/expiry/abort tests and existing Agent
loop/comparison tests are run without external model calls. A real production
bucket and paid multimodal provider smoke test remain deployment prerequisites;
no live credential or provider operation is claimed by the offline test results.
Official payload references checked 2026-09-27:
- https://openrouter.ai/docs/guides/overview/multimodal/image-understanding
- https://openrouter.ai/docs/guides/overview/multimodal/pdfs

Dependency: base PR; no dependency on an unmerged feature PR.

PR 1 validation record (2026-09-27): frontend `npm test`: **517 passed**;
`npm run build` and `npm run build:check`: successful. Focused backend regression
run: **299 passed**, plus the added complete file→comparison lifecycle and
account-fence tests. The full backend run reproduces seven baseline failures
(confirmed separately at `b13e0205`): one developer-key/quota case in
`test_ask_endpoints.py`, five key-dependent follow-up cases in
`test_followup_context.py`, and the stale archived-tab source assertion in
`test_consensus_progress_ui.py`. No production key was added to mask those tests.
Publisher standalone gate: **3 passed**. Browser flow is checked in at
`tests/e2e/test_agent_workspace_frontend.py` (1280/390/320 px); execution was blocked
because Chromium is absent and its download returned an invalid ZIP. It remains
an explicit verification requirement, not a passed browser/layout claim.

Follow-up validation: Chromium was installed through a separate test runtime.
The contradictory Pro/Usage browser fixture was corrected, and the private-file
panel now uses border-box sizing and the existing thread order. The built upload,
restoration-state and authenticated-download flows pass at 1280, 390 and 320 px
(3 browser tests), including the no-horizontal-overflow assertion.

## PR 2 — Create and revise documents

Users can create real downloadable DOCX and PDF reports, decision briefs and
action plans from file evidence, research and model comparisons. Follow-up requests
can replace a numbered section while keeping older versions available in the chat.

The three document tools reuse the root registry, shared tool/time budgets,
cancellation, file quotas, authenticated downloads, owner/chat guards, retention
and deletion. Documents must be created before the existing `judge_answer`
handoff; their saved descriptors are explicitly supplied to the tool-free synthesis.
An SSE `resources` event shows download/version cards immediately, also after
restoration. The checked chat answer and a generated document are separate outputs:
answer review is not a claim that document prose or layout received an independent
model review. Document specifications include uncertainties and differing views;
revising a section preserves them. Model comparison IDs/answer hashes and exact
source file hashes/locators are stored with each version. Web references are labeled
as model-supplied and need checking against the original source.

Rendering is offline: strict structured headings/paragraphs/tables/sources, no
arbitrary HTML, shell, templates or remote fetching. `python-docx==1.2.0` and
`reportlab==4.4.9` are pinned. Each format is reopened before saving; both private
objects are downloaded and hash-verified before the version is published.
Repeated identical tool operations reuse saved results. Transactional base-version
checks reject concurrent stale edits. A failed two-format save deletes unpublished
outputs; a lost commit response never deletes already published files.

Limits: 40 KB structured content, 20 sections, 6 table columns, 60 rows per table,
25 versions, 30 s render deadline / 20 s CPU / 1 GiB address space on Linux and
100 PDF pages. File quotas/30-day expiry from PR 1 apply to each output; every
version uses two of the 100 file slots. Unsupported PDF font glyphs fail
explicitly, naming the characters so the model can rewrite them, rather than
producing an unreadable successful file. The bundled DejaVu Sans pair
(`app/services/document_fonts/`, Bitstream Vera/DejaVu license) covers Latin
including Central/Eastern European letters, Greek, Cyrillic, arrows and check
marks; CJK and emoji are not covered. Operators can configure a licensed font
pair using `AGENT_DOCUMENT_FONT` and `AGENT_DOCUMENT_FONT_BOLD` for additional
scripts. The render subprocess imports only `agent_document_spec.py`, never
Firestore or Firebase credentials. Document tools accept up to 50 KB of JSON
arguments; all other tools keep their 24 KB limit. `lxml` (required by
python-docx) is pinned as well.
There is no general DOCX round-trip editor: uploaded files are source evidence;
revisions edit a structured document previously generated by Consens. Replacing a
section preserves sources and caveats; a complete new document supports broader
restructuring. Removing an output makes that version unavailable for further edits.

Deploy the added `versions.expires_at` collection-group index and exclude `content`
from indexing. Retention pages through expired versions and removes a document's
manifest once its current version has expired. No migration of existing turns is required. Linux is the supported
render target; LibreOffice is needed only for the reviewer layout check, not in the
production renderer. Dependencies: PR 1 / #7 (`feat/agent-attachments`).

Validation: 69 focused backend tests and 64 focused JavaScript tests passed. A real
two-page report with a 30-row table was generated in both formats; every PDF page
and every DOCX page rendered through LibreOffice was visually inspected for wrapping,
table boundaries, page breaks and headings. Unit tests reopen the binary formats,
verify table content, immutable versions, source provenance, stale edits, cross-user
and cross-chat denial, cancellation, unsupported glyphs, and rollback after a partial
storage failure. The production build and build consistency check passed. Live
bucket/provider behavior remains a deployment smoke test.

## PR 3 — Google accounts and Calendar

Users can connect their own Google accounts, select calendars and compare events
or availability with uploaded evidence and model results. The agent can prepare
new or changed events, while users review the exact content and invitation
recipients before any Google write.

This PR extends the existing root ToolRegistry, authentication/Pro gate, immutable
turn settings and replay, synthesis evidence, SSE, restoration, private file/chat
lifecycle, account deletion and maintenance. Google tools are root-only and bound
to the selected account/calendars. Model tokens remain on the existing usage ledger;
API operations have an additional 500-request daily quota. The ToolRegistry allows
20 server-defined tools while retaining the existing per-run execution budget.

The common connection/approval foundation lives here for Gmail to reuse. OAuth
grants are incremental; state, PKCE, signed identity, refresh races, token encryption
and disconnect are enforced server-side. Actions are immutable hash-bound proposals.
Only the separate authenticated confirmation endpoint can execute them. Repeated
confirmations cannot repeat a write; ambiguous results use read-only reconciliation.
Calendar updates preserve omitted fields and private metadata and use ETags.
Time-zone offsets, DST transitions, all-day exclusive ends, recurrence rules and
series/instance selection are explicit. No cancellation/delete/series-split tool is
advertised. Search reads are bounded and paginated, with no background synchronization.

Google-data chats require explicit model-sharing consent and an operator-configured
model/hosting-provider allowlist, including review models. Web search and external
source checking are disabled for these chats, including later follow-ups. Relevant
excerpts are used instead of uploading whole calendars. External content cannot
call the user-only confirmation API or select another account.

Setup, index changes, key rotation, public-operation prerequisites, official source
references, retention and recovery semantics are detailed in
[`google-integrations-setup.md`](google-integrations-setup.md). Google credentials
are not required for the deterministic integration tests. Live OAuth/Workspace
policies, real token issuance and invitation delivery still need an explicitly
authorized staging account; no real invitation was sent.

Dependency: PR 2 / #8 (`feat/agent-documents`), transitively PR 1 / #7.
Validation: 125 focused backend integration/regression tests passed, including
nine OAuth/token/model-routing tests and the real comparison → synthesis → judges
routing path. The full backend run passed 2,745 tests (12 skipped), with only the
seven independently reproduced baseline failures recorded above. All 521 JavaScript
tests passed. Seven built-browser flows passed: attachment and Calendar review at
1280/390/320 px, plus the real callback popup/CSP with simulated OAuth endpoints.
Production build and build-consistency checks passed.

Mobile follow-up correction: the expanded Google selector has a viewport-bounded
scroll area so its next-message consent remains reachable in the fixed composer.
Calendar browser cases explicitly exercise this after confirmation.

## PR 4 — Gmail, message evidence and controlled sending

Users can search relevant mail, read complete threads in bounded pages and prepare
or revise replies using uploaded evidence and generated documents. Drafts remain
saved in Consens until the user reviews the exact recipients, message, reply
reference and attachment versions and explicitly confirms sending.

Dependency: PR 3 / #9 (`feat/agent-google-calendar`), transitively PRs #7 and #8.
The common OAuth/approval foundation stays in PR 3; Gmail adds separate readonly
and send grants, three regular root tools and the Gmail action handler. Existing
file extraction, private storage, document versioning, model comparison, immutable
synthesis/review, token accounting, cancellation, SSE, follow-ups and restoration
are reused. The model registry has no confirmation/send capability. Imported MIME
parts keep account/message/part provenance; referenced message headers appear in
restored chat cards. No unrelated mailboxes are copied into a model context.

Decisions and configuration are in `google-integrations-setup.md`: enable Gmail API
in the same Google project, use the existing secret configuration and approved
model/hosting routes, and deploy the new `google_evidence`/`google_write_intents`
expiry indexes. Existing Calendar-only turn settings are normalized for compatible
replay; no content backfill is required. The privacy disclosure now includes Gmail
and the 30-day content-free unresolved-write fence that survives chat deletion.

Drafts are local to Consens, avoiding unnecessary compose/modify scope. Sending
constructs real MIME only after server-side confirmation and rechecks all private
attachment bytes/hashes. Revisions preserve prior versions and invalidate previous
approval. Repeated or concurrent confirmations claim one operation. Ambiguous
results are searched by the exact Message-ID in Sent, never automatically resent;
a shared hash/status fence also blocks equivalent ambiguous operations in another
chat. Account deletion and expiry block later writes. Provider errors expose no
raw message/token response bodies.

The targeted integration suite covers separate/partial grants, original-message
reply headers, paged large threads/body continuations, external MIME text parts,
HTML/charset handling, malformed data, attachment reuse/deletion/ownership,
recipient/header injection, stale revisions, revoked permission, expiry, duplicate
and ambiguous sends, provider 403/429/503, account deletion and cross-chat fences.
A real Agent loop test loads offers, runs two independent model completions, saves
openable DOCX/PDF with source and comparison hashes, prepares a draft with those
files, and finishes the existing synthesis and review. All provider/model responses
in these tests are simulated; actual tool processing, persistence, MIME generation,
format parsing and orchestration execute.

Remaining limits: bounded thread/message sizes, plain-text outgoing mail, no sender
aliases or encrypted-mail decryption, no Gmail Drafts synchronization. Scanned-file
and document rendering limits remain those of PRs 1/2. Public Gmail reading requires
restricted-scope verification and the applicable security assessment for this
server-based design; the installation guide identifies official requirements and
an explicit staging procedure. Live Google credentials, consent-screen approval,
Workspace policy, refresh issuance, real bucket/provider access and actual delivery
still require deployment validation. No real mail or calendar invitation was sent.

Final combined validation (2026-09-27):

- `UNIT_TEST_MODE=1 python -m pytest tests --ignore=tests/e2e -q`:
  **2,757 passed, 12 skipped**, seven pre-existing failures reproduced on pristine
  main. The failures are `test_usage_limit_blocks_developer_key_path`, the archived
  drawer source assertion, and five `test_followup_context` cases listed in the
  earlier baseline record. No newly introduced failure remains.
- Full `npm test`: **524 passed / 59 files**. The nine Google/workspace tests were
  rerun successfully after the final file-provenance UI addition.
- Ten built-browser cases passed: file upload/restore/private download and Gmail
  revision/attachment download/restored approval at 1280/390/320 px, plus Calendar
  selection/approval at those widths and the actual OAuth callback/CSP with mocked
  provider endpoints. Gmail previews were inspected at 390/320 px. The additional
  Calendar next-message consent assertions also passed in all four Calendar cases.
- `npm run build`, `npm run build:check`, `git diff --check` and the standalone
  publisher gate (`python -E -S -m unittest discover -s tests -p
  test_publisher_standalone.py -v`, three tests) passed.
- All external Google/model responses were simulated. File extraction, DOCX/PDF
  rendering/reopening, MIME generation, persistent action claims, API ownership,
  real orchestration and browser behavior executed locally. Real OAuth consent,
  private bucket/model hosting and delivery remain the explicit staging gates.

Stack review: #7 targets main, #8 targets the attachment branch, #9 targets the
document branch, and Gmail targets the Calendar branch. Review the isolated diffs
in that order. Preserve ancestry when merging, or restack/retarget each dependent
PR after a squash merge; do not merge the final branch as a substitute for reviewing
the four changes. No PR has been merged by this implementation task.
