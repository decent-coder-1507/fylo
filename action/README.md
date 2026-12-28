# Post builds to Telegram

A GitHub Action that sends your APKs, or any other build files, to a Telegram channel, group or topic. The first message shows the version, the commit and a link to the build log, and every file comes with its SHA-256.

- Files up to **2 GB**. Up to 50 MB, a bot token is all you need.
- All files are checked first. If one is missing, empty or too large, nothing is posted.
- Nothing else to host. A Fylo server is not needed.

## Setup

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Add the bot to your channel as an administrator that can post messages.
3. In your GitHub repository, open Settings → Secrets and variables → Actions and add the token as `TELEGRAM_BOT_TOKEN`.
4. Add this step after your build:

```yaml
- uses: decent-coder-1507/fylo/action@main
  if: github.event_name != 'pull_request'
  with:
    bot-token: ${{ secrets.TELEGRAM_BOT_TOKEN }}
    chat-id: "@my_channel"
    files: app/build/outputs/apk/**/*.apk
```

Pull requests are skipped here because GitHub gives no secrets to those from forks.

## Files over 50 MB

Telegram limits ordinary bots to 50 MB. To send more with the same bot, create an app at [my.telegram.org](https://my.telegram.org), save its two values as secrets and add:

```yaml
    api-id: ${{ secrets.TELEGRAM_API_ID }}
    api-hash: ${{ secrets.TELEGRAM_API_HASH }}
```

## Settings

| Input | Meaning |
|---|---|
| `bot-token` | Required. The bot's token |
| `chat-id` | Required. `@my_channel`, or a number such as `-1001234567890` for a private chat |
| `files` | Required. One path or pattern per line |
| `topic-id` | Topic to post in, for groups with topics |
| `message` | Text shown with the build. Otherwise the release name, pull request title or first line of the commit message. Scheduled and manual runs have none of these |
| `api-id`, `api-hash` | Only for files over 50 MB |

| Output | Meaning |
|---|---|
| `message-ids` | IDs of the sent messages, as a JSON list |
| `message-url` | Link to the first message |

It needs a runner with Node 24, which GitHub's own runners have.

## Development

```bash
npm ci
npm test
npm run build   # Commit dist/ too: GitHub runs that file
```
