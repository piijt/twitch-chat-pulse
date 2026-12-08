# chat pulse

Live analytics for Twitch chats, in the browser. Add a few streamers and watch:

- the stream next to its numbers: median retention, messages, chatters, messages per minute, the emote the room is spamming
- a 10-minute timeline with spikes flagged and tagged with the emote that caused them
- commands people type in chat (`!discord`, `!uptime`…)
- top chatters and the emotes the room is spamming right now, next to the live chat
- click any chatter for their message count, retention and every message with its time

It reads chat anonymously over Twitch's IRC WebSocket. No login, no backend, nothing stored.

## Run

Static files, any web server:

```sh
python3 -m http.server
```

`?c=<channel>` opens a channel directly, `?sample` runs a simulated chat.

## Test

```sh
node test/run.mjs
```
