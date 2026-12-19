/* Gesture HCI — client. No static imports: every heavy library is loaded on demand from this origin,
   so a failure in one feature can never break navigation or the rest of the app. */
"use strict";
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
const safe = fn => (...a) => { try { const r = fn(...a); if (r && r.catch) r.catch(e => console.error(e)); return r; } catch (e) { console.error(e); } };

/* ---------- Settings (non-sensitive, stored locally) ---------- */
const settings = { cooldown: 1000, autoStop: true, skeleton: true, maxSize: 209715200 };
try { Object.assign(settings, JSON.parse(localStorage.getItem("ghci-settings") || "{}")); } catch {}
function saveSettings() { try { localStorage.setItem("ghci-settings", JSON.stringify(settings)); } catch {} }

/* ---------- UI helpers ---------- */
function showToast(msg, ms = 2800) {
  document.querySelector(".toast-message")?.remove();
  const el = document.createElement("div"); el.className = "toast-message"; el.setAttribute("role", "status"); el.textContent = msg;
  document.body.append(el); setTimeout(() => el.remove(), ms);
}
function setStatus(m) { const el = $("statusText"); if (el) el.textContent = m; }
function setBadge(m, live) { const b = $("connectionBadge"); b.textContent = m; b.classList.toggle("live", !!live); }
function prettySize(n) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`; }
const counts = { sent: 0, received: 0, gesture: 0, voice: 0 };
const ACTIVITY_LISTS = ["activityList", "filesActivityList"];   // Dashboard + Files view show the same activity
let currentView = "dashboard";
function addActivity(kind, title, detail, node) {
  if (kind in counts) { counts[kind]++; const m = $(kind + "Metric"); if (m) m.textContent = counts[kind]; }
  for (const id of ACTIVITY_LISTS) {
    const list = $(id); if (!list) continue;
    list.querySelector(".activity-empty")?.remove();
    const row = document.createElement("div"); row.className = "activity-item";
    const a = document.createElement("span"); a.textContent = title;
    const b = document.createElement("small"); if (node) b.append(node.cloneNode(true)); else b.textContent = detail || "";
    row.append(a, b); list.prepend(row);
    while (list.children.length > 60) list.lastChild.remove();
  }
  const n = $("activityList").children.length;
  $("transferCount").textContent = `${n} item(s)`;
  const fc = $("filesActivityCount"); if (fc) fc.textContent = `${n} item(s)`;
  if (kind === "sent" || kind === "received") markUnread();
}
/* Small dot on the Files/Dashboard tabs when a transfer finishes while you are looking at another section. */
function markUnread() {
  for (const t of ["dashboard", "files"]) {
    if (currentView === t) continue;
    document.querySelector(`.nav-item[data-target="${t}"]`)?.classList.add("unread");
  }
}
function clearActivityLists() {
  for (const id of ACTIVITY_LISTS) {
    const l = $(id); if (!l) continue;
    l.replaceChildren(); const e = document.createElement("div"); e.className = "activity-empty"; e.textContent = "Cleared."; l.append(e);
  }
}

/* ---------- Navigation (runs first; independent of every other feature) ---------- */
const VIEWS = ["dashboard", "files", "camera", "presentation", "voice", "settings", "security", "help"];
function showView(id) {
  if (!VIEWS.includes(id)) id = "dashboard";
  currentView = id;
  VIEWS.forEach(v => { const el = $(v); if (el) el.hidden = v !== id; });
  document.querySelectorAll(".nav-item").forEach(b => {
    const active = b.dataset.target === id; b.classList.toggle("active", active); if (active) b.classList.remove("unread");
    if (active) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  if (location.hash.slice(1) !== id) history.replaceState(null, "", "#" + id);
  window.scrollTo({ top: 0 });
  if (id === "presentation" && currentPdf) renderPdfPage(pdfPage);
}
function enterWorkspace(view) {
  $("entryScreen").hidden = true; $("appWorkspace").hidden = false; showView(view || "dashboard");
}
document.querySelectorAll(".nav-item").forEach(b => b.addEventListener("click", () => showView(b.dataset.target)));
document.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => showView(b.dataset.go)));
on("topHelpBtn", "click", () => { if ($("appWorkspace").hidden) enterWorkspace("help"); else showView("help"); });
window.addEventListener("hashchange", () => { const h = location.hash.slice(1); if (VIEWS.includes(h) && !$("appWorkspace").hidden) showView(h); });

/* ---------- Room codes ---------- */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function randomCode(len = 8) {
  const a = new Uint32Array(len); crypto.getRandomValues(a);
  return [...a].map(n => ALPHABET[n % ALPHABET.length]).join("");
}
const cleanCode = s => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
function codeFromText(text) { const m = /join=([A-Za-z0-9-]+)/.exec(text); return cleanCode(m ? m[1] : text); }

/* ---------- Signalling + WebRTC ---------- */
const socket = typeof io === "function" ? io({ transports: ["websocket", "polling"] }) : null;
const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
let room = null, isOwner = false, roomLocked = false;
const peers = new Map();
const sha256Hex = async buf => [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map(b => b.toString(16).padStart(2, "0")).join("");

async function connectionCode(pc) {
  const fp = sdp => (sdp?.match(/a=fingerprint:\S+ [0-9A-F:]+/gi) || []).map(s => s.split(" ")[1].toUpperCase());
  const all = [...fp(pc.localDescription?.sdp), ...fp(pc.remoteDescription?.sdp)].sort().join("|");
  if (!all) return null;
  const hex = await sha256Hex(new TextEncoder().encode(all));
  return hex.slice(0, 12).toUpperCase().match(/.{4}/g).join("-");
}
function updatePeers() {
  $("peerCount").textContent = peers.size;
  $("peerList").replaceChildren();
  let code = null;
  for (const entry of peers.values()) {
    const chip = document.createElement("span"); chip.className = "peer-chip";
    const ready = entry.channel?.readyState === "open";
    chip.textContent = `${entry.label} · ${ready ? "ready" : "connecting"}`;
    $("peerList").append(chip); if (ready && entry.code) code = entry.code;
  }
  $("fingerprintBox").textContent = code ? `Security code: ${code}` : "Not connected yet";
  if (room) setBadge(peers.size ? "Room connected" : "Waiting for devices", true);
  const ready = [...peers.values()].some(p => p.channel?.readyState === "open");
  $("sendFolderBtn").disabled = !files.length || !ready;
  updateSelected();
}
function makePeer(id, initiator) {
  if (peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection(rtcConfig);
  const entry = { pc, channel: null, label: `Device ${peers.size + 1}`, code: null, pending: [] };
  peers.set(id, entry);
  pc.onicecandidate = e => { if (e.candidate) socket.emit("ice-candidate", { to: id, payload: e.candidate }); };
  pc.onconnectionstatechange = () => { if (["failed", "closed"].includes(pc.connectionState)) dropPeer(id); else updatePeers(); };
  pc.ondatachannel = e => attachChannel(id, e.channel);
  if (initiator) attachChannel(id, pc.createDataChannel("gesture-hci", { ordered: true }));
  updatePeers(); return entry;
}
function attachChannel(id, ch) {
  const entry = peers.get(id); if (!entry) return;
  entry.channel = ch; ch.binaryType = "arraybuffer";
  ch.onopen = async () => { entry.code = await connectionCode(entry.pc).catch(() => null); updatePeers(); showToast("Device connected 🔒 Compare the security code in Privacy & Security"); };
  ch.onclose = updatePeers;
  ch.onmessage = e => handleData(id, e.data);
}
function dropPeer(id) {
  const e = peers.get(id); if (e) try { e.pc.close(); } catch {}
  peers.delete(id);
  for (const [tid, p] of pendingTransfers) if (p.peerId === id) p.resolve(false);
  for (const [tid, s] of receiveState) if (s.peerId === id) receiveState.delete(tid);
  updatePeers();
}
async function startOffer(id) {
  const e = makePeer(id, true);
  await e.pc.setLocalDescription(await e.pc.createOffer());
  socket.emit("offer", { to: id, payload: e.pc.localDescription });
}
async function flushCandidates(e) { for (const c of e.pending.splice(0)) await e.pc.addIceCandidate(c).catch(() => {}); }
function updateLockUi() {
  const b = $("lockRoomBtn"); b.disabled = !room || !isOwner;
  b.textContent = roomLocked ? "Unlock room" : "Lock room";
  $("roomChip").hidden = !room; $("roomChip").textContent = room ? `Room ${room}${roomLocked ? " 🔒" : ""}` : "";
}
function leaveRoom() {
  socket?.emit("leave-room");
  for (const id of [...peers.keys()]) dropPeer(id);
  room = null; isOwner = false; roomLocked = false;
  $("joinBtn").disabled = false; $("leaveBtn").disabled = true;
  setBadge("Not connected"); setStatus("You are not in a room."); updateLockUi(); updatePeers();
}
function joinRoom(code) {
  code = cleanCode(code);
  if (code.length < 4) { setStatus("Enter a room code of at least 4 characters."); $("entryHint").textContent = "Enter a room code of at least 4 characters."; return false; }
  if (!socket) { setStatus("Cannot reach the server."); return false; }
  room = code; socket.emit("join-room", code); return true;
}
if (socket) {
  socket.on("connect", () => { if (room) socket.emit("join-room", room); });
  socket.on("room-joined", async d => {
    room = d.room; isOwner = !!d.owner; roomLocked = !!d.locked;
    $("roomCode").value = room; $("joinBtn").disabled = true; $("leaveBtn").disabled = false;
    setStatus(`Joined ${room}. Waiting for devices…`); setBadge("Room connected", true); updateLockUi();
    if (!$("entryScreen").hidden) { enterWorkspace("dashboard"); showToast("Joined room — your files stay on your devices 💜"); }
    for (const id of d.peers || []) await startOffer(id);
    updatePeers();
  });
  socket.on("room-lock", d => { roomLocked = !!d.locked; updateLockUi(); showToast(roomLocked ? "Room locked" : "Room unlocked"); });
  socket.on("peer-joined", () => setStatus("A device joined. Establishing a direct, encrypted connection…"));
  socket.on("offer", async m => {
    try {
      const e = makePeer(m.from, false);
      await e.pc.setRemoteDescription(m.payload);
      await e.pc.setLocalDescription(await e.pc.createAnswer());
      socket.emit("answer", { to: m.from, payload: e.pc.localDescription }); await flushCandidates(e);
    } catch (err) { console.error(err); setStatus("Could not connect to a device. Please rejoin the room."); }
  });
  socket.on("answer", async m => { const e = peers.get(m.from); if (!e) return; try { await e.pc.setRemoteDescription(m.payload); await flushCandidates(e); } catch (err) { console.error(err); } });
  socket.on("ice-candidate", async m => {
    const e = peers.get(m.from); if (!e) return;
    try { if (e.pc.remoteDescription) await e.pc.addIceCandidate(m.payload); else e.pending.push(m.payload); } catch {}
  });
  socket.on("peer-left", ({ peerId }) => { dropPeer(peerId); setStatus("A device left the room."); });
  socket.on("app-error", msg => { room = $("joinBtn").disabled ? room : null; setStatus(msg); $("entryHint").textContent = msg; showToast(msg); });
  socket.on("disconnect", () => { setBadge("Reconnecting…"); setStatus("Connection to server lost. Reconnecting…"); });
}
on("joinBtn", "click", () => joinRoom($("roomCode").value));
on("leaveBtn", "click", () => { leaveRoom(); showToast("You left the room"); });
on("createRoomBtn", "click", () => { const c = randomCode(); $("roomCode").value = c; setStatus("Private room code generated. Press Join, then share the code or QR."); });
on("lockRoomBtn", "click", () => socket?.emit("lock-room", !roomLocked));
on("entryJoinBtn", "click", () => joinRoom($("entryRoomCode").value));
on("entryCreateBtn", "click", () => { const c = randomCode(); $("entryRoomCode").value = c; joinRoom(c); });
on("entrySoloBtn", "click", () => { enterWorkspace("presentation"); showToast("Presentation mode — no room needed"); });
on("entryRoomCode", "keydown", e => { if (e.key === "Enter") joinRoom($("entryRoomCode").value); });
on("showQrBtn", "click", () => {
  const code = cleanCode($("roomCode").value);
  if (!code) { setStatus("Generate or enter a room code first."); return; }
  const box = $("qrBox"); box.hidden = false; box.replaceChildren();
  const img = new Image(); img.alt = `QR code to join room ${code}`; img.width = 240; img.height = 240;
  img.onerror = () => { box.textContent = `QR failed. Use the code: ${code}`; };
  img.src = "/api/qr?text=" + encodeURIComponent(`${location.origin}/#join=${code}`);
  box.append(img); setStatus("Scan this QR with the other device to join.");
});
let qrStream = null;
on("scanQrBtn", "click", async () => {
  if (!("BarcodeDetector" in window)) { setStatus("QR scanning is not supported in this browser. Type the room code instead."); return; }
  try {
    const v = $("qrCamera"); qrStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    v.srcObject = qrStream; v.hidden = false; await v.play();
    const det = new BarcodeDetector({ formats: ["qr_code"] });
    const scan = async () => {
      if (!qrStream) return;
      try { const r = await det.detect(v); if (r.length) { $("roomCode").value = codeFromText(r[0].rawValue); stopQr(); setStatus("QR scanned. Press Join."); return; } } catch {}
      requestAnimationFrame(scan);
    }; scan();
  } catch { setStatus("Could not start QR scanner. Check camera permission."); }
});
function stopQr() { qrStream?.getTracks().forEach(t => t.stop()); qrStream = null; $("qrCamera").hidden = true; }

