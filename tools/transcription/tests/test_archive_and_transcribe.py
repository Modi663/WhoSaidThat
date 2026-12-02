from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

from tools.transcription import telegram_archive, transcribe


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = self.root / "index.sqlite"

    def export(self, name, messages, *, wrapped=False, files=()):
        root = self.root / name
        root.mkdir(exist_ok=True)
        chat = {"id": 12345, "name": "Example", "type": "private_supergroup", "messages": messages}
        archive = root / "result.json"
        archive.write_text(json.dumps({"chats": {"list": [chat]}} if wrapped else chat), encoding="utf-8")
        for path in files:
            media = root / path
            media.parent.mkdir(parents=True, exist_ok=True)
            media.write_bytes(b"test")
        return archive

    def test_whisper_retries_failed_word_alignment_from_the_start(self):
        media = BytesIO(b"sample")
        engine = transcribe.FasterWhisper("test", device="cpu", compute_type="int8",
                                         language="ru", threads=1, offline=True)
        calls = []
        segment = SimpleNamespace(start=0, end=1, text="привет", avg_logprob=-0.1,
                                  no_speech_prob=0.01, compression_ratio=1, words=None)

        def recognize(audio, *, word_timestamps, **kwargs):
            calls.append((word_timestamps, audio.tell()))
            audio.read()
            if word_timestamps:
                def broken():
                    raise IndexError("boolean index did not match indexed array along axis 0")
                    yield
                return broken(), None
            return iter([segment]), SimpleNamespace(language="ru", language_probability=0.99)

        engine.model = SimpleNamespace(transcribe=recognize)
        result, info = engine.infer(media, 0.0)
        self.assertEqual(calls, [(True, 0), (False, 0)])
        self.assertEqual(result[0]["text"], "привет")
        self.assertEqual(info.language, "ru")

    def test_imports_exact_text_order_metadata_and_queue(self):
        rich = [" A\n", {"type": "bold", "text": "B"}, "  "]
        archive = self.export(
            "archive",
            [
                {"id": 2, "type": "service", "actor": "Example", "actor_id": "user1", "text": rich},
                {"id": 1, "text": " C  ", "reply_to_message_id": 2, "date_unixtime": "1660000000",
                 "from": "Example", "from_id": "user1", "duration_seconds": 9,
                 "file": "voice/a.ogg", "media_type": "voice_message", "mime_type": "audio/ogg"},
                {"id": 3, "text": "", "file": "(File not included)", "media_type": "video_message"},
            ],
            wrapped=True,
            files=("voice/a.ogg",),
        )
        self.assertEqual(telegram_archive.index_archive(archive, self.db), 3)
        self.assertEqual(telegram_archive.index_archive(archive, self.db), 3)
        with closing(telegram_archive.connect_db(self.db)) as db:
            rows = db.execute("SELECT * FROM messages ORDER BY seq").fetchall()
            self.assertEqual([row["id"] for row in rows], [2, 1, 3])
            self.assertEqual(rows[0]["sender_id"], "user1")
            self.assertEqual(rows[0]["kind"], "service")
            self.assertEqual(rows[0]["text"], " A\nB  ")
            self.assertEqual(json.loads(rows[0]["text_json"]), rich)
            self.assertEqual(rows[1]["text"], " C  ")
            self.assertEqual(rows[1]["reply_to"], 2)
            self.assertEqual(rows[1]["unix_time"], 1660000000)
            self.assertEqual(rows[1]["telegram_url"], "https://t.me/c/12345/1")
            self.assertEqual(rows[1]["duration"], 9)
            self.assertEqual(rows[1]["media_available"], 1)
            self.assertEqual(rows[2]["media_available"], 0)
            self.assertEqual(
                [tuple(row) for row in db.execute("SELECT id,status FROM transcriptions ORDER BY id")],
                [(1, "pending"), (3, "missing")],
            )

    def test_reindex_adds_video_and_retains_available_voice_and_result(self):
        voice = {"id": 1, "file": "voice/a.ogg", "media_type": "voice_message"}
        video = {"id": 2, "file": "video/a.mp4", "media_type": "video_message"}
        original = self.export("original", [voice, video], files=("voice/a.ogg",))
        updated = self.export("updated", [dict(voice, file="(File not included)"), video], files=("video/a.mp4",))
        telegram_archive.index_archive(original, self.db)
        with closing(telegram_archive.connect_db(self.db)) as db, db:
            db.execute("UPDATE transcriptions SET status='success',text='as recorded' WHERE id=1")
        telegram_archive.index_archive(updated, self.db)
        with closing(telegram_archive.connect_db(self.db)) as db:
            rows = db.execute("SELECT media_root,media_path,media_available FROM messages ORDER BY id").fetchall()
            self.assertEqual(
                [tuple(row) for row in rows],
                [(str(original.parent.resolve()), "voice/a.ogg", 1),
                 (str(updated.parent.resolve()), "video/a.mp4", 1)],
            )
            self.assertEqual(
                [tuple(row) for row in db.execute("SELECT status,text FROM transcriptions ORDER BY id")],
                [("success", "as recorded"), ("pending", None)],
            )

    def test_media_lookup_rejects_escape_and_companion_missing_file(self):
        directory = self.root / "archive"
        directory.mkdir()
        local = directory / "a.ogg"
        local.write_bytes(b"a")
        external = self.root / "external.ogg"
        external.write_bytes(b"b")
        self.assertEqual(telegram_archive.safe_media(directory, "a.ogg"), local.resolve())
        for path in ("../external.ogg", r"..\external.ogg", str(external), "a.ogg:extra", "missing.ogg"):
            with self.subTest(path=path):
                self.assertIsNone(telegram_archive.safe_media(directory, path))
        link = directory / "link.ogg"
        try:
            link.symlink_to(external)
        except OSError:
            return  # Symlink creation on Windows can require developer mode.
        self.assertIsNone(telegram_archive.safe_media(directory, link.name))

    def test_worker_resumes_interruptions_and_keeps_terminal_results(self):
        archive = self.export(
            "worker",
            [
                {"id": 1, "file": "one.ogg", "media_type": "voice_message"},
                {"id": 2, "file": "two.mp4", "media_type": "video_message"},
                {"id": 3, "file": "three.ogg", "media_type": "voice_message"},
                {"id": 4, "file": "four.mp4", "media_type": "video_message"},
                {"id": 5, "file": "five.ogg", "media_type": "voice_message"},
            ],
            files=("one.ogg", "two.mp4", "four.mp4", "five.ogg"),
        )
        telegram_archive.index_archive(archive, self.db)

        def cancelled(path):
            raise KeyboardInterrupt

        with self.assertRaises(KeyboardInterrupt):
            transcribe.run_queue(self.db, cancelled, model="test", limit=1)
        with closing(telegram_archive.connect_db(self.db)) as db:
            self.assertEqual(db.execute("SELECT status FROM transcriptions WHERE id=1").fetchone()[0], "running")

        def recognize(path):
            if path.name == "two.mp4":
                raise transcribe.NoAudioError("Missing stream")
            if path.name == "four.mp4":
                raise ValueError("Damaged file")
            if path.name == "five.ogg":
                return transcribe.Recognition([], "ru", 0.3)
            return transcribe.Recognition(
                [{"start": 1.0, "end": 2.0, "text": " As spoken. ", "uncertain": True}], "ru", 0.9
            )

        transcribe.run_queue(self.db, recognize, model="test", limit=4)
        transcribe.run_queue(self.db, recognize, model="test")
        with closing(telegram_archive.connect_db(self.db)) as db:
            rows = db.execute("SELECT id,status,text,uncertain,attempts,segments_json FROM transcriptions ORDER BY id").fetchall()
        self.assertEqual(
            [tuple(row)[:5] for row in rows],
            [(1, "success", " As spoken. ", 1, 2), (2, "no_audio", None, 0, 1),
             (3, "missing", None, 0, 0), (4, "error", None, 0, 1),
             (5, "unintelligible", "[неразборчиво]", 1, 1)],
        )
        self.assertEqual(json.loads(rows[0]["segments_json"])[0]["start"], 1.0)

    def test_transcript_masks_uncertain_words_and_silence_without_changing_raw_segments(self):
        segments = [
            {
                "text": " Привет, друг! ",
                "words": [{"word": " Привет,", "probability": 0.97}, {"word": " друг!", "probability": 0.12}],
                "avg_logprob": -0.4, "compression_ratio": 1.3, "no_speech_prob": 0.1,
            },
            {"text": "Тихая догадка.", "avg_logprob": -0.3, "compression_ratio": 1.1, "no_speech_prob": 0.72},
        ]
        text, intelligible = transcribe.render_transcript(segments)
        self.assertTrue(intelligible)
        self.assertEqual(text, " Привет, [неразборчиво]! [неразборчиво].")
        self.assertEqual(segments[0]["text"], " Привет, друг! ")
        self.assertEqual(segments[0]["words"][1]["word"], " друг!")
        self.assertEqual(segments[0]["display_text"], " Привет, [неразборчиво]! ")
        self.assertEqual(transcribe.render_transcript(segments[1:]), ("[неразборчиво].", False))

    def test_recognition_segment_serializes_numpy_scalars(self):
        try:
            import numpy
        except ImportError:
            self.skipTest("numpy is provided by the ASR environment")
        scalar = numpy.float32
        word = SimpleNamespace(start=scalar(0.5), end=scalar(1.0), word=" пример.", probability=scalar(0.1))
        segment = SimpleNamespace(
            start=scalar(0.5), end=scalar(1.0), text=word.word, words=[word],
            avg_logprob=scalar(-0.4), no_speech_prob=scalar(0.2), compression_ratio=scalar(1.05),
        )
        row = json.loads(json.dumps(transcribe.segment_details(segment, offset=0.5)))
        self.assertEqual(row["start"], 1.0)
        self.assertEqual(row["words"][0]["end"], 1.5)
        self.assertIs(row["uncertain"], True)
        self.assertIs(row["words"][0]["uncertain"], True)


if __name__ == "__main__":
    unittest.main()
