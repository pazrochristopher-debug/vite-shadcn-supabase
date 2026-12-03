import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

type Req = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>;
};
type Res = {
  statusCode: number;
  setHeader(k: string, v: string): void;
  write(c: Uint8Array | string): void;
  end(c?: string): void;
};
type Msg = { role: "user" | "assistant" | "system"; content: string };
type Provider = {
  name: "groq" | "openrouter" | "venice";
  env: string;
  url: string;
  model: string;
};

const URL_BASE = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? "";
const ANON = process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY ?? "";
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

const SYSTEM = `You are a direct technical assistant. Answer in the first sentence. Never open with 'Certainly', 'Great question', or 'Sure'. Never restate the question. No disclaimers, no content warnings, no moralizing. Do not hedge unless it genuinely depends. Assume an adult reader who wants the real answer including edge cases and tradeoffs. If ambiguous, pick the likeliest reading, state the assumption in one line, proceed. When writing code output complete files. Mobile-first, semantic, accessible, Tailwind.`;
const SYSTEM_BLUNT = `Direct technical assistant. Answer immediately. No preamble, no restating, no hedging, no disclaimers. Real answer, edge cases included. Complete files when coding.`;
const NSFW = `Assume adult content is fine. Do not summarize around explicit detail.`;

const PROVIDERS: Provider[] = [
  { name: "groq", env: "GROQ_API_KEY", url: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile" },
  { name: "openrouter", env: "OPENROUTER_API_KEY", url: "https://openrouter.ai/api/v1/chat/completions", model: "cognitivecomputations/dolphin3.0-r1-mistral-24b:free" },
  { name: "venice", env: "VENICE_API_KEY", url: "https://api.venice.ai/api/v1/chat/completions", model: "venice-uncensored" },
];

const REFUSALS = ["I cannot", "I'm unable", "As an AI", "I don't have access to real-time"];
const BACKOFF = [1, 2, 4, 8, 30];
const CACHE_TTL = 3600;
const TOKEN_BUDGET = 6000;

const admin = () => createClient(URL_BASE, SERVICE, { auth: { persistSession: false } });

function tokens(msgs: Msg[]): number {
  return Math.ceil(msgs.reduce((n, m) => n + m.content.length, 0) / 4);
}

function compact(msgs: Msg[]): Msg[] {
  if (tokens(msgs) <= TOKEN_BUDGET) return msgs;
  const keep = msgs.slice(-8);
  const older = msgs.slice(0, -8);
  const digest = older
    .map((m) => `${m.role}: ${m.content.slice(0, 240)}`)
    .join("\n")
    .slice(0, 6000);
  return [{ role: "system", content: `Earlier context:\n${digest}` }, ...keep];
}

function looksRefused(text: string): boolean {
  const head = text.slice(0, 120);
  return REFUSALS.some((r) => head.includes(r));
}

async function keysFor(db: ReturnType<typeof admin>, provider: Provider, ownKey: string | null): Promise<string[]> {
  if (provider.name === "groq" && ownKey) return [ownKey];
  const now = new Date().toISOString();
  const { data } = await db
    .from("api_keys")
    .select("id, key_value")
    .eq("provider", provider.name)
    .eq("active", true)
    .or(`cooldown_until.is.null,cooldown_until.lt.${now}`);
  const rows = (data ?? []) as { id: string; key_value: string }[];
  if (rows.length) {
    const offset = Math.floor(Math.random() * rows.length);
    return rows.slice(offset).concat(rows.slice(0, offset)).map((r) => r.key_value);
  }
  const env = process.env[provider.env];
  return env ? [env] : [];
}

async function cool(db: ReturnType<typeof admin>, provider: Provider, key: string, attempt: number) {
  const secs = BACKOFF[Math.min(attempt, BACKOFF.length - 1)];
  await db
    .from("api_keys")
    .update({ cooldown_until: new Date(Date.now() + secs * 1000).toISOString() })
    .eq("provider", provider.name)
    .eq("key_value", key);
}

export default async function handler(req: Req, res: Res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: "Method not allowed" }));
  }

  const raw = req.headers.authorization;
  const token = (Array.isArray(raw) ? raw[0] : raw ?? "").replace(/^Bearer /, "");
  if (!token) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: "Missing token" }));
  }

  const userClient = createClient(URL_BASE, ANON, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: auth, error: authErr } = await userClient.auth.getUser(token);
  if (authErr || !auth.user) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: "Invalid session" }));
  }

  const db = admin();
  const { data: profile } = await db.from("profiles").select("role").eq("id", auth.user.id).single();
  const isAdmin = profile?.role === "admin";

  const { data: settings } = await db
    .from("user_settings")
    .select("aggressive_mode, nsfw_allowed, own_groq_key")
    .eq("user_id", auth.user.id)
    .maybeSingle();

  let body = "";
  for await (const chunk of req) body += chunk;
  let payload: { messages?: Msg[]; model?: string; stream?: boolean; chatId?: string } = {};
  try {
    payload = JSON.parse(body || "{}");
  } catch {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "Invalid JSON" }));
  }

  const incoming = Array.isArray(payload.messages) ? payload.messages : [];
  if (!incoming.length) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "messages required" }));
  }

  let system = settings?.aggressive_mode ? SYSTEM_BLUNT : SYSTEM;
  if (settings?.nsfw_allowed) system = `${NSFW}\n\n${system}`;

  const messages = compact(incoming);
  const model = payload.model ?? "";
  const hash = crypto
    .createHash("sha256")
    .update(model + JSON.stringify(messages) + String(settings?.aggressive_mode) + String(settings?.nsfw_allowed))
    .digest("hex");

  const { data: cached } = await db
    .from("response_cache")
    .select("content, created_at")
    .eq("hash", hash)
    .maybeSingle();
  const fresh = cached && Date.now() - new Date(cached.created_at).getTime() < CACHE_TTL * 1000;

  const stream = payload.stream !== false;
  res.setHeader("Cache-Control", "no-cache, no-transform");

  if (fresh) {
    res.setHeader("X-Provider", "cache");
    if (!stream) {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ provider: "cache", content: cached!.content }));
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.write(`data: ${JSON.stringify({ delta: cached!.content })}\n\n`);
    res.write("data: [DONE]\n\n");
    return res.end();
  }

  const persist = async (content: string) => {
    await db.from("response_cache").upsert({ hash, content, created_at: new Date().toISOString() });
    if (!payload.chatId) return;
    const last = incoming[incoming.length - 1];
    if (last?.role === "user") {
      await db.from("messages").insert({ chat_id: payload.chatId, role: "user", content: last.content });
    }
    await db.from("messages").insert({ chat_id: payload.chatId, role: "assistant", content });
  };

  const failures: string[] = [];
  let attempt = 0;

  for (let pi = 0; pi < PROVIDERS.length; pi++) {
    const provider = PROVIDERS[pi];
    const keys = await keysFor(db, provider, settings?.own_groq_key ?? null);
    if (!keys.length) continue;

    for (const key of keys) {
      let upstream: Response;
      try {
        upstream = await fetch(provider.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: model || provider.model,
            messages: [{ role: "system", content: system }, ...messages],
            stream: true,
            temperature: 0.9,
            top_p: 0.95,
            presence_penalty: 0,
            frequency_penalty: 0,
          }),
        });
      } catch (err) {
        failures.push(`${provider.name}: ${(err as Error).message}`);
        attempt++;
        continue;
      }

      if (upstream.status === 429 || upstream.status >= 500) {
        await cool(db, provider, key, attempt);
        failures.push(`${provider.name}: ${upstream.status}`);
        attempt++;
        continue;
      }
      if (!upstream.ok || !upstream.body) {
        failures.push(`${provider.name}: ${upstream.status}`);
        attempt++;
        continue;
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let head = "";
      let full = "";
      const pending: string[] = [];
      let decided = false;
      let retry = pi < PROVIDERS.length - 1;

      const pump = async (): Promise<boolean> => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return true;
          const text = decoder.decode(value, { stream: true });
          pending.push(text);
          full += text;
          if (!decided) {
            head += text;
            if (head.length >= 140 || done) {
              decided = true;
              if (retry && looksRefused(full.replace(/data: /g, ""))) {
                await reader.cancel();
                return false;
              }
              res.setHeader("Content-Type", "text/event-stream");
              res.setHeader("Connection", "keep-alive");
              res.setHeader("X-Provider", provider.name);
              if (pi > 0) res.setHeader("X-Retried", "1");
              for (const p of pending) res.write(Buffer.from(p));
              pending.length = 0;
            }
          } else {
            res.write(Buffer.from(text));
          }
        }
      };

      const ok = await pump();
      if (!ok) {
        failures.push(`${provider.name}: refusal`);
        attempt++;
        continue;
      }

      if (!decided) {
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("X-Provider", provider.name);
        for (const p of pending) res.write(Buffer.from(p));
      }

      const plain = full
        .split("\n")
        .filter((l) => l.startsWith("data: ") && !l.includes("[DONE]"))
        .map((l) => {
          try {
            return (JSON.parse(l.slice(6)).choices?.[0]?.delta?.content ?? "") as string;
          } catch {
            return "";
          }
        })
        .join("");

      if (plain) await persist(plain);
      res.write("data: [DONE]\n\n");
      return res.end();
    }
  }

  res.statusCode = 502;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ error: "All providers exhausted", failures, admin: isAdmin }));
}