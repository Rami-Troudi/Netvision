// The CSV file of the whole network on the day shown.
import { saveCsv } from '../host';
import { count, t } from '../text';
import { showNotification } from './dialogs';
import { api, state } from './state';

export function exportCSV() {
    const names = state.pointFeatures.map((f) => f.properties.cell_name);
    if (!names.length) return;
    saveCsv('netvision-analysis.csv', api.exportCsv(names, state.timeIndex[state.currentTimeIndex]?.filename || ''));
    showNotification(t('CSV export ready: {0} cells.', count(names.length)), 'success');
}
