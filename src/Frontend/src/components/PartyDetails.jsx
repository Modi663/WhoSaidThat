import { useEffect, useRef, useState } from 'react';
import { citationCount } from './ModeSelector.jsx';
import { TelegramContext } from './TelegramContext.jsx';
import { VoiceExclusion, voiceReplayFilter } from './VoiceExclusion.jsx';

const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });

function Stats({ id, rows }) {
  return (
    <dl id={id} className="quiz-stats">
      {rows.map(([label, count]) => (
        <div key={label}><dt>{label}</dt><dd>{count}</dd></div>
      ))}
    </dl>
  );
}

function answerStats({ answered, correct, incorrect, skipped }) {
  return [
    ['Дано ответов', answered],
    ['Верно', correct],
    ['Неверно', incorrect],
    ['Пропущено', skipped],
  ];
}

function SavedParties({ parties, activeId, busy, resume, remove }) {
  const [selected, setSelected] = useState(new Set());
  const [confirmation, setConfirmation] = useState(null);
  const [failed, setFailed] = useState(false);
  const cancel = useRef(null);
  const deletion = useRef(null);
  const selectedIds = parties.filter(party => selected.has(party.id)).map(party => party.id);
  const allSelected = parties.length > 0 && selectedIds.length === parties.length;

  useEffect(() => {
    if (confirmation) cancel.current?.focus();
  }, [confirmation]);

  function select(id, checked) {
    setSelected(previous => {
      const updated = new Set(previous);
      if (checked) updated.add(id);
      else updated.delete(id);
      return updated;
    });
  }

  function cancelDeletion() {
    setConfirmation(null);
    setFailed(false);
    requestAnimationFrame(() => deletion.current?.focus());
  }

  async function confirmDeletion() {
    if (await remove(confirmation)) {
      setConfirmation(null);
      setSelected(new Set());
      setFailed(false);
    } else {
      setFailed(true);
    }
  }

  return (
    <details className="fold aside-fold" id="party-list">
      <summary>Сохранённые партии <span id="party-count">{parties.length}</span></summary>
      {parties.length === 0 && <p className="party-list-note">В этом режиме пока нет сохранений.</p>}
      {parties.length > 0 && <div className="party-actions">
        <button type="button" className="button outline" disabled={busy || Boolean(confirmation)}
          onClick={() => setSelected(new Set(allSelected ? [] : parties.map(party => party.id)))}>
          {allSelected ? 'Снять выбор' : 'Выбрать все'}
        </button>
        <button type="button" className="button outline party-delete" ref={deletion} disabled={busy || Boolean(confirmation)}
          onClick={() => setConfirmation(selectedIds.length ? selectedIds : parties.map(party => party.id))}>
          {selectedIds.length ? `Удалить выбранные (${selectedIds.length})` : 'Удалить все'}
        </button>
      </div>}
      {confirmation && <div className="party-confirm" role="group" aria-labelledby="party-confirm-title">
        <p id="party-confirm-title">Удалить сохранения в этом режиме ({confirmation.length})?</p>
        <p>{confirmation.includes(activeId) ? 'Текущая партия, её ответы и результаты тоже будут удалены.' :
          'Ответы и результаты выбранных партий будут удалены.'}</p>
        {failed && <p role="alert">Удаление не удалось. Попробуй ещё раз.</p>}
        <div className="party-actions">
          <button type="button" className="button outline" ref={cancel} disabled={busy} onClick={cancelDeletion}>Отмена</button>
          <button type="button" className="button outline party-delete" disabled={busy} onClick={confirmDeletion}>
            Подтвердить удаление
          </button>
        </div>
      </div>}
      <ul id="parties" className="party-items">
        {parties.map((candidate, index) => (
          <li key={candidate.id}>
            <input type="checkbox" className="party-select" checked={selected.has(candidate.id)}
              aria-label={`Выбрать партию ${index + 1}`} disabled={busy || Boolean(confirmation)}
              onChange={event => select(candidate.id, event.target.checked)} />
            <button type="button" className="party-button" disabled={busy || Boolean(confirmation)}
              aria-current={candidate.id === activeId ? true : undefined}
              onClick={() => { if (candidate.id !== activeId) resume(candidate.id); }}>
              <strong>{candidate.source}</strong>
              <span>{candidate.id === activeId ? 'Текущая · ' : ''}{candidate.phase === 'complete' ? 'Завершена' : 'В процессе'} · {candidate.history.length} из {candidate.deck.length}</span>
              <span>{dateFormat.format(candidate.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ExcludedVoices({ questions, busy, toggle }) {
  if (!questions.length) return null;
  return (
    <details className="fold aside-fold" id="excluded-voices">
      <summary>Исключённые цитаты <span>{questions.length}</span></summary>
      <p className="party-list-note">Сыгранные цитаты после снятия исключения доступны с настройкой «{voiceReplayFilter}».</p>
      <ul className="excluded-voices">
        {questions.map(question => <li key={question.id}>
          <p>{question.text}</p>
          <VoiceExclusion excluded disabled={busy} className="voice-history-action" toggle={() => toggle(question.id)} />
        </li>)}
      </ul>
    </details>
  );
}

export function Settings({ state, model, actions }) {
  const { party, mode, busy, settings } = state;
  const { settingsChanged, sourceName, sourceCount, modeParties, excludedVoiceQuestions, totals } = model;
  const voice = mode === 'voice';
  return (
    <aside className="settings" aria-labelledby="settings-title">
      <div className="settings-head">
        <span className="settings-icon" aria-hidden="true">≋</span>
        <h2 id="settings-title">Настройки</h2>
      </div>
      <label className="setting">
        <span>Перемешать вопросы</span>
        <input type="checkbox" id="shuffle-questions" role="switch" checked={settings.questions}
          disabled={busy} onChange={event => actions.setSettings({ questions: event.target.checked })} />
      </label>
      <label className="setting">
        <span>Перемешать ответы</span>
        <input type="checkbox" id="shuffle-answers" role="switch" checked={settings.answers}
          disabled={busy} onChange={event => actions.setSettings({ answers: event.target.checked })} />
      </label>
      <label className="setting">
        <span>Размер партии</span>
        <select id="game-size" className="size-select" value={String(settings.size)} disabled={busy}
          onChange={event => actions.setSettings({ size: event.target.value === 'all' ? 'all' : Number(event.target.value) })}>
          <option value="25">25</option>
          <option value="50">50</option>
          <option value="100">100</option>
          <option value="all">Вся база</option>
        </select>
      </label>
      <label className="setting voice-setting" id="voice-settings" hidden={!voice}>
        <span>Голосовые для партии</span>
        <select id="voice-filter" className="size-select" value={settings.voiceFilter} disabled={busy}
          onChange={event => actions.setSettings({ voiceFilter: event.target.value })}>
          <option value="new">Только новые</option>
          <option value="all">{voiceReplayFilter}</option>
        </select>
      </label>
      <p id="settings-note" className="settings-note" aria-live="polite">
        {settingsChanged ? 'Изменения вступят в силу в новой партии.' : ''}
      </p>
      <div className="source" hidden={!sourceName}>
        <span className="source-icon" aria-hidden="true">{'{ }'}</span>
        <div>
          <p className="source-label">Набор цитат</p>
          <p id="source-name" className="source-name">{sourceName}</p>
          <p id="source-count" className="source-count">{citationCount(sourceCount)}</p>
        </div>
      </div>
      {state.empty !== 'no-party' && <button type="button" className="button restart" id="restart" disabled={busy} onClick={() => actions.newRound()}>
        Начать новую партию
      </button>}
      <button type="button" className="button restart replay-settings" id="replay-round"
        hidden={!party || party.phase === 'complete'} disabled={busy} onClick={() => actions.replay()}>
        Переиграть партию
      </button>
      <SavedParties key={mode} parties={modeParties} activeId={party?.id} busy={busy} resume={actions.resume} remove={actions.removeParties} />
      {voice && <ExcludedVoices questions={excludedVoiceQuestions} busy={busy} toggle={actions.toggleClosed} />}
      <details className="fold aside-fold">
        <summary>Общая статистика</summary>
        <Stats id="total-stats" rows={[
          ['Завершено партий', totals.complete],
          ['Партий в процессе', totals.active],
          ...answerStats(totals),
        ]} />
      </details>
    </aside>
  );
}

function HistoryItem({ entry, question, source, voice, closed, busy, toggleClosed, api }) {
  let note = 'Пропущено';
  if (entry.kind === 'answer') {
    const correct = question.answers.find(answer => answer.index === entry.correctIndex)?.text;
    const choice = question.answers.find(answer => answer.index === entry.choice)?.text;
    note = entry.correct ? `Верно · ${correct}` : `Неверно · Твой ответ — ${choice}. Автор — ${correct}.`;
  }
  return (
    <li>
      <p>{question.text}</p>
      <p className="history-note">{note}</p>
      {source && <TelegramContext api={api} entry={source} historical />}
      {voice && entry.kind === 'answer' && (
        <VoiceExclusion excluded={closed} disabled={busy} className="voice-history-action" toggle={() => toggleClosed(entry.questionId)} />
      )}
    </li>
  );
}

export function History({ state, model, actions, api }) {
  const { party, mode, busy, progress } = state;
  const [open, setOpen] = useState(false);
  const entries = party?.history || [];
  return (
    <details id="answer-history" className="fold answer-history" hidden={!entries.length}
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>История партии <span id="history-count">{entries.length}</span></summary>
      {open && entries.length > 0 && (
        <>
          <Stats id="game-stats" rows={answerStats(model.stats)} />
          <ol id="history-items" className="history-items">
            {entries.map((entry, index) => {
              const question = party.deck[index];
              return <HistoryItem key={question.id} entry={entry} question={question}
                source={actions.contextFor(entry, question)} voice={mode === 'voice'}
                closed={progress?.closed.has(entry.questionId)} busy={busy || (mode === 'voice' && !progress)}
                toggleClosed={actions.toggleClosed} api={api} />;
            })}
          </ol>
        </>
      )}
    </details>
  );
}
