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
    channel: (p.params[0] ?? "").replace(/^#/, ""),
    t: Number(p.tags["tmi-sent-ts"]) || now,
    user,
    name: p.tags["display-name"] || user,
    color: p.tags.color || null,
    text,
    emotes: parseEmotes(p.tags.emotes, text),
    first: p.tags["first-msg"] === "1",
  };
}

export function connect({ onMessage, onState }) {
  const channels = new Set();
  const timers = new Map();
  let ws;
  let closed = false;
  let retry = 0;

  const send = (line) => ws?.readyState === 1 && ws.send(line);
  const watchJoin = (ch) => {
    clearTimeout(timers.get(ch));
    timers.set(ch, setTimeout(() => onState(ch, "nochannel"), 6000));
  };
  const joinAll = () => {
    for (const ch of channels) {
      onState(ch, "connecting");
      send(`JOIN #${ch}`);
      watchJoin(ch);
    }
  };

  const open = () => {
    ws = new WebSocket(URL);
    ws.onopen = () => {
      retry = 0;
      ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      ws.send("PASS SCHMOOPIIE");
      ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 89999)}`);
      joinAll();
    };
    ws.onmessage = (e) => {
      for (const line of e.data.split("\r\n")) {
        if (!line) continue;
        const p = parseLine(line);
        const ch = (p.params[0] ?? "").replace(/^#/, "");
        if (p.command === "PING") ws.send(`PONG :${p.trailing ?? "tmi.twitch.tv"}`);
        else if (p.command === "ROOMSTATE" && channels.has(ch)) { clearTimeout(timers.get(ch)); onState(ch, "live"); }
        else if (p.command === "RECONNECT") ws.close();
        else if (p.command === "NOTICE" && channels.has(ch) && /suspended|banned|does not exist/i.test(p.tags["msg-id"] + (p.trailing ?? ""))) {
          clearTimeout(timers.get(ch)); onState(ch, "nochannel");
        } else {
          const m = toMessage(p);
          if (m && channels.has(m.channel)) onMessage(m);
        }
      }
    };
    ws.onclose = () => {
      if (closed) return;
      for (const ch of channels) onState(ch, "reconnecting");
      setTimeout(open, Math.min(30000, 1000 * 2 ** retry++));
    };
  };
  open();

  return {
    join(ch) {
      if (channels.has(ch)) return;
      channels.add(ch);
      onState(ch, "connecting");
      if (send(`JOIN #${ch}`) !== false) watchJoin(ch);
    },
    part(ch) {
      channels.delete(ch);
      clearTimeout(timers.get(ch));
      send(`PART #${ch}`);
    },
    close() {
      closed = true;
      for (const t of timers.values()) clearTimeout(t);
      ws?.close();
    },
  };
}
