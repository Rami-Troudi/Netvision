// NetVision NOC console, restored from the April 2026 version (c32c7fd) with
// the same layout. It is plain DOM code: `markup.ts` holds the page and
// `consoleData.ts` feeds it from the V3 engine and simulator.
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-csp-worker.js?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import Chart from 'chart.js/auto';
import { ACTIONS, ConsoleData, CQI_WEAK, TA_STEP_M } from './consoleData';
import { V3_SIM_PARAMS } from '../radio/v3Model';
import { getRuntimeConfig } from '../config';
import { verifySatellitePreflight } from '../map/satellite';
import { installIcons } from './icons';
import { parseTimestampValue } from './timestampParsing';
import { buildFeatureUpdateMapFromPayload } from './featureUpdateContract';
import { summarize } from './network';
import { addNetworkLayers, cellFeatures, sectorFeatures, selectionFeatures, setNetworkShapes, siteFeatures } from './networkLayers';
import { announce, dialogClosed, dialogOpened, installAccordion, openPanel, trapFocus } from './panels';
import { createWorkbench } from './workbench';

const runtime = getRuntimeConfig();
const api = new ConsoleData(runtime.apiUrl);

// ============================================
// NETVISION DIGITAL TWIN - TIME-SERIES EDITION
// ============================================

// --- Configuration ---
const CONFIG = {
    DEFAULT_BEAMWIDTH: 60,
    DEFAULT_RADIUS_METERS: 400,
    TA_TO_METERS: TA_STEP_M,
    MIN_RADIUS: 150,
    MAX_RADIUS: 2000,
    MAX_ALERTS_RENDER: 50,
    CQI_THRESHOLD: CQI_WEAK,
    PLAY_INTERVAL_MS: 500,

    BAND_RADIUS: {
        L800: 1500,
        L1800: 800,
        L2100: 600,
        L2300T: 400,
        L2600: 500,
        N3500: 350,
        20: 1500,
        8: 1200,
        3: 800,
        1: 600,
        7: 500,
        38: 400,
        40: 350,
        41: 300
    },
    
    // Orange functional colours carry the status; orange itself stays for selection.
    COLORS: {
        CONGESTED: '#CD3C14',
        HIGH_LOAD: '#FF7900',
        MEDIUM_LOAD: '#FFCC00',
        LOW_LOAD: '#9BD770',
        HEALTHY: '#228722',
        IDLE: '#4BB4E6',
        NO_DATA: '#999999',
        CQI_POOR: '#7A4FB5'
    },
    CHART: { TEXT: '#000000', GRID: '#DDDDDD', BEFORE: '#999999', AFTER: '#FF7900', SERIES: '#085EBD' }
};

const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
if (reducedMotion) Chart.defaults.animation = false;

/** A canvas says nothing to a screen reader: its label gives the title and the values. */
const chartLabels = {
    id: 'chartLabels',
    afterUpdate({ canvas, data, options }) {
        if (!canvas.id) return;
        const card = canvas.closest('.analytics-card, .explore-chart-card')?.querySelector('h3')?.textContent;
        const title = card || (options.plugins?.title?.display ? options.plugins.title.text : 'Before and after');
        const number = (value) => Number(value ?? 0).toLocaleString('en-US', { maximumFractionDigits: 1 });
        const parts = data.datasets.map((set) => {
            const name = set.label ? `${set.label}: ` : '';
            if (set.data.length <= 12) return name + data.labels.map((label, i) => `${label} ${number(set.data[i])}`).join(', ');
            return `${name}${set.data.length} values from ${data.labels[0]} to ${data.labels.at(-1)}, between ${number(Math.min(...set.data))} and ${number(Math.max(...set.data))}`;
        });
        canvas.setAttribute('aria-label', `${title}. ${parts.join('. ')}.`);
    },
};
Chart.register(chartLabels);

const IMPORT_REALISM_POLICY = Object.freeze({
    strictScopeToReference: true,
    strictNoFallback: false,
    hideSectorsWithoutTa: true,
});

// --- State Management ---
const state = {
    baseline: {},
    timeIndex: [],
    currentTimeIndex: 0,
    currentObservations: {},
    currentStats: null,
    globalStats: null,
    customDataset: {
        active: false,
        sessionId: '',
        createdAt: '',
        importedFiles: [],
        slices: [],
        realismPolicy: { ...IMPORT_REALISM_POLICY },
        dataQuality: null,
    },
    liveDatasetSnapshot: null,
    
    siteHierarchy: {},
    selectedSite: null,
    selectedCellName: null,
    currentRecommendations: [],

    features: [],
    pointFeatures: [],
    sectorFeatures: [],
    filteredPointFeatures: [],
    filteredSectorFeatures: [],
    
    map: null,
    popup: null,
    isPlaying: false,
    playInterval: null,
    playSpeed: 1,
    isLoadingSlice: false,
    analyticsModalOpen: false,
    
    filters: {
        status: { congested: true, 'high-load': true, normal: true, idle: true, 'no-data': false, 'poor-cqi': true },
        bands: {},
        issueTypes: {},
        loadRange: [0, 100],
        severityRange: [0, 100],
        showLowCQIOnly: false
    },
    layers: {
        sectors: true,
        sites: true,
        labels: false,
        rings: true,
        heatmap: false
    },
    charts: {
        issues: null,
        severity: null,
        bands: null,
        load: null
    },
    cellGeometryMeta: {},
    /** Map functions added around the network: areas, layers, tools, history. */
    workbench: null,
    basemap: 'streets',
    /** Cell names of the area or selection shown on the left; null is everything. */
    scope: null,
};

const importState = {
    headers: [],
    allRows: [],
    previewRows: [],
    inferredMapping: {},
    matchScores: {},
    mapping: {},
    mappingSource: {},
    columnAssignments: {},
    columnSource: {},
    selectedFileName: '',
    detectedType: 'unknown',
    selectedType: 'reference',
    detectionReasons: [],
    totalRows: 0,
    profileSuggestion: null,
    profileBannerDismissed: false,
    sessionMode: 'new',
    strictNoFallback: false,
    pendingImportPayload: null,
    pendingImportOptions: null,
    parseInProgress: false,
};

const dataWorkerBridge = {
    worker: null,
    requestSeq: 0,
    pending: new Map(),
    disabled: false,
};

let hasInitialized = false;
// --- Utilities ---
function debounce(fn, wait) {
    let t;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), wait);
    };
}

function parseTimestamp(ts) {
    return parseTimestampValue(ts);
}

function getCellStatus(obs) {
    if (!obs) return 'no-data';
    if (obs.congested) return 'congested';
    if (obs.cqi !== null && obs.cqi !== undefined && obs.cqi < CONFIG.CQI_THRESHOLD) return 'poor-cqi';
    if (obs.load === null) return 'no-data';
    if (obs.load === 0) return 'idle';
    if (obs.load >= 70) return 'high-load';
    return 'normal';
}

function formatNumber(num, decimals = 1) {
    if (num === null || num === undefined) return 'N/A';
    return Number(num).toFixed(decimals);
}

function formatThroughput(kbps) {
    if (kbps === null || kbps === undefined) return 'N/A';
    if (kbps >= 1000) return (kbps / 1000).toFixed(1) + ' Mbps';
    return kbps.toFixed(0) + ' Kbps';
}

function formatLargeNumber(num) {
    if (num === null || num === undefined) return '--';
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return String(num);
}

function calculateCellRadius(band, ta) {
    let baseRadius = CONFIG.BAND_RADIUS[band] || CONFIG.DEFAULT_RADIUS_METERS;
    const taMetersRaw = Number(ta) * CONFIG.TA_TO_METERS;
    if (Number.isFinite(taMetersRaw) && taMetersRaw > 0) {
        // Blend static band footprint with live TA so radius changes stay visible but stable.
        const blended = baseRadius * 0.55 + taMetersRaw * 0.9;
        baseRadius = Math.round(blended / 10) * 10;
    }
    return Math.max(CONFIG.MIN_RADIUS, Math.min(CONFIG.MAX_RADIUS, baseRadius));
}

function getObservationTA(obs) {
    const taCandidate = obs?.ta ?? obs?.timing_advance ?? obs?.avg_ta ?? obs?.ta_avg ?? null;
    const ta = Number(taCandidate);
    return Number.isFinite(ta) ? ta : null;
}

/** Site and sector from the network inventory; an imported file only has names. */
function cellIdentity(cellName) {
    const info = state.baseline[cellName];
    if (info?.site_id) return { siteName: info.site_id, antenna: info.sector, cellNum: 0 };
    return parseCellName(cellName);
}

function parseCellName(cellName) {
    const parts = cellName.split('_');
    if (parts.length < 3) return { siteName: parts[0] || cellName, antenna: '', cellNum: 0 };
    const siteName = `${parts[0]}_${parts[1]}`;
    const suffix = parts.slice(2).join('_');
    const match = suffix.match(/^([a-zA-Z]+)(\d+)$/);
    if (match) {
        return { siteName, antenna: match[1].toLowerCase(), cellNum: parseInt(match[2], 10) };
    }
    return { siteName, antenna: suffix.toLowerCase(), cellNum: 0 };
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function sanitizeRichHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html ?? '');
    template.content.querySelectorAll('script, iframe, object, embed').forEach(el => el.remove());
    template.content.querySelectorAll('*').forEach(el => {
        Array.from(el.attributes).forEach(attr => {
            const name = attr.name.toLowerCase();
            const value = attr.value || '';
            if (name.startsWith('on')) {
                el.removeAttribute(attr.name);
            } else if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(value)) {
                el.removeAttribute(attr.name);
            }
        });
    });
    return template.innerHTML;
}





function formatTimestampFromDate(date) {
    const d = date instanceof Date ? date : new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hour = String(d.getHours()).padStart(2, '0');
    const minute = String(d.getMinutes()).padStart(2, '0');
    return `${day}-${month}-${year} ${hour}:${minute}`;
}

function ensureDataWorker() {
    if (dataWorkerBridge.disabled || typeof window === 'undefined' || typeof Worker === 'undefined') {
        return null;
    }

    if (dataWorkerBridge.worker) {
        return dataWorkerBridge.worker;
    }

    try {
        const worker = new Worker(new URL('./dataWorker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (event) => {
            const { id, ok, data, error } = event.data || {};
            const pending = dataWorkerBridge.pending.get(id);
            if (!pending) return;
            clearTimeout(pending.timer);
            dataWorkerBridge.pending.delete(id);
            if (ok) pending.resolve(data);
            else pending.reject(new Error(error || 'Worker request failed'));
        };
        worker.onerror = (event) => {
            console.error('Data worker crashed:', event?.message || event);
            dataWorkerBridge.disabled = true;
            dataWorkerBridge.pending.forEach((pending) => {
                clearTimeout(pending.timer);
                pending.reject(new Error('Data worker is unavailable'));
            });
            dataWorkerBridge.pending.clear();
            try {
                worker.terminate();
            } catch {
                // ignore
            }
            dataWorkerBridge.worker = null;
        };
        dataWorkerBridge.worker = worker;
        return worker;
    } catch (err) {
        dataWorkerBridge.disabled = true;
        console.warn('Web Worker is unavailable in this browser context:', err);
        return null;
    }
}

async function callDataWorker(action, payload = {}, timeoutMs = 30000) {
    const worker = ensureDataWorker();
    if (!worker) {
        throw new Error('Web Worker unavailable');
    }

    const id = `${Date.now()}_${++dataWorkerBridge.requestSeq}`;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            dataWorkerBridge.pending.delete(id);
            reject(new Error(`Worker request timed out (${action})`));
        }, timeoutMs);

        dataWorkerBridge.pending.set(id, { resolve, reject, timer });
        worker.postMessage({ id, action, payload });
    });
}










async function buildSiteHierarchy() {
    const hierarchy = await callDataWorker('buildSiteHierarchy', state.baseline, 60000);
    if (!hierarchy || typeof hierarchy !== 'object') {
        throw new Error('Worker returned invalid site hierarchy payload');
    }
    state.siteHierarchy = hierarchy;
}

function getLivePointProperties(mapFeature) {
    const featureId = Number(mapFeature?.id ?? mapFeature?.properties?.id);
    if (!Number.isInteger(featureId) || featureId < 0 || featureId >= state.pointFeatures.length) {
        return mapFeature?.properties || {};
    }
    return state.pointFeatures[featureId]?.properties || mapFeature?.properties || {};
}

function computeSiteLiveStats(site) {
    let totalCells = 0;
    let congestedCells = 0;
    let lowCQI = 0;
    let avgLoad = 0;
    let avgCQI = 0;
    let loadCount = 0;
    let cqiCount = 0;

    Object.values(site.antennas).forEach(ant => {
        ant.cells.forEach(cell => {
            totalCells++;
            const obs = state.currentObservations[cell.cellName];
            if (obs) {
                if (obs.congested) congestedCells++;
                if (obs.cqi !== null && obs.cqi < CONFIG.CQI_THRESHOLD) lowCQI++;
                if (obs.load !== null && obs.load !== undefined) {
                    avgLoad += obs.load;
                    loadCount++;
                }
                if (obs.cqi !== null && obs.cqi !== undefined) {
                    avgCQI += obs.cqi;
                    cqiCount++;
                }
            }
        });
    });

    return {
        totalCells,
        congestedCells,
        lowCQI,
        avgLoad: loadCount ? avgLoad / loadCount : 0,
        avgCQI: cqiCount ? avgCQI / cqiCount : 0
    };
}

// --- Data Processing ---
function buildFeaturesForTime() {
    const pointFeatures = [];
    const sectorFeatures = [];
    const sites = new Map();
    state.cellGeometryMeta = {};
    
    let index = 0;
    for (const [cellName, baseInfo] of Object.entries(state.baseline)) {
        const center = [baseInfo.longitude, baseInfo.latitude];
        const azimuth = baseInfo.azimuth || 0;
        const band = baseInfo.frequency_band;
        const { siteName, antenna, cellNum } = cellIdentity(cellName);
        const radius = calculateCellRadius(band, null);
        state.cellGeometryMeta[cellName] = {
            center,
            azimuth,
            radius,
            band,
            siteName,
            antenna,
            cellNum
        };
        
        pointFeatures.push({
            type: 'Feature',
            id: index,
            properties: {
                id: index,
                cell_name: cellName,
                site_name: siteName,
                antenna_id: antenna,
                cell_num: cellNum,
                enodeb_name: baseInfo.enodeb_name,
                place: baseInfo.place || '',
                days_congested: baseInfo.days_congested ?? null,
                days_observed: baseInfo.days_observed ?? null,
                status: 'no-data',
                color: CONFIG.COLORS.NO_DATA,
                opacity: 0.4,
                load: null,
                congested: false,
                issue_type: 'Normal',
                root_cause: '-',
                severity: 0,
                health_score: 100,
                throughput: null,
                cqi: null,
                has_low_cqi: false,
                active_users: null,
                rrc_users: null,
                traffic: null,
                traffic_loss_ue: 0,
                traffic_loss_gb: 0,
                ta: null,
                dynamic_radius_supported: true,
                signal_power: null,
                band,
                azimuth,
                localcell_id: baseInfo.localcell_id,
                duplex: baseInfo.cell_fdd_tdd_indication || 'FDD'
            },
            geometry: { type: 'Point', coordinates: center }
        });
        
        sectorFeatures.push({
            type: 'Feature',
            id: index,
            properties: {
                id: index,
                cell_name: cellName,
                site_name: siteName,
                antenna_id: antenna,
                enodeb_name: baseInfo.enodeb_name,
                status: 'no-data',
                color: CONFIG.COLORS.NO_DATA,
                opacity: 0.4,
                load: null,
                cqi: null,
                has_low_cqi: false,
                congested: false,
                band,
                azimuth,
                radius,
                dynamic_radius_supported: true,
                severity: 0,
                issue_type: 'Normal'
            },
            geometry: null
        });
        
        if (!sites.has(siteName)) {
            sites.set(siteName, { name: siteName, coordinates: center, cells: [] });
        }
        sites.get(siteName).cells.push(cellName);
        
        index++;
    }
    
    setNetworkShapes(state.cellGeometryMeta);
    return { pointFeatures, sectorFeatures, sites: Array.from(sites.values()) };
}

/** Sector length follows the timing advance measured on the day shown. */
function syncSectorRadius(observations = {}) {
    state.sectorFeatures.forEach((feature) => {
        const name = feature.properties.cell_name;
        const meta = state.cellGeometryMeta[name];
        if (meta) meta.radius = calculateCellRadius(meta.band, getObservationTA(observations[name]));
    });
}

function buildFeatureUpdateMap(featureUpdates = []) {
    return buildFeatureUpdateMapFromPayload(featureUpdates);
}

function applyWorkerFeatureUpdates(featureUpdates = []) {
    const updatesByCellName = buildFeatureUpdateMap(featureUpdates);
    const featuresCount = Math.min(state.pointFeatures.length, state.sectorFeatures.length);
    for (let i = 0; i < featuresCount; i++) {
        const pointFeature = state.pointFeatures[i];
        const sectorFeature = state.sectorFeatures[i];
        const cellName = String(pointFeature?.properties?.cell_name || sectorFeature?.properties?.cell_name || '').trim();
        const update = cellName ? updatesByCellName.get(cellName) : null;
        if (!pointFeature || !sectorFeature || !update) continue;

        pointFeature.properties.status = update.status;
        pointFeature.properties.color = update.color;
        pointFeature.properties.opacity = update.opacity;
        pointFeature.properties.load = update.load;
        pointFeature.properties.congested = update.congested;
        pointFeature.properties.issue_type = update.issue_type;
        pointFeature.properties.root_cause = update.root_cause;
        pointFeature.properties.severity = update.severity;
        pointFeature.properties.health_score = update.health_score;
        pointFeature.properties.throughput = update.throughput;
        pointFeature.properties.cqi = update.cqi;
        pointFeature.properties.has_low_cqi = update.has_low_cqi;
        pointFeature.properties.active_users = update.active_users;
        pointFeature.properties.rrc_users = update.rrc_users;
        pointFeature.properties.traffic = update.traffic;
        pointFeature.properties.traffic_loss_ue = update.traffic_loss_ue ?? 0;
        pointFeature.properties.traffic_loss_gb = update.traffic_loss_gb ?? 0;
        pointFeature.properties.ta = update.ta;
        pointFeature.properties.dynamic_radius_supported = update.dynamic_radius_supported !== false;
        pointFeature.properties.signal_power = update.signal_power;

        sectorFeature.properties.status = update.status;
        sectorFeature.properties.color = update.color;
        sectorFeature.properties.opacity = update.sector_opacity;
        sectorFeature.properties.load = update.load;
        sectorFeature.properties.cqi = update.cqi;
        sectorFeature.properties.has_low_cqi = update.has_low_cqi;
        sectorFeature.properties.congested = update.congested;
        sectorFeature.properties.severity = update.severity;
        sectorFeature.properties.issue_type = update.issue_type;
        sectorFeature.properties.dynamic_radius_supported = update.dynamic_radius_supported !== false;
    }
    syncSectorRadius(state.currentObservations);
}

async function updateFeaturesForTime(observations = {}) {
    const cellNames = state.pointFeatures.map((feature) => feature?.properties?.cell_name || '');
    const updates = await callDataWorker(
        'buildFeatureUpdates',
        {
            cellNames,
            observations,
            cqiThreshold: CONFIG.CQI_THRESHOLD,
            colors: CONFIG.COLORS,
        },
        45000
    );

    const isArrayPayload = Array.isArray(updates);
    const isObjectPayload = updates !== null && typeof updates === 'object';
    if (!isArrayPayload && !isObjectPayload) {
        throw new Error('Worker returned invalid feature update payload');
    }
    applyWorkerFeatureUpdates(updates);
}


