using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Data.Sqlite;

namespace WhoSaidThat;

internal static partial class QuizHttp
{
    public const int NarrationBodyLimit = 24000;
    public const int InteractionBodyLimit = 4096;
    private const string PlayerCookie = "who_said_that_player";
    private static readonly string[] ReadMethods = ["GET", "HEAD"];
    private static readonly FileExtensionContentTypeProvider AssetTypes = new();

    [GeneratedRegex("^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\\.(css|js|svg|png|jpe?g|webp|ico|woff2?)$", RegexOptions.CultureInvariant)]
    private static partial Regex BuiltAssetName();

    [GeneratedRegex("^[A-Za-z0-9_-]{32}$", RegexOptions.CultureInvariant)]
    private static partial Regex PlayerIdFormat();

    public static async Task LocalRequestsOnly(HttpContext http, Func<Task> next)
    {
        var host = $"127.0.0.1:{http.Connection.LocalPort}";
        var request = http.Request;
        var response = http.Response;
        response.Headers.CacheControl = "no-store";
        response.Headers["Referrer-Policy"] = "no-referrer";
        response.Headers.XContentTypeOptions = "nosniff";
        response.Headers["Cross-Origin-Resource-Policy"] = "same-origin";

        if (!string.Equals(request.Host.Value, host, StringComparison.Ordinal))
            await Error(403, "Локальный адрес не совпадает").ExecuteAsync(http);
        else if (HttpMethods.IsPost(request.Method) &&
                 !string.Equals(request.Headers.Origin, $"http://{host}", StringComparison.Ordinal))
            await Error(403, "Разрешены запросы из локальной викторины").ExecuteAsync(http);
        else
            await next();
    }

    public static void MapQuizEndpoints(this WebApplication app, RuntimePaths paths)
    {
        app.MapMethods("/", ReadMethods, (HttpContext http) => Index(http, paths.Dist));
        app.MapMethods("/assets/{name}", ReadMethods, (string name) => Asset(paths.Dist, name));
        app.MapGet("/api/banks", Banks);
        app.MapPost("/api/answer", Answer);
        app.MapGet("/api/voice-progress", VoiceMarks);
        app.MapPost("/api/voice-progress", CloseQuote);
        app.MapGet("/api/context", Context);
        app.MapMethods("/api/media/{token}", ReadMethods, Media);
        app.MapPost("/tts", Narrate);
        app.MapFallback(() => Error(404, "Страница не найдена"));
    }

    private static IResult Index(HttpContext http, string dist)
    {
        var file = Path.Combine(dist, "index.html");
        if (!File.Exists(file))
            return Error(503, "Интерфейс ещё не собран. Выполните npm ci и npm run build в папке проекта.");

        Player(http);
        http.Response.Headers.ContentSecurityPolicy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' data:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self'; " +
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        return Results.File(file, "text/html; charset=utf-8");
    }

    private static IResult Asset(string dist, string name)
    {
        if (!BuiltAssetName().IsMatch(name) || !AssetTypes.TryGetContentType(name, out var contentType))
            return Error(404, "Ресурс не найден");
        var path = Path.Combine(dist, "assets", name);
        return File.Exists(path) ? Results.File(path, contentType) : Error(404, "Ресурс не найден");
    }

