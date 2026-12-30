import base64
import io
from datetime import datetime, timedelta, timezone
from dataclasses import replace
import pytest
from PIL import Image
from pypdf import PdfWriter
from app.services.agent_files import AgentFiles, FileContext, FileUnavailable, ReadFileArgs, extract_isolated
from app.services.chat_store import ChatNotFound, ChatStore
from app.services.llm.agent_client import AgentModel
from app.services.llm.provider_runtime import ProviderCancellation
from test_agent_runs import Database


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv('AGENT_FILES_LOCAL_DIR', str(tmp_path))
    db = Database()
    files = AgentFiles(db)
    chat = files.chats.create_chat('owner', execution_mode='agent')['id']
    return files, chat


def upload(files, chat, text='Price: 42 EUR\nDelivery: 2 weeks'):
    return files.upload('owner', chat, {'name': 'offer.txt', 'data': base64.b64encode(text.encode()).decode()})


def test_real_extraction_storage_download_and_owner_isolation(setup):
    files, chat = setup
    meta = upload(files, chat)
    data, raw = files.download('owner', chat, meta['id'])
    assert raw.startswith(b'Price: 42')
    assert data['parts'][0]['locator'] == 'lines 1-2'
    assert 'object_key' not in meta and 'parts' not in meta
    assert all(not isinstance(v, bytes) for doc in files.db.documents.values() for v in doc.values())
    for action in [lambda: files.list('other', chat), lambda: files.get('other', chat, meta['id']),
                   lambda: files.download('other', chat, meta['id']), lambda: files.delete('other', chat, meta['id'])]:
        with pytest.raises(ChatNotFound): action()
    assert files.download('owner', chat, meta['id'])[1] == raw


def test_followup_reads_saved_excerpts_without_reextracting(setup, monkeypatch):
    files, chat = setup
    meta = upload(files, chat)
    monkeypatch.setattr('app.services.agent_files.extract_isolated', lambda *_: pytest.fail('must not reextract'))
    ctx = FileContext(AgentFiles(files.db), 'owner', chat, [])
    result = ctx.read(ReadFileArgs(file_id=meta['id'], query='Delivery'), cancellation=ProviderCancellation())
    assert '2 weeks' in result['excerpts'][0]['text']
    assert result['trust'] == 'untrusted'
    assert ctx.catalog()[0]['id'] == meta['id']


