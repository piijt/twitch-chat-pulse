import { connect } from "./irc.js";
import { Pulse, WINDOW, BUCKET } from "./pulse.js";
import { simulate } from "./sim.js";
import * as db from "./db.js";

const $ = (s) => document.querySelector(s);
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const dur = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const clock = (t) => new Date(t).toLocaleTimeString("en-GB");
const coarse = (ms) => {
  const m = Math.floor(ms / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const pct = (n, total) => (total ? `${((n / total) * 100).toFixed(n / total < 0.1 ? 1 : 0)}%` : "0%");
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const emoteUrl = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
const img = (id, name, cls = "") =>
  `<img${cls ? ` class="${cls}"` : ""} src="${emoteUrl(id)}" alt="${esc(name)}" title="${esc(name)}" onerror="this.replaceWith(this.alt)">`;

const SAMPLE = "sample";
const IDLE_GAP = 30 * 60_000;
const STORE = "chat-pulse:channels";
const CHAT_LABEL = { connecting: "chat connecting…", reconnecting: "chat reconnecting…", live: "chat connected", nochannel: "channel not found" };
const STREAM_LABEL = { live: "live", offline: "offline", checking: "checking…" };

const channels = new Map();
let active = null;
let activeViewer = null;
let shownPlayer = null;
let shownFeed = null;
let shownEvents = null;
let emoteScope = "session";
let feedPaused = false;
let lastSnap = null;
let hoverX = null;
const FEED_MAX = 80;

const easeOut = (t) => 1 - (1 - t) ** 3;
const tweening = new Set();
function setNum(el, v) {
  if (el._target === v) return;
  el._from = el._v ?? v;
  el._target = v;
  el._t0 = performance.now();
  tweening.add(el);
}

const viewPulse = (c) => c.viewing?.pulse ?? c.pulse;
const viewNow = (c) => (c.viewing ? c.viewing.at : Date.now());
const isLive = (c) => !c.viewing;

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
function syncRows(ul, items, keyOf, skeleton, patch, empty) {
  const before = new Map();
  for (const li of ul.children) if (li.dataset.k) before.set(li.dataset.k, [li, li.getBoundingClientRect().top]);
  if (!items.length) { ul.innerHTML = `<li class="empty">${empty}</li>`; return; }
  ul.querySelector(".empty")?.remove();
  const keep = new Set();
  items.forEach((it, i) => {
    const k = keyOf(it);
    keep.add(k);
    let li = before.get(k)?.[0];
    if (!li) {
      li = document.createElement("li");
      li.dataset.k = k;
      li.innerHTML = skeleton(it);
      if (!reduceMotion.matches) li.animate([{ opacity: 0, transform: "translateX(-6px)" }, { opacity: 1, transform: "none" }], { duration: 400, easing: "cubic-bezier(.16,1,.3,1)" });
    }
    patch(li, it, i);
    if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] ?? null);
  });
  for (const [k, [li]] of before) if (!keep.has(k)) li.remove();
  for (const li of ul.children) {
    const prev = before.get(li.dataset.k);
    const dy = prev ? prev[1] - li.getBoundingClientRect().top : 0;
    if (Math.abs(dy) < 1 || reduceMotion.matches) continue;
    li._flip?.cancel();
    li._flip = li.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 500, easing: "cubic-bezier(.16,1,.3,1)" });
  }
}

const BADGE = {
  broadcaster: ["broadcaster", '<path d="M4 7h11v10H4zM15 10l5-3v10l-5-3"/>'],
  moderator: ["moderator", '<path d="M14.5 4.5 19.5 4.5 19.5 9.5 10 19 5 14zM5 14l-1.5 5.5L9 18"/>'],
  vip: ["VIP", '<path d="M12 3.5 20 10l-8 10.5L4 10z"/>'],
  subscriber: ["subscriber", '<path d="m12 4 2.5 5.2 5.6.8-4 4 .9 5.6L12 17l-5 2.6.9-5.6-4-4 5.6-.8z"/>'],
  founder: ["founder", '<path d="m12 4 2.5 5.2 5.6.8-4 4 .9 5.6L12 17l-5 2.6.9-5.6-4-4 5.6-.8z"/>'],
};
const badgeHtml = (list = []) =>
  list
    .filter((b) => BADGE[b])
    .map((b) => `<svg class="bdg bdg-${b}" viewBox="0 0 24 24" aria-label="${BADGE[b][0]}"><title>${BADGE[b][0]}</title>${BADGE[b][1]}</svg>`)
    .join("");
const feedItem = (m) =>
  `<li class="${[m.first && "first", m.deleted && "deleted", m.bits && "cheer"].filter(Boolean).join(" ")}" data-mid="${esc(m.id ?? "")}" data-v="${esc(m.user)}">${badgeHtml(m.badges)}<b style="color:${m.color ?? "#ecedf3"}">${esc(m.name)}</b> ${renderText(m)}</li>`;

const EVENT_ICON = { sub: "★", resub: "★", upgrade: "★", gift: "🎁", giftbomb: "🎁", raid: "⚑", announcement: "📣", timeout: "⏱", ban: "⛔", deleted: "✕", clear: "∅" };
function eventText(e) {
  const who = `<b>${esc(e.name || "someone")}</b>`;
  switch (e.type) {
    case "sub": return `${who} subscribed${e.tier && e.tier !== "Prime" ? ` (tier ${e.tier})` : ""}`;
    case "resub": return `${who} resubscribed · ${e.months} months`;
    case "upgrade": return `${who} continued their gifted sub`;
    case "gift": return `${who} gifted a sub${e.recipient ? ` to ${esc(e.recipient)}` : ""}`;
    case "giftbomb": return `${who} gifted ${e.count} subs`;
    case "raid": return `${who} raided with ${fmt(e.viewers)} viewers`;
    case "announcement": return `${who}: ${esc(e.message)}`;
    case "timeout": return `${who} timed out for ${dur(e.seconds * 1000)}`;
    case "ban": return `${who} was banned`;
    case "deleted": return `a message from ${who} was deleted`;
    case "clear": return "chat was cleared";
    default: return esc(e.type);
  }
}
const isQuiet = (e) => e.type === "gift" && e.count <= 1;
const eventItem = (e) =>
  `<li class="ev ev-${e.type}"><span class="ev-ic">${EVENT_ICON[e.type] ?? "•"}</span><span class="ev-tx">${eventText(e)}</span><span class="ev-t">${clock(e.t)}</span></li>`;

