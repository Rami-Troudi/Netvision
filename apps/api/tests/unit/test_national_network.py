import importlib
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

from smart_capex_api.models import NetworkSiteFeatureProperties

ROOT = Path(__file__).resolve().parents[4]
INVENTORY = ROOT / "data/mock/current_network/tunisia_sites_v2.csv"


@pytest.mark.parametrize(
    "field",
    [
        "cell",
        "sector",
        "azimuth",
        "PCI",
        "PSC",
        "TAC",
        "LAC",
        "eNodeB",
        "bands",
        "frequency",
        "antenna_height",
        "tilt",
        "power",
        "KPI",
        "traffic",
        "throughput",
        "PRB",
        "QoS",
    ],
)
def test_public_site_contract_rejects_radio_detail(field):
    with pytest.raises(ValidationError):
        NetworkSiteFeatureProperties(
            site_id="TN-MOCK-000001",
            site_name="Site synthétique",
            coverage_range_m=1200,
            urban_class="DENSE_URBAN",
            **{field: 123},
        )


def test_national_renderer_uses_tiles_and_generic_identifiers():
    hook = (ROOT / "apps/web/src/overlay/useNetworkOverlay.ts").read_text()
    assert "cog/tiles/WebMercatorQuad" in hook
    assert "generateCoverageCanvas" not in hook
    assert "toDataURL" not in hook
    assert "sousse-" not in hook
    assert "point_count" in hook
    assert "SOUSSE_BOUNDS" not in (ROOT / "apps/web/src/overlay/networkCoverage.ts").read_text()


def test_constrained_generation_is_deterministic(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    generator = importlib.import_module("generate_national_network")
    monkeypatch.setattr(generator, "REFERENCE", tmp_path)
    monkeypatch.setattr(generator, "TARGET", 40)
    (tmp_path / "derived").mkdir()
    xy = np.array([(x * 1100, y * 1100) for x in range(20) for y in range(10)], dtype=float)
    rng = np.random.default_rng(21)
    np.savez(
        tmp_path / "derived/generator_inputs.npz",
        xy=xy,
        classes=np.zeros(len(xy), dtype=int),
        components=rng.random((len(xy), 6)),
        density=rng.integers(100, 10000, len(xy)),
        dot_xy=xy,
    )
    first = generator.generate(range_fraction=0.35)
    second = generator.generate(range_fraction=0.35)
    for index in (1, 2, 3, 4, 5):
        assert np.array_equal(first[index], second[index])
    assert len(first[1]) == len(set(first[1])) == 40
    assert np.all((first[3] >= 800) & (first[3] <= 1500))
    # Direct union independently confirms each population point is counted only once.
    distances = np.linalg.norm(xy[:, None, :] - xy[first[1]][None, :, :], axis=2)
    assert np.array_equal(first[5], (distances <= first[3]).any(axis=1))


