"""What a simulation gives back."""

from __future__ import annotations

from dataclasses import dataclass, field


class PredictionUnavailable(Exception):
    """No prediction can be given; the message says why (shown to the user)."""


@dataclass(frozen=True)
class CellLoad:
    cell_key: str
    role: str
    """target, helper (another band of the sector) or neighbour."""
    prb_before: float
    prb_after: float | None
    """None when only a range can be given."""
    prb_after_range: tuple[float, float] | None = None


@dataclass(frozen=True)
class Prediction:
    """PRB at the busy hour, before and after an action."""

    action_id: str
    cells: list[CellLoad]
    evidence: str
    """estimate: a trained model or a load formula. physics: the radio model."""
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    """Why this result deserves extra care."""
    throughput_kbps: tuple[float, float] | None = None
    active_users: tuple[float, float] | None = None
    """Of the target, before and after; None when not predicted."""
