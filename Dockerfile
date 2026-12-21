# Multi-stage build: compile the React frontend, then serve it from the FastAPI backend.
FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY shared ./shared
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci --no-audit --no-fund
COPY frontend ./frontend
RUN cd frontend && npm run build

FROM python:3.13-slim AS app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    ARUBAPLAN_DATA_DIR=/data ARUBAPLAN_FRONTEND_DIST=/app/frontend/dist ARUBAPLAN_SHARED_DIR=/app/shared
WORKDIR /app
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY backend ./backend
COPY shared ./shared
COPY --from=web /src/frontend/dist ./frontend/dist
RUN useradd -r -u 10001 arubaplan && mkdir -p /data && chown arubaplan /data
USER arubaplan
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/api/health')"
CMD ["uvicorn", "app.main:app", "--app-dir", "/app/backend", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
