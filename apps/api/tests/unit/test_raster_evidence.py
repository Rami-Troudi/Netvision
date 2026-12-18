from smart_capex_api.main import PHASE2_RASTER_DEFINITIONS
from smart_capex_api.models import (
    RasterEvidenceListResponse,
    RasterEvidenceSummary,
    RasterPhysicalStats,
    RasterRenderMetadata,
)


def test_raster_evidence_definitions_structure():
    assert len(PHASE2_RASTER_DEFINITIONS) >= 6
    overlay_ids = [r["overlay_id"] for r in PHASE2_RASTER_DEFINITIONS]
    assert "ghsl-pop-2025" in overlay_ids
    assert "ghsl-builts-2025" in overlay_ids
    assert "ghsl-smod-2025" in overlay_ids
    assert "esa-worldcover-2021" in overlay_ids
    assert "copernicus-elevation" in overlay_ids
    assert "copernicus-hillshade" in overlay_ids
    terrain_representations = {
        r["representation_id"]
        for r in PHASE2_RASTER_DEFINITIONS
        if r["overlay_id"] == "copernicus-elevation" and r.get("representation_id")
    }
    assert {"elevation_m", "slope_degrees", "local_relief_m", "riley_tri_m"}.issubset(
        terrain_representations
    )
    terrain_palettes = {
        r["representation_id"]: r["default_render"]["colormap_name"]
        for r in PHASE2_RASTER_DEFINITIONS
        if r["overlay_id"] == "copernicus-elevation"
        and r.get("representation_id")
        in {"elevation_m", "slope_degrees", "local_relief_m", "riley_tri_m"}
    }
    assert terrain_palettes == {
        "elevation_m": "terrain",
        "slope_degrees": "ylorrd",
        "local_relief_m": "oranges",
        "riley_tri_m": "magma",
    }


def test_raster_evidence_summary_model():
    summary = RasterEvidenceSummary(
        overlay_id="ghsl-pop-2025",
        artifact_id="stage4-ghsl-pop-2025-v1",
        dataset_id="stage4.ghsl.pop.r2023a",
        name="Population Grid ~100m (GHS-POP 2025)",
        group="demographics",
        status="available",
        published=True,
        authority_category="modelled_global",
        version_epoch="2023 / Epoch 2025",
        resolution="100 m",
        crs="ESRI:54009",
        bounds=[7.4, 30.1, 11.7, 37.6],
        statistics=RasterPhysicalStats(
            min=0.0,
            max=5800.0,
            p95=240.0,
            p99=1850.0,
        ),
        render_metadata=RasterRenderMetadata(
            rescale=[0, 2500],
            colormap_name="blues",
            resampling="bilinear",
        ),
        deferred_reason=None,
    )

    assert summary.published is True
    assert summary.status == "available"
    assert summary.render_metadata.rescale == [0, 2500]

    resp = RasterEvidenceListResponse(rasters=[summary])
    assert len(resp.rasters) == 1
    assert resp.rasters[0].overlay_id == "ghsl-pop-2025"


def test_raster_render_metadata_contracts():
    constrained = next(
        r for r in PHASE2_RASTER_DEFINITIONS if r["overlay_id"] == "ins-constrained-pop-2024"
    )
    assert constrained["authority_category"] == "derived_official_tunisia"
    assert constrained["default_render"]["nodata"] == -200
    assert constrained["default_render"]["resampling"] == "bilinear"

    pop_def = next(r for r in PHASE2_RASTER_DEFINITIONS if r["overlay_id"] == "ghsl-pop-2025")
    assert pop_def["default_render"].get("colormap_name") is None
    assert pop_def["default_render"]["legend_range"] == [0, 60]
    assert pop_def["default_render"]["nodata"] == -200
    assert pop_def["default_render"]["colormap"][0][1] == [0, 0, 0, 0]
    assert pop_def["default_render"]["resampling"] == "bilinear"

    builts_def = next(r for r in PHASE2_RASTER_DEFINITIONS if r["overlay_id"] == "ghsl-builts-2025")
    assert builts_def["default_render"]["colormap_name"] == "oranges"
    assert builts_def["default_render"]["rescale"] == [0, 1100]
    assert builts_def["default_render"]["resampling"] == "bilinear"

    smod_def = next(r for r in PHASE2_RASTER_DEFINITIONS if r["overlay_id"] == "ghsl-smod-2025")
    assert smod_def["default_render"]["resampling"] == "nearest"
    assert "colormap" in smod_def["default_render"]
    assert "30" in smod_def["default_render"]["colormap"]
    assert "10" in smod_def["default_render"]["colormap"]

    worldcover_def = next(
        r for r in PHASE2_RASTER_DEFINITIONS if r["overlay_id"] == "esa-worldcover-2021"
    )
    assert worldcover_def["default_render"]["resampling"] == "nearest"
    assert "colormap" in worldcover_def["default_render"]
    assert "10" in worldcover_def["default_render"]["colormap"]


def test_deferred_raster_evidence_summary():
    deferred = RasterEvidenceSummary(
        overlay_id="copernicus-elevation",
        artifact_id="stage4-copdem-glo30-v1",
        dataset_id="stage4.copernicus.dem.glo30",
        name="Elevation ~30m (Copernicus DEM)",
        group="environment",
        status="deferred",
        published=False,
        authority_category="remote_sensing",
        version_epoch="2022",
        resolution="30 m",
        crs=None,
        bounds=None,
        statistics=None,
        render_metadata=RasterRenderMetadata(
            rescale=[0, 1544],
            colormap_name="terrain",
        ),
        deferred_reason="Copernicus Data Space access credentials required",
    )

    assert deferred.published is False
    assert deferred.status == "deferred"
    assert deferred.deferred_reason is not None
