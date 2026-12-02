import { quizGameMode } from './model.js';

// The React app reads existing IndexedDB records at the same origin.
const quizSavePrefix = 'quote-quiz:parties:v1:';
const quizActiveKey = 'active';

function quizSaveConflict(game, previous) {
  return game.revision === 0 ? Boolean(previous) : previous?.revision !== game.revision - 1;
}

function quizSaveEntries(game) {
  return [[`game:${game.id}`, game], ...quizSelectionEntries(game.id, quizGameMode(game))];
}

function quizSelectionEntries(id, mode) {
  const entries = [[quizActiveKey, id]];
  if (mode) {
    entries.push(['active-mode', mode]);
    if (id) entries.push([`mode:${mode}`, id]);
  }
  return entries;
}

function readQuizSave(entries) {
  const games = [];
  let activeId = null;
  let activeMode = null;
  const selectedByMode = {};
  for (const [key, value] of entries) {
    if (key === quizActiveKey && typeof value === 'string') activeId = value;
    if (key === 'active-mode' && ['classic', 'voice'].includes(value)) activeMode = value;
    if (key === 'mode:classic' || key === 'mode:voice') selectedByMode[key.slice(5)] = value;
    if (key.startsWith('game:') && value?.deck?.length && Array.isArray(value.history)) games.push(value);
  }
  return { activeId, activeMode, selectedByMode, games };
}

export function removeQuizGames(saved, ids) {
  const removed = new Set(ids);
  const games = saved.games.filter(game => !removed.has(game.id));
  const active = saved.games.find(game => game.id === saved.activeId && removed.has(game.id));
  const activeMode = active ? quizGameMode(active) : saved.activeMode;
  const selectedByMode = { ...saved.selectedByMode };
  for (const mode of ['classic', 'voice']) {
    if (!removed.has(selectedByMode[mode]) && !(active && activeMode === mode)) continue;
    const latest = games.filter(game => quizGameMode(game) === mode)
      .sort((first, second) => second.updatedAt - first.updatedAt)[0];
    selectedByMode[mode] = latest?.id ?? null;
  }
  return { games, selectedByMode, activeMode, activeId: active ? selectedByMode[activeMode] : saved.activeId };
}

function quizRemoval(entries, ids) {
  const before = readQuizSave(entries);
  const after = removeQuizGames(before, ids);
  const remaining = new Set(after.games.map(game => game.id));
  const deletions = before.games.filter(game => !remaining.has(game.id)).map(game => `game:${game.id}`);
  const updates = [];
  if (after.activeId !== before.activeId) {
    updates.push([quizActiveKey, after.activeId], ['active-mode', after.activeMode]);
  }
  for (const [mode, selected] of Object.entries(after.selectedByMode)) {
    if (selected !== before.selectedByMode[mode]) updates.push([`mode:${mode}`, selected]);
  }
  return { deletions, updates, after };
}

function localQuizStore(storage, name) {
  const key = quizSavePrefix + name;
  let inMemory = {};
  const read = () => storage ? JSON.parse(storage.getItem(key) || '{}') : inMemory;
  const write = data => {
    if (storage) storage.setItem(key, JSON.stringify(data));
    else inMemory = data;
  };
  return {
    durable: Boolean(storage),
    async load() { return readQuizSave(Object.entries(read())); },
    async put(game) {
      const data = read();
      if (quizSaveConflict(game, data[`game:${game.id}`])) throw new Error('stale');
      for (const [entryKey, value] of quizSaveEntries(game)) data[entryKey] = value;
      write(data);
    },
    async select(id, mode) {
      const data = read();
      if (id && !data[`game:${id}`]) throw new Error('stale');
      write({ ...data, ...Object.fromEntries(quizSelectionEntries(id, mode)) });
    },
    async remove(ids) {
      const data = read();
      const { deletions, updates, after } = quizRemoval(Object.entries(data), ids);
      for (const key of deletions) delete data[key];
      for (const [key, value] of updates) data[key] = value;
      write(data);
      return after;
    },
  };
}

function openQuizDatabase(indexedDB, name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(quizSavePrefix + name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('records', { keyPath: 'key' });
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('blocked'));
    request.onsuccess = () => resolve(request.result);
  });
}

function indexedQuizStore(db) {
  function transact(mode, work) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('records', mode, { durability: 'strict' });
      let result;
      let error;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(error || transaction.error);
      work(transaction.objectStore('records'), value => { result = value; }, reason => {
        error = reason;
        transaction.abort();
      });
    });
  }
  return {
    durable: true,
    load() {
      return transact('readonly', (store, done) => {
        const request = store.getAll();
        request.onsuccess = () => done(readQuizSave(request.result.map(({ key, value }) => [key, value])));
      });
    },
    put(game) {
      return transact('readwrite', (store, done, abort) => {
        const request = store.get(`game:${game.id}`);
        request.onsuccess = () => {
          if (quizSaveConflict(game, request.result?.value)) {
            abort(new Error('stale'));
            return;
          }
          for (const [key, value] of quizSaveEntries(game)) store.put({ key, value });
        };
      });
    },
    select(id, mode) {
      return transact('readwrite', (store, done, abort) => {
        const select = () => {
          for (const [key, value] of quizSelectionEntries(id, mode)) store.put({ key, value });
        };
        if (!id) {
          select();
          return;
        }
        const existing = store.get(`game:${id}`);
        existing.onsuccess = () => existing.result ? select() : abort(new Error('stale'));
      });
    },
    remove(ids) {
      return transact('readwrite', (store, done) => {
        const request = store.getAll();
        request.onsuccess = () => {
          const { deletions, updates, after } = quizRemoval(request.result.map(({ key, value }) => [key, value]), ids);
          for (const key of deletions) store.delete(key);
          for (const [key, value] of updates) store.put({ key, value });
          done(after);
        };
      });
    },
  };
}

export async function openQuizStore({ indexedDB, storage }, name) {
  if (indexedDB) {
    try {
      const store = indexedQuizStore(await openQuizDatabase(indexedDB, name));
      await store.load();
      return store;
    } catch {
      // Storage capabilities vary across browsers, particularly with file:// URLs.
    }
  }
  if (storage) {
    try {
      const store = localQuizStore(storage, name);
      await store.load();
      return store;
    } catch {
      // In-memory play is still available when browser storage is blocked.
    }
  }
  return localQuizStore(null, name);
}
