import { useCallback, useEffect, useRef, useState } from 'react'
import { streamChat, ApiError, type WireMessage } from '../lib/api'
import { supabase } from '../lib/supabase'

export type Msg = { id: string; role: 'user' | 'assistant'; content: string; pending?: boolean }

const tmp = () => crypto.randomUUID()

export function useChat(chatId?: string) {
  const [messages, setMessages] = useState<Msg[]>([])
  const [streaming, setStreaming] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [retried, setRetried] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const idRef = useRef<string | undefined>(chatId)
  const accRef = useRef('')

  useEffect(() => {
    idRef.current = chatId
    if (!chatId) { setMessages([]); return }
    supabase
      .from('messages')
      .select('id, role, content')
      .eq('chat_id', chatId)
      .order('created_at')
      .then(({ data }) => setMessages((data as Msg[]) ?? []))
  }, [chatId])

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  useEffect(() => () => abortRef.current?.abort(), [])

  const stop = useCallback(() => abortRef.current?.abort(), [])

  const send = useCallback(
    async (text: string) => {
      const body = text.trim()
      if (!body || streaming || cooldown > 0) return

      setError(null)
      setRetried(false)
      accRef.current = ''

      const userMsg: Msg = { id: tmp(), role: 'user', content: body }
      const botMsg: Msg = { id: tmp(), role: 'assistant', content: '', pending: true }
      const history = [...messages, userMsg]
      setMessages([...history, botMsg])
      setStreaming(true)

      const { data: auth } = await supabase.auth.getUser()
      const uid = auth.user?.id

      let cid = idRef.current
      if (!cid && uid) {
        const { data: created } = await supabase
          .from('chats')
          .insert({ user_id: uid, title: body.slice(0, 60) })
          .select('id')
          .single()
        cid = created?.id
        idRef.current = cid
      }

      if (cid) {
        await supabase.from('messages').insert({ chat_id: cid, user_id: uid, role: 'user', content: body })
      }

      const wire: WireMessage[] = history.map((m) => ({ role: m.role, content: m.content }))
      const ctrl = new AbortController()
      abortRef.current = ctrl

      try {
        for await (const ev of streamChat({ messages: wire, chatId: cid }, ctrl.signal)) {
          if (ev.type === 'meta') { if (ev.retried) setRetried(true) }
          else if (ev.type === 'delta') {
            accRef.current += ev.text
            const acc = accRef.current
            setMessages((prev) =>
              prev.map((m) => (m.id === botMsg.id ? { ...m, content: acc } : m)),
            )
          }
        }
      } catch (e) {
        if (ctrl.signal.aborted) {
          // keep partial text
        } else {
          const err = e as ApiError
          if (err.status === 429 && err.retryAfter) setCooldown(err.retryAfter)
          setError(err.message || 'Request failed')
        }
      } finally {
        setStreaming(false)
        abortRef.current = null
        setMessages((prev) => prev.map((m) => (m.id === botMsg.id ? { ...m, pending: false } : m)))
        const final = accRef.current.trim()
        if (cid && final) {
          await supabase
            .from('messages')
            .insert({ chat_id: cid, user_id: uid, role: 'assistant', content: final })
        }
      }
    },
    [messages, streaming, cooldown],
  )

  return { messages, send, stop, streaming, cooldown, error, retried, chatId: idRef.current }
}