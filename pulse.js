export const BUCKET = 10_000;
export const WINDOW = 60;

export class Pulse {
  constructor() {
    this.reset();
  }

  reset() {
    this.start = null;
    this.startBucket = null;
    this.total = 0;
    this.buckets = new Map();
    this.chatters = new Map();
    this.messages = [];
    this.byId = new Map();
    this.recentEmotes = [];
    this.emoteTotals = new Map();
    this.spikes = [];
    this.firstTimers = 0;
    this.commands = new Map();
    this.events = [];
    this.room = {};
    this.bits = 0;
    this.lastClosed = null;
  }

  get feed() {
    return this.messages;
  }

  add(m) {
    this.start ??= m.t;
    this.startBucket ??= Math.floor(m.t / BUCKET);
    this.total++;
    const b = Math.floor(m.t / BUCKET);
    this.closeBucketsBefore(b);
    this.buckets.set(b, (this.buckets.get(b) ?? 0) + 1);

    let c = this.chatters.get(m.user);
    if (!c) {
      c = { user: m.user, name: m.name, color: m.color, count: 0, first: m.t, last: m.t, firstMsg: m.first, messages: [], sub: false, mod: false, vip: false, bits: 0 };
      this.chatters.set(m.user, c);
    }
    c.count++;
    c.last = m.t;
    c.color = m.color ?? c.color;
    c.sub ||= !!m.sub;
    c.mod ||= !!m.mod;
    c.vip ||= !!m.vip;
    c.bits += m.bits ?? 0;
    this.bits += m.bits ?? 0;
    c.messages.push(m);
    this.messages.push(m);
    if (m.id) this.byId.set(m.id, m);
    if (m.first) this.firstTimers++;
    const cmd = /^!([a-z0-9_]{1,24})\b/i.exec(m.text)?.[1]?.toLowerCase();
    if (cmd) this.commands.set(cmd, (this.commands.get(cmd) ?? 0) + 1);
    for (const e of m.emotes) {
      this.recentEmotes.push({ t: m.t, id: e.id, name: e.name });
      const tot = this.emoteTotals.get(e.id) ?? { id: e.id, name: e.name, n: 0 };
      tot.n++;
      this.emoteTotals.set(e.id, tot);
    }
  }

  addEvent(e) {
    this.start ??= e.t;
    this.events.push(e);
    if (e.type === "deleted" && e.targetId) {
      const m = this.byId.get(e.targetId);
      if (m) m.deleted = true;
    }
    if ((e.type === "timeout" || e.type === "ban") && e.user) {
      const c = this.chatters.get(e.user);
      if (c && e.type === "ban") c.banned = true;
      if (c && e.type === "timeout") c.timeouts = (c.timeouts ?? 0) + 1;
    }
  }

  setRoom(r) {
    Object.assign(this.room, r ?? {});
  }

  closeBucketsBefore(b) {
    if (this.lastClosed === null) { this.lastClosed = b - 1; return; }
    while (this.lastClosed < b - 1) {
      const done = ++this.lastClosed;
      const n = this.buckets.get(done) ?? 0;
      const prev = [];
      for (let i = done - 12; i < done; i++) prev.push(this.buckets.get(i) ?? 0);
      const avg = prev.reduce((s, x) => s + x, 0) / prev.length;
      if (done - this.startBucket >= 6 && n >= 8 && n > avg * 2.5) {
        const top = this.topEmotes(done * BUCKET + BUCKET, BUCKET, 1)[0] ?? null;
        const last = this.spikes.at(-1);
        if (last && last.b >= done - 1) {
          if (n > last.n) Object.assign(last, { b: done, n, emote: top ?? last.emote });
          last.end = done;
        } else this.spikes.push({ b: done, n, emote: top, from: done, end: done });
      }
    }
  }

  topEmotes(now, span, limit) {
    const counts = new Map();
    for (const e of this.recentEmotes) {
      if (e.t <= now - span || e.t > now) continue;
      const c = counts.get(e.id) ?? { id: e.id, name: e.name, n: 0 };
      c.n++;
      counts.set(e.id, c);
    }
    return [...counts.values()].sort((a, b) => b.n - a.n).slice(0, limit);
  }

  ranked() {
    return [...this.chatters.values()].sort((x, y) => y.count - x.count || x.first - y.first);
  }

