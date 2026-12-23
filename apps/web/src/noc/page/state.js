// What every part of the page shares: settings, the data shown and the server.
import { getRuntimeConfig } from '../../config';
import { ConsoleData, CQI_WEAK, TA_STEP_M } from '../consoleData';

export const runtime = getRuntimeConfig();

export const api = new ConsoleData(runtime.apiUrl);

export const CONFIG = {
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

export const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export const state = {
    baseline: {},
    timeIndex: [],
    currentTimeIndex: 0,
    currentObservations: {},
    currentStats: null,
    siteHierarchy: {},
    selectedSite: null,
    selectedCellName: null,
    currentRecommendations: [],

    pointFeatures: [],
    sectorFeatures: [],
    filteredPointFeatures: [],
    filteredSectorFeatures: [],
    /** Cells left out of the map only because the day shown has no measurement for them. */
    unmeasuredFeatures: [],
    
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
    charts: {},
    cellGeometryMeta: {},
    /** Map functions added around the network: areas, layers, tools, history. */
    workbench: null,
    basemap: 'streets',
    /** Cell names of the area or selection shown on the left; null is everything. */
    scope: null,
};
