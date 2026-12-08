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

export function parseBadges(tag) {
  const out = {};
  for (const b of (tag ?? "").split(",")) {
    const [k, v] = b.split("/");
    if (k) out[k] = v ?? "";
  }
  return out;
}

const chanOf = (p) => (p.params[0] ?? "").replace(/^#/, "");

export function toMessage(p, now = Date.now()) {
  if (p.command !== "PRIVMSG") return null;
  const user = p.tags.login || p.prefix.split("!")[0];
  const text = p.trailing ?? "";
  const badges = parseBadges(p.tags.badges);
  return {
    id: p.tags.id || null,
    channel: chanOf(p),
    t: Number(p.tags["tmi-sent-ts"]) || now,
    user,
    name: p.tags["display-name"] || user,
    color: p.tags.color || null,
    text,
    emotes: parseEmotes(p.tags.emotes, text),
    first: p.tags["first-msg"] === "1",
    badges: Object.keys(badges),
    sub: "subscriber" in badges || "founder" in badges,
    mod: "moderator" in badges || "broadcaster" in badges,
    vip: "vip" in badges,
    bits: Number(p.tags.bits) || 0,
  };
}

const NOTICE_TYPES = {
  sub: "sub", resub: "resub", subgift: "gift", submysterygift: "giftbomb", anonsubgift: "gift", anonsubmysterygift: "giftbomb",
  giftpaidupgrade: "upgrade", primepaidupgrade: "upgrade", raid: "raid", announcement: "announcement",
};

export function toEvent(p, now = Date.now()) {
  const t = Number(p.tags["tmi-sent-ts"]) || now;
  const channel = chanOf(p);
  if (p.command === "USERNOTICE") {
    const kind = NOTICE_TYPES[p.tags["msg-id"]];
    if (!kind) return null;
    const user = p.tags.login || "";
    return {
      channel, t, type: kind, user, name: p.tags["display-name"] || user,
      text: p.tags["system-msg"] || "", message: p.trailing ?? "",
      months: Number(p.tags["msg-param-cumulative-months"]) || 0,
      count: Number(p.tags["msg-param-mass-gift-count"]) || (kind === "gift" ? 1 : 0),
      viewers: Number(p.tags["msg-param-viewerCount"]) || 0,
      recipient: p.tags["msg-param-recipient-display-name"] || "",
      tier: (p.tags["msg-param-sub-plan"] || "").replace("000", "") || null,
    };
  }
  if (p.command === "CLEARCHAT") {
    if (!p.trailing) return { channel, t, type: "clear" };
    const secs = Number(p.tags["ban-duration"]) || 0;
    return { channel, t, type: secs ? "timeout" : "ban", user: p.trailing, name: p.trailing, seconds: secs };
  }
  if (p.command === "CLEARMSG") {
    return { channel, t, type: "deleted", user: p.tags.login || "", name: p.tags.login || "", targetId: p.tags["target-msg-id"] || null, text: p.trailing ?? "" };
  }
  return null;
}

export function toRoom(p) {
  if (p.command !== "ROOMSTATE") return null;
  const r = {};
  if ("slow" in p.tags) r.slow = Number(p.tags.slow) || 0;
  if ("subs-only" in p.tags) r.subsOnly = p.tags["subs-only"] === "1";
  if ("emote-only" in p.tags) r.emoteOnly = p.tags["emote-only"] === "1";
  if ("followers-only" in p.tags) r.followersOnly = Number(p.tags["followers-only"]);
  if ("r9k" in p.tags) r.unique = p.tags.r9k === "1";
  return r;
}

export function connect({ onMessage, onState, onEvent = () => {}, onRoom = () => {} }) {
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
        else if (p.command === "ROOMSTATE" && channels.has(ch)) { clearTimeout(timers.get(ch)); onState(ch, "live"); onRoom(ch, toRoom(p)); }
        else if (p.command === "RECONNECT") ws.close();
        else if (p.command === "NOTICE" && channels.has(ch) && /suspended|banned|does not exist/i.test(p.tags["msg-id"] + (p.trailing ?? ""))) {
          clearTimeout(timers.get(ch)); onState(ch, "nochannel");
        } else if (channels.has(ch)) {
          const m = toMessage(p);
          if (m) onMessage(m);
          else {
            const ev = toEvent(p);
            if (ev) onEvent(ev);
          }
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
