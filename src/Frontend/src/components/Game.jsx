import { ModeSymbol } from './ModeSelector.jsx';
import { TelegramContext } from './TelegramContext.jsx';
import { VoiceExclusion } from './VoiceExclusion.jsx';

function RoundProgress({ number, total, answered }) {
  return (
    <div className="progress-area">
      <div className="progress-caption">
        <span>Вопрос <b id="question-number">{String(number).padStart(2, '0')}</b>
          <span className="progress-total"> / <span id="question-total">{total}</span></span>
        </span>
        <span id="completed-count">Пройдено {answered} из {total}</span>
      </div>
      <div className="progress-track" id="progress" role="progressbar" aria-label="Пройдено вопросов"
        aria-valuemin={0} aria-valuemax={total} aria-valuenow={answered}>
        <span id="progress-fill" style={{ width: `${100 * answered / total}%` }} />
      </div>
    </div>
  );
}

function SpeechControls({ speech }) {
  return (
    <>
      <div className="answer-toolbar">
        <h3 className="answer-heading" id="answer-heading">Выбери автора</h3>
        <div className="sound-controls">
          <button id="speech-toggle" type="button" className="button sound-button"
            aria-label={speech.muted ? speech.label : 'Звук'} aria-pressed={!speech.muted && speech.available}
            disabled={!speech.available} onClick={speech.toggle}>
            <span aria-hidden="true">♪</span>
            <span id="speech-label">{speech.label}</span>
          </button>
          <button id="speech-repeat" type="button" className="button sound-button"
            disabled={!speech.canRepeat} onClick={speech.repeat}>
            <span aria-hidden="true">⟳</span> Повторить
          </button>
        </div>
      </div>
      <p id="speech-status" className="speech-status" role="status">{speech.status}</p>
    </>
  );
}

function AnswerOptions({ question, entry, busy, choose }) {
  return (
    <div id="answers" className="answers" role="group" aria-labelledby="answer-heading">
      {question.answers.map((answer, position) => {
        const correct = entry?.correctIndex === answer.index;
        const wrong = !correct && entry?.choice === answer.index;
        const result = correct ? 'right' : wrong ? 'wrong' : '';
        const label = correct ? 'правильный ответ' : wrong ? 'неверный ответ' : null;
        return (
          <button key={answer.index} type="button" className={`answer${result ? ` ${result}` : ''}`}
            disabled={busy} aria-disabled={entry ? true : undefined} tabIndex={entry ? -1 : undefined}
            aria-label={label ? `${answer.text} — ${label}` : undefined}
            aria-keyshortcuts={position < 9 ? String(position + 1) : undefined}
            onClick={() => { if (!entry) choose(answer.index); }}>
            <span className="answer-key" aria-hidden="true">{position + 1}</span>
            <span>{answer.text}</span>
            <span className="answer-mark" aria-hidden="true">{correct ? '✓' : wrong ? '×' : ''}</span>
          </button>
        );
      })}
    </div>
  );
}

