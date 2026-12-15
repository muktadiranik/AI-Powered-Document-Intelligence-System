"""Capacity and shared-cache safety for concurrent, bounded document units."""

import asyncio
import hashlib
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from fastapi import HTTPException
from pydantic import SecretStr, ValidationError

from document_processor.config import Settings
from document_processor.contracts import UnitRequest
from document_processor.processing_api import Supervisor


def supervisor(path: Path) -> Supervisor:
    """Give each test a private, small cache and two execution slots."""
    service = Supervisor(
        Settings(
            processor_service_token=SecretStr("test-token-that-is-at-least-32-characters"),
            processor_concurrency=2,
            processor_max_unit_memory_bytes=536870912,
            processor_cache_bytes=1048576,
        )
    )
    service.cache = path
    return service


def test_capacity_is_bounded(tmp_path: Path) -> None:
    async def check() -> None:
        service = supervisor(tmp_path)
        await service.slot.acquire()
        assert not service.slot.locked()
        await service.slot.acquire()
        assert service.slot.locked()
        service.slot.release()
        assert not service.slot.locked()

    asyncio.run(check())
    with pytest.raises(ValidationError):
        Settings(processor_service_token=SecretStr("x" * 32), processor_concurrency=3)
    with pytest.raises(ValidationError, match="memory budget"):
        Settings(processor_service_token=SecretStr("x" * 32), processor_concurrency=2)


def test_cache_cannot_evict_a_source_used_by_another_unit(tmp_path: Path) -> None:
    async def check() -> None:
        service = supervisor(tmp_path)
        pinned = tmp_path / ("a" * 64)
        pinned.write_bytes(b"x" * 800000)
        service.pinned[pinned.name] = 1
        payload = cast(
            UnitRequest,
            cast(
                Any,
                SimpleNamespace(
                    source=SimpleNamespace(sha256="b" * 64, byte_length=400000),
                    limits=SimpleNamespace(max_file_bytes=1048576),
                ),
            ),
        )
        async with httpx.AsyncClient() as client:
            with pytest.raises(HTTPException) as error:
                async with service.cache_lock:
                    await service.source_file(payload, "http://unused.invalid", client, time.monotonic() + 1)
        assert error.value.status_code == 429
        assert pinned.stat().st_size == 800000

    asyncio.run(check())


def test_concurrent_identical_sources_download_once(tmp_path: Path) -> None:
    async def check() -> None:
        service = supervisor(tmp_path)
        content = b"immutable source"
        digest = hashlib.sha256(content).hexdigest()
        calls = 0

        async def respond(_request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            await asyncio.sleep(0.01)
            return httpx.Response(200, content=content)

        payload = cast(
            UnitRequest,
            cast(
                Any,
                SimpleNamespace(
                    source=SimpleNamespace(sha256=digest, byte_length=len(content)),
                    limits=SimpleNamespace(max_file_bytes=1048576),
                    attempt_id="test-attempt",
                ),
            ),
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:

            async def get() -> Path:
                async with service.cache_lock:
                    path = await service.source_file(
                        payload, "http://storage.invalid/source", client, time.monotonic() + 2
                    )
                    service.pinned[digest] += 1
                    return path

            first, second = await asyncio.gather(get(), get())
        assert first == second
        assert first.read_bytes() == content
        assert calls == 1
        assert service.pinned[digest] == 2
        assert not list(tmp_path.glob("*.part"))

    asyncio.run(check())
