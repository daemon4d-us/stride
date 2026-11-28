import path from 'node:path'
import tdl from 'tdl'
import { getTdjson } from 'prebuilt-tdlib'
import { config } from './config.ts'

// Telegram through TDLib: messages are sent from the user's own account, not a bot,
// so they can reach anyone the user can write to.

export type TelegramAuthStep = 'unconfigured' | 'starting' | 'phone' | 'code' | 'password' | 'ready' | 'failed'

export interface TelegramChat {
  chatId: number
  name: string
}

let client: tdl.Client | undefined
let step: TelegramAuthStep = 'unconfigured'
let authError = ''
// The sign-in page hands the value for the current step to TDLib through this.
let submitValue: ((value: string) => void) | undefined

export function telegramConfigured() {
  return Boolean(config.telegramApiId && config.telegramApiHash)
}

export function telegramAuth() {
  return { step, error: authError }
}

export function telegramSubmit(value: string) {
  const submit = submitValue
  submitValue = undefined
  submit?.(value)
}

function ask(next: TelegramAuthStep, retry: boolean | undefined, message: string) {
  step = next
  authError = retry ? message : ''
  return new Promise<string>(resolve => {
    submitValue = resolve
  })
}

export function telegramStart() {
  if (!telegramConfigured() || client) return
  tdl.configure({ tdjson: getTdjson(), verbosityLevel: 1 })
  client = tdl.createClient({
    apiId: config.telegramApiId,
    apiHash: config.telegramApiHash,
    databaseDirectory: path.join(config.dataDir, 'tdlib', 'db'),
    filesDirectory: path.join(config.dataDir, 'tdlib', 'files'),
  })
  client.on('error', err => console.error('Telegram:', err))
  step = 'starting'
  // With a saved session this resolves without asking for anything.
  client
    .login({
      getPhoneNumber: retry => ask('phone', retry, 'That phone number was not accepted.'),
      getAuthCode: retry => ask('code', retry, 'That code was not accepted.'),
      getPassword: (_hint, retry) => ask('password', retry, 'That password was not accepted.'),
    })
    .then(() => {
      step = 'ready'
      authError = ''
    })
    .catch(err => {
      console.error('Telegram sign-in failed:', err)
      step = 'failed'
      authError = err instanceof Error ? err.message : String(err)
    })
}

function ready() {
  if (!client || step !== 'ready') throw new Error('Telegram is not signed in')
  return client
}

let cachedChats: { at: number; chats: TelegramChat[] } | undefined

/** People the user can message: saved contacts plus recent private chats. */
export async function telegramPeople(): Promise<TelegramChat[]> {
  if (cachedChats && Date.now() - cachedChats.at < 5 * 60_000) return cachedChats.chats
  const td = ready()
  const people = new Map<number, string>()

  const contacts = await td.invoke({ _: 'getContacts' })
  await Promise.all(
    contacts.user_ids.map(async userId => {
      const user = await td.invoke({ _: 'getUser', user_id: userId })
      people.set(userId, `${user.first_name} ${user.last_name}`.trim())
    }),
  )

  // Recent private chats cover people who are not saved as contacts. A private chat's id is the user's id.
  const recent = await td.invoke({ _: 'getChats', chat_list: { _: 'chatListMain' }, limit: 50 })
  await Promise.all(
    recent.chat_ids.map(async chatId => {
      const chat = await td.invoke({ _: 'getChat', chat_id: chatId })
      if (chat.type._ === 'chatTypePrivate' && !people.has(chatId)) people.set(chatId, chat.title)
    }),
  )

  // The chat with yourself is Saved Messages.
  const me = await td.invoke({ _: 'getMe' })
  people.set(me.id, 'Saved Messages (myself, me, note to self)')

  const chats = [...people].map(([chatId, name]) => ({ chatId, name })).filter(c => c.name)
  cachedChats = { at: Date.now(), chats }
  return chats
}

export async function telegramSend(chatId: number, text: string) {
  const td = ready()
  // Opens the private chat if this is the first message to that person.
  await td.invoke({ _: 'createPrivateChat', user_id: chatId, force: false })

  // sendMessage returns before delivery; the outcome arrives as an update.
  const delivered = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      td.off('update', onUpdate)
      reject(new Error('Telegram did not confirm the message in time'))
    }, 15_000)
    let pendingId: number | undefined
    function onUpdate(update: { _: string; old_message_id?: number; error?: { message: string } }) {
      if (pendingId === undefined || update.old_message_id !== pendingId) return
      if (update._ !== 'updateMessageSendSucceeded' && update._ !== 'updateMessageSendFailed') return
      clearTimeout(timer)
      td.off('update', onUpdate)
      if (update._ === 'updateMessageSendSucceeded') resolve()
      else reject(new Error(update.error?.message ?? 'Telegram could not send the message'))
    }
    td.on('update', onUpdate)
    td.invoke({
      _: 'sendMessage',
      chat_id: chatId,
      input_message_content: { _: 'inputMessageText', text: { _: 'formattedText', text } },
    }).then(
      message => {
        pendingId = message.id
      },
      err => {
        clearTimeout(timer)
        td.off('update', onUpdate)
        reject(err)
      },
    )
  })
  await delivered
}
