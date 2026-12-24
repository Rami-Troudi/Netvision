// The Action Simulator and Site Planning sections.
import Chart from 'chart.js/auto';
import { simParam } from '../../radio/v3Model';
import { ACTIONS, shareNeededText, tiltAreaText } from '../consoleData';
import { announce } from '../panels';
import { decimal, language, percent, t } from '../text';
import { showNotification } from './dialogs';
import { escapeHtml, formatNumber, formatPercent, formatThroughput, sanitizeRichHtml, signedNumber } from './format';
import { renderRecommendationsPanel, TIER_TO_UI } from './recommendations';
import { api, CONFIG, state } from './state';

let actionsRequestSeq = 0;

let cellActions = new Map();

function renderSitePlanningPanel(cellName) {
    const panel = document.getElementById('site-planning-panel');
    const selectedCellEl = document.getElementById('site-planning-selected-cell');
    const runBtn = document.getElementById('site-planning-run');
    const resultEl = document.getElementById('site-planning-result');
    if (!panel || !selectedCellEl || !runBtn || !resultEl) return;
    resultEl.dataset.seq = '';

    if (!cellName) {
        panel.classList.add('disabled');
        runBtn.disabled = true;
        selectedCellEl.textContent = t('Select a cell on the map to run site planning.');
        resultEl.innerHTML = `<div class="action-hint">${t('Choose a cell first, then run the simulation of a new site.')}</div>`;
        return;
    }

    panel.classList.remove('disabled');
    runBtn.disabled = false;
    selectedCellEl.innerHTML = sanitizeRichHtml(`<strong>${escapeHtml(cellName)}</strong>`);
    resultEl.innerHTML = '<div class="action-hint" data-day-hint></div>';
    refreshDayHints(cellName);
}

