"""Index a local Telegram Desktop JSON export without changing its files."""

import argparse
from contextlib import closing
import json
from pathlib import Path, PureWindowsPath
import sqlite3
import sys


ASR_MEDIA_TYPES = ("voice_message", "video_message")
ASR_STATUSES = ("pending", "running", "success", "missing", "error", "no_audio", "unintelligible")

SCHEMA = """
CREATE TABLE IF NOT EXISTS chats (
    chat_id TEXT PRIMARY KEY,
    title TEXT,
    kind TEXT,
    archive_root TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    chat_id TEXT NOT NULL,
    id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    sender_id TEXT,
    sender_name TEXT,
    date TEXT,
    unix_time INTEGER,
    text TEXT NOT NULL,
    text_json TEXT NOT NULL,
    media_path TEXT,
    media_type TEXT,
    mime_type TEXT,
    duration REAL,
    reply_to INTEGER,
    telegram_url TEXT,
    media_available INTEGER NOT NULL DEFAULT 0,
    media_root TEXT,
    reply_peer_id TEXT,
    PRIMARY KEY (chat_id, id),
    FOREIGN KEY (chat_id) REFERENCES chats (chat_id)
);
CREATE INDEX IF NOT EXISTS messages_by_sequence ON messages (chat_id, seq, id);
CREATE INDEX IF NOT EXISTS messages_by_media ON messages (media_type, chat_id, seq);
CREATE TABLE IF NOT EXISTS transcriptions (
    chat_id TEXT NOT NULL,
    id INTEGER NOT NULL,
    status TEXT NOT NULL,
    text TEXT,
    segments_json TEXT,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    engine TEXT,
    model TEXT,
    language TEXT,
    language_probability REAL,
    uncertain INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chat_id, id),
    FOREIGN KEY (chat_id, id) REFERENCES messages (chat_id, id)
);
CREATE INDEX IF NOT EXISTS transcriptions_by_status ON transcriptions (status, chat_id, id);
"""

MESSAGE_COLUMNS = (
    "chat_id", "id", "seq", "kind", "sender_id", "sender_name", "date", "unix_time",
    "text", "text_json", "media_path", "media_type", "mime_type", "duration",
    "reply_to", "telegram_url", "media_available", "media_root", "reply_peer_id",
)
UPSERT_MESSAGE = f"""
INSERT INTO messages ({', '.join(MESSAGE_COLUMNS)})
VALUES ({', '.join('?' for _ in MESSAGE_COLUMNS)})
ON CONFLICT (chat_id, id) DO UPDATE SET
    {', '.join(f'{column}=excluded.{column}' for column in MESSAGE_COLUMNS[2:])}
"""


def connect_db(path, *, create=False):
    """Open an index; a mistyped path for an existing database is an error."""
    path = Path(path).resolve()
    if create:
        path.parent.mkdir(parents=True, exist_ok=True)
    mode = "rwc" if create else "rw"
    db = sqlite3.connect(f"{path.as_uri()}?mode={mode}", uri=True, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def safe_media(root, relative):
    """Resolve an existing local file strictly below the supplied export directory."""
    if not root or not isinstance(relative, str) or not relative or ":" in relative or "\x00" in relative:
        return None
    logical = PureWindowsPath(relative)
    if logical.anchor or not logical.parts or any(
        not part.rstrip(" .") or part.endswith((" ", ".")) for part in logical.parts
    ):
        return None
    try:
        directory = Path(root).resolve(strict=True)
        file = directory.joinpath(*logical.parts).resolve(strict=True)
        return file if file.is_relative_to(directory) and file.is_file() else None
    except (OSError, RuntimeError, ValueError):
        return None


def flatten_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "".join(
            part if isinstance(part, str) else part.get("text", "")
            for part in value
            if isinstance(part, str) or isinstance(part, dict) and isinstance(part.get("text"), str)
        )
    return ""


def exported_chats(document):
    """Read single-chat and full-account Telegram Desktop JSON exports."""
    if isinstance(document, dict) and "messages" in document:
        yield document
        return
    if isinstance(document, dict):
        found = False
        for name in ("chats", "left_chats"):
            group = document.get(name)
            records = group.get("list") if isinstance(group, dict) else group
            if isinstance(records, list):
                found = True
                yield from records
        if found:
            return
    raise ValueError("Expected a Telegram Desktop JSON export with messages or chats.list")


def optional_int(value):
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError, OverflowError):
        return None


def telegram_url(chat_id, kind, message_id):
    if kind not in ("private_supergroup", "public_supergroup", "private_channel", "public_channel"):
        return None
    bare_id = chat_id[4:] if chat_id.startswith("-100") else chat_id
    if bare_id.isascii() and bare_id.isdigit() and int(bare_id) > 0 and message_id > 0:
        return f"https://t.me/c/{bare_id}/{message_id}"
    return None


