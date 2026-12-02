namespace WhoSaidThat;

internal sealed record RuntimePaths(
    string Root, string Dist, string Questions, string? VoiceQuestions, string Index, string State,
    string NarrationClips, string NarrationWorker, string NarrationModel, string Python, int Port)
{
    private const string SolutionFile = "WhatDidYouJustSay.slnx";

    public static RuntimePaths From(IConfiguration config)
    {
        var options = config.GetSection("Quiz");
        var root = Path.GetFullPath(options["Root"] ?? FindRoot());
        string FromRoot(string value) => Path.GetFullPath(value, root);
        string PathSetting(string key, string fallback) => FromRoot(options[key] ?? fallback);

        var sourceTree = File.Exists(FromRoot(SolutionFile));
        var voice = PathSetting("VoiceQuestions", "data/questions-voice.json");
        var port = options.GetValue("Port", 8765);
        if (port is < 0 or > 65535)
            throw new InvalidOperationException("Quiz:Port должен быть в диапазоне 0–65535.");

        return new RuntimePaths(
            root,
            PathSetting("Dist", sourceTree ? "src/Frontend/dist" : "dist"),
            PathSetting("Questions", "data/questions.json"),
            File.Exists(voice) ? voice : null,
            PathSetting("Index", "data/telegram.sqlite"),
            PathSetting("State", "data/runtime"),
            PathSetting("NarrationClips", "neural/clips.json"),
            PathSetting("NarrationWorker", sourceTree ? "src/Backend/Narration/voice.py" : "Narration/voice.py"),
            PathSetting("NarrationModel", "neural/v5_6_ru.pt"),
            options["Python"] ?? "python",
            port);
    }

    private static string FindRoot()
    {
        if (File.Exists(Path.Combine(AppContext.BaseDirectory, "dist", "index.html")))
            return AppContext.BaseDirectory;

        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, SolutionFile)))
                return directory.FullName;
        }

        return AppContext.BaseDirectory;
    }
}
