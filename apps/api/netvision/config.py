from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = "postgresql://netvision:netvision@db:5432/netvision"
    import_dir: Path = Path("/var/lib/netvision-import")
    """Files of the import page (see ingest/store.py). They never leave this computer."""
    first_network: bool = True
    """Make and load the synthetic network when the database holds none."""


@lru_cache
def get_settings() -> Settings:
    return Settings()