def message_rows(db, chat_id, kind, messages, root, previous_root):
    for seq, message in enumerate(messages):
        if not isinstance(message, dict) or type(message.get("id")) is not int:
            raise ValueError(f"Invalid Telegram message ID at position {seq + 1}")
        message_id = message["id"]
        text = message.get("text", "")
        photo = message.get("photo")
        file = message.get("file")
        media_path = file or photo
        media_type = message.get("media_type") or ("file" if file else "photo" if photo else None)
        media_root = root if media_path else None
        available = bool(media_path and safe_media(root, media_path))
        mime_type = message.get("mime_type")
        if previous_root and not available and media_type:
            old = db.execute(
                "SELECT media_path,media_root,mime_type FROM messages WHERE chat_id=? AND id=? AND media_type=?",
                (chat_id, message_id, media_type),
            ).fetchone()
            if old and safe_media(old["media_root"] or previous_root, old["media_path"]):
                media_path = old["media_path"]
                media_root = old["media_root"] or previous_root
                mime_type = old["mime_type"] or mime_type
                available = True
        yield (
            chat_id, message_id, seq, message.get("type") or "message",
            message.get("from_id") or message.get("actor_id"), message.get("from") or message.get("actor"),
            message.get("date"), optional_int(message.get("date_unixtime")),
            flatten_text(text), json.dumps(text, ensure_ascii=False, separators=(",", ":")),
            media_path, media_type, mime_type, message.get("duration_seconds"),
            optional_int(message.get("reply_to_message_id")), telegram_url(chat_id, kind, message_id),
            int(available), media_root, message.get("reply_to_peer_id"),
        )


def index_archive(archive, db_path):
    """Upsert exported messages and add ASR jobs, preserving completed transcriptions."""
    archive = Path(archive).resolve(strict=True)
    if archive == Path(db_path).resolve():
        raise ValueError("The database and original archive must be different files")
    with archive.open(encoding="utf-8-sig") as source:
        document = json.load(source)

    root = str(archive.parent)
    count = 0
    with closing(connect_db(db_path, create=True)) as db, db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)
        db.execute("BEGIN IMMEDIATE")
        for chat in exported_chats(document):
            if not isinstance(chat, dict) or chat.get("id") is None:
                raise ValueError("A Telegram chat is missing its ID")
            chat_id = str(chat["id"])
            messages = chat.get("messages", [])
            if not isinstance(messages, list):
                raise ValueError("Expected a list of Telegram messages")
            old = db.execute("SELECT archive_root FROM chats WHERE chat_id=?", (chat_id,)).fetchone()
            previous_root = old["archive_root"] if old else None
            kind = chat.get("type")
            db.execute(
                """INSERT INTO chats VALUES (?, ?, ?, ?)
                   ON CONFLICT(chat_id) DO UPDATE SET
                   title=excluded.title, kind=excluded.kind, archive_root=excluded.archive_root""",
                (chat_id, chat.get("name"), kind, root),
            )
            db.executemany(UPSERT_MESSAGE, message_rows(db, chat_id, kind, messages, root, previous_root))
            db.execute(
                """INSERT INTO transcriptions (chat_id, id, status)
                   SELECT chat_id, id, CASE WHEN media_available THEN 'pending' ELSE 'missing' END
                   FROM messages WHERE chat_id=? AND media_type IN (?, ?)
                   ON CONFLICT(chat_id,id) DO UPDATE SET
                       status=excluded.status, error=NULL, updated_at=CURRENT_TIMESTAMP
                   WHERE transcriptions.status IN ('pending','missing') AND transcriptions.status<>excluded.status""",
                (chat_id, *ASR_MEDIA_TYPES),
            )
            count += len(messages)
    return count


def archive_stats(db_path):
    with closing(connect_db(db_path)) as db:
        return {
            "chats": db.execute("SELECT COUNT(*) FROM chats").fetchone()[0],
            "messages": db.execute("SELECT COUNT(*) FROM messages").fetchone()[0],
            "replies": db.execute("SELECT COUNT(*) FROM messages WHERE reply_to IS NOT NULL").fetchone()[0],
            "media": [
                dict(row) for row in db.execute(
                    """SELECT media_type, COUNT(*) AS total, SUM(media_available) AS available,
                              COUNT(*) - SUM(media_available) AS missing
                       FROM messages WHERE media_type IS NOT NULL GROUP BY media_type ORDER BY media_type"""
                )
            ],
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    index = commands.add_parser("index", help="Import a Telegram JSON archive into SQLite")
    index.add_argument("--archive", required=True, type=Path)
    index.add_argument("--db", required=True, type=Path)
    stats = commands.add_parser("stats", help="Print counts from the local index")
    stats.add_argument("--db", required=True, type=Path)
    args = parser.parse_args()
    try:
        indexed = index_archive(args.archive, args.db) if args.command == "index" else None
        result = archive_stats(args.db)
        if indexed is not None:
            result = {"indexed": indexed, **result}
        print(json.dumps(result, indent=2))
    except (OSError, ValueError, sqlite3.Error) as exc:
        parser.exit(1, f"Archive index: {exc}\n")


if __name__ == "__main__":
    main()