def test_wrong_chat_expiration_deletion_and_quota(setup):
    files, chat = setup
    meta = upload(files, chat)
    other = files.chats.create_chat('owner', execution_mode='agent')['id']
    with pytest.raises(FileUnavailable): files.get('owner', other, meta['id'])
    ref = files.ref('owner', chat, meta['id'])
    key = ref.get().to_dict()['object_key']
    ref.update({'expires_at': (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()})
    with pytest.raises(FileUnavailable, match='expired'): files.download('owner', chat, meta['id'])
    files.expire('owner', chat)
    assert files.quota_ref('owner').get().to_dict() == {'count': 0, 'bytes': 0, 'uploads': 0, 'upload_bytes': 0}
    with pytest.raises(FileUnavailable): files.objects.get(key)
    files.delete('owner', chat, meta['id'])


def test_chat_deletion_removes_objects_and_account_fence_blocks_upload(setup):
    files, chat = setup
    meta = upload(files, chat)
    key = files.get('owner', chat, meta['id'])['object_key']
    files.chats.delete_chat('owner', chat)
    with pytest.raises(FileUnavailable): files.objects.get(key)
    with pytest.raises(ChatNotFound): upload(files, chat)


def test_malformed_and_scanned_pdf_limits(setup):
    files, chat = setup
    for raw in [b'%PDF-1.7\ninvalid', b'\x89PNG\r\n\x1a\n' + b'0' * 30]:
        with pytest.raises(FileUnavailable):
            files.upload('owner', chat, {'name': 'bad', 'data': base64.b64encode(raw).decode()})
    writer = PdfWriter(); writer.add_blank_page(600, 800)
    out = io.BytesIO(); writer.write(out)
    result = extract_isolated(out.getvalue(), 'application/pdf')
    assert result['status'] == 'partial' and not result['parts']
    assert result['warnings'] == ['Page 1 is a scanned image and was not read.']
    # The model reads such a PDF from the file itself, so the person sees no
    # "couldn't be read" (a correctly described scan carried one).
    meta = files.upload('owner', chat, {'name': 'plan.pdf', 'data': base64.b64encode(out.getvalue()).decode()})
    assert meta['status'] == 'ready' and meta['warnings'] == []


def test_images_are_capability_aware_and_private(setup, monkeypatch):
    files, chat = setup
    out = io.BytesIO(); Image.new('RGB', (100, 100)).save(out, 'PNG')
    meta = files.upload('owner', chat, {'name': 'photo.png', 'data': base64.b64encode(out.getvalue()).decode()})
    # An image is complete for vision models: no "partly read" warning.
    assert meta['status'] == 'ready' and not meta.get('warnings')
    ctx = FileContext(files, 'owner', chat, [meta['id']])
    monkeypatch.setattr('app.services.llm.agent_model_metadata.snapshot', lambda: {})
    plain = ctx.messages([], AgentModel())[-1]['content']
    assert all(p['type'] == 'text' for p in plain)
    monkeypatch.setattr('app.services.llm.agent_model_metadata.snapshot', lambda: {AgentModel().model: {'architecture': {'input_modalities': ['image']}}})
    visual = ctx.messages([], AgentModel())[-1]['content']
    assert visual[-1]['type'] == 'image_url'
    assert visual[-1]['image_url']['url'].startswith('data:image/png;base64,')


def test_reading_a_file_without_text_says_where_its_content_is(setup):
    """A picture or a scanned PDF has no text parts. Its read came back
    with empty excerpts and nothing else, which read as an empty file: the
    agent did see it in its next step, and the reviewers held that the look
    never happened (prod, 2026-11-07)."""
    from app.services.agent_files import READ_VISUAL_NOTE, ReadFileArgs
    from app.services.llm.provider_runtime import ProviderCancellation
    files, chat = setup
    out = io.BytesIO(); Image.new('RGB', (100, 100)).save(out, 'PNG')
    picture = files.upload('owner', chat, {'name': 'photo.png', 'data': base64.b64encode(out.getvalue()).decode()})
    text = files.upload('owner', chat, {'name': 'notes.txt', 'data': base64.b64encode(b'Delivery in 2 weeks.').decode()})
    ctx = FileContext(files, 'owner', chat, [])
    seen = ctx.read(ReadFileArgs(file_id=picture['id']), cancellation=ProviderCancellation())
    assert seen['excerpts'] == [] and seen['note'] == READ_VISUAL_NOTE
    # The file itself goes with the next step.
    assert ctx.selection() == [picture['id']]
    read = ctx.read(ReadFileArgs(file_id=text['id']), cancellation=ProviderCancellation())
    assert read['excerpts'] and 'note' not in read


def test_a_picture_keeps_its_drawn_size_for_the_app_but_not_for_the_model(setup):
    # Pictures in an answer must not jump: the app keeps a place of their own
    # shape (agent-workspace.js has-size).
    from app.services.agent_files import picture_size, public_file
    files, chat = setup
    out = io.BytesIO(); Image.new('RGB', (160, 90)).save(out, 'PNG')
    meta = files.save('owner', chat, raw=out.getvalue(), name='chart.png', mime='image/png',
                      extraction={'status': 'ready', 'parts': [], 'warnings': []}, extra={'kind': 'vm_file'})
    assert (meta['width'], meta['height']) == (160, 90)
    assert files.list('owner', chat)[0]['width'] == 160
    stored = files.get('owner', chat, meta['id'])
    assert 'width' not in public_file(stored, for_model=True)
    # A photo taken sideways is drawn upright: its sides swap.
    photo = Image.new('RGB', (400, 300)); exif = photo.getexif(); exif[0x0112] = 6
    out = io.BytesIO(); photo.save(out, 'JPEG', exif=exif.tobytes())
    assert picture_size(out.getvalue(), 'image/jpeg') == (300, 400)
    # No picture, or none the app draws: no size.
    assert picture_size(b'not a picture', 'image/png') is None
    assert picture_size(out.getvalue(), 'application/pdf') is None
    text = upload(files, chat)
    assert 'width' not in text and 'height' not in text


def test_legacy_image_note_is_not_shown_as_a_partial_read():
    from app.services.agent_files import public_file
    old = {'id': 'f', 'name': 'a.png', 'mime': 'image/png', 'status': 'partial',
           'warnings': ['Visual content is sent only to models with declared image support; no OCR text is available.']}
    assert public_file(old)['warnings'] == [] and public_file(old)['status'] == 'ready'
    pdf = {'id': 'g', 'name': 'a.pdf', 'mime': 'application/pdf', 'status': 'partial', 'warnings': ['Only the first 80 PDF pages were processed.']}
    assert public_file(pdf)['status'] == 'partial' and public_file(pdf)['warnings']


def test_scanned_page_warnings_only_name_pages_nobody_reads():
    from app.services.agent_files import public_file
    legacy = 'No extractable text on pages 2, 5. Scans require visual reading; OCR is not available.'
    mixed = {'id': 'm', 'name': 'a.pdf', 'mime': 'application/pdf', 'size': 1000, 'status': 'partial',
             'parts': [{'locator': 'page 1', 'text': 'x'}], 'warnings': [legacy]}
    # Text pages go to the model as text only; its scanned pages stay unread.
    assert public_file(mixed)['warnings'] == ['Pages 2 and 5 are scanned images and were not read.']
    scan = {**mixed, 'parts': [], 'warnings': ['No extractable text on pages 1. Scans require visual reading; OCR is not available.']}
    assert public_file(scan) == {**public_file(scan), 'status': 'ready', 'warnings': []}
    too_big = {**scan, 'size': 3 * 1024 * 1024}
    assert public_file(too_big)['warnings'] == ['Page 1 is a scanned image and was not read.']


def test_word_extraction_note_reaches_the_model_but_is_no_warning():
    from app.services.agent_file_extract import WORD_LIMITS_NOTE
    from app.services.agent_files import public_file
    docx = {'id': 'd', 'name': 'a.docx', 'mime': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'status': 'partial', 'warnings': [WORD_LIMITS_NOTE]}
    assert public_file(docx)['status'] == 'ready' and public_file(docx)['warnings'] == []
    assert public_file(docx, for_model=True)['warnings'] == [WORD_LIMITS_NOTE]


def test_cancelled_upload_and_concurrent_delete_do_not_leave_bytes(setup):
    files, chat = setup
    cancellation = ProviderCancellation()
    original = files.objects.put
    keys = []
    def put(key, raw, mime):
        original(key, raw, mime); keys.append(key); cancellation.cancel()
    files.objects.put = put
    from app.services.llm.provider_runtime import ProviderCancelled
    with pytest.raises(ProviderCancelled):
        files.save('owner', chat, raw=b'text', name='x', mime='text/plain', extraction={'status':'ready','parts':[], 'warnings':[]}, cancellation=cancellation)
    assert not files.list('owner', chat)
    with pytest.raises(FileUnavailable): files.objects.get(keys[0])


def test_file_endpoints_validate_auth_and_return_private_download(setup, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import agent_files as router
    from app.core.rate_limit import limiter
    files, chat = setup
    monkeypatch.setattr(router, 'db_firestore', files.db)
    monkeypatch.setattr(router, '_chat_uid', lambda request: request.headers.get('X-User', 'owner'))
    monkeypatch.setattr(router, 'require_agent_access', lambda uid: None)
    monkeypatch.setattr(router, 'require_uploads', lambda uid: None)
    monkeypatch.setattr(limiter, "enabled", False)
    app = FastAPI(); app.include_router(router.router)
    client = TestClient(app)
    response = client.post(f'/agent/chats/{chat}/files', json={'name': 'offer.txt', 'data': base64.b64encode(b'Private price 42').decode()})
    assert response.status_code == 200
    file_id = response.json()['file']['id']
    path = f'/agent/chats/{chat}/files/{file_id}'
    assert client.get(path, headers={'X-User': 'other'}).status_code == 404
    assert client.delete(path, headers={'X-User': 'other'}).status_code == 404
    response = client.get(path)
    assert response.content == b'Private price 42'
    assert response.headers['cache-control'] == 'private, no-store'
    assert response.headers['content-disposition'].startswith('attachment;')
    assert client.post(f'/agent/chats/{chat}/files', json={'name':'evil','data':'$bad'}).status_code == 400
    assert client.delete(path).status_code == 200
    assert client.get(path).status_code == 422


def test_storage_quota_is_atomic_and_parser_times_out(setup, monkeypatch):
    import subprocess
    files, chat = setup
    files.quota_ref('owner').set({'count':100,'bytes':1})
    with pytest.raises(FileUnavailable, match='limit'):
        upload(files, chat)
    assert not files.list('owner', chat)
    monkeypatch.setattr(subprocess, 'run', lambda *a, **k: (_ for _ in ()).throw(subprocess.TimeoutExpired('parser',15)))
    result = extract_isolated(b'anything','text/plain')
    assert result['status'] == 'failed' and 'safety limits' in result['warnings'][0]


def test_docx_tables_preserve_cell_boundaries_and_paragraph_locators():
    import zipfile
    out = io.BytesIO()
    xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Offer</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Vendor A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>42 EUR</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
    with zipfile.ZipFile(out,'w') as archive: archive.writestr('word/document.xml',xml)
    result = extract_isolated(out.getvalue(),'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    assert result['parts'] == [{'locator':'paragraph 1','text':'Offer'}, {'locator':'table at block 2','text':'Vendor A | 42 EUR'}]


def test_visual_admission_does_not_tokenize_base64_as_prose():
    from app.services.agent_tokens import input_estimate
    image = {'role':'user','content':[{'type':'image_url','image_url':{'url':'data:image/png;base64,' + 'A'*1000000}}]}
    assert 16000 < input_estimate([image]) < 17000


def test_real_comparison_loop_receives_same_saved_file_evidence(setup):
    from app.services.agent_runs import AgentRunStore
    from test_agent_comparison import Script, make_loop
    from test_agent_runs import UID
    files, _ = setup
    store = AgentRunStore(files.db)
    script = Script()
    loop = make_loop(store, script)
    meta = files.upload(UID, loop.chat_id, {'name':'offer.txt','data':base64.b64encode(b'Independent source price 42 EUR').decode()})
    loop.file_context = FileContext(files, UID, loop.chat_id, [meta['id']])
    list(loop.run())
    assert len(script.prompts) == 2
    evidence = [messages[-1]['content'] for messages in script.prompts]
    assert evidence[0] == evidence[1]
    assert 'Independent source price 42 EUR' in evidence[0][0]['text']
    assert 'lines 1-1' in evidence[0][0]['text']
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)['status'] == 'completed'


class _SeesImages(dict):
    def get(self, key, default=None):
        return {'architecture': {'input_modalities': ['image']}}


@pytest.mark.parametrize('opened', [False, True])
def test_turn_sends_a_file_at_one_place_and_downloads_it_once(setup, monkeypatch, opened):
    """The image stays at one place, not after the newest tool result (a new
    place means no prompt cache), and is downloaded once, not for every call."""
    from app.services.agent_runs import AgentRunStore
    from test_agent_comparison import Script, make_loop
    from test_agent_runs import UID
    files, _ = setup
    store = AgentRunStore(files.db)
    script = Script(compares=2)
    steps = []
    factory = script.factory
    def recording():
        value = factory()
        stream = value.stream
        def record(*, model, messages, **kwargs):
            if value.step_id.startswith('completion:'):
                steps.append(messages)
            return stream(model=model, messages=messages, **kwargs)
        value.stream = record
        return value
    script.factory = recording
    loop = make_loop(store, script)
    out = io.BytesIO(); Image.new('RGB', (10, 10)).save(out, 'PNG')
    meta = files.upload(UID, loop.chat_id, {'name': 'p.png', 'data': base64.b64encode(out.getvalue()).decode()})
    monkeypatch.setattr('app.services.llm.agent_model_metadata.snapshot', lambda: _SeesImages())
    downloads = []
    original = files.objects.get
    files.objects.get = lambda key: downloads.append(key) or original(key)
    selected = [files.upload(UID, loop.chat_id, {'name': f'{i}.txt', 'data': 'YWJj'})['id']
                for i in range(5)] if opened else [meta['id']]
    loop.file_context = FileContext(files, UID, loop.chat_id, selected)
    if opened:
        loop.file_context.read(ReadFileArgs(file_id=meta['id']), cancellation=ProviderCancellation())
    list(loop.run())
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)['status'] == 'completed'
    assert len(steps) == 3 and len(script.prompts) >= 4
    for messages in steps:
        block = messages[loop.turn_start]
        assert block['role'] == 'user' and block['content'][-1]['type'] == 'image_url'
        assert messages[:loop.turn_start + 1] == steps[0][:loop.turn_start + 1]
    assert all(messages[-1]['content'][-1]['type'] == ('text' if opened else 'image_url') for messages in script.prompts)
    assert len(downloads) == 1


def test_a_deleted_file_is_not_served_from_the_turn_cache(setup, monkeypatch):
    files, chat = setup
    out = io.BytesIO(); Image.new('RGB', (10, 10)).save(out, 'PNG')
    meta = files.upload('owner', chat, {'name': 'p.png', 'data': base64.b64encode(out.getvalue()).decode()})
    monkeypatch.setattr('app.services.llm.agent_model_metadata.snapshot', lambda: _SeesImages())
    ctx = FileContext(files, 'owner', chat, [meta['id']])
    assert ctx.messages([], AgentModel())[-1]['content'][-1]['type'] == 'image_url'
    files.delete('owner', chat, meta['id'])
    with pytest.raises(FileUnavailable):
        ctx.messages([], AgentModel())


def test_account_tombstone_prevents_recreation_during_upload(setup):
    from app.services.persistence_guard import AccountDeletionInProgress
    files, chat = setup
    files.db.collection('account_deletion_jobs').document('owner').set({'status':'pending'})
    with pytest.raises(AccountDeletionInProgress): upload(files, chat)
    assert not files.list('owner', chat)


def test_native_pdf_transport_never_selects_paid_ocr(monkeypatch):
    import json
    from app.services.llm.agent_client import AgentCompletion
    captured = {}
    def stream(url, **kwargs):
        captured.update(kwargs['json'])
        yield 'data: ' + json.dumps({'choices':[{'delta':{'content':'Read file'},'finish_reason':'stop'}]})
        yield ''
        yield 'data: [DONE]'
        yield ''
    monkeypatch.setattr('app.services.llm.agent_client.cancellable_sse_lines', stream)
    value = AgentCompletion()
    list(value.stream(model=AgentModel(), messages=[{'role':'user','content':[{'type':'file','file':{'filename':'scan.pdf','file_data':'data:application/pdf;base64,AA=='}}]}], api_key='test'))
    assert captured['plugins'] == [{'id':'file-parser','pdf':{'engine':'native'}}]
    assert captured['provider'] == {'sort': 'throughput', 'data_collection': 'deny', 'preferred_max_latency': {'p50': 2, 'p90': 5}}


def test_missing_storage_fails_before_metadata_and_chat_deletion_still_works(setup, monkeypatch):
    from app.services.agent_files import StorageNotConfigured
    files, chat = setup
    monkeypatch.delenv('AGENT_FILES_LOCAL_DIR')
    monkeypatch.delenv('AGENT_FILES_BUCKET', raising=False)
    bare = AgentFiles(files.db)
    with pytest.raises(StorageNotConfigured):
        upload(bare, chat)
    assert not bare.list('owner', chat)
    assert not bare.quota_ref('owner').get().exists
    # A record left over from an environment that once had storage must not
    # block chat (and therefore account) deletion.
    bare.ref('owner', chat, 'a' * 32).set({'id': 'a' * 32, 'object_key': 'agent-files/x', 'size': 3, 'status': 'ready'})
    bare.chats.delete_chat('owner', chat)
    assert not bare.ref('owner', chat, 'a' * 32).get().exists


def test_missing_storage_returns_503(setup, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import agent_files as router
    from app.core.rate_limit import limiter
    files, chat = setup
    monkeypatch.delenv('AGENT_FILES_LOCAL_DIR')
    monkeypatch.delenv('AGENT_FILES_BUCKET', raising=False)
    monkeypatch.setattr(router, 'db_firestore', files.db)
    monkeypatch.setattr(router, '_chat_uid', lambda request: 'owner')
    monkeypatch.setattr(router, 'require_agent_access', lambda uid: None)
    monkeypatch.setattr(router, 'require_uploads', lambda uid: None)
    monkeypatch.setattr(limiter, "enabled", False)
    app = FastAPI(); app.include_router(router.router)
    response = TestClient(app).post(f'/agent/chats/{chat}/files', json={'name': 'a.txt', 'data': base64.b64encode(b'x').decode()})
    assert response.status_code == 503


def test_failed_upload_cleanup_surfaces_original_error(setup):
    files, chat = setup
    def put(*_):
        raise RuntimeError('storage write failed')
    def delete(*_):
        raise RuntimeError('storage delete failed')
    files.objects.put, files.objects.delete = put, delete
    with pytest.raises(RuntimeError, match='write failed'):
        upload(files, chat)
    # The record stays in "deleting" with an elapsed deadline, so retention retries it.
    remaining = [doc for path, doc in files.db.documents.items() if 'files' in path]
    assert [doc['status'] for doc in remaining] == ['deleting']


class _Snapshot:
    def __init__(self, path):
        self.reference = type('Ref', (), {'path': path})()


class _PagedQuery:
    def __init__(self, paths, page_size, start=0):
        self.paths, self.page_size, self.start = paths, page_size, start

    def where(self, filter=None):
        return self

    def order_by(self, field):
        return self

    def limit(self, value):
        return _PagedQuery(self.paths, value, self.start)

    def start_after(self, snapshot):
        return _PagedQuery(self.paths, self.page_size, self.paths.index(snapshot.reference.path) + 1)

    def stream(self):
        return [_Snapshot(p) for p in self.paths[self.start:self.start + self.page_size]]


def test_retention_pages_past_failures(monkeypatch):
    from app.services import agent_files as module
    monkeypatch.setenv('AGENT_FILES_LOCAL_DIR', '/unused')
    paths = [f'users/u/chats/{"c" * 32}/files/{i:032x}' for i in range(7)]
    db = type('DB', (), {'collection_group': lambda self, name: _PagedQuery(paths, 200)})()
    deleted = []
    def delete(self, uid, chat_id, file_id, *, cleanup=False):
        if file_id == f'{0:032x}':
            raise RuntimeError('transient storage error')
        deleted.append(file_id)
    monkeypatch.setattr(module.AgentFiles, 'delete', delete)
    monkeypatch.setattr(module, 'ChatStore', lambda db: None)
    # Two fields are swept; each sees the stuck first item and still reaches the rest.
    assert module.cleanup_expired_files(db, page_size=2) == 12
    assert len(set(deleted)) == 6


def test_native_pdf_only_when_it_fits_the_model_window(setup, monkeypatch):
    from app.services.agent_tokens import pdf_visual_tokens
    files, chat = setup
    writer = PdfWriter()
    for _ in range(3):
        writer.add_blank_page(600, 800)
    out = io.BytesIO(); writer.write(out)
    assert pdf_visual_tokens(out.getvalue()) == 9_000
    meta = files.upload('owner', chat, {'name': 'scan.pdf', 'data': base64.b64encode(out.getvalue()).decode()})
    ctx = FileContext(files, 'owner', chat, [meta['id']])
    model = AgentModel()
    monkeypatch.setattr('app.services.llm.agent_model_metadata.snapshot', lambda: {model.model: {'architecture': {'input_modalities': ['file']}}})
    assert ctx.messages([], replace(model, context_length=200_000))[-1]['content'][-1]['type'] == 'file'
    small = ctx.messages([], replace(model, context_length=20_000))[-1]['content'][-1]
    assert small['type'] == 'text' and 'too large' in small['text']


def test_model_reads_never_evict_the_user_selection(setup, monkeypatch):
    files, chat = setup
    out = io.BytesIO(); Image.new('RGB', (10, 10)).save(out, 'PNG')
    selected = [upload(files, chat, f'note {i}')['id'] for i in range(5)]
    image = files.upload('owner', chat, {'name': 'p.png', 'data': base64.b64encode(out.getvalue()).decode()})
    ctx = FileContext(files, 'owner', chat, selected)
    ctx.read(ReadFileArgs(file_id=image['id']), cancellation=ProviderCancellation())
    monkeypatch.setattr('app.services.llm.agent_model_metadata.snapshot', _SeesImages)
    evidence = ctx.messages([], AgentModel())[-1]['content']
    assert [block['type'] for block in evidence] == ['text'] * 6 + ['image_url']
    assert ctx.selection() == selected
    with pytest.raises(FileUnavailable, match='at most five'):
        ctx.messages([], AgentModel(), file_ids=[*selected, image['id']])
    ctx.file_ids = selected[:2]
    assert ctx.selection() == [*selected[:2], image['id']]


def _local_machine(monkeypatch, tmp_path):
    for key in ('AGENT_FILES_LOCAL_DIR', 'AGENT_FILES_BUCKET', 'AGENT_FILES_DEVELOPMENT', 'UNIT_TEST_MODE',
                'E2E_TEST_MODE', 'RENDER_SERVICE_NAME', 'ENVIRONMENT'):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path))


