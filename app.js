import { connect } from "./irc.js";
import { Pulse, WINDOW, BUCKET } from "./pulse.js";
import { simulate } from "./sim.js";

const $ = (s) => document.querySelector(s);
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const dur = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const clock = (t) => new Date(t).toLocaleTimeString("en-GB");
const pct = (n, total) => (total ? `${((n / total) * 100).toFixed(n / total < 0.1 ? 1 : 0)}%` : "0%");
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const emoteUrl = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
const img = (id, name, cls = "") =>
  `<img${cls ? ` class="${cls}"` : ""} src="${emoteUrl(id)}" alt="${esc(name)}" title="${esc(name)}" onerror="this.replaceWith(this.alt)">`;

const SAMPLE = "sample";
const STORE = "chat-pulse:channels";
const STATE_LABEL = { connecting: "connecting", reconnecting: "reconnecting", live: "connected", nochannel: "not found" };

const channels = new Map();
let active = null;
let activeViewer = null;
let shownPlayer = null;
let shownFeed = null;
let feedPaused = false;
let lastSnap = null;
let hoverX = null;
const FEED_MAX = 80;

const feedItem = (m) =>
  `<li${m.first ? ' class="first"' : ""} data-v="${esc(m.user)}"><b style="color:${m.color ?? "#ecedf3"}">${esc(m.name)}</b> ${renderText(m)}</li>`;

function pushFeed(m) {
  if (m.channel !== active || feedPaused) return;
  const ul = $("#feed");
  ul.insertAdjacentHTML("beforeend", feedItem(m));
  while (ul.children.length > FEED_MAX) ul.firstElementChild.remove();
  ul.scrollTop = ul.scrollHeight;
}

function resetFeed() {
  const c = channels.get(active);
  shownFeed = active;
  $("#feed").innerHTML = c ? c.pulse.feed.slice(-FEED_MAX).map(feedItem).join("") : "";
  $("#feed").scrollTop = $("#feed").scrollHeight;
}

const live = connect({
  onMessage: (m) => {
    const c = channels.get(m.channel);
    if (!c) return;
    c.pulse.add(m);
    pushFeed(m);
  },
  onState: (ch, s) => { const c = channels.get(ch); if (c) c.state = s; },
});

const save = () => localStorage.setItem(STORE, JSON.stringify([...channels.keys()].filter((c) => c !== SAMPLE)));

function add(name, select = true) {
  if (!channels.has(name)) {
    const c = { pulse: new Pulse(), state: "connecting", sim: null };
    channels.set(name, c);
    if (name === SAMPLE) c.sim = simulate(SAMPLE, { onMessage: (m) => { c.pulse.add(m); pushFeed(m); }, onState: (_, s) => (c.state = s) });
    else live.join(name);
    save();
  }
  if (select) show(name);
  render();
}

function remove(name) {
  const c = channels.get(name);
  if (!c) return;
  c.sim ? c.sim.close() : live.part(name);
  channels.delete(name);
  save();
  if (active === name) show(channels.keys().next().value ?? null);
  render();
}

function show(name) {
  active = name;
  activeViewer = null;
  const url = new URL(location.href);
  url.search = !name ? "" : name === SAMPLE ? "?sample" : `?c=${name}`;
  history.replaceState(null, "", url);
  render();
}

function renderPlayer() {
  if (shownPlayer === active) return;
  shownPlayer = active;
  const host = location.hostname;
  $("#player").innerHTML =
    active === SAMPLE || !host
      ? `<div class="player-off">${active === SAMPLE ? "The sample chat has no stream." : "Serve over http to embed the stream."}</div>`
      : `<iframe src="https://player.twitch.tv/?channel=${active}&parent=${host}&muted=true" allowfullscreen title="${active} on Twitch"></iframe>`;
}

function drawTimeline(s) {
  const cv = $("#timeline");
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (!w) return;
  if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const max = Math.max(10, ...s.timeline);
  const top = 26;
  const bw = w / WINDOW;
  const grad = g.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, "#185a7d");
  grad.addColorStop(0.6, "#44bce3");
  grad.addColorStop(1, "#3cf0b9");
  const hot = new Set(s.spikes.flatMap((x) => Array.from({ length: x.endI - x.fromI + 1 }, (_, k) => x.fromI + k)));
  g.fillStyle = "#7c8095";
  g.font = "10px 'Fira Code', monospace";
  g.fillText(`${max} / 10s`, 2, 10);
  const hi = hoverX === null ? -1 : Math.floor(hoverX / bw);
  s.timeline.forEach((n, i) => {
    g.globalAlpha = hi >= 0 && i !== hi ? 0.45 : 1;
    const bh = Math.max(n ? 2 : 1, (n / max) * (h - top));
    g.fillStyle = hot.has(i) ? "#f2c94c" : n ? grad : "rgba(255,255,255,0.06)";
    g.beginPath();
    g.roundRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh, 2);
    g.fill();
  });
  g.globalAlpha = 1;
  renderTip(s, hi, bw);
  $("#spikes").innerHTML = s.spikes
    .filter((x) => x.emote)
    .map((x) => `<span class="spike" style="left:${((x.i + 0.5) / WINDOW) * 100}%">${img(x.emote.id, x.emote.name)}<b>${x.n}</b></span>`)
    .join("");
}

