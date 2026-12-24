"""Validierung und Aufbereitung von Datei-Anhängen (PDF/Word/Text/Bilder) für die Provider-Requests."""
from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import logging
import re
import threading
import zipfile
from collections import OrderedDict
from fastapi import HTTPException

from app.core.observability import safe_exception
from app.services import image_decode

logger = logging.getLogger(__name__)

MAX_ATTACHMENTS = 2
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024  # 5 MB pro Datei (Eingang)
MAX_ATTACHMENT_BASE64_CHARS = 4 * ((MAX_ATTACHMENT_BYTES + 2) // 3)

# Was nach der Aufbereitung noch an die Provider gehen darf. Ein Anhang geht
# an bis zu sechs Familien GLEICHZEITIG raus und base64 legt ein Drittel
# obendrauf: aus 5 MB werden 40 MB Ausgang plus die Bildtokens in jedem der
# sechs Prompts. Deshalb wird jedes Bild auf Providergroesse gebracht
# (shrink_image) und ein grosses PDF geht nur noch als extrahierter Text raus.
IMAGE_MAX_EDGE = 1568           # laengste Kante nach dem Verkleinern
IMAGE_TARGET_BYTES = 900_000    # Zielgroesse der Neukodierung
IMAGE_JPEG_QUALITIES = (85, 70, 55)
MAX_IMAGE_BYTES = 1_500_000     # harte Grenze NACH dem Verkleinern
IMAGE_MAX_PIXELS = 40_000_000   # Schutz vor kleinen Dateien mit riesiger Dekodierung
# Every format but JPEG decodes whole: 20 MP are 80 MB as RGBA, in the one
# server process, and a few KB of zeros can claim them. One such decode at a
# time; a picture below the free size (a 4K screenshot) never waits.
IMAGE_MAX_PIXELS_DECODED = 20_000_000
IMAGE_FREE_DECODE_PIXELS = 9_000_000
PDF_NATIVE_MAX_BYTES = 2 * 1024 * 1024
MAX_ATTACHMENT_TOTAL_BYTES = 6 * 1024 * 1024
MAX_PDF_EXTRACT_CHARS = 24000
MAX_TEXT_EXTRACT_CHARS = 24000
MAX_DOCX_ENTRIES = 256
MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES = 8 * 1024 * 1024
MAX_DOCX_COMPRESSION_RATIO = 100

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TEXT_MIME = "text/plain"

ALLOWED_ATTACHMENT_MIMES = {
    "application/pdf",
    DOCX_MIME,
    TEXT_MIME,
    "image/png",
    "image/jpeg",
    "image/webp",
}

IMAGE_MIMES = {"image/png", "image/jpeg", "image/webp"}

ATTACHMENT_TYPES_LABEL = "PDF, Word (.docx), text (.txt/.md/.csv), PNG, JPG, WebP"

# Der Browser meldet für dieselbe Textdatei je nach Betriebssystem
# "text/markdown", "text/csv" oder gar nichts. Der Lauf selbst stört sich nicht
# daran (dort entscheiden die BYTES, siehe _sniff_mime), die Metadaten kommen
# aber als Client-Angabe an. Ohne diese Tabelle fiel eine .csv still aus dem
# Bookmark heraus, obwohl der Lauf mit ihr funktioniert hat.
ATTACHMENT_MIME_ALIASES = {
    "text/markdown": TEXT_MIME,
    "text/x-markdown": TEXT_MIME,
    "text/csv": TEXT_MIME,
    "application/csv": TEXT_MIME,
    "image/jpg": "image/jpeg",
}


def normalize_attachment_mime(raw) -> str | None:
    """Client-MIME auf einen der erlaubten Typen bringen (sonst None)."""
    mime = str(raw or "").split(";", 1)[0].strip().lower()
    mime = ATTACHMENT_MIME_ALIASES.get(mime, mime)
    return mime if mime in ALLOWED_ATTACHMENT_MIMES else None


_AGENT_FILE_ID = re.compile(r"[a-f0-9]{32}")


def normalize_attachment_meta(raw) -> list[dict]:
    """Anhang-Angaben auf reine Metadaten reduzieren (Name/Typ/Größe).

    Dateidaten werden bewusst verworfen: in Firestore landen nie Datei-Bytes
    (Dokument-Limit 1 MiB, Kosten). Was bleibt, ist das, was eine gespeicherte
    Frage über ihre Anhänge erzählen können muss.
    """
    if not isinstance(raw, list):
        return []

    normalized = []
    for item in raw:
        if len(normalized) >= MAX_ATTACHMENTS:
            break
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:200]
        mime = normalize_attachment_mime(item.get("mime"))
        if not name or not mime:
            continue
        try:
            size = max(0, int(item.get("size") or 0))
        except (TypeError, ValueError):
            size = 0
        entry = {"name": name, "mime": mime, "size": size}
        # Agent uploads are stored per chat, so their message keeps the private
        # file ID (owner-bound on every request) for preview and download.
        file_id = item.get("id")
        if isinstance(file_id, str) and _AGENT_FILE_ID.fullmatch(file_id):
            entry["id"] = file_id
        warnings = item.get("warnings")
        if isinstance(warnings, list):
            kept = [str(w)[:300] for w in warnings if isinstance(w, str) and w.strip()][:5]
            if kept:
                entry["warnings"] = kept
        # A file picked from Google Drive keeps saying so on its message: the
        # chat it was sent in follows the Google rules from then on.
        origin = item.get("origin")
        if (item.get("kind") == "drive_file" or item.get("source") == "google_drive"
                or (isinstance(origin, dict) and origin.get("source") == "google_drive")):
            entry["source"] = "google_drive"
        normalized.append(entry)
    return normalized