// --- Site Info Panel ---
function showSiteInfoPanel(siteName, focusCell = null) {
    const site = state.siteHierarchy[siteName];
    if (!site) return;
    state.selectedSite = siteName;
    const firstCell = focusCell || (() => {
        const antennas = Object.values(site.antennas || {});
        if (!antennas.length) return null;
        const firstCells = antennas[0].cells || [];
        return firstCells.length ? firstCells[0].cellName : null;
    })();
    state.selectedCellName = firstCell;
    
    const panel = document.getElementById('cell-info-panel');
    if (!panel) return;
    panel.classList.remove('hidden');
    document.getElementById('cell-info-name').textContent = site.enodeb_name || site.name;

    const {
        totalCells,
        congestedCells,
        lowCQI,
        avgLoad,
        avgCQI
    } = computeSiteLiveStats(site);

    const statusEl = document.getElementById('cell-status');
    let statusClass = 'normal', statusText = 'Healthy';
    if (congestedCells > 0) { statusClass = 'congested'; statusText = `${congestedCells} congested`; }
    else if (lowCQI > 0) { statusClass = 'poor-cqi'; statusText = `${lowCQI} poor CQI`; }
    statusEl.className = `cell-status ${statusClass}`;
    statusEl.textContent = statusText;
    document.getElementById('cell-health').textContent = `Cells: ${totalCells}`;

    const body = document.getElementById('cell-info-body');
    const antennaEntries = Object.entries(site.antennas).sort((a, b) => a[0].localeCompare(b[0]));
    const safeSiteId = String(siteName).replace(/[^a-zA-Z0-9_-]/g, '_');
    let html = `
        <div class="site-info-section">
            ${site.place ? `<div class="site-info-row"><span>Place</span><span>${escapeHtml(site.place)}</span></div>` : ''}
            <div class="site-info-row"><span>Location</span><span>${escapeHtml(site.latitude.toFixed(5))}, ${escapeHtml(site.longitude.toFixed(5))}</span></div>
            <div class="site-info-row"><span>Avg Load</span><span id="site-avg-load">${avgLoad.toFixed(1)}%</span></div>
            <div class="site-info-row"><span>Avg CQI</span><span id="site-avg-cqi" class="${avgCQI < CONFIG.CQI_THRESHOLD ? 'text-danger' : ''}">${avgCQI.toFixed(1)}</span></div>
        </div>
        <div class="site-antennas">
    `;

    antennaEntries.forEach(([antennaId, ant]) => {
        const safeAntennaId = String(antennaId).replace(/[^a-zA-Z0-9_-]/g, '_');
        html += `
            <div class="antenna-block" data-antenna="${escapeHtml(antennaId)}">
                <button type="button" class="antenna-header" aria-expanded="false" data-site-name="${escapeHtml(siteName)}" data-antenna-id="${escapeHtml(antennaId)}" aria-controls="antenna-cells-${safeSiteId}-${safeAntennaId}">
                    <span class="icon">cell_tower</span>
                    <div class="antenna-title">
                        <div>${escapeHtml(antennaId.toUpperCase())} • ${escapeHtml(ant.band)}</div>
                        <div class="antenna-sub">Azimuth ${escapeHtml(ant.azimuth)}° - ${escapeHtml(ant.type)}</div>
                    </div>
                    <span class="icon expand-icon" id="expand-icon-${safeSiteId}-${safeAntennaId}">expand_more</span>
                </button>
                <div class="antenna-cells" id="antenna-cells-${safeSiteId}-${safeAntennaId}">
        `;
        ant.cells.forEach(cell => {
            const obs = state.currentObservations[cell.cellName];
            const status = getCellStatus(obs);
            const cqiVal = obs?.cqi;
            const low = cqiVal !== null && cqiVal !== undefined && cqiVal < CONFIG.CQI_THRESHOLD;
            html += `
                <button type="button" class="cell-item" data-cell-name="${escapeHtml(cell.cellName)}">
                    <div class="cell-item-main">
                        <span class="cell-dot status-${status}"></span>
                        <span class="cell-name">${escapeHtml(cell.cellName)}</span>
                        <span class="cell-band">${escapeHtml(cell.frequency_band)}</span>
                    </div>
                    <div class="cell-item-stats">
                        <span>Load: ${escapeHtml(formatNumber(obs?.load))}%</span>
                        <span class="${low ? 'text-danger' : ''}">CQI: ${escapeHtml(formatNumber(cqiVal))}</span>
                    </div>
                </button>
            `;
        });
        html += `</div></div>`;
    });

    html += '</div>';
    body.innerHTML = sanitizeRichHtml(html);
    body.querySelectorAll('.antenna-header[data-site-name][data-antenna-id]').forEach((header) => {
        header.addEventListener('click', () => {
            const selectedSiteName = header.dataset.siteName;
            const selectedAntennaId = header.dataset.antennaId;
            if (selectedSiteName && selectedAntennaId) {
                toggleAntennaDropdown(selectedSiteName, selectedAntennaId);
            }
        });
    });
    body.querySelectorAll('.cell-item[data-cell-name]').forEach((cellEl) => {
        cellEl.addEventListener('click', () => {
            const selectedCellName = cellEl.dataset.cellName;
            if (selectedCellName) {
                selectCell(selectedCellName);
            }
        });
    });

    const focused = site.antennas[state.baseline[firstCell]?.sector];
    if (focused) toggleAntennaDropdown(siteName, focused.id);
    if (firstCell) selectCell(firstCell, false);
}

function refreshSiteInfoStats(siteName) {
    if (!siteName || state.selectedSite !== siteName) return;
    const panel = document.getElementById('cell-info-panel');
    if (!panel || panel.classList.contains('hidden')) return;
    const site = state.siteHierarchy[siteName];
    if (!site) return;

    const {
        totalCells,
        congestedCells,
        lowCQI,
        avgLoad,
        avgCQI
    } = computeSiteLiveStats(site);

    const statusEl = document.getElementById('cell-status');
    if (statusEl) {
        let statusClass = 'normal';
        let statusText = 'Healthy';
        if (congestedCells > 0) {
            statusClass = 'congested';
            statusText = `${congestedCells} congested`;
        } else if (lowCQI > 0) {
            statusClass = 'poor-cqi';
            statusText = `${lowCQI} poor CQI`;
        }
        statusEl.className = `cell-status ${statusClass}`;
        statusEl.textContent = statusText;
    }

    const healthEl = document.getElementById('cell-health');
    if (healthEl) healthEl.textContent = `Cells: ${totalCells}`;

    const avgLoadEl = document.getElementById('site-avg-load');
    if (avgLoadEl) avgLoadEl.textContent = `${avgLoad.toFixed(1)}%`;

    const avgCqiEl = document.getElementById('site-avg-cqi');
    if (avgCqiEl) {
        avgCqiEl.textContent = avgCQI.toFixed(1);
        avgCqiEl.classList.toggle('text-danger', avgCQI < CONFIG.CQI_THRESHOLD);
    }
}

function hideSiteInfoPanel() {
    state.selectedSite = null;
    state.selectedCellName = null;
    updateSelection();
    renderActionPanel(null);
    state.workbench?.cellSelected(null);
    document.getElementById('cell-info-panel')?.classList.add('hidden');
}

// --- Recommendations from the V3 engine ---

const TIER_TO_UI = Object.freeze({
    court_terme: { label: 'Short term', className: 'timeline-short' },
    moyen_terme: { label: 'Mid term', className: 'timeline-medium' },
    long_terme: { label: 'Long term', className: 'timeline-long' },
});

let recommendationRequestSeq = 0;
const recommendationCache = new Map();
let actionsRequestSeq = 0;
let cellActions = new Map();

const IMPORT_SESSION_NOTE = 'Recommendations and simulation need the network dataset. Exit the import session to use them.';

async function renderRecommendationsPanel(cellName) {
    const container = document.getElementById('reco-list');
    const badge = document.getElementById('reco-count');
    if (!container) return;
    const requestSeq = ++recommendationRequestSeq;
    const showNote = (text) => {
        state.currentRecommendations = [];
        if (badge) badge.textContent = '0';
        container.innerHTML = `<div class="reco-placeholder">${escapeHtml(text)}</div>`;
    };

    if (!cellName) return showNote('Select a cell to see its recommendations');
    if (state.customDataset.active) return showNote(IMPORT_SESSION_NOTE);
    showNote('Loading recommendations…');

    try {
        const payload = recommendationCache.get(cellName) || await api.recommend(cellName);
        recommendationCache.set(cellName, payload);
        if (requestSeq !== recommendationRequestSeq) return;
        if (!payload.cards.length) return showNote(payload.message);

        state.currentRecommendations = payload.cards.map((card) => ({ ...card, cellName }));
        if (badge) badge.textContent = String(payload.cards.length);
        const metric = (label, value) => `<div class="reco-metric"><span class="reco-metric-label">${label}</span><span class="reco-metric-value">${escapeHtml(value)}</span></div>`;

        const cards = payload.cards.map((card, idx) => {
            const timeline = TIER_TO_UI[card.timeline];
            return `
                <div class="reco-item${idx === 0 ? ' reco-item-first' : ''}">
                    <div class="reco-header">
                        <div class="reco-icon"><span class="icon">${getRecoIcon(card.actionId)}</span></div>
                        <div class="reco-header-content">
                            <div class="reco-title">${escapeHtml(card.title)}</div>
                            <div class="reco-badges">
                                <span class="reco-priority-badge">#${idx + 1}</span>
                                <span class="reco-timeline-badge ${timeline.className}">${timeline.label}</span>
                                ${card.recoveryPct === null ? '' : `<span class="reco-recovery-badge">Recovers ${card.recoveryPct}%</span>`}
                            </div>
                        </div>
                    </div>
                    <div class="reco-body">${escapeHtml(card.reason)}</div>
                    <div class="reco-metrics">
                        ${card.daysBefore === null ? '' : metric('Congested days', `${card.daysBefore} → ${card.daysAfter}`)}
                        ${metric('Monthly loss', `${formatNumber(payload.lossUe)} users, ${formatNumber(payload.lossGb)} GB`)}
                        ${card.gainUe === null ? '' : metric('Monthly gain', `${formatNumber(card.gainUe)} users, ${formatNumber(card.gainGb)} GB`)}
                        ${card.feasibilityPct === null ? '' : metric('Feasibility', `${card.feasibilityPct}%`)}
                    </div>
                    ${card.spills ? `<div class="reco-warning">Overloads ${card.spills} neighbor cell${card.spills > 1 ? 's' : ''}</div>` : ''}
                    <button class="reco-apply-btn" data-reco-idx="${idx}"><span class="icon">bolt</span>Simulate this action</button>
                </div>
            `;
        });
        const others = cards.length - 1;
        container.innerHTML = sanitizeRichHtml(cards[0] + (others
            ? `<details class="reco-more"><summary>${others} other option${others > 1 ? 's' : ''}</summary><div class="reco-list">${cards.slice(1).join('')}</div></details>`
            : ''));

        container.querySelectorAll('.reco-apply-btn').forEach((button) => {
            button.addEventListener('click', () => applyRecommendation(Number(button.dataset.recoIdx)));
        });
    } catch (err) {
        if (requestSeq === recommendationRequestSeq) showNote(`Recommendations unavailable: ${err?.message || 'unknown error'}`);
    }
}

function getRecoIcon(actionId) {
    const icons = {
        downtilt: 'cell_tower',
        uptilt_facing: 'cell_tower',
        tilt_power: 'tune',
        interband_balancing: 'sync_alt',
        neighbour_offload: 'sync_alt',
        add_band: 'add_circle',
        add_sector: 'settings_input_antenna',
        new_site: 'add_location_alt',
    };
    return icons[actionId] || 'lightbulb';
}

function applyRecommendation(idx) {
    const recommendation = state.currentRecommendations?.[idx];
    const actionSelect = document.getElementById('action-select');
    if (!recommendation || !actionSelect) return;
    actionSelect.value = recommendation.actionId;
    buildActionParamsUI(recommendation.actionId);
    openPanel('action-panel');
    document.getElementById('action-panel')?.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
    runSimulation(recommendation.cellName, recommendation.actionId);
}

function renderSitePlanningPanel(cellName) {
    const panel = document.getElementById('site-planning-panel');
    const selectedCellEl = document.getElementById('site-planning-selected-cell');
    const runBtn = document.getElementById('site-planning-run');
    const resultEl = document.getElementById('site-planning-result');
    if (!panel || !selectedCellEl || !runBtn || !resultEl) return;

    if (!cellName) {
        panel.classList.add('disabled');
        runBtn.disabled = true;
        selectedCellEl.textContent = 'Select a cell on the map to run site planning.';
        resultEl.innerHTML = '<div class="action-hint">Choose a cell first, then run new site simulation.</div>';
        return;
    }

    const obs = state.currentObservations[cellName] || {};
    const load = Number(obs.load);
    const throughput = Number(obs.throughput);
    const activeUsers = obs.active_users;

    panel.classList.remove('disabled');
    runBtn.disabled = false;
    selectedCellEl.innerHTML = sanitizeRichHtml(`<strong>${escapeHtml(cellName)}</strong>`);

    const loadText = Number.isFinite(load) ? `${formatNumber(load)}%` : 'N/A';
    const throughputText = Number.isFinite(throughput) ? formatThroughput(throughput) : 'N/A';
    const usersText = formatNumber(activeUsers, 2);
    resultEl.innerHTML = sanitizeRichHtml(
        `<div class="action-hint">On this day: load ${loadText}, throughput ${throughputText}, ${usersText} active users.</div>`
    );
}

// --- Before/After Chart Rendering ---
const _simCharts = {};

