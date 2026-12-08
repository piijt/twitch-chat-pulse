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
const STATES = { connecting: "connecting…", reconnecting: "reconnecting…", live: "live", nochannel: "channel not found" };
const FEED_MAX = 80;

let pulse = new Pulse();
let channel = null;
let sim = null;
let activeViewer = null;
let feedPaused = false;
let lastSnap = null;
let hoverX = null;

const setState = (s) => {
  $("#state").textContent = STATES[s];
  $("#state").dataset.s = s;
};
const onMessage = (m) => {
  if (m.channel !== channel) return;
  pulse.add(m);
  pushFeed(m);
};
const live = connect({ onMessage, onState: (ch, s) => ch === channel && setState(s) });

function start(name) {
  if (channel && channel !== SAMPLE) live.part(channel);
  sim?.close();
  sim = null;
  pulse = new Pulse();
  channel = name;
  activeViewer = null;
  $("#feed").innerHTML = "";
  $("#dash").hidden = false;
  $("#channel-name").textContent = name === SAMPLE ? "sample chat" : `#${name}`;
  $("#channel-name").href = name === SAMPLE ? "#" : `https://twitch.tv/${name}`;
  const url = new URL(location.href);
  url.search = name === SAMPLE ? "?sample" : `?c=${encodeURIComponent(name)}`;
  history.replaceState(null, "", url);
  if (name === SAMPLE) sim = simulate(SAMPLE, { onMessage, onState: (_, s) => setState(s) });
  else live.join(name);
  render();
}

function renderText(m) {
  if (!m.emotes.length) return esc(m.text);
  const ids = new Map(m.emotes.map((e) => [e.name, e.id]));
  return m.text.split(" ").map((w) => (ids.has(w) ? img(ids.get(w), w, "inline") : esc(w))).join(" ");
}

const feedItem = (m) =>
  `<li${m.first ? ' class="first"' : ""} data-v="${esc(m.user)}"><b style="color:${m.color ?? "#ecedf3"}">${esc(m.name)}</b> ${renderText(m)}</li>`;

function pushFeed(m) {
  if (feedPaused) return;
  const ul = $("#feed");
  ul.insertAdjacentHTML("beforeend", feedItem(m));
  while (ul.children.length > FEED_MAX) ul.firstElementChild.remove();
  ul.scrollTop = ul.scrollHeight;
}

function resetFeed() {
  $("#feed").innerHTML = pulse.feed.slice(-FEED_MAX).map(feedItem).join("");
  $("#feed").scrollTop = $("#feed").scrollHeight;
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
  const bw = w / WINDOW;
  const grad = g.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, "#185a7d");
  grad.addColorStop(0.6, "#44bce3");
  grad.addColorStop(1, "#3cf0b9");
  const hot = new Set(s.spikes.flatMap((x) => Array.from({ length: x.endI - x.fromI + 1 }, (_, k) => x.fromI + k)));
  const hi = hoverX === null ? -1 : Math.floor(hoverX / bw);
  s.timeline.forEach((n, i) => {
    const bh = Math.max(n ? 2 : 1, (n / max) * (h - 18));
    g.fillStyle = hot.has(i) ? "#f2c94c" : n ? grad : "rgba(255,255,255,0.06)";
    g.globalAlpha = hi >= 0 && i !== hi ? 0.45 : 1;
    g.beginPath();
    g.roundRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh, 2);
    g.fill();
  });
  g.globalAlpha = 1;
  g.fillStyle = "#7c8095";
  g.font = "10px 'Fira Code', monospace";
  g.fillText(`${max} / 10s`, 4, 10);
  $("#spikes").innerHTML = s.spikes
    .map((x) => `<span class="spike" style="left:${((x.i + 0.5) / WINDOW) * 100}%">${x.emote ? img(x.emote.id, x.emote.name) : ""}<b>${x.n}</b></span>`)
    .join("");
  renderTip(s, hi, bw);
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

