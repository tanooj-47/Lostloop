# PostgreSQL 16 with both pgvector and PostGIS extensions pre-installed.
# Base image already includes PostgreSQL 16 and the pgvector extension.
FROM pgvector/pgvector:pg16

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        postgresql-16-postgis-3 \
        postgresql-16-postgis-3-scripts \
    && rm -rf /var/lib/apt/lists/*