function renderBeforeAfterChart(canvasId, result) {
    _simCharts[canvasId]?.destroy();
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;
    const { before, after } = result;
    const row = (side) => [side.load ?? 0, (side.throughput ?? 0) / 1000, side.days, side.lostUsers];
    const text = CONFIG.CHART.TEXT;
    _simCharts[canvasId] = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: ['PRB load (%)', 'Throughput (Mbps)', 'Congested days', 'Users lost / month'],
            datasets: [
                { label: 'Before', data: row(before), backgroundColor: CONFIG.CHART.BEFORE },
                { label: 'After', data: row(after), backgroundColor: CONFIG.CHART.AFTER },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: text, boxWidth: 12 }, position: 'top' },
                tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${item.raw.toFixed(1)}` } },
            },
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: text } },
                x: { grid: { display: false }, ticks: { color: text, font: { size: 11 } } },
            },
        },
    });
}

const signedNumber = (value, decimals = 1) => `${value > 0 ? '+' : ''}${formatNumber(value, decimals)}`;

/** Before and after for one simulated action, shared by both simulator panels. */
function renderSimulationResult(container, canvasId, result) {
    const { before, after } = result;
    // Added carrier, new site, balancing, offload and tilt: no congested days are predicted, and often only the load.
    const learned = result.learnedError !== undefined;
    // Name and value each stay in one piece when the line is too long.
    const line = (name, value) => `<div><span>${name}:</span> <span>${value}</span></div>`;
    const side = (label, kpi, users) => `
        <div>
            <div class="action-label">${label}</div>
            ${line('Load', `${formatNumber(kpi.load)}%`)}
            ${learned ? `${kpi.throughput === null ? '' : line('Throughput', formatThroughput(kpi.throughput))}
            ${users === undefined ? '' : line('Active users', formatNumber(users, 1))}
        </div>` : `${line('Throughput', formatThroughput(kpi.throughput))}
            ${line('Congested days', kpi.days)}
        </div>`}`;
    const shown = result.affected.slice(0, 5);
    const more = result.affected.length - shown.length;
    container.innerHTML = sanitizeRichHtml(`
        ${result.chancePct === null ? '' : `<div class="action-mode-badge">Solved in ${result.chancePct}% of simulator runs</div>`}
        ${result.learnedError == null ? `<div class="action-unproven">${learned ? 'Not validated: no real tilt change was available to check it.' : 'Simulator estimate, not validated on real changes.'}</div>` : ''}
        <div class="action-comparison">${side('Before', before, result.activeUsers?.[0])}<div class="action-arrow" aria-hidden="true">→</div>${side('After', after, result.activeUsers?.[1])}</div>
        <div class="action-reco">${escapeHtml(result.verdict)}</div>
        ${(result.warnings || []).map((w) => `<div class="action-warning">${escapeHtml(w)}</div>`).join('')}
        ${learned ? '' : `<div class="action-impact">Users recovered per month: ${signedNumber(result.netUsers)}</div>`}
        ${result.newlyCongested.length ? `<div class="action-warning">Overloads ${result.newlyCongested.map(escapeHtml).join(', ')}</div>` : ''}
        ${shown.length ? `<div class="action-affected"><strong>${result.action === 'interband_balancing' ? 'Load change of the other bands (points)' : 'Load change of the neighbors (points)'}</strong>${shown.map((c) => `<div><span>${escapeHtml(c.name)}</span><span>${signedNumber(c.delta)}</span></div>`).join('')}${more > 0 ? `<div>and ${more} more</div>` : ''}</div>` : ''}
        ${learned
            ? result.learnedError === null
                ? '<div class="action-note">Average effect per degree, seen between sectors with different tilts. One cell can differ a lot. Throughput and congested days are not predicted.</div>'
                : `<div class="action-note">Tested on real before/after cases, with an average error of ${formatNumber(result.learnedError, 1)} load points. ${result.loadName === 'Busy-hour load' ? 'These are averages over the 4 busiest hours.' : 'The load is an average over all hours, not the busy hour.'} ${result.action === 'interband_balancing' ? 'The users go to the other bands in proportion to those they already have. ' : ''}Not predicted: ${[result.action === 'neighbour_offload' && 'load added to the neighbors', before.throughput === null && 'throughput', 'congested days'].filter(Boolean).join(', ')}.</div>`
            : `<div class="action-chart-wrap"><canvas id="${canvasId}" role="img"></canvas></div>
        <div class="action-note">Load and throughput are for ${escapeHtml(state.timeIndex[state.currentTimeIndex]?.timestamp || '')}.</div>`}
    `);
    if (!learned) renderBeforeAfterChart(canvasId, result);
}

let simulationSeq = 0;

/** Runs the V3 simulator and shows the result, unless another cell was picked meanwhile. */
async function simulateInto({ cellName, actionId, params, resultId, buttonId, canvasId }) {
    const resultEl = document.getElementById(resultId);
    const runBtn = document.getElementById(buttonId);
    if (!resultEl || !runBtn) return;
    const seq = ++simulationSeq;
    resultEl.dataset.seq = String(seq);
    const current = () => resultEl.dataset.seq === String(seq) && state.selectedCellName === cellName;
    resultEl.innerHTML = '<div class="action-hint">Simulating…</div>';
    runBtn.disabled = true;
    try {
        const day = state.timeIndex[state.currentTimeIndex]?.filename || '';
        const result = await api.simulate(cellName, actionId, params, day);
        if (current()) {
            renderSimulationResult(resultEl, canvasId, result);
            announce(`${ACTIONS[actionId]?.name || actionId}: ${result.verdict}`);
            state.workbench?.simulated(cellName, `${ACTIONS[actionId]?.name || actionId} on ${cellName}`, result);
        }
    } catch (err) {
        // "No prediction" is an answer, not a failure.
        const message = /^No prediction: /.test(err.message) ? err.message : `Simulation failed: ${err.message}`;
        if (current()) {
            resultEl.innerHTML = `<div class="action-error">${escapeHtml(message)}</div>`;
            announce(message);
        }
    } finally {
        runBtn.disabled = false;
    }
}

function runSitePlanningSimulation(cellName) {
    if (!cellName || state.customDataset.active) return;
    simulateInto({
        cellName,
        actionId: 'new_site',
        params: {},
        resultId: 'site-planning-result',
        buttonId: 'site-planning-run',
        canvasId: 'chart-sim-site-planning',
    });
}

// --- Action Simulator ---
function renderActionPanel(cellName) {
    renderSitePlanningPanel(cellName);

    const panel = document.getElementById('action-panel');
    const select = document.getElementById('action-select');
    const runBtn = document.getElementById('action-run');
    const result = document.getElementById('action-result');
    if (!panel || !select || !runBtn || !result) return;

    renderRecommendationsPanel(cellName);
    loadCellActions(cellName);
    result.dataset.seq = '';

    if (!cellName) {
        panel.classList.add('disabled');
        runBtn.disabled = true;
        result.innerHTML = '<div class="action-hint">Select a cell to simulate.</div>';
        return;
    }

    const obs = state.currentObservations[cellName];
    const isCritical = obs && (obs.congested || (obs.cqi !== null && obs.cqi < CONFIG.CQI_THRESHOLD));

    if (state.customDataset.active) {
        panel.classList.add('disabled');
        document.getElementById('site-planning-panel')?.classList.add('disabled');
        runBtn.disabled = true;
        result.innerHTML = `<div class="action-hint">${IMPORT_SESSION_NOTE}</div>`;
        return;
    }

    panel.classList.remove('disabled');
    syncActionRunButtonState(cellName);
    
    if (isCritical) {
        result.innerHTML = '<div class="action-hint action-hint-warning">This cell is congested or has poor radio quality (CQI) on this day.</div>';
    } else {
        result.innerHTML = `<div class="action-hint">${escapeHtml(cellName)} is healthy on this day. You can still simulate an action.</div>`;
    }
    buildActionParamsUI(select.value || '');
}

/** Marks the actions that cannot apply to this cell; choosing one shows the reason. */
async function loadCellActions(cellName) {
    const seq = ++actionsRequestSeq;
    cellActions = new Map();
    const refresh = () => {
        document.querySelectorAll('#action-select option[value]').forEach((option) => {
            if (!option.value) return;
            option.dataset.label ||= option.textContent;
            const blocked = cellActions.get(option.value)?.applicable === false;
            const unproven = ['estimate', 'none'].includes(cellActions.get(option.value)?.evidence);
            option.textContent = option.dataset.label + (blocked ? ' (not possible here)' : unproven ? ' (not validated)' : '');
        });
        const selected = document.getElementById('action-select')?.value || '';
        buildActionParamsUI(selected);
        syncActionRunButtonState(state.selectedCellName);
    };
    refresh();
    if (!cellName || state.customDataset.active) return;
    try {
        const actions = await api.actions(cellName);
        if (seq !== actionsRequestSeq) return;
        cellActions = new Map(actions.map((a) => [a.action_id, a]));
        refresh();
    } catch (err) {
        // Every action stays selectable; the simulator itself refuses what cannot apply.
        console.warn('Action list unavailable:', err);
    }
}

function syncActionRunButtonState(cellName) {
    const runBtn = document.getElementById('action-run');
    const action = document.getElementById('action-select')?.value || '';
    if (!runBtn) return;
    runBtn.disabled = !cellName || !action || state.customDataset.active || cellActions.get(action)?.applicable === false;
}

function buildActionParamsUI(actionId) {
    const container = document.getElementById('action-params');
    if (!container) return;
    const info = ACTIONS[actionId];
    if (!info) {
        container.dataset.action = '';
        container.innerHTML = '<div class="action-hint">Choose an action to estimate its impact.</div>';
        return;
    }
    const known = cellActions.get(actionId);
    const blocked = known?.applicable === false ? known.reason || 'Not applicable to this cell' : '';
    // Keep a value the person already typed when only the applicability changed.
    const typed = container.dataset.action === actionId ? document.getElementById('param-value')?.value : undefined;
    container.dataset.action = actionId;
    const param = V3_SIM_PARAMS[actionId];
    const scale = param?.unit === '%' ? 100 : 1;
    // These need the share of users that leaves the cell; they have no automatic setting.
    const required = ['interband_balancing', 'neighbour_offload'].includes(actionId);
    const capex = ['add_band', 'add_sector', 'new_site'].includes(actionId);
    container.innerHTML = sanitizeRichHtml(`
        <div class="action-info-box">
            <span class="timeline-badge ${info.timeline}">${TIER_TO_UI[info.timeline].label}</span>
            <span class="${capex ? 'capex-badge' : 'opex-badge'}">${capex ? 'CAPEX' : 'OPEX'}</span>
            <div class="action-effect">${escapeHtml(info.effect)}</div>
        </div>
        ${blocked ? `<div class="action-warning">${escapeHtml(blocked)}</div>` : ''}
        ${param && !blocked ? `
            <label class="action-label" for="param-value">${PARAM_LABELS[actionId]} (${param.unit === '°' ? 'degrees' : param.unit})</label>
            <input type="number" id="param-value" class="action-input" placeholder="${required ? '' : 'Automatic'}"
                min="${param.min * scale}" max="${param.max * scale}" step="${param.step * scale}">
            <div class="action-hint">${required ? 'Share of the connected users that leaves this cell.' : 'Leave empty for the automatic setting.'} Range ${param.min * scale} to ${param.max * scale}.</div>` : ''}
    `);
    const input = document.getElementById('param-value');
    if (input && (typed || required)) input.value = typed || String(param.fallback * scale);
}

const PARAM_LABELS = Object.freeze({
    downtilt: 'Downtilt',
    uptilt_facing: 'Uptilt of the facing cell',
    tilt_power: 'Power change',
    interband_balancing: 'Users moved',
    neighbour_offload: 'Users leaving',
    add_sector: 'Load taken by the new sector',
    new_site: 'Load taken by the new site',
});

function collectActionParams(actionId) {
    const param = V3_SIM_PARAMS[actionId];
    const raw = document.getElementById('param-value')?.value?.trim();
    if (!param || !raw || !Number.isFinite(Number(raw))) return {};
    const scale = param.unit === '%' ? 100 : 1;
    const value = Math.max(param.min, Math.min(param.max, Number(raw) / scale));
    // Show the value simulated when the one typed was out of range.
    document.getElementById('param-value').value = String(Number((value * scale).toFixed(2)));
    return { [param.key]: value };
}

function runSimulation(cellName, actionId) {
    if (!cellName || !actionId) return;
    simulateInto({
        cellName,
        actionId,
        params: collectActionParams(actionId),
        resultId: 'action-result',
        buttonId: 'action-run',
        canvasId: 'chart-sim-action',
    }).then(() => syncActionRunButtonState(state.selectedCellName));
}

const toggleAntennaDropdown = (siteName, antennaId) => {
    const safeSite = String(siteName || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeAntenna = String(antennaId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const el = document.getElementById(`antenna-cells-${safeSite}-${safeAntenna}`);
    const icon = document.getElementById(`expand-icon-${safeSite}-${safeAntenna}`);
    if (el) {
        el.classList.toggle('expanded');
        icon?.classList.toggle('rotated');
        el.previousElementSibling?.setAttribute('aria-expanded', String(el.classList.contains('expanded')));
    }
};

function showCellPopup(p, lngLat) {
    const popupRoot = document.createElement('div');
    popupRoot.className = 'cell-popup';

    const popupHeader = document.createElement('div');
    popupHeader.className = 'cell-popup-header';
    popupHeader.style.borderLeft = `4px solid ${p.color}`;
    popupHeader.textContent = p.cell_name;

    const popupBody = document.createElement('div');
    popupBody.className = 'cell-popup-body';
    const rows = [
        ['Site', p.enodeb_name || p.site_name],
        ['Sector and band', `${String(p.antenna_id || '').toUpperCase()}, ${p.band}`],
        ['Load', p.load === null ? 'N/A' : `${formatNumber(p.load)}%`],
        ['Active users', formatNumber(p.active_users)],
        ['Congested days', p.days_congested === null ? 'N/A' : `${p.days_congested} of ${p.days_observed}`],
        ['Users lost / month', formatNumber(p.traffic_loss_ue, 1)],
    ];
    rows.forEach(([label, value]) => {
        const row = document.createElement('div');
        row.className = 'popup-row';
        const labelEl = document.createElement('span');
        labelEl.textContent = label;
        const valueEl = document.createElement('span');
        valueEl.textContent = value;
        row.appendChild(labelEl);
        row.appendChild(valueEl);
        popupBody.appendChild(row);
    });

    popupRoot.appendChild(popupHeader);
    popupRoot.appendChild(popupBody);
    state.popup.setLngLat(lngLat).setDOMContent(popupRoot).addTo(state.map);
}

function selectCell(cellName, fly = true) {
    const feature = state.pointFeatures.find((f) => f.properties.cell_name === cellName);
    if (!feature) return;
    state.selectedCellName = cellName;
    updateSelection();
    openPanel('recommendation-panel');
    state.workbench?.cellSelected(cellName);
    if (fly && state.selectedSite !== feature.properties.site_name) {
        // The site panel selects the cell again, without moving the map.
        showSiteInfoPanel(feature.properties.site_name, cellName);
    } else {
        renderActionPanel(cellName);
    }
    document.querySelectorAll('.cell-item').forEach((el) => {
        el.classList.toggle('selected', el.dataset.cellName === cellName);
        el.setAttribute('aria-pressed', String(el.dataset.cellName === cellName));
    });
    if (fly && state.map) state.map.flyTo({ center: feature.geometry.coordinates, zoom: 15 });
}

// --- Filtering ---
function applyFilters() {
    const { status, loadRange, severityRange, showLowCQIOnly, bands, issueTypes } = state.filters;
    const [minLoad, maxLoad] = loadRange;
    const [minSeverity, maxSeverity] = severityRange;
    const hideSectorsWithoutTa =
        state.customDataset.active &&
        Boolean(state.customDataset.realismPolicy?.hideSectorsWithoutTa);
    
    const points = state.pointFeatures.filter(f => {
        const p = f.properties;
        if (!status[p.status]) return false;
        if (showLowCQIOnly && !p.has_low_cqi) return false;
        if (Object.keys(bands).length > 0 && bands[p.band] === false) return false;
        if (Object.keys(issueTypes).length > 0) {
            const it = p.issue_type || 'Normal';
            if (issueTypes[it] === false) return false;
        }
        if (p.load !== null && (p.load < minLoad || p.load > maxLoad)) return false;
        if (p.severity !== null && p.severity !== undefined && (p.severity < minSeverity || p.severity > maxSeverity)) return false;
        return true;
    });
    const visiblePointIds = new Set(points.map(p => p.id));
    const visibleSectors = state.sectorFeatures.filter((f) => {
        if (!visiblePointIds.has(f.id)) return false;
        return true;
    });

    const sectorsWithTa = visibleSectors.filter((f) => f?.properties?.dynamic_radius_supported !== false);
    const shouldFallbackToStaticSectors = hideSectorsWithoutTa && sectorsWithTa.length === 0;

    const sectors = visibleSectors.filter((f) => {
        if (hideSectorsWithoutTa && f?.properties?.dynamic_radius_supported === false) {
            return shouldFallbackToStaticSectors;
        }
        return true;
    });
    state.filteredPointFeatures = points;
    state.filteredSectorFeatures = sectors;
    updateMapData();
    updateScopedFigures();
    if (state.analyticsModalOpen) {
        updateAnalyticsCharts(points);
    }
}

/** Impact summary and alerts for the area or selection shown on the left. */
function updateScopedFigures() {
    const points = state.scope ? state.filteredPointFeatures.filter((f) => state.scope.has(f.properties.cell_name)) : state.filteredPointFeatures;
    updateNetworkSummary(points);
    updateAlertsUI(points);
}

function populateFrequencyFilters(bandsList = []) {
    const container = document.getElementById('frequency-filters');
    if (!container) return;
    container.innerHTML = '';
    state.filters.bands = {};
    bandsList.forEach(b => {
        const id = `band-${b}`;
        const wrapper = document.createElement('label');
        wrapper.className = 'checkbox-item';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = id;
        checkbox.dataset.band = String(b);
        checkbox.checked = true;
        const checkmark = document.createElement('span');
        checkmark.className = 'checkmark';
        const labelText = document.createElement('span');
        labelText.textContent = /^\d/.test(String(b)) ? `Band ${b}` : String(b);
        wrapper.appendChild(checkbox);
        wrapper.appendChild(checkmark);
        wrapper.appendChild(labelText);
        container.appendChild(wrapper);
        state.filters.bands[b] = true;
    });
}

function populateIssueFilters(issueTypes = []) {
    const container = document.getElementById('issue-type-filters');
    if (!container) return;
    container.innerHTML = '';
    state.filters.issueTypes = {};
    issueTypes.forEach(type => {
        const safeId = `issue-${type.replace(/\s+/g, '-').toLowerCase()}`;
        const wrapper = document.createElement('label');
        wrapper.className = 'checkbox-item';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = safeId;
        checkbox.dataset.issue = String(type);
        checkbox.checked = true;
        const checkmark = document.createElement('span');
        checkmark.className = 'checkmark';
        const labelText = document.createElement('span');
        labelText.textContent = String(type);
        wrapper.appendChild(checkbox);
        wrapper.appendChild(checkmark);
        wrapper.appendChild(labelText);
        container.appendChild(wrapper);
        state.filters.issueTypes[type] = true;
    });
}

function collectIssueTypesFromCurrent() {
    const set = new Set();
    state.pointFeatures.forEach(f => set.add(f.properties.issue_type || 'Normal'));
    return Array.from(set).sort();
}

function resetFiltersUI() {
    document.querySelectorAll('input[data-filter]').forEach(cb => { cb.checked = true; state.filters.status[cb.dataset.filter] = true; });
    showNoDataCells(state.customDataset.active);
    Object.keys(state.filters.bands).forEach(k => state.filters.bands[k] = true);
    document.querySelectorAll('#frequency-filters input[type="checkbox"]').forEach(cb => cb.checked = true);
    Object.keys(state.filters.issueTypes).forEach(k => state.filters.issueTypes[k] = true);
    document.querySelectorAll('#issue-type-filters input[type="checkbox"]').forEach(cb => cb.checked = true);
    ['load', 'severity'].forEach((name) => {
        const low = document.getElementById(`${name}-min`);
        const high = document.getElementById(`${name}-max`);
        if (!low || !high) return;
        low.value = '0';
        high.value = '100';
        low.dispatchEvent(new Event('input'));
    });
    const lowCqi = document.getElementById('filter-low-cqi');
    if (lowCqi) lowCqi.checked = false;
    state.filters.showLowCQIOnly = false;
    applyFilters();
}

/** An imported site list has no measurements yet, so its cells must stay visible. */
function showNoDataCells(show) {
    state.filters.status['no-data'] = show;
    const checkbox = document.querySelector('input[data-filter="no-data"]');
    if (checkbox) checkbox.checked = show;
}

// --- Export ---
function downloadBlob(filename, content, type = 'application/json') {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

function exportJSON(filteredOnly = false) {
    const features = filteredOnly ? state.filteredPointFeatures : state.pointFeatures;
    downloadBlob('netvision-data.json', JSON.stringify(features, null, 2));
}

function exportCSV(congestedOnly = false) {
    const rows = congestedOnly ? state.filteredPointFeatures.filter((f) => f.properties.congested) : state.pointFeatures;
    if (!rows.length) {
        showNotification('No rows available for CSV export.', 'info');
        return;
    }
    const names = rows.map((f) => f.properties.cell_name);
    const day = state.timeIndex[state.currentTimeIndex]?.filename || '';
    if (state.customDataset.active) {
        showNotification('An imported session exports as JSON.', 'info');
        exportJSON(false);
        return;
    }
    downloadBlob(congestedOnly ? 'netvision-congested.csv' : 'netvision-analysis.csv', `\uFEFF${api.exportCsv(names, day)}`, 'text/csv;charset=utf-8');
    showNotification(`CSV export ready: ${names.length} cells.`, 'success');
}

function simpleReport() {
    const features = state.filteredPointFeatures;
    const count = (test) => features.filter((f) => test(f.properties)).length;
    const lines = [
        'NetVision Report',
        `Day: ${state.timeIndex[state.currentTimeIndex]?.timestamp || '-'}${api.synthetic ? ' (synthetic data)' : ''}`,
        `Cells: ${features.length}`,
        `Congested: ${count((p) => p.congested)}`,
        `Poor CQI: ${count((p) => p.has_low_cqi)}`,
    ];
    downloadBlob('netvision-report.txt', lines.join('\n'), 'text/plain');
}

// --- Data Exploration ---
const exploreCharts = { main: null, timeline: null };

async function computeExploreDataWithWorker(duration, metric) {
    const result = await callDataWorker(
        'computeExploreData',
        { duration, metric, timeIndex: state.timeIndex },
        30000
    );
    if (!result || !Array.isArray(result.labels) || !Array.isArray(result.values)) {
        throw new Error('Worker returned invalid explore data payload');
    }
    return result;
}

async function computeTimelineDataWithWorker(metric) {
    const result = await callDataWorker(
        'computeTimelineData',
        { metric, timeIndex: state.timeIndex },
        30000
    );
    if (!result || !Array.isArray(result.labels) || !Array.isArray(result.values)) {
        throw new Error('Worker returned invalid timeline data payload');
    }
    return result;
}

async function renderExploreCharts() {
    const duration = document.getElementById('explore-duration')?.value || 'day';
    const metric = document.getElementById('explore-metric')?.value || 'congested';
    
    const metricLabels = {
        congested: 'Congested Cells',
        avg_load: 'Average Load (%)',
        avg_cqi: 'Average CQI',
        congestion_rate: 'Congestion Rate (%)'
    };
    
    const durationLabels = {
        hour: 'Peak Hours Analysis',
        day: 'Daily Trends',
        week: 'Weekly Pattern',
        all: 'All Time Overview'
    };
    
    const titleEl = document.getElementById('explore-chart-title');
    if (titleEl) titleEl.textContent = durationLabels[duration] || 'Analysis';
    
    const mainCtx = document.getElementById('chart-explore-main');
    const timelineCtx = document.getElementById('chart-explore-timeline');
    if (!mainCtx || !timelineCtx) return;
    
    // Destroy old charts
    if (exploreCharts.main) { exploreCharts.main.destroy(); exploreCharts.main = null; }
    if (exploreCharts.timeline) { exploreCharts.timeline.destroy(); exploreCharts.timeline = null; }
    
    const { labels, values, insights } = await computeExploreDataWithWorker(duration, metric);
    const timeline = await computeTimelineDataWithWorker(metric);
    
    const isCount = metric === 'congested';
    const number = (value) => (value || 0).toLocaleString('en-US', { maximumFractionDigits: isCount ? 0 : 2 });

    // Main chart
    const isBar = duration === 'hour' || duration === 'all';

    exploreCharts.main = new Chart(mainCtx, {
        type: isBar ? 'bar' : 'line',
        data: {
            labels,
            datasets: [{
                label: metricLabels[metric],
                data: values,
                backgroundColor: duration === 'hour' 
                    ? values.map((v) => {
                        const max = Math.max(...values);
                        return v >= max * 0.9 ? '#FF7900' : v >= max * 0.7 ? '#FFB74D' : CONFIG.CHART.SERIES;
                    })
                    : duration === 'all'
                        ? '#FF7900'
                        : 'rgba(255, 121, 0, 0.3)',
                borderColor: '#FF7900',
                borderWidth: 2,
                fill: !isBar,
                tension: 0.3
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { 
                    callbacks: {
                        label: (ctx) => `${metricLabels[metric]}: ${number(ctx.raw)}`
                    }
                }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                x: { grid: { display: false }, ticks: { color: CONFIG.CHART.TEXT, maxRotation: 45 } }
            }
        }
    });
    
    // Timeline chart (sampled for performance)
    const step = Math.max(1, Math.floor(timeline.labels.length / 100));
    const sampledLabels = timeline.labels.filter((_, i) => i % step === 0);
    const sampledValues = timeline.values.filter((_, i) => i % step === 0);
    
    exploreCharts.timeline = new Chart(timelineCtx, {
        type: 'line',
        data: {
            labels: sampledLabels,
            datasets: [{
                label: metricLabels[metric],
                data: sampledValues,
                borderColor: CONFIG.CHART.SERIES,
                backgroundColor: 'rgba(8, 94, 189, 0.12)',
                borderWidth: 1.5,
                fill: true,
                tension: 0.2,
                pointRadius: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                x: { display: false }
            }
        }
    });
    
    // Insights
    const insightsEl = document.getElementById('explore-insights');
    if (insightsEl) {
        let html = '<div class="insights-grid">';
        const card = (icon, tone, label, value) => `
            <div class="insight-card ${tone}">
                <span class="icon">${icon}</span>
                <div><div class="insight-label">${label}</div><div class="insight-value">${value}</div></div>
            </div>`;
        if (duration === 'all') {
            // Only a count adds up; a total of averages means nothing.
            if (isCount) html += card('dns', '', 'Total (cells x days)', number(insights.total));
            html += card('analytics', '', 'Average per day', number(insights.avgValue));
            html += card('trending_up', '', 'Highest day', number(insights.maxValue));
            html += card('trending_down', '', 'Lowest day', number(insights.minValue));
        } else {
            const high = `${insights.worstDay || '-'} (${number(insights.maxValue)})`;
            const low = `${insights.bestDay || '-'} (${number(insights.minValue)})`;
            // A high CQI is good; every other metric is better low.
            const [worst, best] = metric === 'avg_cqi' ? [low, high] : [high, low];
            html += card('warning', 'insight-warning', 'Worst day', worst);
            html += card('check_circle', 'insight-success', 'Best day', best);
        }
        html += '</div>';
        insightsEl.innerHTML = html;
    }
}

function setupExploreModal() {
    document.getElementById('btn-explore')?.addEventListener('click', () => {
        toggleModal('explore-modal', true);
        renderExploreCharts();
    });
    document.getElementById('explore-close')?.addEventListener('click', () => toggleModal('explore-modal', false));
    document.getElementById('explore-refresh')?.addEventListener('click', renderExploreCharts);
    document.getElementById('explore-duration')?.addEventListener('change', renderExploreCharts);
    document.getElementById('explore-metric')?.addEventListener('change', renderExploreCharts);
}

const IMPORT_TYPE_REFERENCE = 'reference';
const IMPORT_TYPE_KPI = 'kpi';
const IMPORT_TYPE_UNKNOWN = 'unknown';
const IMPORT_PROFILE_STORAGE_KEY = 'netvision_csv_import_profiles_v1';
const IMPORT_AUTO_MATCH_THRESHOLD = 0.56;
const IMPORT_PREVIEW_ROW_LIMIT = 7;
const IMPORT_MAX_SAVED_PROFILES = 20;

const IMPORT_FIELD_CONFIG = {
    [IMPORT_TYPE_REFERENCE]: [
        { key: 'cell_name', label: 'Cell Identifier', required: true },
        { key: 'longitude', label: 'Longitude', required: true },
        { key: 'latitude', label: 'Latitude', required: true },
        { key: 'enodeb_name', label: 'Site / eNodeB', required: false },
        { key: 'azimuth', label: 'Azimuth', required: false },
        { key: 'frequency_band', label: 'Frequency Band', required: false },
        { key: 'localcell_id', label: 'Local Cell ID', required: false },
        { key: 'cell_fdd_tdd_indication', label: 'Duplex Mode', required: false },
        { key: 'load', label: 'PRB Load', required: false },
        { key: 'throughput', label: 'Throughput', required: false },
        { key: 'cqi', label: 'CQI', required: false },
        { key: 'active_users', label: 'Active Users', required: false },
        { key: 'rrc_users', label: 'RRC Users', required: false },
        { key: 'ta', label: 'Timing Advance', required: false },
        { key: 'signal_power', label: 'Signal Power', required: false },
    ],
    [IMPORT_TYPE_KPI]: [
        { key: 'cell_name', label: 'Cell Identifier', required: true },
        { key: 'localcell_id', label: 'Local Cell ID', required: false },
        { key: 'enodeb_name', label: 'Site / eNodeB', required: false },
        { key: 'cell_fdd_tdd_indication', label: 'Duplex Mode', required: false },
        { key: 'timestamp', label: 'Timestamp', required: false },
        { key: 'date', label: 'Date', required: false },
        { key: 'time', label: 'Time', required: false },
        { key: 'traffic', label: 'Traffic', required: false },
        { key: 'active_users', label: 'Active Users', required: false },
        { key: 'rrc_users', label: 'RRC Users', required: false },
        { key: 'load', label: 'PRB Load', required: false },
        { key: 'throughput', label: 'Throughput', required: false },
        { key: 'cqi', label: 'CQI', required: false },
        { key: 'congested', label: 'Congestion Flag', required: false },
        { key: 'severity', label: 'Severity', required: false },
        { key: 'issue_type', label: 'Issue Type', required: false },
        { key: 'root_cause', label: 'Root Cause', required: false },
        { key: 'health_score', label: 'Health Score', required: false },
    ],
};

function normalizeImportType(type, allowUnknown = false) {
    const value = String(type || '').trim().toLowerCase();
    if (value === IMPORT_TYPE_KPI) return IMPORT_TYPE_KPI;
    if (value === IMPORT_TYPE_REFERENCE) return IMPORT_TYPE_REFERENCE;
    return allowUnknown ? IMPORT_TYPE_UNKNOWN : IMPORT_TYPE_REFERENCE;
}

function getImportTypeLabel(type) {
    const normalizedType = normalizeImportType(type, true);
    if (normalizedType === IMPORT_TYPE_KPI) return 'KPI Data';
    if (normalizedType === IMPORT_TYPE_REFERENCE) return 'Reference Data';
    return 'Unknown';
}

function getImportFieldsForType(type = importState.selectedType) {
    const normalizedType = normalizeImportType(type);
    return IMPORT_FIELD_CONFIG[normalizedType] || IMPORT_FIELD_CONFIG[IMPORT_TYPE_REFERENCE];
}

function normalizeImportSessionMode(mode) {
    return String(mode || '').trim().toLowerCase() === 'current' ? 'current' : 'new';
}

function deepClone(value) {
    if (typeof structuredClone === 'function') {
        try {
            return structuredClone(value);
        } catch {
            // fallback to JSON clone below
        }
    }
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return value;
    }
}

function createLiveDatasetSnapshot() {
    return {
        baseline: deepClone(state.baseline),
        timeIndex: deepClone(state.timeIndex),
        currentTimeIndex: Number.isInteger(state.currentTimeIndex) ? state.currentTimeIndex : 0,
        currentObservations: deepClone(state.currentObservations),
        currentStats: deepClone(state.currentStats),
        globalStats: deepClone(state.globalStats),
        capturedAt: new Date().toISOString(),
    };
}

function captureLiveDatasetSnapshot(force = false) {
    if (!force && state.liveDatasetSnapshot) return;
    if (!force && state.customDataset.active) return;
    state.liveDatasetSnapshot = createLiveDatasetSnapshot();
}

function getBaselineForImportSession(importType, sessionMode = importState.sessionMode) {
    if (normalizeImportType(importType) !== IMPORT_TYPE_KPI) {
        return {};
    }

    const mode = normalizeImportSessionMode(sessionMode);
    if (mode === 'current' && state.customDataset.active) {
        return state.baseline || {};
    }

    // New import sessions must start empty and not inherit the live baseline.
    return {};
}

function normalizeSliceTimestamp(value) {
    const raw = String(value || '').trim();
    if (!raw) {
        return '';
    }

    const parsed = parseTimestamp(raw);
    if (parsed instanceof Date && !Number.isNaN(parsed.getTime())) {
        return formatTimestampFromDate(parsed);
    }
    return raw;
}

function getTimestampSortValue(timestamp) {
    const parsed = parseTimestamp(String(timestamp || ''));
    if (!(parsed instanceof Date)) {
        return Number.POSITIVE_INFINITY;
    }
    const timeValue = parsed.getTime();
    return Number.isFinite(timeValue) ? timeValue : Number.POSITIVE_INFINITY;
}

function normalizeImportSlices(datasetPayload = {}) {
    const rawSlices = Array.isArray(datasetPayload?.slices) ? datasetPayload.slices : [];

    return rawSlices
        .map((slice) => {
            const timestamp = normalizeSliceTimestamp(slice?.timestamp);
            return {
                timestamp,
                observations: slice?.observations && typeof slice.observations === 'object' ? slice.observations : {},
                stats: slice?.stats && typeof slice.stats === 'object' ? slice.stats : {},
            };
        })
        .filter((slice) => String(slice.timestamp || '').trim().length > 0)
        .sort((left, right) => {
            const leftTime = getTimestampSortValue(left.timestamp);
            const rightTime = getTimestampSortValue(right.timestamp);
            if (leftTime !== rightTime) {
                return leftTime - rightTime;
            }
            return String(left.timestamp).localeCompare(String(right.timestamp));
        });
}

function mergeImportSlices(existingSlices = [], incomingSlices = []) {
    const mergedByTimestamp = new Map();

    existingSlices.forEach((slice) => {
        const timestamp = normalizeSliceTimestamp(slice?.timestamp);
        if (!timestamp) return;
        mergedByTimestamp.set(timestamp, {
            timestamp,
            observations: slice?.observations && typeof slice.observations === 'object' ? slice.observations : {},
            stats: slice?.stats && typeof slice.stats === 'object' ? slice.stats : {},
        });
    });

    incomingSlices.forEach((slice) => {
        const timestamp = normalizeSliceTimestamp(slice?.timestamp);
        if (!timestamp) return;
        mergedByTimestamp.set(timestamp, {
            timestamp,
            observations: slice?.observations && typeof slice.observations === 'object' ? slice.observations : {},
            stats: slice?.stats && typeof slice.stats === 'object' ? slice.stats : {},
        });
    });

    return Array.from(mergedByTimestamp.values()).sort((left, right) => {
        const leftTime = getTimestampSortValue(left.timestamp);
        const rightTime = getTimestampSortValue(right.timestamp);
        if (leftTime !== rightTime) {
            return leftTime - rightTime;
        }
        return String(left.timestamp).localeCompare(String(right.timestamp));
    });
}

function getSliceMetricSampleCount(observations = {}) {
    const rows = Object.values(observations || {});
    let count = 0;

    rows.forEach((obs) => {
        if (!obs || typeof obs !== 'object') return;
        const hasMetric = [
            obs.load,
            obs.throughput,
            obs.cqi,
            obs.traffic,
            obs.active_users,
            obs.ta,
            obs.signal_power,
        ].some((value) => Number.isFinite(Number(value)));

        if (hasMetric) {
            count += 1;
        }
    });

    return count;
}

function normalizeImportToken(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
}

function hasReferenceDataForKpiImport() {
    let baselineForCheck = {};
    const sessionMode = normalizeImportSessionMode(importState.sessionMode);

    // Only the current import session baseline should be used for KPI imports.
    if (sessionMode === 'current' && state.customDataset.active) {
        baselineForCheck = state.baseline || {};
    }

    const baselineCells = Object.values(baselineForCheck || {});
    if (!baselineCells.length) {
        return false;
    }
    return baselineCells.some((cell) => {
        const lon = Number(cell?.longitude);
        const lat = Number(cell?.latitude);
        return Number.isFinite(lon) && Number.isFinite(lat);
    });
}

function getImportHeaderFingerprint(headers = []) {
    return headers
        .map((header) => normalizeImportToken(header))
        .filter(Boolean)
        .sort()
        .join('|');
}

function createEmptyImportAssignments(headers = importState.headers) {
    const assignments = {};
    headers.forEach((header) => {
        assignments[header] = '';
    });
    return assignments;
}

function syncImportMappingFromColumns() {
    const mapping = {};
    const mappingSource = {};

    importState.headers.forEach((header) => {
        const fieldKey = String(importState.columnAssignments?.[header] || '').trim();
        if (!fieldKey) return;
        mapping[fieldKey] = header;

        const source = String(importState.columnSource?.[header] || '').trim();
        if (source) {
            mappingSource[fieldKey] = source;
        }
    });

    importState.mapping = mapping;
    importState.mappingSource = mappingSource;
}

function setImportColumnAssignment(header, fieldKey, source = 'manual') {
    if (!importState.headers.includes(header)) {
        return;
    }

    const nextField = String(fieldKey || '').trim();
    if (!importState.columnAssignments || typeof importState.columnAssignments !== 'object') {
        importState.columnAssignments = createEmptyImportAssignments();
    }
    if (!importState.columnSource || typeof importState.columnSource !== 'object') {
        importState.columnSource = createEmptyImportAssignments();
    }

    if (nextField) {
        Object.keys(importState.columnAssignments).forEach((headerKey) => {
            if (headerKey !== header && importState.columnAssignments[headerKey] === nextField) {
                importState.columnAssignments[headerKey] = '';
                importState.columnSource[headerKey] = '';
            }
        });
    }

    importState.columnAssignments[header] = nextField;
    importState.columnSource[header] = nextField ? source : '';
    syncImportMappingFromColumns();
}

function buildAutoImportAssignments(type = importState.selectedType) {
    const fields = getImportFieldsForType(type);
    const headerSet = new Set(importState.headers);
    const validFieldKeys = new Set(fields.map((field) => field.key));
    const assignments = createEmptyImportAssignments();
    const sources = createEmptyImportAssignments();
    const usedHeaders = new Set();
    const usedFields = new Set();

    Object.entries(importState.inferredMapping || {}).forEach(([fieldKey, header]) => {
        if (!validFieldKeys.has(fieldKey)) return;
        if (!headerSet.has(header)) return;
        if (usedHeaders.has(header) || usedFields.has(fieldKey)) return;
        assignments[header] = fieldKey;
        sources[header] = 'auto';
        usedHeaders.add(header);
        usedFields.add(fieldKey);
    });

    const candidates = [];
    fields.forEach((field) => {
        importState.headers.forEach((header) => {
            const score = Number(importState.matchScores?.[field.key]?.[header] ?? 0);
            if (!Number.isFinite(score) || score <= 0) return;
            candidates.push({
                fieldKey: field.key,
                header,
                score,
                required: field.required,
            });
        });
    });

    candidates
        .sort((left, right) => {
            if (right.score !== left.score) return right.score - left.score;
            if (left.required !== right.required) return Number(right.required) - Number(left.required);
            if (left.fieldKey !== right.fieldKey) return left.fieldKey.localeCompare(right.fieldKey);
            return left.header.localeCompare(right.header);
        })
        .forEach((candidate) => {
            if (candidate.score < IMPORT_AUTO_MATCH_THRESHOLD) return;
            if (usedHeaders.has(candidate.header) || usedFields.has(candidate.fieldKey)) return;
            assignments[candidate.header] = candidate.fieldKey;
            sources[candidate.header] = 'auto';
            usedHeaders.add(candidate.header);
            usedFields.add(candidate.fieldKey);
        });

    return { assignments, sources };
}

function applyAutoImportAssignments(type = importState.selectedType) {
    if (!importState.headers.length) {
        importState.columnAssignments = createEmptyImportAssignments();
        importState.columnSource = createEmptyImportAssignments();
        importState.mapping = {};
        importState.mappingSource = {};
        return;
    }

    const auto = buildAutoImportAssignments(type);
    importState.columnAssignments = auto.assignments;
    importState.columnSource = auto.sources;
    syncImportMappingFromColumns();
}

function getImportMappingValidation(mapping = importState.mapping, type = importState.selectedType) {
    const fields = getImportFieldsForType(type);
    const missingRequired = fields.filter((field) => field.required && !mapping[field.key]);
    const extraErrors = [];

    if (normalizeImportType(type) === IMPORT_TYPE_KPI) {
        const hasTimestamp = Boolean(mapping?.timestamp);
        const hasDateTime = Boolean(mapping?.date) && Boolean(mapping?.time);
        if (!hasTimestamp && !hasDateTime) {
            extraErrors.push('KPI Data requires a Timestamp mapping, or both Date and Time mappings.');
        }
    }

    return {
        fields,
        missingRequired,
        extraErrors,
        isValid: missingRequired.length === 0 && extraErrors.length === 0,
    };
}

function validateImportMapping(mapping) {
    const validation = getImportMappingValidation(mapping);
    if (validation.isValid) return null;
    const messages = [];
    if (validation.missingRequired.length) {
        messages.push(`Missing required field mapping: ${validation.missingRequired.map((field) => field.label).join(', ')}`);
    }
    if (validation.extraErrors.length) {
        messages.push(validation.extraErrors.join(' '));
    }
    return messages.join(' ');
}

function updateImportTypeUI() {
    const typeSelect = document.getElementById('import-type-select');
    if (typeSelect instanceof HTMLSelectElement) {
        typeSelect.value = importState.selectedType;
    }

    const detectedPill = document.getElementById('import-detected-pill');
    if (detectedPill) {
        detectedPill.classList.remove('is-reference', 'is-kpi', 'is-unknown');
        const detectedType = normalizeImportType(importState.detectedType, true);

        if (!importState.selectedFileName) {
            detectedPill.textContent = 'Detected Type: Awaiting file';
            detectedPill.classList.add('is-unknown');
        } else if (detectedType === IMPORT_TYPE_UNKNOWN) {
            detectedPill.textContent = `Detected Type: Unknown • Using ${getImportTypeLabel(importState.selectedType)}`;
            detectedPill.classList.add('is-unknown');
        } else if (detectedType !== importState.selectedType) {
            detectedPill.textContent = `Detected Type: ${getImportTypeLabel(detectedType)} • Using ${getImportTypeLabel(importState.selectedType)}`;
            detectedPill.classList.add(importState.selectedType === IMPORT_TYPE_KPI ? 'is-kpi' : 'is-reference');
        } else {
            detectedPill.textContent = `Detected Type: ${getImportTypeLabel(detectedType)}`;
            detectedPill.classList.add(detectedType === IMPORT_TYPE_KPI ? 'is-kpi' : 'is-reference');
        }
    }

    const reason = document.getElementById('import-detection-reason');
    if (reason) {
        if (!importState.selectedFileName) {
            reason.textContent = 'Upload a CSV to auto-detect format.';
        } else if (Array.isArray(importState.detectionReasons) && importState.detectionReasons.length) {
            reason.textContent = importState.detectionReasons.join(' • ');
        } else {
            reason.textContent = 'Type detection complete. Review column mapping before importing.';
        }
    }
}

function updateImportFileInfo() {
    const fileInfo = document.getElementById('import-file-info');
    if (fileInfo) {
        if (!importState.selectedFileName) {
            fileInfo.textContent = 'No file loaded';
        } else if (importState.totalRows > 0) {
            fileInfo.textContent = `${importState.selectedFileName} • ${importState.totalRows} rows detected`;
        } else {
            fileInfo.textContent = `${importState.selectedFileName} • scanning rows...`;
        }
    }

    const resetButton = document.getElementById('btn-import-reset');
    if (resetButton) {
        resetButton.classList.toggle('import-hidden', !importState.selectedFileName);
    }
}

function updateImportSessionUI() {
    const sessionModeSelect = document.getElementById('import-session-mode');
    const sessionState = document.getElementById('import-session-state');
    const exitSessionButton = document.getElementById('btn-import-exit-session');
    const customSessionActive = Boolean(state.customDataset?.active);

    importState.sessionMode = normalizeImportSessionMode(importState.sessionMode);
    if (!customSessionActive && importState.sessionMode === 'current') {
        importState.sessionMode = 'new';
    }

    if (sessionModeSelect instanceof HTMLSelectElement) {
        const currentOption = Array.from(sessionModeSelect.options).find((option) => option.value === 'current');
        if (currentOption) {
            currentOption.disabled = !customSessionActive;
        }

        sessionModeSelect.value = importState.sessionMode;
    }

    if (sessionState) {
        sessionState.classList.toggle('is-custom', customSessionActive);
        if (!customSessionActive) {
            sessionState.textContent = 'Session: Live Dataset';
        } else {
            const importedFiles = Array.isArray(state.customDataset?.importedFiles)
                ? state.customDataset.importedFiles.filter((name) => String(name || '').trim())
                : [];
            const importedLabel = importedFiles.length === 1 ? '1 file' : `${importedFiles.length} files`;
            sessionState.textContent = `Session: Import Dataset (${importedLabel})`;
        }
    }

    if (exitSessionButton instanceof HTMLButtonElement) {
        exitSessionButton.classList.toggle('import-hidden', !customSessionActive);
        exitSessionButton.disabled = !customSessionActive || importState.parseInProgress;
    }
}

function updateImportCrossFileWarning() {
    const warningBanner = document.getElementById('import-crossfile-warning');
    if (!warningBanner) return;

    const shouldWarn = importState.selectedType === IMPORT_TYPE_KPI && !hasReferenceDataForKpiImport();
    if (!shouldWarn) {
        warningBanner.classList.add('import-hidden');
        warningBanner.textContent = '';
        return;
    }

    warningBanner.textContent = 'Reference Data is required in this session before KPI rows can be loaded because scope-to-reference validation is enabled.';
    warningBanner.classList.remove('import-hidden');
}

function canEnableStrictCongestionMode(mapping = importState.mapping) {
    if (normalizeImportType(importState.selectedType) !== IMPORT_TYPE_KPI) {
        return false;
    }
    return Boolean(mapping?.congested);
}

function buildCurrentImportRealismPolicy(mapping = importState.mapping) {
    const strictNoFallbackEnabled = Boolean(importState.strictNoFallback) && canEnableStrictCongestionMode(mapping);
    return {
        ...IMPORT_REALISM_POLICY,
        strictNoFallback: strictNoFallbackEnabled,
    };
}

function updateImportStrictModeUI() {
    const toggle = document.getElementById('import-strict-mode-toggle');
    const helper = document.getElementById('import-strict-mode-help');
    if (!(toggle instanceof HTMLInputElement)) return;

    const isKpi = normalizeImportType(importState.selectedType) === IMPORT_TYPE_KPI;
    const canEnable = canEnableStrictCongestionMode(importState.mapping);

    if (!isKpi || !canEnable) {
        importState.strictNoFallback = false;
    }

    toggle.checked = isKpi && canEnable && importState.strictNoFallback;
    toggle.disabled = !isKpi || !canEnable || importState.parseInProgress;

    if (!helper) return;
    if (!isKpi) {
        helper.textContent = 'Reference Data imports do not use congestion classification mode.';
    } else if (!canEnable) {
        helper.textContent = 'Map a CSV column to Congestion Flag to enable strict mode.';
    } else if (importState.strictNoFallback) {
        helper.textContent = 'Strict mode enabled: only mapped Congestion Flag values are used.';
    } else {
        helper.textContent = 'Heuristic mode enabled: congestion is derived from PRB, throughput, queue, and CQI.';
    }
}

function updateImportConfirmButtonState() {
    const confirmButton = document.getElementById('btn-import-confirm');
    if (!(confirmButton instanceof HTMLButtonElement)) return;

    const hasPendingPayload = Boolean(importState.pendingImportPayload);
    confirmButton.innerHTML = hasPendingPayload
        ? '<span class="icon">map</span>Load Imported Session'
        : '<span class="icon">check_circle</span>Confirm Import';
}

function resetPendingImportPreview() {
    importState.pendingImportPayload = null;
    importState.pendingImportOptions = null;
    updateImportConfirmButtonState();
}

function setImportSummaryVisible(show) {
    const summarySection = document.getElementById('import-summary-section');
    const mappingSection = document.getElementById('import-mapping-section');
    const previewSection = document.getElementById('import-preview-section');
    const primaryActions = document.getElementById('import-primary-actions');

    summarySection?.classList.toggle('import-hidden', !show);
    mappingSection?.classList.toggle('import-hidden', show);
    previewSection?.classList.toggle('import-hidden', show);
    primaryActions?.classList.toggle('import-hidden', show);
}

function setImportBusyState(isBusy) {
    [
        'btn-apply-import',
        'btn-import-back',
        'btn-import-confirm',
        'btn-import-save-profile',
        'btn-import-profile-confirm',
        'btn-import-profile-dismiss',
        'btn-import-reset',
        'btn-import-exit-session',
        'import-type-select',
        'import-session-mode',
        'import-strict-mode-toggle',
    ].forEach((id) => {
        const element = document.getElementById(id);
        if (
            !(element instanceof HTMLButtonElement) &&
            !(element instanceof HTMLSelectElement) &&
            !(element instanceof HTMLInputElement)
        ) return;
        element.disabled = isBusy;
    });
}

function setImportParsingState(active, copy = 'Parsing CSV, please wait...', rowCount = null) {
    const loading = document.getElementById('import-loading');
    const loadingText = document.getElementById('import-loading-text');
    const loadingRows = document.getElementById('import-loading-rows');

    importState.parseInProgress = Boolean(active);
    loading?.classList.toggle('import-hidden', !active);
    if (loadingText) {
        loadingText.textContent = copy;
    }
    if (loadingRows) {
        if (Number.isFinite(Number(rowCount)) && Number(rowCount) >= 0) {
            loadingRows.textContent = `${Number(rowCount)} rows detected`;
        } else {
            loadingRows.textContent = 'Counting rows...';
        }
    }

    updateImportSessionUI();
    updateImportStrictModeUI();
}

function readImportMappingFromUI() {
    syncImportMappingFromColumns();
    return { ...(importState.mapping || {}) };
}

function renderImportMappingUI() {
    const mappingGrid = document.getElementById('import-mapping-grid');
    if (!mappingGrid) return;

    mappingGrid.innerHTML = '';

    if (!importState.headers.length) {
        mappingGrid.innerHTML = '<div class="alert-placeholder">Upload a CSV to start column mapping</div>';
        return;
    }

    const validation = getImportMappingValidation(importState.mapping);
    const statusRow = document.createElement('div');
    statusRow.className = `import-mapping-status-row ${validation.isValid ? 'is-valid' : 'is-warning'}`;
    statusRow.textContent = validation.isValid
        ? 'All required fields are mapped. Ready to review the import summary.'
        : `Missing required fields: ${validation.missingRequired.map((field) => field.label).join(', ')}`;
    mappingGrid.appendChild(statusRow);

    const chipList = document.createElement('div');
    chipList.className = 'import-field-chip-list';

    validation.fields.forEach((field) => {
        const mappedHeader = importState.mapping?.[field.key] || '';
        const source = importState.mappingSource?.[field.key] || '';

        const chip = document.createElement('div');
        chip.className = 'import-field-chip';
        if (field.required && !mappedHeader) {
            chip.classList.add('is-required-missing');
        } else if (mappedHeader) {
            chip.classList.add('is-mapped');
        }

        const label = document.createElement('span');
        label.className = 'import-field-chip-label';
        label.textContent = field.required ? `${field.label} *` : field.label;

        const value = document.createElement('span');
        value.className = 'import-field-chip-value';
        value.textContent = mappedHeader || 'Unassigned';

        chip.appendChild(label);
        chip.appendChild(value);

        if (mappedHeader && source) {
            const badge = document.createElement('span');
            badge.className = 'import-field-chip-source';
            badge.textContent = source === 'profile' ? 'profile' : source === 'auto' ? 'auto' : 'manual';
            chip.appendChild(badge);
        }

        chipList.appendChild(chip);
    });

    mappingGrid.appendChild(chipList);
}

function renderImportPreviewRows() {
    const container = document.getElementById('import-preview-table');
    if (!container) return;

    if (!importState.previewRows.length || !importState.headers.length) {
        container.innerHTML = '<div class="alert-placeholder">Upload a CSV to preview rows</div>';
        return;
    }

    const headers = importState.headers;
    const fields = getImportFieldsForType(importState.selectedType);
    const validation = getImportMappingValidation(importState.mapping, importState.selectedType);
    const hasMissingRequired = !validation.isValid;

    const fieldLabelByKey = fields.reduce((acc, field) => {
        acc[field.key] = field.label;
        return acc;
    }, {});

    const table = document.createElement('table');
    table.className = 'import-preview-grid';

    const thead = document.createElement('thead');

    const mappingRow = document.createElement('tr');
    mappingRow.className = 'import-preview-mapping-row';

    headers.forEach((header) => {
        const th = document.createElement('th');
        th.className = 'import-preview-map-cell';

        const select = document.createElement('select');
        select.className = 'import-column-map-select';
        select.dataset.header = header;
        select.setAttribute('aria-label', `Field for column ${header}`);

        const ignoreOption = document.createElement('option');
        ignoreOption.value = '';
        ignoreOption.textContent = 'Ignore';
        select.appendChild(ignoreOption);

        fields.forEach((field) => {
            const option = document.createElement('option');
            option.value = field.key;
            option.textContent = field.required ? `${field.label} *` : field.label;
            select.appendChild(option);
        });

        const selectedField = String(importState.columnAssignments?.[header] || '').trim();
        select.value = selectedField;

        if (hasMissingRequired && !selectedField) {
            select.classList.add('is-missing');
        } else if (!hasMissingRequired) {
            select.classList.add('is-valid');
        }

        select.addEventListener('change', (event) => {
            const selectEl = event.target;
            if (!(selectEl instanceof HTMLSelectElement)) return;

            setImportColumnAssignment(header, selectEl.value, 'manual');
            resetPendingImportPreview();
            updateImportStrictModeUI();
            setImportSummaryVisible(false);
            renderImportMappingUI();
            renderImportPreviewRows();
        });

        const mapHint = document.createElement('div');
        mapHint.className = 'import-map-hint';
        const source = importState.columnSource?.[header] || '';
        if (selectedField) {
            const sourceLabel = source === 'profile' ? 'profile' : source === 'auto' ? 'auto' : 'manual';
            mapHint.textContent = `${fieldLabelByKey[selectedField] || selectedField} (${sourceLabel})`;
        } else {
            mapHint.textContent = 'Ignored';
        }

        th.appendChild(select);
        th.appendChild(mapHint);
        mappingRow.appendChild(th);
    });

    thead.appendChild(mappingRow);

    const headRow = document.createElement('tr');
    headRow.className = 'import-preview-header-row';
    headers.forEach((header) => {
        const th = document.createElement('th');
        th.textContent = header;
        headRow.appendChild(th);
    });
    thead.appendChild(headRow);

    const tbody = document.createElement('tbody');
    importState.previewRows.slice(0, IMPORT_PREVIEW_ROW_LIMIT).forEach((row) => {
        const tr = document.createElement('tr');
        headers.forEach((header) => {
            const td = document.createElement('td');
            td.textContent = row?.[header] || '';
            tr.appendChild(td);
        });
        tbody.appendChild(tr);
    });

    table.appendChild(thead);
    table.appendChild(tbody);

    const sampleNote = document.createElement('div');
    sampleNote.className = 'import-preview-note';
    sampleNote.textContent = `Showing ${Math.min(importState.previewRows.length, IMPORT_PREVIEW_ROW_LIMIT)} sample rows from ${importState.totalRows || importState.previewRows.length} total rows.`;

    container.innerHTML = '';
    container.appendChild(table);
    container.appendChild(sampleNote);
}

function readImportProfiles() {
    try {
        const raw = localStorage.getItem(IMPORT_PROFILE_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function writeImportProfiles(profiles) {
    try {
        localStorage.setItem(IMPORT_PROFILE_STORAGE_KEY, JSON.stringify(profiles));
    } catch (err) {
        console.warn('Could not save import profile:', err);
    }
}

function findBestImportProfileSuggestion() {
    if (!importState.headers.length) return null;

    const profiles = readImportProfiles();
    const selectedType = normalizeImportType(importState.selectedType);
    const fields = getImportFieldsForType(selectedType);
    const validFieldKeys = new Set(fields.map((field) => field.key));
    const requiredFieldKeys = new Set(fields.filter((field) => field.required).map((field) => field.key));

    const normalizedHeaderMap = new Map();
    importState.headers.forEach((header) => {
        normalizedHeaderMap.set(normalizeImportToken(header), header);
    });

    let best = null;

    profiles
        .filter((profile) => normalizeImportType(profile?.type) === selectedType)
        .forEach((profile) => {
            const profileMapping = profile?.mapping && typeof profile.mapping === 'object' ? profile.mapping : {};
            const entries = Object.entries(profileMapping).filter(([fieldKey, header]) => {
                return validFieldKeys.has(fieldKey) && typeof header === 'string' && header.trim().length > 0;
            });

            if (!entries.length) return;

            const resolvedMapping = {};
            let matched = 0;
            let requiredMatched = 0;

            entries.forEach(([fieldKey, header]) => {
                const normalizedHeader = normalizeImportToken(header);
                const matchedHeader = normalizedHeaderMap.get(normalizedHeader);
                if (!matchedHeader) return;

                resolvedMapping[fieldKey] = matchedHeader;
                matched += 1;
                if (requiredFieldKeys.has(fieldKey)) {
                    requiredMatched += 1;
                }
            });

            if (!matched) return;

            const requiredTotal = Math.max(1, requiredFieldKeys.size);
            const mappingCoverage = matched / entries.length;
            const requiredCoverage = requiredMatched / requiredTotal;
            const score = mappingCoverage * 0.72 + requiredCoverage * 0.28;

            if (!best || score > best.score) {
                best = {
                    profile,
                    score,
                    matched,
                    total: entries.length,
                    requiredMatched,
                    requiredTotal,
                    resolvedMapping,
                };
            }
        });

    if (!best) return null;
    if (best.score < 0.6 || best.matched < 2) return null;
    return best;
}

function renderImportProfileBanner() {
    const banner = document.getElementById('import-profile-banner');
    const copy = document.getElementById('import-profile-copy');
    if (!banner || !copy) return;

    const suggestion = importState.profileSuggestion;
    if (!suggestion || importState.profileBannerDismissed || !importState.headers.length) {
        banner.classList.add('import-hidden');
        copy.textContent = '';
        return;
    }

    const profileName = String(suggestion.profile?.name || 'Saved profile').trim() || 'Saved profile';
    const confidencePct = Math.round(suggestion.score * 100);
    copy.innerHTML = sanitizeRichHtml(
        `<strong>${escapeHtml(profileName)}</strong> matches this file (${escapeHtml(confidencePct)}% confidence, ${escapeHtml(suggestion.matched)}/${escapeHtml(suggestion.total)} mapped columns).`
    );
    banner.classList.remove('import-hidden');
}

function refreshImportProfileSuggestion() {
    if (!importState.headers.length) {
        importState.profileSuggestion = null;
        renderImportProfileBanner();
        return;
    }

    importState.profileSuggestion = findBestImportProfileSuggestion();
    renderImportProfileBanner();
}

function applySuggestedImportProfile() {
    const suggestion = importState.profileSuggestion;
    if (!suggestion) return;

    const fields = getImportFieldsForType(importState.selectedType);
    const validFieldKeys = new Set(fields.map((field) => field.key));

    const assignments = createEmptyImportAssignments();
    const sources = createEmptyImportAssignments();
    const usedFields = new Set();

    Object.entries(suggestion.resolvedMapping || {}).forEach(([fieldKey, header]) => {
        if (!validFieldKeys.has(fieldKey)) return;
        if (!importState.headers.includes(header)) return;
        if (usedFields.has(fieldKey)) return;
        assignments[header] = fieldKey;
        sources[header] = 'profile';
        usedFields.add(fieldKey);
    });

    importState.columnAssignments = assignments;
    importState.columnSource = sources;
    syncImportMappingFromColumns();
    resetPendingImportPreview();
    updateImportStrictModeUI();

    importState.profileBannerDismissed = true;
    renderImportProfileBanner();
    renderImportMappingUI();
    renderImportPreviewRows();
    setImportSummaryVisible(false);

    const profileId = String(suggestion.profile?.id || '').trim();
    if (profileId) {
        const profiles = readImportProfiles();
        const nextProfiles = profiles.map((profile) => {
            if (String(profile?.id || '').trim() !== profileId) return profile;
            return {
                ...profile,
                lastUsedAt: new Date().toISOString(),
            };
        });
        writeImportProfiles(nextProfiles);
    }

    showNotification('Applied saved profile mapping', 'success');
}

function dismissImportProfileSuggestion() {
    importState.profileBannerDismissed = true;
    renderImportProfileBanner();
}

function saveCurrentImportProfile() {
    if (!importState.headers.length || !importState.allRows.length) {
        showNotification('Upload and map a CSV before saving a profile', 'error');
        return;
    }

    const mapping = readImportMappingFromUI();
    const validationMessage = validateImportMapping(mapping);
    if (validationMessage) {
        showNotification(`${validationMessage}.`, 'error');
        return;
    }

    const mappedEntries = Object.entries(mapping).filter(([, header]) => String(header || '').trim());
    if (!mappedEntries.length) {
        showNotification('No mapped fields to save', 'error');
        return;
    }

    const now = new Date().toISOString();
    const selectedType = normalizeImportType(importState.selectedType);
    const headerFingerprint = getImportHeaderFingerprint(importState.headers);
    const profileName = `${getImportTypeLabel(selectedType)} Mapping`;

    const nextProfilePayload = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        name: profileName,
        type: selectedType,
        headerFingerprint,
        mapping,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: now,
    };

    const profiles = readImportProfiles();
    const existingIndex = profiles.findIndex((profile) => {
        return (
            normalizeImportType(profile?.type) === selectedType &&
            String(profile?.headerFingerprint || '').trim() === headerFingerprint
        );
    });

    if (existingIndex >= 0) {
        const existing = profiles[existingIndex];
        profiles[existingIndex] = {
            ...existing,
            name: existing?.name || profileName,
            mapping,
            updatedAt: now,
            lastUsedAt: now,
        };
    } else {
        profiles.unshift(nextProfilePayload);
    }

    const trimmedProfiles = profiles
        .sort((left, right) => {
            const leftDate = Date.parse(left?.updatedAt || '') || 0;
            const rightDate = Date.parse(right?.updatedAt || '') || 0;
            return rightDate - leftDate;
        })
        .slice(0, IMPORT_MAX_SAVED_PROFILES);

    writeImportProfiles(trimmedProfiles);
    importState.profileBannerDismissed = false;
    refreshImportProfileSuggestion();
    showNotification('Mapping profile saved successfully', 'success');
}

function renderImportSummary(mapping, parityPayload = null) {
    const container = document.getElementById('import-summary-content');
    if (!container) return;

    const validation = getImportMappingValidation(mapping, importState.selectedType);
    const realismPolicy = buildCurrentImportRealismPolicy(mapping);
    const congestionModeLabel = realismPolicy.strictNoFallback
        ? 'Strict (pre-labeled congestion only)'
        : 'Heuristic (Orange thresholds)';
    const mappedRows = validation.fields
        .filter((field) => mapping[field.key])
        .map((field) => {
            const source = importState.mappingSource?.[field.key] || 'manual';
            const sourceLabel = source === 'profile' ? 'profile' : source === 'auto' ? 'auto' : 'manual';
            return `<tr>
                <td>${escapeHtml(field.label)}</td>
                <td>${escapeHtml(mapping[field.key])}</td>
                <td>${escapeHtml(sourceLabel)}</td>
            </tr>`;
        })
        .join('');

    const warnings = [];
    if (importState.selectedType === IMPORT_TYPE_KPI && !hasReferenceDataForKpiImport()) {
        warnings.push('Reference Data has not been loaded. KPI-only imports will not place unmatched cells on the map.');
    }

    const warningHtml = warnings.length
        ? `<div class="import-summary-warning">${warnings.map((warning) => `<div>${escapeHtml(warning)}</div>`).join('')}</div>`
        : '';

    let parityHtml = '';
    if (parityPayload && normalizeImportType(importState.selectedType) === IMPORT_TYPE_KPI) {
        const quality = parityPayload?.data_quality && typeof parityPayload.data_quality === 'object'
            ? parityPayload.data_quality
            : {};

        const rowsProcessed = Math.max(0, Number(quality?.rows_processed ?? 0));
        const rowsDroppedByScope = Math.max(0, Number(quality?.rows_dropped_by_scope ?? 0));
        const rowsWithTa = Math.max(0, Number(quality?.rows_with_ta ?? 0));
        const taCoveragePct = rowsProcessed > 0 ? ((rowsWithTa / rowsProcessed) * 100).toFixed(1) : '0.0';
        const congestedCells = Math.max(0, Number(parityPayload?.stats?.congested ?? 0));

        parityHtml = `
            <div class="import-parity-report">
                <div class="import-parity-title">Parity Report (before map load)</div>
                <div class="import-parity-grid">
                    <div><span>Rows Processed</span><strong>${escapeHtml(rowsProcessed)}</strong></div>
                    <div><span>Dropped By Scope</span><strong>${escapeHtml(rowsDroppedByScope)}</strong></div>
                    <div><span>TA Coverage</span><strong>${escapeHtml(taCoveragePct)}%</strong></div>
                    <div><span>Congestion Mode</span><strong>${escapeHtml(congestionModeLabel)}</strong></div>
                    <div><span>Congested Cells</span><strong>${escapeHtml(congestedCells)}</strong></div>
                </div>
            </div>
        `;
    }

    const sessionCopy = importState.sessionMode === 'current' && state.customDataset.active
        ? 'Current Import Session'
        : 'New Import Session';

    container.innerHTML = sanitizeRichHtml(`
        <div class="import-summary-metrics">
            <div><span>File</span><strong>${escapeHtml(importState.selectedFileName || '-')}</strong></div>
            <div><span>Import Type</span><strong>${escapeHtml(getImportTypeLabel(importState.selectedType))}</strong></div>
            <div><span>Target Session</span><strong>${escapeHtml(sessionCopy)}</strong></div>
            <div><span>Rows</span><strong>${escapeHtml(importState.totalRows || 0)}</strong></div>
            <div><span>Congestion Mode</span><strong>${escapeHtml(congestionModeLabel)}</strong></div>
            <div><span>Mapped Fields</span><strong>${escapeHtml(Object.keys(mapping).length)} / ${escapeHtml(validation.fields.length)}</strong></div>
        </div>
        ${warningHtml}
        <div class="import-summary-table-wrap">
            <table class="import-summary-table">
                <thead>
                    <tr>
                        <th>NetVision Field</th>
                        <th>CSV Column</th>
                        <th>Source</th>
                    </tr>
                </thead>
                <tbody>
                    ${mappedRows || '<tr><td colspan="3">No mapped fields.</td></tr>'}
                </tbody>
            </table>
        </div>
        ${parityHtml}
    `);
}

async function readCsvTextWithProgress(file, onProgress) {
    if (!file) return { csvText: '', rowCount: 0 };

    if (typeof file.stream !== 'function') {
        const csvText = await file.text();
        const lineCount = csvText.split(/\r\n|\n|\r/g).filter((line) => line.trim().length > 0).length;
        const rowCount = Math.max(0, lineCount - 1);
        onProgress?.({ rows: rowCount, done: true, bytesRead: file.size, totalBytes: file.size });
        return { csvText, rowCount };
    }

    const reader = file.stream().getReader();
    const decoder = new TextDecoder();

    let csvText = '';
    let carry = '';
    let lineCount = 0;
    let bytesRead = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        bytesRead += value.byteLength;
        const chunk = decoder.decode(value, { stream: true });
        csvText += chunk;

        const merged = carry + chunk;
        const lines = merged.split(/\r\n|\n|\r/g);
        carry = lines.pop() || '';
        lineCount += lines.filter((line) => line.trim().length > 0).length;

        const bodyRows = Math.max(0, lineCount - 1);
        onProgress?.({ rows: bodyRows, done: false, bytesRead, totalBytes: file.size });
    }

    const tail = decoder.decode();
    if (tail) {
        csvText += tail;
        carry += tail;
    }
    if (carry.trim().length > 0) {
        lineCount += 1;
    }

    const rowCount = Math.max(0, lineCount - 1);
    onProgress?.({ rows: rowCount, done: true, bytesRead: file.size, totalBytes: file.size });
    return { csvText, rowCount };
}

function clearImportSession(options = {}) {
    const keepSelectedType = options.keepSelectedType !== false;
    const clearInput = options.clearInput === true;

    if (!keepSelectedType) {
        importState.selectedType = IMPORT_TYPE_REFERENCE;
    }

    importState.headers = [];
    importState.allRows = [];
    importState.previewRows = [];
    importState.inferredMapping = {};
    importState.matchScores = {};
    importState.mapping = {};
    importState.mappingSource = {};
    importState.columnAssignments = {};
    importState.columnSource = {};
    importState.selectedFileName = '';
    importState.detectedType = IMPORT_TYPE_UNKNOWN;
    importState.detectionReasons = [];
    importState.totalRows = 0;
    importState.profileSuggestion = null;
    importState.profileBannerDismissed = false;
    importState.strictNoFallback = false;
    importState.pendingImportPayload = null;
    importState.pendingImportOptions = null;

    setImportParsingState(false);
    setImportSummaryVisible(false);
    updateImportFileInfo();
    updateImportTypeUI();
    updateImportCrossFileWarning();
    updateImportSessionUI();
    updateImportStrictModeUI();
    updateImportConfirmButtonState();
    renderImportProfileBanner();
    renderImportMappingUI();
    renderImportPreviewRows();

    if (clearInput) {
        const fileInput = document.getElementById('import-csv-file');
        if (fileInput instanceof HTMLInputElement) {
            fileInput.value = '';
        }
    }
}

async function restoreLiveDatasetSession() {
    if (!state.customDataset.active) {
        return true;
    }

    const snapshot = state.liveDatasetSnapshot;
    if (!snapshot) {
        showNotification('Cannot exit import session because no live snapshot is available.', 'warning');
        return false;
    }

    stopUnifiedPlayback();
    if (activeSliceAbortController) {
        activeSliceAbortController.abort();
    }

    state.customDataset = {
        active: false,
        sessionId: '',
        createdAt: '',
        importedFiles: [],
        slices: [],
        realismPolicy: { ...IMPORT_REALISM_POLICY },
        dataQuality: null,
    };

    state.baseline = deepClone(snapshot.baseline || {});
    state.timeIndex = deepClone(snapshot.timeIndex || []);
    state.currentTimeIndex = Number.isInteger(snapshot.currentTimeIndex) ? snapshot.currentTimeIndex : 0;
    state.currentObservations = deepClone(snapshot.currentObservations || {});
    state.currentStats = deepClone(snapshot.currentStats || null);
    state.globalStats = deepClone(snapshot.globalStats || null);

    await buildSiteHierarchy();

    const frequencyBands = Array.from(new Set(
        Object.values(state.baseline || {})
            .map((cell) => cell?.frequency_band)
            .filter((band) => band !== null && band !== undefined && band !== '')
    )).sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));

    populateFrequencyFilters(frequencyBands);

    const { pointFeatures, sectorFeatures } = buildFeaturesForTime();
    state.pointFeatures = pointFeatures;
    state.sectorFeatures = sectorFeatures;
    state.features = pointFeatures;
    state.filteredPointFeatures = pointFeatures;
    state.filteredSectorFeatures = sectorFeatures;

    if (state.selectedSite && !state.siteHierarchy[state.selectedSite]) {
        state.selectedSite = null;
    }
    if (state.selectedCellName && !state.baseline[state.selectedCellName]) {
        state.selectedCellName = null;
        renderActionPanel(state.selectedCellName);
    }
    recommendationCache.clear();
    showNoDataCells(false);
    updateUnifiedTimeline();

    if (unifiedTimeline.totalCount > 0) {
        const maxIndex = Math.max(0, unifiedTimeline.totalCount - 1);
        const targetIndex = Math.min(state.currentTimeIndex, maxIndex);
        await loadUnifiedTimeSlice(targetIndex);
    } else {
        applyFilters();
        updateStatsUI(state.currentStats || {});
        updateMapData();
    }

    populateIssueFilters(collectIssueTypesFromCurrent());
    applyFilters();

    state.workbench?.datasetChanged();
    importState.sessionMode = 'new';
    state.liveDatasetSnapshot = null;
    updateImportSessionUI();
    resetView();
    return true;
}

async function applyImportedDataset(datasetPayload, options = {}) {
    const sessionMode = normalizeImportSessionMode(options.sessionMode || importState.sessionMode);
    const sourceFileName = String(options.sourceFileName || importState.selectedFileName || '').trim();
    const realismPolicy = {
        ...IMPORT_REALISM_POLICY,
        ...(state.customDataset?.realismPolicy || {}),
        ...(options.realismPolicy || {}),
    };

    if (sessionMode === 'new') {
        if (!state.customDataset.active) {
            captureLiveDatasetSnapshot();
        } else if (!state.liveDatasetSnapshot) {
            showNotification('Live snapshot is unavailable, continuing from current import state.', 'warning');
        }
    } else if (!state.customDataset.active) {
        captureLiveDatasetSnapshot();
    }

    stopUnifiedPlayback();
    if (activeSliceAbortController) {
        activeSliceAbortController.abort();
    }

    const incomingSlices = normalizeImportSlices(datasetPayload);
    const incomingImportType = normalizeImportType(datasetPayload?.import_type, true);
    const canMergeWithCurrentSession = sessionMode === 'current' && state.customDataset.active;
    let finalSlices = canMergeWithCurrentSession
        ? mergeImportSlices(state.customDataset.slices, incomingSlices)
        : incomingSlices;

    if (incomingImportType === IMPORT_TYPE_KPI) {
        finalSlices = finalSlices.filter((slice) => String(slice?.timestamp || '').trim() !== 'Reference import snapshot');
    }

    if (!finalSlices.length) {
        showNotification('Import produced no valid timestamped slices. Timeline was not updated.', 'error');
        return false;
    }

    const safeSlices = finalSlices;

    const incomingBaseline = datasetPayload?.baseline && typeof datasetPayload.baseline === 'object'
        ? datasetPayload.baseline
        : {};
    const baseline = canMergeWithCurrentSession
        ? { ...(state.baseline || {}), ...incomingBaseline }
        : incomingBaseline;

    const sessionId = canMergeWithCurrentSession && state.customDataset.sessionId
        ? state.customDataset.sessionId
        : `import_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const sessionCreatedAt = canMergeWithCurrentSession && state.customDataset.createdAt
        ? state.customDataset.createdAt
        : new Date().toISOString();

    const importedFiles = canMergeWithCurrentSession && Array.isArray(state.customDataset.importedFiles)
        ? [...state.customDataset.importedFiles]
        : [];
    if (sourceFileName && !importedFiles.includes(sourceFileName)) {
        importedFiles.push(sourceFileName);
    }

    const latestSlice = safeSlices[safeSlices.length - 1];

    let preferredSliceIndex = Math.max(0, safeSlices.length - 1);
    const latestMetricSamples = getSliceMetricSampleCount(latestSlice?.observations || {});
    if (latestMetricSamples === 0 && safeSlices.length > 1) {
        for (let index = safeSlices.length - 2; index >= 0; index -= 1) {
            const metricSamples = getSliceMetricSampleCount(safeSlices[index]?.observations || {});
            if (metricSamples > 0) {
                preferredSliceIndex = index;
                break;
            }
        }
    }

    const preferredSlice = safeSlices[preferredSliceIndex] || latestSlice;

    state.baseline = baseline;
    state.customDataset.active = true;
    state.customDataset.sessionId = sessionId;
    state.customDataset.createdAt = sessionCreatedAt;
    state.customDataset.importedFiles = importedFiles;
    state.customDataset.slices = safeSlices;
    state.customDataset.realismPolicy = realismPolicy;
    state.customDataset.dataQuality = datasetPayload?.data_quality && typeof datasetPayload.data_quality === 'object'
        ? datasetPayload.data_quality
        : null;

    state.timeIndex = safeSlices.map((slice, index) => ({
        timestamp: slice.timestamp,
        filename: `__custom_import__${index}`,
        stats: slice.stats || {},
    }));
    state.currentTimeIndex = preferredSliceIndex;
    state.currentObservations = preferredSlice?.observations || {};
    state.currentStats = preferredSlice?.stats || {};

    if (state.selectedCellName && !baseline[state.selectedCellName]) {
        state.selectedCellName = null;
        renderActionPanel(state.selectedCellName);
    }
    recommendationCache.clear();

    const frequencyBands = Array.from(new Set(
        Object.values(baseline)
            .map((cell) => cell?.frequency_band)
            .filter((band) => band !== null && band !== undefined && band !== '')
    )).sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));

    state.globalStats = {
        total_timestamps: state.timeIndex.length,
        total_cells: Object.keys(baseline).length,
        frequency_bands: frequencyBands,
    };

    await buildSiteHierarchy();
    if (state.selectedSite && !state.siteHierarchy[state.selectedSite]) {
        state.selectedSite = null;
    }

    showNoDataCells(true);
    populateFrequencyFilters(frequencyBands);
    const { pointFeatures, sectorFeatures } = buildFeaturesForTime();
    state.pointFeatures = pointFeatures;
    state.sectorFeatures = sectorFeatures;
    state.features = pointFeatures;
    state.filteredPointFeatures = pointFeatures;
    state.filteredSectorFeatures = sectorFeatures;
    updateUnifiedTimeline();

    const maxIndex = Math.max(0, unifiedTimeline.totalCount - 1);
    const targetIndex = Math.min(Math.max(0, state.currentTimeIndex), maxIndex);
    if (unifiedTimeline.totalCount > 0) {
        await loadUnifiedTimeSlice(targetIndex);
    } else {
        applyFilters();
        updateStatsUI(state.currentStats || {});
        updateMapData();
    }

    populateIssueFilters(collectIssueTypesFromCurrent());
    applyFilters();

    state.workbench?.datasetChanged();
    importState.sessionMode = 'current';
    updateImportSessionUI();
    resetView();

    const importedCells = Number(
        datasetPayload?.imported_cells ||
        Object.keys(latestSlice?.observations || {}).length ||
        Object.keys(baseline || {}).length
    );
    const errorCount = Array.isArray(datasetPayload?.errors) ? datasetPayload.errors.length : 0;
    const sessionCopy = canMergeWithCurrentSession ? 'updated current import session' : 'started new import session';

    showNotification(
        `Imported ${importedCells} cells and ${sessionCopy}${errorCount ? ` (${errorCount} row warnings)` : ''}`,
        'success'
    );

    const taHiddenCount = Number(state.customDataset.dataQuality?.rows_without_ta ?? 0);
    if (realismPolicy.hideSectorsWithoutTa && taHiddenCount > 0) {
        showNotification(
            `${taHiddenCount} KPI rows are missing TA. Sector radius stays static for those cells.`,
            'info'
        );
    }

    if (safeSlices.length <= 1) {
        showNotification('Only one timestamp is available in this import. Playback and date stepping are limited.', 'info');
    }

    return true;
}

