const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const build = path.join(__dirname, '..', 'dist');
const origin = 'http://quiz.test';
const authors = ['Аня', 'Борис', 'Вика', 'Глеб'];
const classic = {
  id: 'telegram-quiz', title: 'Классика',
  questions: [{ id: 'classic-1', text: 'Классическая цитата', answers: authors }],
};
const voice = {
  id: 'telegram-voice', title: 'Голосовые и кружки', questions: [
    { id: 'voice-new', text: 'Новая расшифровка', answers: authors },
    { id: 'voice-seen', text: 'Знакомая расшифровка', answers: authors },
    { id: 'voice-closed', text: 'Закрытая расшифровка', answers: authors },
  ],
};

async function open(t, { hasVoice = true, width = 1280 } = {}) {
  const browser = await chromium.launch({
    executablePath: process.env.QUIZ_TEST_CHROME,
    headless: true, args: ['--disable-background-networking', '--no-first-run'],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width, height: 830 } });
  const completed = new Set(['voice-seen', 'voice-closed']);
  const closed = new Set(['voice-closed']);
  const calls = [];

  await context.addInitScript(() => {
    Math.random = () => .99;
    localStorage.setItem('quote-quiz:speech-muted', 'true');
  });
  await context.route(`${origin}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postDataJSON();
    calls.push({ path: url.pathname, query: url.search, body });
    if (url.pathname === '/seed') return route.fulfill({ contentType: 'text/html', body: '<html lang="ru"></html>' });
    if (url.pathname === '/') return route.fulfill({ path: path.join(build, 'index.html') });
    if (/^\/assets\/[\w.-]+$/.test(url.pathname)) return route.fulfill({ path: path.join(build, url.pathname) });
    if (url.pathname === '/api/banks') return route.fulfill({ json: { classic, voice: hasVoice ? voice : null, narration: false } });
    if (url.pathname === '/api/answer') {
      const { questionId, choice } = body;
      if (questionId.startsWith('voice-')) completed.add(questionId);
      return route.fulfill({ json: { correctIndex: 2, correct: choice === 2, contextToken: 'revealed' } });
    }
    if (url.pathname === '/api/voice-progress') {
      if (body) {
        assert(completed.has(body.questionId));
        if (body.closed) closed.add(body.questionId);
        else closed.delete(body.questionId);
      }
      return route.fulfill({ json: { completed: [...completed], closed: [...closed] } });
    }
    if (url.pathname === '/api/context') {
      assert.equal(url.searchParams.get('token'), 'revealed');
      return route.fulfill({ json: { source: { id: 42 }, messages: [
        { id: 41, author: 'Аня', date: '2026-02-20T11:10:00', text: 'Предыдущая реплика' },
        { id: 42, author: 'Вика', date: '2026-02-20T11:11:00', kind: 'video_message', highlight: true,
          transcript: 'Исходная реплика', media: { url: '/api/media/protected', type: 'video' } },
        { id: 43, author: 'Борис', date: '2026-02-20T11:12:00', text: 'Следующая реплика' },
      ] } });
    }
    return route.fulfill({ status: 404 });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  return { page, calls };
}

function answer(page, author) {
  return page.locator('.answer').filter({ has: page.getByText(author, { exact: true }) }).click();
}

test('the React build has no bank data, and the page has no file upload', async t => {
  const html = await fs.readFile(path.join(build, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /built-in|voice-bank|correctIndex|application\/json/);
  const { page } = await open(t, { hasVoice: false });
  await page.goto(origin);
  await page.locator('#quote').filter({ hasText: classic.questions[0].text }).waitFor();
  assert.equal(await page.locator('input[type=file]').count(), 0);
  assert.equal(await page.getByRole('button', { name: /Загрузить JSON/ }).count(), 0);
  assert.equal(await page.locator('#mode-voice').isDisabled(), true);
});

test('a wrong classic answer shows the conversation inside the card only after voting', async t => {
  const { page, calls } = await open(t, { width: 390 });
  await page.goto(origin);
  await page.locator('.answer').first().waitFor();
  assert.equal(calls.filter(call => call.path === '/api/context' || call.path.startsWith('/api/media')).length, 0);
  await page.keyboard.press('1');
  await page.locator('#voice-context video').waitFor();
  assert.match(await page.locator('#feedback').textContent(), /Мимо/);
  assert.equal(await page.locator('#quote-card').isVisible(), false);
  assert.deepEqual(await page.locator('#voice-context .context-text').allTextContents(),
    ['Предыдущая реплика', 'Исходная реплика', 'Следующая реплика']);
  assert.equal(await page.locator('#voice-context .context-day').count(), 1);
  assert.equal(await page.locator('#voice-context .context-message.highlight').count(), 1);
  assert.equal(await page.locator('#voice-context video').evaluate(video => video.preload === 'none' && video.paused && !video.autoplay), true);
  assert.equal(calls.filter(call => call.path.startsWith('/api/media')).length, 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('#voice-context-more').click();
  await page.locator('#voice-context-more').filter({ hasText: '30' }).waitFor();
  assert(calls.find(call => call.path === '/api/context' && call.query.includes('radius=15')));
});

test('voice mode restores across reload and replay keeps the same round while preserving the result', async t => {
  const { page } = await open(t);
  await page.goto(origin);
  await page.locator('.answer').first().waitFor();
  await answer(page, authors[2]);
  await page.locator('#next').waitFor();
  await page.locator('#mode-voice').click();
  await page.locator('#quote').filter({ hasText: 'Новая расшифровка' }).waitFor();
  const answerOrder = await page.locator('.answer span:nth-child(2)').allTextContents();
  assert.equal(await page.locator('#question-total').textContent(), '1');
  await answer(page, authors[0]);
  await page.locator('#voice-context video').waitFor();
  await page.locator('#voice-close').click();
  await page.locator('#voice-close').filter({ hasText: 'Снять исключение' }).waitFor();
  await page.reload();
  await page.locator('#voice-context video').waitFor();
  assert.equal(await page.locator('#voice-closed').textContent(), '2');
  await page.locator('#next').click();
  await page.locator('.replay', { hasText: 'Переиграть партию' }).click();
  await page.locator('#quote').filter({ hasText: 'Новая расшифровка' }).waitFor();
  assert.deepEqual(await page.locator('.answer span:nth-child(2)').allTextContents(), answerOrder);
  assert.equal(await page.locator('#completed-count').textContent(), 'Пройдено 0 из 1');
  assert.equal(await page.locator('#party-count').textContent(), '2');
  await page.locator('#mode-classic').click();
  await page.locator('#feedback').filter({ hasText: 'Верно' }).waitFor();
});

test('the app resumes a pre-React version-one IndexedDB party', async t => {
  const { page, calls } = await open(t);
  await page.goto(`${origin}/seed`);
  await page.evaluate(async () => {
    const database = await new Promise(resolve => {
      const request = indexedDB.open('quote-quiz:parties:v1:telegram', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('records', { keyPath: 'key' });
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise(resolve => {
      const transaction = database.transaction('records', 'readwrite');
      transaction.objectStore('records').put({ key: 'active', value: 'old' });
      transaction.objectStore('records').put({ key: 'game:old', value: {
        id: 'old', phase: 'revealed', bankId: 'telegram-voice', remote: true, revision: 1,
        source: 'Прежний пак', size: 25, settings: { questions: false, answers: false, voiceFilter: 'new' },
        createdAt: Date.now(), updatedAt: Date.now(),
        deck: [{ id: 'voice-seen', text: 'Сохранённая реплика', answers: [{ text: 'Аня', index: 0 }, { text: 'Борис', index: 1 }, { text: 'Вика', index: 2 }, { text: 'Глеб', index: 3 }] }],
        history: [{ kind: 'answer', questionId: 'voice-seen', choice: 0, correctIndex: 2, correct: false, contextToken: null }],
      } });
      transaction.oncomplete = resolve;
    });
    database.close();
  });
  await page.goto(origin);
  await page.locator('#voice-context video').waitFor();
  assert.match(await page.locator('#feedback').textContent(), /Мимо/);
  assert.equal(await page.locator('#source-name').textContent(), 'Прежний пак');
  assert.deepEqual(calls.find(call => call.path === '/api/answer').body, { questionId: 'voice-seen', choice: 0 });
});

test('selected and all saved parties can be deleted without recreating a round or touching the other mode', async t => {
  const { page } = await open(t, { width: 390 });
  await page.goto(origin);
  await page.locator('.answer').first().waitFor();
  await page.locator('#mode-voice').click();
  await page.locator('#quote').filter({ hasText: 'Новая расшифровка' }).waitFor();
  await answer(page, authors[0]);
  await page.locator('#voice-close').click();
  await page.locator('#voice-close').filter({ hasText: 'Снять исключение' }).waitFor();
  await page.locator('#party-list > summary').click();
  await page.getByRole('button', { name: 'Удалить все' }).click();
  await page.getByRole('button', { name: 'Подтвердить удаление' }).click();
  await page.locator('#no-party').waitFor();
  await page.locator('#excluded-voices > summary').click();
  const excluded = page.locator('#excluded-voices li').filter({ hasText: 'Новая расшифровка' });
  await excluded.getByRole('button', { name: 'Снять исключение' }).click();
  await excluded.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#voice-completed').textContent(), '3');

  await page.locator('#mode-classic').click();
  await page.locator('.answer').first().waitFor();
  await page.locator('#replay-round').click();
  await page.locator('#party-count').filter({ hasText: '2' }).waitFor();
  await page.locator('#party-list > summary').click();
  await page.locator('#parties input[type=checkbox]').first().check();
  await page.getByRole('button', { name: /Удалить выбранные/ }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('button', { name: 'Отмена' }).click();
  assert.equal(await page.locator('#party-count').textContent(), '2');
  await page.getByRole('button', { name: /Удалить выбранные/ }).click();
  await page.getByRole('button', { name: 'Подтвердить удаление' }).click();
  await page.locator('#party-count').filter({ hasText: '1' }).waitFor();
  assert.equal(await page.locator('.answer').count(), 4);

  await page.locator('#mode-voice').click();
  await page.locator('#no-party').waitFor();
  await page.locator('#mode-classic').click();
  await page.locator('.answer').first().waitFor();
  await page.locator('#party-list > summary').click();
  await page.getByRole('button', { name: 'Выбрать все' }).click();
  await page.getByRole('button', { name: /Удалить выбранные/ }).click();
  await page.getByRole('button', { name: 'Подтвердить удаление' }).click();
  await page.locator('#no-party').waitFor();
  await page.reload();
  await page.locator('#no-party').waitFor();
  assert.equal(await page.locator('#party-count').textContent(), '0');
  await page.locator('#restart').click();
  await page.locator('.answer').first().waitFor();
  assert.equal(await page.locator('#party-count').textContent(), '1');
});
