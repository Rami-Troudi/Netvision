// The Filters section.
import { percent, t } from '../text';
import { updateAnalyticsCharts } from './charts';
import { updateAlertsUI, updateNetworkSummary } from './figures';
import { debounce } from './format';
import { updateMapData } from './map';
import { state } from './state';

export function applyFilters() {
    const { status, loadRange, bands } = state.filters;
    // With every other status shown, a cell only missing today's measurement still counts in the monthly figures.
    const wholeNetwork = Object.entries(status).every(([key, shown]) => key === 'no-data' || shown) && loadRange[0] <= 0 && loadRange[1] >= 100;
    const [minLoad, maxLoad] = loadRange;
    const unmeasured = [];
    const points = state.pointFeatures.filter(f => {
        const p = f.properties;
        const hiddenToday = !status[p.status];
        if (hiddenToday && !(wholeNetwork && p.status === 'no-data')) return false;
        if (Object.keys(bands).length > 0 && bands[p.band] === false) return false;
        if (p.load !== null && (p.load < minLoad || p.load > maxLoad)) return false;
        if (hiddenToday) unmeasured.push(f);
        return !hiddenToday;
    });
    const visiblePointIds = new Set(points.map(p => p.id));
    const sectors = state.sectorFeatures.filter((f) => visiblePointIds.has(f.id));
    state.filteredPointFeatures = points;
    state.filteredSectorFeatures = sectors;
    state.unmeasuredFeatures = unmeasured;
    updateMapData();
    updateScopedFigures();
    if (state.analyticsModalOpen) {
        updateAnalyticsCharts(points);
    }
}

/** Impact summary and alerts for the area or selection shown on the left. */
export function updateScopedFigures() {
    const inScope = (features) => (state.scope ? features.filter((f) => state.scope.has(f.properties.cell_name)) : features);
    const points = inScope(state.filteredPointFeatures);
    updateNetworkSummary([...points, ...inScope(state.unmeasuredFeatures)]);
    updateAlertsUI(points);
}

export function populateFrequencyFilters(bandsList = []) {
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
        labelText.textContent = /^\d/.test(String(b)) ? t('Band {0}', b) : String(b);
        wrapper.appendChild(checkbox);
        wrapper.appendChild(checkmark);
        wrapper.appendChild(labelText);
        container.appendChild(wrapper);
        state.filters.bands[b] = true;
    });
}

export function resetFiltersUI() {
    // Cells without a measurement on the day stay hidden, as when the page opens.
    document.querySelectorAll('input[data-filter]').forEach(cb => {
        cb.checked = cb.dataset.filter !== 'no-data';
        state.filters.status[cb.dataset.filter] = cb.checked;
    });
    Object.keys(state.filters.bands).forEach(k => state.filters.bands[k] = true);
    document.querySelectorAll('#frequency-filters input[type="checkbox"]').forEach(cb => cb.checked = true);
    const low = document.getElementById('load-min');
    low.value = '0';
    document.getElementById('load-max').value = '100';
    low.dispatchEvent(new Event('input'));
    applyFilters();
}

export function syncFilterInputs() {
    const { status, bands, loadRange } = state.filters;
    const check = (selector, values, key) => document.querySelectorAll(selector).forEach((cb) => { cb.checked = values[cb.dataset[key]] !== false; });
    check('input[data-filter]', status, 'filter');
    check('#frequency-filters input', bands, 'band');
    ['min', 'max'].forEach((end, i) => { document.getElementById(`load-${end}`).value = String(loadRange[i]); });
    document.getElementById('load-max').dispatchEvent(new Event('input'));
}

export function setupLoadRange() {
    const low = document.getElementById('load-min');
    const high = document.getElementById('load-max');
    const apply = debounce(applyFilters, 150);
    const update = () => {
        const range = [Number(low.value), Number(high.value)].sort((a, b) => a - b);
        state.filters.loadRange = range;
        document.getElementById('load-range-display').textContent = range.map((load) => percent(load)).join(' - ');
        apply();
    };
    low.addEventListener('input', update);
    high.addEventListener('input', update);
}
