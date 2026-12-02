import { useLayoutEffect, useRef } from 'react';
import { useQuiz } from './quiz/useQuiz.js';
import { useQuoteSpeech } from './quiz/useQuoteSpeech.js';
import { ModeSelector } from './components/ModeSelector.jsx';
import { Game, Results, EmptyVoice } from './components/Game.jsx';
import { Settings, History } from './components/PartyDetails.jsx';
import mascot from './assets/mascot.webp';
import './style.css';

function useQuizShortcuts({ party, busy }, question, choose) {
  useLayoutEffect(() => {
    if (!question || busy || party?.phase !== 'question') return undefined;

    function onKey(event) {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat ||
          event.target.closest?.('input, textarea, select, [contenteditable], audio, video') || !/^[1-9]$/.test(event.key)) return;
      const choice = question.answers[Number(event.key) - 1];
      if (choice) {
        event.preventDefault();
        choose(choice.index);
      }
    }

    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [party, busy, question, choose]);
}

export function App({ banks, api }) {
  const { state, actions, model } = useQuiz(banks, api);
  const { party, mode, empty, saveStatus, voiceStatus } = state;
  const { question, source, focus } = model;
  const shell = useRef(null);
  const lastFocus = useRef(null);
  const narration = useQuoteSpeech({
    text: party?.phase === 'complete' ? '' : question?.text || '',
    autoplay: !source,
    serverAvailable: Boolean(banks.narration),
  });
  const focusId = typeof focus === 'string' ? focus : focus?.id;

  useQuizShortcuts(state, question, actions.choose);
  useLayoutEffect(() => {
    if (!focusId) {
      lastFocus.current = null;
      return;
    }
    if (state.busy) return;
    const targetKey = `${party?.id || ''}:${party?.revision || 0}:${focusId}`;
    if (lastFocus.current === targetKey) return;
    const target = shell.current.querySelector(`#${CSS.escape(focusId)}`);
    if (target) {
      target.focus();
      lastFocus.current = targetKey;
    }
  }, [focusId, party?.id, party?.revision, state.busy]);

  return (
    <div className="shell" ref={shell}>
      <header className="topbar">
        <div className="wordmark"><span className="brand-mark" aria-hidden="true">«»</span>Цитатник</div>
      </header>
      <main>
        <section className="intro" aria-labelledby="main-title">
          <div className="intro-copy">
            <h1 id="main-title">Что ты сейчас <em>сказал?</em></h1>
            <p>Угадай, кто из своих выдал эту фразу.</p>
          </div>
          <div className="intro-art" aria-hidden="true">
            <span className="art-backdrop" />
            <img src={mascot} alt="" draggable={false} />
          </div>
        </section>

        <ModeSelector banks={banks} state={state} switchMode={actions.switchMode} enabled={Boolean(api)} />
        <p id="voice-status" className="save-status" role="status">{mode === 'voice' && voiceStatus}</p>
        <p id="save-status" className="save-status" role="status">{saveStatus}</p>

        <div className="game-layout">
          {party?.phase === 'complete' && <Results state={state} model={model} actions={actions} />}
          {party?.phase !== 'complete' && question &&
            <Game state={state} model={model} actions={actions} speech={narration} api={api} />}
          {!party && empty === 'no-party' &&
            <section id="no-party" className="results" aria-labelledby="no-party-title">
              <h2 id="no-party-title" tabIndex={-1}>Нет сохранённых партий</h2>
              <button id="restart" type="button" className="button primary" disabled={state.busy} onClick={() => actions.newRound()}>
                Начать новую партию
              </button>
            </section>}
          {!party && empty && empty !== 'no-party' &&
            <EmptyVoice state={state} actions={actions} bank={banks.voice} />}
          {!party && !empty && state.busy && <p className="game loading-game" role="status">Загружаю партию…</p>}
          <Settings state={state} model={model} actions={actions} />
          <History key={party?.id} state={state} model={model} actions={actions} api={api} />
        </div>
      </main>
    </div>
  );
}

export default App;
