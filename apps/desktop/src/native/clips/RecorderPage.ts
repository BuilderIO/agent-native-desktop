export function recorderHtml(assets?: { script: string; styles: string }): string {
  return String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; media-src blob:; img-src data:; connect-src 'self'">
<title>Clips recorder</title><style>@layer engine {
:root{color-scheme:light dark;--bg:#fff;--surface:#f7f7f7;--hover:#f0f0f0;--fg:#171717;--muted:#737373;--border:#e5e5e5;--brand:#1a1a1a;--on-brand:#fff;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg)}
@media(prefers-color-scheme:dark){:root{--bg:#212121;--surface:#262626;--hover:#2e2e2e;--fg:#f5f5f5;--muted:#b0b0b0;--border:#3d3d3d;--brand:#f5f5f5;--on-brand:#171717}}
html,body{margin:0;background:transparent}body{overflow:hidden}@scope (#popover,#controls,#bubble){*{box-sizing:border-box}html,body{margin:0;background:transparent}body{overflow:hidden}button,select{font:inherit;color:inherit}button{cursor:pointer}button:disabled,select:disabled{cursor:default;opacity:.55}button:focus-visible,select:focus-visible{outline:2px solid #2563eb;outline-offset:2px}button{border:0;background:none;border-radius:6px;padding:6px 8px}button:hover{background:var(--hover)}[hidden]{display:none!important}
.popover{width:320px;max-width:100vw;background:var(--bg);border:1px solid var(--border);border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:10px;max-height:100vh;overflow:auto}.header{display:flex;align-items:center;justify-content:space-between;gap:8px}.header h1{font-size:14px;font-weight:600;margin:0}.close{font-size:12px;color:var(--muted)}.row{min-height:40px;display:flex;align-items:center;gap:10px;padding:5px 8px;border-radius:6px}.row:hover{background:var(--surface)}.row label{width:65px;flex-shrink:0}.row select{min-width:0;flex:1;background:transparent;border:0;padding:6px 2px;text-overflow:ellipsis}.row select option{background:var(--bg)}.row input{min-width:0;flex:1;background:transparent;border:0;padding:6px 2px;text-overflow:ellipsis}.device-label{flex:1}.toggle{font-size:12px;padding:4px 9px;min-width:40px;border:1px solid var(--border)}.toggle[aria-pressed=true]{background:var(--brand);color:var(--on-brand);border-color:var(--brand)}.preview{width:100%;height:146px;object-fit:cover;transform:scaleX(-1);border-radius:8px;background:#171717}.meter-row{display:flex;align-items:center;gap:8px;padding:0 8px;color:var(--muted);font-size:11px}.meter{height:4px;flex:1;background:var(--border);border-radius:4px;overflow:hidden}.meter-fill{width:0;height:100%;background:#16a34a}.primary{display:flex;gap:8px;align-items:center;justify-content:center;background:var(--brand);color:var(--on-brand);min-height:40px;width:100%;font-weight:500;border-radius:8px}.primary:hover{opacity:.9;background:var(--brand)}.dot{width:9px;height:9px;border-radius:50%;background:#ef4444;flex-shrink:0}.note{font-size:11px;color:var(--muted);margin:0}.error{color:#b91c1c;font-size:12px;margin:0;overflow-wrap:anywhere}.message{font-size:12px;margin:0}.actions{display:flex;gap:6px}.actions button{flex:1;border:1px solid var(--border)}dialog.mic-off[open]{width:min(320px,calc(100vw - 24px));border:1px solid var(--border);border-radius:14px;background:var(--bg);color:var(--fg);padding:16px;display:flex;flex-direction:column;gap:10px}dialog.mic-off::backdrop{background:rgba(0,0,0,.45)}dialog.mic-off h2{margin:0;font-size:14px;font-weight:600}dialog.mic-off p{margin:0;font-size:12px;color:var(--muted)}dialog.mic-off .actions button{min-height:36px;border-radius:8px}
.pill{display:flex;gap:8px;align-items:center;justify-content:center;padding:8px 10px;background:var(--bg);color:var(--fg);border:1px solid var(--border);border-radius:30px;min-height:48px;width:max-content;max-width:100vw}.elapsed{font-variant-numeric:tabular-nums;min-width:40px;font-size:13px}.pill button{font-size:12px;white-space:nowrap}.pill .stop{background:var(--brand);color:var(--on-brand)}.pill .discard{color:var(--muted)}.drag{-webkit-app-region:drag}.pill button,.header button{-webkit-app-region:no-drag}.bubble{width:100vw;height:100vh;border-radius:50%;overflow:hidden;background:#171717;border:2px solid var(--border)}.bubble video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}.bubble-error{padding:30px 12px;text-align:center;color:#fff;font-size:12px}
.region{display:flex;flex-direction:column;gap:8px}.region-stage{position:relative;width:100%;border-radius:8px;overflow:hidden;background:#171717;touch-action:none;cursor:crosshair}.region-stage video{display:block;width:100%;height:auto}.region-box{position:absolute;border:2px solid var(--brand);box-shadow:0 0 0 9999px rgba(0,0,0,.45);pointer-events:none}.region-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.region-fields label{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted)}.region-fields input{min-width:0;width:100%;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:5px 6px;color:inherit}
@media(prefers-color-scheme:dark){.error{color:#fca5a5}}
}}</style>${assets ? `<link rel="stylesheet" href="${assets.styles}"><script>const enabled = ["#popover", "#controls", "#countdown", "#region", "#guides", "#border", "#preparing", "#bubble", "#settings", "#sign-in"].includes(location.hash.split("?")[0]); document.documentElement.dataset.recorderUi = String(enabled); document.querySelector("link[rel=stylesheet]").disabled = !enabled;</script>` : ""}</head><body>
${assets ? '<div id="recorder-root"></div>' : ""}
<main id="popover" class="popover" hidden>
<header class="header"><h1>New recording</h1><button id="close" class="close" aria-label="Close recorder">Close</button></header>
<input id="system-audio" type="checkbox" hidden checked><div id="setup"><div class="row"><label for="title">Title</label><input id="title" type="text" maxlength="200" value="Desktop recording" placeholder="Desktop recording" aria-label="Recording title"></div>
<div class="row"><label for="mode">Capture</label><select id="mode"><option value="screen">Full screen</option><option value="region">Region</option><option value="window">Window</option><option value="camera">Camera only</option></select></div>
<div class="row" id="source-row"><label for="source">Source</label><select id="source" aria-label="Screen or window"><option value="">Choose a source</option></select><button id="refresh" aria-label="Refresh capture sources">Refresh</button></div>
<div class="row"><label for="camera-device">Camera</label><select id="camera-device" aria-label="Camera device"><option value="">Default camera</option></select><button id="camera" class="toggle" aria-label="Enable camera" aria-pressed="false">Off</button></div>
<video id="preview" class="preview" autoplay playsinline muted hidden aria-label="Camera preview"></video>
<div class="row"><label for="mic-device">Microphone</label><select id="mic-device" aria-label="Microphone device"><option value="">Default microphone</option></select><button id="mic" class="toggle" aria-label="Enable microphone" aria-pressed="false">Off</button></div>
<div class="meter-row"><span id="mic-label">Microphone off</span><div class="meter" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="meter-fill" id="level"></div></div></div>
</div>
<div id="region" class="region" hidden aria-label="Region capture selection"><p class="note" id="region-help">Drag on the preview or enter coordinates, then confirm the region to record.</p><div id="region-stage" class="region-stage"><video id="region-video" autoplay playsinline muted aria-label="Screen source preview"></video><div id="region-box" class="region-box" aria-hidden="true"></div></div><div class="region-fields"><label for="region-x">X <input id="region-x" type="number" min="0" step="1" inputmode="numeric" aria-label="Region left coordinate"></label><label for="region-y">Y <input id="region-y" type="number" min="0" step="1" inputmode="numeric" aria-label="Region top coordinate"></label><label for="region-w">Width <input id="region-w" type="number" min="1" step="1" inputmode="numeric" aria-label="Region width"></label><label for="region-h">Height <input id="region-h" type="number" min="1" step="1" inputmode="numeric" aria-label="Region height"></label></div><p id="region-error" class="error" role="alert" hidden></p><div class="actions"><button id="region-cancel" type="button">Cancel</button><button id="region-confirm" type="button">Record region</button></div></div>
<button id="start" class="primary"><span class="dot" aria-hidden="true"></span><span id="start-label">Start Recording</span></button>
<p id="message" class="message" role="status" hidden></p><p id="error" class="error" role="alert" hidden></p>
<div id="recovery" class="actions" hidden><button id="retry">Retry upload</button><button id="discard-saved">Discard recording</button></div>
<div id="copy" class="actions" hidden><button id="copy-link">Copy link</button></div>
<div id="save" class="actions" hidden><button id="save-copy">Save copy…</button></div>
<p class="note" id="note">Your recording starts after you choose a source.</p>
<dialog id="mic-off" class="mic-off" aria-labelledby="mic-off-title"><h2 id="mic-off-title">Microphone is off</h2><p>This recording won&apos;t include your voice.</p><div class="actions"><button id="mic-off-cancel" type="button">Cancel</button><button id="mic-off-confirm" type="button">Record without microphone</button></div></dialog>
</main>
<main id="controls" class="pill" hidden aria-label="Recording controls"><span class="dot" aria-hidden="true"></span><span id="elapsed" class="elapsed drag">00:00</span><button id="pause">Pause</button><button id="stop" class="stop">Stop</button><button id="discard" class="discard">Discard</button><span id="controls-error" class="error" role="alert" hidden></span></main>
<main id="bubble" class="bubble" hidden><video id="bubble-video" autoplay playsinline muted aria-label="Camera bubble"></video><p id="bubble-error" class="bubble-error" hidden>Camera preview unavailable</p></main>
<script>
'use strict';
(() => {
  window.recorderUi = ${assets ? "true" : "false"};
  const rawBridge = window.recorder;
  let captureToken;
  const producerCommands = new Set(['countdown', 'selectRegion', 'recording', 'status', 'finishing', 'idle', 'discardPending', 'discardCapture', 'appendCapture', 'upload', 'pendingCaptureState', 'releasePending']);
  const bridge = rawBridge && { onCommand: rawBridge.onCommand, request: (command, payload) => rawBridge.request(command, captureToken && producerCommands.has(command) ? { ...payload, captureToken } : payload) };
  const $ = (id) => document.getElementById(id);
  const route = location.hash.slice(1).split('?');
  const mode = route[0] || 'popover';
  if (!['popover', 'controls', 'bubble'].includes(mode) || (window.recorderUi && mode === 'bubble')) return;
  const surface = $(mode);
  if (!surface || !bridge) return;
  surface.hidden = false;
  const streams = new Set();
  const keep = (stream) => { streams.add(stream); return stream; };
  const stopStream = (stream) => { if (!stream) return; for (const track of stream.getTracks()) { if (track.readyState === 'ended') continue; track.stop(); } streams.delete(stream); };
  const cleanErrorText = (error) => { const text = error instanceof Error ? error.message : String(error); return text.replace(/^Error invoking remote method\s+'[^']*'\s*:\s*/i, '').replace(/^Error:\s*/i, '').trim() || 'Something went wrong. Please try again.'; };
  const showError = (error, retry = 'sources') => { const target = mode === 'controls' ? $('controls-error') : mode === 'bubble' ? $('bubble-error') : $('error'); target.setAttribute('data-retry', retry); target.textContent = cleanErrorText(error); target.hidden = false; };
  const clearError = () => { $('error').hidden = true; $('error').textContent = ''; };
  const timeLabel = (ms) => { const seconds = Math.floor(ms / 1000); return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0'); };
  let unsubscribe = () => {};
  let timer;
  let meterTimer;
  let audioContext;
  let captureAudioContext;
  let compositorCleanup = () => {};
  let sourceEndedCleanup = () => {};
  let disposed = false;
  let regionActive = false;
  let regionRect = { x: 0, y: 0, width: 0, height: 0 };
  let regionSource = { width: 0, height: 0 };
  let regionResolve;
  let regionCleanup = () => {};
  const release = () => { clearInterval(timer); clearInterval(meterTimer); compositorCleanup(); compositorCleanup = () => {}; sourceEndedCleanup(); sourceEndedCleanup = () => {}; endRegionUi(); for (const stream of streams) stopStream(stream); if (audioContext) void audioContext.close().catch(() => {}); audioContext = undefined; if (captureAudioContext) void captureAudioContext.close().catch(() => {}); captureAudioContext = undefined; };
  window.addEventListener('unload', () => { disposed = true; unsubscribe(); release(); });
  if (mode === 'controls') {
    let paused = false;
    $('pause').onclick = () => bridge.request('control', { action: paused ? 'resume' : 'pause' }).catch(showError);
    $('stop').onclick = () => bridge.request('control', { action: 'stop' }).catch(showError);
    $('discard').onclick = () => bridge.request('control', { action: 'discard' }).catch(showError);
    unsubscribe = bridge.onCommand((value) => { try { const status = JSON.parse(value); if (!Number.isFinite(status.elapsedMs)) return; paused = status.phase === 'paused'; $('pause').textContent = paused ? 'Resume' : 'Pause'; $('elapsed').textContent = timeLabel(status.elapsedMs); } catch {} });
    return;
  }
  if (mode === 'bubble') {
    const deviceId = new URLSearchParams(route[1] || '').get('cameraDeviceId');
    navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false }).then((stream) => { if (disposed) { stopStream(stream); return; } $('bubble-video').srcObject = keep(stream); }).catch(() => { $('bubble-error').hidden = false; });
    return;
  }
  let cameraStream;
  let micStream;
  let recorder;
  let chunks = [];
  let recordedBytes = 0;
  let appendQueue = Promise.resolve();
  let appendSequence = 0;
  let appendFailure;
  let pendingBlob;
  let pendingMetadata;
  let durationMs = 0;
  let phase = 'idle';
  const setPhase = (next) => {
    const previous = phase;
    phase = next;
    const popover = $('popover');
    if (popover) popover.setAttribute('data-recorder-phase', next);
    const start = $('start');
    if (start) start.setAttribute('data-recorder-phase', next);
    // Current Clips app shows the full-monitor "Preparing recording" overlay while a capture starts
    // (overlays/preparing.tsx + src-tauri clips::show_preparing), then hides it once preparation ends.
    if (next === 'preparing') void bridge.request('showPreparing').catch(() => {});
    else if (previous === 'preparing') void bridge.request('hidePreparing').catch(() => {});
  };
  let discardRequested = false;
  let restartSetup;
  let activeSince = 0;
  let accumulatedMs = 0;
  let cameraGeneration = 0;
  let micGeneration = 0;
  let sourceGeneration = 0;
  let captureGeneration = 0;
  let micConfirmOpen = false;
  let retainFatalError = false;
  let recordingRevoked = false;
  let saveSequence = 0;
  const micDialog = $('mic-off');
  const elapsed = () => accumulatedMs + (phase === 'recording' ? Date.now() - activeSince : 0);
  const publish = () => bridge.request('status', { phase, elapsedMs: elapsed(), micLevel: Math.min(1, (parseFloat($('level').style.width) || 0) / 100) }).catch(() => {});
  const busy = (value) => { $('setup').inert = value; $('start').disabled = value; $('close').disabled = value; };
  // Current Clips app posts a desktop notification when a recording fails to start/upload/save
  // (lib/recording-failure-notifications.ts, app.tsx 3536/4408); the host dedupes and suppresses
  // it while the recorder popover is already on screen.
  const notifyFailure = (kind, id, localCopyVerified) => { void bridge.request('notifyFailure', { kind, id, localCopyVerified }).catch(() => {}); };
  const setMessage = (text) => { $('message').textContent = text; $('message').hidden = !text; };
  const toggleLabel = (id, enabled) => { $(id).setAttribute('aria-pressed', String(enabled)); $(id).textContent = enabled ? 'On' : 'Off'; };
  const stopMeter = () => { clearInterval(meterTimer); meterTimer = undefined; if (audioContext) void audioContext.close().catch(() => {}); audioContext = undefined; $('level').style.width = '0%'; $('level').parentElement.setAttribute('aria-valuenow', '0'); };
  function compositeCamera(displayStream, webcamStream) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    if (!context || typeof canvas.captureStream !== 'function') throw new Error('Camera compositing is unavailable. Turn off the camera or try again.');
    const settings = displayStream.getVideoTracks()[0].getSettings();
    canvas.width = settings.width || 1280; canvas.height = settings.height || 720;
    const attach = (stream) => {
      const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.autoplay = true; video.srcObject = stream;
      Object.assign(video.style, { position: 'fixed', left: '-10000px', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' });
      document.body.appendChild(video); void video.play().catch(() => {}); return video;
    };
    const display = attach(displayStream);
    const webcam = attach(webcamStream);
    const draw = () => {
      if (display.videoWidth > 0 && display.videoHeight > 0) { if (canvas.width !== display.videoWidth) canvas.width = display.videoWidth; if (canvas.height !== display.videoHeight) canvas.height = display.videoHeight; }
      context.fillStyle = '#000'; context.fillRect(0, 0, canvas.width, canvas.height);
      if (display.readyState >= 2) context.drawImage(display, 0, 0, canvas.width, canvas.height);
      if (!webcamStream.getVideoTracks().some((track) => track.readyState === 'live') || webcam.readyState < 2 || !webcam.videoWidth || !webcam.videoHeight) return;
      const dimension = Math.min(canvas.width, canvas.height);
      const size = Math.min(280, Math.max(96, dimension * .18));
      const margin = Math.min(80, Math.max(24, dimension * .04));
      const x = margin, y = canvas.height - size - margin;
      const side = Math.min(webcam.videoWidth, webcam.videoHeight);
      context.save(); context.beginPath(); context.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); context.clip();
      context.translate(x + size, y); context.scale(-1, 1);
      context.drawImage(webcam, (webcam.videoWidth - side) / 2, (webcam.videoHeight - side) / 2, side, side, 0, 0, size, size); context.restore();
    };
    let output;
    let frameLoop;
    const previousCleanup = compositorCleanup;
    compositorCleanup = () => { previousCleanup(); clearInterval(frameLoop); if (output) stopStream(output); for (const video of [display, webcam]) { video.pause(); video.srcObject = null; video.remove(); } };
    output = keep(canvas.captureStream(30));
    frameLoop = setInterval(draw, Math.round(1000 / 30));
    draw();
    return output;
  }
  function normalizeRect(rect, sourceWidth, sourceHeight) {
    const maxWidth = Math.max(1, Math.round(sourceWidth) || 1);
    const maxHeight = Math.max(1, Math.round(sourceHeight) || 1);
    const width = Math.max(1, Math.min(maxWidth, Math.round(rect.width) || 1));
    const height = Math.max(1, Math.min(maxHeight, Math.round(rect.height) || 1));
    const x = Math.max(0, Math.min(maxWidth - width, Math.round(rect.x) || 0));
    const y = Math.max(0, Math.min(maxHeight - height, Math.round(rect.y) || 0));
    return { x, y, width, height };
  }
  function showRegionError(error) { const target = $('region-error'); if (!target) return; target.textContent = error instanceof Error ? error.message : String(error); target.hidden = false; }
  function syncRegionInputs() { $('region-x').value = String(regionRect.x); $('region-y').value = String(regionRect.y); $('region-w').value = String(regionRect.width); $('region-h').value = String(regionRect.height); }
  function renderRegionBox() {
    const box = $('region-box');
    if (!box) return;
    const width = regionSource.width || 1, height = regionSource.height || 1;
    box.style.left = (regionRect.x / width * 100) + '%'; box.style.top = (regionRect.y / height * 100) + '%';
    box.style.width = (regionRect.width / width * 100) + '%'; box.style.height = (regionRect.height / height * 100) + '%';
  }
  function readRegionRect() {
    const read = (id, fallback) => { const raw = $(id).value.trim(); if (raw === '') return fallback; const value = Number(raw); return Number.isFinite(value) ? value : fallback; };
    const width = read('region-w', undefined);
    const height = read('region-h', undefined);
    if (width === undefined || height === undefined) return undefined;
    return normalizeRect({ x: read('region-x', regionRect.x), y: read('region-y', regionRect.y), width, height }, regionSource.width, regionSource.height);
  }
  function endRegionUi() {
    const pending = regionResolve;
    regionActive = false;
    regionResolve = undefined;
    if (typeof pending === 'function') pending(undefined);
    const cleanup = regionCleanup;
    regionCleanup = () => {};
    if (typeof cleanup === 'function') cleanup();
    const video = $('region-video');
    if (video) { try { if (typeof video.pause === 'function') video.pause(); } catch {} video.srcObject = null; }
    const region = $('region');
    if (region) region.hidden = true;
    const error = $('region-error');
    if (error) error.hidden = true;
  }
  function cancelRegion() {
    if (!regionActive) return;
    endRegionUi();
  }
  function completeRegion() {
    if (!regionActive || typeof regionResolve !== 'function') return;
    if (!(regionSource.width > 0) || !(regionSource.height > 0)) { showRegionError(new Error('The screen preview is still loading. Wait for the preview before confirming the region.')); return; }
    const next = readRegionRect();
    if (!next) { showRegionError(new Error('Enter a positive width and height for the region.')); return; }
    const resolve = regionResolve;
    regionRect = next;
    syncRegionInputs(); renderRegionBox();
    resolve({ x: regionRect.x, y: regionRect.y, width: regionRect.width, height: regionRect.height, sourceWidth: regionSource.width, sourceHeight: regionSource.height });
    endRegionUi();
  }
  function wireRegionInteractions(addCleanup, generation) {
    const stage = $('region-stage');
    const video = $('region-video');
    const current = () => regionActive && generation === captureGeneration;
    const toSource = (clientX, clientY) => {
      const bounds = video && typeof video.getBoundingClientRect === 'function' ? video.getBoundingClientRect() : undefined;
      const renderedWidth = bounds && bounds.width > 0 ? bounds.width : regionSource.width || 1;
      const renderedHeight = bounds && bounds.height > 0 ? bounds.height : regionSource.height || 1;
      const scaleX = regionSource.width > 0 ? regionSource.width / renderedWidth : 1;
      const scaleY = regionSource.height > 0 ? regionSource.height / renderedHeight : 1;
      return { x: (clientX - (bounds ? bounds.left : 0)) * scaleX, y: (clientY - (bounds ? bounds.top : 0)) * scaleY };
    };
    const applyDrag = (start, end) => {
      regionRect = normalizeRect({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }, regionSource.width, regionSource.height);
      syncRegionInputs(); renderRegionBox();
    };
    if (stage) {
      let dragging = false;
      let origin = { x: 0, y: 0 };
      stage.onpointerdown = (event) => {
        if (!current()) return;
        event.preventDefault?.();
        dragging = true;
        origin = toSource(event.clientX, event.clientY);
        applyDrag(origin, origin);
        try { if (typeof stage.setPointerCapture === 'function') stage.setPointerCapture(event.pointerId); } catch {}
      };
      stage.onpointermove = (event) => { if (!current() || !dragging) return; applyDrag(origin, toSource(event.clientX, event.clientY)); };
      stage.onpointerup = (event) => { if (!current() || !dragging) return; dragging = false; applyDrag(origin, toSource(event.clientX, event.clientY)); };
      addCleanup(() => { stage.onpointerdown = undefined; stage.onpointermove = undefined; stage.onpointerup = undefined; });
    }
    for (const id of ['region-x', 'region-y', 'region-w', 'region-h']) {
      const input = $(id);
      if (!input) continue;
      const previous = input.onchange;
      input.onchange = () => {
        if (!current()) return;
        const next = readRegionRect();
        if (!next) { showRegionError(new Error('Enter a positive width and height for the region.')); return; }
        regionRect = next; syncRegionInputs(); renderRegionBox();
      };
      addCleanup(() => { input.onchange = previous; });
    }
    const confirm = $('region-confirm');
    const cancel = $('region-cancel');
    if (confirm) { confirm.onclick = () => { if (!current()) return; completeRegion(); }; addCleanup(() => { confirm.onclick = undefined; }); }
    if (cancel) { cancel.onclick = () => { if (!current()) return; cancelRegion(); }; addCleanup(() => { cancel.onclick = undefined; }); }
  }
  function openRegionSelector(display, generation) {
    return new Promise((resolve, reject) => {
      regionActive = true;
      regionSource = { width: 0, height: 0 };
      regionRect = { x: 0, y: 0, width: 0, height: 0 };
      setPhase('region');
      const video = $('region-video');
      let settled = false;
      let deadline;
      const settle = (fn) => {
        if (settled) return false;
        settled = true;
        if (deadline !== undefined) { clearTimeout(deadline); deadline = undefined; }
        fn();
        return true;
      };
      regionResolve = (value) => { settle(() => resolve(value)); };
      const addCleanup = (fn) => { const previous = regionCleanup; regionCleanup = () => { previous(); fn(); }; };
      const fail = (error) => { if (settle(() => reject(error))) endRegionUi(); };
      const addVideoListener = (type, listener) => {
        if (!video || typeof video.addEventListener !== 'function') return;
        video.addEventListener(type, listener);
        addCleanup(() => { if (typeof video.removeEventListener === 'function') video.removeEventListener(type, listener); });
      };
      let playResolved = false;
      let nativeRegionRequested = false;
      const measure = () => {
        if (!regionActive || generation !== captureGeneration) return false;
        if (!playResolved) return false;
        if (!video || !(video.readyState >= 2)) return false;
        const width = video.videoWidth ? Math.round(video.videoWidth) : 0;
        const height = video.videoHeight ? Math.round(video.videoHeight) : 0;
        if (!(width > 0) || !(height > 0)) return false;
        if (regionSource.width === width && regionSource.height === height) return true;
        regionSource = { width, height };
        regionRect = { x: 0, y: 0, width, height };
        if (deadline !== undefined) { clearTimeout(deadline); deadline = undefined; }
        syncRegionInputs(); renderRegionBox();
        if (window.recorderUi && !nativeRegionRequested) {
          nativeRegionRequested = true;
          void bridge.request('selectRegion').then((value) => {
            if (!regionActive || generation !== captureGeneration) return;
            if (value === false) { cancelRegion(); return; }
            if (!value || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(value[key])) || value.x < 0 || value.y < 0 || value.width <= 0 || value.height <= 0 || value.x + value.width > 1.000001 || value.y + value.height > 1.000001) { fail(new Error('The selected region was invalid. Try selecting a region again.')); return; }
            regionRect = { x: value.x * width, y: value.y * height, width: value.width * width, height: value.height * height };
            syncRegionInputs(); completeRegion();
          }, (error) => fail(error));
        }
        return true;
      };
      const sourceTrack = display.getVideoTracks()[0];
      if (sourceTrack && typeof sourceTrack.addEventListener === 'function') {
        const onSourceEnded = () => { fail(new Error('The screen source ended before recording started.')); };
        sourceTrack.addEventListener('ended', onSourceEnded);
        addCleanup(() => { if (typeof sourceTrack.removeEventListener === 'function') sourceTrack.removeEventListener('ended', onSourceEnded); });
      }
      deadline = setTimeout(() => { fail(new Error('The screen preview did not become ready in time. Try again.')); }, 5000);
      if (video) {
        video.srcObject = display;
        addVideoListener('loadedmetadata', measure);
        addVideoListener('loadeddata', measure);
        addVideoListener('error', () => { fail(new Error('The screen preview could not be displayed. Try again.')); });
        let played;
        try { played = typeof video.play === 'function' ? video.play() : undefined; } catch (error) { played = Promise.reject(error); }
        if (played && typeof played.then === 'function') played.then(() => { playResolved = true; measure(); }, (error) => { fail(error instanceof Error ? error : new Error('The screen preview could not be played. Try again.')); });
      }
      $('region').hidden = false;
      $('region-error').hidden = true;
      clearError(); setMessage('');
      measure();
      wireRegionInteractions(addCleanup, generation);
    });
  }
  function cropDisplay(displayStream, rect, onResolutionMismatch) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    if (!context || typeof canvas.captureStream !== 'function') throw new Error('Region cropping is unavailable. Choose a screen and try again.');
    const sourceWidth = rect.sourceWidth;
    const sourceHeight = rect.sourceHeight;
    const region = normalizeRect(rect, sourceWidth, sourceHeight);
    canvas.width = region.width; canvas.height = region.height;
    const attach = (stream) => {
      const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.autoplay = true; video.srcObject = stream;
      Object.assign(video.style, { position: 'fixed', left: '-10000px', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' });
      document.body.appendChild(video); void video.play().catch(() => {}); return video;
    };
    const source = attach(displayStream);
    const draw = () => {
      if (source.readyState < 2 || !(source.videoWidth > 0) || !(source.videoHeight > 0)) return;
      if (source.videoWidth !== sourceWidth || source.videoHeight !== sourceHeight) { if (typeof onResolutionMismatch === 'function') onResolutionMismatch(); return; }
      context.drawImage(source, region.x, region.y, region.width, region.height, 0, 0, canvas.width, canvas.height);
    };
    const previousCleanup = compositorCleanup;
    let output;
    let frameLoop;
    compositorCleanup = () => { previousCleanup(); clearInterval(frameLoop); if (output) stopStream(output); source.pause(); source.srcObject = null; source.remove(); };
    output = keep(canvas.captureStream(30));
    frameLoop = setInterval(draw, Math.round(1000 / 30));
    draw();
    return output;
  }
  async function loadDevices() {
    if (!navigator.mediaDevices.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (disposed) return;
    for (const [kind, id, name] of [['videoinput', 'camera-device', 'camera'], ['audioinput', 'mic-device', 'microphone']]) {
      const previous = $(id).value;
      $(id).replaceChildren();
      const defaultOption = document.createElement('option'); defaultOption.value = ''; defaultOption.textContent = 'Default ' + name; $(id).append(defaultOption);
      let index = 0;
      for (const device of devices.filter((item) => item.kind === kind && item.deviceId)) { const option = document.createElement('option'); option.value = device.deviceId; option.textContent = device.label || name[0].toUpperCase() + name.slice(1) + ' ' + (++index); $(id).append(option); }
      if (devices.some((device) => device.kind === kind && device.deviceId === previous)) $(id).value = previous;
    }
  }
  async function enableCamera(enabled) {
    const generation = ++cameraGeneration;
    stopStream(cameraStream); cameraStream = undefined;
    $('preview').srcObject = null; $('preview').hidden = true;
    toggleLabel('camera', false);
    if (!enabled) return;
    const deviceId = $('camera-device').value;
    const stream = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false });
    if (disposed || generation !== cameraGeneration) { stopStream(stream); return; }
    cameraStream = keep(stream); $('preview').srcObject = stream; $('preview').hidden = false; toggleLabel('camera', true); void loadDevices().catch(showError);
  }
  async function enableMic(enabled) {
    const generation = ++micGeneration;
    stopMeter(); stopStream(micStream); micStream = undefined;
    toggleLabel('mic', false); $('mic-label').textContent = 'Microphone off';
    if (!enabled) return;
    const deviceId = $('mic-device').value;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true, video: false });
    if (disposed || generation !== micGeneration) { stopStream(stream); return; }
    micStream = keep(stream); toggleLabel('mic', true); $('mic-label').textContent = 'Microphone level';
    audioContext = new AudioContext();
    const analyser = audioContext.createAnalyser(); analyser.fftSize = 64; analyser.smoothingTimeConstant = .7;
    audioContext.createMediaStreamSource(stream).connect(analyser);
    try { await audioContext.resume(); } catch (error) { stopMeter(); stopStream(micStream); micStream = undefined; toggleLabel('mic', false); $('mic-label').textContent = 'Microphone off'; throw error; }
    if (disposed || generation !== micGeneration) return;
    const samples = new Uint8Array(analyser.frequencyBinCount);
    meterTimer = setInterval(() => { analyser.getByteFrequencyData(samples); const level = Math.round(Math.min(100, samples.reduce((sum, sample) => sum + sample, 0) / samples.length / 255 * 165)); $('level').style.width = level + '%'; $('level').parentElement.setAttribute('aria-valuenow', String(level)); }, 100);
    void loadDevices().catch(showError);
  }
  async function loadSources() {
    const generation = ++sourceGeneration;
    const kind = $('mode').value;
    const sourceKind = kind === 'region' ? 'screen' : kind;
    $('source-row').hidden = kind === 'camera';
    if (kind === 'camera') return;
    $('source').disabled = true;
    try {
      const sources = await bridge.request('sources', { kind: sourceKind });
      if (disposed || generation !== sourceGeneration) return;
      const previous = $('source').value;
      $('source').replaceChildren();
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = sources.length ? 'Choose a ' + (sourceKind === 'screen' ? 'screen' : 'window') : 'No sources available'; $('source').append(placeholder);
      for (const source of sources) { const option = document.createElement('option'); option.value = source.id; option.textContent = source.name; $('source').append(option); }
      if (sources.some((source) => source.id === previous)) $('source').value = previous;
      else if (sources.length === 1 || (sourceKind === 'screen' && sources.length > 0)) $('source').value = sources[0].id;
    } catch (error) { if (generation === sourceGeneration) showError(error); }
    finally { if (generation === sourceGeneration) $('source').disabled = false; }
  }
  function resetAfterCapture() {
    release(); cameraStream = undefined; micStream = undefined; cameraGeneration++; micGeneration++;
    toggleLabel('camera', false); toggleLabel('mic', false); $('preview').srcObject = null; $('preview').hidden = true; $('mic-label').textContent = 'Microphone off'; $('level').style.width = '0%'; $('save').hidden = true;
  }
  async function upload() {
    if (!pendingBlob || phase === 'uploading' || phase === 'refused') return;
    const generation = captureGeneration;
    const current = () => !disposed && generation === captureGeneration;
    const revoked = () => new Error('Upload stopped: recording account or workspace changed. Your local recording was kept.');
    if (retainFatalError) retainFatalError = false; else clearError();
    setPhase('uploading'); busy(true); $('recovery').hidden = true; $('copy').hidden = true; $('save').hidden = true; $('start-label').textContent = 'Uploading…'; setMessage('Uploading your recording…');
    try {
      const bytes = await pendingBlob.arrayBuffer();
      if (!current()) throw revoked();
      const result = await bridge.request('upload', { bytes, mimeType: pendingBlob.type, durationMs, ...pendingMetadata });
      if (!current() || recordingRevoked) throw revoked();
      if (!result || typeof result.url !== 'string') throw new Error('The upload did not return a finished clip. Your recording is still available to retry.');
      pendingBlob = undefined; pendingMetadata = undefined; chunks = []; setPhase('idle'); setMessage('Recording uploaded. Your clip is ready.');
      $('start-label').textContent = 'Start Recording'; busy(false); $('copy').hidden = false; $('save').hidden = false;
    } catch (error) {
      if (window.recorderUi) {
        try {
          const local = await bridge.request('pendingCaptureState');
          $('recovery').setAttribute('data-retained', String(local && local.savedLocally));
          if (local && local.savedLocally) {
            pendingBlob = undefined; pendingMetadata = undefined; chunks = []; setPhase('idle'); clearError(); busy(false); $('start-label').textContent = 'Start Recording'; $('copy').hidden = true; $('save').hidden = true; $('recovery').hidden = true;
            await bridge.request('releasePending');
            return;
          }
        } catch { /* Keep the only in-memory copy when durable retention is unconfirmed. */ }
      }
      notifyFailure('upload', 'upload:' + generation, false);
      const failure = current() && !recordingRevoked ? error : revoked(); const refused = String(failure).includes('Upload stopped:'); setPhase(refused ? 'refused' : 'failed'); showError(failure, 'upload'); $('copy').hidden = true; setMessage(refused ? 'Upload stopped. Your local recording is retained. Resolve the access or approval issue before continuing.' : 'Your recording is kept here. Retry the upload before closing the recorder.'); $('start-label').textContent = 'Start Recording'; $('start').disabled = true; $('close').disabled = true; $('retry').hidden = refused; $('recovery').hidden = false; $('save').hidden = !current() || recordingRevoked;
    }
  }
  async function finishCapture() {
    captureGeneration++;
    durationMs = elapsed(); setPhase('stopping'); clearInterval(timer); timer = undefined;
    const wasDiscarded = discardRequested;
    if (window.recorderUi) await appendQueue;
    const restart = restartSetup; restartSetup = undefined;
    if (!wasDiscarded) pendingBlob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
    resetAfterCapture(); recorder = undefined;
    try { await bridge.request(window.recorderUi && !wasDiscarded && pendingBlob.size ? 'finishing' : 'idle', { durationMs }); } catch (error) { showError(error); }
    if (wasDiscarded) {
      if (window.recorderUi) await bridge.request('discardCapture');
      chunks = []; pendingBlob = undefined; pendingMetadata = undefined; setPhase('idle'); busy(false); $('start-label').textContent = 'Start Recording'; $('copy').hidden = true; setMessage('Recording discarded.');
      if (restart) {
        const generation = captureGeneration;
        try {
          if (restart.camera) await enableCamera(true);
          if (restart.mic) await enableMic(true);
          if (generation === captureGeneration && !disposed && !recordingRevoked) await beginCapture(restart.title);
        } catch (error) { showError(error, 'recording'); await bridge.request('show').catch(() => {}); }
      }
      return;
    }
    if (!pendingBlob.size) { setPhase('idle'); pendingBlob = undefined; pendingMetadata = undefined; chunks = []; busy(false); $('start-label').textContent = 'Start Recording'; showError(new Error('The recording was empty. Choose a capture source and try again.')); return; }
    await upload();
  }
  function readTitle() {
    const title = $('title').value.trim() || 'Desktop recording';
    if (title.length > 200 || /[\u0000-\u001f\u007f]/.test(title)) { showError(new Error('Use a title of at most 200 characters without control characters.')); return undefined; }
    return title;
  }
  function closeMicConfirm() {
    if (!micConfirmOpen) return;
    micConfirmOpen = false;
    if (micDialog && typeof micDialog.close === 'function') { try { if (window.recorderUi) micDialog.removeAttribute('open'); else micDialog.close(); } catch {} }
  }
  function confirmMicOff() {
    if (!micConfirmOpen) return;
    const title = readTitle();
    if (title === undefined) { closeMicConfirm(); return; }
    closeMicConfirm();
    void beginCapture(title);
  }
  function start() {
    if (phase !== 'idle') return;
    clearError();
    const title = readTitle();
    if (title === undefined) return;
    if (!micStream) {
      if (micConfirmOpen) return;
      if (!micDialog || typeof micDialog.showModal !== 'function') { showError(new Error('The microphone confirmation dialog is unavailable. Turn on the microphone or try again.')); return; }
      micConfirmOpen = true;
      try { if (window.recorderUi) micDialog.setAttribute('open', ''); else micDialog.showModal(); } catch (error) { micConfirmOpen = false; showError(error); }
      return;
    }
    void beginCapture(title);
  }
  // Source record.tsx 3775-3798: the restart key during the countdown cancels this attempt and starts a
  // new one with the same options. The flag is set by the command below and read once the overlay has
  // actually closed, so the restart cannot be lost to a message arriving after the cancel.
  let pendingRestartCountdown = false;
  async function beginCapture(title) {
    const generation = ++captureGeneration;
    const current = () => !disposed && generation === captureGeneration;
    // The source keeps the mode-specific start label while recordingStartPending and shows the
    // start-loading shimmer instead (app.tsx 4839/5455), so do not swap in a transient label.
    clearError(); setMessage(''); busy(true); $('copy').hidden = true; $('save').hidden = true; setPhase('preparing');
    try {
      const prepared = await bridge.request('prepare');
      captureToken = prepared && prepared.captureToken;
      if (!current()) return;
      recordingRevoked = false;
      $('save-copy').disabled = false;
      const captureMode = $('mode').value;
      const systemAudio = $('system-audio').checked === true;
      if (captureMode === 'camera' && systemAudio) throw new Error('Turn off Record system audio for a camera-only recording.');
      let capture;
      let sourceStream;
      let regionCapture;
      const stopForResolutionChange = () => {
        if (disposed || generation !== captureGeneration) return;
        if (!recorder || recorder.state === 'inactive') return;
        discardRequested = false; accumulatedMs = elapsed(); setPhase('stopping');
        retainFatalError = true;
        showError(new Error('The screen source resolution changed. The recording was stopped to keep the selected region exact.'));
        recorder.stop();
      };
      if (captureMode === 'camera') {
        if (!cameraStream) await enableCamera(true);
        capture = cameraStream;
      } else {
        if (!$('source').value) throw new Error('Choose a screen or window before recording.');
        await bridge.request('select', { id: $('source').value, systemAudio });
        if (!current()) return;
        const display = keep(await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: systemAudio }));
        if (!current()) { stopStream(display); return; }
        sourceStream = display;
        if (captureMode === 'region') {
          const region = await openRegionSelector(display, generation);
          if (!current()) { stopStream(display); return; }
          if (!region) { stopStream(display); setMessage(''); setPhase('idle'); busy(false); $('start-label').textContent = 'Start Recording'; return; }
          regionCapture = region;
          capture = cropDisplay(display, region, stopForResolutionChange);
        } else {
          capture = display;
        }
      }
      if (!current()) { stopStream(capture); return; }
      const video = captureMode !== 'camera' && cameraStream ? compositeCamera(capture, cameraStream) : capture;
      const systemTracks = systemAudio ? (sourceStream || capture).getAudioTracks() : [];
      if (systemAudio && (!systemTracks.length || systemTracks.some((track) => track.readyState === 'ended'))) throw new Error('System audio recording permission required. Open System Settings and allow System Audio Recording, or turn off Record system audio.');
      let audioTracks = [...systemTracks, ...(micStream ? micStream.getAudioTracks() : [])];
      if (audioTracks.length > 1) {
        captureAudioContext = new AudioContext();
        const mixed = captureAudioContext.createMediaStreamDestination();
        for (const track of audioTracks) captureAudioContext.createMediaStreamSource(new MediaStream([track])).connect(mixed);
        keep(mixed.stream);
        await captureAudioContext.resume();
        audioTracks = mixed.stream.getAudioTracks();
      }
      if (!current()) return;
      const stream = new MediaStream([...video.getVideoTracks(), ...audioTracks]);
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type));
      if (window.recorderUi) {
        setPhase('countdown');
        const proceed = await bridge.request('countdown');
        if (!current()) return;
        if (proceed === false) { setPhase('idle'); resetAfterCapture(); busy(false); $('start-label').textContent = 'Start Recording'; await bridge.request('idle'); if (pendingRestartCountdown) { pendingRestartCountdown = false; void beginCapture(title); } return; }
        setPhase('preparing');
      }
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const settings = video.getVideoTracks()[0].getSettings();
      pendingMetadata = { hasCamera: !!cameraStream, hasAudio: audioTracks.length > 0, width: regionCapture ? regionCapture.width : settings.width, height: regionCapture ? regionCapture.height : settings.height, title };
      chunks = []; recordedBytes = 0; appendQueue = Promise.resolve(); appendSequence = 0; appendFailure = undefined; pendingBlob = undefined; discardRequested = false; accumulatedMs = 0; activeSince = Date.now(); $('note').textContent = 'Your recording starts after you choose a source.';
      recorder.ondataavailable = (event) => { if (event.data.size) {
        chunks.push(event.data); recordedBytes += event.data.size;
        if (window.recorderUi && !discardRequested) {
          const sequence = appendSequence++; const chunk = event.data; const at = Math.max(1, elapsed());
          appendQueue = appendQueue.then(async () => {
            if (appendFailure) return;
            const bytes = await chunk.arrayBuffer();
            const receipt = await bridge.request('appendCapture', { sequence, bytes, mimeType: chunk.type || mimeType || 'video/webm', durationMs: at, title });
            if (!receipt || receipt.nextSequence !== sequence + 1) throw new Error('The local recording copy was not confirmed.');
          }).catch((error) => { appendFailure = error; if (recorder && recorder.state !== 'inactive') { accumulatedMs = elapsed(); setPhase('stopping'); recorder.stop(); } });
        }
      } if (recordedBytes >= 480 * 1024 * 1024 && recorder && recorder.state !== 'inactive') { $('note').textContent = 'Recording stopped at the size limit to save your clip.'; accumulatedMs = elapsed(); setPhase('stopping'); recorder.stop(); } };
      recorder.onstop = () => { void finishCapture().catch(showError); };
      recorder.onerror = () => { showError(new Error('Recording stopped unexpectedly. Any captured video will be kept for upload.')); if (recorder && recorder.state !== 'inactive') recorder.stop(); };
      const stopOnSourceEnd = () => {
        if (!current() || !recorder || recorder.state === 'inactive') return;
        discardRequested = false; accumulatedMs = elapsed(); setPhase('stopping'); recorder.stop();
      };
      const watchEnded = (endedStream) => {
        const endedTrack = endedStream && endedStream.getVideoTracks()[0];
        if (!endedTrack || typeof endedTrack.addEventListener !== 'function') return;
        endedTrack.addEventListener('ended', stopOnSourceEnd);
        const previous = sourceEndedCleanup;
        sourceEndedCleanup = () => { previous(); if (typeof endedTrack.removeEventListener === 'function') endedTrack.removeEventListener('ended', stopOnSourceEnd); };
      };
      watchEnded(sourceStream || capture);
      recorder.start(1000); setPhase('recording'); if (!window.recorderUi) stopMeter();
      await bridge.request('recording', { ...(regionCapture ? { region: { x: regionCapture.x / regionCapture.sourceWidth, y: regionCapture.y / regionCapture.sourceHeight, width: regionCapture.width / regionCapture.sourceWidth, height: regionCapture.height / regionCapture.sourceHeight } } : {}), camera: captureMode !== 'camera' && !!cameraStream, cameraDeviceId: cameraStream ? cameraStream.getVideoTracks()[0].getSettings().deviceId || $('camera-device').value : '' });
      if (!current()) return;
      await publish(); if (current()) timer = setInterval(publish, window.recorderUi ? 100 : 1000);
    } catch (error) {
      if (!current()) return;
      if (recorder && recorder.state !== 'inactive') { discardRequested = false; accumulatedMs = elapsed(); setPhase('stopping'); recorder.stop(); }
      else { setPhase('idle'); resetAfterCapture(); busy(false); $('start-label').textContent = 'Start Recording'; await bridge.request('idle').catch(() => {}); }
      notifyFailure('start', 'start:' + generation, false);
      showError(error, 'recording');
    }
  }
  async function control(action) {
    if (action === 'hide' && phase === 'idle') { closeMicConfirm(); resetAfterCapture(); return; }
    if (action === 'hide' && phase === 'region') {
      closeMicConfirm();
      captureGeneration++;
      if (regionActive) cancelRegion();
      setPhase('idle');
      resetAfterCapture();
      busy(false);
      $('start-label').textContent = 'Start Recording';
      return;
    }
    if (action === 'revoke') {
      closeMicConfirm();
      recordingRevoked = true;
      $('copy').hidden = true;
      $('save').hidden = true;
      $('retry').hidden = true;
      setMessage('');
      captureGeneration++;
      if (recorder && recorder.state !== 'inactive') { discardRequested = false; accumulatedMs = elapsed(); setPhase('stopping'); recorder.stop(); }
      else if (phase === 'preparing' || phase === 'countdown' || phase === 'idle' || phase === 'region') { const wasIdle = phase === 'idle'; if (regionActive) cancelRegion(); setPhase('idle'); resetAfterCapture(); busy(false); $('start-label').textContent = 'Start Recording'; if (!wasIdle) showError(new Error('Recording stopped because the signed-in account or workspace changed.')); await bridge.request('idle'); }
      return;
    }
    if (action === 'release-capture') { captureGeneration++; captureToken = undefined; recordingRevoked = false; pendingBlob = undefined; pendingMetadata = undefined; chunks = []; setPhase('idle'); resetAfterCapture(); busy(false); $('start-label').textContent = 'Start Recording'; $('recovery').hidden = true; $('copy').hidden = true; setMessage(''); return; }
    if (action === 'restart-countdown' && phase === 'countdown') { pendingRestartCountdown = true; await bridge.request('control', { action: 'cancel-countdown' }); return; }
    if (!recorder) return;

    if (action === 'camera-off') { await enableCamera(false); return; }
    if (action === 'toggle-pause') action = phase === 'paused' ? 'resume' : 'pause';
    if (action === 'restart' && (phase === 'recording' || phase === 'paused')) { restartSetup = { camera: !!cameraStream, mic: !!micStream, title: readTitle() }; action = 'discard'; }
    if (action === 'pause' && phase === 'recording') { accumulatedMs = elapsed(); recorder.pause(); setPhase('paused'); await publish(); }
    else if (action === 'resume' && phase === 'paused') { recorder.resume(); activeSince = Date.now(); setPhase('recording'); await publish(); }
    else if ((action === 'stop' || action === 'discard') && (phase === 'recording' || phase === 'paused')) { discardRequested = action === 'discard'; durationMs = elapsed(); accumulatedMs = durationMs; setPhase('stopping'); recorder.stop(); }
  }
  $('mode').onchange = () => { clearError(); void loadSources(); };
  $('refresh').onclick = () => { clearError(); void loadSources(); };
  $('camera').onclick = () => { clearError(); void enableCamera(!cameraStream).catch((error) => showError(error, 'camera')); };
  $('mic').onclick = () => { clearError(); void enableMic(!micStream).catch((error) => showError(error, 'microphone')); };
  $('camera-device').onchange = () => { if (cameraStream) { clearError(); void enableCamera(true).catch((error) => showError(error, 'camera')); } };
  $('mic-device').onchange = () => { if (micStream) { clearError(); void enableMic(true).catch((error) => showError(error, 'microphone')); } };
  $('start').onclick = () => { void start(); };
  $('mic-off-confirm').onclick = () => { confirmMicOff(); };
  $('mic-off-cancel').onclick = () => { closeMicConfirm(); };
  if (micDialog && typeof micDialog.addEventListener === 'function') micDialog.addEventListener('cancel', () => { closeMicConfirm(); });
  $('close').onclick = () => { resetAfterCapture(); void bridge.request('close').catch(showError); };
  $('retry').onclick = () => { void upload(); };
  $('copy-link').onclick = async () => { const generation = captureGeneration; const current = () => generation === captureGeneration && !$('copy').hidden; clearError(); $('copy-link').disabled = true; try { await bridge.request('copyLink'); if (current()) setMessage('Link copied.'); } catch (error) { if (current()) { setMessage(''); showError(error); } } finally { $('copy-link').disabled = false; } };
  $('discard-saved').onclick = async () => { $('discard-saved').disabled = true; try { await bridge.request('discardPending'); pendingBlob = undefined; pendingMetadata = undefined; chunks = []; setPhase('idle'); $('recovery').hidden = true; $('retry').hidden = false; $('save').hidden = true; setMessage('Recording discarded.'); clearError(); busy(false); } catch (error) { showError(error); } finally { $('discard-saved').disabled = false; } };
  $('save-copy').onclick = async () => { if ($('save').hidden) return; const generation = captureGeneration; const sequence = ++saveSequence; const current = () => !disposed && generation === captureGeneration && !recordingRevoked && !$('save').hidden; $('save-copy').disabled = true; try { const result = await bridge.request('saveLocal'); if (!current()) return; if (result && result.status === 'saved') { clearError(); setMessage('Local copy saved.'); } else if (!result || result.status !== 'cancelled') throw new Error('The local copy was not confirmed. Try saving again.'); } catch (error) { notifyFailure('save', 'save:' + sequence, false); if (current()) showError(error); } finally { if (sequence === saveSequence) $('save-copy').disabled = false; } };
  unsubscribe = bridge.onCommand((action) => { void control(action).catch(showError); });
  document.addEventListener('keydown', (event) => { if (event.key !== 'Escape' || event.defaultPrevented) return; if (window.recorderUi && document.querySelector('[role=menu], [role=alertdialog]')) return; if (micConfirmOpen) closeMicConfirm(); else if (regionActive) cancelRegion(); else if (phase === 'idle') $('close').click(); });
  void loadSources();
  void loadDevices().catch(showError);
})();
</script>${assets ? `<script src="${assets.script}"></script>` : ""}</body></html>`;
}
