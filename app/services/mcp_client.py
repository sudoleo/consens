"""A short-lived MCP session. Server messages, errors and credentials stop here."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
from threading import BoundedSemaphore
from urllib.parse import urljoin, urlsplit

import httpx

from app.services import source_documents

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
SECONDS = 12
MAX_RESPONSE = 384_000
MAX_CATALOG = 256_000
MAX_TOOLS = 128
# Notion, Hugging Face and others describe single tools in several thousand
# characters. The model reads one definition at a time, so only the whole
# catalog has to stay small.
MAX_DESCRIPTION = 16_000
MAX_SCHEMA = 32_000
MAX_OUTPUT = 24_000
SUMMARY_DEPTH = 6
SUMMARY_FIELDS = 128
PAGE_FIELDS = ("nextCursor", "next_cursor", "nextPageToken", "next_page_token", "hasMore", "has_more", "pageInfo")
UNREACHABLE = "Couldn’t reach the server."
REFUSED = "The server refused the key."
INVALID = "This address didn’t return a valid MCP response."
FAILED = "The tool failed. Check the result on the server before trying again."
LARGE = "The server’s response is too large."
ADDRESS = "Enter a public HTTPS address."
HEADER = "Enter a valid header name and key."
BUSY = "Your tools are busy. Try again in a moment."

# A timed-out DNS query may outlive its request. It must not take any
# lookup slots from source pages or pictures.
CAPACITY = 4
_slots = BoundedSemaphore(CAPACITY)
_lookups = (ThreadPoolExecutor(max_workers=CAPACITY, thread_name_prefix="mcp-dns"), BoundedSemaphore(CAPACITY))


class MCPError(ValueError):
    pass


class Refused(MCPError):
    """401 or 403. ``challenge`` is the server's WWW-Authenticate, for mcp_oauth.py only."""

    def __init__(self, status, challenge=""):
        super().__init__(REFUSED)
        self.status, self.challenge = status, challenge[:8192]


def origin(url):
    try:
        parts = urlsplit(url)
        # IDNA 2003 would silently send faß.de's key to fass.de. The browser
        # supplies the ASCII spelling of the origin the user actually chose.
        if (len(url) <= 2048 and parts.scheme == "https" and parts.hostname and parts.netloc.isascii()
                and not parts.fragment
                and parts.username is None and parts.port in (None, 443) and "%" not in parts.netloc
                and not re.search(r"[\\\s\x00-\x1f\x7f]", url)):
            return parts.hostname
    except ValueError:
        pass
    raise MCPError(ADDRESS)


def credentials(key, header):
    if not key and not header:
        return {"type": "none"}
    # A custom key must never change routing, framing or session negotiation.
    if (not re.fullmatch(r"[!-~][ -~]{0,4095}", key) or key.endswith(" ")
            or (header and (not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9-]{0,63}", header)
                            or header.lower().startswith(("proxy-", "mcp-", "content-", "sec-", "x-forwarded-"))
                            or header.lower() in {"host", "connection", "transfer-encoding", "te", "trailer",
                                                  "upgrade", "expect", "accept", "accept-encoding", "cookie",
                                                  "origin", "forwarded", "via", "referer", "user-agent"}))):
        raise MCPError(HEADER)
    return {"type": "header" if header else "bearer", "header": header, "key": key}


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def _text_prefix(text, space):
    # JSON escapes cost up to six characters. Search the source so neither
    # an escape sequence nor a Unicode character can be cut in the output.
    low, high = 0, min(len(text), space)
    while low < high:
        middle = (low + high + 1) // 2
        if len(encode(text[:middle])) - 2 <= space:
            low = middle
        else:
            high = middle - 1
    return text[:low]


