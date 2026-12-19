# Gesture HCI v4 — Gesture Presentations & Private File Sharing

## Run
```
npm install
npm start        # http://localhost:3000  (camera needs HTTPS or localhost)
```
Deploy on Render: build `npm install`, start `npm start`, open the HTTPS URL.
All browser libraries (MediaPipe, PDF.js, JSZip) are installed from npm and served from this app, with no CDN scripts.
Only the hand-tracking model file is downloaded once from storage.googleapis.com.

## Using it
- **Presentation:** Presentation → Open PDF → Start presenting with gestures. Hold 3 fingers up (index+middle+ring) = next, hold the horns sign (index+pinky) = previous. Index finger = laser pointer. Press Full screen.
- **From a distance (2–4 m):** raise *Distance boost* in Camera & Gestures and watch the "Hand size" indicator. Gesture thresholds scale with hand size. Test in the real room first.
- **Sidebar:** Dashboard, Files, Camera & Gestures, Presentation, Voice Control, Settings, Privacy & Security, Help (also the "?" in the top bar).

## Gestures
3 fingers held = next slide/file · Horns (index+pinky) held = previous slide/file · Index finger (cursor/laser) · Pinch (click) · Thumbs up/down (scroll) · Fist held 1.5 s (send selected file).

## Security design
- Camera frames and landmarks never leave the browser.
- Files travel device-to-device over WebRTC (DTLS). The server only does signalling and stores nothing.
- Receiver must accept in an in-page dialog; unapproved data is dropped; size is enforced.
- SHA-256 verified on arrival; filenames and paths sanitised.
- Connection security code shown on both devices to detect interception.
- Random 8-char room codes, max 4 devices, owner can lock, rate-limited joins, same-origin sockets only.
- Strict CSP and security headers; no third-party scripts; QR join link uses `#join=` so the code is not sent in HTTP requests.
- "Leave & stop everything" stops camera/mic, disconnects and wipes in-memory files.

## Limits
Gesture recognition is heuristic, not a trained classifier; measure accuracy yourself. Room codes are not passwords. Some networks need a TURN server. Voice commands use the browser's speech service. PowerPoint must be exported to PDF. The in-app cursor only controls this page.
