"""Idempotent column-add migrations for existing databases.

`Base.metadata.create_all()` only creates tables that don't exist; it cannot
add new columns to existing tables. This module handles the small forward-only
column additions we need until we adopt Alembic properly.
"""
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from app.utils.logger import get_logger

logger = get_logger(__name__)


# Columns to ensure exist. SQL fragments are intentionally generic enough to
# work on both SQLite and PostgreSQL (the two backends this project uses).
_REQUIRED_COLUMNS: dict[str, list[tuple[str, str]]] = {
    "employees": [
        ("is_intern", "BOOLEAN NOT NULL DEFAULT 0"),
        ("intern_start_date", "DATE"),
    ],
}


def _normalize_default(dialect_name: str, ddl: str) -> str:
    """Postgres uses TRUE/FALSE rather than 0/1 for boolean defaults."""
    if dialect_name == "postgresql":
        return ddl.replace("DEFAULT 0", "DEFAULT FALSE").replace("DEFAULT 1", "DEFAULT TRUE")
    return ddl


def ensure_columns(engine: Engine) -> None:
    """Add any missing columns listed in _REQUIRED_COLUMNS."""
    inspector = inspect(engine)
    dialect = engine.dialect.name
    with engine.begin() as conn:
        for table, cols in _REQUIRED_COLUMNS.items():
            if table not in inspector.get_table_names():
                continue  # create_all() will handle a brand-new table
            existing = {c["name"] for c in inspector.get_columns(table)}
            for col_name, col_ddl in cols:
                if col_name in existing:
                    continue
                ddl = _normalize_default(dialect, col_ddl)
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {ddl}"))
                logger.info("Migration: added column %s.%s", table, col_name)
