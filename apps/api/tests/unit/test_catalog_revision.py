from smart_capex_api.main import catalog_revision_fingerprint


def test_catalog_revision_is_deterministic_and_metadata_sensitive() -> None:
    first = {
        "datasets": [{"id": "dataset", "title": "Initial"}],
        "versions": [{"id": "dataset.v1", "version": "v1"}],
        "artifacts": [{"id": "artifact", "metadata": {"b": 2, "a": 1}}],
    }
    reordered = {
        "artifacts": [{"metadata": {"a": 1, "b": 2}, "id": "artifact"}],
        "versions": [{"version": "v1", "id": "dataset.v1"}],
        "datasets": [{"title": "Initial", "id": "dataset"}],
    }
    changed = {**first, "datasets": [{"id": "dataset", "title": "Changed"}]}

    assert catalog_revision_fingerprint(first) == catalog_revision_fingerprint(reordered)
    assert catalog_revision_fingerprint(first) != catalog_revision_fingerprint(changed)
