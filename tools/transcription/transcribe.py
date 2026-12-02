"""Transcribe Telegram voice messages and round videos locally with faster-whisper."""

import argparse
from contextlib import closing, contextmanager
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sqlite3
import sys

from .telegram_archive import ASR_MEDIA_TYPES, ASR_STATUSES, connect_db, safe_media


UNINTELLIGIBLE = "[неразборчиво]"
WORD_CONTENT = re.compile(r"\w(?:[\s\S]*\w)?")
MIN_WORD_PROBABILITY = 0.35


class NoAudioError(ValueError):
    pass


class BackendUnavailable(RuntimeError):
    pass


@dataclass
class Recognition:
    segments: list
    language: str | None
    language_probability: float | None


class FasterWhisper:
    def __init__(self, model, *, device, compute_type, language, threads, offline):
        self.model_id = model
        self.device = device
        self.compute_type = compute_type
        self.language = language
        self.threads = threads
        self.offline = offline
        self.model = None

    def __call__(self, path):
        try:
            import av
            from faster_whisper import WhisperModel
        except ImportError as exc:
            raise BackendUnavailable("Install the ASR dependencies with pip install -r requirements-asr.txt") from exc

        with path.open("rb") as media:
            with av.open(media, mode="r") as container:
                if not container.streams.audio:
                    raise NoAudioError("The media container has no audio stream")
                stream = container.streams.audio[0]
                offset = max(0.0, float(stream.start_time * stream.time_base) -
                             container.start_time / av.time_base) if (
                    stream.start_time is not None and stream.time_base is not None and container.start_time is not None
                ) else 0.0
            media.seek(0)
            try:
                if self.model is None:
                    self.model = WhisperModel(
                        self.model_id, device=self.device, compute_type=self.compute_type,
                        cpu_threads=self.threads, local_files_only=self.offline,
                    )
            except Exception as exc:
                raise BackendUnavailable(f"Could not load the local ASR model: {exc}") from exc
            try:
                result, info = self.infer(media, offset)
            except RuntimeError as exc:
                raise BackendUnavailable(f"Local ASR inference failed: {exc}") from exc
        return Recognition(result, info.language, info.language_probability)

    def infer(self, media, offset):
        for word_timestamps in (True, False):
            media.seek(0)
            try:
                segments, info = self.model.transcribe(
                    media, language=self.language, task="transcribe",
                    beam_size=5, word_timestamps=word_timestamps, vad_filter=False,
                    condition_on_previous_text=False,
                )
                return [segment_details(segment, offset) for segment in segments], info
            except IndexError as exc:
                if not word_timestamps or "boolean index did not match indexed array" not in str(exc):
                    raise
                # Whisper can return an empty alignment array for a valid clip.
                # Retain segment timestamps and retry without word alignment.


def segment_details(segment, offset):
    words = [
        {"start": float(word.start) + offset, "end": float(word.end) + offset, "word": word.word,
         "probability": float(word.probability), "uncertain": float(word.probability) < MIN_WORD_PROBABILITY}
        for word in segment.words or []
    ]
    logprob = float(segment.avg_logprob)
    no_speech = float(segment.no_speech_prob)
    compression = float(segment.compression_ratio)
    return {
        "start": float(segment.start) + offset,
        "end": float(segment.end) + offset,
        "text": segment.text,
        "avg_logprob": logprob,
        "no_speech_prob": no_speech,
        "compression_ratio": compression,
        "uncertain": (
            logprob < -0.8 or no_speech >= 0.5 or compression > 2.4 or any(word["uncertain"] for word in words)
        ),
        "words": words,
    }


def uncertain_word(word):
    probability = word.get("probability")
    return probability is not None and probability < MIN_WORD_PROBABILITY


def render_segment(segment):
    text = segment["text"]
    words = segment.get("words", [])
    if (segment.get("avg_logprob", 0) < -1.0 or segment.get("no_speech_prob", 0) >= 0.6
            or segment.get("compression_ratio", 0) > 2.4):
        return WORD_CONTENT.sub(UNINTELLIGIBLE, text, count=1), False
    if not any(uncertain_word(word) for word in words):
        return text, bool(WORD_CONTENT.search(text))

    pieces, intact = [], []
    search_from = last_replacement = 0
    for word in words:
        raw_word = word["word"]
        start = text.find(raw_word, search_from)
        if start < 0:
            # No trustworthy alignment for these timestamps. Preserve punctuation
            # around a single marker instead of leaking the uncertain hypothesis.
            return WORD_CONTENT.sub(UNINTELLIGIBLE, text, count=1), False
        search_from = start + len(raw_word)
        if uncertain_word(word):
            kept = text[last_replacement:start]
            intact.append(kept)
            pieces.extend((kept, WORD_CONTENT.sub(UNINTELLIGIBLE, raw_word, count=1)))
            last_replacement = search_from
    tail = text[last_replacement:]
    intact.append(tail)
    pieces.append(tail)
    return "".join(pieces), any(WORD_CONTENT.search(piece) for piece in intact)