/** The texts about the day shown, until a simulation result takes their place. */
export function refreshDayHints(cellName) {
    if (!cellName) return;
    const obs = state.currentObservations[cellName];
    const planning = document.querySelector('#site-planning-result [data-day-hint]');
    if (planning) planning.textContent = obs
        ? t('On this day: load {0}, throughput {1}, {2} active users.', formatPercent(obs.load), formatThroughput(obs.throughput), formatNumber(obs.active_users, 2))
        : t('{0} has no measurement on this day.', cellName);
    const action = document.querySelector('#action-result [data-day-hint]');
    if (!action) return;
    const critical = Boolean(obs && (obs.congested || (obs.cqi !== null && obs.cqi < CONFIG.CQI_THRESHOLD)));
    action.classList.toggle('action-hint-warning', critical);
    action.textContent = critical
        ? t('This cell is congested or has poor radio quality (CQI) on this day.')
        : obs ? t('{0} is healthy on this day. You can still simulate an action.', cellName) : t('{0} has no measurement on this day.', cellName);
}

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
            labels: [t('PRB load (%)'), t('Throughput (Mbps)'), t('Congested days'), t('Users lost / month')],
            datasets: [
                { label: t('Before'), data: row(before), backgroundColor: CONFIG.CHART.BEFORE },
                { label: t('After'), data: row(after), backgroundColor: CONFIG.CHART.AFTER },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: text, boxWidth: 12 }, position: 'top' },
                tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${decimal(item.raw)}` } },
            },
            scales: {
                y: { beginAtZero: true, grid: { color: CONFIG.CHART.GRID }, ticks: { color: text } },
                x: { grid: { display: false }, ticks: { color: text, font: { size: 11 } } },
            },
        },
    });
}

/** Before and after for one simulated action, shared by both simulator panels. */
function renderSimulationResult(container, canvasId, result) {
    const { before, after } = result;
    // Added carrier, new site, balancing, offload and tilt: no congested days are predicted, and often only the load.
    const learned = result.learnedError !== undefined;
    // Name and value each stay in one piece when the line is too long.
    const line = (name, value) => `<div><span>${name}${language === 'fr' ? ' :' : ':'}</span> <span>${value}</span></div>`;
    const side = (label, kpi, users) => `
        <div>
            <div class="action-label">${label}</div>
            ${line(t('Load'), kpi === after && result.loadRange ? t('{0} to {1}', formatPercent(result.loadRange[0]), formatPercent(result.loadRange[1])) : formatPercent(kpi.load))}
            ${learned ? `${kpi.throughput === null ? '' : line(t('Throughput'), formatThroughput(kpi.throughput))}
            ${users === undefined ? '' : line(t('Active users'), formatNumber(users, 1))}
        </div>` : `${line(t('Throughput'), formatThroughput(kpi.throughput))}
            ${line(t('Congested days'), kpi.days)}
        </div>`}`;
    const shown = result.affected.slice(0, 5);
    const more = result.affected.length - shown.length;
    container.innerHTML = sanitizeRichHtml(`
        ${result.chancePct === null ? '' : `<div class="action-mode-badge">${t('Below the congestion limits in {0} of simulator runs', percent(result.chancePct))}</div>`}
        ${result.learnedError == null ? `<div class="action-unproven">${learned ? escapeHtml(result.unproven) : t('Simulator estimate, not validated on real changes.')}</div>` : ''}
        <div class="action-comparison">${side(t('Before'), before, result.activeUsers?.[0])}<div class="action-arrow" aria-hidden="true">→</div>${side(t('After'), after, result.activeUsers?.[1])}</div>
        <div class="action-reco">${escapeHtml(result.verdict)}</div>
        ${(result.warnings || []).map((w) => `<div class="action-warning">${escapeHtml(w)}</div>`).join('')}
        ${learned ? '' : `<div class="action-impact">${t('Users recovered per month: {0}', signedNumber(result.netUsers))}</div>`}
        ${result.newlyCongested.length ? `<div class="action-warning">${t('Overloads {0}', result.newlyCongested.map(escapeHtml).join(', '))}</div>` : ''}
        ${shown.length ? `<div class="action-affected"><strong>${result.action === 'interband_balancing' ? t('Load change of the other bands (points)') : t('Load change of the neighbors (points)')}</strong>${shown.map((c) => `<div><span>${escapeHtml(c.name)}</span><span>${signedNumber(c.delta)}</span></div>`).join('')}${more > 0 ? `<div>${t('and {0} more', more)}</div>` : ''}</div>` : ''}
        ${learned
            ? `<div class="action-note">${escapeHtml(result.note)}</div>`
            : `<div class="action-chart-wrap"><canvas id="${canvasId}" role="img"></canvas></div>
        <div class="action-note">${t('Load and throughput are for {0}.', escapeHtml(result.dayLabel || ''))}</div>`}
        ${result.synthetic ? `<div class="action-note">${learned ? t('Computed on synthetic KPIs, averaged over the busy hour of each day.') : t('Computed on synthetic KPIs.')}</div>` : ''}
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
    resultEl.innerHTML = `<div class="action-hint">${t('Simulating…')}</div>`;
    runBtn.disabled = true;
    try {
        const day = state.timeIndex[state.currentTimeIndex]?.filename || '';
        const result = await api.simulate(cellName, actionId, params, day);
        if (current()) {
            renderSimulationResult(resultEl, canvasId, result);
            announce(`${ACTIONS[actionId]?.name || actionId}: ${result.verdict}`);
            state.workbench?.simulated(cellName, t('{0} on {1}', ACTIONS[actionId]?.name || actionId, cellName), result);
        }
    } catch (err) {
        // "No prediction" is an answer, not a failure.
        const message = /^(No prediction|Pas de prédiction)/.test(err.message) ? err.message : t('Simulation failed: {0}', err.message);
        if (current()) {
            resultEl.innerHTML = `<div class="action-error">${escapeHtml(message)}</div>`;
            announce(message);
        }
    } finally {
        // An older run must not free the button of the one that replaced it.
        if (resultEl.dataset.seq === String(seq)) {
            resultEl.dataset.seq = '';
            runBtn.disabled = false;
            syncActionRunButtonState(state.selectedCellName);
        }
    }
}

export function runSitePlanningSimulation(cellName) {
    if (!cellName) return;
    simulateInto({
        cellName,
        actionId: 'new_site',
        params: {},
        resultId: 'site-planning-result',
        buttonId: 'site-planning-run',
        canvasId: 'chart-sim-site-planning',
    });
}

export function renderActionPanel(cellName) {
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
        result.innerHTML = `<div class="action-hint">${t('Select a cell to simulate.')}</div>`;
        return;
    }

    panel.classList.remove('disabled');
    showActionHint(cellName);
    buildActionParamsUI(select.value || '');
}

/** Removes the result of another action or cell, and stops waiting for one. */
export function showActionHint(cellName) {
    const result = document.getElementById('action-result');
    if (!cellName || !result) return;
    result.dataset.seq = '';
    result.innerHTML = '<div class="action-hint" data-day-hint></div>';
    refreshDayHints(cellName);
    syncActionRunButtonState(cellName);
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
            const unproven = ['estimate', 'physics'].includes(cellActions.get(option.value)?.evidence);
            option.textContent = option.dataset.label + (blocked ? ` (${t('not possible here')})` : unproven ? ` (${t('not validated')})` : '');
        });
        const selected = document.getElementById('action-select')?.value || '';
        buildActionParamsUI(selected);
        syncActionRunButtonState(state.selectedCellName);
    };
    refresh();
    if (!cellName) return;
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
    const running = Boolean(document.getElementById('action-result')?.dataset.seq);
    runBtn.disabled = running || !cellName || !action || cellActions.get(action)?.applicable === false;
}

