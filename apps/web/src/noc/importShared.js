// Shared by the page and its worker: site of an imported cell, figures of a
// day, and merging several files of one import session.

/** "DEMO_01_a2" -> site DEMO_01, antenna a, cell 2. Other names are their own site. */
export function parseCellName(cellName) {
  const name = String(cellName ?? '').trim()
  const parts = name.split('_')
  if (parts.length < 3) return { siteName: name, antenna: '', cellNum: 0 }
  const siteName = `${parts[0]}_${parts[1]}`
  const suffix = parts.slice(2).join('_')
  const match = suffix.match(/^([a-zA-Z]+)(\d+)$/)
  return match
    ? { siteName, antenna: match[1].toLowerCase(), cellNum: Number.parseInt(match[2], 10) }
    : { siteName, antenna: suffix.toLowerCase(), cellNum: 0 }
}

/** Averages only count the cells that have the measurement. */
export function observationStats(observations) {
  const rows = Object.values(observations || {})
  const round = (value) => Number(value.toFixed(2))
  const mean = (key) => {
    const values = rows.map((obs) => obs?.[key]).filter((value) => Number.isFinite(value))
    return values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0
  }
  const congested = rows.filter((obs) => obs?.congested).length
  return {
    cells_observed: rows.length,
    congested,
    congestion_rate: rows.length ? round((congested / rows.length) * 100) : 0,
    avg_load: mean('load'),
    avg_throughput: mean('throughput'),
    avg_cqi: mean('cqi'),
  }
}

/** The only slice of a session that has a cell list but no KPI file yet. */
export const REFERENCE_SLICE = 'Reference import snapshot'

/**
 * Two files may cover the same hours with other cells: their cells are put
 * together, and the later file wins for a cell that both have.
 */
export function mergeSlices(existing, incoming) {
  const merged = new Map(existing.map((slice) => [slice.timestamp, slice]))
  for (const slice of incoming) {
    const known = merged.get(slice.timestamp)
    const observations = { ...known?.observations, ...slice.observations }
    merged.set(slice.timestamp, known ? { timestamp: slice.timestamp, observations, stats: observationStats(observations) } : slice)
  }
  const slices = [...merged.values()]
  const measured = slices.filter((slice) => slice.timestamp !== REFERENCE_SLICE)
  return measured.length ? measured : slices
}
