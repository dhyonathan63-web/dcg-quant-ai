import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { lazy, Suspense } from 'react'
import Replay from './Replay.jsx'

const App = lazy(() => import('./App.jsx'))

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Suspense fallback={<p>Carregando painel…</p>}>
      {new URLSearchParams(location.search).has('mercado') ? <App /> : <Replay />}
    </Suspense>
  </StrictMode>,
)
