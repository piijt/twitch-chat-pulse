import { connect } from "./irc.js";
import { Pulse, BUCKET, WINDOW } from "./pulse.js";
import { simulate } from "./sim.js";

const $ = (s) => document.querySelector(s);
const fmt = (n) => n.toLocaleString("en-US");
const dur = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const emoteUrl = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
const img = (id, name, cls = "") => `<img${cls ? ` class="${cls}"` : ""} src="${emoteUrl(id)}" alt="${esc(name)}" title="${esc(name)}" onerror="this.replaceWith(this.alt)">`;
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const pulse = new Pulse();
let conn = null;
let feed = [];
const STATES = {
  connecting: "connecting…", reconnecting: "reconnecting…", live: "live", nochannel: "channel not found or offline chat",
};

function start(channel) {
  conn?.close();
  pulse.reset();
  feed = [];
  render();
  const sample = channel === "?sample";
  $("#dash").hidden = false;
  $("#channel-name").textContent = sample ? "sample chat" : `#${channel}`;
  $("#channel-name").href = sample ? "#" : `https://twitch.tv/${channel}`;
  const url = new URL(location.href);
  url.search = sample ? "?sample" : `?c=${encodeURIComponent(channel)}`;
  history.replaceState(null, "", url);
  const handlers = {
    onMessage: (m) => {
      pulse.add(m);
      feed.push(m);
      if (feed.length > 40) feed.shift();
    },
    onState: (s) => {
      $("#state").textContent = STATES[s];
      $("#state").dataset.s = s;
    },
  };
  conn = sample ? simulate(handlers) : connect(channel, handlers);
}

function drawTimeline(s) {
  const cv = $("#timeline");
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const max = Math.max(10, ...s.timeline);
  const bw = w / WINDOW;
  const grad = g.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, "#185a7d");
  grad.addColorStop(0.6, "#44bce3");
  grad.addColorStop(1, "#3cf0b9");
  const spikeAt = new Set(s.spikes.flatMap((x) => Array.from({ length: x.endI - x.fromI + 1 }, (_, k) => x.fromI + k)));
  s.timeline.forEach((n, i) => {
    const bh = Math.max(n ? 2 : 1, (n / max) * (h - 18));
    g.fillStyle = spikeAt.has(i) ? "#f2c94c" : n ? grad : "rgba(255,255,255,0.06)";
    g.beginPath();
    g.roundRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh, 2);
    g.fill();
  });
  g.fillStyle = "#7c8095";
  g.font = "10px 'Fira Code', monospace";
  g.fillText(`${max} / 10s`, 4, 10);
  $("#spikes").innerHTML = s.spikes
    .map((x) => `<span class="spike" style="left:${((x.i + 0.5) / WINDOW) * 100}%">${x.emote ? img(x.emote.id, x.emote.name) : ""}<b>${x.n}</b></span>`)
    .join("");
}

function render() {
  const now = Date.now();
  const s = pulse.snapshot(now);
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
    .map((c, i) => `<li><span class="rank">${i + 1}</span><span class="who" style="color:${c.color ?? "#ecedf3"}">${esc(c.name)}</span>
      <span class="bar"><i style="width:${(c.count / top) * 100}%"></i></span><span class="n">${fmt(c.count)}</span><span class="stay">${dur(now - c.first)}</span></li>`)
    .join("") || `<li class="empty">waiting for chat…</li>`;

  const etop = s.emotes[0]?.n ?? 1;
  $("#emotes").innerHTML = s.emotes
    .map((e) => `<li title="${esc(e.name)}">${img(e.id, e.name)}<span class="bar"><i style="width:${(e.n / etop) * 100}%"></i></span><span class="n">${fmt(e.n)}</span></li>`)
    .join("") || `<li class="empty">no emotes in the last minute</li>`;

  $("#feed").innerHTML = feed
    .slice(-14)
    .map((m) => `<li${m.first ? ' class="first"' : ""}><b style="color:${m.color ?? "#ecedf3"}">${esc(m.name)}</b> ${renderText(m)}</li>`)
    .join("");
}

function renderText(m) {
  if (!m.emotes.length) return esc(m.text);
  const names = new Map(m.emotes.map((e) => [e.name, e.id]));
  return m.text.split(" ").map((w) => (names.has(w) ? img(names.get(w), w, "inline") : esc(w))).join(" ");
}

$("#join").addEventListener("submit", (e) => {
  e.preventDefault();
  const c = $("#channel").value.trim().replace(/^.*twitch\.tv\//, "").replace(/^#/, "").toLowerCase();
  if (/^[a-z0-9_]{2,25}$/.test(c)) start(c);
});
$("#sample").addEventListener("click", () => start("?sample"));
setInterval(render, 1000);

const q = new URLSearchParams(location.search);
if (q.has("sample")) start("?sample");
else if (q.get("c")) { $("#channel").value = q.get("c"); start(q.get("c").toLowerCase()); }
