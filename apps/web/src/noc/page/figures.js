// The figures and alerts on the left.
import { ACTIONS } from '../consoleData';
import { compact, summarize } from '../network';
import { count, decimal, percent, t } from '../text';
import { selectCell } from './cellCard';
import { upsertChart } from './charts';
import { cellFacts, getCellStatus } from './features';
import { formatNumber, formatPercent, formatThroughput } from './format';
import { api, CONFIG, state } from './state';

export function updateStatsUI(stats) {
    if (state.scope) {
        const s = summarize(cellFacts().filter((c) => state.scope.has(c.key)));
        stats = { cells_observed: s.observed, congested: s.congested, avg_load: s.avgLoad, avg_throughput: s.avgThroughput, avg_cqi: s.avgCqi };
    }
    const totalCells = state.scope ? state.scope.size : Object.keys(state.baseline).length;
    const observedCells = Number(stats?.cells_observed || 0);
    const congestedCells = Number(stats?.congested || 0);
    const graded = Object.entries(state.currentObservations || {}).filter(([name]) => !state.scope || state.scope.has(name)).map(([, obs]) => obs);
    const statuses = graded.map(getCellStatus);
    const highLoad = statuses.filter((status) => status === 'high-load').length;
    // Cells with weak radio have their own colour on the map: they are not healthy.
    const healthy = statuses.filter((status) => status === 'normal' || status === 'idle').length;
    const health = graded.length ? graded.reduce((sum, obs) => sum + (obs.health_score ?? 100), 0) / graded.length : 0;
    const coveragePct = totalCells > 0 ? Math.round((observedCells / totalCells) * 100) : 0;
    
    document.querySelector('#stat-total .stat-value').textContent = compact(totalCells);
    document.querySelector('#stat-congested .stat-value').textContent = compact(congestedCells);
    document.querySelector('#stat-high-load .stat-value').textContent = compact(highLoad);
    document.querySelector('#stat-healthy .stat-value').textContent = compact(healthy);
    
    document.getElementById('metric-avg-load').textContent = percent(stats?.avg_load || 0, 1);
    document.getElementById('progress-load').style.width = Math.min(stats?.avg_load || 0, 100) + '%';
    document.getElementById('metric-avg-throughput').textContent = formatThroughput(stats?.avg_throughput);
    document.getElementById('metric-avg-cqi').textContent = decimal(stats?.avg_cqi || 0);
    document.getElementById('metric-coverage').textContent = percent(coveragePct);
    
    const gaugeValue = document.getElementById('gauge-value');
    const gaugeFill = document.getElementById('gauge-fill');
    if (gaugeValue && gaugeFill) {
        const hs = health;
        gaugeValue.textContent = graded.length ? Math.round(hs) : '--';
        const length = 157;
        const dash = (hs / 100) * length;
        gaugeFill.style.strokeDasharray = `${dash} ${length}`;
    }
}

export function updateNetworkSummary(features) {
    const congestedCount = features.filter((f) => f.properties.congested).length;
    const observedCount = features.filter((f) => f.properties.load !== null).length;
    const sum = (pick) => features.reduce((total, f) => total + (Number(pick(f.properties)) || 0), 0);
    const recommendation = (p) => api.recommendations.get(p.cell_name);

    const el = (id, txt) => { const e = document.getElementById(id); if (e) e.textContent = txt; };
    el('summary-congestion-rate', percent(observedCount ? (congestedCount / observedCount) * 100 : 0, 1));
    el('summary-lost-ue', compact(Math.round(sum((p) => p.traffic_loss_ue))));
    el('summary-lost-gb', compact(Math.round(sum((p) => p.traffic_loss_gb))));
    const toTreat = (p) => (recommendation(p)?.action_id ? recommendation(p) : null);
    el('summary-recoverable', compact(Math.round(sum((p) => toTreat(p)?.recovered_users_month))));
    el('summary-recoverable-gb', compact(Math.round(sum((p) => toTreat(p)?.recovered_gb_month))));
    el('summary-to-treat', compact(features.filter((f) => toTreat(f.properties)).length));

    // Critical and high are the engine's P0 and P1; medium is congested on this day only.
    let critical = 0, high = 0, medium = 0;
    const actionCounts = new Map();
    features.forEach((f) => {
        const rec = recommendation(f.properties);
        if (rec?.priority === 'P0') critical++;
        else if (rec?.priority === 'P1') high++;
        else if (f.properties.congested) medium++;
        const action = rec?.setting?.also ? 'pair' : rec?.action_id;
        if (action) actionCounts.set(action, (actionCounts.get(action) || 0) + 1);
    });
    const actionRows = [...actionCounts].sort((a, b) => b[1] - a[1]);
    const text = CONFIG.CHART.TEXT;

    // Action Distribution Doughnut
    const distCtx = document.getElementById('chart-action-distribution');
    if (distCtx) {
        upsertChart('actionDist', distCtx, {
            type: 'doughnut',
            data: {
                labels: actionRows.map(([id]) => (id === 'pair' ? t('Two actions together') : ACTIONS[id]?.name || id)),
                datasets: [{
                    data: actionRows.map(([, cells]) => cells),
                    backgroundColor: ['#FF7900', '#4BB4E6', '#50BE87', '#FFB4E6', '#A885D8', '#FFD200', '#000000', '#999999', '#595959'],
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
                    title: { display: true, text: t('Recommended actions'), color: CONFIG.CHART.TEXT, font: { size: 12 } },
                },
            },
        });
    }

    // Congestion Severity Bar
    const sevCtx = document.getElementById('chart-congestion-severity');
    if (sevCtx) {
        upsertChart('summarySeverity', sevCtx, {
            type: 'bar',
            data: {
                labels: [t('Critical'), t('High'), t('Medium')],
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
                    title: { display: true, text: t('Cells by priority'), color: CONFIG.CHART.TEXT, font: { size: 12 } },
                },
                scales: {
                    x: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: CONFIG.CHART.TEXT } },
                    y: { grid: { display: false }, ticks: { color: CONFIG.CHART.TEXT, font: { size: 11 } } },
                },
            },
        });
    }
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
