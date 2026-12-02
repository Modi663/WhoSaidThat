import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';

const radii = [5, 15, 30];
const unavailableStatuses = [401, 403, 404, 410];
const localMediaPath = /^\/api\/media\/[A-Za-z0-9._~-]+$/;
const chatDateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});

function calendarDay(value) {
  return typeof value === 'string' ? value.match(/^\d{4}-\d{2}-\d{2}/)?.[0] : null;
}

function chatDate(day) {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) ? chatDateFormat.format(date) : day;
}

function chatTime(value) {
  const stamp = String(value);
  return stamp.match(/[T ](\d{2}:\d{2})/)?.[1] || stamp;
}

function authorTone(author) {
  let tone = 0;
  for (const character of author || '') tone = (tone + character.charCodeAt(0)) % 4;
  return tone;
}

function telegramLink(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['t.me', 'telegram.me'].includes(url.host)
      && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function MediaPlayer({ media, kind, source }) {
  const playerRef = useRef(null);
  const fragmentPlaying = useRef(false);
  const [playError, setPlayError] = useState(false);
  const video = media.type === 'video';
  const Player = video ? 'video' : 'audio';
  const { start, end } = source || {};
  const validFragment = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
  const label = kind === 'video_message' ? 'Видеосообщение' : video ? 'Видео' : 'Аудио';

  useEffect(() => {
    const player = playerRef.current;
    return () => {
      player.pause();
      if (!player.isConnected) {
        player.removeAttribute('src');
        player.load();
      }
    };
  }, []);

  async function playFragment() {
    const player = playerRef.current;
    setPlayError(false);
    try {
      player.currentTime = start;
      fragmentPlaying.current = true;
      await player.play();
    } catch {
      fragmentPlaying.current = false;
      setPlayError(true);
    }
  }

  return (
    <div className="context-media">
      <Player
        ref={playerRef}
        className={kind === 'video_message' ? 'round-video' : undefined}
        controls
        preload="none"
        playsInline={video || undefined}
        src={media.url}
        aria-label={label}
        onPause={() => { fragmentPlaying.current = false; }}
        onTimeUpdate={event => {
          if (fragmentPlaying.current && event.currentTarget.currentTime >= end) event.currentTarget.pause();
        }}
      />
      {validFragment && (
        <>
          <button type="button" className="button outline context-fragment" onClick={playFragment}>
            Воспроизвести фрагмент цитаты
          </button>
          {playError && <p className="context-status" role="status">Не удалось воспроизвести фрагмент.</p>}
        </>
      )}
    </div>
  );
}

function MessageMedia({ media, kind, source }) {
  if (media.type === 'image') {
    return <img className="context-image" alt="Изображение из сообщения" loading="lazy" src={media.url} />;
  }
  if (media.type === 'audio' || media.type === 'video') {
    return <MediaPlayer media={media} kind={kind} source={source} />;
  }
  return <a className="context-link" href={media.url} download>Скачать вложение</a>;
}

function ContextMessage({ message, source, anchorRef }) {
  const highlighted = message.highlight || message.id === source.id;
  const media = typeof message.media?.url === 'string' && localMediaPath.test(message.media.url) ? message.media : null;
  const link = telegramLink(message.telegramUrl || (highlighted && source.telegramUrl));
  const mediaLabel = message.kind === 'video_message' ? 'Видеосообщение'
    : message.kind === 'voice_message' ? 'Голосовое сообщение' : null;

  return (
    <li className={highlighted ? 'context-message highlight' : 'context-message'} ref={highlighted ? anchorRef : undefined}>
      <div className="context-meta">
        <strong data-tone={authorTone(message.author)}>{message.author || 'Неизвестный автор'}</strong>
        {highlighted && <span className="context-anchor">Источник цитаты</span>}
      </div>
      {message.reply && (
        <blockquote className="context-reply">
          <strong>{message.reply.author
            ? `В ответ на сообщение · ${message.reply.author}`
            : `Ответ на сообщение №${message.reply.id}`}</strong>
          {message.reply.text && <p className="context-text">{message.reply.text}</p>}
        </blockquote>
      )}
      {message.text && <p className="context-text">{message.text}</p>}
      {message.transcript && (
        <div className="context-transcript">
          <strong>Расшифровка</strong>
          <p className="context-text">{message.transcript}</p>
        </div>
      )}
      {mediaLabel && <p className="context-status">{media ? mediaLabel : `${mediaLabel} · оригинал недоступен`}</p>}
      {media && <MessageMedia media={media} kind={message.kind} source={highlighted ? source : null} />}
      {(link || message.date) && (
        <div className="context-message-foot">
          {link && <a className="context-link" href={link} target="_blank" rel="noopener noreferrer">Открыть в Telegram ↗</a>}
          {message.date && <time dateTime={message.date} title={message.date}>{chatTime(message.date)}</time>}
        </div>
      )}
    </li>
  );
}

function verifiedToken(response, correctIndex) {
  return response.correctIndex === correctIndex &&
    typeof response.contextToken === 'string' ? response.contextToken : null;
}

function useContextWindow(api, entry, radius, attempt) {
  const { questionId, choice, correctIndex, contextToken } = entry;
  const token = useRef(contextToken);
  const [result, setResult] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    const finish = result => {
      if (!controller.signal.aborted) setResult({ ...result, radius, attempt });
    };

    async function load() {
      try {
        if (!token.current) {
          if (signal.aborted) return;
          const response = await api.answer(questionId, choice, signal);
          if (signal.aborted) return;
          token.current = verifiedToken(response, correctIndex);
          if (!token.current) {
            finish({ notice: 'Исходное сообщение для этой цитаты не подтверждено.' });
            return;
          }
        }
        let data;
        try {
          data = await api.context(token.current, radius, signal);
        } catch (error) {
          if (signal.aborted || !unavailableStatuses.includes(error.status)) throw error;
          const refreshed = verifiedToken(await api.answer(questionId, choice, signal), correctIndex);
          if (signal.aborted || !refreshed || refreshed === token.current) throw error;
          token.current = refreshed;
          data = await api.context(token.current, radius, signal);
        }
        if (!Array.isArray(data.messages)) throw new Error('Invalid context response');
        finish({ data, notice: data.messages.length ? '' : 'Сообщений рядом с цитатой нет.' });
      } catch {
        finish({ failed: true, notice: 'Не удалось загрузить переписку.' });
      }
    }

    void load();
    return () => controller.abort();
  }, [api, questionId, choice, correctIndex, radius, attempt]);

  return result?.radius === radius && result.attempt === attempt ? result : null;
}

