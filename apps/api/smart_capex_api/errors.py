from dataclasses import dataclass


@dataclass(slots=True)
class ServiceFailure(Exception):
    service: str
    detail: str
    status_code: int = 503

    def __str__(self) -> str:
        return f"{self.service}: {self.detail}"