async function parseImportCsvFile(file) {
    if (!file) return;

    clearImportSession({ keepSelectedType: true, clearInput: false });

    importState.selectedFileName = file.name;
    updateImportFileInfo();
    setImportBusyState(true);
    setImportParsingState(true, 'Parsing CSV, please wait...', 0);

    try {
        const readResult = await readCsvTextWithProgress(file, (progress) => {
            const rows = Number(progress?.rows || 0);
            importState.totalRows = Math.max(importState.totalRows, rows);
            updateImportFileInfo();
            setImportParsingState(true, 'Parsing CSV, please wait...', importState.totalRows);
        });

        const parsed = await callDataWorker(
            'parseCsvPreview',
            { csvText: readResult.csvText, maxPreviewRows: IMPORT_PREVIEW_ROW_LIMIT },
            120000
        );

        importState.headers = Array.isArray(parsed?.headers) ? parsed.headers : [];
        importState.previewRows = Array.isArray(parsed?.previewRows) ? parsed.previewRows : [];
        importState.allRows = Array.isArray(parsed?.allRows) ? parsed.allRows : [];
        importState.inferredMapping = parsed?.inferredMapping || {};
        importState.matchScores = parsed?.matchScores || {};
        importState.detectedType = normalizeImportType(parsed?.detectedType, true);
        importState.detectionReasons = Array.isArray(parsed?.detectionReasons) ? parsed.detectionReasons : [];
        importState.totalRows = Number(parsed?.totalRows) || readResult.rowCount || 0;

        if (importState.detectedType === IMPORT_TYPE_REFERENCE || importState.detectedType === IMPORT_TYPE_KPI) {
            importState.selectedType = importState.detectedType;
        } else {
            importState.selectedType = IMPORT_TYPE_REFERENCE;
        }

        applyAutoImportAssignments(importState.selectedType);
        importState.profileBannerDismissed = false;

        updateImportFileInfo();
        updateImportTypeUI();
        updateImportCrossFileWarning();
        updateImportStrictModeUI();
        updateImportConfirmButtonState();
        refreshImportProfileSuggestion();
        renderImportMappingUI();
        renderImportPreviewRows();
    } finally {
        setImportParsingState(false);
        setImportBusyState(false);
    }
}

