// Charts: shared settings, distributions and trends.
import Chart from 'chart.js/auto';
import { ACTIONS } from '../consoleData';
import { explore } from '../explore';
import { locale, t } from '../text';
import { toggleModal } from './dialogs';
import { escapeHtml } from './format';
import { api, CONFIG, reducedMotion, state } from './state';

if (reducedMotion) Chart.defaults.animation = false;

/** A canvas says nothing to a screen reader: its label gives the title and the values. */
const chartLabels = {
    id: 'chartLabels',
    afterUpdate({ canvas, data }) {
        if (!canvas.id) return;
        const card = canvas.closest('.analytics-card, .explore-chart-card')?.querySelector('h3')?.textContent;
        const title = card || '';
        const number = (value) => Number(value ?? 0).toLocaleString(locale, { maximumFractionDigits: 1 });
        const parts = data.datasets.map((set) => {
            const name = set.label ? `${set.label}: ` : '';
            if (set.data.length <= 12) return name + data.labels.map((label, i) => `${label} ${number(set.data[i])}`).join(', ');
            return name + t('{0} values from {1} to {2}, between {3} and {4}', set.data.length, data.labels[0], data.labels.at(-1), number(Math.min(...set.data)), number(Math.max(...set.data)));
        });
        canvas.setAttribute('aria-label', `${title}. ${parts.join('. ')}.`);
    },
};

Chart.register(chartLabels);

let exploreChart = null;

// The first of January 2023 was a Sunday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i, 12).toLocaleDateString(locale, { weekday: 'long' }));

export function renderExploreCharts() {
    const by = document.getElementById('explore-duration')?.value || 'day';
    const metric = document.getElementById('explore-metric')?.value || 'congested';
    const metricLabel = {
        congested: t('Congested cells'),
        avg_load: t('Average load (%)'),
        avg_cqi: t('Average CQI'),
        congestion_rate: t('Congestion rate (%)')
    }[metric];
    document.getElementById('explore-chart-title').textContent = {
        day: t('Per day'),
        week: t('Average per day of the week'),
    }[by];

    const found = explore(state.timeIndex, by, metric, WEEKDAYS);
    const isCount = metric === 'congested';
    const number = (value) => (value || 0).toLocaleString(locale, { maximumFractionDigits: isCount ? 0 : 2 });
    const axis = { color: CONFIG.CHART.TEXT };
    const options = (x) => ({
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${metricLabel}: ${number(ctx.raw)}` } } },
        scales: { y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: axis }, x },
    });

    exploreChart?.destroy();
    exploreChart = new Chart(document.getElementById('chart-explore-main'), {
        type: by === 'day' ? 'line' : 'bar',
        data: {
            labels: found.labels,
            datasets: [{
                label: metricLabel,
                data: found.values,
                backgroundColor: by === 'day' ? 'rgba(255, 121, 0, 0.3)' : '#FF7900',
                borderColor: '#FF7900',
                borderWidth: 2,
                fill: by === 'day',
                tension: 0.3
            }]
        },
        options: options({ grid: { display: false }, ticks: { ...axis, maxRotation: 45 } }),
    });

    const high = `${found.highest || '-'} (${number(found.max)})`;
    const low = `${found.lowest || '-'} (${number(found.min)})`;
    // A high CQI is good; every other metric is better low.
    const [worst, best] = metric === 'avg_cqi' ? [low, high] : [high, low];
    const card = (tone, label, value) => `<div class="insight-card ${tone}"><div class="insight-label">${label}</div><div class="insight-value">${escapeHtml(value)}</div></div>`;
    const cards = [card('insight-warning', t('Worst day'), worst), card('insight-success', t('Best day'), best)];
    document.getElementById('explore-insights').innerHTML = `<div class="insights-grid">${cards.join('')}</div>`;
}

export function setupExploreModal() {
    document.getElementById('btn-explore')?.addEventListener('click', () => {
        toggleModal('explore-modal', true);
        renderExploreCharts();
    });
    document.getElementById('explore-close')?.addEventListener('click', () => toggleModal('explore-modal', false));
    document.getElementById('explore-duration')?.addEventListener('change', renderExploreCharts);
    document.getElementById('explore-metric')?.addEventListener('change', renderExploreCharts);
}

export function upsertChart(chartKey, ctx, config) {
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

/** The dialog of distributions, for the cells shown. */
export function updateAnalyticsCharts(features) {
    const actionCtx = document.getElementById('chart-actions');
    const priorityCtx = document.getElementById('chart-priority');
    const bandCtx = document.getElementById('chart-bands');
    const loadCtx = document.getElementById('chart-load');
    if (!actionCtx || !priorityCtx || !bandCtx || !loadCtx) return;

    // The charts leave out the cells without a measurement: they are not at 0% load.
    const observed = features.filter((f) => f.properties.load !== null);

    // Critical and high are the engine's P0 and P1; medium is congested on this day only.
    const priorities = [0, 0, 0];
    const actions = new Map();
    features.forEach((f) => {
        const rec = api.recommendations.get(f.properties.cell_name);
        if (rec?.priority === 'P0') priorities[0]++;
        else if (rec?.priority === 'P1') priorities[1]++;
        else if (f.properties.congested) priorities[2]++;
        const action = rec?.setting?.also ? 'pair' : rec?.action_id;
        if (action) actions.set(action, (actions.get(action) || 0) + 1);
    });
    const rows = [...actions].sort((a, b) => b[1] - a[1]);

    upsertChart('actions', actionCtx, {
        type: 'doughnut',
        data: {
            labels: rows.map(([id]) => (id === 'pair' ? t('Two actions together') : ACTIONS[id]?.name || id)),
            datasets: [{
                data: rows.map(([, cells]) => cells),
                backgroundColor: ['#FF7900', '#4BB4E6', '#50BE87', '#FFB4E6', '#A885D8', '#FFD200', '#000000', '#999999', '#595959'],
                borderColor: '#FFFFFF',
                borderWidth: 1
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '55%',
            plugins: { legend: { position: 'right', labels: { color: CONFIG.CHART.TEXT, boxWidth: 12 } } }
        }
    });

    upsertChart('priority', priorityCtx, {
        type: 'bar',
        data: {
            labels: [t('Critical'), t('High'), t('Medium')],
            datasets: [{ label: t('Cells'), data: priorities, backgroundColor: ['#CD3C14', '#FF7900', '#FFCC00'] }]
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

    upsertChart('bands', bandCtx, {
        type: 'bar',
        data: {
            labels: Object.keys(bandCounts),
            datasets: [{
                label: t('Cells'),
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
    observed.forEach(f => {
        const l = f.properties.load;
        if (l < 30) loadBuckets['0-30%']++;
        else if (l < 50) loadBuckets['30-50%']++;
        else if (l < 70) loadBuckets['50-70%']++;
        else if (l < 85) loadBuckets['70-85%']++;
        else loadBuckets['85-100%']++;
    });

    upsertChart('load', loadCtx, {
        type: 'bar',
        data: {
            labels: Object.keys(loadBuckets),
            datasets: [{
                label: t('Cells'),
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
