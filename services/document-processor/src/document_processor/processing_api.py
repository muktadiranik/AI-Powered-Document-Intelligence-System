"""Authenticated storage supervisor. Parsing runs only in bounded child processes."""

import asyncio
import contextlib
import ctypes
import ctypes.util
import hashlib
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import time
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, quote, urlsplit

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError

from document_processor.config import Settings
from document_processor.contracts import CacheEvictionRequest, CancelRequest, StorageReference, UnitRequest
from document_processor.logging import context


def sandbox_available() -> bool:
    """Check kernel/library prerequisites; each child still fails closed on enforcement failure."""
    return (
        sys.platform == "linux"
        and bool(ctypes.util.find_library("seccomp"))
        and ctypes.CDLL(None).syscall(444, 0, 0, 1) >= 3
    )


def stop_process(process: subprocess.Popen[bytes]) -> None:
    """Kill the process group, including any native descendants."""
    if process.poll() is None:
        if sys.platform == "win32":
            process.kill()
        else:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)


def storage_url(reference: StorageReference, payload: UnitRequest, config: Settings, output: bool) -> str:
    """Build a fixed-origin URL from a signed, tenant-scoped object reference."""
    origin = urlsplit(config.processor_storage_endpoint)
    if (
        origin.scheme not in {"http", "https"}
        or not origin.hostname
        or origin.username
        or origin.password
        or origin.path not in {"", "/"}
        or origin.query
        or origin.fragment
    ):
        raise HTTPException(503, "Storage origin configuration is invalid")
    if config.node_env == "production" and origin.scheme != "https":
        raise HTTPException(503, "Storage requires HTTPS in production")
    prefix = f"organizations/{payload.organization_id}/documents/{payload.document_id}/"
    expected = prefix + f"jobs/{payload.job_id}/units/{payload.unit_id}/attempts/{payload.attempt_id}/result.json"
    valid = (
        reference.key == expected
        if output
        else bool(re.fullmatch(re.escape(prefix) + r"sources/[a-f0-9-]{36}", reference.key))
    )
    if not valid or reference.bucket != config.processor_storage_bucket:
        raise HTTPException(422, "Storage reference is outside the authorized scope")
    pairs = parse_qsl(reference.authorization, keep_blank_values=True)
    query = dict(pairs)
    try:
        expiry = datetime.fromisoformat(reference.expires_at.replace("Z", "+00:00"))
        valid_expiry = expiry > datetime.now(UTC) and int(query.get("X-Amz-Expires", "0")) in range(1, 301)
    except (ValueError, TypeError):
        valid_expiry = False
    if (
        len(query) != len(pairs)
        or not valid_expiry
        or query.get("X-Amz-Algorithm") != "AWS4-HMAC-SHA256"
        or not re.fullmatch(r"[a-f0-9]{64}", query.get("X-Amz-Signature", ""))
    ):
        raise HTTPException(422, "Storage capability is invalid or expired")
    if not output and query.get("versionId") != payload.source.version_id:
        raise HTTPException(422, "Source version is not bound to the capability")
    if any(
        not (
            key.startswith("X-Amz-")
            or key
            in {"versionId", "x-id", "x-amz-checksum-crc32", "x-amz-sdk-checksum-algorithm", "x-amz-content-sha256"}
        )
        for key in query
    ):
        raise HTTPException(422, "Unexpected storage capability parameter")
    return f"{config.processor_storage_endpoint.rstrip('/')}/{quote(reference.bucket, safe='')}/{quote(reference.key, safe='/')}?{reference.authorization}"


async def authenticated_body(request: Request, config: Settings) -> bytes:
    """Validate a short-lived, body-bound worker JWT before any storage access."""
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 32768:
            raise HTTPException(413, "Processing envelope exceeds 32 KiB")
    authorization = request.headers.get("authorization", "")
    if not authorization.startswith("Bearer "):
        raise HTTPException(401, "Worker JWT required")
    try:
        claims = jwt.decode(
            authorization[7:],
            config.processor_service_token.get_secret_value(),
            algorithms=["HS256"],
            audience="docintel-processor-v2",
            issuer="docintel-worker",
            options={"require": ["exp", "iat", "sub", "jti", "bodySha256"]},
        )
        value = json.loads(body)
        if (
            claims["sub"] != value.get("unitId")
            or claims["jti"] != value.get("attemptId")
            or not secrets.compare_digest(claims["bodySha256"], hashlib.sha256(body).hexdigest())
        ):
            raise ValueError("Scope mismatch")
    except (jwt.PyJWTError, ValueError, KeyError, TypeError):
        raise HTTPException(401, "Invalid worker JWT or request binding") from None
    return bytes(body)