/* ---------- Files ---------- */
let files = [], selectedIndex = -1, folderFiles = [];
function renderFiles() {
  const q = $("searchInput").value.toLowerCase(), list = $("fileList");
  const visible = files.map((file, index) => ({ file, index })).filter(x => (x.file.webkitRelativePath || x.file.name).toLowerCase().includes(q));
  list.replaceChildren(); $("fileCount").textContent = `${files.length} file(s)`;
  if (!visible.length) {
    const e = document.createElement("div"); e.className = "empty-state";
    const ic = document.createElement("span"); ic.className = "empty-icon"; ic.textContent = "▤";
    const b = document.createElement("b"); b.textContent = files.length ? "No matching files" : "Your files will appear here";
    const s = document.createElement("span"); s.textContent = files.length ? "Change your search." : "Choose a folder or select files to get started.";
    e.append(ic, b, s); list.append(e);
  }
  for (const { file, index } of visible) {
    const row = document.createElement("button"); row.type = "button"; row.className = "file-row" + (index === selectedIndex ? " active" : "");
    const meta = document.createElement("span"); meta.className = "file-meta";
    const n = document.createElement("span"); n.className = "file-name"; n.textContent = file.webkitRelativePath || file.name;
    const s = document.createElement("span"); s.className = "file-size"; s.textContent = prettySize(file.size);
    meta.append(n, s); row.append(meta); row.addEventListener("click", () => selectFile(index)); list.append(row);
  }
  updateSelected();
}
function selectFile(i) { if (i < 0 || i >= files.length) return; selectedIndex = i; renderFiles(); $("fileList").querySelector(".active")?.scrollIntoView({ block: "nearest" }); }
function updateSelected() {
  const f = files[selectedIndex];
  $("selectedName").textContent = f ? `${f.name} (${prettySize(f.size)})` : "No file selected";
  $("sendBtn").disabled = !f || ![...peers.values()].some(p => p.channel?.readyState === "open");
}
function addFiles(list) {
  const known = new Set(files.map(f => `${f.webkitRelativePath || f.name}:${f.size}:${f.lastModified}`));
  for (const f of list) if (!known.has(`${f.webkitRelativePath || f.name}:${f.size}:${f.lastModified}`)) files.push(f);
  files.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name));
  if (files.length && selectedIndex < 0) selectedIndex = 0;
  $("folderHint").textContent = `${files.length} file(s) ready. Pick one and press Send.`; renderFiles();
}
on("filesBtn", "click", () => $("fileInput").click());
on("folderBtn", "click", () => $("folderInput").click());
on("folderInput", "change", e => { folderFiles = [...e.target.files]; addFiles(folderFiles); e.target.value = ""; });
on("fileInput", "change", e => { addFiles(e.target.files); e.target.value = ""; });
on("searchInput", "input", renderFiles);
on("sendBtn", "click", () => sendSelected());
on("sendFolderBtn", "click", () => sendFolderArchive());

