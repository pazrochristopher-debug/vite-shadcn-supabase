import { supabase } from './supabase'

export class ApiError extends Error {
  status: number
  retryAfter?: number
  constructor(status: number, message: string, retryAfter?: number) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}

async function accessToken(force: boolean): Promise<string> {
  if (force) {
    const { error } = await supabase.auth.refreshSession()
    if (error) throw new ApiError(401, 'Session expired')
  }
  const { data } = await supabase.auth.getSession()
  const t = data.session?.access_token
  if (!t) throw new ApiError(401, 'Not signed in')
  return t
}

export type WireMessage = { role: 'system' | 'user' | 'assistant'; content: string }
export type ChatRequest = { messages: WireMessage[]; chatId?: string; model?: string }

export type ChatEvent =
  | { type: 'meta'; retried: boolean }
  | { type: 'delta'; text: string }
  | { type: 'done' }

function extract(payload: string): string {
  try {
    const j = JSON.parse(payload)
    return j?.choices?.[0]?.delta?.content
      ?? j?.choices?.[0]?.message?.content
      ?? j?.choices?.[0]?.text
      ?? j?.delta ?? ''
  } catch {
    return payload
  }
}

async function open(req: ChatRequest, signal: AbortSignal, force: boolean) {
  const token = await accessToken(force)
  return fetch('/api/chat', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(req),
  })
}

export async function* streamChat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
  let res = await open(req, signal, false)
  if (res.status === 401) res = await open(req, signal, true)

  if (!res.ok) {
    let message = res.statusText
    try {
      const j = await res.json()
      message = j?.error ?? message
    } catch {}
    const retryAfter = Number(res.headers.get('retry-after')) || undefined
    throw new ApiError(res.status, message, retryAfter)
  }

  yield { type: 'meta', retried: res.headers.get('x-retried') === 'true' }
  if (!res.body) return

  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    const frames = buf.split('\n\n')
    buf = frames.pop() ?? ''
    for (const frame of frames) {
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        const text = extract(payload)
        if (text) yield { type: 'delta', text }
      }
    }
  }
  yield { type: 'done' }
}