import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  advanceQuizGame, availableVoiceQuestions, createQuizGame, makeRound,
  parsePublicBank, quizGameStats, recordQuizAnswer, replayQuizGame, scorePercent, skipQuizQuestion,
} from '../src/quiz/model.js';
import { openQuizStore } from '../src/quiz/storage.js';

const bankId = 'telegram-quiz';
const bank = (count = 2, id = bankId) => parsePublicBank({ id, title: 'Цитаты', questions:
  Array.from({ length: count }, (_, index) => ({ id: `question-${index}`, text: `Текст ${index}`, answers: ['А', 'Б', 'В', 'Г'] })),
}, id);
const settings = { questions: false, answers: false };

test('public banks reject the wrong mode, duplicate IDs and malformed questions', () => {
  assert.throws(() => parsePublicBank(bank(), 'telegram-voice'));
  const [first] = bank().questions;
  assert.throws(() => parsePublicBank({ id: bankId, questions: [first, first] }, bankId));
  assert.throws(() => parsePublicBank({ id: bankId, questions: [{ ...first, answers: [''] }] }, bankId));
});

test('question and answer shuffles are independent and keep original answer indices', () => {
  const original = bank();
  const questions = makeRound(original, { questions: true, answers: false }, () => 0);
  assert.equal(questions[0].text, 'Текст 1');
  assert.equal(questions[0].answers[0].text, 'А');
  const answers = makeRound(original, { questions: false, answers: true }, () => 0);
  assert.deepEqual(answers[0].answers.map(a => a.index), [1, 2, 3, 0]);
  assert.equal(answers[0].text, 'Текст 0');
  assert.equal(original.questions[0].answers[0], 'А');
});

test('only public fields survive bank normalization', () => {
  const [first] = bank().questions;
  const quiz = parsePublicBank({ id: bankId, questions: [{ ...first, correctIndex: 0, source: {} }] }, bankId);
  assert.deepEqual(quiz.questions[0], first);
});

test('score rounds to the nearest whole percent', () => {
  assert.equal(scorePercent(2, 3), 67);
  assert.equal(scorePercent(0, 3), 0);
  assert.equal(scorePercent(73, 73), 100);
});

test('games freeze their deck and distinguish revealed, skipped and completed answers', () => {
  const game = createQuizGame(bank(), settings, 25, 'Классика', 'one');
  const revealed = recordQuizAnswer(game, 0, { correct: true, correctIndex: 0 });
  assert.equal(revealed.phase, 'revealed');
  assert.equal(revealed.history[0].questionId, game.deck[0].id);
  assert.strictEqual(recordQuizAnswer(revealed, 2), revealed);
  const next = advanceQuizGame(JSON.parse(JSON.stringify(revealed)));
  const complete = skipQuizQuestion(next);
  assert.equal(complete.phase, 'complete');
  assert.deepEqual(quizGameStats(complete), { answered: 1, correct: 1, incorrect: 0, skipped: 1 });
  assert.equal(game.history.length, 0);
});

test('replay keeps the exact deck and starts an independent attempt without answers', () => {
  const original = createQuizGame(bank(), { ...settings, answers: true }, 'all', 'Классика', 'old', () => 0);
  const revealed = recordQuizAnswer(original, 0, { correct: true, correctIndex: 0 });
  const retry = replayQuizGame(revealed, 'retry');
  assert.equal(retry.id, 'retry');
  assert.equal(retry.phase, 'question');
  assert.deepEqual(retry.history, []);
  assert.equal(retry.revision, 0);
  assert.deepEqual(retry.deck, original.deck);
  assert.equal(revealed.history.length, 1);
});

test('an old local snapshot remains playable without parsing a user-supplied file', () => {
  const legacy = { remote: false, phase: 'question', revision: 0, history: [], deck: [{
    id: 'v1-saved', answers: [{ text: 'А', index: 0, correct: true }, { text: 'Б', index: 1, correct: false }],
  }] };
  assert.equal(recordQuizAnswer(legacy, 0).history[0].correct, true);
});