# Provider, die Bilder bzw. PDFs nativ als Content-Block verarbeiten können.
# Alle anderen erhalten einen Text-Fallback (PDF-Extraktion bzw. Hinweis).
PROVIDER_IMAGE_SUPPORT = {
    "openai", "anthropic", "gemini", "grok", "kimi", "glm", "meta", "qwen",
    "xiaomi", "mistral",
}
# Meta steht bewusst nicht hier: Muse Ember und Spark 1.3 verarbeiten PDFs
# nativ, das waehlbare Muse Glimmer 30B nur Text und Bilder. Bis die
# PDF-Faehigkeit wie bei Anhaengen auf Modellebene aufgeloest wird, bekommt die
# ganze Familie den Text-Fallback (PDF-Extraktion) statt eines Blocks, den
# Glimmer ablehnt.
# Qwen ebenso: Qwen3.8 27B und Qwen4 Max lesen Text, Bilder und Video, keine PDFs.
# MiMo V2.6 Flash/Pro ebenso (dazu Audio, das die App nicht anhaengt).
# Mistral ebenso: Small 2603 liest nur Text und Bilder, nur Medium 3.5 Dateien.
PROVIDER_PDF_SUPPORT = {"openai", "anthropic", "gemini"}

_DOCX_ALLOWED_EXACT = {"[Content_Types].xml"}
_DOCX_ALLOWED_PREFIXES = ("_rels/", "docProps/", "word/", "customXml/")


class InvalidDocx(ValueError):
    pass


class ImagePixelLimitExceeded(ValueError):
    pass


def _validate_docx_archive(raw: bytes) -> zipfile.ZipInfo:
    """Validate the ZIP directory without expanding attacker-controlled data."""
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            if not entries or len(entries) > MAX_DOCX_ENTRIES:
                raise InvalidDocx("invalid entry count")
            total_uncompressed = 0
            document_info = None
            for info in entries:
                name = info.filename
                normalized_parts = name.replace("\\", "/").split("/")
                if (
                    not name
                    or name.startswith(("/", "\\"))
                    or "\\" in name
                    or ".." in normalized_parts
                    or (
                        name not in _DOCX_ALLOWED_EXACT
                        and not name.startswith(_DOCX_ALLOWED_PREFIXES)
                    )
                ):
                    raise InvalidDocx("unexpected ZIP entry")
                if info.flag_bits & 0x1:
                    raise InvalidDocx("encrypted ZIP entries are not allowed")
                if info.is_dir():
                    continue
                if info.file_size > MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES:
                    raise InvalidDocx("ZIP entry expansion exceeds budget")
                total_uncompressed += info.file_size
                if total_uncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES:
                    raise InvalidDocx("DOCX expansion exceeds total budget")
                if info.file_size:
                    if info.compress_size <= 0:
                        raise InvalidDocx("invalid compressed size")
                    if info.file_size / info.compress_size > MAX_DOCX_COMPRESSION_RATIO:
                        raise InvalidDocx("ZIP compression ratio exceeds budget")
                if name == "word/document.xml":
                    document_info = info
            if document_info is None:
                raise InvalidDocx("word/document.xml is missing")
            return document_info
    except InvalidDocx:
        raise
    except (OSError, zipfile.BadZipFile, zipfile.LargeZipFile) as exc:
        raise InvalidDocx("invalid DOCX ZIP") from exc