function pushEvent(e) {
  if (e.channel !== active || !isLive(channels.get(active))) return;
  if (e.type === "deleted" && e.targetId) $(`#feed [data-mid="${CSS.escape(e.targetId)}"]`)?.classList.add("deleted");
  if (isQuiet(e)) return;
  const ul = $("#events");
  ul.querySelector(".empty")?.remove();
  ul.insertAdjacentHTML("afterbegin", eventItem(e));
  while (ul.children.length > 60) ul.lastElementChild.remove();
}

function resetEvents() {
  const c = channels.get(active);
  const list = c ? viewPulse(c).events.filter((e) => !isQuiet(e)).slice(-60).reverse() : [];
  $("#events").innerHTML = list.map(eventItem).join("") || `<li class="empty">Subs, gifts, raids, bits and mod actions show up here.</li>`;
}

function pushFeed(m) {
  if (m.channel !== active || feedPaused || !isLive(channels.get(active))) return;
  const ul = $("#feed");
  ul.insertAdjacentHTML("beforeend", feedItem(m));
  while (ul.children.length > FEED_MAX) ul.firstElementChild.remove();
  ul.scrollTop = ul.scrollHeight;
}

function resetFeed() {
  const c = channels.get(active);
  shownFeed = active;
  $("#feed").innerHTML = c ? viewPulse(c).feed.slice(-FEED_MAX).map(feedItem).join("") : "";
  $("#feed").scrollTop = $("#feed").scrollHeight;
}

function newSession(name, t) {
  return { id: `${name}-${t}`, channel: name, startedAt: t, endedAt: null, lastActivity: t, messages: 0, chatters: 0, endReason: null, room: {} };
}

function endSession(c, reason) {
  if (!c.session) return;
  c.session.endedAt = c.session.lastActivity;
  c.session.endReason = reason;
  c.dirty = true;
  flush(c);
  c.session = null;
  c.pulse = new Pulse();
  c.history = null;
}

function record(c, name, t) {
  if (c.persist === false) return;
  if (c.session && t - c.session.lastActivity > IDLE_GAP) endSession(c, "idle");
  if (!c.session) {
    c.session = newSession(name, t);
    c.history = null;
    if (active === name) { shownFeed = shownEvents = null; tl.shown = null; }
  }
  c.session.lastActivity = Math.max(c.session.lastActivity, t);
  c.dirty = true;
}

function onLiveMessage(c, name, m) {
  record(c, name, m.t);
  c.pulse.add(m);
  c.pending?.messages.push(m);
  pushFeed(m);
}

function onLiveEvent(c, name, e) {
  record(c, name, e.t);
  c.pulse.addEvent(e);
  c.pending?.events.push(e);
  pushEvent(e);
}

function summarize(p) {
  let peak = 0;
  for (const n of p.buckets.values()) if (n > peak) peak = n;
  const top = [...p.emoteTotals.values()].sort((a, b) => b.n - a.n)[0];
  const n = p.eventCounts();
  return { peak: peak * 6, subs: n.subs, gifts: n.gifts, bits: p.bits, raids: n.raids, topEmote: top ? { id: top.id, name: top.name } : null };
}

async function flush(c) {
  if (!c.session || !c.dirty || c.persist === false) return;
  const { messages, events } = c.pending;
  c.pending = { messages: [], events: [] };
  c.dirty = false;
  Object.assign(c.session, { messages: c.pulse.total, chatters: c.pulse.chatters.size, room: { ...c.pulse.room }, summary: summarize(c.pulse) });
  try {
    await db.save({ ...c.session }, messages, events);
  } catch (err) {
    console.error("chat-pulse: saving failed", err);
    c.pending.messages.unshift(...messages);
    c.pending.events.unshift(...events);
    c.dirty = true;
  }
}

async function hydrate(c, session) {
  const { messages, events } = await db.load(session.id);
  const p = new Pulse();
  for (const m of messages) p.add(m);
  for (const e of events) p.addEvent(e);
  p.setRoom(session.room);
  return p;
}

async function resume(name, c) {
  const list = await db.sessions(name).catch(() => []);
  c.history = list;
  const last = list[0];
  if (!last || last.endedAt) return;
  if (Date.now() - last.lastActivity > IDLE_GAP) {
    await db.save({ ...last, endedAt: last.lastActivity, endReason: "idle" }, [], []);
    c.history = null;
    return;
  }
  const restored = await hydrate(c, last);
  for (const m of c.pulse.messages) restored.add(m);
  for (const e of c.pulse.events) restored.addEvent(e);
  c.pulse = restored;
  c.session = { ...last, lastActivity: Math.max(last.lastActivity, c.session?.lastActivity ?? 0) };
  if (active === name) { shownFeed = shownEvents = null; tl.shown = null; render(); }
}

const live = connect({
  onMessage: (m) => {
    const c = channels.get(m.channel);
    if (c) onLiveMessage(c, m.channel, m);
  },
  onEvent: (e) => {
    const c = channels.get(e.channel);
    if (c) onLiveEvent(c, e.channel, e);
  },
  onRoom: (ch, r) => channels.get(ch)?.pulse.setRoom(r),
  onState: (ch, s) => { const c = channels.get(ch); if (c) c.state = s; },
});

const save = () => localStorage.setItem(STORE, JSON.stringify([...channels.keys()].filter((c) => c !== SAMPLE)));

function add(name, select = true) {
  if (!channels.has(name)) {
    const c = { pulse: new Pulse(), state: "connecting", sim: null, session: null, viewing: null, history: null,
      pending: { messages: [], events: [] }, dirty: false, persist: name !== SAMPLE };
    channels.set(name, c);
    if (c.persist) resume(name, c);
    if (name === SAMPLE) {
      c.sim = simulate(SAMPLE, {
        onMessage: (m) => { c.pulse.add(m); pushFeed(m); },
        onEvent: (e) => { c.pulse.addEvent(e); pushEvent(e); },
        onRoom: (_, r) => c.pulse.setRoom(r),
        onState: (_, s) => (c.state = s),
      });
    }
    else live.join(name);
    save();
  }
  if (select) show(name);
  render();
}

