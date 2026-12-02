# Что ты сейчас сказал?

Викторина на React и ASP.NET Core. В «Классике» игрок угадывает автора текстовой цитаты, а в «Голосовых и кружках» работает с расшифровками. Если у цитаты есть подтверждённый источник, после ответа открывается фрагмент переписки из Telegram. Можно продолжить сохранённую партию или переиграть её с прежним порядком вопросов и ответов.

## Запуск демонстрации

Нужны .NET SDK 10 и Node.js 20 или 22. Профиль `Demo` использует вымышленные цитаты из репозитория. После запуска страница доступна по адресу `http://127.0.0.1:8766`.

```powershell
dotnet run --project src/Backend --launch-profile Demo
```

В Visual Studio 2026 с компонентом «ASP.NET и веб-разработка» откройте `WhatDidYouJustSay.slnx`, выберите `WhatDidYouJustSay.Server` как запускаемый проект и запустите профиль `Demo` клавишей F5. [Документация Microsoft](https://learn.microsoft.com/visualstudio/javascript/tutorial-asp-net-core-with-react?view=visualstudio)

Сервер обслуживает готовую сборку интерфейса. Для разработки с быстрым обновлением через Vite оставьте сервер `Demo` запущенным и выполните команды в другом терминале. Vite откроется на `http://127.0.0.1:5173` и отправит запросы API на демонстрационный сервер.

```powershell
npm --prefix src/Frontend ci
npm --prefix src/Frontend run dev
```

## Структура решения

| Проект | Назначение |
| --- | --- |
| [Backend](src/Backend/WhatDidYouJustSay.Server.csproj) | ASP.NET Core, проверка ответов, прогресс голосовых и выдача контекста |
| [Frontend](src/Frontend/WhatDidYouJustSay.Frontend.esproj) | React и Vite, интерфейс игры и сохранение партий в браузере |
| [Backend tests](tests/Backend/WhatDidYouJustSay.Tests.csproj) | MSTest, отдельный тестовый проект в Test Explorer |
| [Transcription tools](tools/transcription) | Подготовка расшифровок и материалов для редактора отдельными командами |

Компоненты и стили лежат в [`src/Frontend/src`](src/Frontend/src). Обработчики HTTP находятся в [`src/Backend/Hosting`](src/Backend/Hosting), проверка ответов — в [`src/Backend/Questions`](src/Backend/Questions), отображаемая переписка и вложения — в [`src/Backend/Archive`](src/Backend/Archive).

## Сборка и тесты

```powershell
dotnet build WhatDidYouJustSay.slnx
dotnet test WhatDidYouJustSay.slnx

npm --prefix src/Frontend ci
npm --prefix src/Frontend test
npm --prefix src/Frontend exec -- playwright install chromium
npm --prefix src/Frontend run test:browser
```

В Visual Studio серверные тесты доступны в Test Explorer после сборки решения.

Тесты инструментов расшифровки запускаются отдельно.

```powershell
python -B -m unittest discover -s tools/transcription/tests
```

## Свои локальные данные

Запускайте профиль `WhatDidYouJustSay` с нужными переменными окружения. Для запуска со своим набором задайте `Quiz__Questions`. Дополнительные параметры подключают режим голосовых, индекс Telegram и озвучку.

| Переменная | Назначение |
| --- | --- |
| `Quiz__Questions` | JSON с текстовыми цитатами |
| `Quiz__VoiceQuestions` | JSON с подготовленными вопросами из голосовых и видеосообщений |
| `Quiz__Index` | SQLite-индекс Telegram для контекста и ссылок на вложения |
| `Quiz__State` | Каталог состояния сервера и прогресса голосовых |
| `Quiz__Port` | Порт локального сервера |
| `Quiz__NarrationClips`, `Quiz__NarrationWorker` | Дополнительные источники синтезированной озвучки |

Храните свои наборы, вложения и состояние сервера вне публичного дерева проекта. Расшифровка запускается отдельно от игры. [Архитектура](docs/architecture.md)