function runCsvImport() {
    if (!importState.allRows.length) {
        showNotification('Upload a CSV file before importing', 'error');
        return;
    }

    const mapping = readImportMappingFromUI();
    const validationError = validateImportMapping(mapping);
    if (validationError) {
        showNotification(validationError, 'error');
        renderImportMappingUI();
        renderImportPreviewRows();
        return;
    }

    resetPendingImportPreview();
    updateImportStrictModeUI();
    renderImportSummary(mapping);
    setImportSummaryVisible(true);
}

async function confirmCsvImport() {
    const stagedPayload = importState.pendingImportPayload;
    const stagedOptions = importState.pendingImportOptions;
    if (stagedPayload && stagedOptions) {
        setImportBusyState(true);
        try {
            const applied = await applyImportedDataset(stagedPayload, stagedOptions);
            if (!applied) {
                return;
            }
            clearImportSession({ keepSelectedType: true, clearInput: true });
            toggleModal('import-modal', false);
        } catch (err) {
            console.error('Failed to load staged import session:', err);
            showNotification('Failed to load imported session.', 'error');
        } finally {
            setImportBusyState(false);
        }
        return;
    }

    if (!importState.allRows.length) {
        showNotification('Upload a CSV file before importing', 'error');
        setImportSummaryVisible(false);
        return;
    }

    const mapping = readImportMappingFromUI();
    const validationError = validateImportMapping(mapping);
    if (validationError) {
        showNotification(validationError, 'error');
        setImportSummaryVisible(false);
        renderImportMappingUI();
        renderImportPreviewRows();
        return;
    }

    const realismPolicy = buildCurrentImportRealismPolicy(mapping);

    if (
        importState.selectedType === IMPORT_TYPE_KPI &&
        realismPolicy.strictScopeToReference &&
        !hasReferenceDataForKpiImport()
    ) {
        showNotification(
            'Reference Data must exist in this import session before KPI Data can be loaded.',
            'error'
        );
        setImportSummaryVisible(false);
        return;
    }

    setImportBusyState(true);

    try {
        const existingBaseline = getBaselineForImportSession(importState.selectedType, importState.sessionMode);

        const payload = await callDataWorker(
            'applyCsvMapping',
            {
                rows: importState.allRows,
                mapping,
                importType: importState.selectedType,
                existingBaseline,
                realismPolicy,
            },
            90000
        );

        const warnings = Array.isArray(payload?.warnings) ? payload.warnings : [];
        warnings.forEach((warning) => showNotification(String(warning), 'warning'));

        if (importState.selectedType === IMPORT_TYPE_KPI) {
            const rowsProcessed = Number(payload?.data_quality?.rows_processed ?? 0);
            const hasSlices = Array.isArray(payload?.slices) && payload.slices.length > 0;
            if (!hasSlices || rowsProcessed <= 0) {
                showNotification(
                    'KPI import has no valid timestamped rows after strict validation. Check timestamp mapping and reference scope.',
                    'error'
                );
                return;
            }

            importState.pendingImportPayload = payload;
            importState.pendingImportOptions = {
                sessionMode: importState.sessionMode,
                sourceFileName: importState.selectedFileName,
                realismPolicy,
            };
            renderImportSummary(mapping, payload);
            updateImportConfirmButtonState();
            showNotification('Parity report generated. Review it, then click Load Imported Session.', 'info');
            return;
        }

        const applied = await applyImportedDataset(payload, {
            sessionMode: importState.sessionMode,
            sourceFileName: importState.selectedFileName,
            realismPolicy,
        });
        if (!applied) {
            return;
        }
        clearImportSession({ keepSelectedType: true, clearInput: true });
        toggleModal('import-modal', false);
    } catch (err) {
        console.error('CSV import failed:', err);
        showNotification('CSV import failed. Verify mapping and numeric fields.', 'error');
    } finally {
        setImportBusyState(false);
    }
}