    private static IResult Banks(HttpContext http, IServiceProvider services, QuoteNarration narration)
    {
        try
        {
            var bank = services.GetRequiredService<QuestionBank>();
            Player(http);
            return Results.Json(new { bank.Classic, bank.Voice, Narration = narration.Available });
        }
        catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException or JsonException or SqliteException)
        {
            return Error(503, "Не удалось открыть банк цитат. Проверьте настройки запуска и файлы проекта.");
        }
    }

    private static Task<IResult> Answer(HttpContext http, QuestionBank bank, VoiceProgress progress) =>
        WithJson(http, InteractionBodyLimit, body => Task.FromResult(Grade(http, bank, progress, body)));

    private static IResult Grade(HttpContext http, QuestionBank bank, VoiceProgress progress, JsonElement body)
    {
        var question = Text(body, "questionId");
        if (!body.TryGetProperty("choice", out var choice) || choice.ValueKind != JsonValueKind.Number ||
            !choice.TryGetInt32(out var index))
            return Error(400, "Укажите номер варианта ответа");

        try
        {
            var answer = bank.Answer(question, index);
            if (answer is null)
                return Error(404, "Вопрос или вариант ответа не найден");
            if (bank.VoiceSource(question) is { } source)
                progress.MarkAnswered(Player(http), source);
            return Results.Json(answer);
        }
        catch (SqliteException)
        {
            return Error(503, "Не удалось сохранить ответ");
        }
    }

    private static IResult VoiceMarks(HttpContext http, QuestionBank bank, VoiceProgress progress)
    {
        try
        {
            return Results.Json(progress.Snapshot(Player(http), bank.VoiceSources));
        }
        catch (SqliteException)
        {
            return Error(503, "Локальный прогресс недоступен");
        }
    }

    private static Task<IResult> CloseQuote(HttpContext http, QuestionBank bank, VoiceProgress progress) =>
        WithJson(http, InteractionBodyLimit, body => Task.FromResult(SetClosed(http, bank, progress, body)));

    private static IResult SetClosed(HttpContext http, QuestionBank bank, VoiceProgress progress, JsonElement body)
    {
        if (!body.TryGetProperty("closed", out var closed) || closed.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            return Error(400, "Укажите логическое значение closed");
        if (bank.VoiceSource(Text(body, "questionId")) is not { } source)
            return Error(404, "Голосовой вопрос не найден");

        try
        {
            var player = Player(http);
            if (!progress.SetClosed(player, source, closed.GetBoolean()))
                return Error(409, "Сначала ответьте на цитату");
            return Results.Json(progress.Snapshot(player, bank.VoiceSources));
        }
        catch (SqliteException)
        {
            return Error(503, "Не удалось сохранить отметку");
        }
    }

    private static IResult Context(HttpContext http, TelegramContext telegram)
    {
        var radius = 5;
        if (http.Request.Query.TryGetValue("radius", out var size) && !int.TryParse(size, out radius))
            return Error(400, "Укажите числовую глубину контекста");
        try
        {
            var context = telegram.Get(http.Request.Query["token"], Math.Clamp(radius, 1, 30));
            return context is not null ? Results.Json(context) : Error(404, "Оригинал не найден или ещё недоступен");
        }
        catch (SqliteException)
        {
            return Error(503, "Локальный индекс контекста недоступен");
        }
    }

    private static IResult Media(string token, TelegramContext telegram)
    {
        try
        {
            if (telegram.Media(token) is { } media)
            {
                var file = File.OpenRead(media.Path);
                var extension = Path.GetExtension(media.Path);
                var downloadName = media.Kind == "file" ? "telegram-media" : null;
                if (downloadName is not null && extension.Length > 1 && extension[1..].All(char.IsAsciiLetterOrDigit))
                    downloadName += extension;
                return Results.File(file, media.MimeType, fileDownloadName: downloadName, enableRangeProcessing: true);
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or SqliteException)
        {
            // The archive can be disconnected after the answer is shown.
        }
        return Error(404, "Исходный медиафайл недоступен");
    }

    private static async Task<IResult> Narrate(HttpContext http, QuoteNarration narration)
    {
        return await WithJson(http, NarrationBodyLimit, async body =>
        {
            var text = Text(body, "text")?.Trim();
            if (string.IsNullOrEmpty(text))
                return Error(400, "Не указан текст цитаты");
            try
            {
                var audio = await narration.Render(text, http.RequestAborted);
                return audio is null ? Error(404, "Локальная озвучка недоступна") : Results.File(audio.Bytes, audio.ContentType);
            }
            catch (Exception error) when (error is IOException or FormatException)
            {
                return Error(503, "Локальная озвучка недоступна");
            }
        });
    }

    public static string Player(HttpContext http)
    {
        if (http.Request.Cookies.TryGetValue(PlayerCookie, out var existing) && PlayerIdFormat().IsMatch(existing))
            return existing;

        var player = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(24));
        http.Response.Cookies.Append(PlayerCookie, player, new CookieOptions
        {
            Path = "/",
            MaxAge = TimeSpan.FromDays(365),
            HttpOnly = true,
            SameSite = SameSiteMode.Strict,
        });
        return player;
    }

    public static async Task<IResult> WithJson(HttpContext http, int limit, Func<JsonElement, Task<IResult>> handle)
    {
        if (!http.Request.HasJsonContentType())
            return Error(415, "Ожидался JSON");
        if (http.Request.ContentLength is 0 || http.Request.ContentLength > limit)
            return Error(400, "Некорректные данные");
        var maxBodySize = http.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (maxBodySize is { IsReadOnly: false })
            maxBodySize.MaxRequestBodySize = limit;

        try
        {
            using var payload = await JsonDocument.ParseAsync(http.Request.Body, cancellationToken: http.RequestAborted);
            return payload.RootElement.ValueKind == JsonValueKind.Object
                ? await handle(payload.RootElement)
                : Error(400, "Некорректные данные");
        }
        catch (Exception error) when (error is JsonException or BadHttpRequestException)
        {
            return Error(400, "Некорректные данные");
        }
    }

    public static string? Text(JsonElement body, string key) =>
        body.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    public static IResult Error(int status, string error) => Results.Json(new { error }, statusCode: status);
}
