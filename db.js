const NAME = "chat-pulse";
let dbp = null;

function open() {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("sessions", { keyPath: "id" }).createIndex("channel", "channel");
      d.createObjectStore("messages", { autoIncrement: true }).createIndex("session", "session");
      d.createObjectStore("events", { autoIncrement: true }).createIndex("session", "session");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error);
});
const result = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

export async function save(session, messages, events) {
  const d = await open();
  const tx = d.transaction(["sessions", "messages", "events"], "readwrite");
  tx.objectStore("sessions").put(session);
  const ms = tx.objectStore("messages");
  for (const m of messages) ms.add({ ...m, session: session.id });
  const es = tx.objectStore("events");
  for (const e of events) es.add({ ...e, session: session.id });
  return done(tx);
}

export async function sessions(channel) {
  const d = await open();
  const all = await result(d.transaction("sessions").objectStore("sessions").index("channel").getAll(channel));
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export async function load(id) {
  const d = await open();
  const tx = d.transaction(["messages", "events"]);
  const [messages, events] = await Promise.all([
    result(tx.objectStore("messages").index("session").getAll(id)),
    result(tx.objectStore("events").index("session").getAll(id)),
  ]);
  const byTime = (a, b) => a.t - b.t;
  return { messages: messages.sort(byTime), events: events.sort(byTime) };
}

export async function remove(id) {
  const d = await open();
  const tx = d.transaction(["sessions", "messages", "events"], "readwrite");
  tx.objectStore("sessions").delete(id);
  for (const store of ["messages", "events"]) {
    const idx = tx.objectStore(store).index("session");
    idx.openKeyCursor(IDBKeyRange.only(id)).onsuccess = (e) => {
      const cur = e.target.result;
      if (!cur) return;
      tx.objectStore(store).delete(cur.primaryKey);
      cur.continue();
    };
  }
  return done(tx);
}

export async function clearAll() {
  if (dbp) (await dbp).close();
  dbp = null;
  await result(indexedDB.deleteDatabase(NAME));
}

export async function usage() {
  const est = await navigator.storage?.estimate?.();
  return est?.usage ?? 0;
}