async function remove(name) {
  const c = channels.get(name);
  if (!c) return;
  const sure = c.persist
    ? await ask({ title: `Stop tracking ${name}?`, text: "Its sessions stay saved. Add the channel again to see them in History.", ok: "Stop tracking" })
    : !c.pulse.total || (await ask({ title: "Stop the sample chat?", text: "The sample isn't saved, so its numbers will be gone.", ok: "Stop" }));
  if (!sure) return;
  if (c.persist) endSession(c, "manual");
  c.sim ? c.sim.close() : live.part(name);
  channels.delete(name);
  save();
  if (active === name) show(channels.keys().next().value ?? null);
  render();
}

function show(name) {
  if (active && active !== name) { const prev = channels.get(active); if (prev) prev.viewing = null; }
  active = name;
  activeViewer = null;
  $("#history-dialog").close();
  $("#leaders").innerHTML = "";
  $("#emotes").innerHTML = "";
  $("#export").open = false;
  tl.shown = null;
  shownEvents = null;
  const url = new URL(location.href);
  url.search = !name ? "" : name === SAMPLE ? "?sample" : `?c=${name}`;
  history.replaceState(null, "", url);
  render();
}

let twitchLib = null;
const loadTwitch = () =>
  (twitchLib ??= new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = "https://player.twitch.tv/js/embed/v1.js";
    el.onload = () => resolve(window.Twitch);
    el.onerror = () => { twitchLib = null; reject(new Error("embed script failed")); };
    document.head.append(el);
  }));

function ask({ title, text, ok = "Confirm", danger = false }) {
  const dlg = $("#confirm");
  $("#cf-title").textContent = title;
  $("#cf-text").textContent = text;
  const okBtn = $("#cf-ok");
  okBtn.textContent = ok;
  okBtn.classList.toggle("danger", danger);
  dlg.returnValue = "";
  dlg.showModal();
  okBtn.focus();
  return new Promise((resolve) => dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true }));
}

function resetView() {
  $("#leaders").innerHTML = "";
  $("#emotes").innerHTML = "";
  shownFeed = shownEvents = null;
  tl.shown = null;
  activeViewer = null;
}

async function renderPlayer() {
  if (shownPlayer === active) return;
  if (dock.on) setDocked(false);
  const ch = (shownPlayer = active);
  const box = $("#player");
  const c = channels.get(ch);
  const host = location.hostname;
  if (ch === SAMPLE || !host) {
    box.innerHTML = `<div class="player-off">${ch === SAMPLE ? "The sample chat has no stream." : "Serve over http to embed the stream."}</div>`;
    return;
  }
  box.innerHTML = "";
  c.stream ??= "checking";
  try {
    const Twitch = await loadTwitch();
    if (shownPlayer !== ch) return;
    const p = new Twitch.Player(box, { channel: ch, width: "100%", height: "100%", muted: true, parent: [host] });
    p.addEventListener(Twitch.Player.ONLINE, () => {
      const cc = channels.get(ch);
      if (cc) { cc.stream = "live"; cc.wasLive = true; }
    });
    p.addEventListener(Twitch.Player.OFFLINE, () => {
      const cc = channels.get(ch);
      if (!cc) return;
      if (cc.wasLive && cc.session) {
        endSession(cc, "offline");
        if (active === ch && !cc.viewing) resetView();
      }
      cc.stream = "offline";
      cc.wasLive = false;
    });
  } catch {
    c.stream = null;
    box.innerHTML = `<iframe src="https://player.twitch.tv/?channel=${ch}&parent=${host}&muted=true" allowfullscreen title="${ch} on Twitch"></iframe>`;
  }
}

const tl = { shown: null, start: null, max: 10 };

function drawTimeline() {
  const s = lastSnap;
  const c = channels.get(active);
  const cv = $("#timeline");
  if (!s || !c || !cv.clientWidth) return;
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  const now = viewNow(c);
  const cur = Math.floor(now / BUCKET);
  const start = (cur - WINDOW + 1) * BUCKET;
  const target = s.timeline.slice();
  const shift = Math.round((start - s.windowStart) / BUCKET);
  for (let k = 0; k < shift; k++) { target.shift(); target.push(0); }
  target[WINDOW - 1] = viewPulse(c).buckets.get(cur) ?? 0;
  if (!tl.shown) { tl.shown = target.slice(); tl.start = start; }
  while (tl.start < start) { tl.shown.shift(); tl.shown.push(0); tl.start += BUCKET; }
  for (let i = 0; i < WINDOW; i++) tl.shown[i] += (target[i] - tl.shown[i]) * 0.18;
  tl.max += (Math.max(10, ...target) - tl.max) * 0.1;

  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const bw = w / WINDOW;
  const f = (now % BUCKET) / BUCKET;
  const x0 = (i) => (i + 1 - f) * bw - bw;
  const grad = g.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, "#185a7d");
  grad.addColorStop(0.6, "#44bce3");
  grad.addColorStop(1, "#3cf0b9");
  const off = Math.round((start - s.windowStart) / BUCKET);
  const hot = new Set(s.spikes.flatMap((x) => Array.from({ length: x.endI - x.fromI + 1 }, (_, k) => x.fromI + k - off)));
  g.fillStyle = "#7c8095";
  g.font = "10px 'Fira Code', monospace";
  g.fillText(`${Math.round(tl.max)} / 10s`, 2, 10);
  const hi = hoverX === null ? -1 : Math.floor(hoverX / bw + f);
  Object.assign(tl, { lastStart: start, lastF: f, lastBw: bw, lastSpikes: s.spikes.map((x) => ({ ...x, fromI: x.fromI - off, endI: x.endI - off })) });
  tl.shown.forEach((n, i) => {
    const x = x0(i) + bw;
    const width = Math.min(bw - 2, w - x - 1);
    if (width <= 0) return;
    g.globalAlpha = hi >= 0 && i !== hi ? 0.45 : 1;
    const bh = Math.max(n > 0.5 ? 2 : 1, (n / tl.max) * (h - 26));
    g.fillStyle = hot.has(i) ? "#f2c94c" : n > 0.5 ? grad : "rgba(255,255,255,0.06)";
    g.beginPath();
    g.roundRect(x - bw + 1, h - bh, width, bh, 2);
    g.fill();
  });
  g.globalAlpha = 1;
  for (const el of $("#spikes").children) el.style.left = `${x0(Number(el.dataset.i) - off) + bw / 2}px`;
  renderTip({ ...s, timeline: target, windowStart: start, spikes: s.spikes.map((x) => ({ ...x, fromI: x.fromI - off, endI: x.endI - off })) }, hi, bw, f);
}