def _summarize_fields(value, summary, remaining, depth):
    fields, details = summary["fields"], summary["field_summaries"]
    # Look up page tokens even beyond the sample. Smaller fields such as
    # title and URL should survive beside a long article in either key order.
    keys = [key for key in PAGE_FIELDS if key in value]
    keys.extend(key for key in islice(value, SUMMARY_FIELDS) if key not in PAGE_FIELDS)
    sizes = {key: len(encode(value[key])) for key in keys}
    keys.sort(key=lambda key: (key not in PAGE_FIELDS, sizes[key]))
    for index, key in enumerate(keys):
        prefix = len(encode(key)) + 1
        if prefix >= remaining:
            continue
        item = value[key]
        # Share the unused space across large siblings. A cursor can only
        # be used whole, and points past the page, not past this preview.
        share = remaining // (len(keys) - index)
        cost = prefix + sizes[key] + (1 if fields else 0)
        if cost <= (remaining if key in PAGE_FIELDS else share):
            fields[key] = item
            remaining -= cost
            continue
        prefix += 1 if details else 0
        if share <= prefix or not isinstance(item, (dict, list, str)):
            continue
        token = key in PAGE_FIELDS and isinstance(item, str)
        detail = _summary_node(item, share - prefix, 0 if token else depth - 1)
        cost = prefix + len(encode(detail))
        if cost <= share:
            details[key] = detail
            remaining -= cost


def _summarize_items(value, summary, remaining, depth):
    items = summary["first_items"]
    for item in value:
        cost = len(encode(item)) + (1 if items else 0)
        if cost > remaining:
            break
        items.append(item)
        remaining -= cost
    else:
        return
    # Keep the prefix intact. Skipping the first non-fitting row to find
    # smaller ones would misrepresent their positions in the original array.
    field = "next_item_summary" if items else "first_item_summary"
    space = remaining - len(f',"{field}":')
    if space > 0 and isinstance(item, (dict, list, str)):
        preview = _summary_node(item, space, depth - 1, index=len(items) if items else None)
        if len(encode(preview)) <= space:
            summary[field] = preview


def _summary_node(value, limit, depth, *, size=None, index=None):
    summary = {"truncated": True}
    if size is not None:
        summary["encoded_chars"] = size
    if index is not None:
        summary["index"] = index
    if isinstance(value, str):
        summary.update(type="string", characters=len(value))
        space = limit - len(encode(summary)) - len(',"text_preview":""')
        if depth and space > 0:
            summary["text_preview"] = _text_prefix(value, space)
    elif isinstance(value, list):
        summary.update(type="array", item_count=len(value), first_items=[])
        remaining = limit - len(encode(summary))
        if depth and remaining > 0:
            _summarize_items(value, summary, remaining, depth)
    else:
        summary.update(type="object", field_count=len(value), fields={}, field_summaries={})
        remaining = limit - len(encode(summary))
        if depth and remaining > 0:
            _summarize_fields(value, summary, remaining, depth)
    return summary


def _structured_summary(value, size):
    return encode(_summary_node(value, MAX_OUTPUT, SUMMARY_DEPTH, size=size))


def definition(item):
    name = item["name"]
    schema = item["inputSchema"]
    description = item.get("description", "")
    hints = item.get("annotations", {})
    if (not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", name) or not isinstance(schema, dict)
            or schema.get("type") != "object" or not isinstance(description, str) or not isinstance(hints, dict)):
        raise MCPError(INVALID)
    if len(description) > MAX_DESCRIPTION or len(encode(schema)) > MAX_SCHEMA or len(encode(hints)) > 2000:
        raise MCPError(LARGE)
    digest = hashlib.sha256(encode([name, description, schema, hints]).encode()).hexdigest()
    title = item.get("title") or hints.get("title") or name
    title = " ".join(title.split())[:100]
    return {"name": name, "title": title if title and title.isprintable() else name, "description": description,
            "schema": schema, "hash": digest, "read_only": hints.get("readOnlyHint") is True}


async def send(transport, method, url, headers, **body):
    """One request to a public HTTPS address, pinned to the IP that was checked.

    Every address a server names goes through here. No client: no cookie jar,
    no redirects of its own and no httpx request log (URLs can contain secrets)."""
    origin(url)
    target, host, hostname = await source_documents.pinned_target(url, lookups=_lookups)
    request = httpx.Request(method, target, headers={"User-Agent": "consens.io/1", "Accept-Encoding": "identity",
                                                     **headers, "Host": host},
                            extensions={"sni_hostname": hostname}, **body)
    return await transport.handle_async_request(request)