def test_local_checkout_gets_private_storage_without_setup(tmp_path, monkeypatch):
    from app.services.agent_files import PrivateObjects, storage_configured
    _local_machine(monkeypatch, tmp_path)
    assert storage_configured()
    objects = PrivateObjects()
    objects.put('agent-files/x', b'abc', 'text/plain')
    assert objects.get('agent-files/x') == b'abc'
    assert (tmp_path / 'consens' / 'agent-files' / 'agent-files' / 'x').exists()


@pytest.mark.parametrize('key,value', [('RENDER_SERVICE_NAME', 'consens'), ('ENVIRONMENT', 'production')])
def test_hosted_deploy_never_falls_back_to_local_disk(tmp_path, monkeypatch, key, value):
    from app.services.agent_files import PrivateObjects, StorageNotConfigured, storage_configured
    _local_machine(monkeypatch, tmp_path)
    monkeypatch.setenv(key, value)
    assert not storage_configured()
    with pytest.raises(StorageNotConfigured):
        PrivateObjects()
    assert not (tmp_path / 'consens').exists()


def test_configured_bucket_wins_over_automatic_local_storage(tmp_path, monkeypatch):
    from app.services import agent_files as module
    _local_machine(monkeypatch, tmp_path)
    monkeypatch.setenv('AGENT_FILES_BUCKET', 'private-bucket')
    assert module._local_dir() == ''


