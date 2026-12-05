from contextlib import closing
from io import BytesIO
import json
import socket
from types import SimpleNamespace
from unittest.mock import Mock
from zipfile import ZipFile

import httpx
import pytest
from bottle import BaseRequest
from pypdf import PdfWriter

from careerflow.ai import credentials
from careerflow.browser import client as browser_client
from careerflow.browser.client import RuntimeClient
from careerflow.config import save_config
from careerflow.db import get_db, insert_job
from careerflow.web import server
from careerflow.web import resume_upload
from contract_support import LOCAL_ORIGIN, job


RESUME_UPLOAD_LIMIT = 10 * 1024 * 1024


@pytest.mark.contract_pending
@pytest.mark.parametrize("host", ["localhost.example", "example.invalid:8686"])
def test_api_accepts_only_loopback_hosts(web, host):
    response = web.request("/api/health", headers={"Host": host})
    assert response.status == 403
    assert response.json()["code"] == "invalid_host"


@pytest.mark.parametrize("host", ["127.0.0.1:8686", "localhost:8686", "[::1]:8686"])
def test_health_accepts_same_origin_loopback_hosts(web, host):
    response = web.request("/api/health", headers={"Host": host, "Origin": f"http://{host}"})
    assert response.status == 200
    assert response.headers.get("access-control-allow-origin") != "*"


@pytest.mark.contract_pending
@pytest.mark.parametrize("path,method,headers", [
    ("/api/health", "GET", {"Origin": "https://untrusted.example"}),
    ("/api/config", "POST", {"Referer": "https://untrusted.example/settings"}),
    ("/api/config", "POST", {"Origin": "http://127.0.0.1:5173"}),
])
def test_cross_origin_api_requests_are_rejected(web, path, method, headers):
    settings = {"payload": {"profile": {"target_cities": ["上海"]}}} if method == "POST" else {}
    response = web.request(path, method, authenticated=False, headers={"X-CareerFlow-Token": web.token, **headers}, **settings)
    assert response.status == 403
    assert response.json()["code"] == "invalid_origin"
    assert response.headers.get("access-control-allow-origin") != "*"
    assert not web.config_path.exists()


@pytest.mark.contract_pending
@pytest.mark.parametrize("path,method", [
    ("/api/config", "POST"), ("/api/jobs/fixture/outreach-resume", "PUT"),
    ("/api/config", "PATCH"), ("/api/resume", "DELETE"),
])
@pytest.mark.parametrize("token", [None, "incorrect-fixture-token"])
def test_api_writes_require_the_token_header(web, path, method, token):
    headers = {"Origin": LOCAL_ORIGIN}
    if token is not None:
        headers["X-CareerFlow-Token"] = token
    response = web.request(path, method, authenticated=False, headers=headers)
    assert response.status == 403
    assert response.json()["code"] == "csrf_failed"


@pytest.mark.contract_pending
@pytest.mark.parametrize("path", ["/", "/settings"])
def test_spa_token_authorizes_a_same_origin_write(web, path):
    token = web.token_from_html(path)
    response = web.request(
        "/api/config", "POST", authenticated=False,
        headers={"Origin": LOCAL_ORIGIN, "X-CareerFlow-Token": token},
        payload={"profile": {"target_cities": ["上海"]}},
    )
    assert response.status == 200


@pytest.fixture
def saved_ai(web, fake_llm, monkeypatch):
    secret = "sk-synthetic-saved-key"
    save_config({"ai": {"service": "deepseek", "base_url": "https://model.example/v1", "api_key": secret}}, web.config_path)
    monkeypatch.setattr(credentials.httpx, "get", fake_llm.get)
    if hasattr(credentials, "PublicModelTransport"):
        monkeypatch.setattr(credentials, "PublicModelTransport", lambda **kwargs: httpx.MockTransport(fake_llm.respond))

    def no_dns(*args, **kwargs):
        pytest.fail("the synthetic model endpoint must never reach a system resolver")

    monkeypatch.setattr(socket, "getaddrinfo", no_dns)
    return secret


