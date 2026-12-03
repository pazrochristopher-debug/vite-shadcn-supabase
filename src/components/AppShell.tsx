import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import type { ReactNode } from 'react'

export default function AppShell({ children }: { children: ReactNode }) {
  const nav = useNavigate()

  async function signOut() {
    await supabase.auth.signOut()
    nav('/login')
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <span className="font-semibold">Semex</span>
        <button onClick={signOut} className="text-sm">Sign out</button>
      </header>
      <main className="flex-1 overflow-hidden">{children}</main>
    </div>
  )
}