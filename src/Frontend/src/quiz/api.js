import { parsePublicBank } from './model.js';

async function request(resource, options) {
  const response = await fetch(resource, { cache: 'no-store', ...options });
  if (!response.ok) {
    throw Object.assign(new Error('Запрос к локальному серверу завершился ошибкой.'), { status: response.status });
  }
  return response;
}

async function get(resource, signal) {
  return (await request(resource, { signal })).json();
}

function post(resource, body, signal) {
  return request(resource, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
}

export const quizApi = {
  async banks(signal) {
    const { classic, voice, narration } = await get('/api/banks', signal);
    return {
      classic: parsePublicBank(classic, 'telegram-quiz'),
      voice: voice ? parsePublicBank(voice, 'telegram-voice') : null,
      narration: narration === true,
    };
  },
  async answer(questionId, choice, signal) {
    return (await post('/api/answer', { questionId, choice }, signal)).json();
  },
  context(token, radius, signal) {
    return get(`/api/context?${new URLSearchParams({ token, radius })}`, signal);
  },
  voiceProgress(signal) {
    return get('/api/voice-progress', signal);
  },
  async setVoiceClosed(questionId, closed, signal) {
    return (await post('/api/voice-progress', { questionId, closed }, signal)).json();
  },
  async narration(text, signal) {
    return (await post('/tts', { text }, signal)).blob();
  },
};
