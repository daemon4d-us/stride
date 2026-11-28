import { waitForEvenAppBridge, OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { api, type EmailItem, type Status } from './api'
import { Display, type View } from './display'
import { Recorder, meter } from './recorder'

const bridge = await waitForEvenAppBridge()
const display = new Display(bridge)

// --- State

// What a recording is for: answering the email on screen, or a Telegram message ("Message Dima: …").
type Voice = { kind: 'reply' } | { kind: 'command' }

type Screen =
  | { name: 'loading' }
  | { name: 'signin'; url: string }
  | { name: 'list' }
  | { name: 'listening'; voice: Voice }
  | { name: 'working'; header: string; label: string }
  | { name: 'draft'; text: string }
  | { name: 'message'; chatId: number; to: string; text: string }
  | { name: 'sent'; channel: 'Mail' | 'Telegram'; to: string; at: string }
  // retry: tap records again (speech wasn't understood); otherwise tap goes back to the list.
  | { name: 'error'; text: string; retry?: Voice }

let screen: Screen = { name: 'loading' }
let status: Status | undefined
let emails: EmailItem[] = []
let index = 0
let recorder: Recorder | null = null
let sentTimer: number | undefined

function clock() {
  return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: false })
}

function firstName(name: string) {
  return name.split(/\s+/)[0] || name
}

function voiceHeader(voice: Voice) {
  return voice.kind === 'reply' ? `Reply to ${firstName(emails[index].from)}` : 'Telegram'
}

function view(): View {
  const email = emails[index]
  switch (screen.name) {
    case 'loading':
      return { header: 'Stride', main: 'Loading…' }
    case 'signin':
      return { header: 'Stride · sign in to Google', main: `Open on your phone or laptop:\n${screen.url}`, hint: 'tap: done' }
    case 'list':
      if (!email) return { header: `${clock()} · Mail`, main: 'No important emails', hint: 'tap: refresh · hold: message' }
      return {
        header: `${clock()} · Mail · ${index + 1} of ${emails.length}`,
        main: `${email.from}: ${email.summary}`,
        hint: 'tap: reply · swipe: next · hold: message',
      }
    case 'listening':
      return {
        header: voiceHeader(screen.voice),
        main: 'Listening…',
        sub: meter(recorder?.levels ?? []),
        subBright: true,
        hint: 'speak now · double tap: cancel',
      }
    case 'working':
      return { header: screen.header, main: screen.label }
    case 'draft':
      return {
        header: `Reply to ${firstName(email.from)}`,
        main: screen.text,
        boxed: true,
        hint: 'tap: send · double tap: redo',
      }
    case 'message':
      return { header: `Telegram → ${firstName(screen.to)}`, main: screen.text, hint: 'tap: send · double tap: redo' }
    case 'sent':
      return { header: screen.channel, main: 'Sent', sub: `to ${firstName(screen.to)} · ${screen.at}` }
    case 'error':
      return { header: 'Error', main: screen.text, hint: screen.retry ? 'tap: retry · double tap: cancel' : 'tap: continue' }
  }
}

function go(next: Screen) {
  window.clearTimeout(sentTimer)
  screen = next
  display.show(view())
}

function fail(err: unknown) {
  console.error(err)
  go({ name: 'error', text: err instanceof Error ? err.message : String(err) })
}

function showSent(channel: 'Mail' | 'Telegram', to: string) {
  go({ name: 'sent', channel, to, at: clock() })
  // The confirmation closes on its own after 2 seconds.
  sentTimer = window.setTimeout(() => go({ name: 'list' }), 2000)
}

async function load() {
  go({ name: 'loading' })
  try {
    status = await api.status()
    if (!status.signedIn) {
      go({ name: 'signin', url: status.signInUrl })
      return
    }
    emails = await api.emails()
    index = 0
    go({ name: 'list' })
  } catch (err) {
    fail(err)
  }
}

// --- Voice

function startListening(voice: Voice) {
  recorder = new Recorder()
  bridge.audioControl(true)
  go({ name: 'listening', voice })
}

function stopListening() {
  bridge.audioControl(false)
  const done = recorder
  recorder = null
  return done
}

const NOT_HEARD = "Didn't catch that.\nTap to retry."

