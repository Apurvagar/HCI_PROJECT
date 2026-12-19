# Changelog

## Gesture update
- Thumbs up scrolls the page upward.
- Thumbs down scrolls the page downward.
- V-sign movement is reserved for horizontal file/PDF navigation.
- Index pointing remains the virtual cursor gesture; pinch remains click.
- Transfer activity dashboard stays sticky below the top navigation while scrolling.
- Preserves the existing camera placeholder visibility fix and server-side QR generation.

# Version 3.0.0 — Gesture HCI

## Added
- PDF presentation viewer with next/previous navigation.
- In-app audio/video player controls.
- Browser speech-recognition command support.
- Virtual cursor preview and pinch-to-click interaction.
- Generated room codes, QR display and QR scanning where supported.
- Folder packaging into a ZIP archive for peer-to-peer transfer.
- Dashboard counters for sent, received, gesture and voice activity.
- Expanded gesture vocabulary and action cooldown/latching.
- Neutral project branding (no AirShare product name).

## Notes
- This is an upgraded prototype, not a fully production-hardened application.
- Browser APIs and CDN availability affect QR scanning, speech recognition, PDF rendering and ZIP creation.
- Live end-to-end browser testing on two devices is still required.

## QR generation fix
- Moved QR image generation to the Node.js server using the `qrcode` npm package.
- Removed the browser-side QR CDN dependency, which could fail to load on some networks.
- Added `/api/qr` PNG endpoint and visible fallback messaging.
- Preserved the camera CSS fix from the previous build.


## Open-palm scrolling update
- Changed vertical page scrolling to use an open-palm up/down movement.
- Kept index-finger left/right swipes for file and PDF navigation.
- Updated on-screen guidance and README gesture instructions.


## V-sign scrolling and persistent transfer status
- Replaced point/open-palm page scrolling with a two-finger V-sign movement.
- Vertical V-sign motion scrolls the page; horizontal V-sign motion navigates files/PDF pages.
- Pointing is reserved for the virtual cursor.
- Moved transfer activity to a sticky compact dashboard below the top navigation so transfer feedback stays visible during page scrolling.


## Horizontal dashboard update
- Reorganized the desktop first screen into a two-row horizontal dashboard: room connection and transfer activity above file selection and live camera.
- Kept the four main controls together in a viewport-height dashboard while additional features remain below.
- Made the layout stack naturally on smaller screens.
- Prioritized thumb-direction recognition before finger-count gestures and relaxed thresholds to reduce tilted-fist misclassification.
- Kept thumbs-up/down scrolling, V-sign horizontal navigation, and index-finger cursor behavior.

## Professional workspace and privacy update
- Added a room-entry screen and a post-join workspace with left-side section navigation.
- Separated Dashboard, Files, Camera & Gestures, Presentation, Voice Control, Settings, Privacy & Security, and Help views.
- Enlarged the camera preview and added a live hand-landmark skeleton overlay drawn from MediaPipe tracking results.
- Added a presentation gesture mode using rightward hand movement for next slide and leftward movement for previous slide. Detection range still depends on camera and environment and must be tested in the presentation room.
- Added receiver approval before file contents are transmitted. The receiver can accept or decline an incoming file request.
- Added friendly success notifications and a Help section with usage and troubleshooting steps.
- Added privacy/security information that describes the current WebRTC transfer and signalling design without promising identity verification or guaranteed security.

## 4.0.0 — Working navigation, distance presentation mode, security hardening
- Fixed: sidebar/Help did nothing (script crashed on a missing element and nested HTML broke the views). Rebuilt index.html, styles.css, app.js with one view per sidebar item.
- Added: Help with full step-by-step guide; Settings; presentation-only start (no room needed); full-screen slides; laser pointer; palm-swipe slide control; Distance boost and hand-size meter; size-relative gesture thresholds.
- Security: self-hosted libraries + strict CSP, same-origin sockets, rate limits, room lock/limit, random codes, in-page approval, enforced approval, SHA-256 integrity, connection security code, camera indicator, auto-stop on hidden tab, wipe on leave.
- Removed: voice "join room" command (unsafe) and conflicting duplicate gestures.

## 4.0.1 — Camera start fix
- Fixed: camera never started. `index.html` had two elements with `id="camera"` (the Camera section and the `<video>`), so the script grabbed the section instead of the video and `play()` threw. The video is now `id="cameraVideo"`.
- Camera now starts independently of hand-tracking model loading: if the model download fails, the camera preview stays on and a clear message is shown instead of silently switching the camera off.
- Added specific camera error messages (permission blocked, no camera, camera busy, not HTTPS) and fallback video constraints for webcams that reject 1920×1080.

## 4.0.2 — Transfer activity visible where you are
- Fixed: sent/received files appeared to produce no update because the Activity list only lived on the Dashboard tab. The list (and Download link for received files) now also appears under Files.
- A pink dot appears on the Dashboard/Files tabs when a transfer completes while you are on another section; the "received" toast stays longer.

## 4.1.0 — Swipe-free slide navigation
- Removed swipe-based next/previous (open-palm and V-sign swipes) because they were unreliable.
- Next slide/file: hold **3 fingers up** (index + middle + ring) for ~0.4 s.
- Previous slide/file: hold the **horns sign** (index + pinky up, middle + ring folded) for ~0.4 s.
- Each pose fires once per hold; change pose or lower the hand to repeat. Uses the existing cooldown setting.

## 4.1.1 — Easier "next" gesture
- Next slide is now the held V-sign (index + middle). The 3-finger pose was unreliable (pinky tends to rise, reading as open palm), so it stays only as an alias.
- V-sign is checked before the thumbs gestures so it is not misread.
