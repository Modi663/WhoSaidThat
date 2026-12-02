using Microsoft.Data.Sqlite;

namespace WhoSaidThat;

public sealed record VoiceProgressSnapshot(IReadOnlyList<string> Completed, IReadOnlyList<string> Closed);

public sealed class VoiceProgress
{
    private const int SchemaVersion = 1;
    private readonly string path;

    public VoiceProgress(string databasePath)
    {
        path = Path.GetFullPath(databasePath);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var database = Storage.Open(path);
        using var transaction = database.BeginTransaction();
        using var version = database.Command("PRAGMA user_version");
        version.Transaction = transaction;
        var current = Convert.ToInt32(version.ExecuteScalar());
        if (current == 0)
        {
            using var setup = database.Command($"""
                CREATE TABLE voice_progress (
                    player TEXT NOT NULL, source_key TEXT NOT NULL,
                    answered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1)),
                    PRIMARY KEY (player, source_key));
                PRAGMA user_version={SchemaVersion};
                """);
            setup.Transaction = transaction;
            setup.ExecuteNonQuery();
        }
        else if (current != SchemaVersion)
            throw new InvalidDataException($"Неизвестная версия голосового прогресса: {current}");
        transaction.Commit();
    }

    public void MarkAnswered(string player, string sourceKey)
    {
        using var database = Storage.Open(path);
        using var record = database.Command("""
            INSERT INTO voice_progress (player, source_key) VALUES ($player, $source)
            ON CONFLICT (player, source_key) DO NOTHING
            """, ("$player", player), ("$source", sourceKey));
        record.ExecuteNonQuery();
    }

    public bool SetClosed(string player, string sourceKey, bool closed)
    {
        using var database = Storage.Open(path);
        using var update = database.Command("""
            UPDATE voice_progress SET closed=$closed WHERE player=$player AND source_key=$source
            """, ("$closed", closed ? 1 : 0), ("$player", player), ("$source", sourceKey));
        return update.ExecuteNonQuery() == 1;
    }

    public VoiceProgressSnapshot Snapshot(string player, IReadOnlyDictionary<string, string> voiceSources)
    {
        using var database = Storage.Open(path, SqliteOpenMode.ReadOnly);
        using var select = database.Command("SELECT source_key, closed FROM voice_progress WHERE player=$player",
            ("$player", player));
        using var reader = select.ExecuteReader();
        var rows = new Dictionary<string, bool>(StringComparer.Ordinal);
        while (reader.Read())
            rows.Add(reader.GetString(0), reader.GetBoolean(1));
        var completed = new List<string>();
        var closed = new List<string>();
        foreach (var (question, source) in voiceSources)
        {
            if (!rows.TryGetValue(source, out var isClosed))
                continue;
            completed.Add(question);
            if (isClosed)
                closed.Add(question);
        }
        return new VoiceProgressSnapshot(completed, closed);
    }
}
