import importlib.util
from pathlib import Path

import numpy as np

SCRIPT = Path(__file__).parents[4] / "scripts" / "publish_stage7_ins_constrained_population.py"
SPEC = importlib.util.spec_from_file_location("stage7_ins_constrained_population", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_constrain_population_conserves_each_official_total():
    weights = np.array([[1.0, 3.0], [0.0, 0.0]])
    built_weights = np.array([[0.0, 0.0], [2.0, 1.0]])
    labels = np.array([[1, 1], [2, 2]], dtype=np.int32)
    output, audit = MODULE.constrain_population(
        weights, labels, {1: 40.0, 2: 10.0}, built_weights=built_weights
    )

    assert np.isclose(output[labels == 1].sum(dtype=np.float64), 40.0, atol=0.01)
    assert np.isclose(output[labels == 2].sum(dtype=np.float64), 10.0, atol=0.01)
    assert audit[1]["method"] == "ghs_pop_weighted"
    assert audit[2]["method"] == "ghs_built_weighted"


def test_no_spatial_evidence_is_unavailable_not_uniform():
    weights = np.zeros((1, 3), dtype=np.float64)
    labels = np.array([[7, 7, 7]], dtype=np.int32)
    output, audit = MODULE.constrain_population(weights, labels, {7: 30.0})

    assert audit[7]["status"] == "unavailable"
    assert audit[7]["method"] == "unavailable"
    assert np.all(output[labels == 7] == MODULE.NODATA)


def test_governed_building_weight_fallback_conserves_total():
    weights = np.zeros((1, 2), dtype=np.float64)
    labels = np.array([[8, 8]], dtype=np.int32)
    building_weights = np.array([[1.0, 3.0]], dtype=np.float64)
    output, audit = MODULE.constrain_population(
        weights, labels, {8: 12.0}, building_weights=building_weights
    )

    assert audit[8]["method"] == "building_weighted"
    assert np.isclose(output[labels == 8].sum(dtype=np.float64), 12.0, atol=0.01)


def test_unlabelled_cells_remain_nodata_and_missing_cells_are_reported():
    output, audit = MODULE.constrain_population(
        np.array([[2.0, 1.0]]),
        np.array([[1, 0]], dtype=np.int32),
        {1: 7.0, 2: 3.0},
    )

    assert output[0, 0] == 7.0
    assert output[0, 1] == MODULE.NODATA
    assert audit[2]["status"] == "unavailable"