def _sniff_mime(raw: bytes) -> str | None:
    if raw.startswith(b"%PDF"):
        return "application/pdf"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw.startswith(b"PK\x03\x04") and _is_docx(raw):
        return DOCX_MIME
    if _looks_like_text(raw):
        return TEXT_MIME
    return None


def _is_docx(raw: bytes) -> bool:
    """DOCX ist ein ZIP mit word/document.xml — andere ZIPs (xlsx, pptx, ...)
    werden bewusst nicht akzeptiert."""
    try:
        _validate_docx_archive(raw)
        return True
    except InvalidDocx:
        return False


def _looks_like_text(raw: bytes) -> bool:
    """.txt/.md/.csv in the encodings agent_file_extract.decode_text reads."""
    from app.services.agent_file_extract import decode_text
    text = decode_text(raw)
    return bool(text and text.strip())


_whole_decodes = image_decode.whole_decodes


def shrink_image(raw: bytes, mime: str) -> tuple[bytes, str]:
    """Bild auf Providergroesse bringen: laengste Kante ``IMAGE_MAX_EDGE``,
    Zielgroesse ``IMAGE_TARGET_BYTES``.

    Kleine Bilder bleiben unangetastet -- ein Screenshot soll seine
    PNG-Schaerfe behalten. Alles darueber wird skaliert und als JPEG neu
    kodiert: ein 4-MB-Handyfoto traegt bei 1568 px keine Information weniger,
    kostet aber ein Vielfaches, weil es in JEDEN der sechs Prompts geht.

    Bei jedem Fehler (kein Pillow, kaputte Datei, Decompression Bomb) bleibt
    das Original stehen; die Groessenpruefung im Aufrufer faengt es dann ab --
    lieber eine ehrliche Absage als ein stiller Riesen-Upload.
    """
    try:
        from PIL import Image
    except ImportError:  # pragma: no cover - Pillow fehlt nur in Alt-Umgebungen
        logger.warning("Pillow is not installed; image attachments are not shrunk.")
        return raw, mime

    try:
        source = Image.open(io.BytesIO(raw))
    except Image.DecompressionBombError as exc:
        raise ImagePixelLimitExceeded("image pixel budget exceeded") from exc
    except Exception as exc:
        logger.info("Image attachment could not be decoded category=%s", safe_exception(exc))
        return raw, mime

    width, height = source.width, source.height
    # A JPEG decodes already reduced (draft, below); every other format
    # decodes whole, four bytes a pixel, in the one server process.
    reduced = image_decode.is_jpeg(source)
    if not image_decode.fits(source, IMAGE_MAX_PIXELS, IMAGE_MAX_PIXELS_DECODED):
        source.close()
        raise ImagePixelLimitExceeded("image pixel budget exceeded")

    whole = image_decode.held_bytes(source) > image_decode.FREE_BYTES if reduced else width * height > IMAGE_FREE_DECODE_PIXELS
    with _whole_decodes if whole else contextlib.nullcontext():
        try:
            if reduced:
                image_decode.draft(source, (IMAGE_MAX_EDGE, IMAGE_MAX_EDGE))
            source.load()
        except Image.DecompressionBombError as exc:
            source.close()
            raise ImagePixelLimitExceeded("image pixel budget exceeded") from exc
        except Exception as exc:
            source.close()
            logger.info("Image attachment could not be decoded category=%s", safe_exception(exc))
            return raw, mime

        with source:
            # The picture as it was sent decides, not the reduced decode.
            if max(width, height) <= IMAGE_MAX_EDGE and len(raw) <= IMAGE_TARGET_BYTES:
                return raw, mime

            image = source
            ratio = IMAGE_MAX_EDGE / max(image.size)
            if ratio < 1:
                image = image.resize(
                    (max(1, round(image.width * ratio)), max(1, round(image.height * ratio))),
                    Image.LANCZOS,
                )

            # JPEG kennt keinen Alphakanal. Fuer das Modell zaehlt das sichtbare
            # Bild, also kommt die Transparenz auf Weiss.
            if image.mode in ("RGBA", "LA", "P"):
                image = image.convert("RGBA")
                flattened = Image.new("RGB", image.size, (255, 255, 255))
                flattened.paste(image, mask=image.split()[-1])
                image = flattened
            elif image.mode != "RGB":
                image = image.convert("RGB")

            smallest = None
            for quality in IMAGE_JPEG_QUALITIES:
                buffer = io.BytesIO()
                try:
                    image.save(buffer, format="JPEG", quality=quality, optimize=True)
                except Exception as exc:
                    logger.warning(
                        "Image attachment could not be re-encoded category=%s", safe_exception(exc)
                    )
                    return raw, mime
                encoded = buffer.getvalue()
                if smallest is None or len(encoded) < len(smallest):
                    smallest = encoded
                if len(encoded) <= IMAGE_TARGET_BYTES:
                    break

    if smallest is None or len(smallest) >= len(raw):
        return raw, mime
    return smallest, "image/jpeg"


