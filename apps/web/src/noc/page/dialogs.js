// Dialogs, short messages and choices kept in the browser.
import { announce, dialogClosed, dialogOpened } from '../panels';
import { updateAnalyticsCharts } from './charts';
import { toggleMapFullscreen } from './map';
import { state } from './state';

export function showNotification(message, type = 'info') {
    const existing = document.querySelector('.notification-toast');
    if (existing) existing.remove();
    
    const toast = document.createElement('div');
    toast.className = `notification-toast notification-${type}`;
    if (type === 'error') toast.setAttribute('role', 'alert');
    else announce(String(message ?? ''));
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = type === 'success' ? 'check_circle' : type === 'error' ? 'error' : 'info';
    const text = document.createElement('span');
    text.textContent = String(message ?? '');
    toast.appendChild(icon);
    toast.appendChild(text);
    document.body.appendChild(toast);
    
    setTimeout(() => toast.classList.add('show'), 10);
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

export function toggleModal(id, show) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.toggle('hidden', !show);
    if (show) dialogOpened(modal);
    else dialogClosed(modal);
    if (id === 'analytics-modal') {
        state.analyticsModalOpen = !!show;
        if (state.analyticsModalOpen) {
            updateAnalyticsCharts(state.filteredPointFeatures);
        }
    }
}

// Storage can be blocked; the default then applies.
export function readPreference(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}

export function writePreference(key, value) {
    try { localStorage.setItem(key, value); } catch { /* kept for this page only */ }
}

/** False when there was nothing to close. */
export function closeTopModal() {
    const open = document.querySelector('.modal-overlay:not(.hidden)');
    if (open) toggleModal(open.id, false);
    else if (state.workbench?.escape()) return true;
    else if (document.body.classList.contains('map-fullscreen')) toggleMapFullscreen();
    else return false;
    return true;
}
