import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

const $ = id => document.getElementById(id);
const socket = io({ transports: ["websocket", "polling"] });
const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
const CHUNK = 48 * 1024;
let room = null, peers = new Map(), files = [], selectedIndex = -1, folderLoaded = false, folderFiles = [];
let cameraStream = null, landmarker = null, gestureEnabled = false, lastGesture = "", gestureSince = 0, lastActionAt = 0, detectionTimer = null;
let receiveState = new Map();

function setStatus(message) { $("statusText").textContent = message; }
function setBadge(message, live=false) { $("connectionBadge").textContent = message; $("connectionBadge").classList.toggle("live", live); }
function prettySize(bytes) { if (bytes < 1024) return `${bytes} B`; if (bytes < 1048576) return `${(bytes/1024).toFixed(1)} KB`; return `${(bytes/1048576).toFixed(1)} MB`; }
let sentTotal=0, receivedTotal=0, gestureTotal=0, voiceTotal=0;
function addActivity(title, detail) {
  if (title.startsWith("Sent")) { sentTotal++; const m=$("sentMetric"); if(m)m.textContent=sentTotal; }
  if (title.startsWith("Received")) { receivedTotal++; const m=$("receivedMetric"); if(m)m.textContent=receivedTotal; }
  if (title.startsWith("Gesture")) { gestureTotal++; const m=$("gestureMetric"); if(m)m.textContent=gestureTotal; }
  if (title.startsWith("Voice")) { voiceTotal++; const m=$("voiceMetric"); if(m)m.textContent=voiceTotal; }
  const row = document.createElement("div"); row.className = "activity-item";
  const a = document.createElement("span"); a.textContent = title;
  const b = document.createElement("small"); b.textContent = detail;
  row.append(a,b); $("activityList").prepend(row);
  $("transferCount").textContent = `${$("activityList").children.length} activity item(s)`;
  const empty = $("activityList").querySelector(".activity-empty"); if (empty) empty.remove();
}
function updatePeers() {
  $("peerCount").textContent = peers.size;
  $("peerList").replaceChildren();
  for (const [id, entry] of peers) {
    const chip = document.createElement("span"); chip.className = "peer-chip";
    chip.textContent = `${entry.label || "Device"} · ${entry.channel?.readyState === "open" ? "ready" : "connecting"}`;
    $("peerList").append(chip);
  }
  if (room) setBadge(peers.size ? "Room connected" : "Waiting for devices", true);
}
function makePeer(id, initiator) {
  if (peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection(rtcConfig);
  const entry = { pc, channel: null, label: `Device ${peers.size+1}` };
  peers.set(id, entry); updatePeers();
  pc.onicecandidate = e => { if (e.candidate) socket.emit("ice-candidate", { to:id, payload:e.candidate }); };
  pc.onconnectionstatechange = () => {
    if (["failed","closed","disconnected"].includes(pc.connectionState)) {
      if (pc.connectionState !== "disconnected") dropPeer(id);
    }
    updatePeers();
  };
  pc.ondatachannel = e => attachChannel(id, e.channel);
  if (initiator) attachChannel(id, pc.createDataChannel("gesture-hci", { ordered:true }));
  return entry;
}
function attachChannel(id, channel) {
  const entry = peers.get(id); if (!entry) return;
  entry.channel = channel;
  channel.binaryType = "arraybuffer";
  channel.onopen = updatePeers;
  channel.onclose = updatePeers;
  channel.onmessage = event => handleData(id, event.data);
  updatePeers();
}
async function startOffer(id) {
  const entry = makePeer(id, true);
  const offer = await entry.pc.createOffer();
  await entry.pc.setLocalDescription(offer);
  socket.emit("offer", { to:id, payload:entry.pc.localDescription });
}
function dropPeer(id) {
  const entry = peers.get(id); if (entry) { try { entry.pc.close(); } catch {} }
  peers.delete(id); updatePeers();
}
socket.on("connect", () => { if (room) socket.emit("join-room", room); });
socket.on("room-joined", async data => {
  room = data.room;
  $("roomCode").value = room;
  $("joinBtn").disabled = true; $("leaveBtn").disabled = false;
  setStatus(`Joined ${room}. Waiting for devices or connecting to existing members.`);
  setBadge("Room connected", true);
  for (const id of data.peers || []) await startOffer(id);
  updatePeers();
});
socket.on("peer-joined", data => {
  setStatus("A new device joined. Establishing a direct connection…");
});
socket.on("offer", async msg => {
  try {
    const entry = makePeer(msg.from, false);
    await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
    const answer = await entry.pc.createAnswer();
    await entry.pc.setLocalDescription(answer);
    socket.emit("answer", { to:msg.from, payload:entry.pc.localDescription });
    if (entry.pendingCandidates) for (const c of entry.pendingCandidates) await entry.pc.addIceCandidate(c);
    entry.pendingCandidates = [];
  } catch (e) { console.error(e); setStatus("Could not connect to a device. Please rejoin the room."); }
});
socket.on("answer", async msg => {
  const entry = peers.get(msg.from); if (!entry) return;
  try {
    await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
    if (entry.pendingCandidates) for (const c of entry.pendingCandidates) await entry.pc.addIceCandidate(c);
    entry.pendingCandidates = [];
  } catch (e) { console.error(e); }
});
socket.on("ice-candidate", async msg => {
  const entry = peers.get(msg.from); if (!entry) return;
  try {
    const candidate = new RTCIceCandidate(msg.payload);
    if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(candidate);
    else (entry.pendingCandidates ||= []).push(candidate);
  } catch (e) { console.warn("ICE candidate skipped", e); }
});
socket.on("peer-left", ({peerId}) => { dropPeer(peerId); setStatus("A device left the room."); });
socket.on("app-error", message => { setStatus(message); alert(message); });
socket.on("disconnect", () => { setBadge("Reconnecting…"); setStatus("Connection to signaling server lost. Reconnecting…"); });

$("joinBtn").addEventListener("click", () => {
  const code = $("roomCode").value.trim().toUpperCase();
  if (!code) return setStatus("Enter a room code first.");
  room = code; socket.emit("join-room", code);
});
$("leaveBtn").addEventListener("click", () => {
  socket.emit("leave-room"); for (const id of [...peers.keys()]) dropPeer(id);
  room = null; $("joinBtn").disabled = false; $("leaveBtn").disabled = true;
  setBadge("Not connected"); setStatus("You left the room.");
});

function renderFiles() {
  const query = $("searchInput").value.toLowerCase();
  const visible = files.map((file,index)=>({file,index})).filter(x=>x.file.name.toLowerCase().includes(query));
  $("fileList").replaceChildren(); $("fileList").classList.toggle("empty", visible.length===0);
  $("fileCount").textContent = `${files.length} file(s)`;
  if (!visible.length) {
    const empty = document.createElement("div"); empty.className="empty-state";
    empty.innerHTML = "<span class='empty-icon'>▤</span><b>No matching files</b><span>Choose a folder or change your search.</span>";
    $("fileList").append(empty);
  }
  for (const item of visible) {
    const row = document.createElement("button"); row.className = "file-row" + (item.index===selectedIndex ? " active":"");
    row.type="button";
    const icon=document.createElement("span"); icon.className="file-icon"; icon.textContent="▧";
    const meta=document.createElement("span"); meta.className="file-meta";
    const name=document.createElement("span"); name.className="file-name"; name.textContent=item.file.webkitRelativePath || item.file.name;
    const size=document.createElement("span"); size.className="file-size"; size.textContent=prettySize(item.file.size);
    meta.append(name,size); row.append(icon,meta);
    row.addEventListener("click",()=>selectFile(item.index));
    $("fileList").append(row);
  }
  updateSelected();
}
function selectFile(index) {
  if (index<0 || index>=files.length) return;
  selectedIndex=index; renderFiles();
  const active=$("fileList").querySelector(".file-row.active"); if(active) active.scrollIntoView({block:"nearest"});
}
function updateSelected() {
  const file=files[selectedIndex];
  $("selectedName").textContent=file ? `${file.name} (${prettySize(file.size)})` : "No file selected";
  $("sendBtn").disabled=!file || peers.size===0 || ![...peers.values()].some(p=>p.channel?.readyState==="open");
}
function addFiles(fileList) {
  const incoming=[...fileList];
  const known=new Set(files.map(f=>`${f.name}:${f.size}:${f.lastModified}`));
  for (const f of incoming) if(!known.has(`${f.name}:${f.size}:${f.lastModified}`)) files.push(f);
  files.sort((a,b)=>a.name.localeCompare(b.name));
  if(files.length && selectedIndex<0) selectedIndex=0;
  renderFiles();
  if (typeof updateFolderSendButton === "function") updateFolderSendButton();
  $("folderHint").textContent=`${files.length} file(s) available. Choose one, or use gestures to navigate.`;
}
$("folderBtn").addEventListener("click", async () => {
  if ("showDirectoryPicker" in window) {
    try {
      const handle=await window.showDirectoryPicker({mode:"read"});
      const found=[];
      async function walk(dir,prefix="") {
        for await (const [name,child] of dir.entries()) {
          if(child.kind==="file") { const f=await child.getFile(); try { Object.defineProperty(f,"webkitRelativePath",{value:prefix+name}); } catch {} found.push(f); }
          else if(child.kind==="directory") await walk(child,prefix+name+"/");
        }
      }
      await walk(handle);
      folderLoaded = true; folderFiles = found.slice();
      addFiles(found);
      $("folderHint").textContent=`Folder "${handle.name}" loaded. Browser access is permission-based.`;
    } catch(e) { if(e.name!=="AbortError") { console.error(e); $("folderInput").click(); } }
  } else {
    $("folderInput").click();
  }
});
$("filesBtn").addEventListener("click",()=>$("fileInput").click());
$("folderInput").addEventListener("change",e=>{folderLoaded=true;folderFiles=[...e.target.files];addFiles(e.target.files);});
$("fileInput").addEventListener("change",e=>addFiles(e.target.files));
$("searchInput").addEventListener("input",renderFiles);
$("sendBtn").addEventListener("click",()=>sendSelected());

async function sendSelected() {
  const file=files[selectedIndex]; if(!file) return;
  const ready=[...peers.entries()].filter(([,p])=>p.channel?.readyState==="open");
  if(!ready.length) { setStatus("No connected receiving devices yet."); return; }
  const transferId=crypto.randomUUID();
  const metadata={type:"file-start",transferId,name:file.name,relativePath:file.webkitRelativePath||file.name,size:file.size,mime:file.type||"application/octet-stream",lastModified:file.lastModified};
  let sent=0;
  for(const [id,entry] of ready) {
    const ch=entry.channel;
    try {
      ch.send(JSON.stringify(metadata));
      for(let offset=0;offset<file.size;offset+=CHUNK) {
        const chunk=file.slice(offset,Math.min(offset+CHUNK,file.size));
        const buffer=await chunk.arrayBuffer();
        while(ch.bufferedAmount > 1024*1024) await new Promise(r=>setTimeout(r,30));
        ch.send(buffer);
      }
      ch.send(JSON.stringify({type:"file-end",transferId}));
      sent++;
    } catch(e) { console.error(e); }
  }
  addActivity(`Sent ${file.name}`,`To ${sent} device(s) · ${prettySize(file.size)}`);
  setStatus(`Transfer sent to ${sent} connected device(s).`);
}
function handleData(peerId,data) {
  if(typeof data==="string") {
    let msg; try { msg=JSON.parse(data); } catch { return; }
    if(msg.type==="file-start") receiveState.set(msg.transferId,{...msg,chunks:[],received:0,peerId});
    if(msg.type==="file-end") {
      const state=receiveState.get(msg.transferId); if(!state) return;
      const blob=new Blob(state.chunks,{type:state.mime});
      const url=URL.createObjectURL(blob);
      const a=document.createElement("a"); a.href=url; a.download=state.name.split("/").pop(); a.textContent=`Download ${state.name}`;
      const row=document.createElement("div"); row.className="activity-item";
      const left=document.createElement("span"); left.textContent=`Received ${state.relativePath || state.name}`;
      const right=document.createElement("small"); right.append(a);
      row.append(left,right); $("activityList").prepend(row);
      $("transferCount").textContent=`${$("activityList").children.length} activity item(s)`;
      const empty=$("activityList").querySelector(".activity-empty"); if(empty) empty.remove();
      receiveState.delete(msg.transferId);
    }
  } else {
    for(const state of receiveState.values()) if(state.peerId===peerId) { state.chunks.push(data); state.received+=data.byteLength; break; }
  }
}

// --- MediaPipe hand landmark gesture controls ---
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
function fingersUp(lm) {
  const wrist=lm[0];
  const tips=[8,12,16,20], pips=[6,10,14,18];
  return tips.map((tip,i)=>lm[tip].y < lm[pips[i]].y);
}
function classifyGesture(lm) {
  const up=fingersUp(lm), thumbExtended=Math.abs(lm[4].x-lm[2].x)>0.10;
  const count=up.filter(Boolean).length;
  const pinch=Math.hypot(lm[4].x-lm[8].x,lm[4].y-lm[8].y)<0.055;
  if(pinch) return "pinch";
  if(count===4 && thumbExtended) return "open";
  if(count===1 && up[0]) return "point";
  if(count===0 && thumbExtended) return "thumbs";
  if(count===0) return "fist";
  if(count===2 && up[0] && up[1]) return "victory";
  if(count===3 && up[0] && up[1] && up[2]) return "three";
  return "none";
}
async function startCamera() {
  try {
    cameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:640},height:{ideal:480}},audio:false});
    $("camera").srcObject=cameraStream; $("cameraPlaceholder").hidden=true;
    await $("camera").play();
    const vision=await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm");
    landmarker=await HandLandmarker.createFromOptions(vision,{
      baseOptions:{modelAssetPath:"https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",delegate:"GPU"},
      runningMode:"VIDEO",numHands:1
    });
    $("cameraBtn").textContent="Stop camera"; $("gestureBtn").disabled=false;
    $("gestureStatus").textContent="Camera ready. Enable gestures. Move an open palm up/down to scroll; use your index finger to swipe left/right.";
    if(detectionTimer)clearInterval(detectionTimer); detectionTimer=setInterval(detectGesture,100);
  } catch(e) {
    console.error(e); $("gestureStatus").textContent="Camera or hand-tracking could not start. Check camera permission and reload.";
    alert("Could not start the camera. Please allow camera access and try again.");
  }
}
function stopCamera() {
  if(cameraStream) cameraStream.getTracks().forEach(t=>t.stop());
  cameraStream=null; landmarker=null; gestureEnabled=false; if(detectionTimer){clearInterval(detectionTimer);detectionTimer=null;}
  $("camera").srcObject=null; $("cameraPlaceholder").hidden=false;
  $("cameraBtn").textContent="Start camera"; $("gestureBtn").textContent="Enable gestures";
  $("gestureBtn").disabled=true; $("gestureBadge").textContent="Off";
}
$("cameraBtn").addEventListener("click",()=>cameraStream?stopCamera():startCamera());
$("gestureBtn").addEventListener("click",()=>{
  gestureEnabled=!gestureEnabled;
  $("gestureBtn").textContent=gestureEnabled?"Disable gestures":"Enable gestures";
  $("gestureBadge").textContent=gestureEnabled?"On":"Off";
  $("gestureBadge").classList.toggle("live",gestureEnabled);
  $("gestureStatus").textContent=gestureEnabled?"Open your palm and move it up/down to scroll. Use your index finger to swipe left/right.":"Gesture control paused.";
});
let lastVideoTime=-1;
let previousFingerX=null, previousFingerY=null, previousPalmY=null, lastPalmScrollAt=0, lastSwipeAt=0, lastPinch=false, lastTriggeredGesture="";
function detectGesture() {
  if(!landmarker || !$("camera").videoWidth) return;
  const video=$("camera");
  if(video.currentTime===lastVideoTime) return;
  lastVideoTime=video.currentTime;
  const result=landmarker.detectForVideo(video,performance.now());
  if(!gestureEnabled || !result.landmarks?.length) { if(gestureEnabled) $("gestureOverlay").textContent="Show your hand…"; return; }
  const lm=result.landmarks[0], gesture=classifyGesture(lm);
  $("gestureOverlay").textContent=`Detected: ${gesture}`;
  const cursor=$("virtualCursor");
  const px=Math.max(0,Math.min(100,(1-lm[8].x)*100)), py=Math.max(0,Math.min(100,lm[8].y*100));
  if(cursor){cursor.style.left=px+"%";cursor.style.top=py+"%";}
  // Track a stable pointing gesture from an anchor instead of comparing only
  // adjacent video frames (which made slow finger movements almost impossible).
  // Open-palm vertical movement is the dedicated scroll gesture.
  // Landmark 9 tracks the palm base and is steadier than a fingertip.
  if(gesture === "open") {
    const palmY=lm[9].y;
    if(previousPalmY !== null) {
      const palmDelta=palmY-previousPalmY;
      if(Math.abs(palmDelta)>0.018 && Date.now()-lastPalmScrollAt>70) {
        const scrollAmount=Math.max(-180,Math.min(180,palmDelta*1500));
        window.scrollBy({top:scrollAmount,behavior:"auto"});
        lastPalmScrollAt=Date.now();
        $("gestureStatus").textContent=scrollAmount>0?"Open-palm scroll down.":"Open-palm scroll up.";
      }
    }
    previousPalmY=palmY;
  } else {
    previousPalmY=null;
  }
  if(gesture === "point") {
    if(previousFingerX === null) {
      previousFingerX=lm[8].x; previousFingerY=lm[8].y;
    } else if(Date.now()-lastSwipeAt>650) {
      // Camera preview is mirrored, so invert horizontal landmark movement.
      const dx=previousFingerX-lm[8].x;
      const dy=lm[8].y-previousFingerY;
      if(Math.abs(dy)>0.105 && Math.abs(dy)>Math.abs(dx)*1.15) {
        const direction=dy>0?"Down":"Up";
        window.scrollBy({top:dy>0?520:-520,behavior:"smooth"});
        lastSwipeAt=Date.now(); previousFingerX=lm[8].x; previousFingerY=lm[8].y;
        addActivity("Gesture scroll",direction);
        $("gestureStatus").textContent=`Index-finger scroll ${direction.toLowerCase()}.`;
      } else if(Math.abs(dx)>0.16 && Math.abs(dx)>Math.abs(dy)*1.15) {
        const direction=dx>0?"Right":"Left";
        if(currentPdf) renderPdfPage(direction==="Right"?Math.min(currentPdf.numPages,pdfPage+1):Math.max(1,pdfPage-1));
        else if(files.length) selectFile(Math.max(0,Math.min(files.length-1,selectedIndex+(direction==="Right"?1:-1))));
        lastSwipeAt=Date.now(); previousFingerX=lm[8].x; previousFingerY=lm[8].y;
        addActivity("Gesture swipe",direction);
        $("gestureStatus").textContent=`Index-finger swipe ${direction.toLowerCase()}.`;
      }
    }
  } else {
    previousFingerX=null; previousFingerY=null;
  }
  if(gesture!==lastGesture){lastGesture=gesture;gestureSince=Date.now();lastPinch=false;lastTriggeredGesture="";return;}
  if(Date.now()-gestureSince<550 || Date.now()-lastActionAt<1050 || gesture===lastTriggeredGesture) return;
  if(gesture==="open") {
    $("gestureStatus").textContent="Gesture mode active. Point to move the in-app cursor; pinch to click.";lastActionAt=Date.now();
  } else if(gesture==="point") {
    if(files.length){const index=Math.min(files.length-1,Math.max(0,Math.floor(lm[8].y*files.length)));selectFile(index);}
    $("gestureStatus").textContent="Virtual cursor tracking your index finger.";lastActionAt=Date.now();
  } else if(gesture==="pinch" && !lastPinch) {
    const el=document.elementFromPoint((1-lm[8].x)*window.innerWidth,lm[8].y*window.innerHeight);
    const target=el?.closest("button");
    if(target&&!target.disabled)target.click();else if(files.length)selectFile(Math.min(files.length-1,Math.max(0,Math.floor(lm[8].y*files.length))));
    addActivity("Gesture click","Pinch interaction");lastActionAt=Date.now();
  } else if(gesture==="thumbs" && selectedIndex>=0) {
    $("gestureStatus").textContent=`Selected ${files[selectedIndex].name}. Close your fist to send.`;addActivity("Gesture selection",files[selectedIndex].name);lastActionAt=Date.now();
  } else if(gesture==="fist" && selectedIndex>=0) {if(folderLoaded)sendFolderArchive();else sendSelected();lastActionAt=Date.now();}
  else if(gesture==="victory") {
    if(currentPdf){renderPdfPage(Math.min(currentPdf.numPages,pdfPage+1));addActivity("Gesture slide","Next slide");}
    else{selectedIndex=-1;renderFiles();$("gestureStatus").textContent="Selection cleared.";}
    lastActionAt=Date.now();
  } else if(gesture==="three" && currentPdf) {renderPdfPage(Math.max(1,pdfPage-1));addActivity("Gesture slide","Previous slide");lastActionAt=Date.now();}
  lastPinch=gesture==="pinch";
  lastTriggeredGesture=gesture;
}

