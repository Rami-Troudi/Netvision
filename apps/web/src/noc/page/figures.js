// The figures and alerts on the left.
import { compact, summarize } from '../network';
import { count, decimal, percent, t } from '../text';
import { selectCell } from './cellCard';
import { cellFacts, getCellStatus } from './features';
import { formatNumber, formatPercent, formatThroughput } from './format';
import { api, CONFIG, state } from './state';

export function updateStatsUI(stats) {
    if (state.scope) {
        const s = summarize(cellFacts().filter((c) => state.scope.has(c.key)));
        stats = { cells_observed: s.observed, congested: s.congested, avg_load: s.avgLoad, avg_throughput: s.avgThroughput, avg_cqi: s.avgCqi };
    }
    const totalCells = state.scope ? state.scope.size : Object.keys(state.baseline).length;
    const congestedCells = Number(stats?.congested || 0);
    const graded = Object.entries(state.currentObservations || {}).filter(([name]) => !state.scope || state.scope.has(name)).map(([, obs]) => obs);
    const statuses = graded.map(getCellStatus);
    const highLoad = statuses.filter((status) => status === 'high-load').length;
    // Cells with weak radio have their own colour on the map: they are not healthy.
    const healthy = statuses.filter((status) => status === 'normal' || status === 'idle').length;
    document.querySelector('#stat-total .stat-value').textContent = compact(totalCells);
    document.querySelector('#stat-congested .stat-value').textContent = compact(congestedCells);
    document.querySelector('#stat-high-load .stat-value').textContent = compact(highLoad);
    document.querySelector('#stat-healthy .stat-value').textContent = compact(healthy);
    
    document.getElementById('metric-avg-load').textContent = percent(stats?.avg_load || 0, 1);
    document.getElementById('metric-avg-throughput').textContent = formatThroughput(stats?.avg_throughput);
    document.getElementById('metric-avg-cqi').textContent = decimal(stats?.avg_cqi || 0);
}

export function updateNetworkSummary(features) {
    const recommendation = (f) => api.recommendations.get(f.properties.cell_name);
    const toTreat = features.filter((f) => recommendation(f)?.action_id);
    const show = (id, cells, value) => {
        document.getElementById(id).textContent = compact(Math.round(cells.reduce((total, f) => total + (Number(value(f)) || 0), 0)));
    };
    show('summary-lost-ue', features, (f) => f.properties.traffic_loss_ue);
    show('summary-recoverable', toTreat, (f) => recommendation(f).recovered_users_month);
    show('summary-to-treat', toTreat, () => 1);
}

export function updateAlertsUI(features) {
    const alertsList = document.getElementById('alerts-list');
    if (!alertsList) return;
    const congested = features.filter(f => f.properties.congested);
    
    const badge = document.getElementById('alert-count');
    if (badge) badge.textContent = count(congested.length);

    congested.sort((a, b) => b.properties.traffic_loss_ue - a.properties.traffic_loss_ue);
    
    if (congested.length === 0) {
        alertsList.innerHTML = `<div class="alert-placeholder">${t('No active alert on this day for the cells shown.')}</div>`;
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
        desc.textContent = t('Load {0} · {1} users lost / month', formatPercent(feature.properties.load), formatNumber(feature.properties.traffic_loss_ue));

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