def pdf_text_for(attachment: dict) -> str | None:
    """Extrahierter PDF-Text, einmal pro Anhang (``pdf_goes_native`` und der
    Text-Fallback fragen beide); ueber die Anfragen der Familien hinweg
    haelt ``extract_pdf_text`` ihn je Inhalt."""
    if "pdf_text" not in attachment:
        attachment["pdf_text"] = extract_pdf_text(attachment.get("raw", b""))
    return attachment["pdf_text"]


def pdf_goes_native(attachment: dict) -> bool:
    """Ob das PDF als Datei an die Provider geht -- oder nur als Text.

    Nativ heisst: die kompletten Bytes gehen base64-kodiert an jede
    PDF-faehige Familie. Ueber ``PDF_NATIVE_MAX_BYTES`` wiegt das den Aufwand
    nicht auf, solange sich Text extrahieren laesst. Laesst er sich NICHT
    extrahieren (Scan), geht die Datei weiter nativ raus: sonst bekaeme das
    Modell gar nichts.
    """
    if len(attachment.get("raw", b"")) <= PDF_NATIVE_MAX_BYTES:
        return True
    return not pdf_text_for(attachment)


def parse_attachments(data: dict, attachments_allowed: bool) -> list[dict]:
    """Liest und validiert `attachments` aus dem Request-Body.

    `attachments_allowed` kommt aus den Entitlements (jede Stufe) und
    verlangt ein Konto: Anhaenge kosten Tokens aus dem gemeinsamen
    Kontingent, ohne Konto gibt es keines.

    Gibt eine Liste von {name, mime, data (base64), raw (bytes)} zurück.
    """
    raw_list = data.get("attachments")
    if not raw_list:
        return []

    if not attachments_allowed:
        raise HTTPException(
            status_code=403,
            detail="Log in to attach files.",
        )

    if not isinstance(raw_list, list):
        raise HTTPException(status_code=400, detail="Invalid attachments format.")
    if len(raw_list) > MAX_ATTACHMENTS:
        raise HTTPException(
            status_code=400,
            detail=f"A maximum of {MAX_ATTACHMENTS} attachments is allowed.",
        )

    parsed = []
    for item in raw_list:
        if not isinstance(item, dict):
            raise HTTPException(status_code=400, detail="Invalid attachment entry.")

        name = str(item.get("name") or "attachment")[:200]
        b64_data = item.get("data")
        if not isinstance(b64_data, str) or not b64_data.strip():
            raise HTTPException(status_code=400, detail=f"Attachment '{name}' has no data.")

        # Data-URL-Präfix tolerieren
        if b64_data.startswith("data:"):
            b64_data = b64_data.split(",", 1)[-1]

        # Reject before allocating the decoded byte buffer. validate=True below
        # intentionally disallows whitespace, so the encoded length is exact.
        if len(b64_data) > MAX_ATTACHMENT_BASE64_CHARS:
            raise HTTPException(
                status_code=400,
                detail=f"Attachment '{name}' exceeds the encoded size limit.",
            )
        try:
            b64_data.encode("ascii")
        except UnicodeEncodeError:
            raise HTTPException(
                status_code=400,
                detail=f"Attachment '{name}' is not valid base64.",
            ) from None

        try:
            raw = base64.b64decode(b64_data, validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail=f"Attachment '{name}' is not valid base64.")

        if len(raw) > MAX_ATTACHMENT_BYTES:
            raise HTTPException(
                status_code=400,
                detail=f"Attachment '{name}' exceeds the {MAX_ATTACHMENT_BYTES // (1024 * 1024)} MB size limit.",
            )

        if raw.startswith(b"PK\x03\x04"):
            try:
                _validate_docx_archive(raw)
            except InvalidDocx:
                raise HTTPException(
                    status_code=400,
                    detail=f"Attachment '{name}' is not a safe Word document.",
                ) from None

        mime = _sniff_mime(raw)
        if mime is None or mime not in ALLOWED_ATTACHMENT_MIMES:
            raise HTTPException(
                status_code=400,
                detail=f"Attachment '{name}' has an unsupported file type. Allowed: {ATTACHMENT_TYPES_LABEL}.",
            )

        if mime in IMAGE_MIMES:
            try:
                shrunk, shrunk_mime = shrink_image(raw, mime)
            except ImagePixelLimitExceeded:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Image '{name}' has too many pixels to process safely. "
                        "Please resize it before attaching."
                    ),
                ) from None
            if len(shrunk) > MAX_IMAGE_BYTES:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Image '{name}' could not be prepared for the models. "
                        f"Please attach an image under {MAX_IMAGE_BYTES // 1024} KB "
                        "or save it as PNG/JPG first."
                    ),
                )
            if shrunk is not raw:
                logger.info(
                    "Attachment image shrunk: %s -> %s bytes",
                    len(raw),
                    len(shrunk),
                )
                raw = shrunk
                mime = shrunk_mime
                b64_data = base64.b64encode(raw).decode("ascii")
                stem, dot, _extension = name.rpartition(".")
                name = (stem if dot and stem else name) + ".jpg"

        parsed.append({
            "name": name,
            "mime": mime,
            "data": b64_data,
            "raw": raw,
        })

    # Die Einzelgrenzen sagen nichts ueber die Summe: zwei Dateien am oberen
    # Rand ergeben zusammen wieder einen Prompt, der jede Familie erschlaegt.
    total = sum(len(att["raw"]) for att in parsed)
    if total > MAX_ATTACHMENT_TOTAL_BYTES:
        raise HTTPException(
            status_code=400,
            detail=(
                "The attachments are too large together. The limit is "
                f"{MAX_ATTACHMENT_TOTAL_BYTES // (1024 * 1024)} MB per question."
            ),
        )

    return parsed


