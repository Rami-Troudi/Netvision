// Line icons for the console, drawn inline so that no icon font is downloaded.
// Markup keeps the original icon names: <span class="icon">close</span>.
const P = {
    cell_tower: '<path d="M12 11v10M8.5 21h7M12 11l-3 10M12 11l3 10"/><circle cx="12" cy="9" r="1.6"/><path d="M7.8 13.2a6 6 0 0 1 0-8.4M16.2 4.8a6 6 0 0 1 0 8.4M5 16A10 10 0 0 1 5 2M19 2a10 10 0 0 1 0 14"/>',
    analytics: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
    query_stats: '<path d="M3 17l5-6 4 3 5-8"/><path d="M3 21h18M17 6h4v4"/>',
    upload_file: '<path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 16v4h16v-4"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7M20 3v5h-5"/>',
    fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
    open_in_full: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>',
    chevron_left: '<path d="M15 5l-7 7 7 7"/>',
    chevron_right: '<path d="M9 5l7 7-7 7"/>',
    expand_less: '<path d="M5 15l7-7 7 7"/>',
    expand_more: '<path d="M5 9l7 7 7-7"/>',
    play_arrow: '<path d="M7 4l13 8-13 8z" fill="currentColor"/>',
    pause: '<path d="M8 4v16M16 4v16" stroke-width="4"/>',
    warning: '<path d="M12 3L2 20h20zM12 10v5M12 17v1"/>',
    error: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16v1"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/>',
    trending_up: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
    trending_down: '<path d="M3 7l6 6 4-4 8 8M15 17h6v-6"/>',
    check: '<path d="M4 12l6 6L20 6"/>',
    check_circle: '<circle cx="12" cy="12" r="9"/><path d="M7.5 12.5l3 3 6-7"/>',
    speed: '<path d="M4 18a9 9 0 1 1 16 0M12 14l4-5"/><circle cx="12" cy="14" r="1.4"/>',
    assessment: '<path d="M4 4h16v16H4zM8 16v-4M12 16V8M16 16v-6"/>',
    close: '<path d="M5 5l14 14M19 5L5 19"/>',
    lightbulb: '<path d="M9 18h6M10 21h4M8.5 15a6.5 6.5 0 1 1 7 0v3h-7z"/>',
    engineering: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"/>',
    add_location_alt: '<path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11zM12 7v6M9 10h6"/>',
    filter_alt: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
    restart_alt: '<path d="M4 12a8 8 0 1 0 2.4-5.7M4 3v5h5"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>',
    keyboard: '<path d="M2 6h20v12H2zM6 10h1M10 10h1M14 10h1M18 10h0M7 14h10"/>',
    data_object: '<path d="M9 4H7v6l-2 2 2 2v6h2M15 4h2v6l2 2-2 2v6h-2"/>',
    table_chart: '<path d="M3 4h18v16H3zM3 10h18M10 10v10"/>',
    description: '<path d="M6 3h8l5 5v13H6zM14 3v5h5M9 13h7M9 17h7"/>',
    attach_file: '<path d="M18 9l-7.5 7.5a2.5 2.5 0 0 1-3.5-3.5L15 5a4 4 0 0 1 5.500 5.500L12 19a5.500 5.500 0 0 1-8-8l7-7"/>',
    exit_to_app: '<path d="M10 4H4v16h6M9 12h12M16 7l5 5-5 5"/>',
    bolt: '<path d="M13 2L5 14h6l-1 8 8-12h-6z"/>',
    edit: '<path d="M4 20l1-5L16 4l4 4L9 19z"/>',
    arrow_back: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
    save: '<path d="M4 4h13l3 3v13H4zM8 4v5h7V4M8 20v-6h8v6"/>',
    rule: '<path d="M4 7l2 2 4-4M4 17l2 2 4-4M14 7h6M14 17h6"/>',
    map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14"/>',
    hourglass_top: '<path d="M6 3h12M6 21h12M7 3c0 5 10 7 10 18M17 3c0 5-10 7-10 18"/>',
    dns: '<path d="M4 4h16v7H4zM4 13h16v7H4zM8 7.500h1M8 16.500h1"/>',
    tune: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    sync_alt: '<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4"/>',
    straighten: '<path d="M3 15L15 3l6 6L9 21zM7 11l2.500 2.500M10.500 7.500L13 10M14 4l2.500 2.500"/>',
    select_area: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M11 4h2M11 20h2M4 11v2M20 11v2"/>',
    bookmark: '<path d="M6 3h12v18l-6-5-6 5z"/>',
    photo_camera: '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.500"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1"/>',
    add_circle: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    settings_input_antenna: '<circle cx="12" cy="10" r="2"/><path d="M12 12v9M8 21h8M7 15a7 7 0 0 1 0-10M17 5a7 7 0 0 1 0 10"/>',
};

function draw(root) {
    root.querySelectorAll('.icon').forEach((el) => {
        const name = el.textContent.trim();
        if (!name) return; // already drawn
        el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${P[name] || P.info}</svg>`;
        el.setAttribute('aria-hidden', 'true');
    });
}

/** Draws every icon under `root`, now and whenever the console rewrites its markup. */
export function installIcons(root) {
    draw(root);
    new MutationObserver(() => draw(root)).observe(root, { childList: true, subtree: true });
}
