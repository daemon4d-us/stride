import { waitForEvenAppBridge, OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { api, type EmailItem } from './api'
import { Display, type View } from './display'
import { Recorder, meter } from './recorder'

const bridge = await waitForEvenAppBridge()
const display = new Display(bridge)

// --- State

type Screen =
  | { name: 'loading' }
  | { name: 'signin'; url: string }
  | { name: 'list' }
  | { name: 'listening' }
  | { name: 'working'; label: string }
  | { name: 'draft'; text: string }
  | { name: 'sent'; at: string }
  // retry: tap records again (speech wasn't understood); otherwise tap goes back to the list.
  | { name: 'error'; text: string; retry: boolean }

let screen: Screen = { name: 'loading' }
let emails: EmailItem[] = []
let index = 0
let recorder: Recorder | null = null
let sentTimer: number | undefined

function clock() {
  return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: false })
}

function firstName(email: EmailItem) {
  return email.from.split(/\s+/)[0] || email.from
}

function view(): View {
  const email = emails[index]
  switch (screen.name) {
    case 'loading':
      return { header: 'Stride', main: 'Loading…' }
    case 'signin':
      return { header: 'Stride · sign in to Google', main: `Open on your phone or laptop:\n${screen.url}`, hint: 'tap: done' }
    case 'list':
      if (!email) return { header: `${clock()} · Mail`, main: 'No important emails', hint: 'tap: refresh' }
      return {
        header: `${clock()} · Mail · ${index + 1} of ${emails.length}`,
        main: `${email.from}: ${email.summary}`,
        hint: 'tap: reply · swipe: next',
      }
    case 'listening':
      return {
        header: `Reply to ${firstName(email)}`,
        main: 'Listening…',
        sub: meter(recorder?.levels ?? []),
        subBright: true,
        hint: 'speak now · double tap: cancel',
      }
    case 'working':
      return { header: `Reply to ${firstName(email)}`, main: screen.label }
    case 'draft':
      return {
        header: `Reply to ${firstName(email)}`,
        main: screen.text,
        boxed: true,
        hint: 'tap: send · double tap: redo',
      }
    case 'sent':
      return { header: 'Mail', main: 'Sent', sub: `to ${firstName(email)} · ${screen.at}` }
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
  go({ name: 'error', text: err instanceof Error ? err.message : String(err), retry: false })
}

async function load() {
  go({ name: 'loading' })
  try {
    const status = await api.status()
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

// --- Voice reply

function startListening() {
  recorder = new Recorder()
  bridge.audioControl(true)
  go({ name: 'listening' })
}

function stopListening() {
  bridge.audioControl(false)
  const done = recorder
  recorder = null
  return done
}

const NOT_HEARD = "Didn't catch that.\nTap to retry."

async function finishListening() {
  const done = stopListening()
  if (!done) return
  const email = emails[index]
  try {
    go({ name: 'working', label: 'Transcribing…' })
    const heard = await api.stt(done.pcm())
    if (!heard) {
      go({ name: 'error', text: NOT_HEARD, retry: true })
      return
    }
    go({ name: 'working', label: 'Writing reply…' })
    go({ name: 'draft', text: await api.draft(email.id, heard) })
  } catch (err) {
    fail(err)
  }
}

function onAudio(pcm: Uint8Array) {
  if (screen.name !== 'listening' || !recorder) return
  const event = recorder.push(pcm)
  if (event === 'finished') {
    finishListening()
  } else if (event === 'no-speech') {
    stopListening()
    go({ name: 'error', text: NOT_HEARD, retry: true })
  } else if (recorder.levels.length % 3 === 0) {
    // Refresh the level meter about three times a second; display writes are slow over Bluetooth.
    display.show(view())
  }
}

async function sendDraft(text: string) {
  go({ name: 'working', label: 'Sending…' })
  try {
    await api.send(emails[index].id, text)
    go({ name: 'sent', at: clock() })
    // The confirmation closes on its own after 2 seconds.
    sentTimer = window.setTimeout(() => go({ name: 'list' }), 2000)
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
      if (emails.length) startListening()
      else load()
      break
    case 'listening':
      // Recording normally ends on its own after a pause; a tap ends it right away.
      finishListening()
      break
    case 'draft':
      sendDraft(screen.text)
      break
    case 'sent':
      go({ name: 'list' })
      break
    case 'error':
      if (screen.retry) startListening()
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
      // Redo: dictate the reply again.
      startListening()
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
