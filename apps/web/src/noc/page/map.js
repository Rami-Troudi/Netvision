// The map: base map, network layers and clicks.
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-csp-worker.js?url';
import { basemapStyle, readTileFiles } from '../../map/basemaps';
import { addNetworkLayers, cellFeatures, sectorFeatures, selectionFeatures, siteFeatures } from '../networkLayers';
import { t } from '../text';
import { showCellPopup, showSiteInfoPanel } from './cellCard';
import { showNotification } from './dialogs';
import { getLivePointProperties } from './features';
import { hideLoading } from './start';
import { CONFIG, state } from './state';

/** Sector shapes are only built for the cells in view: the network has tens of thousands. */
export function updateVisibleSectors() {
    const source = state.map?.getSource('sectors');
    if (!source) return;
    let features = [];
    if (!state.layers.heatmap && state.layers.sectors) {
        const bounds = state.map.getBounds();
        const view = { west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() };
        features = sectorFeatures(state.filteredSectorFeatures.map((f) => state.pointFeatures[f.id]), view, state.map.getZoom());
    }
    source.setData({ type: 'FeatureCollection', features });
}

export function updateSelection() {
    state.map?.getSource('selection')?.setData({ type: 'FeatureCollection', features: selectionFeatures(state.selectedCellName) });
}

export function updateMapData() {
    if (!state.map?.getSource('cells')) return;
    // The heatmap weighs every cell; the dots show one site each.
    state.map.getSource('cells').setData({ type: 'FeatureCollection', features: state.layers.heatmap ? cellFeatures(state.filteredPointFeatures) : [] });
    state.map.getSource('sites').setData({ type: 'FeatureCollection', features: siteFeatures(state.filteredPointFeatures) });
    updateVisibleSectors();
    updateSelection();
}

export function setViewMode(mode) {
    if (!state.map) return;
    state.workbench?.set3d(mode === '3d');
    setViewButtons(mode);
}

export function setViewButtons(mode) {
    document.querySelectorAll('.toggle-btn[data-view]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.view === mode);
        btn.setAttribute('aria-pressed', String(btn.dataset.view === mode));
    });
}

export function resetView() {
    if (!state.map) return;
    const bounds = new maplibregl.LngLatBounds();
    const features = state.filteredPointFeatures.length ? state.filteredPointFeatures : state.pointFeatures;
    features.forEach(f => bounds.extend(f.geometry.coordinates));
    if (features.length > 0) {
        state.map.fitBounds(bounds, { padding: mapPadding(), maxZoom: 13 });
    } else {
        state.map.fitBounds(TUNISIA_BOUNDS, { padding: mapPadding() });
    }
}

const TUNISIA_BOUNDS = [[7.4, 30.1], [11.7, 37.6]];

/** Room for the map controls above the network; on a phone they only take the left side. */
function mapPadding() {
    const rows = window.innerWidth > 992 ? document.querySelector('.map-controls')?.offsetHeight || 0 : 0;
    return { top: Math.max(100, rows + 30), right: 20, bottom: 20, left: 20 };
}

export function initMap() {
    maplibregl.setWorkerUrl(workerUrl);
    readTileFiles();
    const map = new maplibregl.Map({
        container: 'map',
        style: basemapStyle('streets'),
        bounds: TUNISIA_BOUNDS,
        fitBoundsOptions: { padding: mapPadding() },
        renderWorldCopies: false,
        attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl(), 'bottom-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    state.map = map;
    window.__NETVISION_MAP__ = map;
    state.popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 15, maxWidth: '280px' });

    // Runs again after each basemap change, which clears the layers.
    map.on('style.load', () => {
        addNetworkLayers(map, CONFIG.COLORS.CONGESTED);
        applyLayerVisibility();
        updateMapData();
        state.workbench?.install();
    });
    // The street style names a few icons that its image does not hold.
    map.on('styleimagemissing', ({ id }) => map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) }));
    map.on('error', ({ error, sourceId }) => {
        if (sourceId !== 'satellite') return console.error('Map:', error?.message || error);
        if (offline) return;
        offline = true;
        showNotification(t('Satellite images need the internet, which does not answer.'), 'warning');
    });
    map.on('moveend', updateVisibleSectors);
    map.once('idle', hideLoading);
    // A basemap that does not answer must not hide the network.
    setTimeout(hideLoading, 8000);
    new ResizeObserver(() => map.resize()).observe(document.getElementById('map'));
    setupMapInteractions(map);
}

