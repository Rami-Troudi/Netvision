import re
import unicodedata


def _normalize(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(char for char in text if not unicodedata.combining(char)).lower()
    return re.sub(r"[^a-z0-9]+", "", text)


def parse_boolean(value: object) -> bool | None:
    """Reads yes/no style flags (French or English) from imported tables."""
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    normalized = _normalize(value)
    if normalized in {"v", "yes", "y", "oui", "true", "present", "1"}:
        return True
    if normalized in {"f", "no", "n", "non", "false", "absent", "0"}:
        return False
    return None
