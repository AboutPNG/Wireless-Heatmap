-- ArubaPlan — PostgreSQL / PostGIS schema
--
-- The application creates these tables automatically (SQLAlchemy, backend/app/db/models.py).
-- This file is the equivalent hand-written DDL for DBAs, migrations review and BI tooling.
--
-- Design
--   * projects.document / project_revisions.document hold the canonical design document
--     (JSONB, see backend/app/sim/model.py). Every save creates an immutable revision and
--     bumps projects.version (optimistic concurrency: PUT ...?expected_version=N → 409 on conflict).
--   * Spatial entities are materialised into PostGIS tables on every save so they can be
--     queried with SQL. Geometry is in local floor metres (SRID 0, origin = plan top-left,
--     +y down); floors.offset_* aligns floors within a building.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE organizations (
    id          varchar(64) PRIMARY KEY,
    name        varchar(200) NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
    id                 varchar(64) PRIMARY KEY,
    org_id             varchar(64) REFERENCES organizations(id),
    name               varchar(300) NOT NULL,
    customer           jsonb NOT NULL DEFAULT '{}'::jsonb,
    regulatory_domain  varchar(16) NOT NULL DEFAULT 'US',
    design_profile     varchar(32) NOT NULL DEFAULT 'data',
    version            integer NOT NULL DEFAULT 0,
    document           jsonb NOT NULL,
    ap_count           integer NOT NULL DEFAULT 0,
    floor_count        integer NOT NULL DEFAULT 0,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    deleted_at         timestamptz
);
CREATE INDEX ix_projects_name ON projects (name);
CREATE INDEX ix_projects_live ON projects (updated_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE project_revisions (
    id          serial PRIMARY KEY,
    project_id  varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    version     integer NOT NULL,
    document    jsonb NOT NULL,
    message     varchar(500) NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, version)
);
CREATE INDEX ix_project_revisions_project ON project_revisions (project_id);

CREATE TABLE buildings (
    id          varchar(64) NOT NULL,
    project_id  varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        varchar(200) NOT NULL,
    address     text NOT NULL DEFAULT '',
    PRIMARY KEY (id, project_id)
);

CREATE TABLE floors (
    id              varchar(64) NOT NULL,
    project_id      varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    building_id     varchar(64) NOT NULL,
    name            varchar(200) NOT NULL,
    level           integer NOT NULL DEFAULT 0,
    elevation_m     double precision NOT NULL DEFAULT 0,
    floor_height_m  double precision NOT NULL DEFAULT 3.5,
    scale_m_per_px  double precision NOT NULL,
    width_m         double precision NOT NULL,
    depth_m         double precision NOT NULL,
    image_asset_id  varchar(64),
    outdoor         boolean NOT NULL DEFAULT false,
    footprint       geometry(POLYGON, 0),
    PRIMARY KEY (id, project_id)
);

CREATE TABLE walls (
    id           varchar(64) NOT NULL,
    project_id   varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor_id     varchar(64) NOT NULL,
    material_id  varchar(64) NOT NULL,
    layers       jsonb NOT NULL DEFAULT '[]'::jsonb,
    bottom_m     double precision NOT NULL DEFAULT 0,
    top_m        double precision,
    geom         geometry(LINESTRING, 0),
    PRIMARY KEY (id, project_id)
);
CREATE INDEX ix_walls_floor ON walls (floor_id);
CREATE INDEX ix_walls_geom ON walls USING gist (geom);

CREATE TABLE obstacles (
    id           varchar(64) NOT NULL,
    project_id   varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor_id     varchar(64) NOT NULL,
    name         varchar(200) NOT NULL DEFAULT '',
    material_id  varchar(64) NOT NULL,
    mode         varchar(16) NOT NULL DEFAULT 'edges',   -- edges | volume (dB/m)
    geom         geometry(POLYGON, 0),
    PRIMARY KEY (id, project_id)
);
CREATE INDEX ix_obstacles_floor ON obstacles (floor_id);
CREATE INDEX ix_obstacles_geom ON obstacles USING gist (geom);

CREATE TABLE zones (
    id          varchar(64) NOT NULL,
    project_id  varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor_id    varchar(64) NOT NULL,
    name        varchar(200) NOT NULL DEFAULT '',
    kind        varchar(16) NOT NULL,                     -- coverage | exclusion | no_ap
    profile     varchar(32),
    geom        geometry(POLYGON, 0),
    PRIMARY KEY (id, project_id)
);
CREATE INDEX ix_zones_floor ON zones (floor_id);
CREATE INDEX ix_zones_geom ON zones USING gist (geom);

