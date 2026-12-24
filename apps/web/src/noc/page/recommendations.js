// The Recommendations section.
import { plural, t } from '../text';
import { renderSuggestion, showSection } from './cellCard';
import { escapeHtml, formatNumber, sanitizeRichHtml } from './format';
import { buildActionParamsUI, runSimulation } from './simulator';
import { api, state } from './state';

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
        const row = (label, value) => `<div class="sim-row"><span>${label}</span><strong>${escapeHtml(value)}</strong></div>`;
        const whole = (value) => formatNumber(value, value < 10 ? 1 : 0);

        const cards = payload.cards.map((card, idx) => `
            <div class="reco-item${idx === 0 ? ' reco-item-first' : ''}">
                <div class="reco-title">${escapeHtml(card.title)}</div>
                <div class="reco-body">${escapeHtml(card.reason)}</div>
                ${card.daysBefore === null || card.daysAfter === null ? '' : row(t('Congested days'), daysText(card))}
                ${card.gainUe === null ? '' : row(t('Gain / month'), t('{0} users, {1} GB', whole(card.gainUe), whole(card.gainGb)))}
                ${card.spills ? `<div class="action-warning">${plural(card.spills, 'Overloads {0} neighbor cell', 'Overloads {0} neighbor cells')}</div>` : ''}
                <div class="action-hint">${card.evidence === 'physics' ? t('Estimate, effect not confirmed') : t('Estimate, not verified')}</div>
                <button class="reco-apply-btn" data-reco-idx="${idx}">${t('Simulate this action')}</button>
            </div>
        `);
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

function applyRecommendation(idx) {
    const recommendation = state.currentRecommendations?.[idx];
    const actionSelect = document.getElementById('action-select');
    if (!recommendation || !actionSelect) return;
    actionSelect.value = recommendation.actionId;
    buildActionParamsUI(recommendation.actionId, recommendation.setting);
    showSection('action-panel');
    runSimulation(recommendation.cellName, recommendation.actionId);
}