function renderTip(s, i, bw) {
  const tip = $("#tl-tip");
  if (i < 0 || i >= WINDOW) return void (tip.hidden = true);
  const from = s.windowStart + i * BUCKET;
  const n = s.timeline[i];
  const spike = s.spikes.find((x) => i >= x.fromI && i <= x.endI);
  tip.innerHTML = `<b>${fmt(n)} message${n === 1 ? "" : "s"}</b><span>${clock(from)} – ${clock(from + BUCKET)}</span>` +
    (spike ? `<span class="tip-spike">spike${spike.emote ? `: ${img(spike.emote.id, spike.emote.name, "inline")} ${esc(spike.emote.name)}` : ""}</span>` : "");
  tip.style.left = `${Math.min(Math.max((i + 0.5) * bw, 70), $("#timeline").clientWidth - 70)}px`;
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
        <span class="dot" data-s="${c.state}"></span><span class="nm">${name === SAMPLE ? "sample chat" : esc(name)}</span>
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
  const s = c.pulse.snapshot(now);
  s.windowStart = (Math.floor(now / BUCKET) - WINDOW + 1) * BUCKET;
  lastSnap = s;
  const label = active === SAMPLE ? "sample chat" : active;
  $("#ch-name").textContent = label;
  $("#ch-state").textContent = STATE_LABEL[c.state];
  $("#ch-state").dataset.s = c.state;
  $("#ch-watch").hidden = active === SAMPLE;
  $("#ch-watch").href = `https://twitch.tv/${active}`;
  $("#ch-elapsed").textContent = s.elapsed ? `tracking for ${dur(s.elapsed)}` : "";

  $("#k-stay").textContent = s.medianStay ? dur(s.medianStay) : "–";
  $("#k-total").textContent = fmt(s.total);
  $("#k-unique").textContent = fmt(s.unique);
  $("#k-rate").textContent = fmt(s.perMin);
  $("#k-mood").innerHTML = s.emotes[0] ? `${img(s.emotes[0].id, s.emotes[0].name, "mood")}<small>${esc(s.emotes[0].name)}</small>` : "–";
  $("#k-active").textContent = fmt(s.active);
  $("#k-fresh").textContent = fmt(s.fresh);
  $("#k-firsts").textContent = fmt(s.firstTimers);

  const top1 = s.top[0]?.count ?? 1;
  $("#leaders").innerHTML = s.top
    .slice(0, 10)
    .map((v, i) => `<li data-v="${esc(v.user)}"${v.user === activeViewer ? ' class="on"' : ""} title="${esc(v.name)}: ${fmt(v.count)} messages · ${pct(v.count, s.total)} of all chat · first seen ${dur(now - v.first)} ago"><span class="rank">${i + 1}</span><span class="who" style="color:${v.color ?? "#ecedf3"}">${esc(v.name)}</span>
      <span class="bar"><i style="width:${(v.count / top1) * 100}%"></i></span><span class="n">${fmt(v.count)}</span><span class="stay">${dur(now - v.first)}</span></li>`)
    .join("") || `<li class="empty">Waiting for chat…</li>`;
  const etop = s.emotes[0]?.n ?? 1;
  const etotal = s.emotes.reduce((a, e) => a + e.n, 0);
  $("#emotes").innerHTML = s.emotes
    .map((e) => `<li title="${esc(e.name)}: ${fmt(e.n)} use${e.n === 1 ? "" : "s"} in the last minute · ${pct(e.n, etotal)} of emotes">${img(e.id, e.name)}<span class="bar"><i style="width:${(e.n / etop) * 100}%"></i></span><span class="n">${fmt(e.n)}</span></li>`)
    .join("") || `<li class="empty">No emotes in the last minute</li>`;
  drawTimeline(s);

  $("#commands-sec").hidden = !s.commands.length;
  $("#commands").innerHTML = s.commands.map(([cmd, n]) => `<span class="chip-tag" title="!${esc(cmd)} typed ${fmt(n)} time${n === 1 ? "" : "s"}">!${esc(cmd)}<b>${fmt(n)}</b></span>`).join("");

  const v = activeViewer && c.pulse.chatters.get(activeViewer);
  $("#viewer").hidden = !v;
  if (v) {
    $("#vw-name").innerHTML = `<span style="color:${v.color ?? "#ecedf3"}">${esc(v.name)}</span>`;
    $("#vw-count").textContent = fmt(v.count);
    $("#vw-stay").textContent = dur(v.last - v.first);
    $("#vw-first").textContent = clock(v.first) + (v.firstMsg ? " · first ever" : "");
    $("#vw-messages").innerHTML = v.messages
      .slice()
      .reverse()
      .map((m) => `<tr><td>${renderText(m)}</td><td>${clock(m.t)}</td></tr>`)
      .join("");
  }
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
for (const id of ["#leaders", "#feed"]) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    activeViewer = activeViewer === b.dataset.v ? null : b.dataset.v;
    render();
    if (activeViewer) $("#viewer").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}
$("#timeline").addEventListener("mousemove", (e) => { hoverX = e.offsetX; if (lastSnap) drawTimeline(lastSnap); });
$("#timeline").addEventListener("mouseleave", () => { hoverX = null; if (lastSnap) drawTimeline(lastSnap); });
$("#feed").addEventListener("mouseenter", () => { feedPaused = true; $("#feed-paused").hidden = false; });
$("#feed").addEventListener("mouseleave", () => { feedPaused = false; $("#feed-paused").hidden = true; resetFeed(); });
$("#vw-close").addEventListener("click", () => { activeViewer = null; render(); });
$("#sample").addEventListener("click", () => add(SAMPLE));
$("#s-search").addEventListener("input", render);
setInterval(render, 1000);

for (const name of JSON.parse(localStorage.getItem(STORE) ?? "[]")) add(name, false);
const q = new URLSearchParams(location.search);
if (q.has("sample")) add(SAMPLE);
else if (q.get("c")) add(q.get("c").toLowerCase());
else if (channels.size) show(channels.keys().next().value);
render();