export function buildActionParamsUI(actionId) {
    const container = document.getElementById('action-params');
    if (!container) return;
    const info = ACTIONS[actionId];
    if (!info) {
        container.dataset.action = '';
        container.innerHTML = `<div class="action-hint">${t('Choose an action to estimate its impact.')}</div>`;
        return;
    }
    const known = cellActions.get(actionId);
    const blocked = known?.applicable === false ? known.reason || t('Not applicable to this cell') : '';
    // Keep a value the person already typed when only the applicability changed.
    const cell = state.selectedCellName || '';
    const previous = container.dataset.action === actionId && container.dataset.cell === cell ? document.getElementById('param-value') : null;
    const typed = previous?.dataset.typed ? previous.value : undefined;
    const share = known?.share_needed;
    container.dataset.action = actionId;
    container.dataset.cell = cell;
    const param = simParam(actionId, known?.share_range);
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
            <label class="action-label" for="param-value">${PARAM_LABELS[actionId]} (${param.unit === '°' ? t('degrees') : param.unit})</label>
            <input type="number" id="param-value" class="action-input" placeholder="${required ? '' : t('Automatic')}"
                min="${Math.round(param.min * scale * 10) / 10}" max="${Math.round(param.max * scale * 10) / 10}" step="${param.step * scale}">
            <div class="action-hint">${required ? t('Share of the connected users that leaves this cell.') : t('Leave empty for the automatic setting.')} ${t('Range {0} to {1}.', Math.round(param.min * scale * 10) / 10, Math.round(param.max * scale * 10) / 10)}</div>
            ${share ? `<div class="action-hint" data-share-needed>${escapeHtml(shareNeededText(share))}</div>` : ''}
            ${known?.antenna ? '<div class="action-hint" data-tilt-area></div>' : ''}` : ''}
    `);
    const input = document.getElementById('param-value');
    if (!input) return;
    // Above 80% PRB the share needed comes first; when none is enough the box stays empty.
    const start = share ? share.needed : param.fallback;
    if (typed) input.dataset.typed = '1';
    if (typed || (required && start !== null)) input.value = typed || String(Math.round(start * scale));
    const area = container.querySelector('[data-tilt-area]');
    const showArea = () => {
        if (area) area.textContent = tiltAreaText(known.antenna, Math.min(param.max, Math.max(param.min, Number(input.value) || param.fallback)));
    };
    showArea();
    input.addEventListener('input', () => { input.dataset.typed = '1'; showArea(); });
}

const PARAM_LABELS = Object.freeze({
    downtilt: t('Downtilt'),
    uptilt_facing: t('Uptilt of the facing cell'),
    tilt_power: t('Power change'),
    interband_balancing: t('Users moved'),
    neighbour_offload: t('Users leaving'),
    add_sector: t('Load taken by the new sector'),
    new_site: t('Load taken by the new site'),
});

function collectActionParams(actionId) {
    const param = simParam(actionId, cellActions.get(actionId)?.share_range);
    const input = document.getElementById('param-value');
    // "1e" reads as an empty box: do not run the automatic setting for it.
    if (input?.validity.badInput) return null;
    const raw = input?.value?.trim();
    if (!param || !raw || !Number.isFinite(Number(raw))) return {};
    const scale = param.unit === '%' ? 100 : 1;
    const value = Math.max(param.min, Math.min(param.max, Number(raw) / scale));
    // Show the value simulated when the one typed was out of range, and keep it next to its
    // result when the list of actions arrives after the run.
    input.value = String(Number((value * scale).toFixed(2)));
    input.dataset.typed = '1';
    return { [param.key]: value };
}

export function runSimulation(cellName, actionId) {
    if (!cellName || !actionId) return;
    const params = collectActionParams(actionId);
    if (!params) {
        showNotification(t('The value typed is not a number.'), 'error');
        document.getElementById('param-value')?.focus();
        return;
    }
    simulateInto({
        cellName,
        actionId,
        params,
        resultId: 'action-result',
        buttonId: 'action-run',
        canvasId: 'chart-sim-action',
    });
}
