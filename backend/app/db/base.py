"""Database engine, session and a portable PostGIS geometry column type.

On PostgreSQL the ``Geometry`` type is a real PostGIS ``geometry(<type>, 0)``
column (local Cartesian metres per floor) written with ``ST_GeomFromGeoJSON``
and read with ``ST_AsGeoJSON``.  On SQLite (local development) the same SQL
works because identity functions with those names are registered on connect
and the column is stored as GeoJSON text.
"""
from __future__ import annotations

import json

from sqlalchemy import JSON, create_engine, event, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from sqlalchemy.types import UserDefinedType

from ..config import settings

JSONType = JSON().with_variant(JSONB(), "postgresql")


class Geometry(UserDefinedType):
    cache_ok = True

    def __init__(self, geom_type: str = "GEOMETRY", srid: int = 0):
        self.geom_type = geom_type
        self.srid = srid

    def get_col_spec(self, **kw):
        return f"geometry({self.geom_type},{self.srid})"

    def bind_expression(self, bindvalue):
        # PostGIS 3 assigns SRID 4326 to GeoJSON without a CRS; floors use local metres (SRID 0).
        return func.ST_SetSRID(func.ST_GeomFromGeoJSON(bindvalue), self.srid)

    def column_expression(self, col):
        return func.ST_AsGeoJSON(col, type_=self)

    def bind_processor(self, dialect):
        return lambda v: None if v is None else json.dumps(v)

    def result_processor(self, dialect, coltype):
        return lambda v: None if v is None else json.loads(v)


@compiles(Geometry, "sqlite")
def _geom_sqlite(type_, compiler, **kw):
    return "TEXT"


class Base(DeclarativeBase):
    pass


def _make_engine(url: str):
    if url.startswith("sqlite"):
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        eng = create_engine(url, connect_args={"check_same_thread": False}, future=True)

        @event.listens_for(eng, "connect")
        def _sqlite_fns(dbapi_conn, _):
            dbapi_conn.create_function("ST_GeomFromGeoJSON", 1, lambda s: s, deterministic=True)
            dbapi_conn.create_function("ST_AsGeoJSON", 1, lambda s: s, deterministic=True)
            dbapi_conn.create_function("ST_SetSRID", 2, lambda s, _srid: s, deterministic=True)
            dbapi_conn.execute("PRAGMA foreign_keys=ON")
            dbapi_conn.execute("PRAGMA journal_mode=WAL")
            dbapi_conn.execute("PRAGMA busy_timeout=5000")

        return eng
    return create_engine(url, pool_pre_ping=True, pool_size=10, max_overflow=20, future=True)


engine = _make_engine(settings.database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, future=True)


def init_db(retries: int = 30, delay_s: float = 2.0) -> None:
    """Create the schema. Waits for the database (containers may start before it accepts
    TCP connections) and serialises concurrent workers with a Postgres advisory lock."""
    import logging
    import time

    from sqlalchemy.exc import OperationalError

    from . import models  # noqa: F401

    log = logging.getLogger("wireless_planner.db")
    for attempt in range(1, retries + 1):
        try:
            with engine.connect() as conn:
                if engine.dialect.name == "postgresql":
                    conn.exec_driver_sql("SELECT pg_advisory_lock(727211)")
                    try:
                        conn.exec_driver_sql("CREATE EXTENSION IF NOT EXISTS postgis")
                        conn.commit()
                        Base.metadata.create_all(conn)
                        conn.commit()
                    finally:
                        conn.exec_driver_sql("SELECT pg_advisory_unlock(727211)")
                        conn.commit()
                else:
                    Base.metadata.create_all(conn)
                    conn.commit()
            return
        except OperationalError as e:
            if attempt == retries:
                raise
            log.warning("database not ready (attempt %d/%d): %s", attempt, retries, str(e).splitlines()[0])
            time.sleep(delay_s)


def get_session():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