class Supervisor:
    """Bounded active units with a locked, pinned and size-bounded immutable source cache."""

    def __init__(self, config: Settings) -> None:
        self.config = config
        self.slot = asyncio.Semaphore(config.processor_concurrency)
        self.cache_lock = asyncio.Lock()
        self.pinned: Counter[str] = Counter()
        self.active: dict[str, tuple[str, subprocess.Popen[bytes] | None]] = {}
        self.cancelled: set[str] = set()
        self.cache = Path(tempfile.gettempdir()) / "docintel-source-cache"
        self.cache.mkdir(mode=0o700, exist_ok=True)

    async def source_file(self, payload: UnitRequest, url: str, client: httpx.AsyncClient, deadline: float) -> Path:
        """Stream and hash one immutable source, then reuse it without re-downloading each page."""
        source = self.cache / payload.source.sha256
        if source.exists() and source.stat().st_size == payload.source.byte_length:
            os.utime(source, None)
            return source
        if payload.source.byte_length > min(payload.limits.max_file_bytes, self.config.processor_cache_bytes):
            raise HTTPException(422, "Source exceeds processor file/cache limit")
        for stale in sorted(self.cache.iterdir(), key=lambda path: path.stat().st_mtime):
            if (
                sum(path.stat().st_size for path in self.cache.iterdir()) + payload.source.byte_length
                <= self.config.processor_cache_bytes
            ):
                break
            if not self.pinned[stale.name]:
                stale.unlink(missing_ok=True)
        if (
            sum(path.stat().st_size for path in self.cache.iterdir()) + payload.source.byte_length
            > self.config.processor_cache_bytes
        ):
            raise HTTPException(429, "Source cache is occupied by active units")
        temporary = self.cache / f"{payload.source.sha256}.part"
        digest = hashlib.sha256()
        count = 0
        try:
            async with client.stream("GET", url) as response:
                response.raise_for_status()
                with temporary.open("wb") as output:
                    async for chunk in response.aiter_bytes(65536):
                        if str(payload.attempt_id) in self.cancelled:
                            raise asyncio.CancelledError
                        count += len(chunk)
                        if count > payload.source.byte_length or time.monotonic() > deadline:
                            raise HTTPException(422, "Source exceeded its byte/deadline budget")
                        digest.update(chunk)
                        output.write(chunk)
            if count != payload.source.byte_length or digest.hexdigest() != payload.source.sha256:
                raise HTTPException(422, "Source length or cryptographic hash mismatch")
            temporary.chmod(0o400)
            temporary.replace(source)
            return source
        finally:
            temporary.unlink(missing_ok=True)

    async def execute(self, payload: UnitRequest, request: Request) -> dict[str, Any]:
        """Enforce one deadline across download, child execution and artifact upload."""
        if not sandbox_available():
            raise HTTPException(503, "Linux sandbox is unavailable")
        source_url = storage_url(payload.source, payload, self.config, False)
        output_url = storage_url(payload.output, payload, self.config, True)
        if self.slot.locked():
            raise HTTPException(429, "Processor is busy")
        if payload.limits.memory_bytes > self.config.processor_max_unit_memory_bytes:
            raise HTTPException(422, "Unit memory exceeds configured processor capacity")
        async with self.slot:
            response: dict[str, Any] = {
                "contractVersion": "2.0",
                "unitId": str(payload.unit_id),
                "attemptId": str(payload.attempt_id),
                "idempotencyKey": payload.idempotency_key,
                "status": "failed",
                "artifact": None,
                "structure": None,
                "warnings": [],
                "error": None,
            }
            process: subprocess.Popen[bytes] | None = None
            pinned = False
            started = time.monotonic()
            timings: dict[str, float] = {}
            attempt = str(payload.attempt_id)
            deadline = time.monotonic() + payload.limits.duration_ms / 1000
            identifiers = {
                **(context.get() or {}),
                "unitId": str(payload.unit_id),
                "jobId": str(payload.job_id),
                "documentId": str(payload.document_id),
            }
            token = context.set(identifiers)
            self.active[attempt] = (str(payload.unit_id), None)
            try:
                async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=10) as client:
                    async with asyncio.timeout(max(0.01, deadline - time.monotonic())):
                        async with self.cache_lock:
                            source = await self.source_file(payload, source_url, client, deadline)
                            self.pinned[payload.source.sha256] += 1
                            pinned = True
                    timings["sourceMs"] = (time.monotonic() - started) * 1000
                    with tempfile.TemporaryDirectory(prefix="docintel-unit-") as name:
                        scratch = Path(name)
                        (scratch / "request.json").write_text(
                            json.dumps(
                                {
                                    "source": str(source),
                                    "documentId": str(payload.document_id),
                                    "unitId": str(payload.unit_id),
                                    "sourceName": payload.source_name,
                                    "format": payload.format,
                                    "options": payload.options.model_dump(by_alias=True),
                                    "limits": payload.limits.model_dump(by_alias=True),
                                }
                            )
                        )
                        env = {
                            "PATH": os.environ.get("PATH", ""),
                            "PYTHONDONTWRITEBYTECODE": "1",
                            "OPENBLAS_NUM_THREADS": "1",
                            "OMP_THREAD_LIMIT": "2",
                            "HOME": name,
                            "TMPDIR": name,
                            "LANG": "C.UTF-8",
                        }
                        child_started = time.monotonic()
                        process = subprocess.Popen(
                            [sys.executable, "-m", "document_processor.unit_runner", name],
                            stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            start_new_session=True,
                            env=env,
                        )
                        self.active[attempt] = (str(payload.unit_id), process)
                        while process.poll() is None:
                            if attempt in self.cancelled or await request.is_disconnected():
                                response["status"] = "cancelled"
                                raise asyncio.CancelledError
                            if time.monotonic() > deadline:
                                raise TimeoutError
                            await asyncio.sleep(0.05)
                        timings["sandboxMs"] = (time.monotonic() - child_started) * 1000
                        result_path = scratch / "result.json"
                        if attempt in self.cancelled or await request.is_disconnected():
                            raise asyncio.CancelledError
                        if not result_path.exists():
                            response["error"] = {
                                "code": "PROCESSOR_CRASH",
                                "message": "Parser subprocess terminated without a result",
                                "retryable": True,
                            }
                            return response
                        result = json.loads(result_path.read_text())
                        if result["status"] != "succeeded":
                            response["error"] = result["error"]
                            return response
                        artifact = scratch / "artifact.json"
                        size = artifact.stat().st_size
                        if size > payload.limits.max_artifact_bytes:
                            raise ValueError("Artifact limit")
                        content = artifact.read_bytes()  # Hard-capped at 4 MiB; source documents are never buffered.
                        upload_started = time.monotonic()
                        uploaded = await asyncio.wait_for(
                            client.put(output_url, content=content, headers={"content-type": "application/json"}),
                            max(0.01, deadline - time.monotonic()),
                        )
                        uploaded.raise_for_status()
                        version = uploaded.headers.get("x-amz-version-id")
                        if not version:
                            raise ValueError("Storage version missing")
                        timings["artifactUploadMs"] = (time.monotonic() - upload_started) * 1000
                        timings["totalMs"] = (time.monotonic() - started) * 1000
                        response.update(
                            status="succeeded",
                            artifact={
                                "key": payload.output.key,
                                "versionId": version,
                                "sha256": hashlib.sha256(content).hexdigest(),
                                "byteLength": size,
                            },
                            structure=result.get("structure"),
                            warnings=result.get("warnings", []),
                            timingsMs=timings,
                        )
                        return response
            except asyncio.CancelledError:
                response.update(
                    status="cancelled",
                    error={"code": "CANCELLED", "message": "Processing was cancelled", "retryable": False},
                )
                return response
            except TimeoutError:
                response["error"] = {
                    "code": "DEADLINE_EXCEEDED",
                    "message": "Unit exceeded its processing deadline",
                    "retryable": False,
                }
                return response
            except httpx.HTTPError:
                response["error"] = {
                    "code": "STORAGE_UNAVAILABLE",
                    "message": "Authorized object storage operation failed",
                    "retryable": True,
                }
                return response
            except HTTPException as error:
                response["error"] = {
                    "code": "RESOURCE_BUSY" if error.status_code == 429 else "INVALID_SOURCE",
                    "message": "Source cache capacity unavailable"
                    if error.status_code == 429
                    else "Source capability rejected",
                    "retryable": error.status_code == 429,
                }
                return response
            except (ValueError, OSError):
                response["error"] = {
                    "code": "INVALID_SOURCE",
                    "message": "Source or artifact did not satisfy the processing contract",
                    "retryable": False,
                }
                return response
            finally:
                if process:
                    stop_process(process)
                if pinned:
                    self.pinned[payload.source.sha256] -= 1
                    if not self.pinned[payload.source.sha256]:
                        del self.pinned[payload.source.sha256]
                self.active.pop(attempt, None)
                self.cancelled.discard(attempt)
                context.reset(token)