function openImportModal() {
    resetPendingImportPreview();
    setImportSummaryVisible(false);
    updateImportTypeUI();
    updateImportCrossFileWarning();
    updateImportSessionUI();
    updateImportStrictModeUI();
    updateImportConfirmButtonState();
    renderImportMappingUI();
    renderImportPreviewRows();
    toggleModal('import-modal', true);
}

function setupImportModal() {
    document.getElementById('btn-import')?.addEventListener('click', openImportModal);
    document.getElementById('import-close')?.addEventListener('click', () => {
        resetPendingImportPreview();
        setImportSummaryVisible(false);
        toggleModal('import-modal', false);
    });

    const fileInput = document.getElementById('import-csv-file');
    fileInput?.addEventListener('change', async (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || !input.files || !input.files[0]) {
            return;
        }

        const selectedFile = input.files[0];
        input.value = '';

        try {
            await parseImportCsvFile(selectedFile);
        } catch (err) {
            console.error('Failed to parse CSV file:', err);
            showNotification('CSV parsing failed. Please verify the file format.', 'error');
            setImportParsingState(false);
            setImportBusyState(false);
        }
    });

    document.getElementById('import-type-select')?.addEventListener('change', (event) => {
        const select = event.target;
        if (!(select instanceof HTMLSelectElement)) return;

        importState.selectedType = normalizeImportType(select.value);
        resetPendingImportPreview();
        setImportSummaryVisible(false);

        if (importState.headers.length) {
            applyAutoImportAssignments(importState.selectedType);
            importState.profileBannerDismissed = false;
            refreshImportProfileSuggestion();
        }

        updateImportTypeUI();
        updateImportCrossFileWarning();
        updateImportStrictModeUI();
        renderImportMappingUI();
        renderImportPreviewRows();
    });

    document.getElementById('import-session-mode')?.addEventListener('change', (event) => {
        const select = event.target;
        if (!(select instanceof HTMLSelectElement)) return;
        importState.sessionMode = normalizeImportSessionMode(select.value);
        resetPendingImportPreview();
        setImportSummaryVisible(false);
        updateImportSessionUI();
        updateImportCrossFileWarning();
    });

    document.getElementById('import-strict-mode-toggle')?.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement)) return;

        importState.strictNoFallback = input.checked;
        resetPendingImportPreview();
        updateImportStrictModeUI();

        const summarySection = document.getElementById('import-summary-section');
        if (summarySection && !summarySection.classList.contains('import-hidden')) {
            const mapping = readImportMappingFromUI();
            renderImportSummary(mapping);
        }
    });

    document.getElementById('btn-import-reset')?.addEventListener('click', () => {
        clearImportSession({ keepSelectedType: true, clearInput: true });
        showNotification('Current import has been cleared', 'success');
    });

    document.getElementById('btn-import-exit-session')?.addEventListener('click', async () => {
        if (!state.customDataset.active) {
            updateImportSessionUI();
            showNotification('Live dataset is already active', 'info');
            return;
        }

        setImportBusyState(true);
        try {
            const restored = await restoreLiveDatasetSession();
            if (restored) {
                clearImportSession({ keepSelectedType: true, clearInput: true });
                showNotification('Returned to live dataset session', 'success');
            }
        } catch (err) {
            console.error('Failed to restore live dataset session:', err);
            showNotification('Failed to exit import session', 'error');
        } finally {
            setImportBusyState(false);
            updateImportSessionUI();
        }
    });

    document.getElementById('btn-import-save-profile')?.addEventListener('click', saveCurrentImportProfile);
    document.getElementById('btn-import-profile-confirm')?.addEventListener('click', applySuggestedImportProfile);
    document.getElementById('btn-import-profile-dismiss')?.addEventListener('click', dismissImportProfileSuggestion);

    document.getElementById('btn-import-back')?.addEventListener('click', () => {
        resetPendingImportPreview();
        setImportSummaryVisible(false);
    });

    document.getElementById('btn-import-confirm')?.addEventListener('click', confirmCsvImport);
    document.getElementById('btn-apply-import')?.addEventListener('click', runCsvImport);

    clearImportSession({ keepSelectedType: true, clearInput: true });
    updateImportSessionUI();
}

// --- Unified timeline state ---
const unifiedTimeline = {
    totalCount: 0,
    currentIndex: 0,
};
let activeSliceAbortController = null;
let activeSliceRequestId = 0;

function updateUnifiedTimeline() {
    unifiedTimeline.totalCount = state.timeIndex.length;
    unifiedTimeline.currentIndex = Math.min(
        unifiedTimeline.currentIndex,
        Math.max(0, unifiedTimeline.totalCount - 1)
    );

    const slider = document.getElementById('time-slider');
    if (slider) {
        slider.min = 0;
        slider.max = Math.max(0, unifiedTimeline.totalCount - 1);
        slider.value = unifiedTimeline.currentIndex;
        slider.disabled = unifiedTimeline.totalCount === 0;
    }

    updateSliderTrack();
    updateTimelineLabels();
    updateUnifiedTimelineControlsState();
}

