// Starts the page: loading screen, data, map, then buttons and keys.
import { buildSiteHierarchy } from '../cellModel';
import { installIcons } from '../icons';
import { ImportApi } from '../importApi';
import { ImportPage } from '../importPage';
import { NetworkMenu } from '../networkMenu';
import { closePopovers, installAccordion, trapFocus } from '../panels';
import { count, language, longDate, percent, setLanguage, t, translatePage } from '../text';
import { createWorkbench } from '../workbench';
import { hideSiteInfoPanel, selectCell, showSection, showSiteInfoPanel } from './cellCard';
import { renderExploreCharts, setupExploreModal } from './charts';
import { closeTopModal, readPreference, showNotification, toggleModal, writePreference } from './dialogs';
import { exportCSV, exportJSON, simpleReport } from './exports';
import { buildFeaturesForTime, cellFacts, factsCache } from './features';
import { updateStatsUI } from './figures';
import { applyFilters, collectIssueTypes, populateFrequencyFilters, populateIssueFilters, resetFiltersUI, setupRange, syncFilterInputs, updateScopedFigures } from './filters';
import { applyLayerVisibility, initMap, resetView, setViewButtons, setViewMode, setVisualizationMode, switchBasemap, toggleMapFullscreen, updateVisibleSectors } from './map';
import { buildActionParamsUI, clearActionResult, renderActionPanel, runSimulation, runSitePlanningSimulation } from './simulator';
import { api, state } from './state';
import { loadUnifiedTimeSlice, setupUnifiedTimelineControls, unifiedTimeline } from './timeline';

let hasInitialized = false;

function workbenchHost() {
    return {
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
        sites: () => Object.values(state.siteHierarchy).map((s) => ({ id: s.name, name: s.site_label || s.name, place: s.place || '', lon: s.longitude, lat: s.latitude })),
        view: () => {
            const { heatmap, ...layers } = state.layers;
            return {
                basemap: state.basemap,
                view3d: Boolean(state.workbench?.is3d()),
                viz: heatmap ? 'heatmap' : 'sectors',
                layers,
                filters: structuredClone(state.filters),
                day: state.timeIndex[state.currentTimeIndex]?.filename || '',
            };
        },
        applyView: async (view) => {
            const day = state.timeIndex.findIndex((entry) => entry.filename && entry.filename === view.day);
            if (day >= 0 && day !== state.currentTimeIndex) await loadUnifiedTimeSlice(day);
            else if (view.day && day < 0) showNotification(t('The day of this view is not in the data. The current day is kept.'), 'info');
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

const SHORTCUTS_STORAGE_KEY = 'netvision-single-key-shortcuts';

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
    
    document.getElementById('legend-toggle')?.addEventListener('click', (e) => {
        const button = e.currentTarget;
        const content = document.getElementById('legend-content');
        content.hidden = !content.hidden;
        button.setAttribute('aria-expanded', String(!content.hidden));
        button.querySelector('.icon').textContent = content.hidden ? 'expand_less' : 'expand_more';
    });

    document.getElementById('cell-select')?.addEventListener('change', (e) => selectCell(e.target.value, false));
    document.getElementById('cell-actions')?.addEventListener('click', () => {
        showSection('recommendation-panel').querySelector('.panel-fold').focus({ preventScroll: true });
    });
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

    const actionSelect = document.getElementById('action-select');
    actionSelect?.addEventListener('change', () => {
        buildActionParamsUI(actionSelect.value);
        clearActionResult(state.selectedCellName);
        state.workbench?.clearSimulation();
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
    setupRange('load', 'loadRange', (min, max) => `${percent(min)} - ${percent(max)}`);
    setupRange('severity', 'severityRange', (min, max) => `${min} - ${max}`);
    document.getElementById('btn-map-fullscreen')?.addEventListener('click', toggleMapFullscreen);
    // Data Exploration Modal
    setupExploreModal();
    
    // Unified Timeline Controls
    setupUnifiedTimelineControls();
}

function setupKeyboard() {
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) toggleModal(overlay.id, false);
        });
    });
    // Single keys can be turned off: speech input types them by accident.
    const shortcuts = document.getElementById('single-key-shortcuts');
    shortcuts.checked = readPreference(SHORTCUTS_STORAGE_KEY) !== 'off';
    shortcuts.addEventListener('change', () => writePreference(SHORTCUTS_STORAGE_KEY, shortcuts.checked ? 'on' : 'off'));
    document.addEventListener('keydown', (e) => {
        const tag = (e.target instanceof HTMLElement) ? e.target.tagName.toLowerCase() : '';
        const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
        const closed = e.key === 'Escape' && closeTopModal();
        trapFocus(e);
        // The map keys need the map: not while a dialog, the import page or the loading screen covers it.
        if (importPage?.isOpen || document.querySelector('.modal-overlay:not(.hidden), .loading-overlay:not(.hidden)')) return;
        if (e.key === 'Escape' && !closed && tag !== 'input') state.workbench?.leaveArea();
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
            case 'f': e.preventDefault(); showSection('search-panel'); document.getElementById('cell-search')?.focus(); break;
            case 'r': e.preventDefault(); resetView(); break;
            case '2': e.preventDefault(); setViewMode('2d'); break;
            case '3': e.preventDefault(); setViewMode('3d'); break;
            case 'a': e.preventDefault(); toggleModal('analytics-modal', true); break;
            case 'd': e.preventDefault(); toggleModal('explore-modal', true); renderExploreCharts(); break;
            case 'e': e.preventDefault(); toggleModal('export-modal', true); break;
            case 'i': e.preventDefault(); importPage.open(); break;
            case 'm': e.preventDefault(); toggleMapFullscreen(); break;
        }
    });
}