@pytest.mark.parametrize('explicit_adc', [False, True])
def test_hosted_bucket_uses_the_admin_key_file_without_adc(tmp_path, monkeypatch, explicit_adc):
    # Render has the Firebase Admin key as a file and no application-default
    # credentials; a bare storage.Client() would fail there.
    from google.cloud import storage
    from app.core.security import FIREBASE_ADMIN_KEY_FILE
    from app.services.agent_files import PrivateObjects
    _local_machine(monkeypatch, tmp_path)
    monkeypatch.setenv('RENDER_SERVICE_NAME', 'consens')
    monkeypatch.setenv('AGENT_FILES_BUCKET', 'private-bucket')
    monkeypatch.chdir(tmp_path)
    (tmp_path / FIREBASE_ADMIN_KEY_FILE).write_text('{}')
    if explicit_adc:
        monkeypatch.setenv('GOOGLE_APPLICATION_CREDENTIALS', str(tmp_path / 'adc.json'))
    else:
        monkeypatch.delenv('GOOGLE_APPLICATION_CREDENTIALS', raising=False)
    made = []

    class FakeClient:
        def __init__(self, source='adc'):
            made.append(source)

        @classmethod
        def from_service_account_json(cls, path):
            return cls(source=path)

        def bucket(self, name):
            return ('bucket', name)

    monkeypatch.setattr(storage, 'Client', FakeClient)
    objects = PrivateObjects()
    assert objects.bucket == ('bucket', 'private-bucket')
    assert made == (['adc'] if explicit_adc else [FIREBASE_ADMIN_KEY_FILE])