window.addEventListener("beforeunload",()=>{if(cameraStream)cameraStream.getTracks().forEach(t=>t.stop());});


// ---------- Extended project controls ----------
let currentPdf=null, pdfPage=1, pdfModule=null, mediaObjectUrl=null, qrScanStream=null;
async function ensurePdf(){ if(!pdfModule) pdfModule=await import("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs"); pdfModule.GlobalWorkerOptions.workerSrc="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs"; return pdfModule; }
async function renderPdfPage(page){
  if(!currentPdf)return; pdfPage=Math.max(1,Math.min(currentPdf.numPages,page));
  const p=await currentPdf.getPage(pdfPage), viewport=p.getViewport({scale:1.25});
  const canvas=$("pdfCanvas"),ctx=canvas.getContext("2d");
  canvas.width=viewport.width;canvas.height=viewport.height;
  await p.render({canvasContext:ctx,viewport}).promise;
  $("slideCount").textContent=`Slide ${pdfPage} / ${currentPdf.numPages}`;
  $("prevSlideBtn").disabled=pdfPage<=1;$("nextSlideBtn").disabled=pdfPage>=currentPdf.numPages;
}
$("openPdfBtn")?.addEventListener("click",()=>$("pdfInput").click());
$("pdfInput")?.addEventListener("change",async e=>{
  const file=e.target.files?.[0];if(!file)return;
  try{const pdfjs=await ensurePdf();currentPdf=await pdfjs.getDocument({data:await file.arrayBuffer()}).promise;await renderPdfPage(1);addActivity("Presentation opened",file.name);}
  catch(err){console.error(err);setStatus("Could not open this PDF presentation.");}
});
$("prevSlideBtn")?.addEventListener("click",()=>renderPdfPage(pdfPage-1));
$("nextSlideBtn")?.addEventListener("click",()=>renderPdfPage(pdfPage+1));
document.addEventListener("keydown",e=>{if(e.key==="ArrowRight"&&currentPdf)renderPdfPage(pdfPage+1);if(e.key==="ArrowLeft"&&currentPdf)renderPdfPage(pdfPage-1);});

