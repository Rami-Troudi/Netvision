// The day bar.
import { t } from '../text';
import { refreshSiteInfoStats } from './cellCard';
import { showNotification } from './dialogs';
import { updateFeaturesForTime } from './features';
import { updateStatsUI } from './figures';
import { applyFilters } from './filters';
import { debounce } from './format';
import { updateMapData } from './map';
import { refreshDayHints } from './simulator';
import { api, CONFIG, state } from './state';

export const unifiedTimeline = {
    totalCount: 0,
    currentIndex: 0,
};

let activeSliceAbortController = null;

let activeSliceRequestId = 0;

function updateUnifiedTimeline() {
    unifiedTimeline.totalCount = state.timeIndex.length;
    unifiedTimeline.currentIndex = Math.min(
        unifiedTimeline.currentIndex,
        Math.max(0, unifiedTimeline.totalCount - 1)
    );

    const slider = document.getElementById('time-slider');
    if (slider) {
        slider.min = 0;
        slider.max = Math.max(0, unifiedTimeline.totalCount - 1);
        slider.value = unifiedTimeline.currentIndex;
        slider.disabled = unifiedTimeline.totalCount === 0;
    }

    updateSliderTrack();
    updateTimelineLabels();
    updateUnifiedTimelineControlsState();
}

function updateUnifiedTimelineControlsState() {
    const slider = document.getElementById('time-slider');
    const prevBtn = document.getElementById('time-prev');
    const nextBtn = document.getElementById('time-next');
    const playBtn = document.getElementById('time-play');

    const total = Number(unifiedTimeline.totalCount || 0);
    const hasTimeline = total > 0;
    const canStep = total > 1;
    const current = Math.max(0, Math.min(unifiedTimeline.currentIndex, Math.max(0, total - 1)));

    if (slider) {
        slider.min = 0;
        slider.max = Math.max(0, total - 1);
        slider.value = current;
        slider.disabled = !hasTimeline;
    }

    if (prevBtn instanceof HTMLButtonElement) {
        prevBtn.disabled = !canStep || current <= 0;
    }
    if (nextBtn instanceof HTMLButtonElement) {
        nextBtn.disabled = !canStep || current >= total - 1;
    }
    if (playBtn instanceof HTMLButtonElement) {
        playBtn.disabled = !canStep;
    }
}

function updateSliderTrack() {
    const trackHistorical = document.getElementById('track-historical');

    if (!trackHistorical) return;
    trackHistorical.style.width = '100%';
}

function updateTimelineLabels() {
    const startLabel = document.getElementById('time-start-label');
    const endLabel = document.getElementById('time-end-label');

    if (startLabel) {
        startLabel.textContent = state.timeIndex.length > 0
            ? state.timeIndex[0]?.timestamp || '--'
            : '--';
    }

    if (endLabel) {
        if (state.timeIndex.length > 0) {
            endLabel.textContent = state.timeIndex[state.timeIndex.length - 1]?.timestamp || '--';
        } else {
            endLabel.textContent = '--';
        }
    }
}

export async function loadUnifiedTimeSlice(index) {
    return loadUnifiedTimeSliceInternal(index, { skipIfLoading: false });
}

async function loadUnifiedTimeSliceInternal(index, options = {}) {
    const { skipIfLoading = false } = options;
    if (index < 0 || index >= unifiedTimeline.totalCount) return;

    if (skipIfLoading && state.isLoadingSlice) {
        return;
    }
    
    if (activeSliceAbortController) {
        activeSliceAbortController.abort();
    }
    activeSliceAbortController = new AbortController();
    const requestId = ++activeSliceRequestId;
    const { signal } = activeSliceAbortController;
    const stale = () => signal.aborted || requestId !== activeSliceRequestId;
    state.isLoadingSlice = true;

    try {
        unifiedTimeline.currentIndex = index;
        const shown = await showTimeSlice(state.timeIndex[index], index, signal, stale);
        if (stale()) return;
        // The slider goes back to the day still shown when the new one failed.
        if (!shown) unifiedTimeline.currentIndex = Math.max(0, Math.min(state.currentTimeIndex, unifiedTimeline.totalCount - 1));
        updateUnifiedTimelineControlsState();
        if (shown) state.workbench?.dataChanged();
    } finally {
        if (requestId === activeSliceRequestId) {
            state.isLoadingSlice = false;
        }
    }
}

