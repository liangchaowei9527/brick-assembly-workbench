import { Blocks } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { PilotWorkbench } from './pilot/PilotWorkbench';

const PhotoWorkspace = lazy(() => import('./PhotoWorkspace'));

export function App() {
  const [mode, setMode] = useState<'pilot' | 'photo'>('pilot');
  return (
    <>
      <header className="site-header">
        <div className="site-shell brand">
          <span className="brand-mark"><Blocks size={23} strokeWidth={2} /></span>
          <span>积木 3D 搭建助手</span>
          <nav className="mode-nav" aria-label="工作台模式">
            <button type="button" aria-pressed={mode === 'pilot'} onClick={() => setMode('pilot')}>说明书工作台</button>
            <button type="button" aria-pressed={mode === 'photo'} onClick={() => setMode('photo')}>照片创意与样例</button>
          </nav>
        </div>
      </header>
      {mode === 'pilot' ? <PilotWorkbench /> : (
        <Suspense fallback={<main className="site-shell"><p className="feedback" role="status">正在打开照片工作台…</p></main>}>
          <PhotoWorkspace />
        </Suspense>
      )}
    </>
  );
}