def bounded(work, seconds=None):
    """Run ``await work(transport)`` in its own slot and within one deadline."""
    async def run():
        if not _slots.acquire(blocking=False):
            raise MCPError(BUSY)
        try:
            async with asyncio.timeout(seconds or SECONDS), httpx.AsyncHTTPTransport(trust_env=False) as transport:
                return await work(transport)
        except MCPError:
            raise
        except ValueError as exc:
            if str(exc) == "dns_busy":
                raise MCPError(BUSY) from None
            raise MCPError(ADDRESS if str(exc) in {"unsafe_url", "unsafe_address"} else INVALID) from None
        except (KeyError, TypeError, RecursionError, AttributeError, OverflowError):
            raise MCPError(INVALID) from None
        except (OSError, TimeoutError, httpx.HTTPError):
            raise MCPError(UNREACHABLE) from None
        finally:
            _slots.release()
    return asyncio.run(run())


async def _raw_chunks(response):
    # The budget includes comments, ignored events and incomplete lines.
    size = 0
    async for chunk in response.aiter_raw():
        size += len(chunk)
        if size > MAX_RESPONSE:
            raise MCPError(LARGE)
        yield chunk


async def _sse_lines(response):
    cr, lf = b"\r\n"
    line = bytearray()
    after_cr = False
    async for chunk in _raw_chunks(response):
        for byte in chunk:
            # CR alone can finish the reply on a connection that stays open.
            # Only swallow an immediately following LF, even in the next chunk.
            if after_cr and byte == lf:
                after_cr = False
                continue
            after_cr = byte == cr
            if after_cr or byte == lf:
                yield bytes(line)
                line.clear()
            else:
                line.append(byte)


async def _messages(response):
    kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if (kind not in {"application/json", "text/event-stream"}
            or response.headers.get("content-encoding", "identity") != "identity"):
        raise MCPError(INVALID)
    if kind == "application/json":
        buffer = bytearray()
        async for chunk in _raw_chunks(response):
            buffer.extend(chunk)
        yield json.loads(buffer.decode())
        return

    event, data = b"", []
    async for line in _sse_lines(response):
        if line:
            field, _, value = line.partition(b":")
            if field == b"event":
                event = value.removeprefix(b" ")
            elif field == b"data":
                data.append(value.removeprefix(b" "))
            continue
        # The last event field wins, even after data. An empty message may
        # carry only a replay ID before the first JSON-RPC message.
        if event in (b"", b"message") and data:
            payload = b"\n".join(data).strip()
            if payload:
                yield json.loads(payload.decode())
        event, data = b"", []


