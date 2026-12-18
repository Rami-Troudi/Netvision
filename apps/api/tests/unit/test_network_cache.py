from smart_capex_api.main import network_sites_etag


def test_network_site_etag_is_revision_addressed_and_stable():
    first = network_sites_etag("stage5-network-2026-09-10")
    assert first == network_sites_etag("stage5-network-2026-09-10")
    assert first.startswith('"network-sites-')
    assert first != network_sites_etag("stage5-network-2026-09-11")
