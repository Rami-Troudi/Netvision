// Numbers and text for the page.
import { decimal, percent, t } from '../text';

export function debounce(fn, wait) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), wait);
    };
}

export function formatNumber(num, decimals = 1) {
    if (num === null || num === undefined) return t('N/A');
    return decimal(Number(num), decimals);
}

export const formatPercent = (value) => (value === null || value === undefined ? t('N/A') : percent(Number(value), 1));

export function formatThroughput(kbps) {
    if (kbps === null || kbps === undefined) return t('N/A');
    if (kbps >= 1000) return `${decimal(kbps / 1000)} Mbps`;
    return `${kbps.toFixed(0)} kbps`;
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function sanitizeRichHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html ?? '');
    template.content.querySelectorAll('script, iframe, object, embed').forEach(el => el.remove());
    template.content.querySelectorAll('*').forEach(el => {
        Array.from(el.attributes).forEach(attr => {
            const name = attr.name.toLowerCase();
            const value = attr.value || '';
            if (name.startsWith('on')) {
                el.removeAttribute(attr.name);
            } else if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(value)) {
                el.removeAttribute(attr.name);
            }
        });
    });
    return template.innerHTML;
}

export const signedNumber = (value, decimals = 1) => `${value > 0 ? '+' : ''}${formatNumber(value, decimals)}`;