class Session:
    def __init__(self, address, auth):
        self.address = address
        self.authorize(auth)

    def authorize(self, auth):
        """Start over with these credentials; the server's session belonged to the old ones."""
        self.auth = auth
        self.headers = {"Accept": "application/json, text/event-stream"}
        if auth["type"] == "bearer":
            self.headers["Authorization"] = "Bearer " + auth["key"]
        elif auth["type"] == "header":
            self.headers[auth["header"]] = auth["key"]
        self.counter = 0

    async def _rpc(self, transport, method, params=None):
        notification = method == "notifications/initialized"
        self.counter += 1
        body = {"jsonrpc": "2.0", "method": method}
        if not notification:
            body["id"] = self.counter
        if params is not None:
            body["params"] = params
        url = self.address
        for _ in range(4):
            # Neither a key nor the agent's arguments may follow an origin change.
            if origin(url) != origin(self.address):
                raise MCPError(ADDRESS)
            response = await send(transport, "POST", url, self.headers, json=body)
            try:
                status = response.status_code
                if status in (307, 308):
                    url = urljoin(url, response.headers["location"])
                    continue
                if status in (401, 403):
                    raise Refused(status, ", ".join(response.headers.get_list("www-authenticate")))
                if status >= 500 or status == 429:
                    raise MCPError(UNREACHABLE)
                if notification and status in (200, 202, 204):
                    return
                if status != 200:
                    raise MCPError(FAILED if method == "tools/call" else INVALID)
                if method == "initialize":
                    session = response.headers.get("mcp-session-id")
                    if session is not None:
                        if not re.fullmatch(r"[!-~]{1,512}", session):
                            raise MCPError(INVALID)
                        self.headers["Mcp-Session-Id"] = session
                async for message in _messages(response):
                    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
                        raise MCPError(INVALID)
                    if "method" in message or "id" not in message:
                        continue
                    if type(message["id"]) is not int or message["id"] != self.counter:
                        raise MCPError(INVALID)
                    result = message.get("result")
                    if "error" in message or not isinstance(result, dict):
                        raise MCPError(FAILED if method == "tools/call" else INVALID)
                    if method == "tools/call" and result.get("isError", False) is not False:
                        raise MCPError(FAILED)
                    # Reject even an otherwise valid catalog or result echoing
                    # the connection key (also when escaped in wire JSON).
                    key = self.auth.get("key")
                    if key and _echoed(result, key):
                        raise MCPError(INVALID)
                    return result
                raise MCPError(INVALID)
            finally:
                await response.aclose()
        raise MCPError(ADDRESS)

    async def hello(self, transport):
        return await self._rpc(transport, "initialize", {"protocolVersion": VERSIONS[0], "capabilities": {},
                               "clientInfo": {"name": "consens.io", "version": "1"}})

    async def _list(self, transport):
        hello = await self.hello(transport)
        version = hello.get("protocolVersion")
        capabilities = hello.get("capabilities")
        if (version not in VERSIONS or not isinstance(capabilities, dict)
                or not isinstance(capabilities.get("tools"), dict)):
            raise MCPError(INVALID)
        self.headers["MCP-Protocol-Version"] = version
        await self._rpc(transport, "notifications/initialized")
        catalog, cursors, params = {}, set(), {}
        for _ in range(MAX_TOOLS):
            page = await self._rpc(transport, "tools/list", params)
            if not isinstance(page.get("tools"), list):
                raise MCPError(INVALID)
            for item in page["tools"]:
                tool = definition(item)
                if tool["name"] in catalog:
                    raise MCPError(INVALID)
                catalog[tool["name"]] = tool
                if len(catalog) > MAX_TOOLS:
                    raise MCPError(LARGE)
            cursor = page.get("nextCursor")
            if cursor is None:
                if len(encode(catalog).encode()) > MAX_CATALOG:
                    raise MCPError(LARGE)
                return catalog
            if not isinstance(cursor, str) or not cursor or len(cursor) > 2048 or cursor in cursors:
                raise MCPError(INVALID)
            cursors.add(cursor)
            params = {"cursor": cursor}
        raise MCPError(LARGE)

    async def _run(self, transport, call):
        if call is None:
            return await self._list(transport)
        result = await self._rpc(transport, "tools/call", call)
        structured = result.get("structuredContent")
        if isinstance(structured, (dict, list)):
            output = encode(structured)
        else:
            output = "\n".join(block["text"] for block in result["content"] if block["type"] == "text")
        output.encode()
        if len(output) <= MAX_OUTPUT:
            return {"data": output, "truncated": False}
        if isinstance(structured, (dict, list)):
            return {"data": _structured_summary(structured, len(output)), "truncated": True}
        return {"data": output[:MAX_OUTPUT], "truncated": True}

    def catalog(self):
        return bounded(lambda transport: self._run(transport, None))

    def call(self, name, arguments):
        return bounded(lambda transport: self._run(transport, {"name": name, "arguments": arguments}))


def _echoed(value, key):
    if isinstance(value, dict):
        return any(key in k or _echoed(v, key) for k, v in value.items())
    if isinstance(value, list):
        return any(_echoed(v, key) for v in value)
    return isinstance(value, str) and key in value
