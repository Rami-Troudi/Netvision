// Cells as map features, coloured by the day shown.
import { dayProperties } from '../cellModel';
import { setNetworkShapes } from '../networkLayers';
import { api, CONFIG, state } from './state';

export function getCellStatus(obs) {
    if (!obs) return 'no-data';
    if (obs.congested) return 'congested';
    if (obs.cqi !== null && obs.cqi !== undefined && obs.cqi < CONFIG.CQI_THRESHOLD) return 'poor-cqi';
    if (obs.load === null) return 'no-data';
    if (obs.load === 0) return 'idle';
    if (obs.load >= 70) return 'high-load';
    return 'normal';
}

function calculateCellRadius(band, ta) {
    let baseRadius = CONFIG.BAND_RADIUS[band] || CONFIG.DEFAULT_RADIUS_METERS;
    const taMetersRaw = Number(ta) * CONFIG.TA_TO_METERS;
    if (Number.isFinite(taMetersRaw) && taMetersRaw > 0) {
        // Blend static band footprint with live TA so radius changes stay visible but stable.
        const blended = baseRadius * 0.55 + taMetersRaw * 0.9;
        baseRadius = Math.round(blended / 10) * 10;
    }
    return Math.max(CONFIG.MIN_RADIUS, Math.min(CONFIG.MAX_RADIUS, baseRadius));
}

function getObservationTA(obs) {
    const taCandidate = obs?.ta ?? obs?.timing_advance ?? obs?.avg_ta ?? obs?.ta_avg ?? null;
    const ta = Number(taCandidate);
    return Number.isFinite(ta) ? ta : null;
}

/** Site and sector from the network inventory. */
function cellIdentity(cellName) {
    const info = state.baseline[cellName];
    return { siteName: info?.site_id ?? cellName, antenna: info?.sector ?? '', cellNum: 0 };
}

export function getLivePointProperties(mapFeature) {
    const featureId = Number(mapFeature?.id ?? mapFeature?.properties?.id);
    if (!Number.isInteger(featureId) || featureId < 0 || featureId >= state.pointFeatures.length) {
        return mapFeature?.properties || {};
    }
    return state.pointFeatures[featureId]?.properties || mapFeature?.properties || {};
}

export function computeSiteLiveStats(site) {
    let totalCells = 0;
    let congestedCells = 0;
    let lowCQI = 0;
    let avgLoad = 0;
    let avgCQI = 0;
    let loadCount = 0;
    let cqiCount = 0;

    Object.values(site.antennas).forEach(ant => {
        ant.cells.forEach(cell => {
            totalCells++;
            const obs = state.currentObservations[cell.cellName];
            if (obs) {
                if (obs.congested) congestedCells++;
                if (obs.cqi !== null && obs.cqi < CONFIG.CQI_THRESHOLD) lowCQI++;
                if (obs.load !== null && obs.load !== undefined) {
                    avgLoad += obs.load;
                    loadCount++;
                }
                if (obs.cqi !== null && obs.cqi !== undefined) {
                    avgCQI += obs.cqi;
                    cqiCount++;
                }
            }
        });
    });

    return {
        totalCells,
        congestedCells,
        lowCQI,
        avgLoad: loadCount ? avgLoad / loadCount : null,
        avgCQI: cqiCount ? avgCQI / cqiCount : null
    };
}

