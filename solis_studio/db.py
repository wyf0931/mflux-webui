"""SQLite (WAL + FTS5) 本地持久化层：无限历史、毫秒级全文检索、任务队列、自定义模型与 LoRA 注册表。"""

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

from .paths import DATA_DIR

DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_FILE = DATA_DIR / "solis.db"
LEGACY_JSON_DB = DATA_DIR / "db.json"
TERMINAL_TASK_STATUSES = {"succeeded", "failed", "cancelled"}

_db_lock = threading.RLock()
_initialized_path: Path | None = None


def _connect() -> sqlite3.Connection:
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_FILE), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def _init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS history (
            timestamp TEXT PRIMARY KEY,
            model TEXT NOT NULL DEFAULT '',
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            prompt TEXT NOT NULL DEFAULT '',
            image_path TEXT NOT NULL DEFAULT '',
            thumbnail_path TEXT DEFAULT '',
            duration REAL DEFAULT 0,
            metadata TEXT DEFAULT '{}',
            favorite INTEGER NOT NULL DEFAULT 0,
            tags TEXT NOT NULL DEFAULT '[]',
            batch_id TEXT DEFAULT NULL
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
            timestamp UNINDEXED,
            prompt,
            model,
            tags
        );

        CREATE TABLE IF NOT EXISTS generation_tasks (
            task_id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_status_created
            ON generation_tasks (status, created_at DESC);

        CREATE TABLE IF NOT EXISTS custom_models (
            repo_id TEXT PRIMARY KEY,
            source TEXT NOT NULL DEFAULT 'huggingface',
            name TEXT NOT NULL,
            family TEXT NOT NULL,
            backend TEXT NOT NULL,
            size_gb REAL NOT NULL DEFAULT 0,
            steps INTEGER NOT NULL DEFAULT 4,
            guidance REAL DEFAULT 1.0,
            scheduler TEXT DEFAULT NULL
        );

        CREATE TABLE IF NOT EXISTS loras (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL UNIQUE,
            default_scale REAL NOT NULL DEFAULT 0.8,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )


def _migrate_legacy_json(conn: sqlite3.Connection) -> None:
    """若存在旧版 TinyDB 的 db.json 且当前 history 表为空，则自动无损迁移。"""
    legacy_path = DB_FILE.parent / "db.json"
    if not legacy_path.is_file():
        return
    count = conn.execute("SELECT COUNT(*) FROM history").fetchone()[0]
    if count > 0:
        return
    try:
        raw = json.loads(legacy_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return
    history_map = raw.get("history") if isinstance(raw, dict) else None
    if isinstance(history_map, dict):
        for entry in history_map.values():
            if not isinstance(entry, dict) or not entry.get("timestamp"):
                continue
            _insert_history_row(conn, entry)
    try:
        legacy_path.rename(legacy_path.with_suffix(".json.migrated"))
    except OSError:
        pass


def _ensure_db_file() -> None:
    """兼容测试重置数据库路径后强制初始化 SQLite 表结构。"""
    global _initialized_path
    with _db_lock:
        _initialized_path = None
        conn = _ensure_initialized()
        conn.close()


def _ensure_initialized() -> sqlite3.Connection:
    global _initialized_path
    conn = _connect()
    if _initialized_path != DB_FILE:
        _init_schema(conn)
        _migrate_legacy_json(conn)
        conn.commit()
        _initialized_path = DB_FILE
    return conn


def _insert_history_row(conn: sqlite3.Connection, entry: dict[str, Any]) -> None:
    tags = entry.get("tags") if isinstance(entry.get("tags"), list) else []
    tags_json = json.dumps(tags, ensure_ascii=False)
    metadata_json = json.dumps(entry.get("metadata") or {}, ensure_ascii=False)
    conn.execute(
        """
        INSERT OR REPLACE INTO history
            (timestamp, model, width, height, prompt, image_path, thumbnail_path, duration, metadata, favorite, tags, batch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            entry["timestamp"],
            entry.get("model", ""),
            int(entry.get("width") or 0),
            int(entry.get("height") or 0),
            entry.get("prompt", ""),
            entry.get("image_path", ""),
            entry.get("thumbnail_path", ""),
            float(entry.get("duration") or 0),
            metadata_json,
            1 if entry.get("favorite") else 0,
            tags_json,
            entry.get("batch_id"),
        ),
    )
    conn.execute("DELETE FROM history_fts WHERE timestamp = ?", (entry["timestamp"],))
    conn.execute(
        "INSERT INTO history_fts (timestamp, prompt, model, tags) VALUES (?, ?, ?, ?)",
        (entry["timestamp"], entry.get("prompt", ""), entry.get("model", ""), " ".join(str(t) for t in tags)),
    )


def _row_to_history(row: sqlite3.Row) -> dict[str, Any]:
    try:
        metadata = json.loads(row["metadata"] or "{}")
    except json.JSONDecodeError:
        metadata = {}
    try:
        tags = json.loads(row["tags"] or "[]")
    except json.JSONDecodeError:
        tags = []
    return {
        "timestamp": row["timestamp"],
        "model": row["model"],
        "width": row["width"],
        "height": row["height"],
        "prompt": row["prompt"],
        "image_path": row["image_path"],
        "thumbnail_path": row["thumbnail_path"] or "",
        "duration": row["duration"],
        "metadata": metadata,
        "favorite": bool(row["favorite"]),
        "tags": tags,
        "batch_id": row["batch_id"],
    }


# --- History operations (unlimited entries + FTS5 full-text search) ---

def add_history_entry(entry: dict[str, Any]) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            _insert_history_row(conn, entry)
            conn.commit()
        finally:
            conn.close()


def get_all_history(
    *,
    q: str = "",
    model: str = "",
    favorite_only: bool = False,
    limit: int | None = None,
    offset: int = 0,
) -> list[dict[str, Any]]:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            clauses: list[str] = []
            params: list[Any] = []
            q = (q or "").strip()
            if q:
                # FTS5 前缀匹配；同时回退 LIKE 以支持中文单字与标点片段搜索。
                fts_tokens = [tok.replace('"', "") for tok in q.split() if tok.strip()]
                fts_expr = " ".join(f'"{tok}"*' for tok in fts_tokens)
                clauses.append(
                    "(h.timestamp IN (SELECT timestamp FROM history_fts WHERE history_fts MATCH ?) "
                    "OR h.prompt LIKE ? OR h.model LIKE ? OR h.tags LIKE ?)"
                )
                like_val = f"%{q}%"
                params.extend([fts_expr or '""', like_val, like_val, like_val])
            if model and model != "all":
                clauses.append("h.model = ?")
                params.append(model)
            if favorite_only:
                clauses.append("h.favorite = 1")

            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            sql = f"SELECT h.* FROM history h {where} ORDER BY h.timestamp DESC"
            if limit is not None and limit > 0:
                sql += " LIMIT ? OFFSET ?"
                params.extend([int(limit), max(0, int(offset))])
            rows = conn.execute(sql, params).fetchall()
            return [_row_to_history(row) for row in rows]
        except sqlite3.OperationalError:
            # 兜底：若 FTS 查询语法特殊字符异常，退化为安全 LIKE 查询
            like_val = f"%{q}%"
            rows = conn.execute(
                "SELECT * FROM history WHERE prompt LIKE ? OR model LIKE ? OR tags LIKE ? ORDER BY timestamp DESC",
                (like_val, like_val, like_val),
            ).fetchall()
            return [_row_to_history(row) for row in rows]
        finally:
            conn.close()


def get_history_by_timestamp(timestamp: str) -> dict[str, Any] | None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            row = conn.execute("SELECT * FROM history WHERE timestamp = ?", (timestamp,)).fetchone()
            return _row_to_history(row) if row else None
        finally:
            conn.close()


def update_history_entry(
    timestamp: str,
    *,
    favorite: bool | None = None,
    tags: list[str] | None = None,
    thumbnail_path: str | None = None,
) -> dict[str, Any] | None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            row = conn.execute("SELECT * FROM history WHERE timestamp = ?", (timestamp,)).fetchone()
            if not row:
                return None
            entry = _row_to_history(row)
            if favorite is not None:
                entry["favorite"] = bool(favorite)
            if tags is not None:
                entry["tags"] = [str(t).strip() for t in tags if str(t).strip()][:20]
            if thumbnail_path is not None:
                entry["thumbnail_path"] = thumbnail_path
            _insert_history_row(conn, entry)
            conn.commit()
            return entry
        finally:
            conn.close()


def delete_history(timestamp: str) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute("DELETE FROM history WHERE timestamp = ?", (timestamp,))
            conn.execute("DELETE FROM history_fts WHERE timestamp = ?", (timestamp,))
            conn.commit()
        finally:
            conn.close()


def clean_history() -> None:
    """移除对应原图已不存在的历史记录。"""
    with _db_lock:
        conn = _ensure_initialized()
        try:
            rows = conn.execute("SELECT timestamp, image_path FROM history").fetchall()
            missing = [row["timestamp"] for row in rows if not Path(row["image_path"] or "").exists()]
            if missing:
                placeholders = ",".join("?" for _ in missing)
                conn.execute(f"DELETE FROM history WHERE timestamp IN ({placeholders})", missing)
                conn.execute(f"DELETE FROM history_fts WHERE timestamp IN ({placeholders})", missing)
                conn.commit()
        finally:
            conn.close()


# --- Generation task operations ---

def create_generation_task(task: dict[str, Any]) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute(
                "INSERT OR REPLACE INTO generation_tasks (task_id, status, created_at, payload) VALUES (?, ?, ?, ?)",
                (task["task_id"], task["status"], task["created_at"], json.dumps(task, ensure_ascii=False)),
            )
            conn.commit()
        finally:
            conn.close()


def get_generation_task(task_id: str) -> dict[str, Any] | None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            row = conn.execute("SELECT payload FROM generation_tasks WHERE task_id = ?", (task_id,)).fetchone()
            return json.loads(row["payload"]) if row else None
        finally:
            conn.close()


def update_generation_task(task_id: str, fields: dict[str, Any]) -> dict[str, Any] | None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            row = conn.execute("SELECT payload FROM generation_tasks WHERE task_id = ?", (task_id,)).fetchone()
            if not row:
                return None
            task = json.loads(row["payload"])
            task.update(fields)
            conn.execute(
                "UPDATE generation_tasks SET status = ?, payload = ? WHERE task_id = ?",
                (task["status"], json.dumps(task, ensure_ascii=False), task_id),
            )
            conn.commit()
            return task
        finally:
            conn.close()


def get_generation_tasks() -> list[dict[str, Any]]:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            rows = conn.execute("SELECT payload FROM generation_tasks ORDER BY created_at DESC").fetchall()
            return [json.loads(row["payload"]) for row in rows]
        finally:
            conn.close()


def delete_incomplete_generation_tasks() -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute("DELETE FROM generation_tasks WHERE status IN ('pending', 'running')")
            conn.commit()
        finally:
            conn.close()


def trim_terminal_generation_tasks(limit: int = 200) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            rows = conn.execute(
                "SELECT task_id FROM generation_tasks WHERE status IN ('succeeded', 'failed', 'cancelled') ORDER BY created_at DESC"
            ).fetchall()
            stale = [row["task_id"] for row in rows[limit:]]
            if stale:
                placeholders = ",".join("?" for _ in stale)
                conn.execute(f"DELETE FROM generation_tasks WHERE task_id IN ({placeholders})", stale)
                conn.commit()
        finally:
            conn.close()


# --- Custom models & LoRA registry ---

def list_custom_models() -> list[dict[str, Any]]:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            rows = conn.execute("SELECT * FROM custom_models ORDER BY name ASC").fetchall()
            return [dict(row) for row in rows]
        finally:
            conn.close()


def add_custom_model(entry: dict[str, Any]) -> dict[str, Any]:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute(
                """
                INSERT OR REPLACE INTO custom_models
                    (repo_id, source, name, family, backend, size_gb, steps, guidance, scheduler)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry["repo_id"],
                    entry.get("source", "huggingface"),
                    entry["name"],
                    entry["family"],
                    entry["backend"],
                    float(entry.get("size_gb") or 0),
                    int(entry.get("steps") or 4),
                    entry.get("guidance"),
                    entry.get("scheduler"),
                ),
            )
            conn.commit()
            return entry
        finally:
            conn.close()


def delete_custom_model(repo_id: str) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute("DELETE FROM custom_models WHERE repo_id = ?", (repo_id,))
            conn.commit()
        finally:
            conn.close()


def list_loras() -> list[dict[str, Any]]:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            rows = conn.execute("SELECT * FROM loras ORDER BY created_at DESC").fetchall()
            return [
                {
                    "id": row["id"],
                    "name": row["name"],
                    "path": row["path"],
                    "defaultScale": row["default_scale"],
                    "createdAt": row["created_at"],
                    "exists": Path(row["path"]).is_file(),
                }
                for row in rows
            ]
        finally:
            conn.close()


def add_lora(entry: dict[str, Any]) -> dict[str, Any]:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute(
                "INSERT OR REPLACE INTO loras (id, name, path, default_scale, created_at) VALUES (?, ?, ?, ?, ?)",
                (entry["id"], entry["name"], entry["path"], float(entry.get("defaultScale", 0.8)), entry["createdAt"]),
            )
            conn.commit()
            return entry
        finally:
            conn.close()


def delete_lora(lora_id: str) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute("DELETE FROM loras WHERE id = ?", (lora_id,))
            conn.commit()
        finally:
            conn.close()


def get_setting(key: str, default: str | None = None) -> str | None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            return str(row["value"]) if row else default
        finally:
            conn.close()


def set_setting(key: str, value: str) -> None:
    with _db_lock:
        conn = _ensure_initialized()
        try:
            conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (key, value))
            conn.commit()
        finally:
            conn.close()
