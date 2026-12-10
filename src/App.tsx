import { useState } from 'react';
import LearnMode from './LearnMode';
import GenerateMode from './GenerateMode';

type Tab = 'learn' | 'generate';

export default function App() {
  const [tab, setTab] = useState<Tab>('learn');
  return (
    <main className="app">
      <header className="hero">
        <h1>Segunda Voz</h1>
        <nav className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'learn'} className={tab === 'learn' ? 'on' : ''} onClick={() => setTab('learn')}>
            🎤 Aprender a 2ª voz
          </button>
          <button role="tab" aria-selected={tab === 'generate'} className={tab === 'generate' ? 'on' : ''} onClick={() => setTab('generate')}>
            🤖 Gerar com minha voz
          </button>
        </nav>
      </header>
      <div className="mode" hidden={tab !== 'learn'}><LearnMode active={tab === 'learn'} /></div>
      <div className="mode" hidden={tab !== 'generate'}><GenerateMode active={tab === 'generate'} /></div>
      <footer className="foot">Tudo é processado no seu aparelho — nada é enviado para servidores.</footer>
    </main>
  );
}