function updateUnifiedTimelineControlsState() {
    const slider = document.getElementById('time-slider');
    const prevBtn = document.getElementById('time-prev');
    const nextBtn = document.getElementById('time-next');
    const playBtn = document.getElementById('time-play');

    const total = Number(unifiedTimeline.totalCount || 0);
    const hasTimeline = total > 0;
    const canStep = total > 1;
    const current = Math.max(0, Math.min(unifiedTimeline.currentIndex, Math.max(0, total - 1)));

    if (slider) {
        slider.min = 0;
        slider.max = Math.max(0, total - 1);
        slider.value = current;
        slider.disabled = !hasTimeline;
    }

    if (prevBtn instanceof HTMLButtonElement) {
        prevBtn.disabled = !canStep || current <= 0;
    }
    if (nextBtn instanceof HTMLButtonElement) {
        nextBtn.disabled = !canStep || current >= total - 1;
    }
    if (playBtn instanceof HTMLButtonElement) {
        playBtn.disabled = !canStep;
    }
}

function updateSliderTrack() {
    const trackHistorical = document.getElementById('track-historical');

    if (!trackHistorical) return;
    trackHistorical.style.width = '100%';
}

function updateTimelineLabels() {
    const startLabel = document.getElementById('time-start-label');
    const endLabel = document.getElementById('time-end-label');

    if (startLabel) {
        startLabel.textContent = state.timeIndex.length > 0
            ? state.timeIndex[0]?.timestamp || '--'
            : '--';
    }

    if (endLabel) {
        if (state.timeIndex.length > 0) {
            endLabel.textContent = state.timeIndex[state.timeIndex.length - 1]?.timestamp || '--';
        } else {
            endLabel.textContent = '--';
        }
    }
}

function getDataForIndex(index) {
    return {
        entry: state.timeIndex[index],
        localIndex: index,
    };
}

async function loadUnifiedTimeSlice(index) {
    return loadUnifiedTimeSliceInternal(index, { skipIfLoading: false });
}

async function loadUnifiedTimeSliceInternal(index, options = {}) {
    const { skipIfLoading = false } = options;
    if (index < 0 || index >= unifiedTimeline.totalCount) return;

    if (skipIfLoading && state.isLoadingSlice) {
        return;
    }
    
    if (activeSliceAbortController) {
        activeSliceAbortController.abort();
    }
    activeSliceAbortController = new AbortController();
    const requestId = ++activeSliceRequestId;
    const { signal } = activeSliceAbortController;
    state.isLoadingSlice = true;

    try {
        unifiedTimeline.currentIndex = index;
        const data = getDataForIndex(index);

        await loadHistoricalSliceInternal(data.entry, data.localIndex, { signal, requestId });

        if (signal.aborted || requestId !== activeSliceRequestId) return;

        const slider = document.getElementById('time-slider');
        if (slider) slider.value = index;
        updateUnifiedTimelineControlsState();
        state.workbench?.dataChanged();
    } finally {
        if (requestId === activeSliceRequestId) {
            state.isLoadingSlice = false;
        }
    }
}

async function loadHistoricalSliceInternal(timeEntry, localIndex, requestContext = {}) {
    if (!timeEntry) return;
    const { signal, requestId } = requestContext;

    if (state.customDataset.active) {
        const customSlice = state.customDataset.slices[localIndex] || null;
        if (!customSlice) return;
        state.currentTimeIndex = localIndex;
        state.currentObservations = customSlice.observations || {};
        state.currentStats = customSlice.stats || null;

        await updateFeaturesForTime(state.currentObservations);
        applyFilters();
        updateTimeSliderUI();
        updateStatsUI(customSlice.stats || {});
        if (state.selectedSite) {
            refreshSiteInfoStats(state.selectedSite);
        }
        return;
    }
    
    try {
        const sliceData = { observations: await api.loadDay(timeEntry.filename, signal), stats: timeEntry.stats };
        if (signal?.aborted || requestId !== activeSliceRequestId) return;
        
        state.currentTimeIndex = localIndex;
        state.currentObservations = sliceData.observations;
        state.currentStats = sliceData.stats;

        await updateFeaturesForTime(sliceData.observations);
        applyFilters();

        updateTimeSliderUI();
        updateStatsUI(sliceData.stats);

        if (state.selectedSite) {
            refreshSiteInfoStats(state.selectedSite);
        }
    } catch (err) {
        if (err?.name === 'AbortError') return;
        console.error('Failed to load historical slice:', err);
        showNotification(`Could not load ${timeEntry.timestamp}: ${err.message}`, 'error');
    }
}

function showNotification(message, type = 'info') {
    const existing = document.querySelector('.notification-toast');
    if (existing) existing.remove();
    
    const toast = document.createElement('div');
    toast.className = `notification-toast notification-${type}`;
    if (type === 'error') toast.setAttribute('role', 'alert');
    else announce(String(message ?? ''));
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = type === 'success' ? 'check_circle' : type === 'error' ? 'error' : 'info';
    const text = document.createElement('span');
    text.textContent = String(message ?? '');
    toast.appendChild(icon);
    toast.appendChild(text);
    document.body.appendChild(toast);
    
    setTimeout(() => toast.classList.add('show'), 10);
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

function stopUnifiedPlayback() {
    if (state.playInterval) {
        clearInterval(state.playInterval);
        state.playInterval = null;
    }
    state.isPlaying = false;

    const playBtn = document.getElementById('time-play');
    const icon = playBtn?.querySelector('.icon');
    playBtn?.classList.remove('playing');
    if (icon) {
        icon.textContent = 'play_arrow';
    }
    playBtn?.setAttribute('aria-label', 'Play the days');
}

function setupUnifiedTimelineControls() {
    const slider = document.getElementById('time-slider');
    const prevBtn = document.getElementById('time-prev');
    const nextBtn = document.getElementById('time-next');
    const playBtn = document.getElementById('time-play');

    const debouncedLoad = debounce((val) => loadUnifiedTimeSlice(val), 100);

    slider?.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        debouncedLoad(val);
    });

    prevBtn?.addEventListener('click', () => {
        if (unifiedTimeline.currentIndex > 0) {
            loadUnifiedTimeSlice(unifiedTimeline.currentIndex - 1);
        }
    });

    nextBtn?.addEventListener('click', () => {
        if (unifiedTimeline.currentIndex < unifiedTimeline.totalCount - 1) {
            loadUnifiedTimeSlice(unifiedTimeline.currentIndex + 1);
        }
    });

    playBtn?.addEventListener('click', () => {
        if (unifiedTimeline.totalCount <= 1) {
            showNotification('Playback requires at least two timestamps.', 'info');
            return;
        }

        state.isPlaying = !state.isPlaying;
        const icon = playBtn.querySelector('.icon');
        playBtn.setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play the days');
        
        if (state.isPlaying) {
            playBtn.classList.add('playing');
            if (icon) icon.textContent = 'pause';
            const interval = CONFIG.PLAY_INTERVAL_MS / Math.max(0.25, state.playSpeed);
            state.playInterval = setInterval(() => {
                if (state.isLoadingSlice) return;
                if (unifiedTimeline.currentIndex < unifiedTimeline.totalCount - 1) {
                    loadUnifiedTimeSliceInternal(unifiedTimeline.currentIndex + 1, { skipIfLoading: true });
                } else {
                    loadUnifiedTimeSliceInternal(0, { skipIfLoading: true });
                }
            }, interval);
        } else {
            playBtn.classList.remove('playing');
            if (icon) icon.textContent = 'play_arrow';
            clearInterval(state.playInterval);
            state.playInterval = null;
            updateMapData();
        }
    });

    updateUnifiedTimeline();
    loadUnifiedTimeSlice(Math.min(unifiedTimeline.currentIndex, Math.max(0, unifiedTimeline.totalCount - 1)));
}

// --- Time Navigation ---