function showStartupError(err) {
    document.getElementById('loading-overlay').classList.add('failed');
    document.getElementById('loading-overlay').setAttribute('role', 'alert');
    document.getElementById('loading-failed').hidden = false;
    document.getElementById('loading-progress').textContent = err?.message || t('Unknown error');
}

/** Ticks one line of the loading screen. */
function loadingDone(step, share, text = '') {
    const line = document.querySelector(`#loading-steps [data-step="${step}"]`);
    line?.classList.add('done');
    if (line && text) line.textContent = text;
    document.getElementById('loading-fill').style.width = `${share}%`;
}

export function hideLoading() {
    loadingDone('map', 100);
    document.getElementById('loading-overlay').classList.add('hidden');
}

let importPage = null;

/** What works without any network: language, networks, import and the shortcuts list. */
function startPage() {
    const root = document.querySelector('.noc');
    translatePage(root);
    installIcons(document.body);
    installAccordion(document.getElementById('sidebar-left'));
    installAccordion(document.getElementById('sidebar-right'));
    document.querySelectorAll('[data-lang]').forEach((button) => {
        button.setAttribute('aria-pressed', String(button.dataset.lang === language));
        button.addEventListener('click', () => setLanguage(button.dataset.lang));
    });
    const service = new ImportApi();
    new NetworkMenu(service, (message) => showNotification(message, 'error'));
    importPage = new ImportPage(service, () => {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        window.location.reload();
    });
    document.getElementById('btn-import').addEventListener('click', () => importPage.open());
    document.getElementById('btn-loading-import').addEventListener('click', () => importPage.open());
    document.getElementById('btn-refresh').addEventListener('click', () => window.location.reload());
    ['shortcuts', 'export'].forEach((name) => {
        document.getElementById(`btn-${name}`).addEventListener('click', () => {
            closePopovers();
            toggleModal(`${name}-modal`, true);
        });
        document.getElementById(`${name}-close`).addEventListener('click', () => toggleModal(`${name}-modal`, false));
    });
    setupKeyboard();
}

async function init() {
    if (hasInitialized) return;
    hasInitialized = true;
    startPage();
    try {
        const { baseline, timeIndex, bands } = await api.loadNetwork(() => { document.getElementById('loading-first').hidden = false; });
        loadingDone('first', 20);
        if (!timeIndex.length) throw new Error(t('This network has no measured day.'));
        loadingDone('cells', 45, `${t('Sites and cells')}: ${count(Object.keys(baseline).length)}`);
        state.baseline = baseline;
        state.timeIndex = timeIndex;
        state.siteHierarchy = buildSiteHierarchy(state.baseline);
        populateFrequencyFilters(bands);
        const { pointFeatures, sectorFeatures } = buildFeaturesForTime();
        state.pointFeatures = pointFeatures;
        state.sectorFeatures = sectorFeatures;
        state.filteredPointFeatures = pointFeatures;
        state.filteredSectorFeatures = sectorFeatures;

        // The page opens on the last day.
        unifiedTimeline.totalCount = state.timeIndex.length;
        unifiedTimeline.currentIndex = state.timeIndex.length - 1;
        await loadUnifiedTimeSlice(unifiedTimeline.currentIndex);
        loadingDone('days', 75, t('KPIs, {0} to {1}', longDate(timeIndex[0].filename), longDate(timeIndex.at(-1).filename)));
        populateIssueFilters(collectIssueTypes());

        initMap();
        state.workbench = createWorkbench(workbenchHost());
        setupEventHandlers();
    } catch (err) {
        console.error('Initialization failed:', err);
        showStartupError(err);
    }
}

/** Starts the console once its markup is on the page. */
export function startConsole() {
    return init();
}
