const URL = "wss://irc-ws.chat.twitch.tv:443";

const unescapeTag = (v) =>
  v.replace(/\\(.)/g, (_, c) => ({ s: " ", ":": ";", "\\": "\\", r: "\r", n: "\n" })[c] ?? c);

export function parseLine(line) {
  let rest = line;
  const tags = {};
  if (rest.startsWith("@")) {
    const sp = rest.indexOf(" ");
    for (const kv of rest.slice(1, sp).split(";")) {
      const eq = kv.indexOf("=");
      tags[eq < 0 ? kv : kv.slice(0, eq)] = eq < 0 ? "" : unescapeTag(kv.slice(eq + 1));
    }
    rest = rest.slice(sp + 1);
  }
  let prefix = "";
  if (rest.startsWith(":")) {
    const sp = rest.indexOf(" ");
    prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  let trailing = null;
  const ti = rest.indexOf(" :");
  if (ti >= 0) {
    trailing = rest.slice(ti + 2);
    rest = rest.slice(0, ti);
  }
  const [command, ...params] = rest.split(" ").filter(Boolean);
  return { tags, prefix, command, params, trailing };
}

// Twitch emote ranges index code points, not UTF-16 units
export function parseEmotes(tag, text) {
  if (!tag) return [];
  const chars = Array.from(text);
  const out = [];
  for (const part of tag.split("/")) {
    const [id, ranges] = part.split(":");
    if (!ranges) continue;
    for (const r of ranges.split(",")) {
      const [a, b] = r.split("-").map(Number);
      out.push({ id, name: chars.slice(a, b + 1).join("") });
    }
  }
  return out;
}

export function toMessage(p, now = Date.now()) {
  if (p.command !== "PRIVMSG") return null;
  const user = p.tags.login || p.prefix.split("!")[0];
  const text = p.trailing ?? "";
  return {
    t: Number(p.tags["tmi-sent-ts"]) || now,
    user,
    name: p.tags["display-name"] || user,
    color: p.tags.color || null,
    text,
    emotes: parseEmotes(p.tags.emotes, text),
    first: p.tags["first-msg"] === "1",
  };
}

export function connect(channel, { onMessage, onState }) {
  channel = channel.toLowerCase().replace(/^#/, "");
  let ws;
  let closed = false;
  let retry = 0;
  let joinTimer;

  const open = () => {
    onState("connecting");
    ws = new WebSocket(URL);
    ws.onopen = () => {
      retry = 0;
      ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      ws.send("PASS SCHMOOPIIE");
      ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 89999)}`);
      ws.send(`JOIN #${channel}`);
      joinTimer = setTimeout(() => onState("nochannel"), 6000);
    };
    ws.onmessage = (e) => {
      for (const line of e.data.split("\r\n")) {
        if (!line) continue;
        const p = parseLine(line);
        if (p.command === "PING") ws.send(`PONG :${p.trailing ?? "tmi.twitch.tv"}`);
        else if (p.command === "ROOMSTATE") { clearTimeout(joinTimer); onState("live"); }
        else if (p.command === "RECONNECT") ws.close();
        else if (p.command === "NOTICE" && /suspended|banned|does not exist/i.test(p.tags["msg-id"] + (p.trailing ?? ""))) {
          clearTimeout(joinTimer); onState("nochannel");
        } else {
          const m = toMessage(p);
          if (m) onMessage(m);
        }
      }
    };
    ws.onclose = () => {
      clearTimeout(joinTimer);
      if (closed) return;
      onState("reconnecting");
      setTimeout(open, Math.min(30000, 1000 * 2 ** retry++));
    };
  };
  open();
  return {
    close() {
      closed = true;
      clearTimeout(joinTimer);
      ws?.close();
    },
  };
}
