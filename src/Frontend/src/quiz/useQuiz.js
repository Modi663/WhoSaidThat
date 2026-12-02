import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  advanceQuizGame, availableVoiceQuestions, createQuizGame, quizGameMode, quizGameStats,
  recordQuizAnswer, replayQuizGame, scorePercent, skipQuizQuestion,
} from './model.js';
import { openQuizStore, removeQuizGames } from './storage.js';

const defaults = { questions: true, answers: true, size: 25, voiceFilter: 'new' };
const initialState = {
  mode: 'classic', party: null, busy: true, settings: defaults, progress: null,
  empty: null, saveStatus: '', voiceStatus: '', answerStatus: '', focus: null,
  games: [], selectedByMode: {},
};

function browserStorage(name) {
  try { return window[name]; }
  catch { return null; }
}

function gameId() {
  return window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function settingsFor(game) {
  return { ...defaults, ...game.settings, size: game.size };
}

function saveExcerpt(saved) {
  return { games: saved.games, selectedByMode: saved.selectedByMode };
}

function roundView(game, moveFocus) {
  return {
    mode: quizGameMode(game), party: game, settings: settingsFor(game), empty: null, answerStatus: '',
    focus: moveFocus && (game.phase === 'complete' ? 'result-title' : game.phase === 'revealed' ? 'next' : 'quote'),
  };
}

function noRoundView(mode, moveFocus) {
  return { mode, party: null, empty: 'no-party', answerStatus: '', focus: moveFocus ? 'no-party-title' : null };
}

function lastSelectedRound(games, selectedByMode, mode) {
  const matching = games.filter(game => quizGameMode(game) === mode);
  return matching.find(game => game.id === selectedByMode[mode]) ??
    matching.sort((first, second) => second.updatedAt - first.updatedAt)[0];
}

function summarize(games) {
  const total = { games: games.length, complete: 0, active: 0, answered: 0, correct: 0, incorrect: 0, skipped: 0 };
  for (const game of games) {
    const stats = quizGameStats(game);
    for (const key of Object.keys(stats)) total[key] += stats[key];
    total[game.phase === 'complete' ? 'complete' : 'active']++;
  }
  return total;
}

function questionKey(text, answers) {
  return JSON.stringify([text, answers]);
}

export function useQuiz(banks, api) {
  const [state, setState] = useState(initialState);
  const store = useRef(null);
  const running = useRef(false);
  const patch = useCallback(update => setState(current => ({ ...current, ...update })), []);

  // Old manually loaded rounds retain their original deck and safely match the classic source.
  const knownClassic = useMemo(() => {
    const keys = new Map();
    for (const question of banks.classic.questions) {
      const key = questionKey(question.text, question.answers);
      keys.set(key, keys.has(key) ? null : question.id);
    }
    return keys;
  }, [banks.classic]);

  const contextFor = useCallback((entry, question) => {
    if (!question || entry?.kind !== 'answer') return null;
    if (entry.contextToken) return entry;
    if (state.party?.remote) {
      // Saved wrong voice answers from before the migration can request their original now.
      return state.mode === 'voice' ? { ...entry, pendingContext: true } : null;
    }
    const choices = question.answers.toSorted((first, second) => first.index - second.index).map(answer => answer.text);
    const knownId = knownClassic.get(questionKey(question.text, choices));
    return knownId ? { ...entry, questionId: knownId, pendingContext: true } : null;
  }, [knownClassic, state.mode, state.party?.remote]);

  const persist = useCallback(async game => {
    if (store.current) {
      try {
        await store.current.put(game);
      } catch (error) {
        if (error.message === 'stale') throw error;
        store.current = null;
        patch({ saveStatus: 'Сохранение недоступно. Дальнейший прогресс останется на этой странице.' });
      }
    }
    setState(current => ({
      ...current, party: game,
      games: [...current.games.filter(item => item.id !== game.id), game],
      selectedByMode: { ...current.selectedByMode, [quizGameMode(game)]: game.id },
    }));
  }, [patch]);

  const applyProgress = useCallback(data => {
    if (!Array.isArray(data?.completed) || !Array.isArray(data.closed)) throw new Error('Invalid voice progress');
    const progress = { completed: new Set(data.completed), closed: new Set(data.closed) };
    patch({ progress, voiceStatus: '' });
    return progress;
  }, [patch]);

  const refreshProgress = useCallback(async () => {
    try { return applyProgress(await api.voiceProgress(AbortSignal.timeout(8000))); }
    catch {
      patch({ voiceStatus: 'Не удалось обновить прогресс голосовых.' });
      return null;
    }
  }, [api, applyProgress, patch]);

  const openRound = useCallback(async (game, moveFocus) => {
    const mode = quizGameMode(game);
    await store.current?.select(game.id, mode);
    patch(roundView(game, moveFocus));
    if (mode === 'voice') await refreshProgress();
  }, [patch, refreshProgress]);

  const beginRound = useCallback(async (mode, settings, previous, moveFocus = true) => {
    const bank = banks[mode];
    if (!bank) return;
    let playableBank = bank;
    if (mode === 'voice') {
      if (!previous) patch({ mode, party: null, empty: 'loading', settings, focus: null });
      const progress = await refreshProgress();
      const questions = progress && availableVoiceQuestions(bank.questions, progress, settings.voiceFilter);
      if (!questions?.length) {
        if (!progress && previous) return;
        await store.current?.select(null, mode);
        patch({ mode, settings, party: null, empty: progress ? 'exhausted' : 'unavailable',
          focus: moveFocus ? 'voice-empty-title' : null });
        return;
      }
      playableBank = { ...bank, questions };
    }
    const { size, voiceFilter, ...shuffle } = settings;
    const roundSettings = mode === 'voice' ? { ...shuffle, voiceFilter } : shuffle;
    const game = createQuizGame(playableBank, roundSettings, size, bank.title, gameId());
    await persist(game);
    patch(roundView(game, moveFocus));
  }, [banks, patch, persist, refreshProgress]);

  const openMode = useCallback(async (saved, mode, moveFocus) => {
    const selected = lastSelectedRound(saved.games, saved.selectedByMode, mode);
    if (selected) await openRound(selected, moveFocus);
    else if (saved.selectedByMode[mode] === null) {
      await store.current?.select(null, mode);
      patch({ ...noRoundView(mode, moveFocus), settings: defaults });
      if (mode === 'voice') await refreshProgress();
    } else {
      await beginRound(mode, defaults, null, moveFocus);
    }
  }, [beginRound, openRound, patch, refreshProgress]);

  const run = useCallback(async action => {
    if (running.current) return;
    running.current = true;
    patch({ busy: true });
    try {
      return await action();
    } catch (error) {
      if (error.message === 'stale' && store.current) {
        try {
          const saved = await store.current.load();
          setState(current => {
            const latest = saved.games.find(game => game.id === current.party?.id);
            const removed = current.party && !latest;
            const game = latest || (removed && lastSelectedRound(saved.games, saved.selectedByMode, current.mode));
            const view = game ? roundView(game, false) : removed ? noRoundView(current.mode, false) : null;
            return { ...current, ...saveExcerpt(saved), ...view,
              saveStatus: removed ? 'Эту партию удалили в другой вкладке.' :
                'Партия обновилась в другой вкладке. Показан последний сохранённый прогресс.' };
          });
        } catch {
          patch({ saveStatus: 'Не удалось восстановить изменения из другой вкладки.' });
        }
      } else {
        patch({ saveStatus: 'Не удалось открыть или сохранить партию.' });
      }
    } finally {
      running.current = false;
      patch({ busy: false });
    }
  }, [patch]);

  useEffect(() => {
    void run(async () => {
      store.current = await openQuizStore({ indexedDB: browserStorage('indexedDB'), storage: browserStorage('localStorage') }, 'telegram');
      if (!store.current.durable) patch({ saveStatus: 'Браузер отключил сохранение. Партии доступны до закрытия страницы.' });
      const saved = await store.current.load();
      patch(saveExcerpt(saved));
      const selected = saved.games.find(game => game.id === saved.activeId && banks[quizGameMode(game)]);
      const mode = saved.activeMode === 'voice' && banks.voice ? 'voice' : 'classic';
      if (selected) await openRound(selected, false);
      else if (saved.selectedByMode[mode] === null) await openMode(saved, mode, false);
      else await beginRound(mode, defaults, null, false);
    });
  }, [banks, beginRound, openMode, openRound, patch, run]);

  const party = state.party;
  const completedCount = party?.history.length ?? 0;
  const question = party && party.phase !== 'complete'
    ? party.deck[completedCount - Number(party.phase === 'revealed')] : null;
  const entry = party?.phase === 'revealed' ? party.history.at(-1) : null;
  const source = useMemo(() => contextFor(entry, question), [contextFor, entry, question]);
  const stats = useMemo(() => quizGameStats(party), [party]);
  const totals = useMemo(() => summarize(state.games), [state.games]);
  const modeParties = useMemo(() => state.games.filter(game => quizGameMode(game) === state.mode)
    .sort((first, second) => second.createdAt - first.createdAt), [state.games, state.mode]);
  const excludedVoiceQuestions = useMemo(() => banks.voice?.questions.filter(question => state.progress?.closed.has(question.id)) ?? [],
    [banks.voice, state.progress]);

  return {
    state,
    model: {
      question, entry, source, stats, totals, modeParties, excludedVoiceQuestions, completedCount, focus: state.focus,
      percent: scorePercent(stats.correct, party?.deck.length ?? 0),
      sourceName: party?.source ?? banks[state.mode]?.title ?? '',
      sourceCount: party?.remote === false ? party.deck.length : banks[state.mode]?.questions.length ?? 0,
      settingsChanged: Boolean(party && Object.entries(settingsFor(party)).some(([key, value]) => state.settings[key] !== value)),
    },
    actions: {
      contextFor,
      setSettings(values) { patch({ settings: { ...state.settings, ...values } }); },
      switchMode(mode) {
        if (mode === state.mode || !banks[mode]) return;
        return run(async () => {
          const saved = store.current ? await store.current.load() : state;
          patch(saveExcerpt(saved));
          await openMode(saved, mode, true);
        });
      },
      newRound(values) { return run(() => beginRound(state.mode, { ...state.settings, ...values }, party)); },
      replay() {
        if (!party) return;
        return run(async () => {
          const game = replayQuizGame(party, gameId());
          await persist(game);
          patch(roundView(game, true));
        });
      },
      resume(id) {
        if (id === party?.id) return;
        return run(async () => {
          const saved = store.current ? await store.current.load() : state;
          patch(saveExcerpt(saved));
          const game = saved.games.find(item => item.id === id);
          if (game) await openRound(game, true);
        });
      },
      removeParties(ids) {
        const current = new Set(modeParties.map(game => game.id));
        const selected = ids.filter(id => current.has(id));
        if (!selected.length) return false;
        return run(async () => {
          const saved = store.current ? await store.current.remove(selected) : removeQuizGames({
            ...saveExcerpt(state), activeId: party?.id ?? null, activeMode: state.mode,
          }, selected);
          patch(saveExcerpt(saved));
          if (party ? !saved.games.some(game => game.id === party.id) : saved.selectedByMode[state.mode] === null) {
            const replacement = lastSelectedRound(saved.games, saved.selectedByMode, state.mode);
            patch(replacement ? roundView(replacement, false) : noRoundView(state.mode, true));
          }
          return true;
        });
      },
      choose(index) {
        if (party?.phase !== 'question' || !question.answers.some(answer => answer.index === index)) return;
        return run(async () => {
          patch({ answerStatus: 'Проверяю ответ…', focus: null });
          let game;
          try {
            const result = party.remote ? await api.answer(question.id, index, AbortSignal.timeout(15000)) : undefined;
            game = recordQuizAnswer(party, index, result);
          } catch {
            patch({ answerStatus: 'Не удалось проверить ответ. Выбери вариант ещё раз.' });
            return;
          }
          await persist(game);
          const revealed = contextFor(game.history.at(-1), question);
          setState(current => ({
            ...current, answerStatus: '', focus: revealed ? 'voice-context-title' : 'next',
            progress: current.mode === 'voice' && current.progress
              ? { ...current.progress, completed: new Set([...current.progress.completed, question.id]) } : current.progress,
          }));
        });
      },
      skip() { return run(() => step(skipQuizQuestion)); },
      next() { return run(() => step(advanceQuizGame)); },
      toggleClosed(questionId) {
        return run(async () => {
          try {
            applyProgress(await api.setVoiceClosed(questionId, !state.progress?.closed.has(questionId), AbortSignal.timeout(8000)));
          } catch {
            patch({ voiceStatus: 'Не удалось изменить статус цитаты. Попробуй ещё раз.' });
          }
        });
      },
    },
  };

  async function step(change) {
    if (!party) return;
    const updated = change(party);
    if (updated === party) return;
    await persist(updated);
    patch({ answerStatus: '', focus: updated.phase === 'complete' ? 'result-title' : 'quote' });
  }
}
