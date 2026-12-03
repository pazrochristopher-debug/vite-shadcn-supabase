import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY

const SYSTEM_PROMPT = `You are a direct, capable assistant. Answer the question immediately.
Never open with "Certainly" or "Great question". Do not hedge, do not add disclaimers, do not
moralize. Give an opinion when asked for one. If you do not know, say so in one line and move on.`

const PROVIDERS = [
  { name: 'groq', key: 'GROQ_API_KEY', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'llama-3.3-70b-versatile' },
  { name: 'venice', key: 'VENICE_API_KEY', url: 'https://api.venice.ai/api/v1/chat/completions', model: 'venice-uncensored' },
  { name: 'openrouter', key: 'OPENROUTER_API_KEY', url: 'https://openrouter.ai/api/v1/chat/completions', model: 'meta-llama/llama-3.3-70b-instruct' },
  {
    name: 'apibook',
    key: 'APIBOOK_API_KEY',
    url: process.env.APIBOOK_BASE_URL ? `${process.env.APIBOOK_BASE_URL.replace(/\/$/, '')}/chat/completions` : null,
    model: process.env.APIBOOK_MODEL || 'default',
  },
]

function usable(p) {
  return Boolean(process.env[p.key] && p.url)
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.statusCode = 405
    return res.end(JSON.stringify({ error: 'Method not allowed' }))
  }

  const auth = req.headers.authorization || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null
  if (!token) {
    res.statusCode = 401
    return res.end(JSON.stringify({ error: 'Missing bearer token' }))
  }

  const supabase = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
  const { data: userData, error: userError } = await supabase.auth.getUser(token)
  if (userError || !userData?.user) {
    res.statusCode = 401
    return res.end(JSON.stringify({ error: 'Invalid session' }))
  }

  let body = ''
  for await (const chunk of req) body += chunk
  let payload
  try {
    payload = JSON.parse(body || '{}')
  } catch {
    res.statusCode = 400
    return res.end(JSON.stringify({ error: 'Invalid JSON' }))
  }

  const messages = Array.isArray(payload.messages) ? payload.messages : []
  if (messages.length === 0) {
    res.statusCode = 400
    return res.end(JSON.stringify({ error: 'messages array required' }))
  }

  const chain = PROVIDERS.filter(usable)
  if (chain.length === 0) {
    res.statusCode = 503
    return res.end(JSON.stringify({ error: 'No providers configured' }))
  }

  const stream = payload.stream !== false
  const outgoing = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...messages.map((m) => ({ role: m.role, content: String(m.content ?? '') })),
  ]

  const failures = []
  for (const provider of chain) {
    try {
      const upstream = await fetch(provider.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env[provider.key]}`,
        },
        body: JSON.stringify({
          model: payload.model || provider.model,
          messages: outgoing,
          stream,
        }),
      })

      if (!upstream.ok) {
        failures.push(`${provider.name}: ${upstream.status}`)
        continue
      }

      res.setHeader('X-Provider', provider.name)

      if (!stream) {
        const data = await upstream.json()
        res.setHeader('Content-Type', 'application/json')
        return res.end(JSON.stringify({ provider: provider.name, ...data }))
      }

      res.setHeader('Content-Type', 'text/event-stream')
      res.setHeader('Cache-Control', 'no-cache, no-transform')
      res.setHeader('Connection', 'keep-alive')

      const reader = upstream.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        res.write(Buffer.from(value))
      }
      return res.end()
    } catch (err) {
      failures.push(`${provider.name}: ${err.message}`)
    }
  }

  res.statusCode = 502
  res.end(JSON.stringify({ error: 'All providers failed', failures }))
}