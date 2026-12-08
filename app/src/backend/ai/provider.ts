// Provider-independent LLM access. Claude Pro (Claude Code) does NOT include API access:
// the user must supply their own provider key. No key -> provider 'none' -> AI features report "not configured".
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fetchWithRetry, HttpError, type HttpOptions } from '../net/http'

export interface ChatMessage { role: 'user' | 'assistant'; content: string }
export interface CompleteRequest { system?: string; messages: ChatMessage[]; maxTokens?: number; temperature?: number }
export interface AiProvider { id: string; model: string; complete(req: CompleteRequest): Promise<string> }
export class AiNotConfiguredError extends Error { constructor(msg = 'No AI provider is configured. Add a provider and API key in Settings > AI.') { super(msg) } }

export interface ProviderConfig { provider: 'none' | 'anthropic' | 'openai' | 'openai_compatible' | 'claude_cli'; model: string; baseUrl?: string; apiKey?: string | null }

async function postJson(url: string, headers: Record<string, string>, body: unknown, http: HttpOptions): Promise<any> {
  const res = await fetchWithRetry(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }, { timeoutMs: 120000, ...http })
  const text = await res.text()
  if (!res.ok) {
    let msg = text.slice(0, 300); try { msg = JSON.parse(text)?.error?.message ?? msg } catch { /* keep raw */ }
    throw new HttpError(`AI provider error ${res.status}: ${msg}`, res.status, false)   // never include the key
  }
  return JSON.parse(text)
}

/** Arguments for a locked-down headless Claude Code call: no tools, no skills, no MCP, no saved session, no settings files. */
export function claudeCliArgs(model: string, system?: string, webSearch = false): string[] {
  // webSearch=true enables exactly one read-only tool (WebSearch); every other tool stays off.
  const a = ['-p', '--output-format', 'text', '--tools', webSearch ? 'WebSearch' : '', ...(webSearch ? ['--allowedTools', 'WebSearch'] : []), '--no-session-persistence', '--disable-slash-commands', '--setting-sources', '', '--strict-mcp-config']
  if (model && model !== 'default') a.push('--model', model)
  if (system) a.push('--system-prompt', system)
  return a
}
export function findClaudeCli(override?: string): string {
  if (override) return override
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const candidates = [path.join(os.homedir(), '.local', 'bin', exe), path.join(os.homedir(), '.claude', 'local', exe)]
  return candidates.find((c) => fs.existsSync(c)) ?? exe   // fall back to PATH lookup
}
export function runClaudeCli(bin: string, args: string[], input: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-claude-'))   // empty dir: nothing of the repo is visible to the CLI
    const env = { ...process.env }; delete env.ANTHROPIC_API_KEY       // use the user's logged-in subscription, not a stray key
    const child = spawn(bin, args, { cwd, env, shell: false, windowsHide: true })
    let out = '', err = ''; const timer = setTimeout(() => { child.kill(); reject(new Error('Claude CLI timed out')) }, timeoutMs)
    child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => { clearTimeout(timer); reject(new AiNotConfiguredError(`Claude CLI not found or could not start (${(e as Error).message}). Install Claude Code and run "claude" once to log in.`)) })
    child.on('close', (code) => { clearTimeout(timer); fs.rmSync(cwd, { recursive: true, force: true })
      code === 0 && out.trim() ? resolve(out.trim()) : reject(new Error(`Claude CLI failed (exit ${code}): ${(err || out).slice(0, 300) || 'no output. Are you logged in? Run "claude" once in a terminal.'}`)) })
    child.stdin.end(input)
  })
}

export function createProvider(c: ProviderConfig, http: HttpOptions = {}): AiProvider {
  if (c.provider === 'none') throw new AiNotConfiguredError()
  if (c.provider === 'claude_cli') {
    const bin = findClaudeCli(c.baseUrl || undefined)
    return {
      id: 'claude_cli', model: c.model,
      async complete(req) {
        const prompt = req.messages.map((m) => (m.role === 'user' ? m.content : `[assistant]\n${m.content}`)).join('\n\n')
        return runClaudeCli(bin, claudeCliArgs(c.model, req.system), prompt, 240000)
      }
    }
  }
  if (c.provider === 'anthropic') {
    if (!c.apiKey) throw new AiNotConfiguredError('Anthropic API key missing. An API key is separate from a Claude Pro subscription.')
    return {
      id: 'anthropic', model: c.model,
      async complete(req) {
        const base = c.baseUrl || 'https://api.anthropic.com'
        const out = await postJson(`${base}/v1/messages`, { 'x-api-key': c.apiKey!, 'anthropic-version': '2023-06-01' },
          { model: c.model, max_tokens: req.maxTokens ?? 2048, system: req.system, messages: req.messages, temperature: req.temperature }, http)
        return (out.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
      }
    }
  }
  // openai + any OpenAI-compatible server (Ollama, LM Studio, OpenRouter, ...)
  const base = (c.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
  if (c.provider === 'openai' && !c.apiKey) throw new AiNotConfiguredError('OpenAI API key missing.')
  return {
    id: c.provider, model: c.model,
    async complete(req) {
      const messages = [...(req.system ? [{ role: 'system', content: req.system }] : []), ...req.messages]
      const out = await postJson(`${base}/chat/completions`, c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {},
        { model: c.model, messages, max_tokens: req.maxTokens ?? 2048, temperature: req.temperature }, http)
      return out.choices?.[0]?.message?.content ?? ''
    }
  }
}