function ContextWindow({ api, entry, id, inline }) {
  const [radiusIndex, setRadiusIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const result = useContextWindow(api, entry, radii[radiusIndex], attempt);
  const messagesRef = useRef(null);
  const anchorRef = useRef(null);

  useLayoutEffect(() => {
    const messages = messagesRef.current;
    const anchor = anchorRef.current;
    if (inline && messages && anchor) {
      messages.scrollTop += anchor.getBoundingClientRect().top - messages.getBoundingClientRect().top - 8;
    }
  }, [inline, result]);

  const nextRadius = radii[radiusIndex + 1];
  const source = result?.data?.source || {};
  const messages = result?.data?.messages || [];
  const hasAction = result?.failed || Boolean(result?.data && nextRadius);
  return (
    <>
      <p id={id && `${id}-status`} className="context-status" role="status">
        {result ? result.notice : 'Загружаю переписку…'}
      </p>
      <ol
        id={id && `${id}-messages`}
        className="context-messages"
        ref={messagesRef}
        aria-label={inline ? 'Сообщения вокруг цитаты' : undefined}
        tabIndex={messages.length ? 0 : undefined}
      >
        {messages.map((message, index) => {
          const day = calendarDay(message.date);
          const showDay = day && day !== calendarDay(messages[index - 1]?.date);
          return (
            <Fragment key={message.id}>
              {showDay && <li className="context-day"><time dateTime={day}>{chatDate(day)}</time></li>}
              <ContextMessage message={message} source={source} anchorRef={anchorRef} />
            </Fragment>
          );
        })}
      </ol>
      {hasAction && (
        <div className="context-actions">
          <button id={id && `${id}-more`} type="button" className="button outline"
            onClick={() => result?.failed ? setAttempt(value => value + 1) : setRadiusIndex(value => value + 1)}>
            {result?.failed ? 'Попробовать снова' : `Показать до ${nextRadius} сообщений с каждой стороны`}
          </button>
        </div>
      )}
    </>
  );
}

export function TelegramContext({ api, entry, inline = false, historical = false }) {
  const [open, setOpen] = useState(false);
  const enabled = Boolean(api && (entry?.contextToken || entry?.pendingContext));
  const id = inline ? 'voice-context' : historical ? undefined : 'context';
  const requestKey = entry && `${entry.questionId}:${entry.choice}:${entry.contextToken || ''}`;

  if (inline) {
    return (
      <section id={id} className="voice-context telegram-chat" aria-labelledby="voice-context-title" hidden={!enabled}>
        <header className="context-header">
          <span className="context-symbol" aria-hidden="true">➤</span>
          <div>
            <h2 id="voice-context-title" tabIndex={-1}>Оригинал из Telegram</h2>
            <p>Переписка вокруг цитаты</p>
          </div>
        </header>
        {enabled && <ContextWindow key={requestKey} api={api} entry={entry} id={id} inline />}
      </section>
    );
  }

  return (
    <details
      id={id}
      className={historical ? 'fold telegram-chat historical-context' : 'fold telegram-chat context-panel'}
      hidden={!enabled}
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary>Контекст из Telegram</summary>
      {enabled && open && <ContextWindow key={requestKey} api={api} entry={entry} id={id} />}
    </details>
  );
}