async function finishListening(voice: Voice) {
  const done = stopListening()
  if (!done) return
  const header = voiceHeader(voice)
  try {
    go({ name: 'working', header, label: 'Transcribing…' })
    const heard = await api.stt(done.pcm(), voice.kind)
    if (!heard) {
      go({ name: 'error', text: NOT_HEARD, retry: voice })
      return
    }
    if (voice.kind === 'reply') {
      go({ name: 'working', header, label: 'Writing reply…' })
      go({ name: 'draft', text: await api.draft(emails[index].id, heard) })
      return
    }
    go({ name: 'working', header, label: `"${heard}"` })
    const command = await api.command(heard)
    if (command.chatId === null || !command.message) {
      // Never guess a recipient: ask again instead.
      const who = command.name ? `Not sure who "${command.name}" is.` : "Didn't catch who to message."
      go({ name: 'error', text: `${who}\nTap to retry.`, retry: voice })
      return
    }
    go({ name: 'message', chatId: command.chatId, to: command.name, text: command.message })
  } catch (err) {
    fail(err)
  }
}

function onAudio(pcm: Uint8Array) {
  if (screen.name !== 'listening' || !recorder) return
  const event = recorder.push(pcm)
  if (event === 'finished') {
    finishListening(screen.voice)
  } else if (event === 'no-speech') {
    stopListening()
    go({ name: 'error', text: NOT_HEARD, retry: screen.voice })
  } else if (recorder.levels.length % 3 === 0) {
    // Refresh the level meter about three times a second; display writes are slow over Bluetooth.
    display.show(view())
  }
}

async function sendDraft(text: string) {
  const email = emails[index]
  go({ name: 'working', header: `Reply to ${firstName(email.from)}`, label: 'Sending…' })
  try {
    await api.send(email.id, text)
    showSent('Mail', email.from)
  } catch (err) {
    fail(err)
  }
}

async function sendMessage(chatId: number, to: string, text: string) {
  go({ name: 'working', header: `Telegram → ${firstName(to)}`, label: 'Sending…' })
  try {
    await api.telegramSend(chatId, text)
    showSent('Telegram', to)
  } catch (err) {
    fail(err)
  }
}

// --- Input

function onTap() {
  switch (screen.name) {
    case 'signin':
      load()
      break
    case 'list':
      if (emails.length) startListening({ kind: 'reply' })
      else load()
      break
    case 'listening':
      // Recording normally ends on its own after a pause; a tap ends it right away.
      finishListening(screen.voice)
      break
    case 'draft':
      sendDraft(screen.text)
      break
    case 'message':
      sendMessage(screen.chatId, screen.to, screen.text)
      break
    case 'sent':
      go({ name: 'list' })
      break
    case 'error':
      if (screen.retry) startListening(screen.retry)
      else go({ name: 'list' })
      break
  }
}

function onDoubleTap() {
  switch (screen.name) {
    case 'listening':
      stopListening()
      go({ name: 'list' })
      break
    case 'draft':
      // Redo: dictate again.
      startListening({ kind: 'reply' })
      break
    case 'message':
      startListening({ kind: 'command' })
      break
    case 'error':
    case 'sent':
      go({ name: 'list' })
      break
    case 'working':
      break
    default:
      // Top level: double tap exits the app.
      bridge.shutDownPageContainer(1)
  }
}

// Hold on the mail screen: dictate a Telegram message, e.g. "Message Dima: I'm on my way".
function onHold() {
  if (screen.name !== 'list') return
  if (status && !status.telegram) {
    go({ name: 'error', text: `Sign in to Telegram first:\n${status.telegramSignInUrl}` })
    // The sign-in may be finished by the time they come back.
    api.status().then(s => (status = s), () => {})
    return
  }
  startListening({ kind: 'command' })
}

function onSwipe(step: 1 | -1) {
  if (screen.name !== 'list' || emails.length === 0) return
  const next = Math.min(emails.length - 1, Math.max(0, index + step))
  if (next === index) return
  index = next
  display.show(view())
}

// CLICK_EVENT is 0 and protobuf omits zero values, so a tap arrives with eventType undefined.
// Resolve the default only inside an envelope that exists, or audio frames would read as taps.
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

await display.start(view())

const unsubscribe = bridge.onEvenHubEvent(event => {
  const pcm = event.audioEvent?.audioPcm
  if (pcm) {
    onAudio(pcm)
    return
  }

  const type = eventTypeOf(event.sysEvent) ?? eventTypeOf(event.textEvent)
  switch (type) {
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      onDoubleTap()
      break
    case OsEventTypeList.CLICK_EVENT:
      onTap()
      break
    case OsEventTypeList.LONG_PRESS_EVENT:
      onHold()
      break
    case OsEventTypeList.SCROLL_BOTTOM_EVENT:
      onSwipe(1)
      break
    case OsEventTypeList.SCROLL_TOP_EVENT:
      onSwipe(-1)
      break
    case OsEventTypeList.SYSTEM_EXIT_EVENT:
    case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      bridge.audioControl(false)
      unsubscribe()
      break
  }
})

load()
