using System.ComponentModel;
using System.Diagnostics;
using System.Net;

namespace WhoSaidThat;

public static class QuizApplication
{
    static QuizApplication() => SQLitePCL.Batteries_V2.Init();

    public static WebApplication Create(string[] args)
    {
        var builder = WebApplication.CreateBuilder(args);
        builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
        var paths = RuntimePaths.From(builder.Configuration);
        builder.WebHost.ConfigureKestrel(options =>
        {
            options.AddServerHeader = false;
            options.Limits.MaxRequestBodySize = QuizHttp.NarrationBodyLimit;
            options.Listen(IPAddress.Loopback, paths.Port);
        });

        builder.Services.AddSingleton(paths);
        builder.Services.AddSingleton<QuoteNarration>();
        builder.Services.AddSingleton(_ => new QuestionBank(paths.Questions, paths.State, paths.VoiceQuestions));
        builder.Services.AddSingleton(_ => new VoiceProgress(Path.Combine(paths.State, "voice-progress.sqlite")));
        builder.Services.AddSingleton(services => new TelegramContext(paths.Index, services.GetRequiredService<QuestionBank>()));

        var app = builder.Build();
        app.Use(QuizHttp.LocalRequestsOnly);
        app.UseExceptionHandler(error => error.Run(http =>
            QuizHttp.Error(500, "Не удалось обработать локальный запрос").ExecuteAsync(http)));
        app.MapQuizEndpoints(paths);

        if (builder.Configuration.GetValue<bool>("Quiz:OpenBrowser"))
            app.Lifetime.ApplicationStarted.Register(() => OpenBrowser(app));

        return app;
    }

    private static void OpenBrowser(WebApplication app)
    {
        var origin = app.Urls.FirstOrDefault();
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var url) || url.Scheme != "http" || url.Host != "127.0.0.1")
            return;
        try
        {
            using var browser = Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Win32Exception)
        {
            app.Logger.LogInformation("Откройте локальную викторину по адресу {Origin}.", origin);
        }
    }
}
