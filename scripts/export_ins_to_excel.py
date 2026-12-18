#!/usr/bin/env python3
"""
Export all INS RGPH 2024 indicators, administrative hierarchies, and rollups
into a comprehensive, executive-ready multi-tab Excel workbook.
"""
import asyncio
import os
from pathlib import Path
import asyncpg
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

async def fetch_data(conn):
    # 1. Metadata / Indicators
    indicators = await conn.fetch("""
        SELECT 
            i.id,
            i.label,
            i.theme,
            i.unit,
            i.source_admin_level,
            i.reference_year,
            i.description,
            count(v.id) as record_count,
            min(v.value) as min_val,
            max(v.value) as max_val,
            avg(v.value) as avg_val,
            i.source_resource_url,
            i.source_file_sha256
        FROM stage4.ins_indicator i
        LEFT JOIN stage4.ins_value v ON v.indicator_id = i.id
        GROUP BY i.id, i.label, i.theme, i.unit, i.source_admin_level, i.reference_year, i.description, i.source_resource_url, i.source_file_sha256
        ORDER BY i.theme, i.id;
    """)

    # 2. Governorates (24 rows + rollups)
    govs = await conn.fetch("""
        WITH gov_direct AS (
            SELECT 
                admin_code,
                max(source_name) as source_name,
                max(CASE WHEN indicator_id = 'household_size_avg' THEN value END) as avg_household_size,
                max(CASE WHEN indicator_id = 'internet_usage_rate' THEN value END) as internet_usage_rate
            FROM stage4.ins_value
            WHERE source_admin_level = 'governorate'
            GROUP BY admin_code
        ),
        imada_rollups AS (
            SELECT 
                source_governorate_code as gov_code,
                count(DISTINCT admin_code) as count_imadas,
                sum(CASE WHEN indicator_id = 'population_total' THEN value END) as pop_total,
                sum(CASE WHEN indicator_id = 'male_population' THEN value END) as pop_male,
                sum(CASE WHEN indicator_id = 'female_population' THEN value END) as pop_female,
                sum(CASE WHEN indicator_id = 'population_age_0_14' THEN value END) as pop_0_14,
                sum(CASE WHEN indicator_id = 'population_age_15_64' THEN value END) as pop_15_64,
                sum(CASE WHEN indicator_id = 'population_age_65_plus' THEN value END) as pop_65_plus,
                sum(CASE WHEN indicator_id = 'households_total' THEN value END) as households,
                sum(CASE WHEN indicator_id = 'dwellings_total' THEN value END) as dwellings_tot,
                sum(CASE WHEN indicator_id = 'dwellings_occupied' THEN value END) as dwellings_occ
            FROM stage4.ins_value
            WHERE source_admin_level = 'imada'
            GROUP BY source_governorate_code
        ),
        del_rollups AS (
            SELECT 
                source_governorate_code as gov_code,
                count(DISTINCT admin_code) as count_delegations,
                avg(CASE WHEN indicator_id = 'activity_rate' THEN value END) as avg_activity_rate,
                avg(CASE WHEN indicator_id = 'unemployment_rate' THEN value END) as avg_unemployment_rate
            FROM stage4.ins_value
            WHERE source_admin_level = 'delegation'
            GROUP BY source_governorate_code
        )
        SELECT 
            g.admin_code as governorate_code,
            COALESCE(u.name_fr, g.source_name) as governorate_name_fr,
            u.name_ar as governorate_name_ar,
            d.count_delegations,
            i.count_imadas,
            i.pop_total,
            i.pop_male,
            i.pop_female,
            i.pop_0_14,
            i.pop_15_64,
            i.pop_65_plus,
            i.households,
            g.avg_household_size,
            i.dwellings_tot,
            i.dwellings_occ,
            g.internet_usage_rate,
            d.avg_activity_rate,
            d.avg_unemployment_rate
        FROM gov_direct g
        LEFT JOIN stage2.admin_unit u ON u.code = 'TN' || g.admin_code
        LEFT JOIN imada_rollups i ON i.gov_code = g.admin_code
        LEFT JOIN del_rollups d ON d.gov_code = g.admin_code
        ORDER BY g.admin_code;
    """)

    # 3. Delegations (279 rows)
    delegations = await conn.fetch("""
        WITH del_stats AS (
            SELECT 
                admin_code,
                max(source_name) as source_name,
                max(source_governorate_code) as gov_code,
                max(match_status) as match_status,
                max(CASE WHEN indicator_id = 'activity_rate' THEN value END) as activity_rate,
                max(CASE WHEN indicator_id = 'unemployment_rate' THEN value END) as unemployment_rate
            FROM stage4.ins_value
            WHERE source_admin_level = 'delegation'
            GROUP BY admin_code
        ),
        imada_rollups AS (
            SELECT 
                source_delegation_code as del_code,
                count(DISTINCT admin_code) as count_imadas,
                sum(CASE WHEN indicator_id = 'population_total' THEN value END) as pop_total,
                sum(CASE WHEN indicator_id = 'male_population' THEN value END) as pop_male,
                sum(CASE WHEN indicator_id = 'female_population' THEN value END) as pop_female,
                sum(CASE WHEN indicator_id = 'households_total' THEN value END) as households,
                sum(CASE WHEN indicator_id = 'dwellings_total' THEN value END) as dwellings_tot,
                sum(CASE WHEN indicator_id = 'dwellings_occupied' THEN value END) as dwellings_occ
            FROM stage4.ins_value
            WHERE source_admin_level = 'imada'
            GROUP BY source_delegation_code
        )
        SELECT 
            s.admin_code as delegation_code,
            COALESCE(u.name_fr, s.source_name) as delegation_name_fr,
            u.name_ar as delegation_name_ar,
            s.gov_code as governorate_code,
            g.name_fr as governorate_name_fr,
            s.activity_rate,
            s.unemployment_rate,
            COALESCE(r.count_imadas, 0) as count_imadas,
            r.pop_total,
            r.pop_male,
            r.pop_female,
            r.households,
            r.dwellings_tot,
            r.dwellings_occ,
            s.match_status
        FROM del_stats s
        LEFT JOIN stage2.admin_unit u ON u.code = 'TN' || s.admin_code
        LEFT JOIN stage2.admin_unit g ON g.code = 'TN' || s.gov_code
        LEFT JOIN imada_rollups r ON r.del_code = s.admin_code
        ORDER BY s.admin_code;
    """)

    # 4. Imadas (2,082 rows)
    imadas = await conn.fetch("""
        WITH imada_stats AS (
            SELECT 
                admin_code,
                max(source_name) as source_name,
                max(source_governorate_code) as gov_code,
                max(source_delegation_code) as del_code,
                max(match_status) as match_status,
                max(CASE WHEN indicator_id = 'population_total' THEN value END) as pop_total,
                max(CASE WHEN indicator_id = 'male_population' THEN value END) as pop_male,
                max(CASE WHEN indicator_id = 'female_population' THEN value END) as pop_female,
                max(CASE WHEN indicator_id = 'population_age_0_14' THEN value END) as pop_0_14,
                max(CASE WHEN indicator_id = 'population_age_15_64' THEN value END) as pop_15_64,
                max(CASE WHEN indicator_id = 'population_age_65_plus' THEN value END) as pop_65_plus,
                max(CASE WHEN indicator_id = 'households_total' THEN value END) as households,
                max(CASE WHEN indicator_id = 'dwellings_total' THEN value END) as dwellings_tot,
                max(CASE WHEN indicator_id = 'dwellings_occupied' THEN value END) as dwellings_occ
            FROM stage4.ins_value
            WHERE source_admin_level = 'imada'
            GROUP BY admin_code
        )
        SELECT 
            s.admin_code as imada_code,
            COALESCE(u.name_fr, s.source_name) as imada_name_fr,
            u.name_ar as imada_name_ar,
            s.del_code as delegation_code,
            d.name_fr as delegation_name_fr,
            s.gov_code as governorate_code,
            g.name_fr as governorate_name_fr,
            s.pop_total,
            s.pop_male,
            s.pop_female,
            s.pop_0_14,
            s.pop_15_64,
            s.pop_65_plus,
            s.households,
            s.dwellings_tot,
            s.dwellings_occ,
            s.match_status
        FROM imada_stats s
        LEFT JOIN stage2.admin_unit u ON u.code = 'TN' || s.admin_code
        LEFT JOIN stage2.admin_unit d ON d.code = 'TN' || s.del_code
        LEFT JOIN stage2.admin_unit g ON g.code = 'TN' || s.gov_code
        ORDER BY s.admin_code;
    """)

    # 5. Raw long format
    raw_values = await conn.fetch("""
        SELECT 
            v.indicator_id,
            i.label as indicator_label,
            i.theme,
            v.admin_code,
            v.source_admin_level as admin_level,
            v.source_governorate_code as governorate_code,
            v.source_delegation_code as delegation_code,
            COALESCE(u.name_fr, v.source_name) as admin_name_fr,
            u.name_ar as admin_name_ar,
            v.value,
            i.unit,
            v.match_status
        FROM stage4.ins_value v
        JOIN stage4.ins_indicator i ON i.id = v.indicator_id
        LEFT JOIN stage2.admin_unit u ON u.code = 'TN' || v.admin_code
        ORDER BY v.indicator_id, v.admin_code;
    """)

    return indicators, govs, delegations, imadas, raw_values