function render() {
  if (!channel) return;
  const now = Date.now();
  const s = pulse.snapshot(now);
  s.windowStart = (Math.floor(now / BUCKET) - WINDOW + 1) * BUCKET;
  lastSnap = s;
  $("#perMin").textContent = fmt(s.perMin);
  $("#total").textContent = fmt(s.total);
  $("#unique").textContent = fmt(s.unique);
  $("#active").textContent = fmt(s.active);
  $("#fresh").textContent = fmt(s.fresh);
  $("#firstTimers").textContent = fmt(s.firstTimers);
  $("#stay").textContent = s.medianStay ? dur(s.medianStay) : "–";
  $("#elapsed").textContent = s.elapsed ? `watching for ${dur(s.elapsed)}` : "";
  drawTimeline(s);

  const top = s.top[0]?.count ?? 1;
  $("#leaders").innerHTML = s.top
    .slice(0, 10)
    .map((c, i) => `<li data-v="${esc(c.user)}"${c.user === activeViewer ? ' class="on"' : ""} title="${esc(c.name)}: ${fmt(c.count)} messages · ${pct(c.count, s.total)} of all chat · first seen ${dur(now - c.first)} ago"><span class="rank">${i + 1}</span><span class="who" style="color:${c.color ?? "#ecedf3"}">${esc(c.name)}</span>
      <span class="bar"><i style="width:${(c.count / top) * 100}%"></i></span><span class="n">${fmt(c.count)}</span><span class="stay">${dur(now - c.first)}</span></li>`)
    .join("") || `<li class="empty">waiting for chat…</li>`;

  const etop = s.emotes[0]?.n ?? 1;
  const etotal = s.emotes.reduce((a, e) => a + e.n, 0);
  $("#emotes").innerHTML = s.emotes
    .map((e) => `<li title="${esc(e.name)}: ${fmt(e.n)} use${e.n === 1 ? "" : "s"} in the last minute · ${pct(e.n, etotal)} of emotes">${img(e.id, e.name)}<span class="bar"><i style="width:${(e.n / etop) * 100}%"></i></span><span class="n">${fmt(e.n)}</span></li>`)
    .join("") || `<li class="empty">no emotes in the last minute</li>`;

  $("#commands-sec").hidden = !s.commands.length;
  $("#commands").innerHTML = s.commands.map(([cmd, n]) => `<span class="chip-tag" title="!${esc(cmd)} typed ${fmt(n)} time${n === 1 ? "" : "s"}">!${esc(cmd)}<b>${fmt(n)}</b></span>`).join("");

  const v = activeViewer && pulse.chatters.get(activeViewer);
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

$("#join").addEventListener("submit", (e) => {
  e.preventDefault();
  const c = $("#channel").value.trim().replace(/^.*twitch\.tv\//, "").replace(/^#/, "").replace(/\/.*$/, "").toLowerCase();
  if (/^[a-z0-9_]{2,25}$/.test(c)) start(c);
});
$("#sample").addEventListener("click", () => start(SAMPLE));
for (const id of ["#leaders", "#feed"]) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    activeViewer = activeViewer === b.dataset.v ? null : b.dataset.v;
    render();
    if (activeViewer) $("#viewer").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}
$("#timeline").addEventListener("mousemove", (e) => {
  hoverX = e.offsetX;
  if (lastSnap) drawTimeline(lastSnap);
});
$("#timeline").addEventListener("mouseleave", () => {
  hoverX = null;
  if (lastSnap) drawTimeline(lastSnap);
});
$("#feed").addEventListener("mouseenter", () => { feedPaused = true; $("#feed-paused").hidden = false; });
$("#feed").addEventListener("mouseleave", () => { feedPaused = false; $("#feed-paused").hidden = true; resetFeed(); });
$("#vw-close").addEventListener("click", () => { activeViewer = null; render(); });
setInterval(render, 1000);

const q = new URLSearchParams(location.search);
if (q.has("sample")) start(SAMPLE);
else if (q.get("c")) { $("#channel").value = q.get("c"); start(q.get("c").toLowerCase()); }