export function buildFeaturesForTime() {
    const pointFeatures = [];
    const sectorFeatures = [];
    state.cellGeometryMeta = {};
    
    let index = 0;
    for (const [cellName, baseInfo] of Object.entries(state.baseline)) {
        const center = [baseInfo.longitude, baseInfo.latitude];
        const azimuth = baseInfo.azimuth || 0;
        const band = baseInfo.frequency_band;
        const { siteName, antenna, cellNum } = cellIdentity(cellName);
        const radius = calculateCellRadius(band, null);
        state.cellGeometryMeta[cellName] = {
            center,
            azimuth,
            radius,
            band,
            siteName,
            antenna,
            cellNum
        };
        
        pointFeatures.push({
            type: 'Feature',
            id: index,
            properties: {
                id: index,
                cell_name: cellName,
                site_name: siteName,
                antenna_id: antenna,
                cell_num: cellNum,
                site_label: baseInfo.site_label,
                place: baseInfo.place || '',
                days_congested: baseInfo.days_congested ?? null,
                days_observed: baseInfo.days_observed ?? null,
                status: 'no-data',
                color: CONFIG.COLORS.NO_DATA,
                opacity: 0.4,
                load: null,
                congested: false,
                issue_type: 'Normal',
                root_cause: '-',
                severity: 0,
                health_score: 100,
                throughput: null,
                cqi: null,
                has_low_cqi: false,
                active_users: null,
                rrc_users: null,
                traffic: null,
                traffic_loss_ue: 0,
                traffic_loss_gb: 0,
                ta: null,
                dynamic_radius_supported: true,
                signal_power: null,
                band,
                azimuth,
                localcell_id: baseInfo.localcell_id,
                duplex: baseInfo.cell_technology || 'FDD'
            },
            geometry: { type: 'Point', coordinates: center }
        });
        
        sectorFeatures.push({
            type: 'Feature',
            id: index,
            properties: {
                id: index,
                cell_name: cellName,
                site_name: siteName,
                antenna_id: antenna,
                site_label: baseInfo.site_label,
                status: 'no-data',
                color: CONFIG.COLORS.NO_DATA,
                opacity: 0.4,
                load: null,
                cqi: null,
                has_low_cqi: false,
                congested: false,
                band,
                azimuth,
                radius,
                dynamic_radius_supported: true,
                severity: 0,
                issue_type: 'Normal'
            },
            geometry: null
        });
        
        index++;
    }
    
    setNetworkShapes(state.cellGeometryMeta);
    return { pointFeatures, sectorFeatures };
}

/** Sector length follows the timing advance measured on the day shown. */
function syncSectorRadius(observations = {}) {
    state.sectorFeatures.forEach((feature) => {
        const name = feature.properties.cell_name;
        const meta = state.cellGeometryMeta[name];
        if (meta) meta.radius = calculateCellRadius(meta.band, getObservationTA(observations[name]));
    });
}

/** Puts the observations of the day shown on every cell. */
export function updateFeaturesForTime(observations = {}) {
    state.pointFeatures.forEach((point, i) => {
        const day = dayProperties(observations[point.properties.cell_name], CONFIG.CQI_THRESHOLD, CONFIG.COLORS);
        Object.assign(point.properties, day);
        // The month's loss of a cell stays the same on a day without a measurement.
        if (day.status === 'no-data' && !observations[point.properties.cell_name]) {
            const cell = state.baseline[point.properties.cell_name];
            point.properties.traffic_loss_ue = cell?.lost_users_month ?? 0;
            point.properties.traffic_loss_gb = cell?.lost_gb_month ?? 0;
        }
        const { status, color, load, cqi, has_low_cqi, congested, severity, issue_type, dynamic_radius_supported } = day;
        Object.assign(state.sectorFeatures[i].properties, { status, color, load, cqi, has_low_cqi, congested, severity, issue_type, dynamic_radius_supported });
    });
    syncSectorRadius(observations);
    factsCache.points = null;
}

export let factsCache = { observations: null, points: null, facts: [], byName: new Map() };

/** One plain record per cell for the day shown. */
export function cellFacts() {
    if (factsCache.observations === state.currentObservations && factsCache.points === state.pointFeatures) return factsCache.facts;
    const facts = state.pointFeatures.map(({ properties: p, geometry }) => ({
        key: p.cell_name,
        site: p.site_name,
        siteName: p.site_label || p.site_name,
        place: p.place,
        band: p.band,
        technology: state.baseline[p.cell_name]?.technology || p.duplex,
        lon: geometry.coordinates[0],
        lat: geometry.coordinates[1],
        load: p.load,
        throughput: p.throughput,
        users: p.active_users,
        cqi: p.cqi,
        congested: Boolean(p.congested),
        status: p.status,
        health: p.health_score,
        daysCongested: p.days_congested,
        daysObserved: p.days_observed,
        lostUe: state.baseline[p.cell_name]?.lost_users_month || 0,
        lostGb: state.baseline[p.cell_name]?.lost_gb_month || 0,
        rec: api.recommendations.get(p.cell_name) || null,
    }));
    factsCache = { observations: state.currentObservations, points: state.pointFeatures, facts, byName: new Map(facts.map((c) => [c.key, c])) };
    return facts;
}