def style_header(cell, bg_color="1E293B", text_color="FFFFFF"):
    cell.font = Font(name="Segoe UI", size=11, bold=True, color=text_color)
    cell.fill = PatternFill(start_color=bg_color, end_color=bg_color, fill_type="solid")
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

def style_title(ws, title_text, subtitle_text, max_col):
    ws.row_dimensions[1].height = 36
    ws.row_dimensions[2].height = 24
    
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=max_col)
    title_cell = ws.cell(row=1, column=1, value=title_text)
    title_cell.font = Font(name="Segoe UI", size=15, bold=True, color="FFFFFF")
    title_cell.fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    title_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)

    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=max_col)
    sub_cell = ws.cell(row=2, column=1, value=subtitle_text)
    sub_cell.font = Font(name="Segoe UI", size=10, italic=True, color="CBD5E1")
    sub_cell.fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    sub_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)

def auto_fit_columns(ws, min_col=1, max_col=None, padding=3):
    if max_col is None:
        max_col = ws.max_column
    for col in range(min_col, max_col + 1):
        col_letter = get_column_letter(col)
        max_len = 0
        for row in range(3, ws.max_row + 1):
            val = ws.cell(row=row, column=col).value
            if val is not None:
                max_len = max(max_len, len(str(val)))
        ws.column_dimensions[col_letter].width = max(max_len + padding, 12)