def extract_pdf_text(raw: bytes) -> str | None:
    """Serverseitige Textextraktion als Fallback für Provider ohne natives PDF-Verständnis.

    pypdf laeuft nicht im Webprozess, sondern im selben begrenzten
    Wegwerf-Prozess wie die Agent-Dateien (``agent_file_extract``): CPU-Zeit,
    Adressraum, Wall-Clock-Timeout und Seitenzahl sind gedeckelt, und das
    Textlimit bricht die Seitenschleife ab. Ein kleines, aber teures PDF kann
    damit nur seinen eigenen Prozess erschoepfen. Kein Text (Scan, leer,
    Budget ueberschritten) liefert ``None``; der Aufrufer schickt das PDF dann
    nativ bzw. sagt dem Modell, dass der Text nicht lesbar war.
    """
    if not raw:
        return None
    from app.services import agent_file_extract

    return _extract_once(raw, agent_file_extract.PDF_TEXT_MODE, MAX_PDF_EXTRACT_CHARS, "PDF")


# Extracted text by file content. A Compare run sends the same attachment with
# every family's request, each extraction is a subprocess: the first request
# extracts, the others wait for it (striped locks) and read the result.
EXTRACTED_TEXT_CACHE_SIZE = 32
_extracted_texts: OrderedDict[tuple[str, str], str | None] = OrderedDict()
_extracted_texts_guard = threading.Lock()
_EXTRACTIONS = tuple(threading.Lock() for _ in range(16))


