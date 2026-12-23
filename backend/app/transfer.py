"""Shareable database snapshot: export and import everything except secrets.

The Linear API key (and the rest of ``linear_config``) stays on the machine that
owns it. ``app_settings`` (timezone, cutoff, adhoc labels) and ``issues.is_adhoc``
travel with the snapshot; a snapshot from before those columns existed imports
with the defaults (and legacy adhoc classification, see ``_upgrade_legacy_adhoc``).
Nested JSON payloads are scrubbed of common secret field names so a token that
landed in ``issues.raw`` is not copied into the file.
"""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import DateTime, delete, inspect, select, text
from sqlalchemy.orm import Session
from sqlalchemy.types import TypeDecorator

from .database import legacy_first_day_adhoc_ids, mark_issues_adhoc
from .datetime_util import parse_iso_datetime
from .models import (
    CURRENT_SCHEMA_VERSION,
    AppSettings,
    Cycle,
    CycleMembership,
    Issue,
    MemberGroup,
    Project,
    ProjectDueDateChange,
    ProjectIssue,
    ProjectStatus,
    ProjectStatusChange,
    SyncRun,
    Team,
    TeamCost,
    TeamMember,
)

EXPORT_FORMAT = "engineering-efficiency-export"
EXPORT_VERSION = 1
EXPORT_JSON_NAME = "engineering-efficiency-export.json"
# Guard against zip bombs when reading an uploaded archive.
MAX_IMPORT_UNCOMPRESSED = 50 * 1024 * 1024

# Tables that must never appear in a snapshot (secrets or local bookkeeping).
SECRET_TABLES = frozenset({"linear_config", "schema_version", "users"})
SECRET_COLUMNS = frozenset({"api_key", "password_hash"})
SECRET_JSON_KEYS = frozenset(
    {
        "api_key",
        "apiKey",
        "access_token",
        "accessToken",
        "refresh_token",
        "refreshToken",
        "token",
        "secret",
        "password",
        "authorization",
    }
)

# Insert order is FK-safe. Delete uses the reverse.
EXPORT_MODELS = (
    AppSettings,
    Team,
    Cycle,
    TeamMember,
    MemberGroup,
    TeamCost,
    Issue,
    CycleMembership,
    Project,
    ProjectIssue,
    ProjectDueDateChange,
    ProjectStatus,
    ProjectStatusChange,
    SyncRun,
)
TABLE_NAMES = tuple(model.__tablename__ for model in EXPORT_MODELS)
# Added after schema version 5 snapshots were in use; older files load without them.
OPTIONAL_TABLES = frozenset(
    {ProjectStatus.__tablename__, ProjectStatusChange.__tablename__}
)


class TransferError(ValueError):
    """The snapshot file is missing, incompatible, or not a JSON/zip we can apply."""


@dataclass(frozen=True)
class ImportResult:
    teams: int
    cycles: int
    issues: int
    members: int
    projects: int


def export_snapshot(db: Session) -> dict[str, Any]:
    """Build a JSON-ready snapshot of every shareable table."""
    tables: dict[str, list[dict[str, Any]]] = {}
    for model in EXPORT_MODELS:
        rows = db.scalars(select(model).order_by(model.id)).all()
        tables[model.__tablename__] = [_row_to_dict(row) for row in rows]
    return {
        "format": EXPORT_FORMAT,
        "version": EXPORT_VERSION,
        "schema_version": CURRENT_SCHEMA_VERSION,
        "exported_at": datetime.now(UTC).isoformat(),
        "tables": tables,
    }