test('version one parties resume independently, including old saved mode and results', async () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const first = createQuizGame(bank(), settings, 'all', 'Классика', 'first');
  const second = createQuizGame(bank(2, 'telegram-voice'), settings, 25, 'Голосовые', 'second');
  values.set('quote-quiz:parties:v1:telegram', JSON.stringify({ active: 'first', 'game:first': first }));
  const store = await openQuizStore({ storage }, 'telegram');
  await store.put(recordQuizAnswer(first, 1, { correctIndex: 0, correct: false }));
  await store.put(second);
  await store.put(skipQuizQuestion(second));
  await store.put(skipQuizQuestion(skipQuizQuestion(second)));
  await store.select('first', 'classic');
  const restored = await (await openQuizStore({ storage }, 'telegram')).load();
  assert.equal(restored.activeId, 'first');
  assert.deepEqual(restored.selectedByMode, { classic: 'first', voice: 'second' });
  assert.equal(restored.games.find(game => game.id === 'first').history[0].correct, false);
  assert.equal(restored.games.find(game => game.id === 'second').phase, 'complete');
  await assert.rejects(store.put(skipQuizQuestion(second)), /stale/);
});

test('deletion repairs active selections and cannot be undone by a stale tab', async () => {
  const store = await openQuizStore({}, 'telegram');
  const remaining = createQuizGame(bank(), settings, 'all', 'Классика', 'remaining');
  const current = createQuizGame(bank(), settings, 'all', 'Классика', 'current');
  const voice = createQuizGame(bank(2, 'telegram-voice'), settings, 'all', 'Голосовые', 'voice');
  await store.put(remaining);
  await store.put(voice);
  await store.put(current);

  await store.remove(['current', 'current', 'unknown']);
  assert.equal((await store.load()).activeId, 'remaining');
  await assert.rejects(store.select('current', 'classic'), /stale/);
  await assert.rejects(store.put(skipQuizQuestion(current)), /stale/);

  await store.remove(['remaining']);
  const saved = await store.load();
  assert.equal(saved.activeId, null);
  assert.equal(saved.activeMode, 'classic');
  assert.deepEqual(saved.selectedByMode, { classic: null, voice: 'voice' });
  assert.deepEqual(saved.games.map(game => game.id), ['voice']);
});

test('each round length selects distinct questions and a bank update only affects new games', () => {
  for (const size of [25, 50, 100, 'all']) {
    const game = createQuizGame(bank(110), { ...settings, questions: true }, size, 'Test', 'game');
    assert.equal(game.deck.length, size === 'all' ? 110 : size);
    assert.equal(new Set(game.deck.map(question => question.id)).size, game.deck.length);
  }
  const previous = createQuizGame(bank(110), settings, 'all', 'Классика', 'before');
  const latest = createQuizGame(bank(111), settings, 'all', 'Классика', 'after');
  assert.equal(previous.deck.length, 110);
  assert.equal(latest.deck.length, 111);
});

test('new voice rounds exclude closed questions and new-only rounds also exclude answered questions', () => {
  const questions = ['new', 'played', 'closed'].map(id => ({ id }));
  const progress = { completed: new Set(['played', 'closed']), closed: new Set(['closed']) };
  assert.deepEqual(availableVoiceQuestions(questions, progress, 'new').map(({ id }) => id), ['new']);
  assert.deepEqual(availableVoiceQuestions(questions, progress, 'all').map(({ id }) => id), ['new', 'played']);
});

test('server-confirmed context is saved after both wrong and right answers', () => {
  const game = createQuizGame(bank(2, 'telegram-voice'), settings, 'all', 'Голосовые', 'one');
  const wrong = recordQuizAnswer(game, 0, { correctIndex: 1, correct: false, contextToken: 'proved' });
  assert.equal(wrong.history[0].contextToken, 'proved');
  const right = recordQuizAnswer(game, 1, { correctIndex: 1, correct: true, contextToken: 'proved' });
  assert.equal(right.history[0].contextToken, 'proved');
});