$("openMediaBtn")?.addEventListener("click",()=>$("mediaInput").click());
$("mediaInput")?.addEventListener("change",e=>{
  const f=e.target.files?.[0];if(!f)return;
  if(mediaObjectUrl)URL.revokeObjectURL(mediaObjectUrl);
  mediaObjectUrl=URL.createObjectURL(f);$("mediaPlayer").src=mediaObjectUrl;
  $("mediaPlayer").load();addActivity("Media opened",f.name);
});
$("mediaPlayBtn")?.addEventListener("click",()=>{const m=$("mediaPlayer");if(m.paused)m.play().catch(()=>{});else m.pause();});
$("volumeDownBtn")?.addEventListener("click",()=>{$("mediaPlayer").volume=Math.max(0,$("mediaPlayer").volume-.1);});
$("volumeUpBtn")?.addEventListener("click",()=>{$("mediaPlayer").volume=Math.min(1,$("mediaPlayer").volume+.1);});

$("createRoomBtn")?.addEventListener("click",()=>{
  const code="HCI"+Math.random().toString(36).slice(2,7).toUpperCase();
  $("roomCode").value=code;setStatus("Room code generated. Share it with the other device and join.");addActivity("Room code created",code);
});
$("showQrBtn")?.addEventListener("click",()=>{
  const code=$("roomCode").value.trim().toUpperCase();
  if(!code){setStatus("Generate or enter a room code first.");return;}
  const box=$("qrBox");
  if(!box)return;
  box.hidden=false;
  box.replaceChildren();
  const image=document.createElement("img");
  image.alt="QR code for room "+code;
  image.width=240;
  image.height=240;
  image.style.display="block";
  image.style.maxWidth="100%";
  image.style.height="auto";
  image.onload=()=>setStatus("QR code ready. Scan it from the other device to join room "+code+".");
  image.onerror=()=>{
    box.textContent="QR generation failed. You can still join using the room code: "+code;
    setStatus("Could not generate QR code. Please use the room code.");
  };
  image.src="/api/qr?text="+encodeURIComponent(code);
  box.append(image);
});
$("scanQrBtn")?.addEventListener("click",async()=>{
  if(!("BarcodeDetector" in window)){setStatus("QR scanning is not supported by this browser. Enter the room code manually.");return;}
  try{
    const video=$("qrCamera");qrScanStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment"}});
    video.srcObject=qrScanStream;video.hidden=false;await video.play();
    const detector=new BarcodeDetector({formats:["qr_code"]});
    const scan=async()=>{if(!qrScanStream)return;try{const codes=await detector.detect(video);if(codes.length){$("roomCode").value=codes[0].rawValue.trim().toUpperCase();qrScanStream.getTracks().forEach(t=>t.stop());qrScanStream=null;video.hidden=true;setStatus("QR scanned. Press Join room.");return;}}catch{}requestAnimationFrame(scan);};
    scan();
  }catch(err){setStatus("Could not start QR scanner. Check camera permission.");}
});