/* ---------- Transfer with receiver approval + SHA-256 integrity ---------- */
const CHUNK = 48 * 1024;
const pendingTransfers = new Map(), approved = new Map(), receiveState = new Map(), downloadUrls = [];
const cleanName = n => String(n || "file").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "file";
const cleanPath = p => String(p || "").split("/").map(cleanName).filter(s => s && s !== "." && s !== "..").join("/").slice(0, 240);
function progress(frac) { const p = $("transferProgress"); p.hidden = frac == null || frac >= 1; if (frac != null) $("transferBar").style.width = Math.round(frac * 100) + "%"; }
async function sendSelected() {
  const file = files[selectedIndex]; if (!file) return;
  if (file.size > settings.maxSize) { showToast(`File is larger than your ${prettySize(settings.maxSize)} limit (Settings).`); return; }
  const ready = [...peers.entries()].filter(([, p]) => p.channel?.readyState === "open");
  if (!ready.length) { setStatus("No connected device yet."); showToast("Connect a device first"); return; }
  const buffer = await file.arrayBuffer(); const hash = await sha256Hex(buffer);
  let okCount = 0;
  for (const [id, entry] of ready) {
    const transferId = crypto.randomUUID();
    const req = { type: "file-request", transferId, name: cleanName(file.name), relativePath: cleanPath(file.webkitRelativePath || file.name), size: file.size, mime: file.type || "application/octet-stream" };
    setStatus(`Waiting for ${entry.label} to accept ${file.name}…`);
    const accepted = await new Promise(resolve => {
      const t = setTimeout(() => { pendingTransfers.delete(transferId); resolve(false); }, 60000);
      pendingTransfers.set(transferId, { peerId: id, resolve: v => { clearTimeout(t); pendingTransfers.delete(transferId); resolve(v); } });
      try { entry.channel.send(JSON.stringify(req)); } catch { pendingTransfers.get(transferId)?.resolve(false); }
    });
    if (!accepted) { showToast(`${entry.label} declined or did not answer`); continue; }
    try {
      entry.channel.send(JSON.stringify({ ...req, type: "file-start", sha256: hash }));
      for (let off = 0; off < file.size; off += CHUNK) {
        while (entry.channel.bufferedAmount > 1048576) await sleep(30);
        entry.channel.send(buffer.slice(off, Math.min(off + CHUNK, file.size))); progress(off / file.size);
      }
      entry.channel.send(JSON.stringify({ type: "file-end", transferId })); okCount++;
    } catch (e) { console.error(e); showToast("Transfer interrupted"); }
  }
  progress(null);
  if (okCount) { addActivity("sent", `Sent ${file.name}`, `${okCount} device(s) · ${prettySize(file.size)}`); setStatus("File shared successfully."); showToast("File shared successfully! 💜"); }
}
async function sendFolderArchive() {
  const src = folderFiles.length ? folderFiles : files;
  if (!src.length) { showToast("Choose a folder first"); return; }
  try {
    setStatus("Preparing ZIP…"); await loadScript("/vendor/jszip/jszip.min.js");
    const zip = new window.JSZip(); for (const f of src) zip.file(cleanPath(f.webkitRelativePath || f.name), f);
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 4 } });
    const archive = new File([blob], `shared-folder-${Date.now()}.zip`, { type: "application/zip" });
    files.push(archive); selectedIndex = files.length - 1; renderFiles(); await sendSelected();
  } catch (e) { console.error(e); setStatus("Could not create ZIP."); showToast("Could not create ZIP"); }
}
const approvalQueue = [];
function askApproval(msg) {
  return new Promise(resolve => {
    approvalQueue.push({ msg, resolve }); if (approvalQueue.length === 1) nextApproval();
  });
}
function nextApproval() {
  const item = approvalQueue[0]; if (!item) return;
  $("approveText").textContent = `${item.msg.name} — ${prettySize(item.msg.size)}`;
  const dlg = $("approveDialog"), done = v => { dlg.close(); approvalQueue.shift().resolve(v); nextApproval(); };
  $("acceptBtn").onclick = () => done(true); $("declineBtn").onclick = () => done(false);
  dlg.oncancel = e => { e.preventDefault(); done(false); };
  if (!dlg.open) dlg.showModal();
}
async function handleData(peerId, data) {
  const entry = peers.get(peerId); if (!entry) return;
  if (typeof data === "string") {
    if (data.length > 4096) return;
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m.type === "file-request") {
      const size = Number(m.size);
      if (!Number.isFinite(size) || size < 0 || size > settings.maxSize || typeof m.transferId !== "string") { entry.channel.send(JSON.stringify({ type: "file-response", transferId: m.transferId, accepted: false })); return; }
      const info = { name: cleanName(m.name), relativePath: cleanPath(m.relativePath) || cleanName(m.name), size, mime: String(m.mime || "application/octet-stream").slice(0, 100), peerId };
      showToast(`${entry.label} wants to send a file`);
      const ok = await askApproval(info);
      if (ok) approved.set(m.transferId, info);
      try { entry.channel.send(JSON.stringify({ type: "file-response", transferId: m.transferId, accepted: ok })); } catch {}
      setStatus(ok ? `Accepted ${info.name}. Receiving…` : `Declined ${info.name}.`); return;
    }
    if (m.type === "file-response") { const p = pendingTransfers.get(m.transferId); if (p && p.peerId === peerId) p.resolve(!!m.accepted); return; }
    if (m.type === "file-start") {
      const info = approved.get(m.transferId);
      if (!info || info.peerId !== peerId) return;                       // never accept data that was not approved
      approved.delete(m.transferId);
      receiveState.set(m.transferId, { ...info, id: m.transferId, sha256: String(m.sha256 || ""), chunks: [], received: 0 }); return;
    }
    if (m.type === "file-end") {
      const st = receiveState.get(m.transferId); if (!st || st.peerId !== peerId) return;
      receiveState.delete(m.transferId); progress(null);
      const blob = new Blob(st.chunks, { type: "application/octet-stream" });
      const hash = st.received === st.size ? await sha256Hex(await blob.arrayBuffer()) : "";
      if (!hash || hash !== st.sha256) { showToast("⚠️ File failed the integrity check and was discarded"); addActivity("", `Rejected ${st.name}`, "Integrity check failed"); return; }
      const url = URL.createObjectURL(blob); downloadUrls.push(url);
      const a = document.createElement("a"); a.href = url; a.download = st.name; a.textContent = "Download ✓ verified";
      addActivity("received", `Received ${st.relativePath}`, "", a); showToast("File received and verified! 💜 Open Files or Dashboard → Activity to download it", 6000); setStatus(`Received ${st.name}. Download it from Activity.`);
    }
  } else {
    for (const st of receiveState.values()) if (st.peerId === peerId) {
      st.received += data.byteLength;
      if (st.received > st.size) { receiveState.delete(st.id); showToast("Transfer aborted: more data than approved"); return; }
      st.chunks.push(data); progress(st.received / st.size); break;
    }
  }
}