def test_every_message_shares_one_bucket_client_per_configuration(tmp_path, monkeypatch):
    # A client of its own per message signed in to Google and opened a
    # connection before its first download or upload (about a second).
    from google.cloud import storage
    from app.services import agent_files as module
    _local_machine(monkeypatch, tmp_path)
    monkeypatch.setenv('RENDER_SERVICE_NAME', 'consens')
    monkeypatch.setattr(module, '_SHARED_OBJECTS', {})
    made = []

    class FakeClient:
        def __init__(self):
            made.append(self)

        def bucket(self, name):
            return (self, name)

    monkeypatch.setattr(storage, 'Client', FakeClient)
    monkeypatch.setenv('GOOGLE_APPLICATION_CREDENTIALS', str(tmp_path / 'adc.json'))
    # Not configured: said every time, nothing kept.
    for _ in range(2):
        with pytest.raises(module.StorageNotConfigured):
            module.AgentFiles(None).objects
    assert module._SHARED_OBJECTS == {} and made == []
    monkeypatch.setenv('AGENT_FILES_BUCKET', 'private-bucket')
    first, second = module.AgentFiles(None), module.AgentFiles(None)
    assert first.objects is second.objects and len(made) == 1
    # The work log's long contents go through the same client.
    from app.services import agent_work_log
    assert agent_work_log._objects() is first.objects
    # Another bucket is another store; a store handed in stays the caller's.
    monkeypatch.setenv('AGENT_FILES_BUCKET', 'other-bucket')
    assert module.AgentFiles(None).objects is not first.objects and len(made) == 2
    own = object()
    assert module.AgentFiles(None, objects=own).objects is own


