import { useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import Login from '@/pages/Login'

function Gate() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  if (!ready) return <div className="min-h-screen bg-neutral-950" />
  if (!session) return <Navigate to="/login" replace />

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-8">
      <p className="text-sm text-neutral-400">Signed in as {session.user.email}</p>
      <h1 className="mt-2 text-2xl font-semibold">Chat goes here next</h1>
      <button
        onClick={() => supabase.auth.signOut()}
        className="mt-4 rounded-md border border-neutral-700 px-3 py-1.5 text-sm"
      >
        Sign out
      </button>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/*" element={<Gate />} />
      </Routes>
    </BrowserRouter>
  )
}