export function applyLayerVisibility() {
    const { heatmap, sectors, sites, labels, rings } = state.layers;
    const visible = {
        'cells-heatmap': heatmap,
        'sectors-fill': !heatmap && sectors,
        'sectors-outline': !heatmap && sectors,
        'sites-points': !heatmap && sites,
        'sites-congested-ring': !heatmap && rings,
        'sites-labels': !heatmap && labels,
    };
    Object.entries(visible).forEach(([id, on]) => {
        if (state.map?.getLayer(id)) state.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    });
}

function setupMapInteractions(map) {
    const hit = (point) => {
        const layers = ['sites-points', 'sectors-fill'].filter((id) => map.getLayer(id));
        const features = layers.length ? map.queryRenderedFeatures(point, { layers }) : [];
        // A dot covers the whole site, a sector is one cell: sectors win once they are drawn.
        return features.find((f) => f.layer.id === 'sectors-fill') || features[0] || null;
    };
    map.on('click', (e) => {
        if (state.workbench?.toolClick(e)) return;
        const feature = hit(e.point);
        if (!feature) {
            state.workbench?.areaClick(e);
            return;
        }
        const p = getLivePointProperties(feature);
        showSiteInfoPanel(p.site_name, p.cell_name);
        map.flyTo({ center: state.pointFeatures[p.id].geometry.coordinates, zoom: Math.max(map.getZoom(), 14) });
    });
    let hovered = null;
    map.on('mousemove', (e) => {
        if (state.workbench?.toolActive()) {
            state.popup.remove();
            hovered = null;
            return;
        }
        // The panel already shows the selected cell.
        const found = hit(e.point);
        map.getCanvas().style.cursor = found ? 'pointer' : '';
        const open = !document.getElementById('cell-info-panel')?.classList.contains('hidden');
        const feature = open && found?.properties.cell_name === state.selectedCellName ? null : found;
        const id = feature?.id ?? null;
        if (id === hovered) return;
        hovered = id;
        if (feature) showCellPopup(getLivePointProperties(feature), e.lngLat);
        else state.popup.remove();
    });
    map.on('mouseout', () => {
        hovered = null;
        state.popup.remove();
    });
}

export function setVisualizationMode(mode) {
    state.layers.heatmap = mode === 'heatmap';
    applyLayerVisibility();
    document.querySelectorAll('.toggle-btn[data-viz]').forEach((b) => {
        b.classList.toggle('active', b.dataset.viz === mode);
        b.setAttribute('aria-pressed', String(b.dataset.viz === mode));
    });
    updateMapData();
}

/** Said once for each time the satellite map is chosen, not for each missing image. */
let offline = false;

export function switchBasemap(key) {
    offline = false;
    state.basemap = key;
    const select = document.getElementById('basemap-select');
    if (select) select.value = key;
    // A style with relief on cannot be replaced cleanly; the workbench puts it back.
    if (state.map?.getTerrain()) state.map.setTerrain(null);
    // No diff: a full reload fires style.load, which puts the network back.
    state.map?.setStyle(basemapStyle(key), { diff: false });
}

export function toggleMapFullscreen() {
    const full = document.body.classList.toggle('map-fullscreen');
    document.getElementById('btn-map-fullscreen')?.setAttribute('aria-pressed', String(full));
}
