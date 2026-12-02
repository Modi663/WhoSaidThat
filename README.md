<p align="center">
  <img src="docs/media/cover.png" alt="WhoSaidThat — Что ты сейчас сказал? Викторина по переписке Telegram" width="100%">
</p>

<p align="center">
  Угадай, кто выдал эту фразу. После ответа прочитай соседние реплики или послушай оригинал.
</p>

<p align="center">
  <a href="#быстрый-старт">Запустить демо</a> ·
  <a href="#как-устроен-проект">Открыть код</a> ·
  <a href="https://github.com/Modi663/TelegramTranscriber">Транскрибатор Telegram</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-7647d8?logo=react&amp;logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/ASP.NET_Core-10-493168?logo=dotnet&amp;logoColor=white" alt="ASP.NET Core 10">
  <img src="https://img.shields.io/badge/SQLite-%D0%BB%D0%BE%D0%BA%D0%B0%D0%BB%D1%8C%D0%BD%D0%BE-dff69b?logo=sqlite&amp;logoColor=1b1426" alt="Локальная SQLite">
</p>

![Экран викторины на вымышленных цитатах](docs/media/demo.png)

## Как играется

- **Классика** собирает партии из текстовых цитат. В режиме **Голосовые и кружки** автор угадывается по расшифровке.
- После ответа игра показывает исходное сообщение и соседние реплики, если цитата привязана к архиву. Аудио и видео запускаются по нажатию.
- Партии на 25, 50, 100 вопросов или весь набор сохраняются в браузере. Можно продолжить с того же места, переиграть ту же партию или удалить историю попыток.

<details>
  <summary>Посмотреть пример контекста после ответа</summary>
  <br>
  <img src="docs/media/context.png" alt="Вымышленная переписка Telegram с выделенной исходной репликой" width="100%">
</details>

## Быстрый старт

Понадобятся **.NET 10 SDK** и **Node.js 20 или 22**. Профиль `Demo` запускает игру на вымышленных цитатах из репозитория.

```powershell
git clone https://github.com/Modi663/WhoSaidThat.git
cd WhoSaidThat
dotnet run --project src/Backend --launch-profile Demo
```

Открой [127.0.0.1:8766](http://127.0.0.1:8766). Для запуска из Visual Studio 2026 открой [решение](WhatDidYouJustSay.slnx), выбери серверный проект и профиль **Demo**.

Для работы с интерфейсом оставь сервер запущенным и открой Vite по адресу `http://127.0.0.1:5173`.

```powershell
npm --prefix src/Frontend ci
npm --prefix src/Frontend run dev
```

## Как устроен проект

| Где | Что там |
| --- | --- |
| [`src/Frontend`](src/Frontend) | React, стили, правила партии и сохранения IndexedDB |
| [`src/Backend`](src/Backend) | ASP.NET Core, проверка ответов, контекст Telegram и прогресс голосовых |
| [`tests/Backend`](tests/Backend) | MSTest для Test Explorer и `dotnet test` |
| [`tools/transcription`](tools/transcription) | Индексация экспорта и локальная подготовка расшифровок |

Сервер отдаёт интерфейс и API с одного локального адреса. До ответа клиент получает текст и варианты. После ответа подписанный токен открывает подтверждённый фрагмент переписки. Подробности — в [описании архитектуры](docs/architecture.md).

## Свой чат

Подготовь JSON-банк в [формате примера](examples/demo-questions.json) и укажи его путь в `Quiz__Questions`. `Quiz__VoiceQuestions` подключает банк голосовых и кружков, `Quiz__Index` — SQLite-индекс для просмотра оригиналов. Запусти профиль `WhatDidYouJustSay`.

Архивы, расшифровки и прогресс хранятся локально. Для выгрузки двух компактных JSON из Telegram Desktop можно использовать отдельный [TelegramTranscriber](https://github.com/Modi663/TelegramTranscriber). Для контекста в игре нужен индекс из [инструментов проекта](tools/transcription/README.md).

<details>
  <summary>Команды сборки и тестов</summary>

  ```powershell
  dotnet build WhatDidYouJustSay.slnx
  dotnet test WhatDidYouJustSay.slnx
  npm --prefix src/Frontend test
  npm --prefix src/Frontend exec -- playwright install chromium
  npm --prefix src/Frontend run test:browser
  python -B -m unittest discover -s tools/transcription/tests
  ```

</details>
