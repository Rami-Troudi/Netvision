/** The page: header, days, figures on the left, map, actions on the right, dialogs, import and loading. Written in English; text.ts puts it in French. */
export const consoleMarkup = `
<!-- Header -->
<header class="header">
    <div class="logo">
        <span class="logo-mark" aria-hidden="true"><span class="icon">cell_tower</span></span>
        <h1 class="logo-text">NetVision</h1>
    </div>
    <div class="header-right">
        <div class="network-control">
            <button type="button" class="header-btn" id="btn-network">
                <span id="network-name">Network</span><span class="icon">expand_more</span>
            </button>
            <div class="popover network-menu" id="network-menu" hidden>
                <div class="menu-title">Network on the map</div>
                <div id="network-list"></div>
                <div class="menu-separator"></div>
                <button type="button" class="menu-item" id="btn-export">Export data</button>
                <button type="button" class="menu-item" id="btn-shortcuts">Keyboard shortcuts</button>
            </div>
        </div>
        <button type="button" class="header-btn header-btn-main" id="btn-import">
            <span class="icon">upload_file</span><span>Import data</span>
        </button>
        <div class="language" role="group" aria-label="Language">
            <button type="button" data-lang="en" lang="en" aria-label="English">EN</button>
            <button type="button" data-lang="fr" lang="fr" aria-label="Français">FR</button>
        </div>
    </div>
</header>

<!-- Time Slider Bar - Unified Timeline -->
<section class="time-slider-bar" id="time-slider-bar" aria-label="Timeline">
    <div class="time-slider-container">
        <button class="time-nav-btn" id="time-prev" title="Previous day (←)" aria-label="Previous day">
            <span class="icon">chevron_left</span>
        </button>

        <div class="time-slider-wrapper">
            <div class="slider-track" id="slider-track">
                <div class="track-historical" id="track-historical"></div>
            </div>
            <input type="range" id="time-slider" aria-label="Day" class="time-slider" min="0" max="100" value="0">
            <div class="time-slider-labels">
                <span id="time-start-label">--</span>
                <span id="time-current-label" class="time-current">--</span>
                <span id="time-end-label">--</span>
            </div>
        </div>

        <button class="time-nav-btn" id="time-next" title="Next day (→)" aria-label="Next day">
            <span class="icon">chevron_right</span>
        </button>

        <button class="time-play-btn" id="time-play" title="Play or pause (Space)" aria-label="Play the days">
            <span class="icon">play_arrow</span>
        </button>
    </div>
</section>

<!-- Main Content -->
<div class="main-container">
    <!-- Left Sidebar - Stats -->
    <aside class="sidebar sidebar-left" id="sidebar-left" aria-label="Network figures">
        <div class="scope-bar" id="scope-bar" hidden>
            <nav aria-label="Area shown" id="scope-nav" hidden><ol class="scope-path" id="scope-path"></ol></nav>
            <select id="scope-children" aria-label="Area" hidden></select>
            <div id="scope-actions" hidden>
                <div class="scope-top" id="scope-top"></div>
                <div class="scope-buttons">
                    <button type="button" class="btn-secondary" id="scope-clear">All Tunisia</button>
                    <button type="button" class="btn-secondary" id="scope-list">List cells</button>
                    <button type="button" class="btn-secondary" id="scope-export">CSV</button>
                </div>
            </div>
        </div>

        <div class="stats-panel">
            <h2 class="sr-only">Network on this day</h2>
            <div class="stats-grid">
                <div class="stat-card stat-danger" id="stat-congested">
                    <div class="stat-value">--</div>
                    <div class="stat-label">Congested</div>
                </div>
                <div class="stat-card stat-warning" id="stat-high-load">
                    <div class="stat-value">--</div>
                    <div class="stat-label">High load</div>
                </div>
                <div class="stat-card stat-success" id="stat-healthy">
                    <div class="stat-value">--</div>
                    <div class="stat-label">Healthy</div>
                </div>
                <div class="stat-card " id="stat-total">
                    <div class="stat-value">--</div>
                    <div class="stat-label">Cells</div>
                </div>
            </div>
        </div>

        <div class="panel" id="health-panel" data-fold="closed">
            <h2 class="panel-title">Health and performance</h2>
            <!-- Health Score Gauge -->
            <div class="health-gauge" id="health-gauge">
                <div class="gauge-container">
                    <svg viewBox="0 0 120 70" class="gauge-svg" aria-hidden="true">
                        <path class="gauge-bg" d="M 10 60 A 50 50 0 0 1 110 60"></path>
                        <path class="gauge-fill" id="gauge-fill" d="M 10 60 A 50 50 0 0 1 110 60"></path>
                    </svg>
                    <div class="gauge-value" id="gauge-value">--</div>
                    <div class="gauge-label">Network Health (0 to 100)</div>
                </div>
            </div>
            <div class="metric-row">
                <span class="metric-label">Avg Network Load</span>
                <span class="metric-value" id="metric-avg-load">--%</span>
            </div>
            <div class="progress-bar">
                <div class="progress-fill" id="progress-load"></div>
            </div>
            <div class="metric-row">
                <span class="metric-label">Avg Throughput</span>
                <span class="metric-value" id="metric-avg-throughput">-- Mbps</span>
            </div>
            <div class="metric-row">
                <span class="metric-label">Avg CQI (radio, 0 to 15)</span>
                <span class="metric-value" id="metric-avg-cqi">--</span>
            </div>
            <div class="metric-row">
                <span class="metric-label">Data Coverage</span>
                <span class="metric-value" id="metric-coverage">--%</span>
            </div>
        </div>

        <div class="panel" id="network-summary-panel" data-fold="closed">
            <h2 class="panel-title">Network impact</h2>
            <div class="summary-stats-grid">
                <div class="summary-stat">
                    <div class="summary-stat-value" id="summary-congestion-rate">--%</div>
                    <div class="summary-stat-label">Congestion Rate</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-stat-value" id="summary-lost-ue">--</div>
                    <div class="summary-stat-label">Users lost / month</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-stat-value" id="summary-lost-gb">--</div>
                    <div class="summary-stat-label">GB lost / month</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-stat-value" id="summary-recoverable">--</div>
                    <div class="summary-stat-label">Recoverable users / month</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-stat-value" id="summary-recoverable-gb">--</div>
                    <div class="summary-stat-label">Recoverable GB / month</div>
                </div>
                <div class="summary-stat">
                    <div class="summary-stat-value" id="summary-to-treat">--</div>
                    <div class="summary-stat-label">Cells to treat</div>
                </div>
            </div>
        </div>

        <div class="panel" id="charts-panel" data-fold="closed">
            <h2 class="panel-title">Charts</h2>
            <div class="summary-chart">
                <canvas id="chart-action-distribution" role="img" aria-label="Recommended actions"></canvas>
            </div>
            <div class="summary-chart">
                <canvas id="chart-congestion-severity" role="img" aria-label="Cells by priority"></canvas>
            </div>
            <div class="chart-buttons">
                <button type="button" class="btn-secondary" id="btn-analytics">Distributions</button>
                <button type="button" class="btn-secondary" id="btn-explore">Trends over time</button>
            </div>
        </div>

        <div class="panel" id="alerts-panel" data-fold="closed">
            <h2 class="panel-title">
                Active alerts
                <span class="alert-badge" id="alert-count">0</span>
            </h2>
            <button type="button" class="btn-secondary worklist-open" id="btn-worklist"><span class="icon">list</span>Priority worklist</button>
            <div class="alerts-list" id="alerts-list">
                <div class="alert-placeholder">Loading…</div>
            </div>
        </div>

    </aside>

    <!-- Map Container -->
    <main class="map-wrapper" id="map-wrapper">
        <div id="map"></div>

        <!-- Map Controls Overlay -->
        <div class="map-controls">
            <div class="control-group">
                <label class="control-label" for="basemap-select">Base Map</label>
                <select id="basemap-select" class="control-select">
                    <option value="streets">Streets</option>
                    <option value="satellite">Satellite</option>
                    <option value="territory">Territory</option>
                </select>
            </div>
            <div class="control-group">
                <span class="control-label">View</span>
                <div class="toggle-group" role="group" aria-label="View">
                    <button class="toggle-btn" data-view="3d" aria-pressed="false">3D</button>
                    <button class="toggle-btn active" data-view="2d" aria-pressed="true">2D</button>
                </div>
            </div>
            <div class="control-group">
                <span class="control-label">Visualization</span>
                <div class="toggle-group" role="group" aria-label="Visualization">
                    <button class="toggle-btn active" data-viz="sectors" aria-pressed="true">Sectors</button>
                    <button class="toggle-btn" data-viz="heatmap" aria-pressed="false">Heatmap</button>
                </div>
            </div>
            <div class="control-group tool-control">
                <span class="control-label">Tools</span>
                <div class="toggle-group" role="group" aria-label="Tools">
                    <button type="button" class="toggle-btn tool-btn" id="tool-measure" title="Measure" aria-label="Measure"><span class="icon">straighten</span></button>
                    <button type="button" class="toggle-btn tool-btn" id="tool-select" title="Select cells" aria-label="Select cells"><span class="icon">select_area</span></button>
                    <button type="button" class="toggle-btn tool-btn" id="tool-views" title="Saved views" aria-label="Saved views"><span class="icon">bookmark</span></button>
                    <button type="button" class="toggle-btn tool-btn" id="tool-image" title="Export map image" aria-label="Export map image"><span class="icon">photo_camera</span></button>
                </div>
                <div class="popover" id="measure-popover" hidden>
                    <button type="button" class="menu-item" data-tool="distance">Distance</button>
                    <button type="button" class="menu-item" data-tool="area">Area</button>
                </div>
                <div class="popover" id="select-popover" hidden>
                    <button type="button" class="menu-item" data-tool="rectangle">Rectangle</button>
                    <button type="button" class="menu-item" data-tool="polygon">Polygon</button>
                    <button type="button" class="menu-item" data-tool="radius">Radius</button>
                </div>
                <div class="popover" id="views-popover" hidden>
                    <form class="view-form" id="view-form">
                        <input type="text" class="action-input" id="view-name" maxlength="60" placeholder="Name of this view" aria-label="Name of this view">
                        <button type="submit" class="btn-primary">Save</button>
                    </form>
                    <div class="view-list" id="view-list"></div>
                </div>
            </div>
            <div class="map-status" id="map-status" role="status"></div>
        </div>
        <div class="map-menu" id="map-menu" role="menu" aria-label="Map actions" hidden></div>

        <!-- Fullscreen Map Toggle -->
        <button class="map-fullscreen-btn" id="btn-map-fullscreen" title="Fullscreen map (M)" aria-label="Fullscreen map" aria-pressed="false">
            <span class="icon">open_in_full</span>
        </button>

        <!-- Legend -->
        <div class="legend" id="legend">
            <div id="context-legend"></div>
            <div class="legend-content" id="legend-content" hidden>
                <div class="legend-section">
                    <div class="legend-subtitle">PRB Load (capacity used)</div>
                    <div class="legend-gradient">
                        <div class="gradient-bar"></div>
                        <div class="gradient-labels">
                            <span>0%</span>
                            <span>50%</span>
                            <span>100%</span>
                        </div>
                    </div>
                </div>
                <div class="legend-section">
                    <div class="legend-subtitle">Cell Status</div>
                    <div class="legend-items">
                        <div class="legend-item">
                            <div class="legend-color congested-pulse"></div>
                            <span>Congested</span>
                        </div>
                        <div class="legend-item">
                            <div class="legend-color status-high-load"></div>
                            <span>High load</span>
                        </div>
                        <div class="legend-item">
                            <div class="legend-color status-poor-cqi"></div>
                            <span>Poor CQI</span>
                        </div>
                        <div class="legend-item">
                            <div class="legend-color status-normal"></div>
                            <span>Healthy</span>
                        </div>
                        <div class="legend-item">
                            <div class="legend-color status-idle"></div>
                            <span>Idle</span>
                        </div>
                        <div class="legend-item">
                            <div class="legend-color status-no-data"></div>
                            <span>No data</span>
                        </div>
                    </div>
                    <div class="legend-note" id="legend-status-note">A site or sector takes the color of its worst cell. Dashes: reach of the selected cell.</div>
                </div>
            </div>
            <button type="button" class="legend-summary" id="legend-toggle" aria-expanded="false" aria-controls="legend-content" title="Show every color">
                <span class="legend-item"><span class="legend-color status-congested"></span>Congested</span>
                <span class="legend-item"><span class="legend-color status-high-load"></span>High load</span>
                <span class="legend-item"><span class="legend-color status-normal"></span>Healthy</span>
                <span class="legend-item"><span class="legend-color status-no-data"></span>No data</span>
                <span class="icon">expand_less</span>
            </button>
        </div>

        <!-- Cell card, shown on a click -->
        <section class="cell-info-panel hidden" id="cell-info-panel" aria-labelledby="cell-info-name">
            <div class="cell-info-header">
                <h2 id="cell-info-name"></h2>
                <button class="cell-info-close" aria-label="Close" id="cell-info-close">
                    <span class="icon">close</span>
                </button>
            </div>
            <div class="cell-info-place" id="cell-info-place"></div>
            <div class="cell-info-scroll">
                <div class="action-field"><label for="cell-select">Cell</label><select id="cell-select"></select></div>
                <div class="cell-history" id="cell-history" role="group" aria-label="Daily history"></div>
                <div class="cell-suggestion" id="cell-suggestion"></div>
                <button type="button" class="cell-more" id="cell-actions">Other actions<span class="icon">chevron_right</span></button>
                <details class="cell-details"><summary>Site details</summary><div id="cell-info-body"></div></details>
            </div>
        </section>
    </main>

    <!-- Right Sidebar - Filters -->
    <aside class="sidebar sidebar-right" id="sidebar-right" aria-label="Actions and filters">
        <div class="panel" id="search-panel" data-fold="closed">
            <h2 class="panel-title">
                Search
            </h2>
            <div id="search-box">
            <div class="search-container">
                <span class="icon search-icon">search</span>
                <input type="text" id="cell-search" aria-label="Search a cell, site, place or coordinates" autocomplete="off" class="search-input" placeholder="Cell, site, place, lat, lon (F)">
                <button class="search-clear hidden" aria-label="Clear the search" id="search-clear">
                    <span class="icon">close</span>
                </button>
            </div>
            <div class="search-results" id="search-results"></div>
            </div>
        </div>

        <div class="panel recommendation-panel" id="recommendation-panel" data-fold="closed">
            <h2 class="panel-title">
                Recommendations
                <span class="reco-badge" id="reco-count">0</span>
            </h2>
            <div class="reco-list" id="reco-list">
                <div class="reco-placeholder">Select a cell to see its recommendations</div>
            </div>
        </div>

        <div class="panel action-panel" id="action-panel" data-fold="closed">
            <h2 class="panel-title">
                Action Simulator
            </h2>
            <div class="action-field">
                <label for="action-select">Select action</label>
                <select id="action-select">
                    <option value="">Choose…</option>
                    <optgroup label="Short-Term (OPEX)">
                        <option value="downtilt">Tilt Adjustment</option>
                        <option value="tilt_power">Power Adjustment</option>
                        <option value="uptilt_facing">Uptilt Facing Site</option>
                        <option value="interband_balancing">Load Rebalancing</option>
                        <option value="neighbour_offload">Neighbor Offload</option>
                    </optgroup>
                    <optgroup label="Mid-Term">
                        <option value="add_band">Carrier Extension</option>
                    </optgroup>
                    <optgroup label="Long-Term (CAPEX)">
                        <option value="add_sector">Add Sector</option>
                        <option value="new_site">Add Capacity Site</option>
                    </optgroup>
                </select>
            </div>
            <div class="action-params" id="action-params"></div>
            <button class="btn-primary action-run" id="action-run">
                <span class="icon">play_arrow</span>
                Run Simulation
            </button>
            <div class="action-result" id="action-result"></div>
        </div>

        <div class="panel site-planning-panel" id="site-planning-panel" data-fold="closed">
            <h2 class="panel-title">
                Site Planning
            </h2>
            <div class="action-field">
                <span class="action-label">Selected cell</span>
                <div class="site-planning-selected-cell" id="site-planning-selected-cell">Select a cell on the map to run site planning.</div>
            </div>
            <button class="btn-primary action-run" id="site-planning-run">
                <span class="icon">play_arrow</span>
                Run Simulation
            </button>
            <div class="action-result" id="site-planning-result"></div>
        </div>

        <div class="panel" id="filter-panel" data-fold="closed">
            <h2 class="panel-title">
                Filters
            </h2>

            <div class="filter-group" role="group" aria-label="Cell Status">
                <span class="filter-label">Cell Status</span>
                <div class="checkbox-group">
                    <label class="checkbox-item">
                        <input type="checkbox" data-filter="congested" checked>
                        <span class="checkmark danger"></span>
                        <span>Congested</span>
                    </label>
                    <label class="checkbox-item">
                        <input type="checkbox" data-filter="high-load" checked>
                        <span class="checkmark warning"></span>
                        <span>High load</span>
                    </label>
                    <label class="checkbox-item">
                        <input type="checkbox" data-filter="poor-cqi" checked>
                        <span class="checkmark cqi"></span>
                        <span>Poor CQI</span>
                    </label>
                    <label class="checkbox-item">
                        <input type="checkbox" data-filter="normal" checked>
                        <span class="checkmark success"></span>
                        <span>Healthy</span>
                    </label>
                    <label class="checkbox-item">
                        <input type="checkbox" data-filter="idle" checked>
                        <span class="checkmark idle"></span>
                        <span>Idle</span>
                    </label>
                    <label class="checkbox-item">
                        <input type="checkbox" data-filter="no-data">
                        <span class="checkmark nodata"></span>
                        <span>No data</span>
                    </label>
                </div>
            </div>

            <div class="filter-group" role="group" aria-label="Issue Type">
                <span class="filter-label">Issue Type</span>
                <div class="checkbox-group" id="issue-type-filters">
                    <!-- Populated dynamically -->
                </div>
            </div>

            <div class="filter-group" role="group" aria-label="Frequency Band">
                <span class="filter-label">Frequency Band</span>
                <div class="checkbox-group" id="frequency-filters"></div>
            </div>

            <div class="filter-group">
                <span class="filter-label">Load Range: <span id="load-range-display">0% - 100%</span></span>
                <div class="range-slider">
                    <input type="range" id="load-min" aria-label="Minimum load" min="0" max="100" value="0" class="range-input">
                    <input type="range" id="load-max" aria-label="Maximum load" min="0" max="100" value="100" class="range-input">
                </div>
            </div>

            <div class="filter-group">
                <span class="filter-label">Severity: <span id="severity-range-display">0 - 100</span></span>
                <div class="range-slider">
                    <input type="range" id="severity-min" aria-label="Minimum severity" min="0" max="100" value="0" class="range-input">
                    <input type="range" id="severity-max" aria-label="Maximum severity" min="0" max="100" value="100" class="range-input">
                </div>
            </div>

            <div class="filter-actions">
                <button class="btn-primary" id="btn-apply-filters">
                    <span class="icon">filter_alt</span>
                    Apply
                </button>
                <button class="btn-secondary" id="btn-reset-filters">
                    <span class="icon">restart_alt</span>
                    Reset
                </button>
            </div>
        </div>

        <div class="panel" id="layers-panel" data-fold="closed">
            <h2 class="panel-title">
                Layers
            </h2>
            <label class="checkbox-item">
                <input type="checkbox" id="layer-sectors" checked>
                <span class="checkmark"></span>
                <span>Cell Sectors</span>
            </label>
            <label class="checkbox-item">
                <input type="checkbox" id="layer-sites" checked>
                <span class="checkmark"></span>
                <span>Site Markers</span>
            </label>
            <label class="checkbox-item">
                <input type="checkbox" id="layer-labels">
                <span class="checkmark"></span>
                <span>Site Names</span>
            </label>
            <label class="checkbox-item">
                <input type="checkbox" id="layer-rings" checked>
                <span class="checkmark"></span>
                <span>Congestion Rings</span>
            </label>
            <div class="action-field layer-field" id="boundary-field">
                <label for="boundary-mode">Boundaries</label>
                <select id="boundary-mode">
                    <option value="auto">Automatic with zoom</option>
                    <option value="governorate">Governorates</option>
                    <option value="delegation">Delegations</option>
                    <option value="imada">Imadas</option>
                    <option value="none">None</option>
                </select>
            </div>
            <div class="action-field layer-field">
                <label for="context-surface">Color the map by</label>
                <select id="context-surface"><option value="">Nothing</option></select>
            </div>
            <div class="action-field layer-field" id="context-indicator-field" hidden>
                <label for="context-indicator">Indicator</label>
                <select id="context-indicator"></select>
            </div>
            <div class="layer-field">
            <label class="checkbox-item">
                <input type="checkbox" id="context-population">
                <span class="checkmark"></span>
                <span>Population</span>
            </label>
            <label class="checkbox-item">
                <input type="checkbox" id="context-roads">
                <span class="checkmark"></span>
                <span>Roads</span>
            </label>
            <label class="checkbox-item">
                <input type="checkbox" id="context-buildings">
                <span class="checkmark"></span>
                <span>Buildings</span>
            </label>
            <label class="checkbox-item">
                <input type="checkbox" id="context-relief">
                <span class="checkmark"></span>
                <span>Relief shading</span>
            </label>
            </div>
            <div class="layer-field" id="context-opacity-field" hidden>
                <label class="filter-label" for="context-opacity">Opacity: <span id="context-opacity-value">70%</span></label>
                <div class="range-slider"><input type="range" class="range-input" id="context-opacity" min="10" max="100" step="5" value="70"></div>
            </div>
            <div class="layer-missing" id="context-missing"></div>
        </div>

    </aside>
</div>

<!-- Analytics Modal -->
<div class="modal-overlay hidden" id="analytics-modal">
    <div class="modal analytics-modal">
        <div class="modal-header">
            <h2>
                Distributions
            </h2>
            <button class="modal-close" aria-label="Close" id="analytics-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="modal-body" tabindex="0" role="region" aria-label="Charts">
            <div class="analytics-grid">
                <div class="analytics-card">
                    <h3>Issue Distribution</h3>
                    <div class="chart-box"><canvas id="chart-issues" role="img"></canvas></div>
                </div>
                <div class="analytics-card">
                    <h3>Severity Distribution</h3>
                    <div class="chart-box"><canvas id="chart-severity" role="img"></canvas></div>
                </div>
                <div class="analytics-card">
                    <h3>Cells per Band</h3>
                    <div class="chart-box"><canvas id="chart-bands" role="img"></canvas></div>
                </div>
                <div class="analytics-card">
                    <h3>Load Distribution</h3>
                    <div class="chart-box"><canvas id="chart-load" role="img"></canvas></div>
                </div>
            </div>
            <div class="analytics-summary" id="analytics-summary">
                <!-- Populated dynamically -->
            </div>
        </div>
    </div>
</div>

<!-- Data Exploration Modal -->
<div class="modal-overlay hidden" id="explore-modal">
    <div class="modal explore-modal">
        <div class="modal-header">
            <h2>
                Trends over time
            </h2>
            <button class="modal-close" aria-label="Close" id="explore-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="modal-body">
            <div class="explore-controls">
                <div class="explore-control-group">
                    <label for="explore-duration">Group</label>
                    <select id="explore-duration">
                        <option value="day">By day</option>
                        <option value="week">By day of the week</option>
                        <option value="all">All days together</option>
                    </select>
                </div>
                <div class="explore-control-group">
                    <label for="explore-metric">Metric</label>
                    <select id="explore-metric">
                        <option value="congested">Congested cells</option>
                        <option value="avg_load">Average load (%)</option>
                        <option value="avg_cqi">Average CQI</option>
                        <option value="congestion_rate">Congestion rate (%)</option>
                    </select>
                </div>
                <button class="btn-primary" id="explore-refresh">
                    <span class="icon">refresh</span>
                    Update
                </button>
            </div>
            <div class="explore-charts">
                <div class="explore-chart-card">
                    <h3 id="explore-chart-title">Per day</h3>
                    <div class="chart-box"><canvas id="chart-explore-main" role="img"></canvas></div>
                </div>
                <div class="explore-chart-card">
                    <h3>Timeline</h3>
                    <div class="chart-box"><canvas id="chart-explore-timeline" role="img"></canvas></div>
                </div>
            </div>
            <div class="explore-insights" id="explore-insights">
                <!-- Populated dynamically -->
            </div>
        </div>
    </div>
</div>

<!-- Priority worklist -->
<div class="modal-overlay hidden" id="worklist-modal">
    <div class="modal worklist-modal">
        <div class="modal-header">
            <h2>
                Priority worklist
            </h2>
            <button class="modal-close" aria-label="Close" id="worklist-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="worklist-controls">
            <div class="action-field"><label for="worklist-area">Area</label><select id="worklist-area"></select></div>
            <div class="action-field"><label for="worklist-action">Action</label><select id="worklist-action"></select></div>
            <div class="action-field"><label for="worklist-family">Type</label><select id="worklist-family"><option value="">OPEX and CAPEX</option><option value="OPEX">OPEX</option><option value="CAPEX">CAPEX</option></select></div>
            <div class="action-field"><label for="worklist-show">Show</label><select id="worklist-show"><option value="treat">Cells to treat</option><option value="all">All cells</option></select></div>
            <button type="button" class="btn-primary" id="worklist-export"><span class="icon">download</span>CSV</button>
        </div>
        <div class="worklist-count" id="worklist-count" role="status"></div>
        <div class="modal-body worklist-body">
            <table class="worklist">
                <thead><tr><th class="num">Rank</th><th>Cell</th><th class="num">Load</th><th class="num">Congested days</th><th>Action</th><th>Type</th><th class="num">Users lost / month</th><th class="num">Users recovered / month</th><th class="num">GB recovered / month</th></tr></thead>
                <tbody id="worklist-rows"></tbody>
            </table>
            <div class="worklist-more" id="worklist-more"></div>
        </div>
    </div>
</div>

<!-- Export Modal -->
<div class="modal-overlay hidden" id="export-modal">
    <div class="modal export-modal">
        <div class="modal-header">
            <h2>
                <span class="icon">download</span>
                Export data
            </h2>
            <button class="modal-close" aria-label="Close" id="export-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="modal-body">
            <div class="export-options">
                <button class="export-btn" id="export-json">
                    <span class="icon">data_object</span>
                    <span>Export JSON</span>
                    <small>Full data with all metrics</small>
                </button>
                <button class="export-btn" id="export-csv">
                    <span class="icon">table_chart</span>
                    <span>Export CSV</span>
                    <small>Spreadsheet compatible</small>
                </button>
                <button class="export-btn" id="export-report">
                    <span class="icon">description</span>
                    <span>Generate Report</span>
                    <small>Summary with insights</small>
                </button>
                <button class="export-btn" id="export-congested">
                    <span class="icon">warning</span>
                    <span>Congested cells only</span>
                    <small>Filtered issue data</small>
                </button>
            </div>
        </div>
    </div>
</div>

<!-- Keyboard shortcuts -->
<div class="modal-overlay hidden" id="shortcuts-modal">
    <div class="modal shortcuts-modal">
        <div class="modal-header">
            <h2>Keyboard shortcuts</h2>
            <button class="modal-close" aria-label="Close" id="shortcuts-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="modal-body">
            <div class="shortcuts-grid">
                <div><span class="kbd">F</span> Search</div>
                <div><span class="kbd">M</span> Map Fullscreen</div>
                <div><span class="kbd">R</span> Reset View</div>
                <div><span class="kbd">2</span> 2D View</div>
                <div><span class="kbd">3</span> 3D View</div>
                <div><span class="kbd">A</span> Distributions</div>
                <div><span class="kbd">D</span> Trends over time</div>
                <div><span class="kbd">E</span> Export</div>
                <div><span class="kbd">I</span> Import data</div>
                <div><span class="kbd">← →</span> Day</div>
                <div><span class="kbd">Space</span> Play</div>
                <div><span class="kbd">Esc</span> Close</div>
            </div>
            <label class="checkbox-item">
                <input type="checkbox" id="single-key-shortcuts" checked>
                <span class="checkmark"></span>
                <span>Use single-key shortcuts</span>
            </label>
        </div>
    </div>
</div>

<!-- Import page -->
<section class="import-page" id="import-page" aria-labelledby="import-title" hidden></section>

<!-- Loading screen -->
<div class="loading-overlay" id="loading-overlay" role="status">
    <span class="logo-mark" aria-hidden="true"><span class="icon">cell_tower</span></span>
    <p class="loading-title">NetVision</p>
    <p class="loading-subtitle">Digital twin of the radio network</p>
    <div class="loading-bar"><div id="loading-fill"></div></div>
    <ol class="loading-steps" id="loading-steps">
        <li data-step="cells">Sites and cells</li>
        <li data-step="days">KPIs</li>
        <li data-step="map">Map and areas</li>
    </ol>
    <div class="loading-failed" id="loading-failed" hidden>
        <p class="loading-text">The network data could not be loaded.</p>
        <p id="loading-progress"></p>
        <div class="loading-buttons">
            <button type="button" class="btn-primary" id="btn-refresh">Try again</button>
            <button type="button" class="btn-secondary" id="btn-loading-import">Import data</button>
        </div>
    </div>
</div>

<!-- Short results read out by a screen reader -->
<div class="sr-only" id="noc-live" role="status"></div>`;