def render_transcript(segments):
    """Add per-segment display text while retaining the recognizer's raw hypothesis."""
    parts = []
    intelligible = False
    for segment in segments:
        display, has_words = render_segment(segment)
        segment["display_text"] = display
        parts.append(display)
        intelligible |= has_words
    text = "".join(parts)
    return (text if intelligible or UNINTELLIGIBLE in text else UNINTELLIGIBLE), intelligible


@contextmanager
def worker_lock(db_path):
    # An OS advisory lock is released even if this process is killed. Keep its
    # sidecar so a new process always locks the same file.
    lock_path = Path(f"{Path(db_path).resolve()}.asr.lock")
    with lock_path.open("a+b") as lock:
        lock.seek(0)
        try:
            if sys.platform == "win32":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise BackendUnavailable("Another transcription worker is using this database") from exc
        yield


def queue_entries(db, media_types, statuses, limit):
    filters = f"""
        WHERE m.media_type IN ({','.join('?' for _ in media_types)})
        AND t.status IN ({','.join('?' for _ in statuses)})
    """
    cursor = None
    processed = 0
    while limit is None or processed < limit:
        after = "" if cursor is None else "AND (m.chat_id,m.seq,m.id) > (?,?,?)"
        page_size = 64 if limit is None else min(64, limit - processed)
        # Page on the stable export order and close the read cursor before the
        # worker commits checkpoints so long runs do not pin the SQLite WAL.
        rows = db.execute(
            f"""SELECT m.chat_id,m.id,m.seq,m.media_type,m.media_path,t.status,
                       COALESCE(m.media_root,c.archive_root) AS media_root
                FROM messages m JOIN chats c ON m.chat_id=c.chat_id
                JOIN transcriptions t ON m.chat_id=t.chat_id AND m.id=t.id
                {filters} {after} ORDER BY m.chat_id,m.seq,m.id LIMIT ?""",
            (*media_types, *statuses, *(cursor or ()), page_size),
        ).fetchall()
        if not rows:
            return
        yield from rows
        last = rows[-1]
        cursor = (last["chat_id"], last["seq"], last["id"])
        processed += len(rows)


def run_queue(db_path, recognize, *, model, limit=None, retry=(), media_types=ASR_MEDIA_TYPES, report=None):
    """Process pending jobs once per run, using one committed checkpoint per file."""
    totals = {}
    with closing(connect_db(db_path)) as db, worker_lock(db_path):
        with db:
            db.execute("UPDATE transcriptions SET status='pending' WHERE status='running'")
        for row in queue_entries(db, media_types, ("pending", *retry), limit):
            key = (row["chat_id"], row["id"])
            path = safe_media(row["media_root"], row["media_path"])
            if path is None:
                status = "missing"
                with db:
                    db.execute(
                        """UPDATE transcriptions SET status=?, error=?, updated_at=CURRENT_TIMESTAMP
                           WHERE chat_id=? AND id=?""",
                        (status, "Media file is absent from the archive", *key),
                    )
                    db.execute("UPDATE messages SET media_available=0 WHERE chat_id=? AND id=?", key)
                totals[status] = totals.get(status, 0) + 1
                if report:
                    report(row, status)
                continue

            with db:
                db.execute(
                    """UPDATE transcriptions SET status='running', attempts=attempts+1,
                              updated_at=CURRENT_TIMESTAMP WHERE chat_id=? AND id=?""",
                    key,
                )
                db.execute("UPDATE messages SET media_available=1 WHERE chat_id=? AND id=?", key)
            text = segments = language = probability = error = None
            uncertain = False
            try:
                result = recognize(path)
                text, intelligible = render_transcript(result.segments)
                segments = json.dumps(result.segments, ensure_ascii=False, separators=(",", ":"))
                language = result.language
                probability = float(result.language_probability) if result.language_probability is not None else None
                uncertain = (not intelligible or probability is not None and probability < 0.65
                             or any(segment.get("uncertain") for segment in result.segments))
                status = "success" if intelligible else "unintelligible"
            except BackendUnavailable:
                with db:
                    db.execute(
                        """UPDATE transcriptions SET status=?, attempts=attempts-1,
                                  updated_at=CURRENT_TIMESTAMP WHERE chat_id=? AND id=?""",
                        (row["status"], *key),
                    )
                raise
            except NoAudioError as exc:
                status, error = "no_audio", str(exc)
            except FileNotFoundError:
                status, error = "missing", "Media file disappeared before it could be read"
            except Exception as exc:
                status, error = "error", f"{type(exc).__name__}: {exc}"[:2000]
            with db:
                db.execute(
                    """UPDATE transcriptions SET status=?, text=?, segments_json=?, error=?, engine=?,
                              model=?, language=?, language_probability=?, uncertain=?,
                              updated_at=CURRENT_TIMESTAMP WHERE chat_id=? AND id=?""",
                    (status, text, segments, error, "faster-whisper", model, language, probability, int(uncertain), *key),
                )
                if status == "missing":
                    db.execute("UPDATE messages SET media_available=0 WHERE chat_id=? AND id=?", key)
            totals[status] = totals.get(status, 0) + 1
            if report:
                report(row, status)
    return totals