/* ---------- Library loading (self-hosted) ---------- */
const scriptCache = {};
function loadScript(src) {
  return scriptCache[src] ||= new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Failed to load " + src)); document.head.append(s); });
}

/* ---------- Camera + hand tracking ---------- */
let cameraStream = null, landmarker = null, gestureEnabled = false, presenting = false, detectTimer = null, lastVideoTime = -1, boost = 1;
const focus = { x: .5, y: .5 }; let missFrames = 0; const cropCanvas = document.createElement("canvas");
const CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function fingersUp(lm) { return [[8,6],[12,10],[16,14],[20,18]].map(([t, p]) => d2(lm[0], lm[t]) > d2(lm[0], lm[p]) * 1.08); }
/* All thresholds are relative to palm size, so recognition does not depend on how far away you stand. */
function classify(lm) {
  const palm = d2(lm[0], lm[9]) || 0.01, up = fingersUp(lm), n = up.filter(Boolean).length;
  const thumbSpan = d2(lm[4], lm[2]) / palm, dy = (lm[4].y - lm[2].y) / palm, dx = (lm[4].x - lm[2].x) / palm;
  if (d2(lm[4], lm[8]) / palm < 0.28) return "pinch";
  if (n === 4 && thumbSpan > 0.5) return "open";
  if (n === 1 && up[0]) return "point";
  if (up[0] && up[1] && !up[2]) return "victory"; // NEXT slide: V-sign (index + middle up)
  if (n === 3 && up[0] && up[1] && up[2]) return "three";      // NEXT slide: index + middle + ring up, pinky folded
  if (n === 2 && up[0] && up[3] && !up[1] && !up[2]) return "horns"; // PREVIOUS slide: index + pinky up, middle + ring folded
  if (n <= 3 && thumbSpan > 0.45 && Math.abs(dy) > Math.abs(dx) * .85 && Math.abs(dy) > 0.25) return dy < 0 ? "thumbsUp" : "thumbsDown";
  if (n === 0) return "fist";
  return "none";
}
function cameraErrorMessage(e) {
  if (!window.isSecureContext) return "The camera needs HTTPS or localhost. Open this app at https://… or http://localhost:3000.";
  if (!navigator.mediaDevices?.getUserMedia) return "This browser does not support camera access.";
  switch (e?.name) {
    case "NotAllowedError": case "SecurityError": return "Camera permission was blocked. Click the lock icon in the address bar, allow the camera, then press Start camera again.";
    case "NotFoundError": case "OverconstrainedError": return "No camera was found. Connect a webcam and try again.";
    case "NotReadableError": case "AbortError": return "The camera is in use by another app or tab. Close it and try again.";
    default: return "The camera could not start: " + (e?.message || e?.name || "unknown error");
  }
}
async function openCameraStream() {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("getUserMedia unavailable", "NotSupportedError");
  const tries = [
    { video: { facingMode: "user", width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false }
  ];
  let last;
  for (const c of tries) {
    try { return await navigator.mediaDevices.getUserMedia(c); }
    catch (e) { last = e; if (["NotAllowedError", "SecurityError", "NotReadableError"].includes(e.name)) throw e; }
  }
  throw last;
}
let cameraStarting = false;
async function startCamera() {
  if (cameraStarting || cameraStream) return;
  cameraStarting = true;
  const status = $("gestureStatus");
  try {
    status.textContent = "Starting camera…";
    cameraStream = await openCameraStream();
    const v = $("cameraVideo"); v.srcObject = cameraStream; $("cameraPlaceholder").hidden = true;
    try { await v.play(); } catch (e) { if (e.name !== "AbortError") throw e; }
    $("camIndicator").hidden = false; $("cameraBtn").textContent = "Stop camera";
  } catch (e) {
    console.error(e); stopCamera();
    status.textContent = cameraErrorMessage(e); showToast("Could not start camera");
    cameraStarting = false; return;
  }
  /* The camera is now live. Hand tracking loads separately, so a model/network problem never turns the camera off. */
  try {
    status.textContent = "Camera on. Loading hand tracking model (first time needs internet)…";
    const vision = await import("/vendor/mediapipe/vision_bundle.mjs");
    const fileset = await vision.FilesetResolver.forVisionTasks("/vendor/mediapipe/wasm");
    const make = delegate => vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task", delegate },
      runningMode: "VIDEO", numHands: 1, minHandDetectionConfidence: .4, minHandPresenceConfidence: .4, minTrackingConfidence: .4 });
    let lm; try { lm = await make("GPU"); } catch { lm = await make("CPU"); }
    if (!cameraStream) { lm.close?.(); return; }   // camera was stopped while the model was loading
    landmarker = lm;
    $("gestureBtn").disabled = false; $("distanceMeter").hidden = false;
    status.textContent = "Camera ready. Press “Enable gestures” (or start presenting).";
    clearInterval(detectTimer); detectTimer = setInterval(safe(detectGesture), 66);
  } catch (e) {
    console.error(e);
    status.textContent = "Camera is on, but hand tracking could not load (check your internet connection for the one-time model download). Gestures are unavailable until it loads — press Stop camera, then Start camera to retry.";
    showToast("Hand tracking model failed to load");
  } finally { cameraStarting = false; }
}
function stopCamera() {
  cameraStream?.getTracks().forEach(t => t.stop()); cameraStream = null;
  try { landmarker?.close?.(); } catch {} landmarker = null;
  clearInterval(detectTimer); detectTimer = null; gestureEnabled = false; presenting = false;
  $("cameraVideo").srcObject = null; $("cameraPlaceholder").hidden = false; $("camIndicator").hidden = true; $("distanceMeter").hidden = true;
  $("cameraBtn").textContent = "Start camera"; $("gestureBtn").textContent = "Enable gestures"; $("gestureBtn").disabled = true;
  $("gestureBadge").textContent = "Off"; $("gestureBadge").classList.remove("live");
  $("presentationModeBtn").textContent = "Start presenting with gestures"; $("presentationModeStatus").textContent = "Gestures off"; $("presentationModeStatus").classList.remove("live");
  $("virtualCursor").hidden = true; $("laser").hidden = true; clearHand();
}
function setGestures(on_) {
  gestureEnabled = on_;
  $("gestureBtn").textContent = on_ ? "Disable gestures" : "Enable gestures";
  $("gestureBadge").textContent = on_ ? "On" : "Off"; $("gestureBadge").classList.toggle("live", on_);
  $("gestureStatus").textContent = on_ ? "Gestures active. See the guide below." : "Gesture control paused.";
  if (!on_) { $("virtualCursor").hidden = true; $("laser").hidden = true; }
}
on("cameraBtn", "click", () => cameraStream ? stopCamera() : startCamera());
on("gestureBtn", "click", () => setGestures(!gestureEnabled));
on("boostRange", "input", e => { boost = Number(e.target.value); $("boostLabel").textContent = boost + "×"; });
on("presentationModeBtn", "click", async () => {
  if (presenting) { stopCamera(); showToast("Presenting stopped — camera off"); return; }
  if (!currentPdf) showToast("Tip: open a PDF first");
  if (!cameraStream) await startCamera();
  if (!cameraStream || !landmarker) return;
  presenting = true; setGestures(true);
  $("presentationModeBtn").textContent = "Stop presenting"; $("presentationModeStatus").textContent = "Gestures on"; $("presentationModeStatus").classList.add("live");
  showToast("V-sign = next slide · Horns (index + pinky) = previous slide");
});
function clearHand() { const c = $("handCanvas"), x = c.getContext("2d"); if (x) x.clearRect(0, 0, c.width, c.height); }
function coverMap() {
  const c = $("handCanvas"), v = $("cameraVideo"), w = c.clientWidth, h = c.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
  const s = Math.max(w / vw, h / vh), ox = (w - vw * s) / 2, oy = (h - vh * s) / 2;
  return p => ({ x: w - (p.x * vw * s + ox), y: p.y * vh * s + oy });   // mirrored like the preview
}
function drawHand(pts) {
  const c = $("handCanvas"), w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const ctx = c.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  if (!settings.skeleton) return;
  const m = coverMap(); ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.strokeStyle = "#5ce8f2";
  for (const [a, b] of CONN) { const A = m(pts[a]), B = m(pts[b]); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); }
  pts.forEach((p, i) => { const P = m(p); ctx.beginPath(); ctx.arc(P.x, P.y, i === 0 ? 5 : 3.5, 0, 7); ctx.fillStyle = i === 4 ? "#ff75cf" : i === 8 ? "#a996ff" : "#8af7de"; ctx.fill(); });
}

