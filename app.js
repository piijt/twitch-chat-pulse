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

const easeOut = (t) => 1 - (1 - t) ** 3;
const tweening = new Set();
function setNum(el, v) {
  if (el._target === v) return;
  el._from = el._v ?? v;
  el._target = v;
  el._t0 = performance.now();
  tweening.add(el);
}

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
      li.className = "enter";
      li.innerHTML = skeleton(it);
    }
    patch(li, it, i);
    ul.appendChild(li);
  });
  for (const [k, [li]] of before) if (!keep.has(k)) li.remove();
  for (const li of ul.children) {
    const prev = before.get(li.dataset.k);
    const dy = prev ? prev[1] - li.getBoundingClientRect().top : 0;
    if (dy) li.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 450, easing: "cubic-bezier(.16,1,.3,1)" });
  }
}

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
  $("#leaders").innerHTML = "";
  $("#emotes").innerHTML = "";
  tl.shown = null;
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
  const now = Date.now();
  const cur = Math.floor(now / BUCKET);
  const start = (cur - WINDOW + 1) * BUCKET;
  const target = s.timeline.slice();
  const shift = Math.round((start - s.windowStart) / BUCKET);
  for (let k = 0; k < shift; k++) { target.shift(); target.push(0); }
  target[WINDOW - 1] = c.pulse.buckets.get(cur) ?? 0;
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
  tip.innerHTML = `<b>${fmt(n)} message${n === 1 ? "" : "s"}</b><span>${clock(from)} – ${clock(from + BUCKET)}</span>` +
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
  setNum($("#k-total"), s.total);
  setNum($("#k-unique"), s.unique);
  setNum($("#k-rate"), s.perMin);
  $("#k-mood").innerHTML = s.emotes[0] ? `${img(s.emotes[0].id, s.emotes[0].name, "mood")}<small>${esc(s.emotes[0].name)}</small>` : "–";
  setNum($("#k-active"), s.active);
  setNum($("#k-fresh"), s.fresh);
  setNum($("#k-firsts"), s.firstTimers);

  const top1 = s.top[0]?.count ?? 1;
  syncRows($("#leaders"), s.top.slice(0, 10), (v) => v.user,
    () => `<span class="rank"></span><span class="who"></span><span class="bar"><i></i></span><span class="n"></span><span class="stay"></span>`,
    (li, v, i) => {
      li.dataset.v = v.user;
      li.classList.toggle("on", v.user === activeViewer);
      li.title = `${v.name}: ${fmt(v.count)} messages · ${pct(v.count, s.total)} of all chat · first seen ${dur(now - v.first)} ago`;
      li.children[0].textContent = i + 1;
      li.children[1].textContent = v.name;
      li.children[1].style.color = v.color ?? "#ecedf3";
      li.children[2].firstChild.style.width = `${(v.count / top1) * 100}%`;
      setNum(li.children[3], v.count);
      li.children[4].textContent = dur(now - v.first);
    }, "Waiting for chat…");
  const etop = s.emotes[0]?.n ?? 1;
  const etotal = s.emotes.reduce((a, e) => a + e.n, 0);
  syncRows($("#emotes"), s.emotes, (e) => e.id,
    (e) => `${img(e.id, e.name)}<span class="bar"><i></i></span><span class="n"></span>`,
    (li, e) => {
      li.title = `${e.name}: ${fmt(e.n)} use${e.n === 1 ? "" : "s"} in the last minute · ${pct(e.n, etotal)} of emotes`;
      li.querySelector(".bar i").style.width = `${(e.n / etop) * 100}%`;
      setNum(li.querySelector(".n"), e.n);
    }, "No emotes in the last minute");
  $("#spikes").innerHTML = s.spikes
    .filter((x) => x.emote)
    .map((x) => `<span class="spike" data-i="${x.i}">${img(x.emote.id, x.emote.name)}<b>${x.n}</b></span>`)
    .join("");


  $("#commands-sec").hidden = !s.commands.length;
  $("#commands").innerHTML = s.commands.map(([cmd, n]) => `<span class="chip-tag" title="!${esc(cmd)} typed ${fmt(n)} time${n === 1 ? "" : "s"}">!${esc(cmd)}<b>${fmt(n)}</b></span>`).join("");

  const v = activeViewer && c.pulse.chatters.get(activeViewer);
  $("#viewer").hidden = !v;
  if (v) {
    $("#vw-name").innerHTML = `<span style="color:${v.color ?? "#ecedf3"}">${esc(v.name)}</span>`;
    setNum($("#vw-count"), v.count);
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
$("#timeline").addEventListener("mousemove", (e) => { hoverX = e.offsetX; });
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
