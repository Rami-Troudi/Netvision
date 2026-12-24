import pytest

from netvision.ingest import store


@pytest.fixture
def box(tmp_path):
    return store.Store(tmp_path / "import")
