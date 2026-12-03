import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

export type Role = 'user' | 'admin'

export function useRole() {
  const [role, setRole] = useState<Role | null>(null)

  useEffect(() => {
    let live = true
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) return
      const { data: p } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', data.user.id)
        .single()
      if (live) setRole((p?.role as Role) ?? 'user')
    })
    return () => { live = false }
  }, [])

  return { role, isAdmin: role === 'admin' }
}