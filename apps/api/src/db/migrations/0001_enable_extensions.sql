-- Phase 1: Enable required PostgreSQL extensions for vector search and geospatial queries.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS postgis;
