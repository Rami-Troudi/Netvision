// The map: base map, network layers and clicks.
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-csp-worker.js?url';
import { verifySatellitePreflight } from '../../map/satellite';
import { addNetworkLayers, cellFeatures, sectorFeatures, selectionFeatures, siteFeatures } from '../networkLayers';
import { t } from '../text';
import { showCellPopup, showSiteInfoPanel } from './cellCard';
import { showNotification } from './dialogs';
import { getLivePointProperties } from './features';
import { hideLoading } from './start';
import { CONFIG, runtime, state } from './state';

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

const STYLE_TIMEOUT_MS = 10000;

const TUNISIA_BOUNDS = [[7.4, 30.1], [11.7, 37.6]];

/** Room for the map controls above the network; on a phone they only take the left side. */
function mapPadding() {
    const rows = window.innerWidth > 992 ? document.querySelector('.map-controls')?.offsetHeight || 0 : 0;
    return { top: Math.max(100, rows + 30), right: 20, bottom: 20, left: 20 };
}

function basemapStyle(key) {
    if (key === 'streets') return runtime.basemapStyleUrl;
    if (key === 'territory') {
        return {
            version: 8,
            glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
            sources: { territory: { type: 'geojson', data: `${runtime.apiUrl}/v1/evidence/tunisia-boundary` } },
            layers: [
                { id: 'background', type: 'background', paint: { 'background-color': '#EEEEEE' } },
                { id: 'territory', type: 'fill', source: 'territory', paint: { 'fill-color': '#FFFFFF' } },
                { id: 'territory-edge', type: 'line', source: 'territory', paint: { 'line-color': '#000000', 'line-width': 1.5 } },
            ],
        };
    }
    return {
        version: 8,
        glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sources: {
            imagery: {
                type: 'raster',
                tiles: [`${runtime.satelliteUrl}/{z}/{y}/{x}`],
                tileSize: 256,
                maxzoom: 19,
                attribution: 'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community',
            },
        },
        layers: [
            { id: 'background', type: 'background', paint: { 'background-color': '#EEEEEE' } },
            { id: 'imagery', type: 'raster', source: 'imagery' },
        ],
    };
}

export function initMap() {
    maplibregl.setWorkerUrl(workerUrl);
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
    // The Plan style names a few icons that its sprite does not contain.
    map.on('styleimagemissing', ({ id }) => {
        if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    state.popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 15, maxWidth: '280px' });

    // Runs again after each basemap change, which clears the layers.
    map.on('style.load', () => {
        styleLoading = false;
        addNetworkLayers(map, CONFIG.COLORS.CONGESTED);
        applyLayerVisibility();
        updateMapData();
        state.workbench?.install();
    });
    map.on('error', ({ error }) => {
        console.error('Map:', error?.message || error);
        // Before the style is there, only the style itself can fail.
        if (styleLoading) useOutlineMap();
    });
    awaitStyle();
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

/** Satellite needs a tile service that a server may lack: check it first, else keep the current map. */
let basemapRequest = 0;

export async function switchBasemap(key) {
    // Another base map can be chosen while the check runs: the last choice wins.
    const request = ++basemapRequest;
    if (key === 'satellite') {
        const wanted = document.getElementById('basemap-select');
        try {
            await verifySatellitePreflight(runtime.satelliteUrl);
        } catch {
            if (request !== basemapRequest) return;
            if (wanted) wanted.value = state.basemap;
            showNotification(t('Satellite imagery is not available on this server.'), 'warning');
            return;
        }
        if (request !== basemapRequest) return;
    }
    // No diff: a full reload fires style.load, which puts the network back.
    state.basemap = key;
    const select = document.getElementById('basemap-select');
    if (select) select.value = key;
    // A style with relief on cannot be replaced cleanly; the workbench puts it back.
    if (state.map?.getTerrain()) state.map.setTerrain(null);
    awaitStyle();
    state.map?.setStyle(basemapStyle(key), { diff: false });
}

// The network is drawn on top of a style: without one, the map stays empty.
let styleLoading = false;

let styleTimer = 0;

function awaitStyle() {
    styleLoading = true;
    clearTimeout(styleTimer);
    styleTimer = setTimeout(() => { if (styleLoading) useOutlineMap(); }, STYLE_TIMEOUT_MS);
}

/** The street map comes from the internet, which a server may not reach. */
function useOutlineMap() {
    if (state.basemap !== 'streets') return;
    showNotification(t('The street map does not answer. The outline map is shown instead.'), 'info');
    switchBasemap('territory');
}

export function toggleMapFullscreen() {
    const full = document.body.classList.toggle('map-fullscreen');
    document.getElementById('btn-map-fullscreen')?.setAttribute('aria-pressed', String(full));
}
