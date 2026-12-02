export function parsePublicBank(data, expectedId) {
  if (data?.id !== expectedId || !Array.isArray(data.questions) || !data.questions.length) {
    throw new Error('Сервер вернул некорректный набор цитат.');
  }
  const ids = new Set();
  const questions = data.questions.map(question => {
    const { id, text, answers } = question ?? {};
    if (typeof id !== 'string' || !id || ids.has(id) || typeof text !== 'string' || !text.trim() ||
        !Array.isArray(answers) || answers.length < 2 || answers.some(answer => typeof answer !== 'string' || !answer.trim())) {
      throw new Error('Сервер вернул некорректный вопрос.');
    }
    ids.add(id);
    return { id, text, answers };
  });
  return { id: expectedId, title: data.title || 'Что ты сейчас сказал?', questions };
}

function shuffle(items, random) {
  for (let index = items.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [items[index], items[other]] = [items[other], items[index]];
  }
  return items;
}

export function makeRound(bank, settings, random = Math.random, size = 'all') {
  const pool = bank.questions.slice();
  if (settings.questions) shuffle(pool, random);
  if (size !== 'all') pool.length = Math.min(size, pool.length);
  return pool.map(question => {
    const answers = question.answers.map((text, index) => ({ text, index }));
    return { id: question.id, text: question.text, answers: settings.answers ? shuffle(answers, random) : answers };
  });
}

export function scorePercent(correct, total) {
  return total > 0 ? Math.round(100 * correct / total) : 0;
}

export function quizGameMode(game) {
  return game?.bankId === 'telegram-voice' ? 'voice' : 'classic';
}

export function availableVoiceQuestions(questions, progress, filter) {
  return questions.filter(({ id }) => !progress.closed.has(id) &&
    (filter === 'all' || !progress.completed.has(id)));
}

export function replayQuizGame(game, id) {
  const now = Date.now();
  return { ...game, id, createdAt: now, updatedAt: now, phase: 'question', revision: 0, history: [] };
}

export function createQuizGame(bank, settings, size, source, id, random = Math.random) {
  return replayQuizGame({
    bankId: bank.id, source, remote: true, size, settings: { ...settings },
    deck: makeRound(bank, settings, random, size),
  }, id);
}

function updateQuizGame(game, phase, entry) {
  const history = entry ? [...game.history, entry] : game.history;
  return { ...game, phase, history, revision: game.revision + 1, updatedAt: Date.now() };
}

export function recordQuizAnswer(game, choice, response) {
  if (game.phase !== 'question') return game;
  const question = game.deck[game.history.length];
  if (!question.answers.some(answer => answer.index === choice)) return game;

  // Earlier versions saved imported rounds as complete, self-contained decks.
  const correctIndex = game.remote ? response?.correctIndex : question.answers.find(answer => answer.correct)?.index;
  const correct = choice === correctIndex;
  if (!question.answers.some(answer => answer.index === correctIndex) || (game.remote && correct !== response.correct)) {
    throw new Error('Не удалось проверить ответ.');
  }
  const contextToken = game.remote && typeof response.contextToken === 'string' ? response.contextToken : null;
  return updateQuizGame(game, 'revealed', { kind: 'answer', questionId: question.id, choice, correctIndex, correct, contextToken });
}

export function skipQuizQuestion(game) {
  if (game.phase !== 'question') return game;
  const questionId = game.deck[game.history.length].id;
  const phase = game.history.length + 1 === game.deck.length ? 'complete' : 'question';
  return updateQuizGame(game, phase, { kind: 'skip', questionId });
}

export function advanceQuizGame(game) {
  if (game.phase !== 'revealed') return game;
  return updateQuizGame(game, game.history.length === game.deck.length ? 'complete' : 'question');
}

export function quizGameStats(game) {
  const stats = { answered: 0, correct: 0, incorrect: 0, skipped: 0 };
  for (const entry of game?.history ?? []) {
    if (entry.kind === 'skip') {
      stats.skipped++;
    } else {
      stats.answered++;
      stats[entry.correct ? 'correct' : 'incorrect']++;
    }
  }
  return stats;
}
