import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { quizApi } from './quiz/api.js';

function QuizPage() {
  const [banks, setBanks] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12000)]);
    quizApi.banks(signal).then(setBanks, () => {
      if (!request.signal.aborted) setFailed(true);
    });
    return () => request.abort();
  }, [attempt]);

  if (banks) return <App banks={banks} api={quizApi} />;
  return (
    <main className="wrap" aria-busy={!failed}>
      <section className="results">
        <h1>{failed ? 'Не удалось открыть викторину' : 'Загружаю цитаты…'}</h1>
        {failed && <button type="button" className="button primary" onClick={() => {
          setFailed(false);
          setAttempt(value => value + 1);
        }}>Попробовать снова</button>}
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<QuizPage />);