/* ---------- Gesture engine ---------- */
const gHist = [];
let cand = "", candN = 0, stable = "", stableSince = 0, firedHold = false, lastScroll = 0, lastClick = 0, lastNav = 0, firedNav = false, trail = [], cursorPos = { x: .5, y: .5 };
function detectGesture() {
  if (!landmarker || !cameraStream) return;
  const v = $("cameraVideo"); if (!v.videoWidth || v.currentTime === lastVideoTime) return; lastVideoTime = v.currentTime;
  let src = v, crop = { x0: 0, y0: 0, cw: 1, ch: 1 };
  if (boost > 1) {                                   // digital zoom: crop around the hand so far-away hands look bigger
    const vw = v.videoWidth, vh = v.videoHeight, cw = vw / boost, ch = vh / boost;
    const x0 = clamp(focus.x * vw - cw / 2, 0, vw - cw), y0 = clamp(focus.y * vh - ch / 2, 0, vh - ch);
    cropCanvas.width = Math.round(cw); cropCanvas.height = Math.round(ch);
    cropCanvas.getContext("2d").drawImage(v, x0, y0, cw, ch, 0, 0, cropCanvas.width, cropCanvas.height);
    src = cropCanvas; crop = { x0: x0 / vw, y0: y0 / vh, cw: cw / vw, ch: ch / vh };
  }
  const res = landmarker.detectForVideo(src, performance.now());
  const meter = $("distanceMeter");
  if (!res.landmarks?.length) {
    clearHand(); trail = []; cand = ""; stable = ""; gHist.length = 0; $("gestureOverlay").textContent = gestureEnabled ? "Show your hand…" : "No hand detected";
    meter.textContent = "Hand size: —"; meter.className = "distance-meter";
    if (++missFrames > 12) { focus.x = .5; focus.y = .5; }
    $("virtualCursor").hidden = true; $("laser").hidden = true; return;
  }
  missFrames = 0;
  const raw = res.landmarks[0], lm = raw.map(p => ({ x: crop.x0 + p.x * crop.cw, y: crop.y0 + p.y * crop.ch }));
  focus.x += (lm[9].x - focus.x) * .35; focus.y += (lm[9].y - focus.y) * .35;
  drawHand(lm);
  const xs = raw.map(p => p.x), ys = raw.map(p => p.y), size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const q = size >= .22 ? ["good", "good"] : size >= .13 ? ["OK", ""] : ["too small — raise Distance boost or move closer", "small"];
  meter.textContent = `Hand size: ${q[0]}`; meter.className = "distance-meter " + q[1];
  const rawG = classify(raw), now = Date.now();
  gHist.push(rawG); if (gHist.length > 6) gHist.shift();
  const votes = {}; gHist.forEach(x => votes[x] = (votes[x] || 0) + 1);
  const top = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
  const g = votes[top] >= 4 ? top : (cand || rawG);          // needs 4 of the last 6 frames to agree
  const fu = fingersUp(raw).map(b => b ? 1 : 0);
  $("gestureOverlay").textContent = `Detected: ${g} · I${fu[0]} M${fu[1]} R${fu[2]} P${fu[3]} · v4.1.4`;
  candN = g === cand ? candN + 1 : 1; cand = g;
  if (candN >= 2 && g !== stable) { stable = g; stableSince = now; firedHold = false; }
  if (!gestureEnabled) return;

  // cursor / laser (index finger). x is mirrored so it matches the preview.
  const px = 1 - lm[8].x, py = lm[8].y;
  cursorPos.x += (px - cursorPos.x) * .5; cursorPos.y += (py - cursorPos.y) * .5;
  const cur = $("virtualCursor"), laser = $("laser");
  const showPointer = g === "point" || g === "pinch";
  if (presenting && g === "point" && !$("presentation").hidden) {
    const r = $("stage").getBoundingClientRect(), sr = r.width ? r : { left: 0, top: 0, width: innerWidth, height: innerHeight };
    laser.hidden = false; laser.style.left = clamp(cursorPos.x, 0, 1) * sr.width + "px"; laser.style.top = clamp(cursorPos.y, 0, 1) * sr.height + "px"; cur.hidden = true;
  } else {
    laser.hidden = true; cur.hidden = !showPointer;
    cur.style.left = clamp(cursorPos.x, 0, 1) * innerWidth + "px"; cur.style.top = clamp(cursorPos.y, 0, 1) * innerHeight + "px";
  }

  // Next / previous: two distinct held poses (no swiping). Hold the pose ~0.4 s; it fires once per pose.
  //   V-sign (index + middle) or 3 fingers -> NEXT      Horns (index + pinky) -> PREVIOUS
  const isNext = stable === "victory" || stable === "three", isPrev = stable === "horns";
  if ((isNext || isPrev) && !firedNav && now - stableSince > 400 && now - lastNav > settings.cooldown) {
    firedNav = true; lastNav = now;
    navigate(isNext ? 1 : -1, isNext ? "V-sign pose" : "Horns pose");
  }
  if (!isNext && !isPrev) firedNav = false;
  trail = [];

  if (g === "pinch" && stable === "pinch" && now - lastClick > 800) {
    lastClick = now; const el = document.elementFromPoint(cursorPos.x * innerWidth, cursorPos.y * innerHeight)?.closest("button,a,summary,label,select,input");
    if (el && !el.disabled) { el.click(); addActivity("gesture", "Gesture click", el.textContent.trim().slice(0, 30)); }
  }
  if ((stable === "thumbsUp" || stable === "thumbsDown") && now - stableSince > 300 && now - lastScroll > 700) {
    lastScroll = now; scrollBy({ top: (stable === "thumbsUp" ? -1 : 1) * Math.round(innerHeight * .5), behavior: "smooth" });
    $("gestureStatus").textContent = stable === "thumbsUp" ? "Scrolling up" : "Scrolling down";
  }
  if (stable === "fist" && !firedHold && now - stableSince > 1500) {
    firedHold = true; if (selectedIndex >= 0) { addActivity("gesture", "Gesture send", "Fist held"); sendSelected(); }
  }
}
/* dir: +1 = next / right, -1 = previous / left */
function navigate(dir, how) {
  const presView = !$("presentation").hidden;
  if (currentPdf && (presenting || presView)) { renderPdfPage(pdfPage + dir); stageToast(dir > 0 ? "Next ▶" : "◀ Previous"); }
  else if (files.length) selectFile(clamp(selectedIndex + dir, 0, files.length - 1));
  addActivity("gesture", how, dir > 0 ? "Right / next" : "Left / previous");
}

