// Charts: shared settings, distributions and trends.
import Chart from 'chart.js/auto';
import { issueText } from '../consoleData';
import { explore } from '../explore';
import { count, locale, percent, t } from '../text';
import { toggleModal } from './dialogs';
import { escapeHtml, formatThroughput } from './format';
import { CONFIG, reducedMotion, state } from './state';

if (reducedMotion) Chart.defaults.animation = false;

/** A canvas says nothing to a screen reader: its label gives the title and the values. */
const chartLabels = {
    id: 'chartLabels',
    afterUpdate({ canvas, data, options }) {
        if (!canvas.id) return;
        const card = canvas.closest('.analytics-card, .explore-chart-card')?.querySelector('h3')?.textContent;
        const title = card || (options.plugins?.title?.display ? options.plugins.title.text : t('Before and after'));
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

const exploreCharts = { main: null, timeline: null };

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
        all: t('All days together')
    }[by];

    const found = explore(state.timeIndex, by, metric, WEEKDAYS);
    const daily = by === 'day' ? found : explore(state.timeIndex, 'day', metric, WEEKDAYS);
    const isCount = metric === 'congested';
    const number = (value) => (value || 0).toLocaleString(locale, { maximumFractionDigits: isCount ? 0 : 2 });
    const axis = { color: CONFIG.CHART.TEXT };
    const options = (x) => ({
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${metricLabel}: ${number(ctx.raw)}` } } },
        scales: { y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: axis }, x },
    });

    exploreCharts.main?.destroy();
    exploreCharts.main = new Chart(document.getElementById('chart-explore-main'), {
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

    exploreCharts.timeline?.destroy();
    exploreCharts.timeline = new Chart(document.getElementById('chart-explore-timeline'), {
        type: 'line',
        data: {
            labels: daily.labels,
            datasets: [{
                label: metricLabel,
                data: daily.values,
                borderColor: CONFIG.CHART.SERIES,
                backgroundColor: 'rgba(8, 94, 189, 0.12)',
                borderWidth: 1.5,
                fill: true,
                tension: 0.2,
                pointRadius: 0
            }]
        },
        options: options({ display: false }),
    });

    const card = (icon, tone, label, value) => `
        <div class="insight-card ${tone}">
            <span class="icon">${icon}</span>
            <div><div class="insight-label">${label}</div><div class="insight-value">${escapeHtml(value)}</div></div>
        </div>`;
    let cards;
    if (by === 'all') {
        // Only a count adds up; a total of averages means nothing.
        cards = [
            isCount && card('dns', '', t('Total (cells × days)'), number(found.total)),
            card('analytics', '', t('Average per day'), number(found.average)),
            card('trending_up', '', t('Highest day'), number(found.max)),
            card('trending_down', '', t('Lowest day'), number(found.min)),
        ].filter(Boolean);
    } else {
        const high = `${found.highest || '-'} (${number(found.max)})`;
        const low = `${found.lowest || '-'} (${number(found.min)})`;
        // A high CQI is good; every other metric is better low.
        const [worst, best] = metric === 'avg_cqi' ? [low, high] : [high, low];
        cards = [card('warning', 'insight-warning', t('Worst day'), worst), card('check_circle', 'insight-success', t('Best day'), best)];
    }
    document.getElementById('explore-insights').innerHTML = `<div class="insights-grid">${cards.join('')}</div>`;
}

export function setupExploreModal() {
    document.getElementById('btn-explore')?.addEventListener('click', () => {
        toggleModal('explore-modal', true);
        renderExploreCharts();
    });
    document.getElementById('explore-close')?.addEventListener('click', () => toggleModal('explore-modal', false));
    document.getElementById('explore-refresh')?.addEventListener('click', renderExploreCharts);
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

const ISSUE_COLORS = Object.freeze({
    'Normal': '#228722',
    'Load Warning': '#FF7900',
    'Threshold Warning': '#FF7900',
    'Congestion Confirmed': '#CD3C14',
    'Weak Radio Quality': '#7A4FB5',
});

export function updateAnalyticsCharts(features) {
    const issueCtx = document.getElementById('chart-issues');
    const sevCtx = document.getElementById('chart-severity');
    const bandCtx = document.getElementById('chart-bands');
    const loadCtx = document.getElementById('chart-load');
    if (!issueCtx || !sevCtx || !bandCtx || !loadCtx) return;

    const observed = features.filter((f) => f.properties.load !== null);
    const mean = (key) => {
        const values = observed.map((f) => f.properties[key]).filter((value) => value !== null && value !== undefined);
        return values.length ? values.reduce((sum, value) => sum + Number(value), 0) / values.length : 0;
    };
    const summary = document.getElementById('analytics-summary');
    if (summary) {
        summary.innerHTML = [
            [t('Cells shown (after filters)'), count(features.length)],
            [t('Congested'), count(features.filter((f) => f.properties.congested).length)],
            [t('Average load'), percent(mean('load'), 1)],
            [t('Average throughput'), formatThroughput(mean('throughput'))],
        ].map(([label, value]) => `<div class="analytics-summary-row"><span>${label}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
    }

    // The charts leave out the cells without a measurement: they are not at 0% load.
    // Issue distribution
    const issueCounts = {};
    observed.forEach(f => {
        const type = f.properties.issue_type || 'Normal';
        issueCounts[type] = (issueCounts[type] || 0) + 1;
    });

    upsertChart('issues', issueCtx, {
        type: 'doughnut',
        data: {
            labels: Object.keys(issueCounts).map(issueText),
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
    const severityLabels = [t('Low (0-30)'), t('Medium (30-70)'), t('High (70-100)')];
    const severityCounts = [0, 0, 0];
    observed.forEach(f => {
        const s = f.properties.severity || 0;
        severityCounts[s < 30 ? 0 : s < 70 ? 1 : 2]++;
    });

    upsertChart('severity', sevCtx, {
        type: 'bar',
        data: {
            labels: severityLabels,
            datasets: [{
                label: t('Cells'),
                data: severityCounts,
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