@pytest.mark.contract_pending
@pytest.mark.parametrize("draft", [
    {"service": "deepseek", "base_url": "https://other.example/v1"},
    {"service": "custom", "base_url": "https://model.example/v1"},
])
def test_model_lookup_requires_new_credentials_for_changed_destination(web, saved_ai, fake_llm, draft):
    response = web.request("/api/config/models", "POST", payload={"ai": draft})
    assert fake_llm.requests == []
    assert response.status == 400
    assert response.json()["code"] == "api_key_required_for_custom_base_url"
    assert saved_ai.encode() not in response.body


@pytest.mark.parametrize("base_url", [
    "file:///synthetic-settings", "gopher://fixture.invalid",
    pytest.param("http://169.254.169.254", marks=pytest.mark.contract_pending),
    pytest.param("http://metadata.google.internal", marks=pytest.mark.contract_pending),
])
def test_model_lookup_rejects_disallowed_destinations_before_transport(web, saved_ai, fake_llm, base_url):
    response = web.request("/api/config/models", "POST", payload={
        "ai": {"service": "deepseek", "base_url": base_url, "api_key": "sk-synthetic-draft-key"},
    })
    assert fake_llm.requests == []
    assert response.status == 400


def test_model_lookup_can_reuse_credentials_for_same_normalized_destination(web, saved_ai, fake_llm):
    response = web.request("/api/config/models", "POST", payload={
        "ai": {"service": "deepseek", "base_url": " HTTPS://MODEL.EXAMPLE/v1/ "},
    })
    assert response.status == 200, response.body
    assert response.json() == {"models": ["fixture-model"]}
    request, = fake_llm.requests
    assert request.url == httpx.URL("https://model.example/v1/models")
    assert request.headers["Authorization"] == f"Bearer {saved_ai}"
    assert saved_ai.encode() not in response.body


@pytest.mark.contract_pending
def test_python_browser_client_supplies_the_runtime_token(monkeypatch):
    token = "synthetic-runtime-token"
    monkeypatch.setenv("CAREERFLOW_RUNTIME_TOKEN", token)
    requests = []

    def transport(method, url, *, headers=None, **kwargs):
        request = httpx.Request(method, url, headers=headers)
        requests.append(request)
        status = 200 if request.headers.get("X-CareerFlow-Runtime-Token") == token else 403
        payload = [{"targetId": "fixture"}] if request.url.path == "/targets" else {"value": "fixture"}
        return httpx.Response(status, json=payload, request=request)

    runtime_http = getattr(browser_client, "runtime_http", httpx)
    monkeypatch.setattr(runtime_http, "get", lambda url, **kwargs: transport("GET", url, **kwargs))
    monkeypatch.setattr(runtime_http, "post", lambda url, **kwargs: transport("POST", url, **kwargs))
    client = RuntimeClient({"browser": {"proxy_host": "127.0.0.1", "proxy_port": 3366}})
    targets = client.targets()
    title = client.evaluate("fixture", "document.title")
    assert [request.url.path for request in requests] == ["/targets", "/eval"]
    assert targets == [{"targetId": "fixture"}]
    assert title == "fixture"


@pytest.mark.contract_pending
@pytest.mark.parametrize("route_prefix", ["", "/assets"], ids=["spa", "assets"])
def test_static_files_reject_symlinks_into_same_prefix_sibling_directories(web, route_prefix):
    root = web.frontend_dir / route_prefix.lstrip("/")
    root.mkdir(exist_ok=True)
    outside = root.with_name(f"{root.name}-backup")
    outside.mkdir()
    (root / "public.txt").write_text("synthetic public contents", encoding="utf-8")
    (outside / "fixture.txt").write_text("synthetic private contents", encoding="utf-8")
    (root / "fixture-link.txt").symlink_to(outside / "fixture.txt")
    public = web.request(f"{route_prefix}/public.txt")
    assert public.status == 200 and public.body == b"synthetic public contents"
    response = web.request(f"{route_prefix}/fixture-link.txt")
    assert response.status in {400, 403, 404}
    assert b"synthetic private contents" not in response.body


