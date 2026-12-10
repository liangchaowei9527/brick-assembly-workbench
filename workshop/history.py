"""Store successful photo assemblies in a local SQLite database."""

import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path

from pydantic import BaseModel, ValidationError

from .bricks import Assembly


class HistoryUnavailable(Exception):
    """The local history database could not be read or written."""


class HistoryItem(BaseModel):
    id: int
    name: str
    createdAt: str
    partCount: int
    stepCount: int


class HistoryPage(BaseModel):
    items: list[HistoryItem]
    hasMore: bool


class PhotoHistory:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def _connection(self):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(self.path)) as connection, connection:
                connection.row_factory = sqlite3.Row
                connection.execute("""
                    CREATE TABLE IF NOT EXISTS photo_history (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        createdAt TEXT NOT NULL,
                        partCount INTEGER NOT NULL,
                        stepCount INTEGER NOT NULL,
                        assembly TEXT NOT NULL
                    )
                """)
                yield connection
        except (OSError, sqlite3.Error, ValidationError) as exc:
            raise HistoryUnavailable from exc

    def save(self, assembly: Assembly) -> None:
        created = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        with self._connection() as connection:
            connection.execute(
                """INSERT INTO photo_history (name, createdAt, partCount, stepCount, assembly)
                   VALUES (?, ?, ?, ?, ?)""",
                (assembly.name, created, len(assembly.parts), len(assembly.steps), assembly.model_dump_json()),
            )

    def list(self, limit: int, offset: int) -> HistoryPage:
        with self._connection() as connection:
            rows = connection.execute(
                """SELECT id, name, createdAt, partCount, stepCount FROM photo_history
                   ORDER BY id DESC LIMIT ? OFFSET ?""",
                (limit + 1, offset),
            ).fetchall()
            return HistoryPage(
                items=[HistoryItem.model_validate(dict(row)) for row in rows[:limit]],
                hasMore=len(rows) > limit,
            )

    def get(self, record_id: int) -> Assembly | None:
        with self._connection() as connection:
            row = connection.execute("SELECT assembly FROM photo_history WHERE id = ?", (record_id,)).fetchone()
            return Assembly.model_validate_json(row["assembly"]) if row else None

    def delete(self, record_id: int) -> bool:
        with self._connection() as connection:
            return connection.execute("DELETE FROM photo_history WHERE id = ?", (record_id,)).rowcount == 1