def build_workbook(indicators, govs, delegations, imadas, raw_values):
    wb = openpyxl.Workbook()
    # Remove default sheet
    wb.remove(wb.active)

    thin_border = Border(
        left=Side(style="thin", color="E2E8F0"),
        right=Side(style="thin", color="E2E8F0"),
        top=Side(style="thin", color="E2E8F0"),
        bottom=Side(style="thin", color="E2E8F0"),
    )
    total_border = Border(
        top=Side(style="thin", color="0F172A"),
        bottom=Side(style="double", color="0F172A"),
    )
    zebra_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")

    # =========================================================================
    # SHEET 1: Sommaire & Dictionnaire des Indicateurs
    # =========================================================================
    ws_meta = wb.create_sheet(title="00_Indicateurs_Catalogue")
    ws_meta.views.sheetView[0].showGridLines = True
    style_title(
        ws_meta,
        "INS Tunisie — Recensement Général de la Population et de l'Habitat (RGPH 2024)",
        "Catalogue officiel des 13 indicateurs statistiques nationaux intégrés dans la plateforme Smart CapEx",
        8
    )

    headers_meta = [
        "Identifiant Indicateur", "Libellé Officiel", "Thématique", 
        "Niveau Territorial", "Unité de Mesure", "Nombre d'Unités",
        "Année Référence", "Description / Formule"
    ]
    ws_meta.row_dimensions[4].height = 28
    for c_idx, h in enumerate(headers_meta, 1):
        cell = ws_meta.cell(row=4, column=c_idx, value=h)
        style_header(cell, bg_color="1E3A8A")

    for r_idx, ind in enumerate(indicators, 5):
        ws_meta.row_dimensions[r_idx].height = 22
        row_data = [
            ind["id"],
            ind["label"],
            ind["theme"].capitalize(),
            ind["source_admin_level"].capitalize(),
            ind["unit"],
            ind["record_count"],
            ind["reference_year"],
            ind["description"]
        ]
        for c_idx, val in enumerate(row_data, 1):
            cell = ws_meta.cell(row=r_idx, column=c_idx, value=val)
            cell.font = Font(name="Segoe UI", size=10)
            cell.border = thin_border
            if c_idx in (1, 3, 4, 7):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx == 6:
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "#,##0"
            else:
                cell.alignment = Alignment(horizontal="left", vertical="center")
            if r_idx % 2 == 0:
                cell.fill = zebra_fill

    auto_fit_columns(ws_meta, 1, 8)
    ws_meta.freeze_panes = "A5"

    # =========================================================================
    # SHEET 2: Gouvernorats (24 Governorates)
    # =========================================================================
    ws_gov = wb.create_sheet(title="01_Gouvernorats")
    ws_gov.views.sheetView[0].showGridLines = True
    style_title(
        ws_gov,
        "Synthèse Nationale par Gouvernorat (24 Gouvernorats)",
        "Données officielles RGPH 2024 et agrégations territoriales multi-indicateurs",
        18
    )

    headers_gov = [
        "Code Gouv", "Gouvernorat (FR)", "Gouvernorat (AR)", "Nb Délégations", "Nb Secteurs",
        "Population Totale", "Hommes", "Femmes", "0–14 ans", "15–64 ans", "65+ ans",
        "Nombre de Ménages", "Taille Moyenne Ménage", "Logements Totaux", "Logements Habités",
        "Taux Usagers Internet", "Taux d'Activité Moyen", "Taux de Chômage Moyen"
    ]
    ws_gov.row_dimensions[4].height = 28
    for c_idx, h in enumerate(headers_gov, 1):
        cell = ws_gov.cell(row=4, column=c_idx, value=h)
        style_header(cell, bg_color="047857")

    start_row = 5
    for r_idx, g in enumerate(govs, start_row):
        ws_gov.row_dimensions[r_idx].height = 20
        row_vals = [
            g["governorate_code"],
            g["governorate_name_fr"],
            g["governorate_name_ar"],
            g["count_delegations"],
            g["count_imadas"],
            g["pop_total"],
            g["pop_male"],
            g["pop_female"],
            g["pop_0_14"],
            g["pop_15_64"],
            g["pop_65_plus"],
            g["households"],
            g["avg_household_size"],
            g["dwellings_tot"],
            g["dwellings_occ"],
            g["internet_usage_rate"],
            g["avg_activity_rate"],
            g["avg_unemployment_rate"]
        ]
        for c_idx, val in enumerate(row_vals, 1):
            cell = ws_gov.cell(row=r_idx, column=c_idx, value=val)
            cell.font = Font(name="Segoe UI", size=10)
            cell.border = thin_border
            if c_idx == 1:
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (2, 3):
                cell.alignment = Alignment(horizontal="left", vertical="center")
            elif c_idx in (4, 5):
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "#,##0"
            elif c_idx in range(6, 13) or c_idx in (14, 15):
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "#,##0"
            elif c_idx == 13:
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "0.0"
            elif c_idx in (16, 17, 18):
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "0.0%"
            if r_idx % 2 == 0:
                cell.fill = zebra_fill

    # Total row for governorates
    tot_row = start_row + len(govs)
    ws_gov.row_dimensions[tot_row].height = 24
    ws_gov.cell(row=tot_row, column=1, value="TOTAL")
    ws_gov.cell(row=tot_row, column=2, value="TUNISIE (TOTAL NATIONAL)")
    ws_gov.cell(row=tot_row, column=3, value="الجمهورية التونسية")
    
    # Formulas for sums
    ws_gov.cell(row=tot_row, column=4, value=f"=SUM(D{start_row}:D{tot_row-1})")
    ws_gov.cell(row=tot_row, column=5, value=f"=SUM(E{start_row}:E{tot_row-1})")
    for c in range(6, 13):
        col_let = get_column_letter(c)
        ws_gov.cell(row=tot_row, column=c, value=f"=SUM({col_let}{start_row}:{col_let}{tot_row-1})")
    # National average household size
    ws_gov.cell(row=tot_row, column=13, value=f"=AVERAGE(M{start_row}:M{tot_row-1})")
    ws_gov.cell(row=tot_row, column=14, value=f"=SUM(N{start_row}:N{tot_row-1})")
    ws_gov.cell(row=tot_row, column=15, value=f"=SUM(O{start_row}:O{tot_row-1})")
    # National average rates
    ws_gov.cell(row=tot_row, column=16, value=f"=AVERAGE(P{start_row}:P{tot_row-1})")
    ws_gov.cell(row=tot_row, column=17, value=f"=AVERAGE(Q{start_row}:Q{tot_row-1})")
    ws_gov.cell(row=tot_row, column=18, value=f"=AVERAGE(R{start_row}:R{tot_row-1})")

    for c in range(1, 19):
        cell = ws_gov.cell(row=tot_row, column=c)
        cell.font = Font(name="Segoe UI", size=10, bold=True, color="0F172A")
        cell.fill = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")
        cell.border = total_border
        if c in (4, 5) or c in range(6, 13) or c in (14, 15):
            cell.number_format = "#,##0"
        elif c == 13:
            cell.number_format = "0.0"
        elif c in (16, 17, 18):
            cell.number_format = "0.0%"

    auto_fit_columns(ws_gov, 1, 18)
    ws_gov.freeze_panes = "A5"

    # =========================================================================
    # SHEET 3: Délégations (279 Delegations)
    # =========================================================================
    ws_del = wb.create_sheet(title="02_Delegations")
    ws_del.views.sheetView[0].showGridLines = True
    style_title(
        ws_del,
        "Indicateurs par Délégation (279 Moâtamadas)",
        "Taux d'activité et chômage (RGPH 2024) et rollups démographiques communaux",
        15
    )

    headers_del = [
        "Code Délégation", "Code Gouv", "Gouvernorat", "Délégation (FR)", "Délégation (AR)",
        "Nb Secteurs", "Population Totale", "Hommes", "Femmes", "Ménages",
        "Logements Totaux", "Logements Habités", "Taux d'Activité", "Taux de Chômage", "Statut Appariement SIG"
    ]
    ws_del.row_dimensions[4].height = 28
    for c_idx, h in enumerate(headers_del, 1):
        cell = ws_del.cell(row=4, column=c_idx, value=h)
        style_header(cell, bg_color="B45309")

    for r_idx, d in enumerate(delegations, 5):
        ws_del.row_dimensions[r_idx].height = 19
        row_vals = [
            d["delegation_code"],
            d["governorate_code"],
            d["governorate_name_fr"],
            d["delegation_name_fr"],
            d["delegation_name_ar"],
            d["count_imadas"],
            d["pop_total"],
            d["pop_male"],
            d["pop_female"],
            d["households"],
            d["dwellings_tot"],
            d["dwellings_occ"],
            d["activity_rate"],
            d["unemployment_rate"],
            d["match_status"]
        ]
        for c_idx, val in enumerate(row_vals, 1):
            cell = ws_del.cell(row=r_idx, column=c_idx, value=val)
            cell.font = Font(name="Segoe UI", size=10)
            cell.border = thin_border
            if c_idx in (1, 2, 15):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (3, 4, 5):
                cell.alignment = Alignment(horizontal="left", vertical="center")
            elif c_idx in range(6, 13):
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "#,##0"
            elif c_idx in (13, 14):
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "0.0%"
            if r_idx % 2 == 0:
                cell.fill = zebra_fill

    auto_fit_columns(ws_del, 1, 15)
    ws_del.freeze_panes = "A5"

    # =========================================================================
    # SHEET 4: Secteurs / Imadas (2,082 Secteurs - Granular Master Dataset)
    # =========================================================================
    ws_ima = wb.create_sheet(title="03_Secteurs_Imadas")
    ws_ima.views.sheetView[0].showGridLines = True
    style_title(
        ws_ima,
        "Base Détaillée par Secteur / Imada (2 082 Imadas)",
        "Granularité infra-communale la plus fine du Recensement RGPH 2024 de l'INS",
        17
    )

    headers_ima = [
        "Code Imada", "Nom Imada (FR)", "Nom Imada (AR)", "Code Délégation", "Délégation (FR)",
        "Code Gouv", "Gouvernorat (FR)", "Population Totale", "Hommes", "Femmes",
        "0–14 ans", "15–64 ans", "65+ ans", "Nombre de Ménages", "Logements Totaux", "Logements Habités",
        "Statut Appariement SIG"
    ]
    ws_ima.row_dimensions[4].height = 28
    for c_idx, h in enumerate(headers_ima, 1):
        cell = ws_ima.cell(row=4, column=c_idx, value=h)
        style_header(cell, bg_color="334155")

    for r_idx, im in enumerate(imadas, 5):
        ws_ima.row_dimensions[r_idx].height = 18
        row_vals = [
            im["imada_code"],
            im["imada_name_fr"],
            im["imada_name_ar"],
            im["delegation_code"],
            im["delegation_name_fr"],
            im["governorate_code"],
            im["governorate_name_fr"],
            im["pop_total"],
            im["pop_male"],
            im["pop_female"],
            im["pop_0_14"],
            im["pop_15_64"],
            im["pop_65_plus"],
            im["households"],
            im["dwellings_tot"],
            im["dwellings_occ"],
            im["match_status"]
        ]
        for c_idx, val in enumerate(row_vals, 1):
            cell = ws_ima.cell(row=r_idx, column=c_idx, value=val)
            cell.font = Font(name="Segoe UI", size=9)
            cell.border = thin_border
            if c_idx in (1, 4, 6, 17):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (2, 3, 5, 7):
                cell.alignment = Alignment(horizontal="left", vertical="center")
            elif c_idx in range(8, 17):
                cell.alignment = Alignment(horizontal="right", vertical="center")
                cell.number_format = "#,##0"
            if r_idx % 2 == 0:
                cell.fill = zebra_fill

    auto_fit_columns(ws_ima, 1, 17)
    ws_ima.freeze_panes = "A5"

    # =========================================================================
    # SHEET 5: Données Brutes Normalisées (17,288 Records Long Format)
    # =========================================================================
    ws_raw = wb.create_sheet(title="04_Donnees_Brutes_INS")
    ws_raw.views.sheetView[0].showGridLines = True
    style_title(
        ws_raw,
        "Table Normalisée des Observations Statistiques (Format Long)",
        "17 288 lignes d'enregistrements bruts indexés avec statut d'appariement géospatial",
        12
    )

    headers_raw = [
        "Code Indicateur", "Libellé Indicateur", "Thématique", "Code Admin (INS)", "Niveau Territorial",
        "Code Gouv", "Code Délégation", "Nom Unité (FR)", "Nom Unité (AR)", "Valeur Statistique",
        "Unité", "Statut Appariement SIG"
    ]
    ws_raw.row_dimensions[4].height = 28
    for c_idx, h in enumerate(headers_raw, 1):
        cell = ws_raw.cell(row=4, column=c_idx, value=h)
        style_header(cell, bg_color="475569")

    for r_idx, rv in enumerate(raw_values, 5):
        ws_raw.row_dimensions[r_idx].height = 18
        row_vals = [
            rv["indicator_id"],
            rv["indicator_label"],
            rv["theme"],
            rv["admin_code"],
            rv["admin_level"],
            rv["governorate_code"],
            rv["delegation_code"],
            rv["admin_name_fr"],
            rv["admin_name_ar"],
            rv["value"],
            rv["unit"],
            rv["match_status"]
        ]
        for c_idx, val in enumerate(row_vals, 1):
            cell = ws_raw.cell(row=r_idx, column=c_idx, value=val)
            cell.font = Font(name="Segoe UI", size=9)
            cell.border = thin_border
            if c_idx in (1, 4, 5, 6, 7, 11, 12):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            elif c_idx in (2, 3, 8, 9):
                cell.alignment = Alignment(horizontal="left", vertical="center")
            elif c_idx == 10:
                cell.alignment = Alignment(horizontal="right", vertical="center")
                # Format based on indicator
                if "rate" in rv["indicator_id"] or rv["unit"] == "ratio":
                    cell.number_format = "0.0%"
                elif "avg" in rv["indicator_id"]:
                    cell.number_format = "0.0"
                else:
                    cell.number_format = "#,##0"
            if r_idx % 2 == 0:
                cell.fill = zebra_fill

    auto_fit_columns(ws_raw, 1, 12)
    ws_raw.freeze_panes = "A5"

    return wb

