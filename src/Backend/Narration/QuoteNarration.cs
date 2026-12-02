using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;

namespace WhoSaidThat;

internal sealed record NarrationAudio(byte[] Bytes, string ContentType);

internal sealed class QuoteNarration(RuntimePaths paths, ILogger<QuoteNarration> logger) : IDisposable
{
    private readonly Lazy<Dictionary<string, string>> clips = new(() => ReadClips(paths.NarrationClips, logger));
    private readonly MemoryCache generated = new(new MemoryCacheOptions { SizeLimit = 24 });
    private readonly SemaphoreSlim renderLock = new(1);
    private Process? worker;

    private bool HasModel => File.Exists(paths.NarrationWorker) && File.Exists(paths.NarrationModel);

    public bool Available => clips.Value.Count > 0 || HasModel;

    public async Task<NarrationAudio?> Render(string text, CancellationToken cancellationToken)
    {
        if (clips.Value.TryGetValue(text, out var clip))
            return new NarrationAudio(Convert.FromBase64String(clip), "audio/mpeg");
        if (!HasModel)
            return null;

        await renderLock.WaitAsync(cancellationToken);
        try
        {
            if (generated.TryGetValue(text, out NarrationAudio? cached))
                return cached;

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(45));
            worker ??= StartWorker();
            await worker.StandardInput.WriteLineAsync(JsonSerializer.Serialize(text).AsMemory(), timeout.Token);
            var line = await worker.StandardOutput.ReadLineAsync(timeout.Token);
            if (string.IsNullOrWhiteSpace(line))
                throw new IOException("Silero worker returned no audio.");

            var result = new NarrationAudio(Convert.FromBase64String(line), "audio/wav");
            generated.Set(text, result, new MemoryCacheEntryOptions { Size = 1 });
            return result;
        }
        catch (Exception error) when (error is IOException or Win32Exception or InvalidOperationException or
                                       FormatException or OperationCanceledException)
        {
            StopWorker();
            cancellationToken.ThrowIfCancellationRequested();
            logger.LogWarning("Silero недоступен ({FailureType}).", error.GetType().Name);
            throw new IOException("Локальная озвучка недоступна.", error);
        }
        finally
        {
            renderLock.Release();
        }
    }

    private Process StartWorker()
    {
        var options = new ProcessStartInfo(paths.Python)
        {
            WorkingDirectory = paths.Root,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false),
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var argument in new[] { "-B", "-X", "utf8", "-u", paths.NarrationWorker, paths.NarrationModel })
            options.ArgumentList.Add(argument);

        var process = Process.Start(options) ?? throw new IOException("Silero worker did not start.");
        process.ErrorDataReceived += (_, _) => { };
        process.BeginErrorReadLine();
        return process;
    }

    private static Dictionary<string, string> ReadClips(string path, ILogger logger)
    {
        if (!File.Exists(path))
            return new Dictionary<string, string>(StringComparer.Ordinal);
        try
        {
            using var file = File.OpenRead(path);
            return JsonSerializer.Deserialize<Dictionary<string, string>>(file) ?? new(StringComparer.Ordinal);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            logger.LogWarning("Файл готовой озвучки недоступен ({FailureType}).", error.GetType().Name);
            return new Dictionary<string, string>(StringComparer.Ordinal);
        }
    }

    private void StopWorker()
    {
        if (worker is null)
            return;
        try
        {
            if (!worker.HasExited)
                worker.Kill(entireProcessTree: true);
        }
        catch (InvalidOperationException)
        {
            // Already exited.
        }
        finally
        {
            worker.Dispose();
            worker = null;
        }
    }

    public void Dispose()
    {
        StopWorker();
        generated.Dispose();
        renderLock.Dispose();
    }
}
