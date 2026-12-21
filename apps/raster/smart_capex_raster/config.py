from functools import lru_cache
from typing import Annotated

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    s3_endpoint_url: str = "http://minio:9000"
    s3_access_key: str = "stage1_local_access"
    s3_secret_key: str = "stage1_local_secret"
    s3_bucket: str = "smart-capex-stage1"
    s3_region: str = "us-east-1"
    # Optional directory laid out as <bucket>/<key>. When set, approved objects are
    # read from it instead of S3, so a local stack needs no object-storage server.
    raster_local_store: str | None = None
    raster_artifact_id: str = "stage1-quadrants-cog-v1"
    raster_object_key: str = "fixtures/stage1-quadrants-v1.tif"
    # Optional: when set, the startup cache loads COG artifacts from catalog.
    # When absent, only the Stage 1 bootstrap fixture is available.
    database_url: str | None = None
    # Root shared cache directory. DiskCacheMiddleware owns the single `rasters/` suffix.
    prepared_cache_dir: str = "/var/cache/smart-capex-prepared"
    api_cors_origins: Annotated[tuple[str, ...], NoDecode] = (
        "http://localhost:43173",
        "http://localhost:5173",
    )

    @field_validator("api_cors_origins", mode="before")
    @classmethod
    def parse_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return tuple(item.strip() for item in value.split(",") if item.strip())
        return value

    @property
    def controlled_uri(self) -> str:
        return f"s3://{self.s3_bucket}/{self.raster_object_key}"


@lru_cache
def get_settings() -> Settings:
    return Settings()
