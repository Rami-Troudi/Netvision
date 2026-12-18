from smart_capex_api.main import network_sites_etag


def test_network_site_etag_is_revision_addressed_and_stable():
    first = network_sites_etag("stage5-network-2026-09-10")
    assert first == network_sites_etag("stage5-network-2026-09-10")
    assert first.startswith('"network-sites-')
    assert first != network_sites_etag("stage5-network-2026-09-11")


def test_etag_matches_uses_weak_comparison_and_lists():
    from smart_capex_api.main import etag_matches

    etag = network_sites_etag("rev-1")
    assert etag_matches(etag, etag)
    assert etag_matches(f"W/{etag}", etag)
    assert etag_matches(f'"other", {etag}', etag)
    assert etag_matches("*", etag)
    assert not etag_matches(None, etag)
    assert not etag_matches('"other"', etag)
