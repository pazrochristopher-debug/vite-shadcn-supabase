import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useChat } from '../hooks/useChat'

export default function Chat() {
  const { id } = useParams()
  const { messages, send, stop, streaming, cooldown, error, retried } = useChat(id)
  const [input, setInput] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streaming])

  function submit() {
    if (!input.trim()) return
    send(input)
    setInput('')
  }

  const disabled = streaming || cooldown > 0

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto">
        {messages.map((m) => (
          <div key={m.id} className={m.role === 'user' ? 'text-right' : 'text-left'}>
            <div className="inline-block whitespace-pre-wrap text-left">
              {m.content}
              {m.pending && <span className="animate-pulse">▍</span>}
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {retried && <div className="text-xs opacity-60">Response was retried automatically.</div>}
      {error && <div className="text-xs text-red-500">{error}</div>}
      {cooldown > 0 && <div className="text-xs opacity-60">Cooling down… {cooldown}s</div>}

      <div className="flex gap-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() }
          }}
          rows={2}
          className="flex-1 resize-none"
          placeholder="Message…"
        />
        {streaming ? (
          <button onClick={stop}>Stop</button>
        ) : (
          <button onClick={submit} disabled={disabled || !input.trim()}>Send</button>
        )}
      </div>
    </div>
  )
}