def pack_export_zip(payload: dict[str, Any], json_name: str = EXPORT_JSON_NAME) -> bytes:
    """Wrap a snapshot dict in a zip that contains a single JSON file."""
    buffer = io.BytesIO()
    data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    with zipfile.ZipFile(buffer, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(json_name, data)
    return buffer.getvalue()


def decode_import_payload(raw: bytes) -> dict[str, Any]:
    """Parse an uploaded snapshot that is either JSON or a zip containing JSON."""
    if not raw:
        raise TransferError("Import file is empty.")
    if zipfile.is_zipfile(io.BytesIO(raw)):
        return _payload_from_zip(raw)
    return _loads_json_object(raw)


def import_snapshot(db: Session, payload: object) -> ImportResult:
    """Replace shareable tables with ``payload``. Leaves ``linear_config`` alone."""
    if isinstance(payload, (bytes, bytearray)):
        payload = decode_import_payload(bytes(payload))
    tables = _parse_export(payload)
    try:
        _replace_shareable(db, tables)
        _reset_sequences(db)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return ImportResult(
        teams=len(tables["teams"]),
        cycles=len(tables["cycles"]),
        issues=len(tables["issues"]),
        members=len(tables["team_members"]),
        projects=len(tables.get("projects", [])),
    )


def _loads_json_object(raw: bytes) -> dict[str, Any]:
    try:
        payload = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise TransferError("This file is not valid JSON.") from exc
    if not isinstance(payload, dict):
        raise TransferError("Import file must be a JSON object.")
    return payload


def _payload_from_zip(raw: bytes) -> dict[str, Any]:
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            names = [
                name
                for name in archive.namelist()
                if not name.endswith("/")
                and not name.startswith("__MACOSX/")
                and name.lower().endswith(".json")
            ]
            if not names:
                raise TransferError("Zip archive does not contain a JSON export.")
            chosen = next(
                (name for name in names if name.endswith(EXPORT_JSON_NAME)),
                names[0],
            )
            info = archive.getinfo(chosen)
            if info.file_size > MAX_IMPORT_UNCOMPRESSED:
                raise TransferError("Export file is too large.")
            with archive.open(chosen) as handle:
                data = handle.read(MAX_IMPORT_UNCOMPRESSED + 1)
    except zipfile.BadZipFile as exc:
        raise TransferError("This zip file could not be read.") from exc
    if len(data) > MAX_IMPORT_UNCOMPRESSED:
        raise TransferError("Export file is too large.")
    return _loads_json_object(data)


def _parse_export(payload: object) -> dict[str, list[dict[str, Any]]]:
    if not isinstance(payload, dict):
        raise TransferError("Import file must be a JSON object.")
    if payload.get("format") != EXPORT_FORMAT:
        raise TransferError("This file is not an Engineering Efficiency export.")
    if payload.get("version") != EXPORT_VERSION:
        raise TransferError(
            f"Unsupported export format version {payload.get('version')!r}."
        )
    schema_version = payload.get("schema_version")
    if schema_version != CURRENT_SCHEMA_VERSION:
        raise TransferError(
            f"This file was exported from schema version {schema_version}; "
            f"this app is on version {CURRENT_SCHEMA_VERSION}."
        )
    raw_tables = payload.get("tables")
    if not isinstance(raw_tables, dict):
        raise TransferError("Export is missing a tables object.")

    tables: dict[str, list[dict[str, Any]]] = {}
    missing = [
        name
        for name in TABLE_NAMES
        if name not in raw_tables and name not in OPTIONAL_TABLES
    ]
    if missing:
        raise TransferError(f"Export is missing tables: {', '.join(missing)}.")
    for name in TABLE_NAMES:
        rows = raw_tables.get(name, [])
        if not isinstance(rows, list):
            raise TransferError(f"Table {name} must be a list of rows.")
        parsed: list[dict[str, Any]] = []
        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                raise TransferError(f"Table {name} row {index} is not an object.")
            parsed.append(row)
        tables[name] = parsed
    return tables


def _replace_shareable(db: Session, tables: dict[str, list[dict[str, Any]]]) -> None:
    for model in reversed(EXPORT_MODELS):
        db.execute(delete(model))
    db.flush()

    for model in EXPORT_MODELS:
        for row in tables[model.__tablename__]:
            db.add(model(**_coerce_row(model, row)))
        db.flush()

    _upgrade_legacy_adhoc(db, tables["issues"])


def _upgrade_legacy_adhoc(db: Session, issue_rows: list[dict[str, Any]]) -> None:
    """Classify issues from a snapshot taken before ``issues.is_adhoc`` existed.

    Such rows would otherwise import as not adhoc and change past cycles'
    numbers. They get the same one-off legacy backfill as an upgraded database
    (see ``app.database._add_issue_adhoc_column``).
    """
    legacy_ids = [
        row["id"]
        for row in issue_rows
        if "is_adhoc" not in row and isinstance(row.get("id"), int)
    ]
    if not legacy_ids:
        return
    connection = db.connection()
    mark_issues_adhoc(connection, legacy_first_day_adhoc_ids(connection, legacy_ids))
    db.expire_all()


def _row_to_dict(row: object) -> dict[str, Any]:
    mapper = inspect(row).mapper
    payload: dict[str, Any] = {}
    for column in mapper.columns:
        if column.name in SECRET_COLUMNS:
            continue
        value = getattr(row, column.name)
        if isinstance(value, datetime):
            payload[column.name] = value.isoformat()
        else:
            payload[column.name] = _scrub(value)
    return payload


def _coerce_row(model: type, data: dict[str, Any]) -> dict[str, Any]:
    mapper = inspect(model)
    coerced: dict[str, Any] = {}
    for column in mapper.columns:
        if column.name in SECRET_COLUMNS or column.name not in data:
            continue
        value = _scrub(data[column.name])
        if value is not None and _is_datetime_column(column):
            coerced[column.name] = _parse_dt(value)
        else:
            coerced[column.name] = value
    return coerced


def _is_datetime_column(column: object) -> bool:
    typ = column.type
    if isinstance(typ, TypeDecorator):
        typ = typ.impl
    return isinstance(typ, DateTime)


def _parse_dt(value: object) -> datetime:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)
    if isinstance(value, str):
        parsed = parse_iso_datetime(value)
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC)
    raise TransferError(f"Invalid datetime value: {value!r}")