def _extract_once(raw: bytes, mode: str, max_chars: int, kind: str) -> str | None:
    from app.services import agent_file_extract

    digest = hashlib.sha256(raw).hexdigest()
    key = (mode, digest)
    with _EXTRACTIONS[int(digest[:8], 16) % len(_EXTRACTIONS)]:
        with _extracted_texts_guard:
            if key in _extracted_texts:
                _extracted_texts.move_to_end(key)
                return _extracted_texts[key]
        result = agent_file_extract.run_isolated(raw, mode, max_chars)
        if result.get("status") == "failed":
            # Not cached: a timeout under load may pass on the next request.
            logger.warning("%s text extraction failed or exceeded its safety limits", kind)
            return None
        text = str(result.get("text") or "").strip()[:max_chars] or None
        with _extracted_texts_guard:
            _extracted_texts[key] = text
            while len(_extracted_texts) > EXTRACTED_TEXT_CACHE_SIZE:
                _extracted_texts.popitem(last=False)
        return text


def extract_docx_text(raw: bytes) -> str | None:
    """Absatztext aus word/document.xml, im selben begrenzten Wegwerf-Prozess
    wie PDF (``agent_file_extract``, der Parser lehnt jede DTD ab). Im
    Webprozess koennte ein DOCX voller Entities ihn und damit alle laufenden
    Agent-Turns per OOM beenden."""
    if not raw:
        return None
    from app.services import agent_file_extract

    return _extract_once(raw, agent_file_extract.DOCX_TEXT_MODE, MAX_TEXT_EXTRACT_CHARS, "DOCX")


def attachment_fallback_text(attachment: dict, *, include_images_note: bool = True) -> str:
    """Baut den Text-Fallback für einen Anhang (für Provider ohne native Unterstützung)."""
    name = attachment.get("name", "attachment")
    mime = attachment.get("mime", "")

    if mime == DOCX_MIME:
        text = extract_docx_text(attachment.get("raw", b""))
        if text:
            return (
                f"--- Attached document: {name} (extracted text) ---\n"
                f"{text}\n"
                f"--- End of document: {name} ---"
            )
        return (
            f"[The user attached the Word document '{name}', but its text could not be extracted. "
            "Mention that you could not read the document if it is relevant to the question.]"
        )

    if mime == TEXT_MIME:
        from app.services.agent_file_extract import decode_text
        text = (decode_text(attachment.get("raw", b"")) or "").strip()
        if text:
            return (
                f"--- Attached file: {name} ---\n"
                f"{text[:MAX_TEXT_EXTRACT_CHARS]}\n"
                f"--- End of file: {name} ---"
            )
        return (
            f"[The user attached the file '{name}', but it appears to be empty.]"
        )

    if mime == "application/pdf":
        text = pdf_text_for(attachment)
        if text:
            return (
                f"--- Attached document: {name} (extracted text) ---\n"
                f"{text}\n"
                f"--- End of document: {name} ---"
            )
        return (
            f"[The user attached the PDF '{name}', but its text could not be extracted. "
            "Mention that you could not read the document if it is relevant to the question.]"
        )

    if include_images_note and mime in IMAGE_MIMES:
        return (
            f"[The user attached the image '{name}', but this model cannot view images. "
            "Mention that you could not see the image if it is relevant to the question.]"
        )

    return ""


def build_attachment_question_suffix(attachments: list[dict], provider_key: str) -> str:
    """Sammelt alle Text-Fallbacks, die für den Provider nötig sind."""
    if not attachments:
        return ""

    parts = []
    for att in attachments:
        mime = att.get("mime", "")
        if mime == "application/pdf" and provider_key in PROVIDER_PDF_SUPPORT and pdf_goes_native(att):
            continue
        if mime in IMAGE_MIMES and provider_key in PROVIDER_IMAGE_SUPPORT:
            continue
        fallback = attachment_fallback_text(att)
        if fallback:
            parts.append(fallback)

    if not parts:
        return ""
    return "\n\n" + "\n\n".join(parts)


def native_attachments_for_provider(attachments: list[dict], provider_key: str) -> list[dict]:
    """Filtert die Anhänge, die der Provider nativ als Content-Block erhält."""
    if not attachments:
        return []

    native = []
    for att in attachments:
        mime = att.get("mime", "")
        if mime == "application/pdf" and provider_key in PROVIDER_PDF_SUPPORT and pdf_goes_native(att):
            native.append(att)
        elif mime in IMAGE_MIMES and provider_key in PROVIDER_IMAGE_SUPPORT:
            native.append(att)
    return native