def queue_status(db_path, error_limit=0):
    result = {kind: {state: 0 for state in ASR_STATUSES} for kind in ASR_MEDIA_TYPES}
    with closing(connect_db(db_path)) as db:
        for kind, status, count in db.execute(
            """SELECT m.media_type,t.status,COUNT(*)
               FROM transcriptions t JOIN messages m ON m.id=t.id AND m.chat_id=t.chat_id
               WHERE m.media_type IN (?,?) GROUP BY m.media_type,t.status""",
            ASR_MEDIA_TYPES,
        ):
            result[kind][status] = count
        if error_limit:
            result["errors"] = [dict(row) for row in db.execute(
                """SELECT t.chat_id,t.id,m.media_type,t.status,t.error,t.attempts
                   FROM transcriptions t JOIN messages m ON m.id=t.id AND m.chat_id=t.chat_id
                   WHERE t.status IN ('error','no_audio') ORDER BY t.updated_at DESC,t.id LIMIT ?""",
                (error_limit,),
            )]
    return result


def positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("a positive integer is required")
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="Work through the resumable local transcription queue")
    run.add_argument("--db", required=True, type=Path)
    run.add_argument("--limit", type=positive, help="Stop after considering this many queued messages")
    run.add_argument("--media-type", action="append", choices=ASR_MEDIA_TYPES, help="Default: both media types")
    run.add_argument("--retry", action="append", choices=("missing", "error", "no_audio", "unintelligible"), default=[])
    run.add_argument("--model", default="large-v3", help="faster-whisper model name or local model directory")
    run.add_argument("--device", choices=("cpu", "cuda", "auto"), default="cpu")
    run.add_argument("--compute-type", choices=("auto", "int8", "float32", "float16", "int8_float16", "int8_float32"))
    run.add_argument("--language", help="Force a Whisper language code, e.g. ru. Default: auto-detect.")
    run.add_argument("--threads", type=positive, default=0, help="CPU threads. Default: automatic.")
    run.add_argument("--offline", action="store_true", help="Use only locally available model weights")
    run.add_argument("--progress", action="store_true", help="Print message IDs and checkpoints to stderr")
    status = commands.add_parser("status", help="Print counts by media type and queue state")
    status.add_argument("--db", type=Path, required=True)
    status.add_argument("--errors", type=positive, default=0, metavar="N", help="Include up to N recent error details")
    args = parser.parse_args()

    def report(row, state):
        print(f"{row['media_type']} {row['id']}: {state}", file=sys.stderr, flush=True)

    try:
        if args.command == "status":
            result = queue_status(args.db, args.errors)
        else:
            engine = FasterWhisper(
                args.model, device=args.device,
                compute_type=args.compute_type or ("int8" if args.device == "cpu" else "auto"),
                language=args.language, threads=args.threads, offline=args.offline,
            )
            result = run_queue(
                args.db, engine, model=args.model, limit=args.limit, retry=args.retry,
                media_types=args.media_type or ASR_MEDIA_TYPES, report=report if args.progress else None,
            )
        print(json.dumps(result, indent=2))
    except KeyboardInterrupt:
        parser.exit(130, "Transcription interrupted. Restart this command to resume.\n")
    except (BackendUnavailable, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"Transcription: {exc}\n")


if __name__ == "__main__":
    main()