/* ---------- Presentation (PDF) ---------- */
let currentPdf = null, pdfPage = 1, pdfjs = null, rendering = false, queuedPage = null;
function stageToast(msg) { const t = $("stageToast"); t.textContent = msg; t.hidden = false; clearTimeout(stageToast.t); stageToast.t = setTimeout(() => t.hidden = true, 900); }
async function renderPdfPage(n) {
  if (!currentPdf) return; n = clamp(n, 1, currentPdf.numPages);
  if (rendering) { queuedPage = n; return; }
  rendering = true; pdfPage = n;
  try {
    const page = await currentPdf.getPage(n), base = page.getViewport({ scale: 1 }), stage = $("stage"), fs = document.fullscreenElement === stage;
    const maxW = fs ? innerWidth : Math.max(300, stage.clientWidth || 800), maxH = fs ? innerHeight : innerHeight * .7;
    const fit = Math.min(maxW / base.width, maxH / base.height), dpr = Math.min(devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale: fit * dpr }), c = $("pdfCanvas");
    c.width = Math.round(vp.width); c.height = Math.round(vp.height); c.style.width = Math.round(vp.width / dpr) + "px"; c.style.height = Math.round(vp.height / dpr) + "px";
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    $("slideCount").textContent = `Slide ${n} / ${currentPdf.numPages}`;
    $("prevSlideBtn").disabled = n <= 1; $("nextSlideBtn").disabled = n >= currentPdf.numPages;
  } finally { rendering = false; if (queuedPage && queuedPage !== pdfPage) { const q = queuedPage; queuedPage = null; renderPdfPage(q); } else queuedPage = null; }
}
on("openPdfBtn", "click", () => $("pdfInput").click());
on("pdfInput", "change", async e => {
  const f = e.target.files?.[0]; if (!f) return;
  try {
    pdfjs ||= await import("/vendor/pdfjs/pdf.min.mjs"); pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
    currentPdf?.destroy?.(); currentPdf = await pdfjs.getDocument({ data: await f.arrayBuffer(), isEvalSupported: false }).promise;
    $("fullscreenBtn").disabled = false; await renderPdfPage(1); addActivity("", "Presentation opened", f.name); showToast("Presentation ready");
  } catch (err) { console.error(err); setStatus("Could not open this PDF."); showToast("Could not open this PDF"); }
  e.target.value = "";
});
on("prevSlideBtn", "click", () => renderPdfPage(pdfPage - 1));
on("nextSlideBtn", "click", () => renderPdfPage(pdfPage + 1));
on("fullscreenBtn", "click", () => document.fullscreenElement ? document.exitFullscreen() : $("stage").requestFullscreen?.());
document.addEventListener("fullscreenchange", () => currentPdf && renderPdfPage(pdfPage));
document.addEventListener("keydown", e => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || "")) return;
  if ($("presentation").hidden && !document.fullscreenElement) return;
  if (e.key === "ArrowRight" || e.key === "PageDown") renderPdfPage(pdfPage + 1);
  else if (e.key === "ArrowLeft" || e.key === "PageUp") renderPdfPage(pdfPage - 1);
  else if (e.key.toLowerCase() === "f" && currentPdf) $("fullscreenBtn").click();
});

