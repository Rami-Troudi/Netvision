/** Page of the NOC console: header, timeline, left stats, map, right tools, dialogs. */
export const consoleMarkup = `
<!-- Header -->
<header class="header">
    <div class="header-left">
        <div class="logo">
            <span class="logo-mark" aria-hidden="true"><span class="icon">cell_tower</span></span>
            <h1 class="logo-text">NetVision</h1>
        </div>
        <span class="header-subtitle">NOC Live Operations Console</span>
    </div>
    <div class="header-center">
        <span class="data-badge" id="data-badge" hidden>Synthetic data</span>
    </div>
    <div class="header-right">
        <button class="btn-icon" id="btn-analytics" title="Analytics Panel (A)" aria-label="Analytics Panel">
            <span class="icon">analytics</span>
        </button>
        <button class="btn-icon" id="btn-explore" title="Data Exploration (D)" aria-label="Data Exploration">
            <span class="icon">query_stats</span>
        </button>
        <button class="btn-icon" id="btn-import" title="Import CSV (I)" aria-label="Import CSV">
            <span class="icon">upload_file</span>
        </button>
        <button class="btn-icon" id="btn-export" title="Export Data (E)" aria-label="Export Data">
            <span class="icon">download</span>
        </button>
        <button class="btn-icon" id="btn-refresh" title="Refresh Data (Ctrl+R)" aria-label="Refresh Data">
            <span class="icon">refresh</span>
        </button>
        <button class="btn-icon" id="btn-fullscreen-app" title="Toggle Fullscreen (F11)" aria-label="Toggle Fullscreen">
            <span class="icon">fullscreen</span>
        </button>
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
        <button class="sidebar-toggle sidebar-toggle-left" id="toggle-left" title="Collapse or open this panel" aria-label="Left panel" aria-expanded="true" aria-controls="sidebar-left">
            <span class="icon">chevron_left</span>
        </button>

        <div class="scope-bar" id="scope-bar" hidden>
            <nav aria-label="Area shown"><ol class="scope-path" id="scope-path"></ol></nav>
            <select id="scope-children" aria-label="Go to an area" hidden></select>
            <div id="scope-actions" hidden>
                <div class="scope-top" id="scope-top"></div>
                <div class="scope-buttons">
                    <button type="button" class="btn-secondary" id="scope-clear">Whole country</button>
                    <button type="button" class="btn-secondary" id="scope-list">List cells</button>
                    <button type="button" class="btn-secondary" id="scope-export">CSV</button>
                </div>
            </div>
        </div>

        <div class="panel stats-panel">
            <h2 class="panel-title">
                <span class="icon">analytics</span>
                Network Overview
            </h2>
            <div class="stats-grid">
                <div class="stat-card" id="stat-total">
                    <div class="stat-icon">
                        <span class="icon">cell_tower</span>
                    </div>
                    <div class="stat-content">
                        <div class="stat-value">--</div>
                        <div class="stat-label">Total Cells</div>
                    </div>
                </div>
                <div class="stat-card stat-danger" id="stat-congested">
                    <div class="stat-icon">
                        <span class="icon">warning</span>
                    </div>
                    <div class="stat-content">
                        <div class="stat-value">--</div>
                        <div class="stat-label">Congested</div>
                    </div>
                </div>
                <div class="stat-card stat-warning" id="stat-high-load">
                    <div class="stat-icon">
                        <span class="icon">trending_up</span>
                    </div>
                    <div class="stat-content">
                        <div class="stat-value">--</div>
                        <div class="stat-label">High Load</div>
                    </div>
                </div>
                <div class="stat-card stat-success" id="stat-healthy">
                    <div class="stat-icon">
                        <span class="icon">check_circle</span>
                    </div>
                    <div class="stat-content">
                        <div class="stat-value">--</div>
                        <div class="stat-label">Healthy</div>
                    </div>
                </div>
            </div>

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
        </div>

        <div class="panel">
            <h2 class="panel-title">
                <span class="icon">speed</span>
                Performance Metrics
            </h2>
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

        <div class="panel" id="network-summary-panel">
            <h2 class="panel-title">
                <span class="icon">assessment</span>
                Network Impact Summary
            </h2>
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
            <div class="summary-chart">
                <canvas id="chart-action-distribution" role="img" aria-label="Recommended Actions"></canvas>
            </div>
            <div class="summary-chart">
                <canvas id="chart-congestion-severity" role="img" aria-label="Congested Cells by Severity"></canvas>
            </div>
        </div>

        <div class="panel">
            <h2 class="panel-title">
                <span class="icon">warning</span>
                Active Alerts
                <span class="alert-badge" id="alert-count">0</span>
            </h2>
            <button type="button" class="btn-secondary worklist-open" id="btn-worklist"><span class="icon">list</span>Priority worklist</button>
            <div class="alerts-list" id="alerts-list">
                <div class="alert-placeholder">Loading...</div>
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
            <div class="legend-header">
                <h2 class="legend-title">Network Status</h2>
                <button class="legend-toggle" aria-label="Legend" aria-expanded="true" aria-controls="legend-content" id="legend-toggle">
                    <span class="icon">expand_less</span>
                </button>
            </div>
            <div class="legend-content" id="legend-content">
                <div id="context-legend"></div>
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
                            <span>High Load</span>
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
                            <span>No Data</span>
                        </div>
                    </div>
                    <div class="legend-note" id="legend-status-note">A site or sector takes the color of its worst cell. Dashes: reach of the selected cell.</div>
                </div>
            </div>
        </div>

            <!-- Cell Info Panel (shown on hover/click) -->
        <div class="cell-info-panel hidden" id="cell-info-panel">
            <div class="cell-info-header">
                <h2 id="cell-info-name">Cell Name</h2>
                <button class="cell-info-close" aria-label="Close" id="cell-info-close">
                    <span class="icon">close</span>
                </button>
            </div>
            <div class="cell-info-status-bar">
                <span class="cell-status" id="cell-status">Normal</span>
                <span class="cell-health" id="cell-health">Health: --</span>
            </div>
            <div class="cell-info-scroll">
                <section class="cell-history" id="cell-history" aria-label="Daily history"></section>
                <div class="cell-info-body" id="cell-info-body"></div>
            </div>
        </div>

        <!-- Loading Overlay -->
        <div class="loading-overlay" id="loading-overlay" role="status">
            <div class="loading-spinner"></div>
            <div class="loading-text">Loading Network Data...</div>
            <div class="loading-progress" id="loading-progress">0%</div>
        </div>
    </main>

    <!-- Right Sidebar - Filters -->
    <aside class="sidebar sidebar-right" id="sidebar-right" aria-label="Actions and filters">
        <button class="sidebar-toggle sidebar-toggle-right" id="toggle-right" title="Collapse or open this panel" aria-label="Right panel" aria-expanded="true" aria-controls="sidebar-right">
            <span class="icon">chevron_right</span>
        </button>

        <div class="panel recommendation-panel" id="recommendation-panel" data-fold="open">
            <h2 class="panel-title">
                <span class="icon">lightbulb</span>
                Recommendations
                <span class="reco-badge" id="reco-count">0</span>
            </h2>
            <div class="reco-list" id="reco-list">
                <div class="reco-placeholder">Select a cell to see its recommendations</div>
            </div>
        </div>

        <div class="panel action-panel" id="action-panel" data-fold="closed">
            <h2 class="panel-title">
                <span class="icon">engineering</span>
                Action Simulator
            </h2>
            <div class="action-field">
                <label for="action-select">Select action</label>
                <select id="action-select">
                    <option value="">-- Select an action --</option>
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
                <span class="icon">add_location_alt</span>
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
                <span class="icon">filter_alt</span>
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
                        <span>High Load</span>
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
                        <span>No Data</span>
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

        <div class="panel" id="search-panel" data-fold="open">
            <h2 class="panel-title">
                <span class="icon">search</span>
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

        <div class="panel" id="layers-panel" data-fold="closed">
            <h2 class="panel-title">
                <span class="icon">layers</span>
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

        <div class="panel shortcuts-panel" id="shortcuts-panel" data-fold="closed">
            <h2 class="panel-title">
                <span class="icon">keyboard</span>
                Shortcuts
            </h2>
            <div class="shortcuts-grid">
                <div><span class="kbd">F</span> Search</div>
                <div><span class="kbd">M</span> Map Fullscreen</div>
                <div><span class="kbd">R</span> Reset View</div>
                <div><span class="kbd">2</span> 2D View</div>
                <div><span class="kbd">3</span> 3D View</div>
                <div><span class="kbd">A</span> Analytics</div>
                <div><span class="kbd">D</span> Data Explore</div>
                <div><span class="kbd">E</span> Export</div>
                <div><span class="kbd">I</span> Import CSV</div>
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
    </aside>
</div>

<!-- Analytics Modal -->
<div class="modal-overlay hidden" id="analytics-modal">
    <div class="modal analytics-modal">
        <div class="modal-header">
            <h2>
                <span class="icon">analytics</span>
                Network Analytics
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
                <span class="icon">query_stats</span>
                Network Data Exploration
            </h2>
            <button class="modal-close" aria-label="Close" id="explore-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="modal-body">
            <div class="explore-controls">
                <div class="explore-control-group">
                    <label for="explore-duration">Time Aggregation</label>
                    <select id="explore-duration">
                        <option value="day">By Day</option>
                        <option value="week">By Week</option>
                        <option value="all">All Time (Total)</option>
                    </select>
                </div>
                <div class="explore-control-group">
                    <label for="explore-metric">Metric</label>
                    <select id="explore-metric">
                        <option value="congested">Congested Cells</option>
                        <option value="avg_load">Average Load (%)</option>
                        <option value="avg_cqi">Average CQI</option>
                        <option value="congestion_rate">Congestion Rate (%)</option>
                    </select>
                </div>
                <button class="btn-primary" id="explore-refresh">
                    <span class="icon">refresh</span>
                    Update
                </button>
            </div>
            <div class="explore-charts">
                <div class="explore-chart-card">
                    <h3 id="explore-chart-title">Daily Analysis</h3>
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
                <span class="icon">list</span>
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
                Export Data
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
                    <span>Congested Cells Only</span>
                    <small>Filtered issue data</small>
                </button>
            </div>
        </div>
    </div>
</div>

<!-- CSV Import Modal -->
<div class="modal-overlay hidden" id="import-modal">
    <div class="modal import-modal">
        <div class="modal-header">
            <h2>
                <span class="icon">upload_file</span>
                CSV Import and Field Mapping
            </h2>
            <button class="modal-close" aria-label="Close" id="import-close">
                <span class="icon">close</span>
            </button>
        </div>
        <div class="modal-body">
            <div class="import-top-row">
                <label class="btn-secondary import-file-label" for="import-csv-file">
                    <span class="icon">attach_file</span>
                    Choose CSV File
                </label>
                <input type="file" id="import-csv-file" accept=".csv,text/csv" />
                <div class="import-file-meta">
                    <div class="import-file-info" id="import-file-info">No file loaded</div>
                    <button class="btn-secondary import-reset-btn import-hidden" id="btn-import-reset">
                        <span class="icon">restart_alt</span>
                        Clear Import
                    </button>
                </div>
            </div>

            <div class="import-loading import-hidden" id="import-loading">
                <div class="import-loading-spinner"></div>
                <div class="import-loading-copy">
                    <div class="import-loading-text" id="import-loading-text">Parsing CSV, please wait...</div>
                    <div class="import-loading-rows" id="import-loading-rows">0 rows detected</div>
                </div>
            </div>

            <div class="import-type-row">
                <div class="import-detected-pill" id="import-detected-pill">Detected Type: Awaiting file</div>
                <label class="import-type-select-wrap" for="import-type-select">
                    Import Type
                    <select id="import-type-select" class="import-type-select">
                        <option value="reference">Reference Data</option>
                        <option value="kpi">KPI Data</option>
                    </select>
                </label>
            </div>

            <div class="import-session-row">
                <div class="import-session-state" id="import-session-state">Session: Live Dataset</div>
                <label class="import-type-select-wrap" for="import-session-mode">
                    Target Session
                    <select id="import-session-mode" class="import-type-select">
                        <option value="new">Start New Import Session</option>
                        <option value="current">Use Current Import Session</option>
                    </select>
                </label>
                <button class="btn-secondary import-hidden" id="btn-import-exit-session">
                    <span class="icon">exit_to_app</span>
                    Exit Import Session
                </button>
            </div>
            <p class="import-helper" id="import-detection-reason">Upload a CSV to auto-detect format.</p>

            <div class="import-warning-banner import-hidden" id="import-crossfile-warning"></div>

            <div class="import-mode-row" id="import-mode-row">
                <label class="import-mode-toggle" for="import-strict-mode-toggle">
                    <input type="checkbox" id="import-strict-mode-toggle" />
                    <span>Strict congestion mode (use mapped Congestion Flag only)</span>
                </label>
                <p class="import-helper import-mode-helper" id="import-strict-mode-help">
                    Heuristic mode is default for KPI imports.
                </p>
            </div>

            <div class="import-profile-banner import-hidden" id="import-profile-banner">
                <div class="import-profile-copy" id="import-profile-copy"></div>
                <div class="import-profile-actions">
                    <button class="btn-primary" id="btn-import-profile-confirm">
                        <span class="icon">bolt</span>
                        Use Profile Mapping
                    </button>
                    <button class="btn-secondary" id="btn-import-profile-dismiss">
                        <span class="icon">edit</span>
                        Review Manually
                    </button>
                </div>
            </div>

            <div class="import-section" id="import-mapping-section">
                <h3>Field Mapping</h3>
                <p class="import-helper">Assign each CSV column using the dropdown in its header. Required fields are marked with *.</p>
                <div class="import-mapping-grid" id="import-mapping-grid"></div>
            </div>

            <div class="import-section" id="import-preview-section">
                <h3>Preview</h3>
                <div class="import-preview-table" id="import-preview-table"></div>
            </div>

            <div class="import-section import-hidden" id="import-summary-section">
                <h3>Pre-Import Summary</h3>
                <div class="import-summary-content" id="import-summary-content"></div>
                <div class="import-actions import-summary-actions">
                    <button class="btn-secondary" id="btn-import-back">
                        <span class="icon">arrow_back</span>
                        Back To Mapping
                    </button>
                    <button class="btn-primary" id="btn-import-confirm">
                        <span class="icon">check_circle</span>
                        Confirm Import
                    </button>
                </div>
            </div>

            <div class="import-actions" id="import-primary-actions">
                <button class="btn-secondary" id="btn-import-save-profile">
                    <span class="icon">save</span>
                    Save Mapping Profile
                </button>
                <button class="btn-primary" id="btn-apply-import">
                    <span class="icon">rule</span>
                    Review Import Summary
                </button>
            </div>
        </div>
    </div>
</div>

<!-- Short results read out by a screen reader -->
<div class="sr-only" id="noc-live" role="status"></div>`;
