// The Action Simulator and Site Planning sections.
import { simParam } from '../../radio/model';
import { ACTIONS, actionName, loadChange, shareNeededText, tiltAreaText } from '../consoleData';
import { announce } from '../panels';
import { t } from '../text';
import { showNotification } from './dialogs';
import { escapeHtml, formatNumber, formatPercent, formatThroughput, sanitizeRichHtml } from './format';
import { renderRecommendationsPanel } from './recommendations';
import { api, state } from './state';

let actionsRequestSeq = 0;

let cellActions = new Map();

function renderSitePlanningPanel(cellName) {
    const panel = document.getElementById('site-planning-panel');
    const selectedCellEl = document.getElementById('site-planning-selected-cell');
    const runBtn = document.getElementById('site-planning-run');
    const resultEl = document.getElementById('site-planning-result');
    if (!panel || !selectedCellEl || !runBtn || !resultEl) return;
    resultEl.dataset.seq = '';
    resultEl.innerHTML = '';

    if (!cellName) {
        panel.classList.add('disabled');
        runBtn.disabled = true;
        resultEl.innerHTML = `<div class="action-hint">${t('Select a cell to simulate.')}</div>`;
        return;
    }

    panel.classList.remove('disabled');
    runBtn.disabled = false;
    selectedCellEl.innerHTML = sanitizeRichHtml(`<strong>${escapeHtml(cellName)}</strong>`);
}

/** The answer first: the load before and after. What it rests on is folded. */
function renderSimulationResult(container, result) {
    const { before, after } = result;
    const row = (name, from, to) => `<div class="sim-row"><span>${name}</span><strong>${from} → ${to}</strong></div>`;
    const others = result.affected.map((c) => `<div class="sim-row"><span>${escapeHtml(c.name)}</span><span>${loadChange(c)}</span></div>`).join('');
    container.innerHTML = sanitizeRichHtml(`
        <div class="action-label">${t('Busy-hour load')}</div>
        <div class="sim-load">${loadChange({ before: before.load, after: after.load, range: result.loadRange })}</div>
        <div class="sim-verdict ${result.tone}">${escapeHtml(result.verdict)}</div>
        ${before.throughput === null || after.throughput === null ? '' : row(t('Throughput'), formatThroughput(before.throughput), formatThroughput(after.throughput))}
        ${result.activeUsers ? row(t('Active users'), ...result.activeUsers.map((users) => formatNumber(users, 1))) : ''}
        ${result.warnings.map((w) => `<div class="action-warning">${escapeHtml(w)}</div>`).join('')}
        <div class="action-hint">${t('Estimate, not verified')}</div>
        <details class="sim-details">
            <summary>${t('Details')}</summary>
            ${others ? `<div class="action-label">${result.action === 'interband_balancing' ? t('Load of the other bands') : t('Load of the neighbors')}</div>${others}` : ''}
            <p>${escapeHtml(result.basis)} ${escapeHtml(result.note)}</p>
        </details>
    `);
}

let simulationSeq = 0;