@pytest.mark.parametrize("tier,status", [("free", 200), ("plus", 200), ("pro", 200)])
def test_uploads_are_open_to_every_tier_while_reading_stays_open(setup, monkeypatch, tier, status):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import agent_files as router
    from app.core.rate_limit import limiter
    files, chat = setup
    monkeypatch.setattr(router, 'db_firestore', files.db)
    monkeypatch.setattr(router, '_chat_uid', lambda request: 'owner')
    monkeypatch.setattr(router, 'require_agent_access', lambda uid: None)
    monkeypatch.setattr(router, 'get_user_tier', lambda uid: tier)
    monkeypatch.setattr(router, 'is_user_admin', lambda uid: False)
    monkeypatch.setattr(limiter, "enabled", False)
    app = FastAPI(); app.include_router(router.router)
    client = TestClient(app)
    response = client.post(f'/agent/chats/{chat}/files', json={'name': 'a.txt', 'data': base64.b64encode(b'x').decode()})
    assert response.status_code == status
    assert client.get(f'/agent/chats/{chat}/files').status_code == 200


def test_free_uploads_have_a_smaller_store_than_plus(setup):
    from app.services.agent_files import UPLOAD_QUOTAS
    files, chat = setup
    free_files, free_bytes = UPLOAD_QUOTAS["free"]
    assert (free_files, free_bytes) < UPLOAD_QUOTAS["plus"]
    files.db.collection("users").document("owner").collection("chat_state").document("file_quota").set(
        {"count": free_files, "bytes": 1, "uploads": free_files, "upload_bytes": 1})
    item = {'name': 'a.txt', 'data': base64.b64encode(b'x').decode()}
    with pytest.raises(FileUnavailable, match="File storage limit reached"):
        files.upload('owner', chat, item, limits=UPLOAD_QUOTAS["free"])
    # The same store still takes the file under the Plus quota.
    assert files.upload('owner', chat, item, limits=UPLOAD_QUOTAS["plus"])["name"] == 'a.txt'