  eventCounts() {
    const n = { subs: 0, gifts: 0, giftBombs: 0, raids: 0, raiders: 0, timeouts: 0, bans: 0, deleted: 0 };
    for (const e of this.events) {
      if (e.type === "sub" || e.type === "resub" || e.type === "upgrade") n.subs++;
      else if (e.type === "gift") n.gifts++;
      else if (e.type === "giftbomb") n.giftBombs++;
      else if (e.type === "raid") { n.raids++; n.raiders += e.viewers; }
      else if (e.type === "timeout") n.timeouts++;
      else if (e.type === "ban") n.bans++;
      else if (e.type === "deleted") n.deleted++;
    }
    return n;
  }

  snapshot(now) {
    const b = Math.floor(now / BUCKET);
    this.closeBucketsBefore(b);
    this.recentEmotes = this.recentEmotes.filter((e) => e.t > now - 120_000);

    const timeline = [];
    for (let i = b - WINDOW + 1; i <= b; i++) timeline.push(this.buckets.get(i) ?? 0);
    let lastMin = 0;
    for (let i = b - 5; i <= b; i++) lastMin += this.buckets.get(i) ?? 0;

    let active = 0;
    let fresh = 0;
    let subs = 0;
    let mods = 0;
    let vips = 0;
    const stays = [];
    for (const c of this.chatters.values()) {
      if (c.last > now - 300_000) active++;
      if (c.first > now - 60_000) fresh++;
      if (c.count > 1) stays.push(c.last - c.first);
      if (c.sub) subs++;
      if (c.mod) mods++;
      if (c.vip) vips++;
    }
    stays.sort((x, y) => x - y);
    const first = b - WINDOW + 1;
    const q = (p) => (stays.length ? stays[Math.min(stays.length - 1, Math.floor(p * stays.length))] : 0);
    const EDGES = [60_000, 300_000, 900_000, 1_800_000, 3_600_000, Infinity];
    const hist = EDGES.map(() => 0);
    for (const d of stays) hist[EDGES.findIndex((e) => d < e)]++;

    return {
      total: this.total,
      perMin: lastMin,
      unique: this.chatters.size,
      active,
      fresh,
      firstTimers: this.firstTimers,
      medianStay: stays.length ? stays[stays.length >> 1] : 0,
      top: this.ranked(),
      commands: [...this.commands].sort((a, b) => b[1] - a[1]).slice(0, 12),
      emotes: this.topEmotes(now, 60_000, 8),
      emotesAll: [...this.emoteTotals.values()].sort((a, b) => b.n - a.n),
      timeline,
      spikes: this.spikes
        .filter((s) => s.end >= first)
        .map((s) => ({ ...s, i: s.b - first, fromI: s.from - first, endI: s.end - first })),
      audience: { subs, mods, vips },
      retention: { hist, oneTimers: this.chatters.size - stays.length, p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9) },
      bits: this.bits,
      counts: this.eventCounts(),
      room: { ...this.room },
      elapsed: this.start ? now - this.start : 0,
    };
  }

  export(channel) {
    const iso = (t) => new Date(t).toISOString();
    return {
      channel,
      exportedAt: iso(Date.now()),
      startedAt: this.start ? iso(this.start) : null,
      totals: { messages: this.total, chatters: this.chatters.size, firstTimers: this.firstTimers, bits: this.bits, ...this.eventCounts() },
      room: this.room,
      chatters: this.ranked().map((c) => ({
        user: c.user, name: c.name, color: c.color, messages: c.count, firstSeen: iso(c.first), lastSeen: iso(c.last),
        hereForSeconds: Math.round((c.last - c.first) / 1000), sub: c.sub, mod: c.mod, vip: c.vip, bits: c.bits, firstEverMessage: c.firstMsg,
      })),
      messages: this.messages.map((m) => ({
        time: iso(m.t), user: m.user, name: m.name, text: m.text, emotes: m.emotes.map((e) => e.name), badges: m.badges ?? [],
        bits: m.bits || 0, firstEverMessage: m.first, deleted: !!m.deleted,
      })),
      events: this.events.map((e) => ({ ...e, time: iso(e.t), t: undefined, channel: undefined })),
      timeline: [...this.buckets].sort((a, b) => a[0] - b[0]).map(([k, n]) => ({ time: iso(k * BUCKET), messages: n })),
      spikes: this.spikes.map((s) => ({ time: iso(s.b * BUCKET), messages: s.n, emote: s.emote?.name ?? null })),
      emotes: [...this.emoteTotals.values()].sort((a, b) => b.n - a.n).map((e) => ({ name: e.name, id: e.id, uses: e.n })),
      commands: [...this.commands].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ command: `!${name}`, uses: n })),
    };
  }
}