/** Sector shapes are only built for the cells in view: the network has tens of thousands. */
function updateVisibleSectors() {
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

function updateSelection() {
    state.map?.getSource('selection')?.setData({ type: 'FeatureCollection', features: selectionFeatures(state.selectedCellName) });
}

function updateMapData() {
    if (!state.map?.getSource('cells')) return;
    // The heatmap weighs every cell; the dots show one site each.
    state.map.getSource('cells').setData({ type: 'FeatureCollection', features: state.layers.heatmap ? cellFeatures(state.filteredPointFeatures) : [] });
    state.map.getSource('sites').setData({ type: 'FeatureCollection', features: siteFeatures(state.filteredPointFeatures) });
    updateVisibleSectors();
    updateSelection();
}

function updateTimeSliderUI() {
    const data = getDataForIndex(unifiedTimeline.currentIndex);

    const currentLabel = document.getElementById('time-current-label');
    if (currentLabel) {
        if (data.entry) {
            const label = data.entry.timestamp;
            currentLabel.textContent = label || '--';
            document.getElementById('time-slider')?.setAttribute('aria-valuetext', label || '');
        } else {
            currentLabel.textContent = '--';
        }
    }

    const timestampEl = document.getElementById('timestamp');
    if (timestampEl) {
        timestampEl.textContent = data?.entry?.timestamp || '--';
    }
}

function setupTimeControls() {
    // Time controls are now handled by setupUnifiedTimelineControls
    // This function just initializes labels
    const startLabel = document.getElementById('time-start-label');
    const endLabel = document.getElementById('time-end-label');
    
    if (startLabel && state.timeIndex.length > 0) {
        startLabel.textContent = state.timeIndex[0]?.timestamp || '--';
    }
    if (endLabel && state.timeIndex.length > 0) {
        endLabel.textContent = state.timeIndex[state.timeIndex.length - 1]?.timestamp || '--';
    }
}

// --- UI Updates ---
function updateStatsUI(stats) {
    if (state.scope) {
        const s = summarize(cellFacts().filter((c) => state.scope.has(c.key)));
        stats = { cells_observed: s.observed, congested: s.congested, avg_load: s.avgLoad, avg_throughput: s.avgThroughput, avg_cqi: s.avgCqi };
    }
    const totalCells = state.scope ? state.scope.size : Object.keys(state.baseline).length;
    const observedCells = Number(stats?.cells_observed || 0);
    const congestedCells = Number(stats?.congested || 0);
    const graded = Object.entries(state.currentObservations || {}).filter(([name]) => !state.scope || state.scope.has(name)).map(([, obs]) => obs);
    const highLoad = graded.filter((obs) => getCellStatus(obs) === 'high-load').length;
    const health = graded.length ? graded.reduce((sum, obs) => sum + (obs.health_score ?? 100), 0) / graded.length : 0;
    const coveragePct = totalCells > 0 ? Math.round((observedCells / totalCells) * 100) : 0;
    
    document.querySelector('#stat-total .stat-value').textContent = formatLargeNumber(totalCells);
    document.querySelector('#stat-congested .stat-value').textContent = formatLargeNumber(congestedCells);
    document.querySelector('#stat-high-load .stat-value').textContent = formatLargeNumber(highLoad);
    document.querySelector('#stat-healthy .stat-value').textContent = formatLargeNumber(
        observedCells - congestedCells - highLoad
    );
    
    document.getElementById('metric-avg-load').textContent = (stats?.avg_load || 0).toFixed(1) + '%';
    document.getElementById('progress-load').style.width = Math.min(stats?.avg_load || 0, 100) + '%';
    document.getElementById('metric-avg-throughput').textContent = formatThroughput(stats?.avg_throughput);
    document.getElementById('metric-avg-cqi').textContent = (stats?.avg_cqi || 0).toFixed(1);
    document.getElementById('metric-coverage').textContent = `${coveragePct}%`;
    
    const gaugeValue = document.getElementById('gauge-value');
    const gaugeFill = document.getElementById('gauge-fill');
    if (gaugeValue && gaugeFill) {
        const hs = health;
        gaugeValue.textContent = Math.round(hs);
        const length = 157;
        const dash = (hs / 100) * length;
        gaugeFill.style.strokeDasharray = `${dash} ${length}`;
    }
}

// --- Network Impact Summary ---
const _summaryCharts = { actionDist: null, severity: null };

function updateNetworkSummary(features) {
    const totalCells = features.length;
    const congestedCount = features.filter((f) => f.properties.congested).length;
    const sum = (pick) => features.reduce((total, f) => total + (Number(pick(f.properties)) || 0), 0);
    const recommendation = (p) => (state.customDataset.active ? null : api.recommendations.get(p.cell_name));

    const el = (id, txt) => { const e = document.getElementById(id); if (e) e.textContent = txt; };
    el('summary-congestion-rate', `${totalCells ? ((congestedCount / totalCells) * 100).toFixed(1) : '0'}%`);
    el('summary-lost-ue', formatLargeNumber(Math.round(sum((p) => p.traffic_loss_ue))));
    el('summary-lost-gb', formatLargeNumber(Math.round(sum((p) => p.traffic_loss_gb))));
    const toTreat = (p) => (recommendation(p)?.action_id ? recommendation(p) : null);
    el('summary-recoverable', formatLargeNumber(Math.round(sum((p) => toTreat(p)?.recovered_users_month))));
    el('summary-recoverable-gb', formatLargeNumber(Math.round(sum((p) => toTreat(p)?.recovered_gb_month))));
    el('summary-to-treat', formatLargeNumber(features.filter((f) => toTreat(f.properties)).length));

    // Critical and high are the engine's P0 and P1; medium is congested on this day only.
    let critical = 0, high = 0, medium = 0;
    const actionCounts = new Map();
    features.forEach((f) => {
        const rec = recommendation(f.properties);
        if (rec?.priority === 'P0') critical++;
        else if (rec?.priority === 'P1') high++;
        else if (f.properties.congested) medium++;
        if (rec?.action_id) actionCounts.set(rec.action_id, (actionCounts.get(rec.action_id) || 0) + 1);
    });
    const actionRows = [...actionCounts].sort((a, b) => b[1] - a[1]);
    const text = CONFIG.CHART.TEXT;

    // Action Distribution Doughnut
    const distCtx = document.getElementById('chart-action-distribution');
    if (distCtx) {
        if (_summaryCharts.actionDist) _summaryCharts.actionDist.destroy();
        _summaryCharts.actionDist = new Chart(distCtx, {
            type: 'doughnut',
            data: {
                labels: actionRows.map(([id]) => ACTIONS[id].name),
                datasets: [{
                    data: actionRows.map(([, count]) => count),
                    backgroundColor: ['#FF7900', '#4BB4E6', '#50BE87', '#FFB4E6', '#A885D8', '#FFD200', '#000000', '#999999'],
                    borderColor: '#FFFFFF',
                    borderWidth: 1,
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '55%',
                plugins: {
                    legend: { position: 'bottom', align: 'start', labels: { color: text, font: { size: 11 }, boxWidth: 10, padding: 6 } },
                    title: { display: true, text: 'Recommended Actions', color: CONFIG.CHART.TEXT, font: { size: 12 } },
                },
            },
        });
    }

    // Congestion Severity Bar
    const sevCtx = document.getElementById('chart-congestion-severity');
    if (sevCtx) {
        if (_summaryCharts.severity) _summaryCharts.severity.destroy();
        _summaryCharts.severity = new Chart(sevCtx, {
            type: 'bar',
            data: {
                labels: ['Critical', 'High', 'Medium'],
                datasets: [{
                    data: [critical, high, medium],
                    backgroundColor: ['#CD3C14', '#FF7900', '#FFCC00'],
                    borderWidth: 0,
                }],
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: 'Cells by Priority', color: CONFIG.CHART.TEXT, font: { size: 12 } },
                },
                scales: {
                    x: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                    y: { grid: { display: false }, ticks: { color: CONFIG.CHART.TEXT, font: { size: 11 } } },
                },
            },
        });
    }
}

function updateAlertsUI(features) {
    const alertsList = document.getElementById('alerts-list');
    if (!alertsList) return;
    const congested = features.filter(f => f.properties.congested);
    
    const badge = document.getElementById('alert-count');
    if (badge) badge.textContent = String(congested.length);

    congested.sort((a, b) => b.properties.traffic_loss_ue - a.properties.traffic_loss_ue);
    
    if (congested.length === 0) {
        alertsList.innerHTML = '<div class="alert-placeholder">No active alert on this day for the cells shown.</div>';
        return;
    }

    alertsList.innerHTML = '';
    const fragment = document.createDocumentFragment();
    congested.slice(0, CONFIG.MAX_ALERTS_RENDER).forEach((feature) => {
        const alertItem = document.createElement('button');
        alertItem.type = 'button';
        alertItem.className = 'alert-item';
        alertItem.dataset.cellId = String(feature.properties.id ?? '');
        alertItem.dataset.cellName = String(feature.properties.cell_name ?? '');

        const icon = document.createElement('span');
        icon.className = 'icon';
        icon.textContent = 'error';

        const content = document.createElement('div');
        content.className = 'alert-item-content';

        const title = document.createElement('div');
        title.className = 'alert-item-title';
        title.textContent = feature.properties.cell_name;

        const desc = document.createElement('div');
        desc.className = 'alert-item-desc';
        desc.textContent = `Load: ${formatNumber(feature.properties.load)}% • ${formatNumber(feature.properties.traffic_loss_ue)} users lost / month`;

        content.appendChild(title);
        content.appendChild(desc);
        alertItem.appendChild(icon);
        alertItem.appendChild(content);
        fragment.appendChild(alertItem);
    });
    alertsList.appendChild(fragment);

    // Make alerts clickable to navigate to the cell
    alertsList.querySelectorAll('.alert-item').forEach(item => {
        const cellName = item.dataset.cellName;
        if (cellName) {
            item.addEventListener('click', () => selectCell(cellName, true));
        }
    });
}




function upsertAnalyticsChart(chartKey, ctx, config) {
    const existing = state.charts[chartKey];
    if (existing) {
        existing.config.type = config.type;
        existing.data = config.data;
        existing.options = config.options;
        existing.update('none');
        return;
    }
    state.charts[chartKey] = new Chart(ctx, config);
}

const ISSUE_COLORS = Object.freeze({
    'Normal': '#228722',
    'Load Warning': '#FF7900',
    'Threshold Warning': '#FF7900',
    'Congestion Confirmed': '#CD3C14',
    'Weak Radio Quality': '#7A4FB5',
});

function updateAnalyticsCharts(features) {
    const issueCtx = document.getElementById('chart-issues');
    const sevCtx = document.getElementById('chart-severity');
    const bandCtx = document.getElementById('chart-bands');
    const loadCtx = document.getElementById('chart-load');
    if (!issueCtx || !sevCtx || !bandCtx || !loadCtx) return;

    const observed = features.filter((f) => f.properties.load !== null);
    const mean = (key) => observed.length ? observed.reduce((sum, f) => sum + (Number(f.properties[key]) || 0), 0) / observed.length : 0;
    const summary = document.getElementById('analytics-summary');
    if (summary) {
        summary.innerHTML = [
            ['Cells shown (after filters)', features.length.toLocaleString('en')],
            ['Congested', features.filter((f) => f.properties.congested).length.toLocaleString('en')],
            ['Average load', `${mean('load').toFixed(1)}%`],
            ['Average throughput', formatThroughput(mean('throughput'))],
        ].map(([label, value]) => `<div class="analytics-summary-row"><span>${label}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
    }

    // Issue distribution
    const issueCounts = {};
    features.forEach(f => {
        const type = f.properties.issue_type || 'Normal';
        issueCounts[type] = (issueCounts[type] || 0) + 1;
    });

    upsertAnalyticsChart('issues', issueCtx, {
        type: 'doughnut',
        data: {
            labels: Object.keys(issueCounts),
            datasets: [{
                data: Object.values(issueCounts),
                backgroundColor: Object.keys(issueCounts).map((type) => ISSUE_COLORS[type] || CONFIG.COLORS.NO_DATA),
                borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom', labels: { color: CONFIG.CHART.TEXT, boxWidth: 12 } }
            }
        }
    });

    // Severity distribution
    const severityBuckets = { 'Low (0-30)': 0, 'Medium (30-70)': 0, 'High (70-100)': 0 };
    features.forEach(f => {
        const s = f.properties.severity || 0;
        if (s < 30) severityBuckets['Low (0-30)']++;
        else if (s < 70) severityBuckets['Medium (30-70)']++;
        else severityBuckets['High (70-100)']++;
    });

    upsertAnalyticsChart('severity', sevCtx, {
        type: 'bar',
        data: {
            labels: Object.keys(severityBuckets),
            datasets: [{
                label: 'Cells',
                data: Object.values(severityBuckets),
                backgroundColor: ['#228722', '#FF7900', '#CD3C14']
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                x: { grid: { display: false }, ticks: { color: CONFIG.CHART.TEXT } }
            },
            plugins: { legend: { display: false } }
        }
    });

    // Band distribution
    const bandCounts = {};
    features.forEach(f => {
        const b = f.properties.band;
        bandCounts[b] = (bandCounts[b] || 0) + 1;
    });

    upsertAnalyticsChart('bands', bandCtx, {
        type: 'bar',
        data: {
            labels: Object.keys(bandCounts),
            datasets: [{
                label: 'Cells',
                data: Object.values(bandCounts),
                backgroundColor: CONFIG.CHART.SERIES
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                x: { grid: { display: false }, ticks: { color: CONFIG.CHART.TEXT } }
            },
            plugins: { legend: { display: false } }
        }
    });

    // Load distribution
    const loadBuckets = { '0-30%': 0, '30-50%': 0, '50-70%': 0, '70-85%': 0, '85-100%': 0 };
    features.forEach(f => {
        const l = f.properties.load || 0;
        if (l < 30) loadBuckets['0-30%']++;
        else if (l < 50) loadBuckets['30-50%']++;
        else if (l < 70) loadBuckets['50-70%']++;
        else if (l < 85) loadBuckets['70-85%']++;
        else loadBuckets['85-100%']++;
    });

    upsertAnalyticsChart('load', loadCtx, {
        type: 'bar',
        data: {
            labels: Object.keys(loadBuckets),
            datasets: [{
                label: 'Cells',
                data: Object.values(loadBuckets),
                backgroundColor: [
                    '#228722', '#9BD770', '#FFCC00', '#FF7900', '#CD3C14'
                ]
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                x: { grid: { display: false }, ticks: { color: CONFIG.CHART.TEXT } }
            },
            plugins: { legend: { display: false } }
        }
    });
}

function toggleModal(id, show) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.toggle('hidden', !show);
    if (show) dialogOpened(modal);
    else dialogClosed(modal);
    if (id === 'analytics-modal') {
        state.analyticsModalOpen = !!show;
        if (state.analyticsModalOpen) {
            updateAnalyticsCharts(state.filteredPointFeatures);
        }
    }
}


function setViewMode(mode) {
    if (!state.map) return;
    state.workbench?.set3d(mode === '3d');
    setViewButtons(mode);
}

function setViewButtons(mode) {
    document.querySelectorAll('.toggle-btn[data-view]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.view === mode);
        btn.setAttribute('aria-pressed', String(btn.dataset.view === mode));
    });
}

function resetView() {
    if (!state.map) return;
    const bounds = new maplibregl.LngLatBounds();
    const features = state.filteredPointFeatures.length ? state.filteredPointFeatures : state.pointFeatures;
    features.forEach(f => bounds.extend(f.geometry.coordinates));
    if (features.length > 0) {
        state.map.fitBounds(bounds, { padding: MAP_PADDING, maxZoom: 13 });
    } else {
        state.map.fitBounds(TUNISIA_BOUNDS, { padding: MAP_PADDING });
    }
}

// --- Bridge to the map functions (workbench.ts) ---
let factsCache = { observations: null, points: null, facts: [], byName: new Map() };

/** One plain record per cell for the day shown. */
function cellFacts() {
    if (factsCache.observations === state.currentObservations && factsCache.points === state.pointFeatures) return factsCache.facts;
    const facts = state.pointFeatures.map(({ properties: p, geometry }) => ({
        key: p.cell_name,
        site: p.site_name,
        siteName: p.enodeb_name || p.site_name,
        place: p.place,
        band: p.band,
        technology: state.baseline[p.cell_name]?.technology || p.duplex,
        lon: geometry.coordinates[0],
        lat: geometry.coordinates[1],
        load: p.load,
        throughput: p.throughput,
        users: p.active_users,
        cqi: p.cqi,
        congested: Boolean(p.congested),
        status: p.status,
        health: p.health_score,
        daysCongested: p.days_congested,
        daysObserved: p.days_observed,
        lostUe: state.baseline[p.cell_name]?.lost_users_month || 0,
        lostGb: state.baseline[p.cell_name]?.lost_gb_month || 0,
        rec: state.customDataset.active ? null : api.recommendations.get(p.cell_name) || null,
    }));
    factsCache = { observations: state.currentObservations, points: state.pointFeatures, facts, byName: new Map(facts.map((c) => [c.key, c])) };
    return facts;
}

function syncFilterInputs() {
    const { status, bands, issueTypes } = state.filters;
    const check = (selector, values, key) => document.querySelectorAll(selector).forEach((cb) => { cb.checked = values[cb.dataset[key]] !== false; });
    check('input[data-filter]', status, 'filter');
    check('#frequency-filters input', bands, 'band');
    check('#issue-type-filters input', issueTypes, 'issue');
    [['load', 'loadRange'], ['severity', 'severityRange']].forEach(([name, key]) => {
        const range = state.filters[key];
        ['min', 'max'].forEach((end, i) => {
            const input = document.getElementById(`${name}-${end}`);
            if (!input) return;
            input.value = String(range[i]);
        });
        document.getElementById(`${name}-max`)?.dispatchEvent(new Event('input'));
    });
}

function workbenchHost() {
    return {
        runtime,
        api,
        map: state.map,
        cells: cellFacts,
        filteredCells: () => {
            cellFacts();
            return state.filteredPointFeatures.map((f) => factsCache.byName.get(f.properties.cell_name)).filter(Boolean);
        },
        setScope: (keys) => {
            state.scope = keys;
            updateStatsUI(state.currentStats);
            updateScopedFigures();
        },
        selectCell,
        showSite: (site) => {
            showSiteInfoPanel(site);
            const at = state.siteHierarchy[site];
            if (at) state.map.flyTo({ center: [at.longitude, at.latitude], zoom: Math.max(state.map.getZoom(), 14) });
        },
        selectedCell: () => state.selectedCellName,
        day: () => state.timeIndex[state.currentTimeIndex]?.filename || String(state.timeIndex[state.currentTimeIndex]?.timestamp || '').replace(/[^0-9-]+/g, '-'),
        dayLabel: () => state.timeIndex[state.currentTimeIndex]?.timestamp || '',
        imported: () => state.customDataset.active,
        sites: () => Object.values(state.siteHierarchy).map((s) => ({ id: s.name, name: s.enodeb_name || s.name, place: s.place || '', lon: s.longitude, lat: s.latitude })),
        view: () => {
            const { heatmap, ...layers } = state.layers;
            return {
                basemap: state.basemap,
                view3d: Boolean(state.workbench?.is3d()),
                viz: heatmap ? 'heatmap' : 'sectors',
                layers,
                filters: deepClone(state.filters),
                day: state.timeIndex[state.currentTimeIndex]?.filename || '',
            };
        },
        applyView: async (view) => {
            const day = state.timeIndex.findIndex((entry) => entry.filename && entry.filename === view.day);
            if (day >= 0 && day !== state.currentTimeIndex) await loadUnifiedTimeSlice(day);
            else if (view.day && day < 0) showNotification('The day of this view is not in the data. The current day is kept.', 'info');
            const known = view.filters || {};
            Object.keys(state.filters).forEach((key) => {
                const value = known[key];
                if (value === undefined) return;
                state.filters[key] = typeof value === 'object' && !Array.isArray(value) ? { ...state.filters[key], ...value } : value;
            });
            syncFilterInputs();
            Object.keys(state.layers).forEach((key) => {
                if (key in (view.layers || {})) state.layers[key] = Boolean(view.layers[key]);
                const input = document.getElementById(`layer-${key}`);
                if (input) input.checked = state.layers[key];
            });
            setVisualizationMode(view.viz);
            setViewButtons(view.view3d ? '3d' : '2d');
            applyFilters();
            if (view.basemap !== state.basemap) switchBasemap(view.basemap);
        },
        openDialog: (id) => toggleModal(id, true),
        closeDialog: (id) => toggleModal(id, false),
        notify: showNotification,
    };
}

// --- Map ---
const TUNISIA_BOUNDS = [[7.4, 30.1], [11.7, 37.6]];
// Room for the map controls above the network.
const MAP_PADDING = { top: 100, right: 20, bottom: 20, left: 20 };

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

function initMap() {
    maplibregl.setWorkerUrl(workerUrl);
    const map = new maplibregl.Map({
        container: 'map',
        style: basemapStyle('streets'),
        bounds: TUNISIA_BOUNDS,
        fitBoundsOptions: { padding: MAP_PADDING },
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
        addNetworkLayers(map, CONFIG.COLORS.CONGESTED);
        applyLayerVisibility();
        updateMapData();
        state.workbench?.install();
    });
    map.on('moveend', updateVisibleSectors);
    map.on('idle', () => setLoading(false));
    // A basemap that does not answer must not hide the network.
    setTimeout(() => setLoading(false), 8000);
    new ResizeObserver(() => map.resize()).observe(document.getElementById('map'));
    setupMapInteractions(map);
}

function applyLayerVisibility() {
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

function setVisualizationMode(mode) {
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
async function switchBasemap(key) {
    // Another base map can be chosen while the check runs: the last choice wins.
    const request = ++basemapRequest;
    if (key === 'satellite') {
        const wanted = document.getElementById('basemap-select');
        try {
            await verifySatellitePreflight(runtime.satelliteUrl);
        } catch {
            if (request !== basemapRequest) return;
            if (wanted) wanted.value = state.basemap;
            showNotification('Satellite imagery is not available on this server.', 'warning');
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
    state.map?.setStyle(basemapStyle(key), { diff: false });
}

const SHORTCUTS_STORAGE_KEY = 'netvision-single-key-shortcuts';

// Storage can be blocked; the default then applies.
function readPreference(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}
function writePreference(key, value) {
    try { localStorage.setItem(key, value); } catch { /* kept for this page only */ }
}

// --- Event Handlers ---
function setupEventHandlers() {
    document.querySelectorAll('.toggle-btn[data-viz]').forEach(btn => {
        btn.addEventListener('click', () => setVisualizationMode(btn.dataset.viz));
    });

    document.querySelectorAll('.toggle-btn[data-view]').forEach(btn => {
        btn.addEventListener('click', () => setViewMode(btn.dataset.view));
    });
    
    document.getElementById('basemap-select')?.addEventListener('change', (e) => {
        const selectedKey = e.target instanceof HTMLSelectElement ? e.target.value : '';
        switchBasemap(selectedKey);
    });
    
    ['left', 'right'].forEach((side) => {
        const sidebar = document.getElementById(`sidebar-${side}`);
        const button = document.getElementById(`toggle-${side}`);
        if (!sidebar || !button) return;
        button.addEventListener('click', () => sidebar.classList.toggle('collapsed'));
        // A shortcut or a selection on the map can open the panel too.
        new MutationObserver(() => button.setAttribute('aria-expanded', String(!sidebar.classList.contains('collapsed'))))
            .observe(sidebar, { attributeFilter: ['class'] });
    });

    const legendToggle = document.getElementById('legend-toggle');
    const legendContent = document.getElementById('legend-content');
    if (legendToggle && legendContent) {
        legendToggle.addEventListener('click', () => {
            legendToggle.setAttribute('aria-expanded', String(!legendContent.classList.toggle('collapsed')));
            const icon = legendToggle.querySelector('.icon');
            if (icon) {
                icon.textContent = legendContent.classList.contains('collapsed') ? 'expand_more' : 'expand_less';
            }
        });
        // On a phone the open legend covers half of the map.
        if (window.matchMedia('(max-width: 640px)').matches) legendToggle.click();
    }

    document.getElementById('cell-info-close')?.addEventListener('click', () => {
        hideSiteInfoPanel();
        state.map?.getCanvas().focus();
    });

    document.getElementById('filter-low-cqi')?.addEventListener('change', (e) => {
        state.filters.showLowCQIOnly = e.target.checked;
        applyFilters();
    });

    document.querySelectorAll('input[data-filter]').forEach(cb => {
        cb.addEventListener('change', () => {
            const key = cb.dataset.filter;
            state.filters.status[key] = cb.checked;
            applyFilters();
        });
    });

    document.getElementById('frequency-filters')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement && e.target.dataset.band) {
            const band = e.target.dataset.band;
            state.filters.bands[band] = e.target.checked;
            applyFilters();
        }
    });

    document.getElementById('issue-type-filters')?.addEventListener('change', (e) => {
        if (e.target instanceof HTMLInputElement && e.target.dataset.issue) {
            const issue = e.target.dataset.issue;
            state.filters.issueTypes[issue] = e.target.checked;
            applyFilters();
        }
    });

    document.getElementById('btn-apply-filters')?.addEventListener('click', applyFilters);
    document.getElementById('btn-reset-filters')?.addEventListener('click', resetFiltersUI);

    // Export buttons
    document.getElementById('export-json')?.addEventListener('click', () => exportJSON(false));
    document.getElementById('export-csv')?.addEventListener('click', () => exportCSV(false));
    document.getElementById('export-report')?.addEventListener('click', simpleReport);
    document.getElementById('export-congested')?.addEventListener('click', () => exportCSV(true));


    document.getElementById('btn-analytics')?.addEventListener('click', () => toggleModal('analytics-modal', true));
    document.getElementById('analytics-close')?.addEventListener('click', () => toggleModal('analytics-modal', false));

    document.getElementById('btn-export')?.addEventListener('click', () => toggleModal('export-modal', true));
    document.getElementById('export-close')?.addEventListener('click', () => toggleModal('export-modal', false));

    const actionSelect = document.getElementById('action-select');
    actionSelect?.addEventListener('change', () => {
        buildActionParamsUI(actionSelect.value);
        syncActionRunButtonState(state.selectedCellName);
    });
    document.getElementById('action-run')?.addEventListener('click', () => runSimulation(state.selectedCellName, actionSelect?.value));
    document.getElementById('site-planning-run')?.addEventListener('click', () => runSitePlanningSimulation(state.selectedCellName));
    renderActionPanel(state.selectedCellName);

    [['layer-sectors', 'sectors'], ['layer-sites', 'sites'], ['layer-labels', 'labels'], ['layer-rings', 'rings']].forEach(([id, key]) => {
        document.getElementById(id)?.addEventListener('change', (e) => {
            state.layers[key] = e.target.checked;
            applyLayerVisibility();
            updateVisibleSectors();
        });
    });
    setupRange('load', 'loadRange', (min, max) => `${min}% - ${max}%`);
    setupRange('severity', 'severityRange', (min, max) => `${min} - ${max}`);
    document.getElementById('btn-map-fullscreen')?.addEventListener('click', toggleMapFullscreen);
    document.getElementById('btn-fullscreen-app')?.addEventListener('click', () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen?.();
    });
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) toggleModal(overlay.id, false);
        });
    });

    // Keyboard shortcuts. Single keys can be turned off: speech input types them by accident.
    const shortcuts = document.getElementById('single-key-shortcuts');
    shortcuts.checked = readPreference(SHORTCUTS_STORAGE_KEY) !== 'off';
    shortcuts.addEventListener('change', () => writePreference(SHORTCUTS_STORAGE_KEY, shortcuts.checked ? 'on' : 'off'));
    document.addEventListener('keydown', (e) => {
        const tag = (e.target instanceof HTMLElement) ? e.target.tagName.toLowerCase() : '';
        const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
        if (e.key === 'Escape') closeTopModal();
        trapFocus(e);
        if (document.querySelector('.modal-overlay:not(.hidden)')) return;
        // Browser shortcuts such as Ctrl+R and Ctrl+F keep working.
        if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;
        if (/^[a-z0-9]$/i.test(e.key) && !shortcuts.checked) return;
        const inMap = e.target instanceof HTMLElement && Boolean(e.target.closest('#map, #map-menu'));
        switch (e.key.toLowerCase()) {
            case 'enter': if (state.workbench?.toolActive() && tag !== 'button') { e.preventDefault(); state.workbench.finishTool(); } break;
            case ' ': if (tag !== 'button' && tag !== 'summary') { e.preventDefault(); document.getElementById('time-play')?.click(); } break;
            // On the map itself the arrows move the map.
            case 'arrowleft': if (!inMap) { e.preventDefault(); document.getElementById('time-prev')?.click(); } break;
            case 'arrowright': if (!inMap) { e.preventDefault(); document.getElementById('time-next')?.click(); } break;
            case 'f': e.preventDefault(); openPanel('search-panel'); document.getElementById('cell-search')?.focus(); break;
            case 'r': e.preventDefault(); resetView(); break;
            case '2': e.preventDefault(); setViewMode('2d'); break;
            case '3': e.preventDefault(); setViewMode('3d'); break;
            case 'a': e.preventDefault(); toggleModal('analytics-modal', true); break;
            case 'd': e.preventDefault(); toggleModal('explore-modal', true); renderExploreCharts(); break;
            case 'e': e.preventDefault(); toggleModal('export-modal', true); break;
            case 'i': e.preventDefault(); openImportModal(); break;
            case 'm': e.preventDefault(); toggleMapFullscreen(); break;
        }
    });

    // Data Exploration Modal
    setupExploreModal();
    setupImportModal();
    
    // Unified Timeline Controls
    setupUnifiedTimelineControls();
}

function setupRange(name, filterKey, format) {
    const low = document.getElementById(`${name}-min`);
    const high = document.getElementById(`${name}-max`);
    if (!low || !high) return;
    const apply = debounce(applyFilters, 150);
    const update = () => {
        const range = [Number(low.value), Number(high.value)].sort((a, b) => a - b);
        state.filters[filterKey] = range;
        const label = document.getElementById(`${name}-range-display`);
        if (label) label.textContent = format(...range);
        apply();
    };
    low.addEventListener('input', update);
    high.addEventListener('input', update);
}

function toggleMapFullscreen() {
    const full = document.body.classList.toggle('map-fullscreen');
    document.getElementById('btn-map-fullscreen')?.setAttribute('aria-pressed', String(full));
}

function closeTopModal() {
    const open = document.querySelector('.modal-overlay:not(.hidden)');
    if (open) toggleModal(open.id, false);
    else if (state.workbench?.escape()) return;
    else if (document.body.classList.contains('map-fullscreen')) toggleMapFullscreen();
}

function showStartupError(err) {
    const text = document.querySelector('#loading-overlay .loading-text');
    if (text) text.textContent = 'The network data could not be loaded.';
    setLoading(true, err?.message || 'Unknown error');
    const alerts = document.querySelector('#alerts-list .alert-placeholder');
    if (alerts) alerts.textContent = 'No data.';
    document.getElementById('loading-overlay')?.classList.add('failed');
}

function setLoading(isLoading, progress = '') {
    const overlay = document.getElementById('loading-overlay');
    if (!overlay) return;
    overlay.classList.toggle('hidden', !isLoading);
    const p = document.getElementById('loading-progress');
    if (p && progress) p.textContent = progress;
}

// --- Main Initialization ---
async function init() {
    if (hasInitialized) return;
    hasInitialized = true;
    installIcons(document.body);
    installAccordion(document.getElementById('sidebar-right'));
    // Works before the data does, so that a failed load can be tried again.
    document.getElementById('btn-refresh')?.addEventListener('click', () => window.location.reload());
    try {
        setLoading(true, 'Loading cells...');
        
        const { baseline, timeIndex, bands } = await api.loadNetwork();
        if (!timeIndex.length) throw new Error('The network dataset has no measured day');
        state.baseline = baseline;
        state.timeIndex = timeIndex;
        state.globalStats = { total_timestamps: timeIndex.length, total_cells: Object.keys(baseline).length, frequency_bands: bands };
        const badge = document.getElementById('data-badge');
        if (badge) badge.hidden = !api.synthetic;

        await buildSiteHierarchy();

        populateFrequencyFilters(state.globalStats?.frequency_bands || []);
        const { pointFeatures, sectorFeatures } = buildFeaturesForTime();
        state.pointFeatures = pointFeatures;
        state.sectorFeatures = sectorFeatures;
        state.features = pointFeatures;
        state.filteredPointFeatures = pointFeatures;
        state.filteredSectorFeatures = sectorFeatures;
        
        // Initialize timeline from available historical data.
        unifiedTimeline.totalCount = state.timeIndex.length;
        unifiedTimeline.currentIndex = state.timeIndex.length - 1;
        
        setLoading(true, 'Loading initial time slice...');
        
        // Load first slice using unified system
        await loadUnifiedTimeSlice(unifiedTimeline.currentIndex);
        populateIssueFilters(collectIssueTypesFromCurrent());
        
        setLoading(true, 'Initializing map...');
        
        initMap();
        state.workbench = createWorkbench(workbenchHost());

        setupTimeControls();
        setupEventHandlers();
        renderActionPanel(state.selectedCellName);
        
    } catch (err) {
        console.error('Initialization failed:', err);
        showStartupError(err);
    }
}

/** Starts the console once its markup is on the page. */
export function startConsole() {
    return init();
}
