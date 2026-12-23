// Files made from the cells shown.
import { saveCsv, saveFile } from '../host';
import { count, t } from '../text';
import { showNotification } from './dialogs';
import { api, state } from './state';

export function exportJSON(filteredOnly = false) {
    const features = filteredOnly ? state.filteredPointFeatures : state.pointFeatures;
    saveFile('netvision-data.json', JSON.stringify(features, null, 2), 'application/json');
}

export function exportCSV(congestedOnly = false) {
    const rows = congestedOnly ? state.filteredPointFeatures.filter((f) => f.properties.congested) : state.pointFeatures;
    if (!rows.length) {
        showNotification(t('There is no cell to export here.'), 'info');
        return;
    }
    const names = rows.map((f) => f.properties.cell_name);
    const csv = api.exportCsv(names, state.timeIndex[state.currentTimeIndex]?.filename || '');
    saveCsv(congestedOnly ? 'netvision-congested.csv' : 'netvision-analysis.csv', csv);
    showNotification(t('CSV export ready: {0} cells.', count(names.length)), 'success');
}

export function simpleReport() {
    const features = state.filteredPointFeatures;
    const number = (test) => count(features.filter((f) => test(f.properties)).length);
    const lines = [
        t('NetVision report'),
        `${t('Day: {0}', state.timeIndex[state.currentTimeIndex]?.timestamp || '-')}${api.synthetic ? ` (${t('synthetic data')})` : ''}`,
        t('Cells: {0}', count(features.length)),
        t('Congested: {0}', number((p) => p.congested)),
        t('Poor CQI: {0}', number((p) => p.has_low_cqi)),
    ];
    saveFile('netvision-report.txt', lines.join('\n'), 'text/plain');
}
