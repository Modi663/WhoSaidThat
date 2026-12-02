import { useCallback, useEffect, useRef, useState } from 'react';
import { quizApi } from './api.js';

const storageKey = 'quote-quiz:speech-muted';

function readMuted() {
  try { return window.localStorage.getItem(storageKey) === 'true'; }
  catch { return false; }
}

export function useQuoteSpeech({ text, autoplay, serverAvailable }) {
  const synthesis = window.speechSynthesis;
  const Utterance = window.SpeechSynthesisUtterance;
  const nativeAvailable = Boolean(synthesis && Utterance);
  const serverAudio = serverAvailable && typeof Audio === 'function';
  const available = nativeAvailable || serverAudio;
  const [userMuted, setUserMuted] = useState(readMuted);
  const [activated, activate] = useState(() => Boolean(navigator.userActivation?.hasBeenActive));
  const [status, setStatus] = useState('');
  const playback = useRef(null);

  const stop = useCallback(() => {
    const current = playback.current;
    if (!current) return;
    playback.current = null;
    current.abort.abort();
    if (current.native) {
      synthesis.cancel();
    } else if (current.audio) {
      current.audio.pause();
      current.audio.removeAttribute('src');
      current.audio.load();
    }
    if (current.url) URL.revokeObjectURL(current.url);
  }, [synthesis]);

  const speak = useCallback(async () => {
    if (!text || playback.current) return;
    const current = { abort: new AbortController() };
    playback.current = current;
    const fail = error => {
      if (playback.current !== current) return;
      stop();
      if (error === 'NotAllowedError' || error === 'not-allowed') {
        setStatus('');
        activate(false);
      } else {
        setStatus('Не удалось озвучить цитату. Можно попробовать повторить.');
      }
    };

    if (serverAudio) {
      setStatus('Готовлю озвучку…');
      try {
        const clip = await quizApi.narration(text, AbortSignal.any([current.abort.signal, AbortSignal.timeout(15000)]));
        if (playback.current !== current) return;
        current.url = URL.createObjectURL(clip);
        current.audio = new Audio(current.url);
        current.audio.addEventListener('ended', () => { if (playback.current === current) stop(); }, { once: true });
        current.audio.addEventListener('error', event => fail(event.type), { once: true });
        await current.audio.play();
        if (playback.current === current) setStatus('');
        return;
      } catch (error) {
        if (playback.current !== current) return;
        if (current.audio) { fail(error.name); return; }
      }
    }

    const voice = nativeAvailable && synthesis.getVoices().find(item => item.localService && /^ru(?:[-_]|$)/i.test(item.lang));
    if (!voice) {
      stop();
      setStatus('Для озвучки нужен русский голос, установленный на устройстве.');
      return;
    }
    const utterance = new Utterance(text);
    current.native = true;
    current.utterance = utterance;
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.onend = () => { if (playback.current === current) playback.current = null; };
    utterance.onerror = event => fail(event.error);
    setStatus('');
    synthesis.speak(utterance);
  }, [nativeAvailable, serverAudio, stop, synthesis, text, Utterance]);

  useEffect(() => {
    setStatus('');
    if (text && autoplay && activated && !userMuted) void speak();
    return stop;
  }, [text, autoplay, activated, userMuted, speak, stop]);

  useEffect(() => {
    if (!available || userMuted || activated) return;
    const fromPage = event => {
      if (event.isTrusted && !event.target.closest?.('#speech-toggle, #speech-repeat')) activate(true);
    };
    document.addEventListener('click', fromPage);
    document.addEventListener('keydown', fromPage);
    return () => {
      document.removeEventListener('click', fromPage);
      document.removeEventListener('keydown', fromPage);
    };
  }, [activated, available, userMuted]);

  function toggle() {
    const mute = activated && !userMuted;
    setUserMuted(mute);
    try { window.localStorage.setItem(storageKey, String(mute)); }
    catch { /* Sound can still be changed for the current page. */ }
    if (!mute) activate(true);
  }

  function repeat() {
    if (!text || userMuted || !available) return;
    if (!activated) { activate(true); return; }
    stop();
    void speak();
  }

  const muted = userMuted || !activated;
  const label = !available ? 'Озвучка недоступна' : userMuted ? 'Звук выключен' : muted ? 'Включить звук' : 'Звук включён';
  return { toggle, repeat, available, muted, label, status, canRepeat: Boolean(text && available && !muted) };
}