async def main():
    env_file = Path("/home/capex/projects/smart-capex-map-2/.env")
    env = {}
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
                
    password = env.get("POSTGRES_PASSWORD", "stage1_local_only")
    user = env.get("POSTGRES_USER", "smart_capex")
    db = env.get("POSTGRES_DB", "smart_capex")
    host = "172.18.0.7"
    
    conn = await asyncpg.connect(f"postgresql://{user}:{password}@{host}:5432/{db}")
    print("Fetching INS data from PostgreSQL PostGIS database...")
    indicators, govs, delegations, imadas, raw_values = await fetch_data(conn)
    await conn.close()

    print(f"Loaded: {len(indicators)} indicators, {len(govs)} governorates, {len(delegations)} delegations, {len(imadas)} imadas, {len(raw_values)} raw records.")

    print("Building executive Excel workbook...")
    wb = build_workbook(indicators, govs, delegations, imadas, raw_values)

    # Save destinations:
    # 1. Desktop / Windows accessible folder
    dest_win = Path("/mnt/c/Users/CapEx/Desktop/Smart Capex/INS_RGPH_2024_Tunisie_Statistiques_Complet.xlsx")
    # 2. Local WSL project data folder
    dest_wsl = Path("/home/capex/projects/smart-capex-map-2/data/INS_RGPH_2024_Tunisie_Statistiques_Complet.xlsx")
    dest_wsl.parent.mkdir(parents=True, exist_ok=True)
    # 3. Brain artifacts folder
    dest_brain = Path("/mnt/c/Users/CapEx/.gemini/antigravity/brain/d415b322-d381-40fe-81d7-f14c77b02a80/INS_RGPH_2024_Tunisie_Statistiques_Complet.xlsx")

    print(f"Saving to {dest_win}...")
    wb.save(dest_win)
    print(f"Saving to {dest_wsl}...")
    wb.save(dest_wsl)
    print(f"Saving to {dest_brain}...")
    wb.save(dest_brain)

    size_mb = dest_win.stat().st_size / (1024 * 1024)
    print(f"DONE! Excel workbook generated successfully ({size_mb:.2f} MB).")

if __name__ == "__main__":
    asyncio.run(main())