function renderTip(s, i, bw, f = 0) {
  const tip = $("#tl-tip");
  if (i < 0 || i >= WINDOW) return void (tip.hidden = true);
  const from = s.windowStart + i * BUCKET;
  const n = s.timeline[i];
  const spike = s.spikes.find((x) => i >= x.fromI && i <= x.endI);
  tip.innerHTML = `<b>${fmt(n)} message${n === 1 ? "" : "s"}</b><span>${clock(from)} – ${clock(from + BUCKET)}</span>${n ? '<span class="tip-hint">click to read them</span>' : ""}` +
    (spike ? `<span class="tip-spike">spike${spike.emote ? `: ${img(spike.emote.id, spike.emote.name, "inline")} ${esc(spike.emote.name)}` : ""}</span>` : "");
  tip.style.left = `${Math.min(Math.max((i + 0.5 - f) * bw, 70), $("#timeline").clientWidth - 70)}px`;
  tip.hidden = false;
}

function renderText(m) {
  if (!m.emotes.length) return esc(m.text);
  const ids = new Map(m.emotes.map((e) => [e.name, e.id]));
  return m.text.split(" ").map((w) => (ids.has(w) ? img(ids.get(w), w, "inline") : esc(w))).join(" ");
}

function renderSidebar(now) {
  const q = $("#s-search").value.trim().toLowerCase();
  $("#s-search").hidden = channels.size < 6;
  $("#streamers").innerHTML = [...channels]
    .filter(([name]) => name.includes(q))
    .map(([name, c]) => {
      const rate = c.pulse.snapshot(now).perMin;
      return `<li class="${name === active ? "on" : ""}" data-ch="${name}">
        <span class="dot" data-s="${c.state === "nochannel" ? "nochannel" : c.stream ?? "unknown"}" title="${c.stream ? `stream ${STREAM_LABEL[c.stream]}` : "stream status unknown"} · ${CHAT_LABEL[c.state]}"></span><span class="nm">${name === SAMPLE ? "sample chat" : esc(name)}</span>
        <span class="rate">${fmt(rate)}/min</span><button class="x" data-rm="${name}" aria-label="Remove ${esc(name)}">×</button></li>`;
    })
    .join("") || `<li class="none">Add a channel to start tracking its chat.</li>`;
}

