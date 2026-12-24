// The Recommendations section.
import { percent, plural, t } from '../text';
import { renderSuggestion, showSection } from './cellCard';
import { escapeHtml, formatNumber, sanitizeRichHtml } from './format';
import { buildActionParamsUI, runSimulation } from './simulator';
import { api, state } from './state';

export const TIER_TO_UI = Object.freeze({
    court_terme: { label: t('Short term'), className: 'timeline-short' },
    moyen_terme: { label: t('Mid term'), className: 'timeline-medium' },
    long_terme: { label: t('Long term'), className: 'timeline-long' },
});

let recommendationRequestSeq = 0;

const recommendationCache = new Map();

export async function renderRecommendationsPanel(cellName) {
    const container = document.getElementById('reco-list');
    const badge = document.getElementById('reco-count');
    if (!container) return;
    const requestSeq = ++recommendationRequestSeq;
    const showNote = (text) => {
        state.currentRecommendations = [];
        if (badge) badge.textContent = '0';
        container.innerHTML = `<div class="reco-placeholder">${escapeHtml(text)}</div>`;
        renderSuggestion(null, text);
    };

    if (!cellName) return showNote(t('Select a cell to see its recommendations'));
    showNote(t('Loading recommendations…'));

    try {
        const payload = recommendationCache.get(cellName) || await api.recommend(cellName);
        recommendationCache.set(cellName, payload);
        if (requestSeq !== recommendationRequestSeq) return;
        if (!payload.cards.length) return showNote(payload.message);

        renderSuggestion(payload.cards[0]);
        state.currentRecommendations = payload.cards.map((card) => ({ ...card, cellName }));
        if (badge) badge.textContent = String(payload.cards.length);
        const metric = (label, value) => `<div class="reco-metric"><span class="reco-metric-label">${label}</span><span class="reco-metric-value">${escapeHtml(value)}</span></div>`;

        const cards = payload.cards.map((card, idx) => {
            const timeline = TIER_TO_UI[card.timeline];
            return `
                <div class="reco-item${idx === 0 ? ' reco-item-first' : ''}">
                    <div class="reco-header">
                        <div class="reco-icon"><span class="icon">${getRecoIcon(card.actionId)}</span></div>
                        <div class="reco-header-content">
                            <div class="reco-title">${escapeHtml(card.title)}</div>
                            <div class="reco-badges">
                                <span class="reco-priority-badge">#${idx + 1}</span>
                                <span class="reco-timeline-badge ${timeline.className}">${timeline.label}</span>
                                ${card.evidence === 'physics' ? `<span class="reco-evidence-badge">${t('Estimate, effect not confirmed')}</span>` : card.evidence === 'estimate' ? `<span class="reco-evidence-badge">${t('Estimate')}</span>` : ''}
                                ${card.recoveryPct === null ? '' : `<span class="reco-recovery-badge">${t('Recovers {0}', percent(card.recoveryPct))}</span>`}
                            </div>
                        </div>
                    </div>
                    <div class="reco-body">${escapeHtml(card.reason)}</div>
                    <div class="reco-metrics">
                        ${card.daysBefore === null || card.daysAfter === null ? '' : metric(t('Congested days, estimated'), daysText(card))}
                        ${metric(t('Monthly loss'), t('{0} users, {1} GB', formatNumber(payload.lossUe), formatNumber(payload.lossGb)))}
                        ${card.gainUe === null ? '' : metric(t('Monthly gain, estimated'), t('{0} users, {1} GB', formatNumber(card.gainUe), formatNumber(card.gainGb)))}
                    </div>
                    ${card.spills ? `<div class="reco-warning">${plural(card.spills, 'Overloads {0} neighbor cell', 'Overloads {0} neighbor cells')}</div>` : ''}
                    <button class="reco-apply-btn" data-reco-idx="${idx}"><span class="icon">bolt</span>${t('Simulate this action')}</button>
                </div>
            `;
        });
        const others = cards.length - 1;
        container.innerHTML = sanitizeRichHtml(cards[0] + (others
            ? `<details class="reco-more"><summary>${plural(others, '{0} other option', '{0} other options')}</summary><div class="reco-list">${cards.slice(1).join('')}</div></details>`
            : ''));

        container.querySelectorAll('.reco-apply-btn').forEach((button) => {
            button.addEventListener('click', () => applyRecommendation(Number(button.dataset.recoIdx)));
        });
    } catch (err) {
        if (requestSeq === recommendationRequestSeq) showNote(t('Recommendations unavailable: {0}', err?.message || t('Unknown error')));
    }
}

/** "20 → 3 (0 to 8)": the range follows when the two ends differ. */
function daysText({ daysBefore, daysAfter, daysRange }) {
    const range = daysRange && daysRange[0] !== daysRange[1] ? ` (${t('{0} to {1}', ...daysRange)})` : '';
    return `${daysBefore} → ${daysAfter}${range}`;
}

function getRecoIcon(actionId) {
    const icons = {
        downtilt: 'cell_tower',
        uptilt_facing: 'cell_tower',
        tilt_power: 'tune',
        interband_balancing: 'sync_alt',
        neighbour_offload: 'sync_alt',
        add_band: 'add_circle',
        add_sector: 'settings_input_antenna',
        new_site: 'add_location_alt',
    };
    return icons[actionId] || 'lightbulb';
}

function applyRecommendation(idx) {
    const recommendation = state.currentRecommendations?.[idx];
    const actionSelect = document.getElementById('action-select');
    if (!recommendation || !actionSelect) return;
    actionSelect.value = recommendation.actionId;
    buildActionParamsUI(recommendation.actionId, recommendation.setting);
    showSection('action-panel');
    runSimulation(recommendation.cellName, recommendation.actionId);
}
