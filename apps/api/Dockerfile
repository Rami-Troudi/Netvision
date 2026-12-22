FROM python:3.12.12-slim-bookworm AS base

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:0.9.30 /uv /uvx /bin/
# LightGBM needs the OpenMP runtime.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

FROM base AS test
RUN apt-get update \
    && apt-get install -y --no-install-recommends libexpat1 \
    && rm -rf /var/lib/apt/lists/*
RUN uv sync --frozen
COPY tests ./tests
CMD ["uv", "run", "--no-sync", "pytest", "-q", "tests/unit"]

FROM base AS runtime
COPY smart_capex_api ./smart_capex_api
CMD ["uv", "run", "--no-sync", "uvicorn", "smart_capex_api.main:app", "--host", "0.0.0.0", "--port", "8000"]
