using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace WhoSaidThat;

public sealed record PublicQuestion(string Id, string Text, IReadOnlyList<string> Answers);
public sealed record PublicBank(string Id, string Title, IReadOnlyList<PublicQuestion> Questions);
public sealed record AnswerResult(bool Correct, int CorrectIndex, string? ContextToken);
internal sealed record QuestionSource(string ChatId, long MessageId, double? Start, double? End);
internal sealed record StoredQuestion(string[] Answers, int CorrectIndex, QuestionSource? Source);

public sealed class QuestionBank
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private readonly byte[] key;
    private readonly string versions;

    public PublicBank Classic { get; }
    public PublicBank? Voice { get; }
    public IReadOnlyDictionary<string, string> VoiceSources { get; }

    public QuestionBank(string questionsPath, string stateDirectory, string? voiceQuestionsPath = null)
    {
        stateDirectory = Path.GetFullPath(stateDirectory);
        Directory.CreateDirectory(stateDirectory);
        key = LoadKey(stateDirectory);
        versions = Path.Combine(stateDirectory, "question-versions.sqlite");

        using var database = Storage.Open(versions);
        using var transaction = database.BeginTransaction();
        using (var schema = database.Command("""
            CREATE TABLE IF NOT EXISTS versions (id TEXT PRIMARY KEY, record TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS voice_versions (id TEXT PRIMARY KEY, source_key TEXT NOT NULL);
            """))
        {
            schema.Transaction = transaction;
            schema.ExecuteNonQuery();
        }
        Classic = Load(questionsPath, false, database, transaction);
        if (voiceQuestionsPath is not null)
            Voice = Load(voiceQuestionsPath, true, database, transaction);
        VoiceSources = Voice is null ? new Dictionary<string, string>() : ReadSources(database, transaction);
        transaction.Commit();
    }

    private static byte[] LoadKey(string stateDirectory)
    {
        var path = Path.Combine(stateDirectory, "reveal.key");
        if (!File.Exists(path))
        {
            var temporary = Path.Combine(stateDirectory, $"reveal.{Guid.NewGuid():N}.tmp");
            try
            {
                File.WriteAllBytes(temporary, RandomNumberGenerator.GetBytes(32));
                try
                {
                    File.Move(temporary, path);
                }
                catch (IOException) when (File.Exists(path))
                {
                    // A separately started server published the key first.
                }
            }
            finally
            {
                File.Delete(temporary);
            }
        }
        var result = File.ReadAllBytes(path);
        if (result.Length != 32)
            throw new InvalidDataException("Повреждён локальный ключ контекста");
        return result;
    }

    private PublicBank Load(string path, bool voice, SqliteConnection db, SqliteTransaction transaction)
    {
        using var document = JsonDocument.Parse(File.ReadAllText(path, Encoding.UTF8));
        var root = document.RootElement;
        var entries = root.ValueKind == JsonValueKind.Array ? root : root.GetProperty("questions");
        var title = root.ValueKind == JsonValueKind.Object && root.TryGetProperty("title", out var name)
            && name.ValueKind == JsonValueKind.String ? name.GetString() : null;
        var questions = new List<PublicQuestion>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var number = 0;
        foreach (var entry in entries.EnumerateArray())
        {
            number++;
            try
            {
                var (question, record, sourceKey) = Normalize(entry, voice);
                if (!ids.Add(question.Id))
                    continue;
                questions.Add(question);
                using var insert = db.Command("INSERT OR IGNORE INTO versions VALUES ($id, $record)",
                    ("$id", question.Id), ("$record", record));
                insert.Transaction = transaction;
                insert.ExecuteNonQuery();
                if (sourceKey is not null)
                {
                    using var source = db.Command("INSERT OR IGNORE INTO voice_versions VALUES ($id, $source)",
                        ("$id", question.Id), ("$source", sourceKey));
                    source.Transaction = transaction;
                    source.ExecuteNonQuery();
                }
            }
            catch (Exception error) when (error is KeyNotFoundException or InvalidOperationException
                or InvalidDataException or FormatException)
            {
                throw new InvalidDataException($"Некорректный вопрос №{number}: {error.Message}", error);
            }
        }
        if (questions.Count == 0)
            throw new InvalidDataException("В базе нет вопросов");
        return new PublicBank(voice ? "telegram-voice" : "telegram-quiz",
            string.IsNullOrEmpty(title) ? "Что ты сейчас сказал?" : title, questions);
    }

    private (PublicQuestion Public, string Record, string? SourceKey) Normalize(JsonElement entry, bool voice)
    {
        var text = NonEmpty(entry.GetProperty("text"));
        var answers = entry.GetProperty("answers").EnumerateArray().Select(NonEmpty).ToArray();
        if (answers.Length < 2 || !entry.GetProperty("correctIndex").TryGetInt32(out var correct)
            || correct < 0 || correct >= answers.Length)
            throw new InvalidDataException("Ожидались варианты ответа и корректный индекс автора");
        var (source, sourceJson) = NormalizeSource(entry);
        if (voice && source is null)
            throw new InvalidDataException("Голосовой вопрос должен ссылаться на оригинал");
        var stable = entry.TryGetProperty("id", out var stableId) ? CanonicalJson.Dump(stableId) : "null";
        var record = "{\"answers\":[" + string.Join(",", answers.Select(CanonicalJson.Quote)) +
            "],\"correctIndex\":" + correct.ToString(Invariant) + ",\"source\":" + sourceJson +
            ",\"stableId\":" + stable + ",\"text\":" + CanonicalJson.Quote(text) + "}";
        var id = Convert.ToHexStringLower(Digest(voice ? "voice-question" : "question", Utf8(record)).AsSpan(0, 20));
        var sourceKey = voice
            ? Convert.ToHexStringLower(Digest("voice-source", Utf8(MediaPayload(source!.ChatId, source.MessageId))))
            : null;
        return (new PublicQuestion(id, text, answers), record, sourceKey);
    }

    private static string NonEmpty(JsonElement value)
    {
        var result = CanonicalJson.Strip(value.GetString() ?? "");
        return result.Length > 0 ? result : throw new InvalidDataException("Ожидалась непустая строка");
    }

    private static (QuestionSource? Value, string Json) NormalizeSource(JsonElement entry)
    {
        if (!entry.TryGetProperty("source", out var source) || source.ValueKind == JsonValueKind.Null)
            return (null, "null");
        var chat = source.GetProperty("chatId").GetString();
        if (string.IsNullOrEmpty(chat) || !source.GetProperty("messageId").TryGetInt64(out var id) || id <= 0)
            throw new InvalidDataException("Некорректный источник вопроса");
        var startExists = source.TryGetProperty("start", out var start);
        var endExists = source.TryGetProperty("end", out var end);
        var prefix = "{\"chatId\":" + CanonicalJson.Quote(chat);
        var message = ",\"messageId\":" + id.ToString(Invariant);
        if (!startExists && !endExists)
            return (new QuestionSource(chat, id, null, null), prefix + message + "}");
        if (!startExists || !endExists || !start.TryGetDouble(out var left) || !end.TryGetDouble(out var right)
            || !double.IsFinite(left) || !double.IsFinite(right) || left < 0 || left >= right)
            throw new InvalidDataException("Некорректные границы фрагмента вопроса");
        return (new QuestionSource(chat, id, left, right), prefix + ",\"end\":" + CanonicalJson.Number(end)
            + message + ",\"start\":" + CanonicalJson.Number(start) + "}");
    }

    private static Dictionary<string, string> ReadSources(SqliteConnection db, SqliteTransaction transaction)
    {
        using var command = db.Command("SELECT id, source_key FROM voice_versions ORDER BY id");
        command.Transaction = transaction;
        using var reader = command.ExecuteReader();
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        while (reader.Read())
            result.Add(reader.GetString(0), reader.GetString(1));
        return result;
    }

    public string? VoiceSource(string? questionId) => questionId is null ? null : VoiceSources.GetValueOrDefault(questionId);

    private (StoredQuestion? Question, bool Voice) Lookup(string? id)
    {
        if (id is null || id.Length != 40)
            return (null, false);
        using var db = Storage.Open(versions, SqliteOpenMode.ReadOnly);
        using var command = db.Command("""
            SELECT record, source_key FROM versions LEFT JOIN voice_versions USING(id) WHERE id=$id
            """, ("$id", id));
        using var reader = command.ExecuteReader();
        return reader.Read() ? (JsonSerializer.Deserialize<StoredQuestion>(reader.GetString(0), JsonOptions),
            !reader.IsDBNull(1)) : (null, false);
    }

    public AnswerResult? Answer(string? questionId, int choice)
    {
        var (record, voice) = Lookup(questionId);
        if (record is null || choice < 0 || choice >= record.Answers.Length)
            return null;
        var token = record.Source is null ? null : Token(voice ? "voice-context" : "context", CanonicalJson.Quote(questionId!));
        return new AnswerResult(choice == record.CorrectIndex, record.CorrectIndex, token);
    }

    internal QuestionSource? Source(string? token)
    {
        var payload = Verify("voice-context", token);
        var voice = payload.HasValue;
        payload ??= Verify("context", token);
        if (payload is not { ValueKind: JsonValueKind.String } valid)
            return null;
        var (record, voiceRecord) = Lookup(valid.GetString());
        return voiceRecord == voice ? record?.Source : null;
    }

    internal static string MediaPayload(string chat, long id) => "[" + CanonicalJson.Quote(chat) + "," + id.ToString(Invariant) + "]";
    private static byte[] Utf8(string value) => Encoding.UTF8.GetBytes(value);
    private byte[] Digest(string purpose, byte[] payload)
    {
        byte[] input = [.. Utf8(purpose + '\0'), .. payload];
        return HMACSHA256.HashData(key, input);
    }
    private static string Encode(byte[] value) => Convert.ToBase64String(value).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] Decode(string value) => Convert.FromBase64String(
        value.Replace('-', '+').Replace('_', '/').PadRight((value.Length + 3) / 4 * 4, '='));

    internal string Token(string purpose, string payloadJson)
    {
        var payload = Utf8(payloadJson);
        return Encode(payload) + "." + Encode(Digest(purpose, payload));
    }

    internal JsonElement? Verify(string purpose, string? token)
    {
        if (token is null || token.Length > 2048)
            return null;
        var parts = token.Split('.');
        if (parts.Length != 2)
            return null;
        try
        {
            var payload = Decode(parts[0]);
            if (!CryptographicOperations.FixedTimeEquals(Decode(parts[1]), Digest(purpose, payload)))
                return null;
            using var document = JsonDocument.Parse(payload);
            return document.RootElement.Clone();
        }
        catch (Exception error) when (error is FormatException or JsonException)
        {
            return null;
        }
    }
}