@pytest.mark.contract_pending
def test_job_resume_download_rejects_out_of_root_artifact(web, tmp_path):
    external_file = tmp_path / "fixture-only.pdf"
    external_file.write_bytes(b"synthetic private attachment")
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("fixture"))
        with db:
            db.execute("UPDATE jobs SET resume_path=? WHERE id='fixture'", (str(external_file),))
    response = web.request("/api/jobs/fixture/resume/download")
    assert response.status in {400, 403, 404}
    assert b"synthetic private attachment" not in response.body


@pytest.mark.contract_pending
@pytest.mark.parametrize("path_kind", ["absolute-sibling", "in-root-symlink"])
@pytest.mark.parametrize("method,route", [("POST", "/api/config"), ("GET", "/api/resume"), ("DELETE", "/api/resume")])
def test_legacy_resume_profile_cannot_access_an_unmanaged_file(web, monkeypatch, path_kind, method, route):
    sibling = web.resume_dir.with_name(f"{web.resume_dir.name}-backup")
    sibling.mkdir(parents=True)
    markdown = sibling / "fixture.md"
    attachment = sibling / "fixture.pdf"
    markdown.write_bytes(b"synthetic private resume")
    attachment.write_bytes(b"synthetic private companion")
    configured = markdown
    if path_kind == "in-root-symlink":
        web.resume_dir.mkdir()
        configured = web.resume_dir / "fixture.md"
        configured.symlink_to(markdown)

    profile = {"resume_path": str(configured), "target_cities": ["上海"]}
    save_config({"profile": profile}, web.config_path)
    original_config = web.config_path.read_bytes()
    if web.service is server:
        routes = server
    else:
        from careerflow.web import resume_routes

        routes = resume_routes
    read_resume = Mock(return_value=None)
    remove_attachment = Mock()
    monkeypatch.setattr(routes, "load_resume_info", read_resume)
    monkeypatch.setattr(routes, "remove_companion_pdf", remove_attachment)

    payload = {"profile": {**profile, "target_cities": ["北京"]}} if method == "POST" else None
    response = web.request(route, method, payload=payload)

    assert response.status in {400, 403, 404}
    assert response.json()["error"]
    assert b"synthetic private" not in response.body
    assert web.config_path.read_bytes() == original_config
    assert markdown.read_bytes() == b"synthetic private resume"
    assert attachment.read_bytes() == b"synthetic private companion"
    read_resume.assert_not_called()
    remove_attachment.assert_not_called()


def test_resume_upload_enforces_size_limit_before_processing(web, monkeypatch):
    def unexpected_parse(*args):
        pytest.fail("oversize upload reached the resume parser")

    if web.service is server:
        monkeypatch.setattr(server, "prepare_resume_content", unexpected_parse)
    else:
        from careerflow.web import resume_routes

        monkeypatch.setattr(resume_routes, "prepare_resume_content", unexpected_parse)
    response = web.upload("fixture.md", bytes(RESUME_UPLOAD_LIMIT + 1))
    assert response.status in {400, 413}
    assert not web.resume_dir.exists()


@pytest.mark.contract_pending
def test_resume_upload_rejects_oversize_request_before_reading_body(web):
    body = Mock(wraps=BytesIO(b"synthetic unread multipart block"))
    response = web.request(
        "/api/resume/upload", "POST", input_stream=body,
        content_type="multipart/form-data; boundary=careerflow-fixture",
        content_length=RESUME_UPLOAD_LIMIT + 1024 * 1024,
    )
    body.read.assert_not_called()
    body.readline.assert_not_called()
    body.readlines.assert_not_called()
    body.readinto.assert_not_called()
    assert response.status in {400, 413}
    assert not web.resume_dir.exists()