function renderChannel(now) {
  const c = channels.get(active);
  $("#empty").hidden = !!c;
  $("#channel").hidden = !c;
  if (!c) return;
  renderPlayer();
  if (shownFeed !== active) resetFeed();
  if (shownEvents !== active) { shownEvents = active; resetEvents(); }
  now = viewNow(c);
  const s = viewPulse(c).snapshot(now);
  s.windowStart = (Math.floor(now / BUCKET) - WINDOW + 1) * BUCKET;
  lastSnap = s;
  const label = active === SAMPLE ? "sample chat" : active;
  const link = $("#ch-name");
  link.textContent = label;
  if (active === SAMPLE) link.removeAttribute("href");
  else link.href = `https://twitch.tv/${active}`;
  link.title = active === SAMPLE ? "" : `Open ${active} on Twitch`;
  const st = c.state === "nochannel" ? "nochannel" : active === SAMPLE ? "live" : c.stream;
  $("#ch-state").hidden = !st;
  $("#ch-state").textContent = st === "nochannel" ? "not found" : active === SAMPLE ? "simulated" : STREAM_LABEL[st] ?? "";
  $("#ch-state").dataset.s = st ?? "";
  $("#chat-state").textContent = active === SAMPLE ? "simulated" : CHAT_LABEL[c.state];
  $("#chat-state").dataset.s = c.state;
  const r = s.room;
  $("#modes").innerHTML = [
    r.slow > 0 && `slow · ${r.slow}s`,
    r.followersOnly >= 0 && r.followersOnly !== undefined && `followers only${r.followersOnly ? ` · ${r.followersOnly}m` : ""}`,
    r.subsOnly && "subs only",
    r.emoteOnly && "emote only",
    r.unique && "unique chat",
  ].filter(Boolean).map((m) => `<span class="mode">${m}</span>`).join("");
  renderSessionBar(c, s);

  $("#k-stay").textContent = s.medianStay ? dur(s.medianStay) : "–";
  setNum($("#k-total"), s.total);
  setNum($("#k-unique"), s.unique);
  setNum($("#k-rate"), s.perMin);
  $("#k-mood").innerHTML = s.emotes[0] ? `${img(s.emotes[0].id, s.emotes[0].name, "mood")}<small>${esc(s.emotes[0].name)}</small>` : "–";
  setNum($("#k-active"), s.active);
  setNum($("#k-fresh"), s.fresh);
  setNum($("#k-firsts"), s.firstTimers);

  const top1 = s.top[0]?.count ?? 1;
  syncRows($("#leaders"), s.top.slice(0, 10), (v) => v.user,
    () => `<span class="rank"></span><span class="who"><span class="bdgs"></span><span class="nm"></span></span><span class="bar"><i></i></span><span class="n"></span><span class="stay"></span>`,
    (li, v, i) => {
      li.dataset.v = v.user;
      li.classList.toggle("on", v.user === activeViewer);
      li.title = `${v.name}: ${fmt(v.count)} messages · ${pct(v.count, s.total)} of all chat · first seen ${clock(v.first)}`;
      li.children[0].textContent = i + 1;
      const bd = badgeHtml([v.mod && "moderator", v.vip && "vip", v.sub && "subscriber"].filter(Boolean));
      const bdEl = li.querySelector(".bdgs");
      if (bdEl.innerHTML !== bd) bdEl.innerHTML = bd;
      const nm = li.querySelector(".nm");
      if (nm.textContent !== v.name) nm.textContent = v.name;
      nm.style.color = v.color ?? "#ecedf3";
      li.children[2].firstChild.style.width = `${(v.count / top1) * 100}%`;
      setNum(li.children[3], v.count);
      const stay = coarse(now - v.first);
      if (li.children[4].textContent !== stay) li.children[4].textContent = stay;
    }, "Waiting for chat…");
  $("#all-count").textContent = s.unique ? fmt(s.unique) : "";

  const a = s.audience;
  const share = (n) => (s.unique ? (n / s.unique) * 100 : 0);
  const bars = $("#aud-bar").children;
  bars[0].style.width = `${share(a.subs)}%`;
  bars[1].style.width = `${share(a.vips)}%`;
  bars[2].style.width = `${share(a.mods)}%`;
  $("#aud-bar").title = `${pct(a.subs, s.unique)} of chatters are subscribers`;
  setNum($("#a-subs"), a.subs);
  setNum($("#a-vips"), a.vips);
  setNum($("#a-mods"), a.mods);
  setNum($("#e-subs"), s.counts.subs);
  setNum($("#e-gifts"), s.counts.gifts);
  setNum($("#e-bits"), s.bits);
  setNum($("#e-raids"), s.counts.raids);
  setNum($("#e-timeouts"), s.counts.timeouts);
  setNum($("#e-bans"), s.counts.bans);
  setNum($("#e-deleted"), s.counts.deleted);
  setNum($("#e-cmds"), s.commands.reduce((x, [, n]) => x + n, 0));
  const ret = s.retention;
  const LABELS = ["<1m", "1–5m", "5–15m", "15–30m", "30–60m", "1h+"];
  const rows = [["1 msg", ret.oneTimers, true], ...LABELS.map((l, i) => [l, ret.hist[i], false])];
  const rmax = Math.max(1, ...rows.map((r) => r[1]));
  const rtotal = s.unique || 1;
  const hist = $("#ret-hist");
  if (hist.children.length !== rows.length) hist.innerHTML = rows.map((_, i) => `<li data-ret="${i - 1}" tabindex="0" role="button"><span class="rl"></span><span class="bar"><i></i></span><span class="n"></span></li>`).join("");
  rows.forEach(([label, n, drive], i) => {
    const li = hist.children[i];
    li.classList.toggle("drive", drive);
    li.title = (drive
      ? `${fmt(n)} chatters (${pct(n, rtotal)}) sent a single message, so they have no stay time and aren't in the median`
      : `${fmt(n)} chatters (${pct(n, rtotal)}) stayed ${label}`) + (n ? " · click to see them" : "");
    li.classList.toggle("empty-bucket", !n);
    li.children[0].textContent = label;
    li.children[1].firstChild.style.width = `${(n / rmax) * 100}%`;
    setNum(li.children[2], n);
  });
  $("#ret-stats").innerHTML = ret.p50
    ? `median <b>${dur(ret.p50)}</b> · middle half <b>${dur(ret.p25)}–${dur(ret.p75)}</b> · top 10% <b>${dur(ret.p90)}+</b>`
    : "Needs chatters with more than one message.";
  if ($("#all-dialog").open) renderDialog(c);
  const etop = s.emotes[0]?.n ?? 1;
  const etotal = s.emotes.reduce((a, e) => a + e.n, 0);
  const session = emoteScope === "session";
  const elist = session ? s.emotesAll : s.emotes;
  const emax = elist[0]?.n ?? 1;
  const esum = elist.reduce((a, e) => a + e.n, 0);
  $("#emote-count").textContent = session && s.emotesAll.length ? `· ${fmt(s.emotesAll.length)}` : "";
  syncRows($("#emotes"), elist, (e) => e.id,
    (e) => `${img(e.id, e.name)}<span class="ename"></span><span class="bar"><i></i></span><span class="n"></span>`,
    (li, e) => {
      li.title = `${e.name}: ${fmt(e.n)} use${e.n === 1 ? "" : "s"} ${session ? "this session" : "in the last minute"} · ${pct(e.n, esum)} of emotes`;
      const nm = li.querySelector(".ename");
      if (nm.textContent !== e.name) nm.textContent = e.name;
      li.querySelector(".bar i").style.width = `${(e.n / emax) * 100}%`;
      setNum(li.querySelector(".n"), e.n);
    }, session ? "No emotes yet this session" : "No emotes in the last minute");
  $("#spikes").innerHTML = s.spikes
    .filter((x) => x.emote)
    .map((x) => `<span class="spike" data-i="${x.i}">${img(x.emote.id, x.emote.name)}<b>${x.n}</b></span>`)
    .join("");


  $("#commands-sec").hidden = !s.commands.length;
  $("#commands").innerHTML = s.commands.map(([cmd, n]) => `<span class="chip-tag" title="!${esc(cmd)} typed ${fmt(n)} time${n === 1 ? "" : "s"}">!${esc(cmd)}<b>${fmt(n)}</b></span>`).join("");

  const v = activeViewer && viewPulse(c).chatters.get(activeViewer);
  $("#viewer").hidden = !v;
  if (v) {
    $("#vw-name").innerHTML = `<span style="color:${v.color ?? "#ecedf3"}">${esc(v.name)}</span>`;
    setNum($("#vw-count"), v.count);
    $("#vw-stay").textContent = dur(v.last - v.first);
    $("#vw-first").textContent = clock(v.first) + (v.firstMsg ? " · first ever" : "");
    $("#vw-messages").innerHTML = v.messages
      .slice()
      .reverse()
      .map((m) => `<tr${m.deleted ? ' class="deleted"' : ""}><td>${renderText(m)}</td><td>${clock(m.t)}</td></tr>`)
      .join("");
  }
}

const day = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const span = (a, b) => `${day(a)} · ${clock(a).slice(0, 5)}–${b ? clock(b).slice(0, 5) : "now"}`;

function renderSessionBar(c, s) {
  const banner = $("#past-banner");
  const end = $("#sess-end");
  if (c.viewing) {
    const v = c.viewing.session;
    banner.hidden = false;
    $("#past-text").innerHTML = `Viewing a past session · <b>${span(v.startedAt, v.endedAt ?? v.lastActivity)}</b> · ${dur((v.endedAt ?? v.lastActivity) - v.startedAt)} · ${fmt(v.messages)} messages`;
    $("#ch-elapsed").textContent = "";
    end.hidden = true;
    return;
  }
  banner.hidden = true;
  end.hidden = !c.session;
  $("#ch-elapsed").textContent = c.session
    ? `session since ${clock(c.session.startedAt).slice(0, 5)} · ${dur(Date.now() - c.session.startedAt)}`
    : c.persist ? "a new session starts with the next message" : s.elapsed ? `tracking for ${dur(s.elapsed)}` : "";
}

