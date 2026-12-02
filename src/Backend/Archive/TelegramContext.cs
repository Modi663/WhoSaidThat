using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace WhoSaidThat;

public sealed record ContextMedia(string Url, string Type);
public sealed record ContextReply(long Id, string? Author, string? Text);
public sealed record ContextSource(long Id, string? TelegramUrl, double? Start, double? End);
public sealed record ContextMessage(long Id, string? Author, string? Date, string Text, string Kind, bool Highlight,
    ContextReply? Reply, string? Transcript, ContextMedia? Media, string? TelegramUrl);
public sealed record ContextResponse(IReadOnlyList<ContextMessage> Messages, ContextSource Source);
public sealed record MediaFile(string Path, string MimeType, string Kind);

public sealed class TelegramContext
{
    private static readonly Dictionary<string, (string Kind, string Mime)> MediaTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".ogg"] = ("audio", "audio/ogg"),
        [".oga"] = ("audio", "audio/ogg"),
        [".opus"] = ("audio", "audio/ogg"),
        [".mp3"] = ("audio", "audio/mpeg"),
        [".wav"] = ("audio", "audio/wav"),
        [".m4a"] = ("audio", "audio/mp4"),
        [".mp4"] = ("video", "video/mp4"),
        [".webm"] = ("video", "video/webm"),
        [".jpg"] = ("image", "image/jpeg"),
        [".jpeg"] = ("image", "image/jpeg"),
        [".png"] = ("image", "image/png"),
        [".gif"] = ("image", "image/gif"),
        [".webp"] = ("image", "image/webp"),
    };

    private readonly string index;
    private readonly QuestionBank bank;

    public TelegramContext(string indexPath, QuestionBank bank)
    {
        index = Path.GetFullPath(indexPath);
        this.bank = bank;
    }

    public ContextResponse? Get(string? token, int radius)
    {
        var source = bank.Source(token);
        if (source is null || !File.Exists(index))
            return null;
        using var database = Storage.Open(index, SqliteOpenMode.ReadOnly);
        using var command = database.Command("""
            WITH anchor AS (
                SELECT seq FROM messages WHERE chat_id=$chat AND id=$id
            ), before AS (
                SELECT id FROM messages WHERE chat_id=$chat AND seq < (SELECT seq FROM anchor)
                ORDER BY seq DESC LIMIT $radius
            ), after AS (
                SELECT id FROM messages WHERE chat_id=$chat AND seq > (SELECT seq FROM anchor)
                ORDER BY seq LIMIT $radius
            ), selected AS (
                SELECT id FROM before UNION ALL SELECT $id FROM anchor UNION ALL SELECT id FROM after
            )
            SELECT m.id,m.sender_name,m.date,m.text,COALESCE(m.media_type,m.kind),m.reply_to,
                   r.sender_name,r.text,t.text,m.media_path,COALESCE(m.media_root,c.archive_root),m.telegram_url
            FROM selected JOIN messages m ON m.chat_id=$chat AND m.id=selected.id
            JOIN chats c ON c.chat_id=m.chat_id
            LEFT JOIN transcriptions t ON t.chat_id=m.chat_id AND t.id=m.id
                AND t.status IN ('success', 'unintelligible')
            LEFT JOIN messages r ON r.chat_id=m.chat_id AND r.id=m.reply_to AND m.reply_peer_id IS NULL
            ORDER BY m.seq
            """, ("$chat", source.ChatId), ("$id", source.MessageId), ("$radius", Math.Clamp(radius, 1, 30)));
        using var reader = command.ExecuteReader();
        var messages = new List<ContextMessage>();
        while (reader.Read())
        {
            var id = reader.GetInt64(0);
            var reply = reader.IsDBNull(5) ? null : new ContextReply(reader.GetInt64(5),
                reader.NullableString(6), reader.NullableString(7));
            var media = ResolveMedia(reader.NullableString(10), reader.NullableString(9));
            var attachment = media is null ? null : new ContextMedia(
                "/api/media/" + bank.Token("media", QuestionBank.MediaPayload(source.ChatId, id)), media.Kind);
            messages.Add(new ContextMessage(id, reader.NullableString(1), reader.NullableString(2),
                reader.NullableString(3) ?? "", reader.GetString(4), id == source.MessageId, reply,
                reader.NullableString(8), attachment, TelegramLink(reader.NullableString(11))));
        }
        var selected = messages.Find(message => message.Highlight);
        return selected is null ? null : new ContextResponse(messages,
            new ContextSource(selected.Id, selected.TelegramUrl, source.Start, source.End));
    }

    public MediaFile? Media(string? token)
    {
        var value = bank.Verify("media", token);
        if (value is not { ValueKind: JsonValueKind.Array } payload || payload.GetArrayLength() != 2
            || payload[0].ValueKind != JsonValueKind.String || payload[1].ValueKind != JsonValueKind.Number
            || !payload[1].TryGetInt64(out var id) || !File.Exists(index))
            return null;
        using var database = Storage.Open(index, SqliteOpenMode.ReadOnly);
        using var query = database.Command("""
            SELECT m.media_path,COALESCE(m.media_root,c.archive_root)
            FROM messages m JOIN chats c ON c.chat_id=m.chat_id
            WHERE m.chat_id=$chat AND m.id=$id
            """, ("$chat", payload[0].GetString()!), ("$id", id));
        using var reader = query.ExecuteReader();
        return reader.Read() ? ResolveMedia(reader.NullableString(1), reader.NullableString(0)) : null;
    }

    private static string? TelegramLink(string? link) =>
        Uri.TryCreate(link, UriKind.Absolute, out var uri) && uri.Scheme == "https"
            && uri.Authority is "t.me" or "telegram.me" && uri.UserInfo.Length == 0 ? link : null;

    private static MediaFile? ResolveMedia(string? root, string? relative)
    {
        var safePath = MediaPath.Resolve(root, relative);
        if (safePath is null)
            return null;
        var (kind, mime) = MediaTypes.GetValueOrDefault(Path.GetExtension(safePath), ("file", "application/octet-stream"));
        return new MediaFile(safePath, mime, kind);
    }
}

