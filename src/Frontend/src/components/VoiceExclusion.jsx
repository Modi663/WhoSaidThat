import { useId } from 'react';

export const voiceReplayFilter = 'Новые и сыгранные';

export function VoiceExclusion({ id, className = '', excluded, disabled, toggle, explain = false }) {
  const hint = useId();
  return (
    <>
      <button id={id} type="button" className={`button outline ${className}`} disabled={disabled}
        aria-describedby={explain ? hint : undefined} onClick={toggle}>
        {excluded ? 'Снять исключение' : 'Исключить из новых партий'}
      </button>
      {explain && <p className="voice-exclusion-note" id={hint} aria-live="polite">
        {excluded ? `Сыгранная цитата после снятия исключения будет доступна с настройкой «${voiceReplayFilter}».` :
          'Исключение можно снять в разделе «Исключённые цитаты».'}
      </p>}
    </>
  );
}
