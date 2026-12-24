// The card of a site: its cell, its days and the first action.
import { h } from '../host';
import { openPanel } from '../panels';
import { count, plural, t } from '../text';
import { computeSiteLiveStats } from './features';
import { formatNumber, formatPercent } from './format';
import { toggleMapFullscreen, updateSelection } from './map';
import { buildActionParamsUI, renderActionPanel } from './simulator';
import { reducedMotion, state } from './state';

const sectorName = (id) => String(id || '').toUpperCase();

const siteCells = (site) => Object.values(site.antennas)
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
    .flatMap((antenna) => antenna.cells.map((cell) => ({ ...cell, sector: antenna.id })));

/** "S2 · N3500 (5G)"; the name is added when two cells of the site read the same. */
function cellOptions(site) {
    const cells = siteCells(site);
    const text = (c) => `${sectorName(c.sector)} · ${c.frequency_band} (${c.type})`;
    const seen = new Map();
    cells.forEach((c) => seen.set(text(c), (seen.get(text(c)) || 0) + 1));
    return cells.map((c) => [c.cellName, seen.get(text(c)) > 1 ? `${text(c)}, ${c.cellName}` : text(c)]);
}

/** Opens the card of a site on one cell: the one asked for, else its worst of the day. */
export function showSiteInfoPanel(siteName, focusCell = null) {
    const site = state.siteHierarchy[siteName];
    const panel = document.getElementById('cell-info-panel');
    if (!site || !panel) return;
    const cells = siteCells(site);
    const rank = ({ cellName }) => {
        const obs = state.currentObservations[cellName];
        return (obs?.congested ? 1000 : 0) + (obs?.load ?? -1);
    };
    const cellName = focusCell || cells.reduce((worst, cell) => (rank(cell) > rank(worst) ? cell : worst), cells[0])?.cellName;
    state.selectedSite = siteName;
    panel.classList.remove('hidden');
    // On a phone the list and the map are far apart on the page.
    document.getElementById('map-wrapper').scrollIntoView({ block: 'nearest' });
    document.getElementById('cell-info-name').textContent = site.site_label || site.name;
    document.getElementById('cell-select').replaceChildren(...cellOptions(site).map(([value, text]) => {
        const option = h('option', { value }, text);
        option.dataset.label = text;
        return option;
    }));
    refreshSiteInfoStats(siteName);
    if (cellName) selectCell(cellName, false);
}

/** The figures of the day shown: also runs each time the day changes. */
export function refreshSiteInfoStats(siteName) {
    if (!siteName || state.selectedSite !== siteName) return;
    const site = state.siteHierarchy[siteName];
    if (!site) return;
    const { totalCells, congestedCells, lowCQI, avgLoad, avgCQI } = computeSiteLiveStats(site);
    const cells = plural(totalCells, '{0} cell', '{0} cells');
    const problem = congestedCells ? congestedCells === 1 ? t('1 congested') : t('{0} congested', count(congestedCells))
        : lowCQI ? t('{0} with poor CQI', count(lowCQI)) : t('none congested');
    document.getElementById('cell-info-place').textContent = [site.place, `${cells}, ${problem}`].filter(Boolean).join(' · ');
    document.querySelectorAll('#cell-select option').forEach((option) => {
        const congested = state.currentObservations[option.value]?.congested;
        option.textContent = option.dataset.label + (congested ? `, ${t('congested')}` : '');
    });
    const cell = state.baseline[state.selectedCellName];
    const row = (label, value) => h('div', { class: 'site-info-row' }, h('span', {}, label), h('span', {}, value));
    document.getElementById('cell-info-body').replaceChildren(
        row(t('Cell name'), state.selectedCellName || '-'),
        row(t('Azimuth'), cell ? `${cell.azimuth}°` : '-'),
        row(t('Location'), `${site.latitude.toFixed(5)}, ${site.longitude.toFixed(5)}`),
        row(t('Average load of the site'), formatPercent(avgLoad)),
        row(t('Average CQI of the site'), formatNumber(avgCQI)),
    );
}

/** The engine's first action, in short: its details stay in the Recommendations section. */
export function renderSuggestion(card, note = '') {
    const box = document.getElementById('cell-suggestion');
    if (!box) return;
    box.classList.toggle('has-action', Boolean(card));
    document.getElementById('cell-actions').hidden = !card;
    if (!card) return box.replaceChildren(h('p', { class: 'cell-suggestion-note' }, note));
    box.replaceChildren(
        h('span', { class: 'cell-suggestion-label' }, t('Suggested action')),
        h('strong', {}, card.title),
        h('p', {}, card.reason),
        card.evidence === 'physics' ? h('p', { class: 'cell-suggestion-note' }, t('Estimate, effect not confirmed')) : '',
        h('button', { type: 'button', class: 'btn-primary', id: 'cell-simulate', onclick: () => openSimulator(card.actionId, card.setting) }, t('Open the simulator')),
    );
}

/** Shows a section of the right panel, also when the map fills the page. */
export function showSection(id) {
    if (document.body.classList.contains('map-fullscreen')) toggleMapFullscreen();
    openPanel(id);
    const panel = document.getElementById(id);
    panel?.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
    return panel;
}

/** Ready to run, but not run: the person may want to change the setting first. */
function openSimulator(actionId, setting) {
    const select = document.getElementById('action-select');
    if (select && select.value !== actionId) {
        select.value = actionId;
        select.dispatchEvent(new Event('change'));
    }
    buildActionParamsUI(actionId, setting);
    showSection('action-panel');
    select?.focus({ preventScroll: true });
}

export function hideSiteInfoPanel() {
    state.selectedSite = null;
    state.selectedCellName = null;
    updateSelection();
    renderActionPanel(null);
    state.workbench?.cellSelected(null);
    document.getElementById('cell-info-panel')?.classList.add('hidden');
}

export function showCellPopup(p, lngLat) {
    const popupRoot = document.createElement('div');
    popupRoot.className = 'cell-popup';

    const popupHeader = document.createElement('div');
    popupHeader.className = 'cell-popup-header';
    popupHeader.style.borderLeft = `4px solid ${p.color}`;
    popupHeader.textContent = p.cell_name;

    const popupBody = document.createElement('div');
    popupBody.className = 'cell-popup-body';
    const rows = [
        [t('Site'), p.site_label || p.site_name],
        [t('Sector and band'), `${sectorName(p.antenna_id)}, ${p.band}`],
        [t('Load'), formatPercent(p.load)],
        [t('Active users'), formatNumber(p.active_users)],
        [t('Congested days'), p.days_congested === null ? t('N/A') : t('{0} of {1}', p.days_congested, p.days_observed)],
        [t('Users lost / month'), formatNumber(p.traffic_loss_ue, 1)],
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

export function selectCell(cellName, fly = true) {
    const feature = state.pointFeatures.find((f) => f.properties.cell_name === cellName);
    if (!feature) return;
    state.selectedCellName = cellName;
    updateSelection();
    state.workbench?.cellSelected(cellName);
    if (state.selectedSite !== feature.properties.site_name) {
        // The card selects the cell again, without moving the map.
        showSiteInfoPanel(feature.properties.site_name, cellName);
    } else {
        document.getElementById('cell-select').value = cellName;
        refreshSiteInfoStats(state.selectedSite);
        renderActionPanel(cellName);
    }
    if (fly && state.map) state.map.flyTo({ center: feature.geometry.coordinates, zoom: 15 });
}
