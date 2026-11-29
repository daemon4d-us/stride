import type { Email } from './google.ts'

// Canned data for MOCK=1, so the glasses UI can be built and recorded without any keys.
function email(id: string, fromName: string, address: string, subject: string, body: string): Email {
  return {
    id,
    threadId: id,
    from: `${fromName} <${address}>`,
    fromName,
    replyTo: address,
    subject,
    date: new Date().toUTCString(),
    messageId: `<${id}@example.com>`,
    references: '',
    body,
  }
}

export const mockEmails: Email[] = [
  email('m1', 'Anna Keller', 'anna@example.com', 'Contract draft', 'Can you confirm the contract draft by Friday?'),
  email('m2', 'Marco Rossi', 'marco@example.com', 'Lunch tomorrow', 'Are we still on for lunch at 1pm tomorrow?'),
  email('m3', 'Flight Desk', 'no-reply@example.com', 'Your flight', 'Your flight to Berlin now departs at 18:40.'),
]

export const mockSummaries: Record<string, string> = {
  m1: 'needs your OK on the contract draft by Friday',
  m2: 'asks if lunch tomorrow at 1pm still works',
  m3: 'your Berlin flight now departs at 18:40',
}

export const mockTranscript = "Tell her I'll confirm by Thursday evening"

export const mockDraft = "Hi Anna, I'll confirm the draft by Thursday evening."

export const mockPeople = [
  { chatId: 101, name: 'Dima Petrov' },
  { chatId: 102, name: 'Nastya' },
]

export const mockCommandTranscript = "Message Dima: I'm on my way"

export const mockCommand = { chatId: 101, spokenName: 'Dima', candidates: [], message: "I'm on my way" }

export function mockMeeting() {
  return {
    id: 'e1',
    title: 'Design review',
    start: new Date(Date.now() + 25 * 60_000).toISOString(),
    attendees: ['Alex', 'Mia'],
    place: 'Zoom',
  }
}