/** Shows one day; the page only changes once all its data is ready. False when it could not. */
async function showTimeSlice(timeEntry, localIndex, signal, stale) {
    if (!timeEntry) return false;
    try {
        const observations = await api.loadDay(timeEntry.filename, signal);
        if (stale()) return false;

        state.currentTimeIndex = localIndex;
        state.currentObservations = observations;
        state.currentStats = timeEntry.stats || {};
        updateFeaturesForTime(observations);
        applyFilters();
        updateTimeSliderUI();
        updateStatsUI(state.currentStats);
        refreshSiteInfoStats(state.selectedSite);
        refreshDayHints(state.selectedCellName);
        return true;
    } catch (err) {
        if (err?.name === 'AbortError' || stale()) return false;
        console.error('Failed to load historical slice:', err);
        stopUnifiedPlayback();
        showNotification(t('Could not load {0}: {1}', timeEntry.timestamp, err.message), 'error');
        return false;
    }
}

function stopUnifiedPlayback() {
    if (state.playInterval) {
        clearInterval(state.playInterval);
        state.playInterval = null;
    }
    state.isPlaying = false;

    const playBtn = document.getElementById('time-play');
    const icon = playBtn?.querySelector('.icon');
    playBtn?.classList.remove('playing');
    if (icon) {
        icon.textContent = 'play_arrow';
    }
    playBtn?.setAttribute('aria-label', t('Play the days'));
}

export function setupUnifiedTimelineControls() {
    const slider = document.getElementById('time-slider');
    const prevBtn = document.getElementById('time-prev');
    const nextBtn = document.getElementById('time-next');
    const playBtn = document.getElementById('time-play');

    const debouncedLoad = debounce((val) => loadUnifiedTimeSlice(val), 100);

    slider?.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        debouncedLoad(val);
    });

    prevBtn?.addEventListener('click', () => {
        if (unifiedTimeline.currentIndex > 0) {
            loadUnifiedTimeSlice(unifiedTimeline.currentIndex - 1);
        }
    });

    nextBtn?.addEventListener('click', () => {
        if (unifiedTimeline.currentIndex < unifiedTimeline.totalCount - 1) {
            loadUnifiedTimeSlice(unifiedTimeline.currentIndex + 1);
        }
    });

    playBtn?.addEventListener('click', () => {
        if (unifiedTimeline.totalCount <= 1) {
            showNotification(t('Playing needs at least two days.'), 'info');
            return;
        }

        state.isPlaying = !state.isPlaying;
        const icon = playBtn.querySelector('.icon');
        playBtn.setAttribute('aria-label', state.isPlaying ? t('Pause') : t('Play the days'));
        
        if (state.isPlaying) {
            playBtn.classList.add('playing');
            if (icon) icon.textContent = 'pause';
            const interval = CONFIG.PLAY_INTERVAL_MS / Math.max(0.25, state.playSpeed);
            state.playInterval = setInterval(() => {
                if (state.isLoadingSlice) return;
                if (unifiedTimeline.currentIndex < unifiedTimeline.totalCount - 1) {
                    loadUnifiedTimeSliceInternal(unifiedTimeline.currentIndex + 1, { skipIfLoading: true });
                } else {
                    loadUnifiedTimeSliceInternal(0, { skipIfLoading: true });
                }
            }, interval);
        } else {
            playBtn.classList.remove('playing');
            if (icon) icon.textContent = 'play_arrow';
            clearInterval(state.playInterval);
            state.playInterval = null;
            updateMapData();
        }
    });

    updateUnifiedTimeline();
    loadUnifiedTimeSlice(Math.min(unifiedTimeline.currentIndex, Math.max(0, unifiedTimeline.totalCount - 1)));
}

function updateTimeSliderUI() {
    const label = state.timeIndex[unifiedTimeline.currentIndex]?.timestamp || '--';
    document.getElementById('time-current-label').textContent = label;
    document.getElementById('time-slider')?.setAttribute('aria-valuetext', label);
}
