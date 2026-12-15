"""Validated processor configuration without database or provider credentials."""

import os
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Required service identity and bounded operational settings."""

    model_config = SettingsConfigDict(extra="ignore")
    node_env: Literal["development", "test", "production"] = "development"
    processor_service_token: SecretStr = Field(min_length=32)
    log_level: str = "INFO"
    processor_storage_endpoint: str = "http://minio:9000"
    processor_storage_bucket: str = "documents"
    processor_cache_bytes: int = Field(default=536870912, ge=1048576, le=536870912)
    processor_concurrency: int = Field(default=1, ge=1, le=2)
    processor_max_unit_memory_bytes: int = Field(default=1073741824, ge=268435456, le=1610612736)
    processor_memory_budget_bytes: int = Field(default=1879048192, ge=536870912, le=17179869184)
    processor_cache_ttl_seconds: int = Field(default=3600, ge=60, le=86400)

    @model_validator(mode="after")
    def aggregate_memory_capacity(self) -> Self:
        """Reserve space for every active unit plus the tmpfs source cache."""
        if (
            self.processor_concurrency * self.processor_max_unit_memory_bytes + self.processor_cache_bytes
            > self.processor_memory_budget_bytes
        ):
            raise ValueError("Processor unit capacity plus source cache exceeds its memory budget")
        return self


def load_settings() -> Settings:
    """Supply the required credential explicitly, preserving runtime validation."""
    token = os.environ.get("PROCESSOR_SERVICE_TOKEN", "")
    filename = os.environ.get("PROCESSOR_SERVICE_TOKEN_FILE")
    if filename:
        if token:
            raise ValueError("Configure PROCESSOR_SERVICE_TOKEN or its secret file, not both")
        try:
            data = Path(filename).read_bytes()
            if len(data) > 8192:
                raise ValueError("Secret file too large")
            token = data.decode().strip()
        except (OSError, UnicodeError):
            raise ValueError("Cannot read processor identity secret file") from None
    return Settings(processor_service_token=SecretStr(token))
