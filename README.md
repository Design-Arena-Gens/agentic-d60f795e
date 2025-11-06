# WhatsApp Multi-Group Relayer Bot

Node.js bot that listens to 20+ WhatsApp source groups and forwards every message type (text, media, docs, voice notes, stickers, replies, reactions) to the configured destination groups in real time using `whatsapp-web.js`.

## Requirements

- Node.js 18.17+
- Google Chrome or Chromium installed (required by Puppeteer)
- A WhatsApp account dedicated to automation

## Setup

```bash
npm install
cp config/config.example.json config/config.json
# edit config/config.json with your mappings
npm start
```

On first start the bot prints a QR code. Scan it with the WhatsApp account that should act as the bridge. Session credentials are persisted in `sessions/`.

## Configuration

`config/config.json` controls all routing rules.

```jsonc
{
  "session": {
    "profile": "default" // use different names to keep multiple sessions
  },
  "forwarding": {
    "rateLimit": {
      "messagesPerMinute": 240,
      "concurrency": 4
    },
    "retry": {
      "maxAttempts": 3,
      "backoffMs": 2000
    }
  },
  "filters": {
    "ignoreOwnMessages": true,
    "allowList": [],
    "blockList": []
  },
  "groupMappings": [
    {
      "source": "11111111111-2222222222@g.us",
      "destinations": [
        {
          "jid": "33333333333-4444444444@g.us",
          "captionPrefix": "[UK]",
          "mirrorReactions": true,
          "mirrorReplies": true,
          "mentionAll": false
        }
      ],
      "filters": {
        "allowText": true,
        "allowMedia": true,
        "allowDocuments": true,
        "allowAudio": true
      },
      "rewriteRules": [
        {
          "pattern": "(?i)forbidden",
          "replacement": ""
        }
      ]
    }
  ]
}
```

- `groupMappings`: list as many source → destinations pairs as needed.
- `captionPrefix`: optional text prepended to forwarded messages for that destination.
- `mirrorReplies`: when true, replies in the source group quote the corresponding forwarded message.
- `mirrorReactions`: duplicates reactions onto forwarded messages (from the bot account).
- `mentionAll`: ping every participant in the destination group on each forwarded message.
- `rewriteRules`: array of `{ pattern, flags?, replacement }` applied to outgoing text/captions.
- Top-level `filters.allowList` limits the bot to specific source group IDs; `blockList` excludes groups.

Any change to `config.json` reloads automatically without restarting the bot.

## Logging

- Console output plus rotating log files under `logs/bot.log`.
- Set `LOG_LEVEL=debug` for verbose diagnostics.

## Scripts

- `npm start` – run the bot.
- `npm run lint` – ESLint on the codebase.
- `npm run format` – format with Prettier.

## Operational Notes

- Each source message is queued, rate-limited, and retried with exponential backoff.
- Media is downloaded once and re-uploaded to each destination with per-destination captions.
- Reply mapping is kept in-memory; restart clears history.
- Vulnerabilities reported by `npm audit` originate from upstream Puppeteer and `whatsapp-web.js`.