CREATE TABLE rooms (
    id                  varchar(64) NOT NULL,
    project_id          varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor_id            varchar(64) NOT NULL,
    name                varchar(200) NOT NULL,
    people              integer NOT NULL DEFAULT 0,
    devices_per_person  double precision NOT NULL DEFAULT 1,
    client_mix          jsonb NOT NULL DEFAULT '{}'::jsonb,
    app_profile         varchar(32) NOT NULL DEFAULT 'web',
    active_ratio        double precision NOT NULL DEFAULT 0.5,
    geom                geometry(POLYGON, 0),
    PRIMARY KEY (id, project_id)
);
CREATE INDEX ix_rooms_floor ON rooms (floor_id);
CREATE INDEX ix_rooms_geom ON rooms USING gist (geom);

CREATE TABLE access_points (
    id              varchar(64) NOT NULL,
    project_id      varchar(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor_id        varchar(64) NOT NULL,
    name            varchar(100) NOT NULL,
    model_id        varchar(32) NOT NULL,
    mount_height_m  double precision NOT NULL,
    azimuth_deg     double precision NOT NULL DEFAULT 0,
    mounting        varchar(16) NOT NULL,
    radios          jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{slot, band, channel, width, tx_power_dbm, enabled, mode}]
    geom            geometry(POINT, 0),
    PRIMARY KEY (id, project_id)
);
CREATE INDEX ix_access_points_floor ON access_points (floor_id);
CREATE INDEX ix_access_points_model ON access_points (model_id);
CREATE INDEX ix_ap_project_model ON access_points (project_id, model_id);
CREATE INDEX ix_access_points_geom ON access_points USING gist (geom);

-- Organisation-level library customisation
CREATE TABLE ap_models (
    id           varchar(64) NOT NULL,
    org_id       varchar(64) NOT NULL DEFAULT 'default',
    data         jsonb NOT NULL,            -- full model (custom) or partial override (built-in)
    is_override  boolean NOT NULL DEFAULT false,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, org_id)
);

CREATE TABLE materials (
    id      varchar(64) NOT NULL,
    org_id  varchar(64) NOT NULL DEFAULT 'default',
    data    jsonb NOT NULL,
    PRIMARY KEY (id, org_id)
);

-- Uploaded floor plans and generated files (bytes live on disk / object storage, keyed by sha256)
CREATE TABLE assets (
    id          varchar(64) PRIMARY KEY,
    project_id  varchar(64),
    filename    varchar(300) NOT NULL,
    mime        varchar(100) NOT NULL,
    size        integer NOT NULL,
    sha256      varchar(64) NOT NULL,
    width_px    integer,
    height_px   integer,
    meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_assets_project ON assets (project_id);
CREATE INDEX ix_assets_sha256 ON assets (sha256);

CREATE TABLE sim_jobs (
    id               varchar(64) PRIMARY KEY,
    project_id       varchar(64) NOT NULL,
    project_version  integer NOT NULL,
    kind             varchar(32) NOT NULL,      -- placement | channels | power | report
    status           varchar(16) NOT NULL DEFAULT 'queued',
    params           jsonb NOT NULL DEFAULT '{}'::jsonb,
    result           jsonb,
    error            text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    finished_at      timestamptz
);
CREATE INDEX ix_sim_jobs_project ON sim_jobs (project_id);

CREATE TABLE reports (
    id               varchar(64) PRIMARY KEY,
    project_id       varchar(64) NOT NULL,
    project_version  integer NOT NULL,
    format           varchar(8) NOT NULL,       -- pdf | docx | xlsx
    asset_id         varchar(64) NOT NULL,
    options          jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_reports_project ON reports (project_id);

-- ---------------------------------------------------------------------------
-- Example queries
-- ---------------------------------------------------------------------------
-- AP bill of materials across every live project:
--   SELECT a.model_id, count(*) FROM access_points a JOIN projects p ON p.id = a.project_id
--   WHERE p.deleted_at IS NULL GROUP BY a.model_id ORDER BY 2 DESC;
--
-- APs closer than 3 m to each other on the same floor:
--   SELECT a.name, b.name, ST_Distance(a.geom, b.geom) AS m
--   FROM access_points a JOIN access_points b
--     ON a.project_id = b.project_id AND a.floor_id = b.floor_id AND a.id < b.id
--   WHERE ST_DWithin(a.geom, b.geom, 3.0);
--
-- Rooms without an AP inside them (high-density education design check):
--   SELECT r.name FROM rooms r
--   WHERE NOT EXISTS (SELECT 1 FROM access_points a WHERE a.project_id = r.project_id
--                     AND a.floor_id = r.floor_id AND ST_Contains(r.geom, a.geom));