def processing_router(config: Settings) -> APIRouter:
    """Expose v2 bounded units and cancellation; Python never consumes a queue."""
    supervisor = Supervisor(config)

    async def sweep() -> None:
        while True:
            async with supervisor.cache_lock:
                cutoff = time.time() - config.processor_cache_ttl_seconds
                for path in supervisor.cache.iterdir():
                    if not supervisor.pinned[path.name] and path.stat().st_mtime < cutoff:
                        path.unlink(missing_ok=True)
            await asyncio.sleep(30)

    @asynccontextmanager
    async def lifespan(_app: Any) -> AsyncIterator[None]:
        cleaner = asyncio.create_task(sweep())
        try:
            yield
        finally:
            cleaner.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await cleaner
            for _, process in list(supervisor.active.values()):
                if process:
                    stop_process(process)

    router = APIRouter(prefix="/internal/v2", lifespan=lifespan)

    @router.post("/cache/evict")
    async def evict(request: Request) -> dict[str, bool]:
        body = await authenticated_body(request, config)
        try:
            payload = CacheEvictionRequest.model_validate_json(body)
        except ValidationError:
            raise HTTPException(422, "Invalid cache eviction contract") from None
        async with supervisor.cache_lock:
            if supervisor.pinned[payload.sha256]:
                raise HTTPException(409, "Source is in active use")
            (supervisor.cache / payload.sha256).unlink(missing_ok=True)
        return {"evicted": True}

    @router.get("/capabilities")
    def capabilities(request: Request) -> dict[str, Any]:
        if not secrets.compare_digest(
            request.headers.get("authorization", ""), f"Bearer {config.processor_service_token.get_secret_value()}"
        ):
            raise HTTPException(401, "Service identity required")
        if not sandbox_available():
            raise HTTPException(503, "Linux sandbox is unavailable")
        return {
            "contractVersion": "2.0",
            "service": "document-processor",
            "processingImplemented": True,
            "stages": ["probe", "normalize", "ocr"],
            "intermediateVersion": "1.0",
            "sandbox": "landlock-seccomp-rlimit",
        }

    @router.post("/units")
    async def process(request: Request) -> dict[str, Any]:
        body = await authenticated_body(request, config)
        try:
            payload = UnitRequest.model_validate_json(body)
        except ValidationError:
            raise HTTPException(422, "Invalid version 2 processing contract") from None
        return await supervisor.execute(payload, request)

    @router.post("/cancel")
    async def cancel(request: Request) -> dict[str, bool]:
        body = await authenticated_body(request, config)
        try:
            payload = CancelRequest.model_validate_json(body)
        except ValidationError:
            raise HTTPException(422, "Invalid cancellation contract") from None
        active = supervisor.active.get(str(payload.attempt_id))
        if active and active[0] == str(payload.unit_id):
            supervisor.cancelled.add(str(payload.attempt_id))
            if active[1] is not None:
                stop_process(active[1])
        return {"accepted": True}

    return router
