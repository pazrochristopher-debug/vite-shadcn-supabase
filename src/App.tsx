import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Chat from './pages/Chat'
import AppShell from './components/AppShell'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/chat" replace />} />
        <Route path="/chat" element={<AppShell><Chat /></AppShell>} />
        <Route path="/chat/:id" element={<AppShell><Chat /></AppShell>} />
      </Routes>
    </BrowserRouter>
  )
}