export function Game({ state, model, actions, speech, api }) {
  const { mode, party, busy, progress, answerStatus } = state;
  const { question, entry, source, completedCount } = model;
  const number = completedCount + (entry ? 0 : 1);
  const total = party.deck.length;
  const author = entry && question.answers.find(answer => answer.index === entry.correctIndex)?.text;
  const voice = mode === 'voice';
  const revealedSource = Boolean(api && entry && source);

  return (
    <section id="game" className="game" aria-label="Викторина">
      <RoundProgress number={number} total={total} answered={completedCount} />
      <div id="question-panel" className="question-enter" key={`${party.id}:${question.id}`}>
        <div className="quote-card" id="quote-card" hidden={revealedSource}>
          <span className="quote-mark" aria-hidden="true">“</span>
          <span className="quote-spark" aria-hidden="true">✦</span>
          <h2 id="quote" tabIndex={-1} className={question.text.length > 160 ? 'long' : undefined}>{question.text}</h2>
        </div>
        <TelegramContext api={api} entry={revealedSource ? source : null} inline />
        <SpeechControls speech={speech} />
        <AnswerOptions question={question} entry={entry} busy={busy} choose={actions.choose} />
        <button id="skip" type="button" className="button outline skip-button" hidden={Boolean(entry)}
          disabled={busy} onClick={actions.skip}>Пропустить</button>
      </div>
      <div id="feedback-row" className="feedback-row" hidden={!entry}>
        <p id="feedback" className={entry?.correct ? 'feedback' : 'feedback miss'} role="status">
          {entry && `${entry.correct ? 'Верно!' : 'Мимо!'} Автор — ${author}.`}
        </p>
        <button id="next" type="button" className="button primary" disabled={busy} onClick={actions.next}>
          {completedCount === total ? 'Посмотреть результат' : 'Следующая цитата'}
        </button>
      </div>
      {voice && entry && <VoiceExclusion id="voice-close" className="voice-close" explain excluded={progress?.closed.has(question.id)}
        disabled={busy || !progress} toggle={() => actions.toggleClosed(question.id)} />}
      <p id="answer-status" className={busy ? 'answer-status' : 'answer-status error'} role="status">{answerStatus}</p>
    </section>
  );
}

export function Results({ state, model, actions }) {
  const { party, busy } = state;
  const { correct, incorrect, skipped } = model.stats;
  const { percent } = model;
  return (
    <section id="results" className="results" aria-labelledby="result-title">
      <span className="result-spark" aria-hidden="true">✦</span>
      <h2 id="result-title" tabIndex={-1}>Итоги партии</h2>
      <p id="result-score" className="result-score">{percent}%</p>
      <p id="result-detail" className="result-detail">Правильных ответов — {correct} из {party.deck.length}</p>
      <p id="result-stats" className="result-stats">Неверно {incorrect} · Пропущено {skipped}</p>
      <div className="result-bar" aria-hidden="true"><span id="result-fill" style={{ width: `${percent}%` }} /></div>
      <div className="empty-actions">
        <button type="button" className="button primary replay" disabled={busy} onClick={() => actions.replay()}>
          Переиграть партию
        </button>
        <button type="button" className="button outline" disabled={busy} onClick={() => actions.newRound()}>
          Новая партия
        </button>
      </div>
    </section>
  );
}

export function EmptyVoice({ state, actions, bank }) {
  const { empty, busy, progress } = state;
  const loading = empty === 'loading';
  const unavailable = empty === 'unavailable';
  const replayable = empty === 'exhausted' && bank?.questions.some(question => !progress?.closed.has(question.id));
  const title = loading ? 'Загружаю голосовые…' : unavailable ? 'Прогресс недоступен'
    : replayable ? 'Новых цитат пока нет' : 'Все цитаты исключены';
  const description = loading ? '' : unavailable ? 'Попробуй обновить прогресс и снова начать партию.'
    : replayable ? 'Можно собрать партию из уже сыгранных цитат.' : 'Снять отметку можно в разделе «Исключённые цитаты».';

  return (
    <section id="voice-empty" className="results voice-empty" aria-labelledby="voice-empty-title">
      <ModeSymbol voice />
      <h2 id="voice-empty-title" tabIndex={-1}>{title}</h2>
      {description && <p id="voice-empty-description">{description}</p>}
      <div className="empty-actions">
        <button id="voice-empty-all" className="button primary" type="button" hidden={!replayable} disabled={busy}
          onClick={() => actions.newRound({ voiceFilter: 'all' })}>Включить сыгранные цитаты</button>
        <button id="voice-retry" className="button primary" type="button" hidden={!unavailable} disabled={busy}
          onClick={() => actions.newRound()}>Попробовать снова</button>
        <button id="voice-empty-back" className="button outline" type="button" disabled={busy}
          onClick={() => actions.switchMode('classic')}>В классику</button>
      </div>
    </section>
  );
}
