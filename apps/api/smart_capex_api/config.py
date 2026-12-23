from functools import lru_cache
from typing import Annotated

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql://smart_capex:stage1_local_only@postgres:5432/smart_capex"
    redis_url: str = "redis://redis:6379/0"
    raster_service_url: str = "http://raster:8001"
    martin_service_url: str = "http://martin:3000"
    forecast_service_url: str = "http://forecast-api:4001"
    prepared_cache_dir: str = "/var/cache/smart-capex-prepared"
    api_cors_origins: Annotated[tuple[str, ...], NoDecode] = (
        "http://localhost:43173",
        "http://localhost:5173",
    )
    cache_ttl_seconds: int = 60
    build_sha: str = "development"
    telemetry_max_events: int = 2000
    operational_site_details_key: str = ""
    capex_model_dir: str = ""
    """Private folder of the learned CAPEX model (see capex_model.py)."""
    import_dir: str = "/var/lib/netvision-import"
    """Files of the import page (see ingest/store.py). They never leave this computer."""

    @field_validator("api_cors_origins", mode="before")
    @classmethod
    def parse_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return tuple(item.strip() for item in value.split(",") if item.strip())
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
