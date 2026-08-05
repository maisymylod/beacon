import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { NavLink, Route, BrowserRouter, Routes } from 'react-router-dom'

import { DigestPage } from './pages/DigestPage.js'
import { EvalPage } from './pages/EvalPage.js'
import { TriagePage } from './pages/TriagePage.js'
import './styles/app.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // A failed request is surfaced with its own retry affordance rather than
      // retried silently three times, which just delays the error by a second
      // and hides that anything went wrong.
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})

function Shell(): React.ReactNode {
  const link = ({ isActive }: { isActive: boolean }): string =>
    isActive
      ? 'text-ink-100 border-signal-500 border-b-2 pb-3 text-sm'
      : 'text-ink-500 hover:text-ink-300 border-b-2 border-transparent pb-3 text-sm'

  return (
    <div className="min-h-screen">
      <header className="border-ink-850 border-b">
        <div className="mx-auto flex max-w-5xl items-center gap-8 px-6 pt-5">
          <span className="font-display text-signal-500 text-lg">Beacon</span>
          <nav className="flex gap-6" aria-label="Main">
            <NavLink to="/" className={link} end>
              Triage
            </NavLink>
            <NavLink to="/digest" className={link}>
              Digest
            </NavLink>
            <NavLink to="/evaluation" className={link}>
              Evaluation
            </NavLink>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        <Routes>
          <Route path="/" element={<TriagePage />} />
          <Route path="/digest" element={<DigestPage />} />
          <Route path="/evaluation" element={<EvalPage />} />
        </Routes>
      </main>
    </div>
  )
}

const root = document.getElementById('root')
if (root === null) throw new Error('No #root element in index.html')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
