import express, { type NextFunction, type Request, type Response } from 'express'
import { config } from './config.ts'
import { draftReply, parseMessageCommand, summarizeEmail } from './claude.ts'
import {
  getEmail,
  googleAuthUrl,
  googleConfigured,
  googleHandleCallback,
  googleSignedIn,
  listImportantEmails,
  nextMeeting,
  sendReply,
  type Email,
} from './google.ts'
import {
  mockCommand,
  mockCommandTranscript,
  mockDraft,
  mockEmails,
  mockMeeting,
  mockPeople,
  mockSummaries,
  mockTranscript,
} from './mock.ts'
import { transcribe } from './stt.ts'
import {
  telegramAuth,
  telegramConfigured,
  telegramPeople,
  telegramSend,
  telegramStart,
  telegramSubmit,
} from './telegram.ts'

const app = express()
app.use(express.json())

// The glasses WebView loads the app from another origin (Vite in dev, a packed bundle on device).
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  if (req.method === 'OPTIONS') {
    res.sendStatus(204)
    return
  }
  next()
})

// --- Google sign-in: opened in a normal browser, since it doesn't work inside the glasses WebView.

app.get('/auth/google', (_req, res) => {
  if (!googleConfigured()) {
    res.status(500).send('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env, then restart the server.')
    return
  }
  res.redirect(googleAuthUrl())
})

app.get('/auth/google/callback', async (req, res) => {
  if (req.query.error) {
    res.status(400).send(`Google sign-in was cancelled: ${String(req.query.error)}`)
    return
  }
  await googleHandleCallback(String(req.query.code ?? ''), String(req.query.state ?? ''))
  res.send('Signed in. You can close this tab and go back to the glasses.')
})

// --- Telegram sign-in: phone number, then the login code, then the two-step password if one is set.
// The values go straight from this page to TDLib; they are not logged or stored by Stride.

const TELEGRAM_PROMPTS: Record<string, { label: string; type: string; hint: string }> = {
  phone: { label: 'Phone number', type: 'tel', hint: 'In international format, for example +14155550123.' },
  code: { label: 'Login code', type: 'text', hint: 'Telegram just sent it to your Telegram app or by SMS.' },
  password: { label: 'Two-step verification password', type: 'password', hint: 'The password you set in Telegram.' },
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
}

