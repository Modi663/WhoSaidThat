using System.Globalization;
using System.Numerics;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace WhoSaidThat;

internal static class Storage
{
    internal static SqliteConnection Open(string path, SqliteOpenMode mode = SqliteOpenMode.ReadWriteCreate)
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = mode,
            Pooling = false,
            DefaultTimeout = 30,
        }.ToString());
        try
        {
            connection.Open();
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    internal static SqliteCommand Command(this SqliteConnection connection, string sql,
        params (string Name, object Value)[] parameters)
    {
        var command = connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in parameters)
            command.Parameters.AddWithValue(name, value);
        return command;
    }

    internal static string? NullableString(this SqliteDataReader reader, int index) =>
        reader.IsDBNull(index) ? null : reader.GetString(index);
}

// Existing IDs and tokens were signed over Python json.dumps with sorted keys,
// no ASCII escaping, and no spaces. ASP.NET's encoder must not sign these bytes.
internal static class CanonicalJson
{
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

    internal static string Quote(string value)
    {
        var result = new StringBuilder(value.Length + 2).Append('"');
        foreach (var character in value)
        {
            switch (character)
            {
                case '"': result.Append("\\\""); break;
                case '\\': result.Append("\\\\"); break;
                case '\b': result.Append("\\b"); break;
                case '\f': result.Append("\\f"); break;
                case '\n': result.Append("\\n"); break;
                case '\r': result.Append("\\r"); break;
                case '\t': result.Append("\\t"); break;
                default:
                    if (character < ' ')
                        result.Append("\\u").Append(((int)character).ToString("x4", Invariant));
                    else
                        result.Append(character);
                    break;
            }
        }
        return result.Append('"').ToString();
    }

    internal static string Dump(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Object => "{" + string.Join(",", value.EnumerateObject()
            .OrderBy(property => property.Name, StringComparer.Ordinal)
            .Select(property => Quote(property.Name) + ":" + Dump(property.Value))) + "}",
        JsonValueKind.Array => "[" + string.Join(",", value.EnumerateArray().Select(Dump)) + "]",
        JsonValueKind.String => Quote(value.GetString()!),
        JsonValueKind.Number => Number(value),
        JsonValueKind.True => "true",
        JsonValueKind.False => "false",
        _ => "null",
    };

    internal static string Number(JsonElement value)
    {
        var raw = value.GetRawText();
        if (!raw.Contains('.') && !raw.Contains('e') && !raw.Contains('E'))
            return BigInteger.Parse(raw, Invariant).ToString(Invariant);

        var number = value.GetDouble();
        if (!double.IsFinite(number))
            throw new InvalidDataException("Некорректное числовое значение вопроса");
        var sign = double.IsNegative(number) ? "-" : "";
        var pieces = Math.Abs(number).ToString("R", Invariant).Split('E', 'e');
        var significand = pieces[0];
        var point = significand.IndexOf('.');
        if (point < 0)
            point = significand.Length;
        var digits = significand.Replace(".", "");
        var significantDigits = digits.TrimStart('0');
        if (significantDigits.Length == 0)
            return sign + "0.0";
        var decimalPoint = point - (digits.Length - significantDigits.Length);
        if (pieces.Length > 1)
            decimalPoint += int.Parse(pieces[1], Invariant);
        digits = significantDigits.TrimEnd('0');
        var exponent = decimalPoint - 1;
        if (exponent < -4 || exponent >= 16)
        {
            var mantissa = digits.Length > 1 ? digits.Insert(1, ".") : digits;
            return sign + mantissa + "e" + (exponent < 0 ? "-" : "+") + Math.Abs(exponent).ToString("D2", Invariant);
        }
        if (decimalPoint <= 0)
            return sign + "0." + new string('0', -decimalPoint) + digits;
        if (decimalPoint >= digits.Length)
            return sign + digits.PadRight(decimalPoint, '0') + ".0";
        return sign + digits.Insert(decimalPoint, ".");
    }

    internal static string Strip(string text)
    {
        var start = 0;
        var end = text.Length;
        while (start < end && IsPythonWhitespace(text[start]))
            start++;
        while (end > start && IsPythonWhitespace(text[end - 1]))
            end--;
        return text[start..end];
    }

    private static bool IsPythonWhitespace(char character) => char.IsWhiteSpace(character)
        || character is >= '\u001c' and <= '\u001f';
}
