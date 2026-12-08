const EMOTES = [
  ["25", "Kappa"], ["425618", "LUL"], ["41", "Kreygasm"], ["354", "4Head"],
  ["64138", "SeemsGood"], ["58765", "NotLikeThis"], ["30259", "HeyGuys"], ["245", "ResidentSleeper"], ["81274", "VoHiYo"],
];
const WORDS = "gg nice clip that wait what no way lets go chat is this real true based fr hello first time here again pog".split(" ");
const COLORS = ["#44bce3", "#3cf0b9", "#f2c94c", "#ff4fa3", "#8b5cf6", "#ff7a45", "#9ad1ff", null];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

export function simulate(channel, { onMessage, onState, onEvent = () => {}, onRoom = () => {} }) {
  const users = Array.from({ length: 400 }, (_, i) => ({
    user: `viewer${i}`,
    name: `${pick(["night", "pixel", "frog", "salt", "turbo", "mild", "cozy", "byte"])}${pick(["owl", "lord", "bean", "ghost", "fox", "cat"])}${i}`,
    color: pick(COLORS),
    seen: false,
    sub: Math.random() < 0.35,
    mod: i < 4,
    vip: i >= 4 && i < 9,
  }));
  onRoom(channel, { slow: 0, subsOnly: false, emoteOnly: false, followersOnly: 10, unique: false });
  let n = 0;
  let burst = null;
  let nextBurst = Date.now() + 25_000;
  onState(channel, "live");

  const send = () => {
    const now = Date.now();
    if (!burst && now > nextBurst) {
      burst = { until: now + 8_000, emote: pick(EMOTES) };
      nextBurst = now + 60_000 + Math.random() * 60_000;
    }
    if (burst && now > burst.until) burst = null;

    const u = users[Math.floor(users.length * Math.random() ** 2.2)];
    let text;
    let emotes = [];
    if (burst || Math.random() < 0.25) {
      const [id, name] = burst?.emote ?? pick(EMOTES);
      const reps = burst ? 1 + Math.floor(Math.random() * 3) : 1;
      text = Array(reps).fill(name).join(" ");
      emotes = Array(reps).fill({ id, name });
    } else if (Math.random() < 0.04) {
      text = pick(["!uptime", "!discord", "!socials", "!followage", "!song", "!discord"]);
    } else {
      text = Array.from({ length: 1 + Math.floor(Math.random() * 6) }, () => pick(WORDS)).join(" ");
    }
    const bits = Math.random() < 0.01 ? pick([100, 100, 500, 1000]) : 0;
    if (bits) text = `Cheer${bits} ${text}`;
    const badges = [u.mod && "moderator", u.vip && "vip", u.sub && "subscriber"].filter(Boolean);
    onMessage({ id: `sim${++n}`, channel, t: now, user: u.user, name: u.name, color: u.color, text, emotes, first: !u.seen && Math.random() < 0.05, badges, sub: u.sub, mod: u.mod, vip: u.vip, bits });
    if (Math.random() < 0.02) {
      const v = users[Math.floor(Math.random() * users.length)];
      const r = Math.random();
      const base = { channel, t: now, user: v.user, name: v.name };
      if (r < 0.4) onEvent({ ...base, type: "resub", months: 1 + Math.floor(Math.random() * 30), text: "", message: "" });
      else if (r < 0.6) onEvent({ ...base, type: "sub", months: 1, text: "", message: "" });
      else if (r < 0.75) onEvent({ ...base, type: "gift", count: 1, recipient: pick(users).name, text: "" });
      else if (r < 0.82) {
        const count = pick([5, 10, 20]);
        onEvent({ ...base, type: "giftbomb", count, text: "" });
        for (let k = 0; k < count; k++) onEvent({ ...base, type: "gift", count: 1, recipient: pick(users).name, text: "" });
      } else if (r < 0.85) onEvent({ ...base, type: "raid", viewers: 50 + Math.floor(Math.random() * 900), text: "" });
      else if (r < 0.95) onEvent({ ...base, type: "timeout", seconds: pick([60, 600]) });
      else onEvent({ ...base, type: "deleted", targetId: `sim${n - Math.floor(Math.random() * 20)}` });
    }
    u.seen = true;
    timer = setTimeout(send, burst ? 20 + Math.random() * 60 : 150 + Math.random() * 500);
  };
  let timer = setTimeout(send, 200);
  return { close: () => clearTimeout(timer) };
}
