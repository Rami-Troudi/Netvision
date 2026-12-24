FROM python:3.12.12-slim-bookworm AS packages
COPY --from=ghcr.io/astral-sh/uv:0.9.30 /uv /bin/
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-cache

FROM python:3.12.12-slim-bookworm
ENV PATH=/app/.venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN useradd --system --uid 10001 netvision \
    && install -d -o netvision /var/lib/netvision-import
COPY --from=packages /app/.venv .venv
COPY netvision netvision
USER netvision
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=12 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2)"]
CMD ["uvicorn", "netvision.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
