# chat pulse

Live analytics for any Twitch chat, in the browser. Type a channel and watch:

- messages per minute and a 10-minute timeline, with spikes flagged and tagged with the emote that caused them
- chatters seen, active in the last 5 minutes, new in the last minute, first-time chatters
- median stay: how long people keep talking
- top chatters and the emotes the room is spamming right now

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
