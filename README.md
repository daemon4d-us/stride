# Stride

**Email, calendar and Telegram in one app for Even Realities G2 glasses, built for when you are walking.**

Stride shows one line at a time, and you answer by speaking. You never take out your phone.

## What it does

- **Mail:** shows your latest important Gmail messages, each cut down by Claude to one line such as "Anna Keller: needs your OK on the contract draft by Friday". Swipe to move between them.
- **Voice reply:** tap an email and say what you want to answer. Claude writes the reply, the glasses show it, and a tap sends it from your Gmail account in the same thread.
- **Telegram:** hold, then say "Message Dima: I'm on my way". Claude finds Dima among your contacts and recent chats, the glasses show the recipient and the text, and a tap sends it from your own Telegram account (not a bot).
- **Next meeting:** swipe up from the first email to see when your next meeting starts, who it is with and where. It also appears on its own 30 minutes before the start.

Nothing is sent without a confirming tap. If Stride is not sure who you mean, it asks you to say it again instead of guessing.

## Gestures

| Screen | Tap | Double tap | Swipe | Hold |
|---|---|---|---|---|
| Mail | Dictate a reply | Exit | Next or previous email; up from the first email opens the next meeting | Dictate a Telegram message |
| Listening | Finish now | Cancel | | |
| Reply or message draft | Send | Dictate again | | |
| Next meeting | Back to mail | Exit | Down: back to mail | |

Recording also ends on its own after about 1.5 seconds of silence.

## How it works

The glasses run a small web app that draws text and listens for gestures and microphone audio. The glasses' WebView cannot sign in to Google or call outside services on its own, so everything else goes through the Stride server:

```
G2 glasses (web app)  ──/api──▶  Stride server ──▶ Gmail, Google Calendar
                                               ──▶ Deepgram (speech to text)
                                               ──▶ Claude (summaries, drafts, recipient matching)
                                               ──▶ Telegram (TDLib, your own account)
```

The server is single-user: it holds one Google sign-in and one Telegram session, stored in `server/.data/`.

## Stack

- **Glasses app:** TypeScript, Vite, `@evenrealities/even_hub_sdk`
- **Server:** Node.js 22, Express, run with `tsx`
- **Claude:** `@anthropic-ai/sdk`, model `claude-opus-5-5`
- **Speech to text:** Deepgram `nova-3` (multilingual), from the glasses' 16 kHz PCM
- **Mail and calendar:** Gmail API and Google Calendar API through `googleapis`
- **Telegram:** TDLib through `tdl` and `prebuilt-tdlib`

## How to run

You need Node.js 22 or newer.

```sh
npm install
npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator
```

### Try it without any keys

Mock mode uses canned emails, a canned transcript and a canned meeting. Nothing is sent anywhere.

```sh
npm run server:mock   # terminal 1: server on http://localhost:8787
npm run dev           # terminal 2: glasses app on http://localhost:5173
npm run simulate      # terminal 3: the EvenHub simulator
```

### Run it with real accounts

1. Copy `.env.example` to `.env` and fill it in. The file says where each key comes from:
   - **Google:** an OAuth client ID (Web application) with the redirect URI `http://localhost:8787/auth/google/callback`, and the Gmail API and Google Calendar API enabled for the project.
   - **Anthropic:** an API key.
   - **Deepgram:** an API key.
   - **Telegram:** an `api_id` and `api_hash` from `https://my.telegram.org`.
2. Start the server with `npm run server`, then `npm run dev` and `npm run simulate` as above.
3. Sign in once, in a normal browser:
   - Google: `http://localhost:8787/auth/google`
   - Telegram: `http://localhost:8787/auth/telegram` (phone number, login code, and your two-step password if you have one)

Stride asks Google for permission to read mail, send mail and read the calendar. Email text, your spoken instructions and the names of your Telegram contacts are sent to Claude; audio is sent to Deepgram.

### Real glasses

Stride has been developed and tested in the EvenHub simulator, and has not yet been run on physical glasses. To try it there, host the server at a public address, set `PUBLIC_URL` in `.env`, build the app with `VITE_API_URL` set to that address, add the server's host to the network permission in `app.json`, and run `npm run pack`.

## Built before November 23

Nothing. The repository was created on November 23 with an empty README, and all code was written during the hackathon. The git history shows this.

## Team

- Dmitrii: code
- Anastasia: design (Figma mockups)
