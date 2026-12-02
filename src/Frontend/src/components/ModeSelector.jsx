const pluralRules = new Intl.PluralRules('ru');
const quoteEndings = { one: 'цитата', few: 'цитаты', many: 'цитат' };

export function citationCount(count) {
  return `${count} ${quoteEndings[pluralRules.select(count)] || 'цитаты'}`;
}

export function ModeSymbol({ voice }) {
  return (
    <span className="mode-symbol" aria-hidden="true">
      {voice ? <span className="mode-wave" /> : '«»'}
    </span>
  );
}

function ModeButton({ mode, active, disabled, count, switchMode }) {
  const voice = mode === 'voice';
  return (
    <button
      id={`mode-${mode}`}
      className="mode-option"
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={() => { if (!active) switchMode(mode); }}
    >
      <ModeSymbol voice={voice} />
      <span className="mode-copy">
        <strong>{voice ? 'Голосовые и кружки' : 'Классика'}</strong>
        <small id={`mode-${mode}-count`}>{count ? citationCount(count) : 'Набор недоступен'}</small>
      </span>
    </button>
  );
}

export function ModeSelector({ banks, state, enabled, switchMode }) {
  const { mode, busy, progress } = state;
  const voiceQuestions = banks.voice?.questions || [];
  const played = progress ? voiceQuestions.filter(question => progress.completed.has(question.id)).length : '—';
  const closed = progress ? voiceQuestions.filter(question => progress.closed.has(question.id)).length : '—';
  const fresh = progress ? voiceQuestions.filter(question => !progress.completed.has(question.id) && !progress.closed.has(question.id)).length : '—';

  return (
    <div id="quiz-modes" className="quiz-modes" hidden={!enabled}>
      <div className="mode-options" role="group" aria-label="Режим викторины">
        <ModeButton mode="classic" active={mode === 'classic'} count={banks.classic?.questions.length}
          disabled={busy || !banks.classic} switchMode={switchMode} />
        <ModeButton mode="voice" active={mode === 'voice'} count={voiceQuestions.length}
          disabled={busy || !voiceQuestions.length} switchMode={switchMode} />
      </div>
      <dl id="voice-progress" className="voice-progress" aria-label="Прогресс в голосовых" hidden={mode !== 'voice'}>
        <div><dt>Сыграно</dt><dd id="voice-completed">{played}</dd></div>
        <div><dt>Исключено</dt><dd id="voice-closed">{closed}</dd></div>
        <div><dt>Новых</dt><dd id="voice-new">{fresh}</dd></div>
      </dl>
    </div>
  );
}