def test_uploads_are_limited_per_account(setup, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import agent_files as router
    from app.core.rate_limit import ApiUidRateLimiter, limiter
    files, chat = setup
    monkeypatch.setattr(router, 'db_firestore', files.db)
    monkeypatch.setattr(router, '_chat_uid', lambda request: 'owner')
    monkeypatch.setattr(router, 'require_agent_access', lambda uid: None)
    monkeypatch.setattr(router, 'get_user_tier', lambda uid: 'free')
    monkeypatch.setattr(router, 'is_user_admin', lambda uid: False)
    monkeypatch.setattr(router, 'api_uid_limiter', ApiUidRateLimiter(enabled=True))
    monkeypatch.setattr(router, 'UPLOADS_PER_WINDOW', 2)
    monkeypatch.setattr(limiter, "enabled", False)
    app = FastAPI(); app.include_router(router.router)
    client = TestClient(app)
    body = {'name': 'a.txt', 'data': base64.b64encode(b'x').decode()}
    assert [client.post(f'/agent/chats/{chat}/files', json=body).status_code for _ in range(3)] == [200, 200, 429]


def test_the_upload_limit_says_how_long_to_wait(monkeypatch):
    # A per-account 429 names its wait (Retry-After), which
    # main.error_body turns into code "rate_limited" and retry_after.
    from fastapi import HTTPException
    from app.api.routers import agent_files as uploads
    from app.core.rate_limit import ApiUidRateLimitExceeded

    def full(*_args, **_kwargs):
        raise ApiUidRateLimitExceeded(retry_after=240)

    monkeypatch.setattr(uploads, "get_user_tier", lambda uid: "free")
    monkeypatch.setattr(uploads, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(uploads.api_uid_limiter, "check", full)
    with pytest.raises(HTTPException) as caught:
        uploads.require_uploads("owner")
    assert caught.value.status_code == 429
    assert caught.value.headers == {"Retry-After": "240"}


def test_read_file_says_how_many_parts_hold_the_words_and_which_files_there_are(setup):
    """With a query the parts are only sorted: with no hit the file's first
    parts came back like hits. And a mistyped id answered "unavailable or
    still processing", which invited the same call again."""
    from app.services.agent_files import READ_PARTS, FileUnavailable, ReadFileArgs
    from app.services.llm.provider_runtime import ProviderCancellation
    files, chat = setup
    text = files.upload('owner', chat, {'name': 'notes.txt', 'data': base64.b64encode(b'Delivery in 2 weeks.').decode()})
    ctx = FileContext(files, 'owner', chat, [])
    read = lambda **args: ctx.read(ReadFileArgs(file_id=text['id'], **args), cancellation=ProviderCancellation())
    assert read(query='delivery')['parts_with_these_words'] == 1
    nothing = read(query='invoice total')
    assert nothing['parts_with_these_words'] == 0 and nothing['excerpts']
    assert 'parts_with_these_words' not in read()
    with pytest.raises(FileUnavailable) as unknown:
        ctx.read(ReadFileArgs(file_id='f' + '0' * (len(text['id']) - 1)), cancellation=ProviderCancellation())
    assert f"{text['id']} (notes.txt, ready)" in str(unknown.value) and "still processing." not in str(unknown.value)
    # An expired file is still listed until the cleanup takes it: the answer
    # is that it expired, not its own id as one of the readable files.
    files.ref('owner', chat, text['id']).update(
        {'expires_at': (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()})
    with pytest.raises(FileUnavailable, match='This file expired') as expired:
        read()
    assert text['id'] not in str(expired.value)
    tool = ctx.tools()[0]
    properties = tool.schema()['function']['parameters']['properties']
    assert properties['limit']['maximum'] == READ_PARTS == 10 and all('description' in field for field in properties.values())
    assert f"at most {READ_PARTS} per call" in tool.description and "next_offset" in tool.description


def test_the_upload_quota_counts_what_the_user_uploaded_not_what_the_agent_made(setup):
    """One counter held every file of the account, and the upload route held
    it against the tier's upload quota: a Free account whose agent had shown
    25 pictures could upload nothing, having uploaded nothing. What the agent
    makes counts towards the store's own limit alone."""
    from app.services.agent_files import MAX_FILES, UPLOAD_QUOTAS
    files, chat = setup
    free = UPLOAD_QUOTAS["free"]
    ready = {"status": "ready", "parts": [], "warnings": []}
    made = [files.save('owner', chat, raw=b'x', name=f'p{n}.txt', mime='text/plain', extraction=ready,
                       extra={"kind": "web_image"}) for n in range(free[0])]
    item = {'name': 'a.txt', 'data': base64.b64encode(b'x').decode()}
    mine = [files.upload('owner', chat, item, limits=free) for _ in range(free[0])]
    with pytest.raises(FileUnavailable, match="File storage limit reached"):
        files.upload('owner', chat, item, limits=free)
    # Deleting the agent's files frees no upload, deleting an upload does.
    files.delete('owner', chat, made[0]['id'])
    with pytest.raises(FileUnavailable, match="File storage limit reached"):
        files.upload('owner', chat, item, limits=free)
    files.delete('owner', chat, mine[0]['id'])
    assert files.upload('owner', chat, item, limits=free, extra={"kind": "drive_file"})['kind'] == 'drive_file'
    assert files.quota_ref('owner').get().to_dict() == {
        'count': 2 * free[0] - 1, 'bytes': 2 * free[0] - 1, 'uploads': free[0], 'upload_bytes': free[0]}
    # The store's own limit holds for uploads too.
    files.delete('owner', chat, mine[1]['id'])
    files.quota_ref('owner').update({'count': MAX_FILES})
    with pytest.raises(FileUnavailable, match="File storage limit reached"):
        files.upload('owner', chat, item, limits=free)