def _scrub(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: _scrub(item)
            for key, item in value.items()
            if key not in SECRET_JSON_KEYS
        }
    if isinstance(value, list):
        return [_scrub(item) for item in value]
    return value


def _reset_sequences(db: Session) -> None:
    """Advance each table's auto-increment counter past the largest imported id.

    Import inserts rows with their original, explicit primary keys. Neither
    SQLite nor Postgres moves the table's sequence when you do that, so the next
    ORM insert would reuse a low id and fail with a unique violation. This nudges
    every counter forward on the dialects we support.
    """
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        _reset_sqlite_sequences(db)
    elif dialect == "postgresql":
        _reset_postgres_sequences(db)


def _reset_sqlite_sequences(db: Session) -> None:
    exists = db.scalar(
        text("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'")
    )
    if not exists:
        return
    for model in EXPORT_MODELS:
        table = model.__tablename__
        max_id = db.scalar(text(f"SELECT MAX(id) FROM {table}")) or 0
        db.execute(text("DELETE FROM sqlite_sequence WHERE name = :name"), {"name": table})
        if max_id:
            db.execute(
                text("INSERT INTO sqlite_sequence (name, seq) VALUES (:name, :seq)"),
                {"name": table, "seq": max_id},
            )


def _reset_postgres_sequences(db: Session) -> None:
    for model in EXPORT_MODELS:
        table = model.__tablename__
        max_id = db.scalar(text(f"SELECT MAX(id) FROM {table}"))
        if max_id is None:
            continue
        # Resolve the owning sequence for an integer id column (serial or
        # identity). NULL when the column has none, in which case there is
        # nothing to advance.
        sequence = db.scalar(
            text("SELECT pg_get_serial_sequence(:table, 'id')"), {"table": table}
        )
        if sequence is None:
            continue
        db.execute(
            text("SELECT setval(:sequence, :value, true)"),
            {"sequence": sequence, "value": max_id},
        )