/* ---------- Media ---------- */
let mediaUrl = null;
on("openMediaBtn", "click", () => $("mediaInput").click());
on("mediaInput", "change", e => { const f = e.target.files?.[0]; if (!f) return; if (mediaUrl) URL.revokeObjectURL(mediaUrl); mediaUrl = URL.createObjectURL(f); $("mediaPlayer").src = mediaUrl; addActivity("", "Media opened", f.name); });
on("mediaPlayBtn", "click", () => { const m = $("mediaPlayer"); m.paused ? m.play().catch(() => {}) : m.pause(); });
on("volumeDownBtn", "click", () => { $("mediaPlayer").volume = clamp($("mediaPlayer").volume - .1, 0, 1); });
on("volumeUpBtn", "click", () => { $("mediaPlayer").volume = clamp($("mediaPlayer").volume + .1, 0, 1); });

/* ---------- Voice ---------- */
let recognition = null, voiceActive = false;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR) {
  recognition = new SR(); recognition.continuous = true; recognition.interimResults = false; recognition.lang = "en-US";
  recognition.onresult = e => { const t = e.results[e.results.length - 1][0].transcript.toLowerCase().trim(); $("voiceTranscript").textContent = t; handleVoice(t); };
  recognition.onerror = e => { $("voiceStatus").textContent = "Voice error"; setStatus("Voice recognition: " + e.error); };
  recognition.onend = () => { if (voiceActive) try { recognition.start(); } catch {} };
}
function handleVoice(t) {
  addActivity("voice", "Voice command", t);
  if (t.includes("next slide")) renderPdfPage(pdfPage + 1);
  else if (t.includes("previous slide") || t.includes("back slide")) renderPdfPage(pdfPage - 1);
  else if (t.includes("scroll down")) scrollBy({ top: 500, behavior: "smooth" });
  else if (t.includes("scroll up")) scrollBy({ top: -500, behavior: "smooth" });
  else if (t.includes("pause")) $("mediaPlayer").pause();
  else if (t.includes("play")) $("mediaPlayer").play().catch(() => {});
  else if (t.includes("volume up")) $("volumeUpBtn").click();
  else if (t.includes("volume down")) $("volumeDownBtn").click();
  else if (t.includes("send file")) sendSelected();
  else if (t.includes("open presentation")) { showView("presentation"); $("openPdfBtn").click(); }
}
function stopVoice() { voiceActive = false; try { recognition?.stop(); } catch {} $("voiceBtn").textContent = "Start voice commands"; $("voiceStatus").textContent = "Off"; $("voiceStatus").classList.remove("live"); }
on("voiceBtn", "click", () => {
  if (!recognition) { showToast("Voice recognition is not supported in this browser"); setStatus("Voice recognition needs Chrome or Edge."); return; }
  if (voiceActive) return stopVoice();
  voiceActive = true; try { recognition.start(); } catch {}
  $("voiceBtn").textContent = "Stop voice commands"; $("voiceStatus").textContent = "Listening"; $("voiceStatus").classList.add("live");
});

