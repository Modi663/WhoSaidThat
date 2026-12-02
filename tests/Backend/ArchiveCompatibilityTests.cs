using Microsoft.VisualStudio.TestTools.UnitTesting;
using WhoSaidThat;

namespace WhatDidYouJustSay.Tests;

[TestClass]
public sealed class ArchiveCompatibilityTests
{
    [TestMethod]
    public void LegacyIdsAndSignedLinksSurviveTheRegistryMigration()
    {
        using var fixture = new QuizFixture();
        fixture.SeedLegacyState();
        var bank = fixture.OpenBank();
        Assert.AreEqual(QuizFixture.ClassicId, bank.Classic.Questions.Single().Id);
        Assert.AreEqual(QuizFixture.VoiceId, bank.Voice!.Questions.Single().Id);
        Assert.AreEqual(QuizFixture.VoiceSource, bank.VoiceSource(QuizFixture.VoiceId));

        var classic = bank.Answer(QuizFixture.ClassicId, 0);
        Assert.IsNotNull(classic);
        Assert.IsFalse(classic.Correct);
        Assert.AreEqual(QuizFixture.ClassicToken, classic.ContextToken);
        var previous = bank.Answer(QuizFixture.OldVoiceId, 0);
        Assert.IsNotNull(previous);
        Assert.IsFalse(previous.Correct);
        Assert.AreEqual(QuizFixture.OldVoiceToken, previous.ContextToken);

        var archive = new TelegramContext(fixture.Index, bank);
        var revealed = archive.Get(QuizFixture.OldVoiceToken, 1);
        Assert.IsNotNull(revealed);
        Assert.AreEqual(42L, revealed.Source.Id);
        Assert.AreEqual(1e-5, revealed.Source.Start);
        Assert.AreEqual(20000.0, revealed.Source.End);
        Assert.IsNull(archive.Get(QuizFixture.OldVoiceToken + "x", 1));
    }

    [TestMethod]
    public void PersistedVoiceMarksFollowRevisedQuestionAndStayPrivateToPlayer()
    {
        using var fixture = new QuizFixture();
        fixture.SeedLegacyState();
        var bank = fixture.OpenBank();
        var progress = new VoiceProgress(fixture.Progress);
        progress.MarkAnswered("old-player", QuizFixture.VoiceSource);

        var old = progress.Snapshot("old-player", bank.VoiceSources);
        string[] aliases = [QuizFixture.VoiceId, QuizFixture.OldVoiceId];
        CollectionAssert.AreEqual(aliases, old.Completed.ToArray());
        CollectionAssert.AreEqual(aliases, old.Closed.ToArray());
        Assert.IsFalse(progress.SetClosed("new-player", QuizFixture.VoiceSource, true));
        Assert.IsEmpty(progress.Snapshot("new-player", bank.VoiceSources).Completed);

        using (var database = QuizFixture.Open(fixture.Progress))
        using (var time = database.CreateCommand())
        {
            time.CommandText = "SELECT answered_at FROM voice_progress WHERE player='old-player'";
            Assert.AreEqual("2000-01-01 00:00:00", time.ExecuteScalar());
        }

        Assert.IsTrue(progress.SetClosed("old-player", QuizFixture.VoiceSource, false));
        var restarted = new VoiceProgress(fixture.Progress).Snapshot("old-player", bank.VoiceSources);
        CollectionAssert.AreEqual(aliases, restarted.Completed.ToArray());
        Assert.IsEmpty(restarted.Closed);
    }
}
