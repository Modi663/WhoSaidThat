using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace WhatDidYouJustSay.Tests;

[TestClass]
public sealed class QuizHttpTests
{
    [TestMethod]
    public async Task PublicRoutesHideBankAnswersAndRejectForeignHostsAndOrigins()
    {
        using var fixture = new QuizFixture();
        await using var quiz = await fixture.Start();
        using var player = quiz.Player();

        using var index = await player.GetAsync("/");
        Assert.AreEqual(HttpStatusCode.OK, index.StatusCode);
        StringAssert.Contains(index.Headers.GetValues("Content-Security-Policy").Single(), "script-src 'self'");
        StringAssert.Contains(index.Headers.GetValues("Set-Cookie").Single(), "httponly", StringComparison.OrdinalIgnoreCase);
        using var script = await player.GetAsync("/assets/index-abcd1234.js");
        Assert.AreEqual("window.fixture = true", await script.Content.ReadAsStringAsync());
        using var unhashed = await player.GetAsync("/assets/debug.js");
        Assert.AreEqual(HttpStatusCode.NotFound, unhashed.StatusCode);
        using var privateIndex = await player.GetAsync("/data/telegram.sqlite");
        Assert.AreEqual(HttpStatusCode.NotFound, privateIndex.StatusCode);

        using var bankResponse = await player.GetAsync("/api/banks");
        var banks = await Read(bankResponse);
        var question = banks.GetProperty("voice").GetProperty("questions")[0];
        CollectionAssert.AreEquivalent(new[] { "answers", "id", "text" },
            question.EnumerateObject().Select(property => property.Name).ToArray());
        Assert.AreEqual(QuizFixture.VoiceId, question.GetProperty("id").GetString());

        using var mismatched = new HttpRequestMessage(HttpMethod.Get, "/api/banks");
        mismatched.Headers.Host = "foreign.example";
        using var hostDenied = await player.SendAsync(mismatched);
        Assert.AreEqual(HttpStatusCode.Forbidden, hostDenied.StatusCode);
        using var foreignVote = await quiz.Post(player, "/api/answer",
            new { questionId = QuizFixture.VoiceId, choice = 0 }, "https://foreign.example");
        Assert.AreEqual(HttpStatusCode.Forbidden, foreignVote.StatusCode);
    }

    [TestMethod]
    public async Task WrongVoteUnlocksTheIndexedWindowAndPermitsSeekingOriginalMedia()
    {
        using var fixture = new QuizFixture();
        await using var quiz = await fixture.Start();
        using var player = quiz.Player();
        using var before = await player.GetAsync("/api/context?token=" + QuizFixture.VoiceId);
        Assert.AreEqual(HttpStatusCode.NotFound, before.StatusCode);
        using var privateMedia = await player.GetAsync("/api/media/unknown");
        Assert.AreEqual(HttpStatusCode.NotFound, privateMedia.StatusCode);

        using var answer = await quiz.Post(player, "/api/answer", new { questionId = QuizFixture.VoiceId, choice = 0 });
        var result = await Read(answer);
        Assert.IsFalse(result.GetProperty("correct").GetBoolean());
        Assert.AreEqual(1, result.GetProperty("correctIndex").GetInt32());
        var token = result.GetProperty("contextToken").GetString();
        Assert.IsNotNull(token);
        using var context = await player.GetAsync("/api/context?radius=1&token=" + Uri.EscapeDataString(token));
        var revealed = await Read(context);
        var messages = revealed.GetProperty("messages");
        CollectionAssert.AreEqual(new[] { 41, 42, 43 }, messages.EnumerateArray()
            .Select(message => message.GetProperty("id").GetInt32()).ToArray());
        var selected = messages[1];
        Assert.IsTrue(selected.GetProperty("highlight").GetBoolean());
        Assert.AreEqual(41, selected.GetProperty("reply").GetProperty("id").GetInt32());
        Assert.AreEqual("Расшифровка цитаты", selected.GetProperty("transcript").GetString());
        Assert.AreEqual(JsonValueKind.Null, messages[2].GetProperty("media").ValueKind,
            "A relative file escaping the export root must remain private");

        using var range = new HttpRequestMessage(HttpMethod.Get, selected.GetProperty("media").GetProperty("url").GetString());
        range.Headers.Range = new RangeHeaderValue(0, 3);
        using var media = await player.SendAsync(range);
        Assert.AreEqual(HttpStatusCode.PartialContent, media.StatusCode);
        Assert.AreEqual($"bytes 0-3/{QuizFixture.MediaContent.Length}", media.Content.Headers.ContentRange?.ToString());
        Assert.AreEqual("audio/ogg", media.Content.Headers.ContentType?.MediaType);
        Assert.AreEqual("OggS", await media.Content.ReadAsStringAsync());
    }

    [TestMethod]
    public async Task ClosingVoiceItemsRequiresAVoteAndUsesThePlayerCookie()
    {
        using var fixture = new QuizFixture();
        await using var quiz = await fixture.Start();
        using var player = quiz.Player();
        using var otherPlayer = quiz.Player();
        const string progressPath = "/api/voice-progress";
        var mark = new { questionId = QuizFixture.VoiceId, closed = true };

        using var earlyMark = await quiz.Post(player, progressPath, mark);
        Assert.AreEqual(HttpStatusCode.Conflict, earlyMark.StatusCode);
        using var answered = await quiz.Post(player, "/api/answer", new { questionId = QuizFixture.VoiceId, choice = 1 });
        Assert.AreEqual(HttpStatusCode.OK, answered.StatusCode);
        using var close = await quiz.Post(player, progressPath, mark);
        CheckProgress(await Read(close), [QuizFixture.VoiceId], [QuizFixture.VoiceId]);
        using var other = await otherPlayer.GetAsync(progressPath);
        CheckProgress(await Read(other), [], []);
        using var reopen = await quiz.Post(player, progressPath, new { questionId = QuizFixture.VoiceId, closed = false });
        CheckProgress(await Read(reopen), [QuizFixture.VoiceId], []);
    }

    [TestMethod]
    public async Task NarrationReturnsTheLocalClipWithoutExposingTheClipLibrary()
    {
        using var fixture = new QuizFixture();
        await using var quiz = await fixture.Start();
        using var player = quiz.Player();
        using var banks = await player.GetAsync("/api/banks");
        Assert.IsTrue((await Read(banks)).GetProperty("narration").GetBoolean());
        using var clip = await quiz.Post(player, "/tts", new { text = QuizFixture.NarrationQuote });
        Assert.AreEqual(HttpStatusCode.OK, clip.StatusCode);
        Assert.AreEqual("audio/mpeg", clip.Content.Headers.ContentType?.MediaType);
        Assert.AreEqual("ID3", await clip.Content.ReadAsStringAsync());
        using var library = await player.GetAsync("/neural/clips.json");
        Assert.AreEqual(HttpStatusCode.NotFound, library.StatusCode);
    }

    private static async Task<JsonElement> Read(HttpResponseMessage response)
    {
        response.EnsureSuccessStatusCode();
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.Clone();
    }

    private static void CheckProgress(JsonElement snapshot, string[] completed, string[] closed)
    {
        CollectionAssert.AreEqual(completed, snapshot.GetProperty("completed").EnumerateArray()
            .Select(question => question.GetString()).ToArray());
        CollectionAssert.AreEqual(closed, snapshot.GetProperty("closed").EnumerateArray()
            .Select(question => question.GetString()).ToArray());
    }
}
