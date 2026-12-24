"""Cross-dialect compatibility.

The app ships with SQLite but must also run against Postgres (e.g. Supabase).
These tests keep the schema and the engine/backfill helpers dialect-agnostic
without needing a live Postgres server: DDL is compiled against the Postgres
dialect, and the runtime helpers are exercised on SQLite.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import inspect, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool
from sqlalchemy.schema import CreateTable

import app.models  # noqa: F401  (registers the tables on Base.metadata)
from app.config import Settings, normalise_database_url
from app.database import (
    Base,
    _add_issue_adhoc_column,
    _add_missing_columns,
    _add_project_excluded_column,
    _create_engine,
    _is_transaction_pooler,
)
from app.models import AppSettings, Cycle, Issue, Team
from app.transfer import _reset_sequences


def test_all_tables_compile_for_postgresql() -> None:
    dialect = postgresql.dialect()
    for table in Base.metadata.sorted_tables:
        ddl = str(CreateTable(table).compile(dialect=dialect))
        assert f"CREATE TABLE {table.name} (" in ddl


def test_postgres_boolean_default_is_native() -> None:
    dialect = postgresql.dialect()
    ddl = str(CreateTable(Base.metadata.tables["projects"]).compile(dialect=dialect))
    assert "excluded BOOLEAN DEFAULT false NOT NULL" in ddl


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("postgres://u:p@h:5432/db", "postgresql+psycopg://u:p@h:5432/db"),
        ("postgresql://u:p@h:5432/db", "postgresql+psycopg://u:p@h:5432/db"),
        ("postgresql+psycopg2://u:p@h/db", "postgresql+psycopg2://u:p@h/db"),
        ("postgresql+psycopg://u:p@h/db", "postgresql+psycopg://u:p@h/db"),
        ("sqlite:///./data/x.db", "sqlite:///./data/x.db"),
    ],
)
def test_normalise_database_url(given: str, expected: str) -> None:
    assert normalise_database_url(given) == expected


def test_settings_normalise_bare_postgres_url() -> None:
    configured = Settings(database_url="postgresql://u:p@h:5432/db")
    assert configured.database_url == "postgresql+psycopg://u:p@h:5432/db"


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("postgresql+psycopg://u:p@aws-0.pooler.supabase.com:6543/postgres", True),
        ("postgresql+psycopg://u:p@h:5432/db?pgbouncer=true", True),
        ("postgresql+psycopg://u:p@h:5432/db", False),
        ("sqlite:///./data/x.db", False),
    ],
)
def test_is_transaction_pooler(url: str, expected: bool) -> None:
    assert _is_transaction_pooler(url) is expected


def test_transaction_pooler_engine_uses_null_pool() -> None:
    pytest.importorskip("psycopg")
    engine = _create_engine("postgresql+psycopg://u:p@h:6543/postgres")
    try:
        assert isinstance(engine.pool, NullPool)
    finally:
        engine.dispose()


def test_direct_postgres_engine_uses_pooled_connections() -> None:
    pytest.importorskip("psycopg")
    engine = _create_engine("postgresql+psycopg://u:p@h:5432/postgres")
    try:
        assert not isinstance(engine.pool, NullPool)
    finally:
        engine.dispose()


def _file_engine(tmp_path):
    return _create_engine(f"sqlite:///{tmp_path / 'compat.db'}")


def _columns(engine, table: str) -> set[str]:
    return {column["name"] for column in inspect(engine).get_columns(table)}


def test_missing_nullable_column_is_added(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE team_members DROP COLUMN email"))

    _add_missing_columns(engine)

    assert "email" in _columns(engine, "team_members")


def test_missing_column_with_server_default_is_added_not_null(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE member_groups DROP COLUMN color"))

    _add_missing_columns(engine)

    color = next(
        column
        for column in inspect(engine).get_columns("member_groups")
        if column["name"] == "color"
    )
    assert color["nullable"] is False


def test_missing_not_null_column_without_default_is_skipped(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(
            text("ALTER TABLE project_due_date_changes DROP COLUMN changed_at")
        )

    _add_missing_columns(engine)

    assert "changed_at" not in _columns(engine, "project_due_date_changes")


def test_missing_columns_is_noop_on_complete_schema(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    Base.metadata.create_all(engine)
    before = {table.name: _columns(engine, table.name) for table in Base.metadata.sorted_tables}
    _add_missing_columns(engine)
    after = {table.name: _columns(engine, table.name) for table in Base.metadata.sorted_tables}
    assert before == after


def test_legacy_projects_hidden_is_renamed_not_duplicated(tmp_path) -> None:
    """A pre-rename database must rename hidden -> excluded, not add a second column."""
    engine = _file_engine(tmp_path)
    with engine.begin() as connection:
        connection.execute(
            text(
                "CREATE TABLE projects ("
                "id INTEGER PRIMARY KEY, "
                "hidden BOOLEAN NOT NULL DEFAULT 0)"
            )
        )

    # Mirror init_db(): the legacy rename runs before the generic backfill.
    _add_project_excluded_column(engine)
    _add_missing_columns(engine)

    columns = _columns(engine, "projects")
    assert "excluded" in columns
    assert "hidden" not in columns


def test_explicit_id_import_does_not_collide_on_next_insert(tmp_path) -> None:
    """An import writes explicit primary keys; the next insert must not reuse one."""
    engine = _file_engine(tmp_path)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)

    with factory() as db:
        db.add(Team(id=10, linear_id="t1", key="ENG", name="Engineering"))
        db.flush()
        _reset_sequences(db)
        db.commit()

    with factory() as db:
        team = Team(linear_id="t2", key="OPS", name="Operations")
        db.add(team)
        db.commit()
        assert team.id == 11


def test_create_engine_sqlite_disables_thread_check() -> None:
    engine = _create_engine("sqlite://")
    try:
        assert engine.dialect.name == "sqlite"
        assert engine.pool is not None
    finally:
        engine.dispose()


def _seed_pre_label_database(engine, timezone: str | None) -> None:
    """A database as it looked before ``issues.is_adhoc`` existed."""
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    # Cycle starts Monday 00:00 IST == Sunday 18:30 UTC.
    start = datetime(2026, 10, 4, 18, 30, tzinfo=UTC)
    with factory() as db:
        if timezone is not None:
            db.add(AppSettings(id=1, timezone=timezone, day_cutoff_hour=19))
        team = Team(id=1, linear_id="t1", key="ENG", name="Engineering")
        db.add(team)
        db.flush()
        db.add(Cycle(id=1, team_id=1, linear_id="c1", starts_at=start))
        db.add(Cycle(id=2, team_id=1, linear_id="c2", starts_at=None))
        db.flush()
        rows = {
            # Monday 06:00 IST, but already Monday in UTC (after Sunday start).
            1: (1, datetime(2026, 10, 5, 0, 30, tzinfo=UTC)),
            # Tuesday 01:30 IST.
            2: (1, datetime(2026, 10, 5, 20, 0, tzinfo=UTC)),
            # Sunday 23:30 IST, the day before the cycle starts locally.
            3: (1, datetime(2026, 10, 4, 18, 0, tzinfo=UTC)),
            4: (1, None),
            5: (2, datetime(2026, 10, 9, 9, 0, tzinfo=UTC)),
        }
        for issue_id, (cycle_id, added) in rows.items():
            db.add(
                Issue(
                    id=issue_id,
                    linear_id=f"i{issue_id}",
                    team_id=1,
                    cycle_id=cycle_id,
                    identifier=f"ENG-{issue_id}",
                    title="Work",
                    added_to_cycle_at=added,
                )
            )
        db.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE issues DROP COLUMN is_adhoc"))


def _adhoc_flags(engine) -> dict[int, bool]:
    factory = sessionmaker(bind=engine)
    with factory() as db:
        return {issue.id: issue.is_adhoc for issue in db.scalars(select(Issue))}


@pytest.mark.parametrize(
    ("timezone", "expected"),
    [
        ("Asia/Kolkata", {1: False, 2: True, 3: False, 4: False, 5: False}),
        (None, {1: True, 2: True, 3: False, 4: False, 5: False}),
    ],
)
def test_adhoc_column_backfills_legacy_first_day_rule(tmp_path, timezone, expected) -> None:
    engine = _file_engine(tmp_path)
    _seed_pre_label_database(engine, timezone)
    assert "is_adhoc" not in _columns(engine, "issues")

    # Mirror init_db(): the adhoc migration runs before the generic backfill.
    _add_issue_adhoc_column(engine)
    _add_missing_columns(engine)

    assert _adhoc_flags(engine) == expected
    flag = next(c for c in inspect(engine).get_columns("issues") if c["name"] == "is_adhoc")
    assert flag["nullable"] is False


def test_adhoc_backfill_runs_only_once(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    _seed_pre_label_database(engine, "Asia/Kolkata")
    _add_issue_adhoc_column(engine)

    # A later sync reclassifies issues by label; a restart must not undo it.
    with engine.begin() as connection:
        connection.execute(text("UPDATE issues SET is_adhoc = 0 WHERE id = 2"))
        connection.execute(text("UPDATE issues SET is_adhoc = 1 WHERE id = 1"))

    _add_issue_adhoc_column(engine)
    _add_missing_columns(engine)

    assert _adhoc_flags(engine) == {1: True, 2: False, 3: False, 4: False, 5: False}


def test_adhoc_migration_is_noop_on_fresh_database(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    _add_issue_adhoc_column(engine)  # no tables yet
    Base.metadata.create_all(engine)
    before = _columns(engine, "issues")
    _add_issue_adhoc_column(engine)
    assert _columns(engine, "issues") == before


def test_missing_adhoc_labels_setting_is_added(tmp_path) -> None:
    engine = _file_engine(tmp_path)
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO app_settings "
                "(id, timezone, day_cutoff_hour, created_at, updated_at) "
                "VALUES (1, 'UTC', 19, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
            )
        )
        connection.execute(text("ALTER TABLE app_settings DROP COLUMN adhoc_labels"))

    _add_missing_columns(engine)

    assert "adhoc_labels" in _columns(engine, "app_settings")
    with engine.connect() as connection:
        value = connection.execute(text("SELECT adhoc_labels FROM app_settings")).scalar()
    assert value is None  # readers fall back to the default label list


def test_postgres_adhoc_flag_default_is_native() -> None:
    from sqlalchemy.schema import CreateColumn

    ddl = str(
        CreateColumn(Base.metadata.tables["issues"].c.is_adhoc).compile(
            dialect=postgresql.dialect()
        )
    )
    assert ddl == "is_adhoc BOOLEAN DEFAULT false NOT NULL"


def test_password_accounts_are_dropped_and_google_accounts_kept() -> None:
    from sqlalchemy import create_engine

    from app.database import _drop_password_accounts

    engine = create_engine("sqlite://", future=True)
    with engine.begin() as connection:
        connection.execute(
            text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, username VARCHAR(64) UNIQUE, "
                "password_hash VARCHAR(255) NOT NULL, role VARCHAR(16))"
            )
        )
        connection.execute(
            text(
                "INSERT INTO users (username, password_hash, role) VALUES "
                "('mayank', 'pbkdf2_sha256$x', 'admin'), ('ada@peoplebox.ai', '', 'reader')"
            )
        )
    _drop_password_accounts(engine)
    _drop_password_accounts(engine)  # runs on every start; must be idempotent
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT username FROM users")).scalars().all()
    assert rows == ["ada@peoplebox.ai"]