async function renderHistory() {
  const c = channels.get(active);
  const box = $("#history-list");
  $("#hist-channel").textContent = active === SAMPLE ? "" : `· ${active}`;
  if (!c || !c.persist) { box.innerHTML = `<p class="hist-empty">The sample chat isn't saved.</p>`; return; }
  c.history = await db.sessions(active).catch(() => []);
  const rows = c.history.map((h) => {
    const isCurrent = c.session?.id === h.id;
    const viewing = c.viewing ? c.viewing.session.id === h.id : isCurrent;
    const endT = isCurrent ? Date.now() : h.endedAt ?? h.lastActivity;
    const sum = isCurrent ? summarize(c.pulse) : h.summary;
    const msgs = isCurrent ? c.pulse.total : h.messages;
    const chatters = isCurrent ? c.pulse.chatters.size : h.chatters;
    const ended = isCurrent ? "in progress" : h.endReason === "idle" ? "ended when chat went quiet" : h.endReason === "offline" ? "ended when the stream went offline" : "ended manually";
    const stat = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    return `<li class="hist-card${viewing ? " on" : ""}">
      <div class="hist-top">
        <div>
          <p class="hist-when">${span(h.startedAt, isCurrent ? null : endT)}${isCurrent ? ' <i class="live-tag">current</i>' : ""}</p>
          <p class="hist-meta">${dur(endT - h.startedAt)} · ${ended}</p>
        </div>
        <div class="hist-actions">
          ${isCurrent ? "" : `<button type="button" class="icon-btn" data-del="${esc(h.id)}" aria-label="Delete session" title="Delete session"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button>`}
          ${viewing ? `<span class="btn ghost-on">${isCurrent ? "Live" : "Viewing"}</span>` : `<button type="button" class="btn primary" data-view="${esc(h.id)}">${isCurrent ? "Back to live" : "View"}</button>`}
        </div>
      </div>
      <dl class="hist-stats">
        ${stat("Messages", fmt(msgs))}
        ${stat("Chatters", fmt(chatters))}
        ${stat("Peak / min", sum ? fmt(sum.peak) : "–")}
        ${stat("Subs + gifts", sum ? fmt(sum.subs + sum.gifts) : "–")}
        ${stat("Bits", sum ? fmt(sum.bits) : "–")}
        ${stat("Top emote", sum?.topEmote ? img(sum.topEmote.id, sum.topEmote.name, "inline") + `<span>${esc(sum.topEmote.name)}</span>` : "–")}
      </dl>
    </li>`;
  });
  const used = await db.usage().catch(() => 0);
  box.innerHTML = (rows.length ? `<ol class="hist-list">${rows.join("")}</ol>` : `<p class="hist-empty">No sessions yet. One starts with the first message.</p>`) +
    `<p class="hist-foot">Saved in this browser only${used ? ` · ${(used / 1e6).toFixed(1)} MB used` : ""}</p>`;
}

async function openSession(id) {
  const c = channels.get(active);
  if (!c) return;
  $("#history-dialog").close();
  if (c.session?.id === id) {
    c.viewing = null;
  } else {
    const h = (c.history ?? []).find((x) => x.id === id);
    if (!h) return;
    c.viewing = { session: h, pulse: await hydrate(c, h), at: h.endedAt ?? h.lastActivity };
  }
  activeViewer = null;
  $("#leaders").innerHTML = "";
  $("#emotes").innerHTML = "";
  shownFeed = shownEvents = null;
  tl.shown = null;
  render();
}

let momentFrom = null;
function openMoment(from) {
  const c = channels.get(active);
  if (!c) return;
  momentFrom = from;
  const p = viewPulse(c);
  const to = from + BUCKET;
  const msgs = p.messages.filter((m) => m.t >= from && m.t < to).sort((a, b) => a.t - b.t);
  const chatters = new Set(msgs.map((m) => m.user)).size;
  const emotes = new Map();
  for (const m of msgs) for (const e of m.emotes) {
    const x = emotes.get(e.id) ?? { ...e, n: 0 };
    x.n++;
    emotes.set(e.id, x);
  }
  const top = [...emotes.values()].sort((a, b) => b.n - a.n).slice(0, 5);
  const b = Math.floor(from / BUCKET);
  const spike = p.spikes.find((x) => b >= x.from && b <= x.end);
  const events = p.events.filter((e) => e.t >= from && e.t < to && !isQuiet(e));

  $("#mo-range").textContent = `${clock(from)} – ${clock(to)}`;
  $("#mo-spike").hidden = !spike;
  $("#mo-next").disabled = to > viewNow(c);
  $("#mo-summary").innerHTML =
    `<div><dt>Messages</dt><dd>${fmt(msgs.length)}</dd></div><div><dt>Chatters</dt><dd>${fmt(chatters)}</dd></div>` +
    `<div class="wide"><dt>Top emotes</dt><dd>${top.map((e) => `<span class="mo-emote">${img(e.id, e.name, "inline")}<b>${e.n}</b></span>`).join("") || "–"}</dd></div>`;
  $("#mo-events").innerHTML = events.map(eventItem).join("");
  $("#mo-events").hidden = !events.length;
  $("#mo-rows").innerHTML = msgs
    .map((m) => `<tr data-v="${esc(m.user)}"${m.deleted ? ' class="deleted"' : ""}><td class="t">${clock(m.t)}</td><td>${badgeHtml(m.badges)}<b style="color:${m.color ?? "#ecedf3"}">${esc(m.name)}</b> <span class="tx">${renderText(m)}</span></td></tr>`)
    .join("") || `<tr><td colspan="2" class="muted">No messages in these 10 seconds.</td></tr>`;
  if (!$("#moment-dialog").open) $("#moment-dialog").showModal();
  $(".mo-body").scrollTop = 0;
}

let dlgLimit = 200;
let dlgKey = "";
const RET_EDGES = [0, 60_000, 300_000, 900_000, 1_800_000, 3_600_000, Infinity];
const RET_LABELS = ["<1m", "1–5m", "5–15m", "15–30m", "30–60m", "1h+"];
let dlgFilter = null;
function retentionFilter(i) {
  if (i < 0) return { label: "sent 1 message", fn: (v) => v.count === 1 };
  const [lo, hi] = [RET_EDGES[i], RET_EDGES[i + 1]];
  return { label: `stayed ${RET_LABELS[i]}`, fn: (v) => v.count > 1 && v.last - v.first >= lo && v.last - v.first < hi };
}