function telegramPage() {
  const { step, error } = telegramAuth()
  const prompt = TELEGRAM_PROMPTS[step]
  let body: string
  if (prompt) {
    body = `<form method="post" autocomplete="off">
      <label>${prompt.label}<br><input name="value" type="${prompt.type}" autofocus required></label>
      <p class="hint">${prompt.hint}</p>
      <button>Continue</button>
    </form>`
  } else if (step === 'ready') {
    body = '<p>Signed in to Telegram. You can close this tab and go back to the glasses.</p>'
  } else if (step === 'unconfigured') {
    body = '<p>Set TELEGRAM_API_ID and TELEGRAM_API_HASH in .env, then restart the server.</p>'
  } else if (step === 'failed') {
    body = '<p>Telegram sign-in failed. Restart the server to try again.</p>'
  } else {
    body = '<p>Connecting to Telegram…</p><script>setTimeout(() => location.reload(), 1500)</script>'
  }
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Stride · Telegram sign-in</title>
    <style>body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem}
    input{font:inherit;padding:.4rem;width:100%;box-sizing:border-box;margin-top:.3rem}
    button{font:inherit;padding:.4rem 1rem}.hint{color:#666;font-size:.9em}.error{color:#b00020}</style>
    <h1>Stride · Telegram</h1>
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
    ${body}`
}

app.get('/auth/telegram', (_req, res) => {
  res.send(telegramPage())
})

app.post('/auth/telegram', express.urlencoded({ extended: false }), async (req, res) => {
  const before = telegramAuth().step
  telegramSubmit(String((req.body as { value?: string }).value ?? '').trim())
  // Give TDLib a moment to move to the next step before showing the page again.
  for (let i = 0; i < 40 && telegramAuth().step === before; i++) await new Promise(r => setTimeout(r, 250))
  res.redirect('/auth/telegram')
})

// --- API used by the glasses app.

app.get('/api/status', (_req, res) => {
  res.json({
    mock: config.mock,
    signedIn: config.mock || googleSignedIn(),
    signInUrl: `${config.publicUrl}/auth/google`,
    telegram: config.mock || telegramAuth().step === 'ready',
    telegramSignInUrl: `${config.publicUrl}/auth/telegram`,
    configured: {
      telegram: telegramConfigured(),
      google: googleConfigured(),
      claude: config.hasAnthropicKey,
      stt: Boolean(config.deepgramApiKey),
    },
  })
})

// Summaries are cached per message so scrolling back and forth doesn't call Claude again.
const summaries = new Map<string, string>()

async function summaryFor(email: Email) {
  let summary = summaries.get(email.id)
  if (summary === undefined) {
    summary = config.mock ? (mockSummaries[email.id] ?? email.subject) : await summarizeEmail(email)
    summaries.set(email.id, summary)
  }
  return summary
}

app.get('/api/emails', async (_req, res) => {
  const emails = config.mock ? mockEmails : await listImportantEmails()
  res.json({
    emails: await Promise.all(
      emails.map(async email => ({
        id: email.id,
        from: email.fromName,
        subject: email.subject,
        summary: await summaryFor(email),
      })),
    ),
  })
})

async function emailById(id: string) {
  if (!config.mock) return getEmail(id)
  const email = mockEmails.find(e => e.id === id)
  if (!email) throw new Error(`No such email: ${id}`)
  return email
}

// Body: raw PCM (s16le, 16 kHz, mono) as application/octet-stream.
app.post('/api/stt', express.raw({ type: 'application/octet-stream', limit: '20mb' }), async (req, res) => {
  const pcm = req.body as Buffer
  if (!Buffer.isBuffer(pcm) || pcm.length === 0) {
    res.status(400).json({ error: 'No audio received' })
    return
  }
  const mockText = req.query.mock === 'command' ? mockCommandTranscript : mockTranscript
  res.json({ text: config.mock ? mockText : await transcribe(pcm) })
})

app.post('/api/reply/draft', async (req, res) => {
  const { emailId, instruction } = req.body as { emailId?: string; instruction?: string }
  if (!emailId || !instruction) {
    res.status(400).json({ error: 'emailId and instruction are required' })
    return
  }
  const email = await emailById(emailId)
  res.json({ draft: config.mock ? mockDraft : await draftReply(email, instruction) })
})

app.post('/api/reply/send', async (req, res) => {
  const { emailId, text } = req.body as { emailId?: string; text?: string }
  if (!emailId || !text) {
    res.status(400).json({ error: 'emailId and text are required' })
    return
  }
  const email = await emailById(emailId)
  if (!config.mock) await sendReply(email, text)
  res.json({ sent: true })
})

// The next calendar event, or null when there is nothing coming up.
app.get('/api/meeting', async (_req, res) => {
  res.json({ meeting: config.mock ? mockMeeting() : await nextMeeting() })
})

// A spoken command such as "Message Dima: I'm on my way", resolved to a person and a message.
app.post('/api/telegram/command', async (req, res) => {
  const { transcript } = req.body as { transcript?: string }
  if (!transcript) {
    res.status(400).json({ error: 'transcript is required' })
    return
  }
  const people = config.mock ? mockPeople : await telegramPeople()
  const command = config.mock ? mockCommand : await parseMessageCommand(transcript, people)
  const nameOf = (id: number) => people.find(p => p.chatId === id)?.name.replace(/ \(myself.*\)$/, '')
  res.json({
    chatId: command.chatId,
    name: (command.chatId !== null && nameOf(command.chatId)) || command.spokenName,
    // When several people fit the spoken name, their names, so the glasses can ask which one.
    matches: command.candidates.map(nameOf).filter(Boolean),
    message: command.message,
  })
})

app.post('/api/telegram/send', async (req, res) => {
  const { chatId, text } = req.body as { chatId?: number; text?: string }
  if (typeof chatId !== 'number' || !text) {
    res.status(400).json({ error: 'chatId and text are required' })
    return
  }
  if (!config.mock) await telegramSend(chatId, text)
  res.json({ sent: true })
})

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err)
  res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
})

app.listen(config.port, () => {
  console.log(`Stride server on ${config.publicUrl}${config.mock ? ' (MOCK mode)' : ''}`)
  if (!config.mock && !googleSignedIn()) console.log(`Sign in to Google: ${config.publicUrl}/auth/google`)
  if (!config.mock && telegramConfigured()) {
    telegramStart()
    console.log(`Telegram sign-in (first run only): ${config.publicUrl}/auth/telegram`)
  }
})
