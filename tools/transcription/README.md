# Локальная расшифровка Telegram

Инструменты запускаются отдельно от приложения. Они читают стандартный JSON-экспорт Telegram Desktop и его медиа. Индекс, состояние очереди и результаты распознавания хранятся в отдельной SQLite-базе. Голосовые и видеокружки проходят одну очередь, а у кружков распознаётся звуковая дорожка.

Из корня репозитория в PowerShell:

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r tools/transcription/requirements-asr.txt
python -B -m tools.transcription.telegram_archive index --archive path/to/result.json --db data/telegram.sqlite
python -B -m tools.transcription.telegram_archive stats --db data/telegram.sqlite
& .\.venv\Scripts\python.exe -B -m tools.transcription.transcribe run --db data/telegram.sqlite --model large-v3 --device cpu --compute-type int8 --language ru --limit 25 --progress
python -B -m tools.transcription.transcribe status --db data/telegram.sqlite --errors 10
```

Повтор команды продолжает очередь. Чтобы взять только кружки, добавьте `--media-type video_message`. Для повторной обработки ошибок есть `--retry error`, а для отсутствовавших файлов — `--retry missing`. Если медиа того же чата экспортированы отдельно, индексируйте второй `result.json` в ту же SQLite-базу и сохраните оба каталога с медиа.

Используется `faster-whisper` с моделью `large-v3`. Можно указать локальный путь модели и `--offline` или настроить `--device cuda --compute-type int8_float16` в окружении с CUDA и cuDNN. Расшифровка не меняет исходный `result.json` и медиа. Обработка выполняется на компьютере, скачивание модели получает только её публичные веса. [Документация faster-whisper](https://github.com/SYSTRAN/faster-whisper)