function openChatters(filter) {
  const c = channels.get(active);
  if (!c) return;
  dlgFilter = filter;
  dlgLimit = 200;
  dlgKey = "";
  $("#dlg-search").value = "";
  $("#dlg-filter").hidden = !filter;
  $("#dlg-filter-label").textContent = filter?.label ?? "";
  renderDialog(c);
  if (!$("#all-dialog").open) $("#all-dialog").showModal();
  $("#dlg-search").focus();
}

function renderDialog(c) {
  const q = $("#dlg-search").value.trim().toLowerCase();
  const all = viewPulse(c).ranked();
  const pool = dlgFilter ? all.filter(dlgFilter.fn) : all;
  const list = q ? pool.filter((v) => v.name.toLowerCase().includes(q) || v.user.includes(q)) : pool;
  $("#dlg-count").textContent = q || dlgFilter ? `· ${fmt(list.length)} of ${fmt(all.length)}` : `· ${fmt(all.length)}`;
  const shown = list.slice(0, dlgLimit);
  const key = `${dlgFilter?.label}|${q}|${dlgLimit}|${shown.map((v) => v.user + v.count).join(",")}`;
  if (key === dlgKey) return;
  dlgKey = key;
  $("#dlg-rows").innerHTML = shown
    .map((v) => `<tr data-v="${esc(v.user)}"><td class="muted">${all.indexOf(v) + 1}</td>
      <td>${badgeHtml([v.mod && "moderator", v.vip && "vip", v.sub && "subscriber"].filter(Boolean))}<b style="color:${v.color ?? "#ecedf3"}">${esc(v.name)}</b>${v.banned ? ' <span class="flag">banned</span>' : v.timeouts ? ' <span class="flag">timed out</span>' : ""}</td>
      <td>${fmt(v.count)}</td><td>${clock(v.first)}</td><td>${clock(v.last)}</td><td>${coarse(v.last - v.first)}</td></tr>`)
    .join("") || `<tr><td colspan="6" class="muted">No chatters match “${esc(q)}”.</td></tr>`;
  $("#dlg-more").hidden = list.length <= dlgLimit;
  $("#dlg-more").textContent = `Show more (${fmt(list.length - shown.length)} left)`;
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const csvCell = (v) => {
  const s = Array.isArray(v) ? v.join(" ") : v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  return [cols.join(","), ...rows.map((r) => cols.map((k) => csvCell(r[k])).join(","))].join("\n");
};
function exportSession(kind) {
  const c = channels.get(active);
  if (!c) return;
  const data = viewPulse(c).export(active);
  const sess = c.viewing?.session ?? c.session;
  if (sess) data.session = { id: sess.id, startedAt: new Date(sess.startedAt).toISOString(), endedAt: sess.endedAt ? new Date(sess.endedAt).toISOString() : null };
  const stamp = new Date(sess?.startedAt ?? Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const base = `chat-pulse-${active}-${stamp}`;
  if (kind === "json") download(`${base}.json`, JSON.stringify(data, null, 2), "application/json");
  else if (kind === "messages") download(`${base}-messages.csv`, toCsv(data.messages), "text/csv");
  else if (kind === "chatters") download(`${base}-chatters.csv`, toCsv(data.chatters), "text/csv");
  else if (kind === "events") download(`${base}-events.csv`, toCsv(data.events.map(({ type, time, name, user, months, count, viewers, recipient, seconds, message }) => ({ time, type, name, user, months, count, viewers, recipient, seconds, message }))), "text/csv");
  $("#export").open = false;
}

function render() {
  const now = Date.now();
  renderSidebar(now);
  renderChannel(now);
}

$("#add").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#add-input").value.trim().replace(/^.*twitch\.tv\//, "").replace(/^#/, "").replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9_]{2,25}$/.test(name)) return;
  $("#add-input").value = "";
  add(name);
});
$("#streamers").addEventListener("click", (e) => {
  const rm = e.target.closest("[data-rm]");
  if (rm) return remove(rm.dataset.rm);
  const li = e.target.closest("[data-ch]");
  if (li) show(li.dataset.ch);
});
for (const id of ["#leaders", "#feed", "#dlg-rows"]) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    activeViewer = id === "#dlg-rows" || activeViewer !== b.dataset.v ? b.dataset.v : null;
    if (id === "#dlg-rows") $("#all-dialog").close();
    render();
    if (activeViewer) $("#viewer").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}
$("#timeline").addEventListener("mousemove", (e) => { hoverX = e.offsetX; });
$("#timeline").addEventListener("click", (e) => {
  if (tl.lastStart == null) return;
  const i = Math.floor(e.offsetX / tl.lastBw + tl.lastF);
  if (i >= 0 && i < WINDOW) openMoment(tl.lastStart + i * BUCKET);
});
$("#timeline").addEventListener("mouseleave", () => { hoverX = null; });

