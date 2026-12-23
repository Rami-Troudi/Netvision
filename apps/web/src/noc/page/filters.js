// The Filters section.
import { issueText } from '../consoleData';
import { t } from '../text';
import { updateAnalyticsCharts } from './charts';
import { updateAlertsUI, updateNetworkSummary } from './figures';
import { debounce } from './format';
import { updateMapData } from './map';
import { state } from './state';

export function applyFilters() {
    const { status, loadRange, severityRange, showLowCQIOnly, bands, issueTypes } = state.filters;
    // With every other status shown, a cell only missing today's measurement still counts in the monthly figures.
    const wholeNetwork = Object.entries(status).every(([key, shown]) => key === 'no-data' || shown) && loadRange[0] <= 0 && loadRange[1] >= 100;
    const [minLoad, maxLoad] = loadRange;
    const [minSeverity, maxSeverity] = severityRange;
    const unmeasured = [];
    const points = state.pointFeatures.filter(f => {
        const p = f.properties;
        const hiddenToday = !status[p.status];
        if (hiddenToday && !(wholeNetwork && p.status === 'no-data')) return false;
        if (showLowCQIOnly && !p.has_low_cqi) return false;
        if (Object.keys(bands).length > 0 && bands[p.band] === false) return false;
        if (Object.keys(issueTypes).length > 0) {
            const it = p.issue_type || 'Normal';
            if (issueTypes[it] === false) return false;
        }
        if (p.load !== null && (p.load < minLoad || p.load > maxLoad)) return false;
        if (p.severity !== null && p.severity !== undefined && (p.severity < minSeverity || p.severity > maxSeverity)) return false;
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

export function populateIssueFilters(issueTypes = []) {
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
        labelText.textContent = issueText(type);
        wrapper.appendChild(checkbox);
        wrapper.appendChild(checkmark);
        wrapper.appendChild(labelText);
        container.appendChild(wrapper);
        state.filters.issueTypes[type] = true;
    });
}

/** The types of every day, not only of the day shown when the list is filled. */
export function collectIssueTypes() {
    const set = new Set(['Congestion Confirmed', 'Load Warning', 'Normal', 'Weak Radio Quality']);
    return Array.from(set).sort();
}

export function resetFiltersUI() {
    // Cells without a measurement on the day stay hidden, as when the page opens.
    document.querySelectorAll('input[data-filter]').forEach(cb => {
        cb.checked = cb.dataset.filter !== 'no-data';
        state.filters.status[cb.dataset.filter] = cb.checked;
    });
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

export function syncFilterInputs() {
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

export function setupRange(name, filterKey, format) {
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