/** Runs the simulator and shows the result, unless another cell was picked meanwhile. */
async function simulateInto({ cellName, actionId, params, resultId, buttonId }) {
    const resultEl = document.getElementById(resultId);
    const runBtn = document.getElementById(buttonId);
    if (!resultEl || !runBtn) return;
    const seq = ++simulationSeq;
    resultEl.dataset.seq = String(seq);
    const current = () => resultEl.dataset.seq === String(seq) && state.selectedCellName === cellName;
    resultEl.innerHTML = `<div class="action-hint">${t('Simulating…')}</div>`;
    runBtn.disabled = true;
    const name = actionName(actionId, params.also?.action_id);
    try {
        const result = await api.simulate(cellName, actionId, params);
        if (current()) {
            renderSimulationResult(resultEl, result);
            announce(`${name}: ${result.verdict}`);
            state.workbench?.simulated(cellName, name, result);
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
    clearActionResult(cellName);
    buildActionParamsUI(select.value || '');
}

/** Removes the result of another action or cell, and stops waiting for one. */
export function clearActionResult(cellName) {
    const result = document.getElementById('action-result');
    if (!cellName || !result) return;
    result.dataset.seq = '';
    result.innerHTML = '';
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
            option.textContent = option.dataset.label + (blocked ? ` (${t('not possible here')})` : '');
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

/** `setting`: the one that the engine kept, entered as if it was typed. */
export function buildActionParamsUI(actionId, setting) {
    const container = document.getElementById('action-params');
    if (!container) return;
    const info = ACTIONS[actionId];
    if (!info) {
        container.dataset.action = '';
        container.innerHTML = '';
        return;
    }
    const known = cellActions.get(actionId);
    const blocked = known?.applicable === false ? known.reason || t('Not applicable to this cell') : '';
    // Keep a value the person already typed when only the applicability changed.
    const cell = state.selectedCellName || '';
    const previous = container.dataset.action === actionId && container.dataset.cell === cell ? document.getElementById('param-value') : null;
    const share = known?.share_needed;
    // The second action of a recommendation stays until another action or cell is picked.
    const same = container.dataset.action === actionId && container.dataset.cell === cell;
    const kept = same && container.dataset.also ? JSON.parse(container.dataset.also) : undefined;
    const also = setting ? setting.also : kept;
    container.dataset.also = also ? JSON.stringify(also) : '';
    container.dataset.action = actionId;
    container.dataset.cell = cell;
    const param = simParam(actionId, known?.share_range);
    const scale = param?.unit === '%' ? 100 : 1;
    const given = param ? setting?.[param.key] : undefined;
    const typed = given !== undefined ? String(Number((given * scale).toFixed(2))) : previous?.dataset.typed ? previous.value : undefined;
    // These need the share of users that leaves the cell; they have no automatic setting.
    const required = ['interband_balancing', 'neighbour_offload'].includes(actionId);
    const bound = (value) => Math.round(value * scale * 10) / 10;
    container.innerHTML = sanitizeRichHtml(`
        <div class="action-hint">${escapeHtml(info.effect)}</div>
        ${blocked ? `<div class="action-warning">${escapeHtml(blocked)}</div>` : ''}
        ${param && !blocked ? `
            <label class="action-label" for="param-value">${PARAM_LABELS[actionId]} (${t('{0} to {1}', bound(param.min), bound(param.max))} ${param.unit})</label>
            <input type="number" id="param-value" class="action-input" placeholder="${required ? '' : t('Automatic')}"
                min="${bound(param.min)}" max="${bound(param.max)}" step="${param.step * scale}">
            ${share ? `<div class="action-hint" data-share-needed>${escapeHtml(shareNeededText(share))}</div>` : ''}
            ${known?.antenna ? '<div class="action-hint" data-tilt-area></div>' : ''}` : ''}
        ${also ? `<div class="action-also"><span>${t('Together with: {0}', escapeHtml(stepText(also)))}</span> <button type="button" class="link-btn" data-drop-also>${t('Remove')}</button></div>` : ''}
    `);
    container.querySelector('[data-drop-also]')?.addEventListener('click', () => {
        container.dataset.also = '';
        container.querySelector('.action-also').remove();
        document.getElementById('action-run')?.focus();
    });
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

/** "Load Rebalancing (25%)" */
function stepText(step) {
    const param = simParam(step.action_id);
    const value = param && step[param.key];
    if (value === undefined || value === null) return actionName(step.action_id);
    const shown = param.unit === '%' ? formatPercent(100 * value) : param.unit === '°' ? `${value}°` : `${value} ${param.unit}`;
    return `${actionName(step.action_id)} (${shown})`;
}

const PARAM_LABELS = Object.freeze({
    downtilt: t('Downtilt'),
    uptilt_facing: t('Uptilt of the facing cell'),
    tilt_power: t('Power change'),
    interband_balancing: t('Users moved'),
    neighbour_offload: t('Users leaving'),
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
    const also = document.getElementById('action-params')?.dataset.also;
    simulateInto({
        cellName,
        actionId,
        params: also ? { ...params, also: JSON.parse(also) } : params,
        resultId: 'action-result',
        buttonId: 'action-run',
    });
}