// Folder transfer: package selected folder files into one ZIP so the receiver gets one intact archive.
async function sendFolderArchive(){
  if(!files.length){setStatus("Choose a folder first.");return;}
  if(![...peers.values()].some(p=>p.channel?.readyState==="open")){setStatus("Join a room and wait for a connected receiving device before sending the folder.");return;}
  try{
    setStatus("Preparing folder archive…");
    const sourceFiles=folderFiles.length?folderFiles:files;
    const {default:JSZip}=await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
    const zip=new JSZip();
    for(const f of sourceFiles)zip.file(f.webkitRelativePath||f.name,f);
    const blob=await zip.generateAsync({type:"blob",compression:"DEFLATE",compressionOptions:{level:4}});
    const archive=new File([blob],`shared-folder-${Date.now()}.zip`,{type:"application/zip"});
    files.push(archive);selectedIndex=files.length-1;renderFiles();
    await sendSelected();addActivity("Folder archived",`${sourceFiles.length} files packaged as ZIP`);
    folderLoaded=false; folderFiles=[];
  }catch(err){console.error(err);setStatus("Could not create folder ZIP. Try selecting the folder again.");}
}
$("sendFolderBtn")?.addEventListener("click",sendFolderArchive);
function updateFolderSendButton(){const b=$("sendFolderBtn");if(b)b.disabled=!files.length||peers.size===0||![...peers.values()].some(p=>p.channel?.readyState==="open");}
const _updatePeers=updatePeers;
updatePeers=function(){_updatePeers();updateFolderSendButton();};
updateFolderSendButton();