internal static class MediaPath
{
    internal static string? Resolve(string? root, string? relative)
    {
        if (string.IsNullOrEmpty(root) || string.IsNullOrEmpty(relative)
            || relative[0] is '/' or '\\' || relative.Contains(':') || relative.Contains('\0'))
            return null;
        var parts = relative.Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries)
            .Where(part => part != ".").ToArray();
        if (parts.Length == 0 || parts.Any(part => part.EndsWith(' ') || part.EndsWith('.')))
            return null;
        try
        {
            if (!Path.IsPathFullyQualified(root) || !Directory.Exists(root))
                return null;
            var archive = PhysicalPath(root);
            var proposed = Path.Combine(archive, Path.Combine(parts));
            if (!File.Exists(proposed))
                return null;
            var resolved = PhysicalPath(proposed);
            var boundary = Path.GetRelativePath(archive, resolved);
            return boundary != ".." && !boundary.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal)
                && !Path.IsPathRooted(boundary) ? resolved : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return null;
        }
    }

    private static string PhysicalPath(string path, int links = 0)
    {
        if (links >= 40)
            throw new IOException("Too many archive symlinks");
        var full = Path.GetFullPath(path);
        var current = Path.GetPathRoot(full)!;
        foreach (var part in full[current.Length..].Split([Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar],
            StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(current, part);
            FileSystemInfo entry = Directory.Exists(candidate) ? new DirectoryInfo(candidate) : new FileInfo(candidate);
            var target = entry.ResolveLinkTarget(returnFinalTarget: true);
            current = target is null ? candidate : PhysicalPath(target.FullName, links + 1);
        }
        return current;
    }
}