/* ---------- Settings, privacy actions ---------- */
$("setCooldown").value = String(settings.cooldown); $("setAutoStop").checked = settings.autoStop; $("setSkeleton").checked = settings.skeleton; $("setMaxSize").value = String(settings.maxSize);
on("setCooldown", "change", e => { settings.cooldown = Number(e.target.value); saveSettings(); });
on("setAutoStop", "change", e => { settings.autoStop = e.target.checked; saveSettings(); });
on("setSkeleton", "change", e => { settings.skeleton = e.target.checked; saveSettings(); if (!settings.skeleton) clearHand(); });
on("setMaxSize", "change", e => { settings.maxSize = Number(e.target.value); saveSettings(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && settings.autoStop && cameraStream) { stopCamera(); showToast("Camera stopped because the tab was hidden"); } });
function clearData() {
  files = []; folderFiles = []; selectedIndex = -1; renderFiles();
  downloadUrls.splice(0).forEach(u => URL.revokeObjectURL(u)); receiveState.clear(); approved.clear();
  clearActivityLists();
  for (const k in counts) { counts[k] = 0; $(k + "Metric").textContent = 0; } $("transferCount").textContent = "No activity yet"; const fc = $("filesActivityCount"); if (fc) fc.textContent = "No activity yet";
}
on("clearDataBtn", "click", () => { clearData(); showToast("Activity and files cleared"); });
on("leaveSessionBtn", "click", () => {
  stopCamera(); stopVoice(); stopQr(); leaveRoom(); clearData();
  if (mediaUrl) { URL.revokeObjectURL(mediaUrl); mediaUrl = null; $("mediaPlayer").removeAttribute("src"); }
  $("appWorkspace").hidden = true; $("entryScreen").hidden = false; history.replaceState(null, "", location.pathname);
  showToast("Session ended. Camera and microphone are off 👋");
});
window.addEventListener("beforeunload", () => { cameraStream?.getTracks().forEach(t => t.stop()); qrStream?.getTracks().forEach(t => t.stop()); });

/* ---------- Boot ---------- */
renderFiles(); updatePeers(); updateLockUi();
const joinParam = /#join=([A-Za-z0-9-]+)/.exec(location.hash);
if (joinParam) { $("entryRoomCode").value = cleanCode(joinParam[1]); $("entryHint").textContent = "Room code filled in from the link. Press Join room."; history.replaceState(null, "", location.pathname); }
else if (VIEWS.includes(location.hash.slice(1)) && location.hash.slice(1) === "help") enterWorkspace("help");