@pytest.mark.contract_pending
def test_resume_upload_stops_at_first_oversize_byte_and_leaves_remaining_block_unread(web, monkeypatch):
    remaining = b"synthetic unread final block"
    file_size_at_rejection = RESUME_UPLOAD_LIMIT + 1
    upload = BytesIO(bytes(file_size_at_rejection) + remaining)
    multipart_file = SimpleNamespace(file=upload, raw_filename="fixture.md", filename="fixture.md")
    monkeypatch.setattr(BaseRequest, "files", property(lambda request: {"file": multipart_file}))

    response = web.request(
        "/api/resume/upload", "POST",
        content_type="multipart/form-data; boundary=careerflow-fixture",
        content_length=file_size_at_rejection + len(remaining) + 256,
    )
    assert upload.tell() == file_size_at_rejection
    assert upload.getvalue()[upload.tell():] == remaining
    assert response.status in {400, 413}
    assert not web.resume_dir.exists()


def test_resume_upload_rejects_malformed_docx_without_artifacts(web):
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("word/document.xml", "<incomplete")
    response = web.upload("fixture.docx", data.getvalue())
    assert response.status in {400, 413}
    assert not web.resume_dir.exists()


def test_docx_checks_expansion_limit_before_reading_zip_entry(web, monkeypatch):
    class OversizeMetadata:
        def __enter__(self):
            return self

        def __exit__(self, *exception):
            pass

        def getinfo(self, name):
            assert name == "word/document.xml"
            return SimpleNamespace(file_size=resume_upload.MAX_DOCX_XML_SIZE + 1)

        def read(self, entry):
            pytest.fail("oversize DOCX entry must not be expanded")

    monkeypatch.setattr(resume_upload, "ZipFile", lambda content: OversizeMetadata())
    response = web.upload("fixture.docx", b"synthetic archive bytes")
    assert response.status in {400, 413}
    assert not web.resume_dir.exists()


@pytest.mark.contract_pending
def test_original_resume_download_sets_nosniff_and_safe_disposition(web):
    web.resume_dir.mkdir(parents=True)
    resume = web.resume_dir / "fixture.md"
    resume.write_text("# Synthetic resume", encoding="utf-8")
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.write(resume.with_suffix(".pdf"))
    save_config({"profile": {"resume_path": str(resume)}}, web.config_path)
    response = web.request("/api/resume/original")
    assert response.status == 200
    assert response.body.startswith(b"%PDF")
    assert response.headers["x-content-type-options"] == "nosniff"
    disposition = response.headers["content-disposition"]
    assert disposition.split(";", 1)[0] in {"attachment", "inline"}
    assert str(web.resume_dir) not in disposition


@pytest.mark.contract_pending
def test_server_errors_redact_sensitive_details_and_expose_trace_id(web, monkeypatch, tmp_path):
    marker = "sk-synthetic-error-secret"
    sensitive_path = tmp_path / "fixture-credentials.yaml"

    def unavailable(*args):
        raise RuntimeError(f"Bearer {marker}; fixture path: {sensitive_path}")

    monkeypatch.setattr(web.service, "load_config", unavailable)
    response = web.request("/api/config")
    assert response.status == 500
    for private_text in (marker, str(sensitive_path), "Traceback", "RuntimeError"):
        assert private_text.encode() not in response.body
    assert response.json()["error"]
    assert response.json().get("trace_id") or response.headers.get("x-trace-id")


@pytest.mark.contract_pending
def test_ai_failure_is_redacted_in_workbench_task_snapshot(web):
    marker = "sk-synthetic-task-secret"

    def upstream_failure(task, config):
        raise RuntimeError(f"provider failed with Bearer {marker}")

    web.runner._executors["score"] = upstream_failure
    web.runner.start("score", {})
    web.runner.wait(timeout=3)
    task = web.runner.status()["last_task"]
    assert task["status"] == "failed"
    assert marker not in json.dumps(task, ensure_ascii=False)
