"""Accent-tolerant and typo-tolerant ranking for administrative search."""

import unicodedata
from collections.abc import Iterable, Mapping
from difflib import SequenceMatcher
from typing import Any


def normalize_admin_search(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value.casefold())
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def rank_admin_rows(
    rows: Iterable[Mapping[str, Any]],
    query: str,
    limit: int = 25,
) -> list[Mapping[str, Any]]:
    normalized_query = normalize_admin_search(query.strip())
    if not normalized_query:
        return []

    ranked: list[tuple[tuple[int, int, float, str], Mapping[str, Any]]] = []
    for row in rows:
        code = normalize_admin_search(str(row.get("code") or ""))
        name_fr = normalize_admin_search(str(row.get("name_fr") or ""))
        name_ar = normalize_admin_search(str(row.get("name_ar") or ""))
        candidates = (code, name_fr, name_ar)
        if normalized_query in code or normalized_query in name_fr or normalized_query in name_ar:
            exact_rank = 0 if normalized_query == code else 1 if normalized_query == name_fr else 2
            match_rank = 0 if normalized_query == code or normalized_query == name_fr else 1
            similarity = 1.0
        else:
            similarity = max(
                SequenceMatcher(None, normalized_query, candidate).ratio()
                for candidate in candidates
                if candidate
            ) if any(candidates) else 0.0
            if similarity < 0.45:
                continue
            exact_rank = 3
            match_rank = 2

        ranked.append(((exact_rank, match_rank, -similarity, str(row.get("name_fr") or "")), row))

    ranked.sort(key=lambda item: item[0])
    return [row for _, row in ranked[:limit]]