// Voice commands (Web Speech API availability depends on browser).
let recognition=null, voiceActive=false;
const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
if(SpeechRecognition){
  recognition=new SpeechRecognition();recognition.continuous=true;recognition.interimResults=false;recognition.lang="en-US";
  recognition.onresult=e=>{const text=e.results[e.results.length-1][0].transcript.toLowerCase().trim();$("voiceTranscript").textContent=text;handleVoiceCommand(text);};
  recognition.onerror=e=>{$("voiceStatus").textContent="Voice error";setStatus(`Voice recognition: ${e.error}`);};
  recognition.onend=()=>{if(voiceActive)try{recognition.start();}catch{}};
}
function handleVoiceCommand(text){
  addActivity("Voice command",text);
  if(text.includes("next slide")){if(currentPdf)renderPdfPage(pdfPage+1);}
  else if(text.includes("previous slide")||text.includes("back slide")){if(currentPdf)renderPdfPage(pdfPage-1);}
  else if(text.includes("scroll down"))window.scrollBy({top:500,behavior:"smooth"});
  else if(text.includes("scroll up"))window.scrollBy({top:-500,behavior:"smooth"});
  else if(text.includes("play"))$("mediaPlayer").play().catch(()=>{});
  else if(text.includes("pause"))$("mediaPlayer").pause();
  else if(text.includes("volume up"))$("mediaPlayer").volume=Math.min(1,$("mediaPlayer").volume+.1);
  else if(text.includes("volume down"))$("mediaPlayer").volume=Math.max(0,$("mediaPlayer").volume-.1);
  else if(text.includes("send folder"))sendFolderArchive();
  else if(text.includes("send file"))sendSelected();
  else if(text.startsWith("join room ")){const code=text.replace("join room ","").toUpperCase();$("roomCode").value=code;room=code;socket.emit("join-room",code);}
  else if(text.includes("leave room"))$("leaveBtn").click();
  else if(text.includes("open presentation"))$("openPdfBtn").click();
  else if(text.includes("open media"))$("openMediaBtn").click();
}
$("voiceBtn")?.addEventListener("click",()=>{
  if(!recognition){setStatus("Voice recognition is unavailable in this browser. Try a supported Chromium browser.");return;}
  voiceActive=!voiceActive;
  if(voiceActive){try{recognition.start();}catch{}$("voiceBtn").textContent="Stop voice commands";$("voiceStatus").textContent="Listening";$("voiceStatus").classList.add("live");}
  else{recognition.stop();$("voiceBtn").textContent="Start voice commands";$("voiceStatus").textContent="Off";$("voiceStatus").classList.remove("live");}
});

// Keep camera detection timer singular across camera start/stop cycles.
