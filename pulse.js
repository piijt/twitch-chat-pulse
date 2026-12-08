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
    this.recentEmotes = [];
    this.spikes = [];
    this.firstTimers = 0;
    this.commands = new Map();
    this.feed = [];
    this.lastClosed = null;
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
      c = { user: m.user, name: m.name, color: m.color, count: 0, first: m.t, last: m.t, firstMsg: m.first, messages: [] };
      this.chatters.set(m.user, c);
    }
    c.count++;
    c.last = m.t;
    c.messages.push({ t: m.t, text: m.text, emotes: m.emotes });
    if (c.messages.length > 50) c.messages.shift();
    const cmd = /^!([a-z0-9_]{1,24})\b/i.exec(m.text)?.[1]?.toLowerCase();
    if (cmd) this.commands.set(cmd, (this.commands.get(cmd) ?? 0) + 1);
    c.color = m.color ?? c.color;
    if (m.first) this.firstTimers++;
    this.feed.push(m);
    if (this.feed.length > 60) this.feed.shift();

    for (const e of m.emotes) this.recentEmotes.push({ t: m.t, id: e.id, name: e.name });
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
    for (const k of this.buckets.keys()) if (k < b - WINDOW * 3) this.buckets.delete(k);
    this.spikes = this.spikes.filter((s) => s.end > b - WINDOW);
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
    const stays = [];
    for (const c of this.chatters.values()) {
      if (c.last > now - 300_000) active++;
      if (c.first > now - 60_000) fresh++;
      if (c.count > 1) stays.push(c.last - c.first);
    }
    stays.sort((x, y) => x - y);

    const top = [...this.chatters.values()].sort((x, y) => y.count - x.count);
    const commands = [...this.commands].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const msgsPerChatter = this.chatters.size ? this.total / this.chatters.size : 0;
    return {
      total: this.total,
      perMin: lastMin,
      unique: this.chatters.size,
      active,
      fresh,
      firstTimers: this.firstTimers,
      medianStay: stays.length ? stays[stays.length >> 1] : 0,
      top,
      commands,
      msgsPerChatter,
      emotes: this.topEmotes(now, 60_000, 8),
      timeline,
      spikes: this.spikes.map((s) => ({ ...s, i: s.b - (b - WINDOW + 1), fromI: s.from - (b - WINDOW + 1), endI: s.end - (b - WINDOW + 1) })),
      elapsed: this.start ? now - this.start : 0,
    };
  }
}
