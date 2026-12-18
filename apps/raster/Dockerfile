FROM python:3.12.12-slim-bookworm AS base

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends libexpat1 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.9.30 /uv /uvx /bin/
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY smart_capex_raster ./smart_capex_raster
COPY scripts ./scripts

FROM base AS test
RUN uv sync --frozen
COPY tests ./tests
CMD ["uv", "run", "--no-sync", "pytest", "-q", "tests/unit"]

FROM base AS runtime
CMD ["uv", "run", "--no-sync", "uvicorn", "smart_capex_raster.main:app", "--host", "0.0.0.0", "--port", "8001"]