function frame() {
  const t = performance.now();
  for (const el of tweening) {
    const k = Math.max(0, Math.min(1, (t - el._t0) / 600));
    el._v = el._from + (el._target - el._from) * easeOut(k);
    el.textContent = fmt(el._v);
    if (k === 1) tweening.delete(el);
  }
  drawTimeline();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
$("#feed").addEventListener("mouseenter", () => { feedPaused = true; $("#feed-paused").hidden = false; });
$("#feed").addEventListener("mouseleave", () => { feedPaused = false; $("#feed-paused").hidden = true; resetFeed(); });
const dock = { on: false, anim: null };
function dockRect() {
  const space = $("#dock-space");
  if (space.offsetParent) {
    const r = space.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  const width = Math.min(300, innerWidth * 0.6);
  const height = (width * 9) / 16;
  return { left: innerWidth - width - 14, top: innerHeight - height - 14, width, height };
}
function placeDocked() {
  const r = dockRect();
  Object.assign($("#player").style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  Object.assign($("#dock-back").style, { left: `${r.left + 8}px`, top: `${r.top - 36}px` });
}
function setDocked(on) {
  const el = $("#player");
  if (on === dock.on || (on && !el.querySelector("iframe"))) return;
  const before = el.getBoundingClientRect();
  dock.on = on;
  $("#dock-space").hidden = !on;
  el.classList.toggle("docked", on);
  $("#dock-back").hidden = !on;
  if (on) placeDocked();
  else el.removeAttribute("style");
  const after = el.getBoundingClientRect();
  if (reduceMotion.matches || !after.width) return;
  dock.anim?.cancel();
  dock.anim = el.animate(
    [
      { transform: `translate(${before.left - after.left}px, ${before.top - after.top}px) scale(${before.width / after.width}, ${before.height / after.height})`, transformOrigin: "0 0" },
      { transform: "none", transformOrigin: "0 0" },
    ],
    { duration: 420, easing: "cubic-bezier(.16,1,.3,1)" },
  );
}
new IntersectionObserver(([e]) => {
  setDocked(!e.isIntersecting && e.boundingClientRect.top < 0 && !$("#channel").hidden);
}, { threshold: 0 }).observe($("#player-slot"));
addEventListener("resize", () => { if (dock.on) placeDocked(); });
$("#dock-back").addEventListener("click", () => scrollTo({ top: 0, behavior: reduceMotion.matches ? "auto" : "smooth" }));
if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});

$("#sess-end").addEventListener("click", async () => {
  const c = channels.get(active);
  if (!c?.session) return;
  const ok = await ask({
    title: "End this session?",
    text: `It's saved to History with its ${fmt(c.pulse.total)} messages. Tracking carries on, and the next message starts a fresh session.`,
    ok: "End session",
  });
  if (!ok || !c.session) return;
  endSession(c, "manual");
  resetView();
  render();
});
$(".seg").addEventListener("click", (e) => {
  const b = e.target.closest("[data-scope]");
  if (!b || b.dataset.scope === emoteScope) return;
  emoteScope = b.dataset.scope;
  for (const x of $(".seg").children) {
    x.classList.toggle("on", x === b);
    x.setAttribute("aria-selected", String(x === b));
  }
  $("#emotes").innerHTML = "";
  render();
});
$("#history-open").addEventListener("click", () => {
  $("#history-list").innerHTML = "";
  renderHistory();
  $("#history-dialog").showModal();
});
$("#hist-close").addEventListener("click", () => $("#history-dialog").close());
$("#history-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#history-list").addEventListener("click", async (e) => {
  const del = e.target.closest("[data-del]");
  if (del) {
    if (!(await ask({ title: "Delete this session?", text: "All its messages, chatters and events are removed from this browser. This can't be undone.", ok: "Delete", danger: true }))) return;
    const c = channels.get(active);
    if (c?.viewing?.session.id === del.dataset.del) { c.viewing = null; resetView(); render(); }
    await db.remove(del.dataset.del);
    renderHistory();
    return;
  }
  const view = e.target.closest("[data-view]");
  if (view) openSession(view.dataset.view);
});
$("#back-live").addEventListener("click", () => { const c = channels.get(active); if (c) { c.viewing = null; openSession(c.session?.id ?? ""); } });
$("#clear-data").addEventListener("click", async () => {
  if (!(await ask({ title: "Clear all saved data?", text: "Every saved session for every channel is deleted from this browser. This can't be undone.", ok: "Delete everything", danger: true }))) return;
  for (const c of channels.values()) {
    if (!c.persist) continue;
    c.session = null;
    c.viewing = null;
    c.history = null;
    c.pulse = new Pulse();
    c.pending = { messages: [], events: [] };
  }
  await db.clearAll();
  $("#leaders").innerHTML = "";
  $("#emotes").innerHTML = "";
  shownFeed = shownEvents = null;
  tl.shown = null;
  render();
});
setInterval(() => { for (const c of channels.values()) flush(c); }, 1000);
addEventListener("pagehide", () => { for (const c of channels.values()) flush(c); });
navigator.storage?.persist?.();

$("#mo-prev").addEventListener("click", () => momentFrom != null && openMoment(momentFrom - BUCKET));
$("#mo-next").addEventListener("click", () => momentFrom != null && openMoment(momentFrom + BUCKET));
$("#mo-close").addEventListener("click", () => $("#moment-dialog").close());
$("#moment-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#moment-dialog").addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") $("#mo-prev").click();
  if (e.key === "ArrowRight" && !$("#mo-next").disabled) $("#mo-next").click();
});
$("#mo-rows").addEventListener("click", (e) => {
  const r = e.target.closest("[data-v]");
  if (!r) return;
  $("#moment-dialog").close();
  activeViewer = r.dataset.v;
  render();
  $("#viewer").scrollIntoView({ behavior: "smooth", block: "nearest" });
});
$("#ret-hist").addEventListener("click", (e) => {
  const li = e.target.closest("[data-ret]");
  if (li && !li.classList.contains("empty-bucket")) openChatters(retentionFilter(Number(li.dataset.ret)));
});
$("#ret-hist").addEventListener("keydown", (e) => {
  const li = e.target.closest("[data-ret]");
  if (li && (e.key === "Enter" || e.key === " ") && !li.classList.contains("empty-bucket")) { e.preventDefault(); openChatters(retentionFilter(Number(li.dataset.ret))); }
});
$("#dlg-filter-clear").addEventListener("click", () => openChatters(null));
$("#all-open").addEventListener("click", () => {
  openChatters(null);
});
$("#dlg-close").addEventListener("click", () => $("#all-dialog").close());
$("#all-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#dlg-search").addEventListener("input", () => { dlgLimit = 200; const c = channels.get(active); if (c) renderDialog(c); });
$("#dlg-more").addEventListener("click", () => { dlgLimit += 200; const c = channels.get(active); if (c) renderDialog(c); });
$("#export").addEventListener("click", (e) => { const b = e.target.closest("[data-export]"); if (b) exportSession(b.dataset.export); });
document.addEventListener("click", (e) => { if (!e.target.closest("#export")) $("#export").open = false; });
$("#vw-close").addEventListener("click", () => { activeViewer = null; render(); });
$("#sample").addEventListener("click", () => add(SAMPLE));
$("#s-search").addEventListener("input", render);
setInterval(render, 500);

for (const name of JSON.parse(localStorage.getItem(STORE) ?? "[]")) add(name, false);
const q = new URLSearchParams(location.search);
if (q.has("sample")) add(SAMPLE);
else if (q.get("c")) add(q.get("c").toLowerCase());
else if (channels.size) show(channels.keys().next().value);
render();
