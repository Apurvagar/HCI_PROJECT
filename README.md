# Gesture HCI — Gesture-Controlled Interaction and Peer-to-Peer Sharing

A browser-based prototype combining hand tracking, voice commands, peer-to-peer file transfer, PDF presentation controls, in-app media controls, room joining, and activity history.

## Deploy on Render
1. Keep `package.json`, `server.js`, and `public/` at the repository root.
2. Create a Render Web Service connected to the repository.
3. Build command: `npm install`
4. Start command: `npm start`
5. Open the HTTPS URL on both devices.

## Main features
- Peer-to-peer file transfer over WebRTC data channels.
- Select multiple files or a folder; package selected folder contents as a ZIP before transfer.
- Room-code joining, generated room codes, QR generation, and QR scanning where browser APIs support it.
- MediaPipe hand landmark tracking and heuristic gesture controls.
- PDF presentation viewer with next/previous slide controls.
- In-app audio/video playback controls.
- Browser speech recognition for supported voice commands.
- Activity counters and event history.

## Gesture controls
- Open palm: activate gesture mode.
- Open palm: move your whole hand up/down to scroll the page.
- Index finger: move the in-app cursor / navigate file list; swipe left/right to change file or PDF page.
- Pinch: click or select an in-app control.
- Thumbs up: confirm current file selection.
- Closed fist: send selected file.
- Victory sign: next PDF slide (or clear selection when no PDF is open).
- Three fingers: previous PDF slide.
- Vertical movement with an open palm: scroll the page up/down. Keep the palm facing the camera and move the hand steadily.

Gesture recognition is heuristic and must be calibrated and tested under different lighting, camera angles, and users. Do not treat the current gesture classifier as a trained model or assume a measured accuracy.

## Browser requirements and limitations
- Camera and microphone require user permission and HTTPS (or localhost).
- PDF rendering, QR generation, and folder ZIP use browser-loaded libraries from CDNs and therefore require internet access.
- QR scanning uses `BarcodeDetector` where supported; otherwise enter the room code manually.
- Speech recognition depends on browser support and may use the browser vendor's speech service.
- Folder transfer packages the explicitly selected folder contents into a ZIP archive. The receiver downloads that archive and can extract it locally.
- The in-app cursor controls this website only; it cannot control the operating system or other applications.
- Media controls operate only on media opened in the in-app player.
- WebRTC uses public STUN servers. Some networks require a TURN service for reliable connectivity.
- Room codes are not authentication. Anyone who knows a room code may join. This is a capstone prototype, not a hardened public file-sharing service.

## Testing checklist
Test on two separate devices and verify room joining, connection establishment, file transfer, folder ZIP transfer, received archive integrity, PDF navigation, media playback, gesture stability, voice command support, QR fallback, and activity logging. Record actual measurements before reporting performance in a research paper.


### Open-palm scrolling and index-finger swipe controls
- Enable the camera and gesture controls.
- For scrolling, show an open palm (all fingers extended) and move your whole hand up or down.
- For navigation, hold up only your index finger and swipe left or right to move between files, or between PDF pages when a PDF is open.
- Keep your hand visible and move deliberately; the recognizer uses movement thresholds to reduce accidental actions.


### Updated gesture and transfer dashboard behavior
- Thumbs up: scroll up; thumbs down: scroll down.
- V-sign: move left/right for horizontal file or PDF navigation.
- Move the V-sign horizontally to navigate between files or PDF pages.
- Pointing is reserved for the virtual cursor and does not scroll.
- Transfer activity is displayed in a compact sticky panel below the top navigation so sent/received status remains visible while scrolling.

## Workspace navigation and file approval
After joining a room, the app opens a left-navigation workspace with Dashboard, Files, Camera & Gestures, Presentation, Voice Control, Settings, Privacy & Security, and Help. The camera preview includes a live MediaPipe hand-landmark overlay. Presentation gesture mode maps a rightward hand movement to next slide and a leftward movement to previous slide.

Incoming file transfers display an approval prompt on the receiving device. File contents are sent only after acceptance; declining or timing out cancels that transfer request. WebRTC data channels are protected by DTLS when established. Room codes are not passwords, and the signalling server still coordinates peer discovery and connection setup. Deploy over HTTPS and share room codes only with trusted people. Camera distance and gesture accuracy should be tested under the actual presentation lighting and camera setup.
