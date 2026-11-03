export function recorderHtml(): string {
  return String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src blob:; img-src data:">
<title>Clips recorder</title><style>
:root{color-scheme:light dark;--bg:#fff;--surface:#f7f7f7;--hover:#f0f0f0;--fg:#171717;--muted:#737373;--border:#e5e5e5;--brand:#1a1a1a;--on-brand:#fff;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg)}
@media(prefers-color-scheme:dark){:root{--bg:#212121;--surface:#262626;--hover:#2e2e2e;--fg:#f5f5f5;--muted:#b0b0b0;--border:#3d3d3d;--brand:#f5f5f5;--on-brand:#171717}}
*{box-sizing:border-box}html,body{margin:0;background:transparent}body{overflow:hidden}button,select{font:inherit;color:inherit}button{cursor:pointer}button:disabled,select:disabled{cursor:default;opacity:.55}button:focus-visible,select:focus-visible{outline:2px solid #2563eb;outline-offset:2px}button{border:0;background:none;border-radius:6px;padding:6px 8px}button:hover{background:var(--hover)}[hidden]{display:none!important}
.popover{width:320px;max-width:100vw;background:var(--bg);border:1px solid var(--border);border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:10px;max-height:100vh;overflow:auto}.header{display:flex;align-items:center;justify-content:space-between;gap:8px}.header h1{font-size:14px;font-weight:600;margin:0}.close{font-size:12px;color:var(--muted)}.row{min-height:40px;display:flex;align-items:center;gap:10px;padding:5px 8px;border-radius:6px}.row:hover{background:var(--surface)}.row label{width:65px;flex-shrink:0}.row select{min-width:0;flex:1;background:transparent;border:0;padding:6px 2px;text-overflow:ellipsis}.row select option{background:var(--bg)}.row input{min-width:0;flex:1;background:transparent;border:0;padding:6px 2px;text-overflow:ellipsis}.device-label{flex:1}.toggle{font-size:12px;padding:4px 9px;min-width:40px;border:1px solid var(--border)}.toggle[aria-pressed=true]{background:var(--brand);color:var(--on-brand);border-color:var(--brand)}.preview{width:100%;height:146px;object-fit:cover;transform:scaleX(-1);border-radius:8px;background:#171717}.meter-row{display:flex;align-items:center;gap:8px;padding:0 8px;color:var(--muted);font-size:11px}.meter{height:4px;flex:1;background:var(--border);border-radius:4px;overflow:hidden}.meter-fill{width:0;height:100%;background:#16a34a}.primary{display:flex;gap:8px;align-items:center;justify-content:center;background:var(--brand);color:var(--on-brand);min-height:40px;width:100%;font-weight:500;border-radius:8px}.primary:hover{opacity:.9;background:var(--brand)}.dot{width:9px;height:9px;border-radius:50%;background:#ef4444;flex-shrink:0}.note{font-size:11px;color:var(--muted);margin:0}.error{color:#b91c1c;font-size:12px;margin:0;overflow-wrap:anywhere}.message{font-size:12px;margin:0}.actions{display:flex;gap:6px}.actions button{flex:1;border:1px solid var(--border)}dialog.mic-off[open]{width:min(320px,calc(100vw - 24px));border:1px solid var(--border);border-radius:14px;background:var(--bg);color:var(--fg);padding:16px;display:flex;flex-direction:column;gap:10px}dialog.mic-off::backdrop{background:rgba(0,0,0,.45)}dialog.mic-off h2{margin:0;font-size:14px;font-weight:600}dialog.mic-off p{margin:0;font-size:12px;color:var(--muted)}dialog.mic-off .actions button{min-height:36px;border-radius:8px}
.pill{display:flex;gap:8px;align-items:center;justify-content:center;padding:8px 10px;background:var(--bg);color:var(--fg);border:1px solid var(--border);border-radius:30px;min-height:48px;width:max-content;max-width:100vw}.elapsed{font-variant-numeric:tabular-nums;min-width:40px;font-size:13px}.pill button{font-size:12px;white-space:nowrap}.pill .stop{background:var(--brand);color:var(--on-brand)}.pill .discard{color:var(--muted)}.drag{-webkit-app-region:drag}.pill button,.header button{-webkit-app-region:no-drag}.bubble{width:100vw;height:100vh;border-radius:50%;overflow:hidden;background:#171717;border:2px solid var(--border)}.bubble video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}.bubble-error{padding:30px 12px;text-align:center;color:#fff;font-size:12px}
@media(prefers-color-scheme:dark){.error{color:#fca5a5}}
</style></head><body>
<main id="popover" class="popover" hidden>
<header class="header"><h1>New recording</h1><button id="close" class="close" aria-label="Close recorder">Close</button></header>
<div id="setup"><div class="row"><label for="title">Title</label><input id="title" type="text" maxlength="200" value="Desktop recording" placeholder="Desktop recording" aria-label="Recording title"></div>
<div class="row"><label for="mode">Capture</label><select id="mode"><option value="screen">Full screen</option><option value="window">Window</option><option value="camera">Camera only</option></select></div>
<div class="row" id="source-row"><label for="source">Source</label><select id="source" aria-label="Screen or window"><option value="">Choose a source</option></select><button id="refresh" aria-label="Refresh capture sources">Refresh</button></div>
<div class="row"><label for="camera-device">Camera</label><select id="camera-device" aria-label="Camera device"><option value="">Default camera</option></select><button id="camera" class="toggle" aria-label="Enable camera" aria-pressed="false">Off</button></div>
<video id="preview" class="preview" autoplay playsinline muted hidden aria-label="Camera preview"></video>
<div class="row"><label for="mic-device">Microphone</label><select id="mic-device" aria-label="Microphone device"><option value="">Default microphone</option></select><button id="mic" class="toggle" aria-label="Enable microphone" aria-pressed="false">Off</button></div>
<div class="meter-row"><span id="mic-label">Microphone off</span><div class="meter" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="meter-fill" id="level"></div></div></div>
</div>
<button id="start" class="primary"><span class="dot" aria-hidden="true"></span><span id="start-label">Start Recording</span></button>
<p id="message" class="message" role="status" hidden></p><p id="error" class="error" role="alert" hidden></p>
<div id="recovery" class="actions" hidden><button id="retry">Retry upload</button><button id="discard-saved">Discard recording</button></div>
<div id="copy" class="actions" hidden><button id="copy-link">Copy link</button></div>
<p class="note" id="note">Your recording starts after you choose a source.</p>
<dialog id="mic-off" class="mic-off" aria-labelledby="mic-off-title"><h2 id="mic-off-title">Microphone is off</h2><p>This recording won&apos;t include your voice.</p><div class="actions"><button id="mic-off-cancel" type="button">Cancel</button><button id="mic-off-confirm" type="button">Record without microphone</button></div></dialog>
</main>
<main id="controls" class="pill" hidden aria-label="Recording controls"><span class="dot" aria-hidden="true"></span><span id="elapsed" class="elapsed drag">00:00</span><button id="pause">Pause</button><button id="stop" class="stop">Stop</button><button id="discard" class="discard">Discard</button><span id="controls-error" class="error" role="alert" hidden></span></main>
<main id="bubble" class="bubble" hidden><video id="bubble-video" autoplay playsinline muted aria-label="Camera bubble"></video><p id="bubble-error" class="bubble-error" hidden>Camera preview unavailable</p></main>
<script>
'use strict';
(() => {
  const bridge = window.recorder;
  const $ = (id) => document.getElementById(id);
  const route = location.hash.slice(1).split('?');
  const mode = route[0] || 'popover';
  const surface = $(mode);
  if (!surface || !bridge) return;
  surface.hidden = false;
  const streams = new Set();
  const keep = (stream) => { streams.add(stream); return stream; };
  const stopStream = (stream) => { if (!stream) return; stream.getTracks().forEach((track) => track.stop()); streams.delete(stream); };
  const showError = (error) => { const target = mode === 'controls' ? $('controls-error') : mode === 'bubble' ? $('bubble-error') : $('error'); target.textContent = error instanceof Error ? error.message : String(error); target.hidden = false; };
  const clearError = () => { $('error').hidden = true; $('error').textContent = ''; };
  const timeLabel = (ms) => { const seconds = Math.floor(ms / 1000); return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0'); };
  let unsubscribe = () => {};
  let timer;
  let meterTimer;
  let audioContext;
  let compositorCleanup = () => {};
  let disposed = false;
  const release = () => { clearInterval(timer); clearInterval(meterTimer); compositorCleanup(); compositorCleanup = () => {}; for (const stream of streams) stopStream(stream); if (audioContext) void audioContext.close().catch(() => {}); audioContext = undefined; };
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
  let pendingBlob;
  let pendingMetadata;
  let durationMs = 0;
  let phase = 'idle';
  let discardRequested = false;
  let activeSince = 0;
  let accumulatedMs = 0;
  let cameraGeneration = 0;
  let micGeneration = 0;
  let sourceGeneration = 0;
  let captureGeneration = 0;
  let micConfirmOpen = false;
  const micDialog = $('mic-off');
  const elapsed = () => accumulatedMs + (phase === 'recording' ? Date.now() - activeSince : 0);
  const publish = () => bridge.request('status', { phase, elapsedMs: elapsed() }).catch(() => {});
  const busy = (value) => { $('setup').inert = value; $('start').disabled = value; $('close').disabled = value; };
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
      if (webcam.readyState < 2 || !webcam.videoWidth || !webcam.videoHeight) return;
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
    compositorCleanup = () => { clearInterval(frameLoop); if (output) stopStream(output); for (const video of [display, webcam]) { video.pause(); video.srcObject = null; video.remove(); } };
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
    $('source-row').hidden = kind === 'camera';
    if (kind === 'camera') return;
    $('source').disabled = true;
    try {
      const sources = await bridge.request('sources', { kind });
      if (disposed || generation !== sourceGeneration) return;
      const previous = $('source').value;
      $('source').replaceChildren();
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = sources.length ? 'Choose a ' + (kind === 'screen' ? 'screen' : 'window') : 'No sources available'; $('source').append(placeholder);
      for (const source of sources) { const option = document.createElement('option'); option.value = source.id; option.textContent = source.name; $('source').append(option); }
      if (sources.some((source) => source.id === previous)) $('source').value = previous;
      else if (sources.length === 1) $('source').value = sources[0].id;
    } catch (error) { if (generation === sourceGeneration) showError(error); }
    finally { if (generation === sourceGeneration) $('source').disabled = false; }
  }
  function resetAfterCapture() {
    release(); cameraStream = undefined; micStream = undefined; cameraGeneration++; micGeneration++;
    toggleLabel('camera', false); toggleLabel('mic', false); $('preview').srcObject = null; $('preview').hidden = true; $('mic-label').textContent = 'Microphone off'; $('level').style.width = '0%';
  }
  async function upload() {
    if (!pendingBlob || phase === 'uploading' || phase === 'refused') return;
    const generation = captureGeneration;
    const current = () => !disposed && generation === captureGeneration;
    const revoked = () => new Error('Upload stopped: recording account or workspace changed. Your local recording was kept.');
    clearError(); phase = 'uploading'; busy(true); $('recovery').hidden = true; $('copy').hidden = true; $('start-label').textContent = 'Uploading…'; setMessage('Uploading your recording…');
    try {
      const bytes = await pendingBlob.arrayBuffer();
      if (!current()) throw revoked();
      const result = await bridge.request('upload', { bytes, mimeType: pendingBlob.type, durationMs, ...pendingMetadata });
      if (!current()) throw revoked();
      if (!result || typeof result.url !== 'string') throw new Error('The upload did not return a finished clip. Your recording is still available to retry.');
      pendingBlob = undefined; pendingMetadata = undefined; chunks = []; phase = 'idle'; setMessage('Recording uploaded. Your clip is ready.');
      $('start-label').textContent = 'Start Recording'; busy(false); $('copy').hidden = false;
    } catch (error) { const failure = current() ? error : revoked(); const refused = String(failure).includes('Upload stopped:'); phase = refused ? 'refused' : 'failed'; showError(failure); $('copy').hidden = true; setMessage(refused ? 'Upload stopped. Your local recording is retained. Resolve the access or approval issue before continuing.' : 'Your recording is kept here. Retry the upload before closing the recorder.'); $('start-label').textContent = 'Start Recording'; $('start').disabled = true; $('close').disabled = true; $('retry').hidden = refused; $('recovery').hidden = false; }
  }
  async function finishCapture() {
    captureGeneration++;
    durationMs = elapsed(); phase = 'stopping'; clearInterval(timer); timer = undefined;
    const wasDiscarded = discardRequested;
    if (!wasDiscarded) pendingBlob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
    resetAfterCapture(); recorder = undefined;
    try { await bridge.request('idle'); } catch (error) { showError(error); }
    if (wasDiscarded) { chunks = []; pendingBlob = undefined; pendingMetadata = undefined; phase = 'idle'; busy(false); $('start-label').textContent = 'Start Recording'; $('copy').hidden = true; setMessage('Recording discarded.'); return; }
    if (!pendingBlob.size) { phase = 'idle'; pendingBlob = undefined; pendingMetadata = undefined; chunks = []; busy(false); $('start-label').textContent = 'Start Recording'; showError(new Error('The recording was empty. Choose a capture source and try again.')); return; }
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
    if (micDialog && typeof micDialog.close === 'function') { try { micDialog.close(); } catch {} }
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
      try { micDialog.showModal(); } catch (error) { micConfirmOpen = false; showError(error); }
      return;
    }
    void beginCapture(title);
  }
  async function beginCapture(title) {
    const generation = ++captureGeneration;
    const current = () => !disposed && generation === captureGeneration;
    clearError(); setMessage(''); busy(true); $('copy').hidden = true; $('start-label').textContent = 'Preparing…'; phase = 'preparing';
    try {
      await bridge.request('prepare');
      if (!current()) return;
      const captureMode = $('mode').value;
      let capture;
      if (captureMode === 'camera') {
        if (!cameraStream) await enableCamera(true);
        capture = cameraStream;
      } else {
        if (!$('source').value) throw new Error('Choose a screen or window before recording.');
        await bridge.request('select', { id: $('source').value });
        if (!current()) return;
        capture = keep(await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false }));
      }
      if (!current()) { stopStream(capture); return; }
      const video = captureMode !== 'camera' && cameraStream ? compositeCamera(capture, cameraStream) : capture;
      const stream = new MediaStream([...video.getVideoTracks(), ...(micStream ? micStream.getAudioTracks() : [])]);
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const settings = video.getVideoTracks()[0].getSettings();
      pendingMetadata = { hasCamera: !!cameraStream, hasAudio: !!micStream && micStream.getAudioTracks().length > 0, width: settings.width, height: settings.height, title };
      chunks = []; recordedBytes = 0; pendingBlob = undefined; discardRequested = false; accumulatedMs = 0; activeSince = Date.now(); $('note').textContent = 'Your recording starts after you choose a source.';
      recorder.ondataavailable = (event) => { if (event.data.size) { chunks.push(event.data); recordedBytes += event.data.size; } if (recordedBytes >= 480 * 1024 * 1024 && recorder && recorder.state !== 'inactive') { $('note').textContent = 'Recording stopped at the size limit to save your clip.'; accumulatedMs = elapsed(); phase = 'stopping'; recorder.stop(); } };
      recorder.onstop = () => { void finishCapture().catch(showError); };
      recorder.onerror = () => { showError(new Error('Recording stopped unexpectedly. Any captured video will be kept for upload.')); if (recorder && recorder.state !== 'inactive') recorder.stop(); };
      capture.getVideoTracks()[0].addEventListener('ended', () => { if (recorder && recorder.state !== 'inactive') recorder.stop(); });
      recorder.start(1000); phase = 'recording'; stopMeter();
      await bridge.request('recording', { camera: captureMode !== 'camera' && !!cameraStream, cameraDeviceId: cameraStream ? cameraStream.getVideoTracks()[0].getSettings().deviceId || $('camera-device').value : '' });
      if (!current()) return;
      await publish(); if (current()) timer = setInterval(publish, 1000);
    } catch (error) {
      if (!current()) return;
      if (recorder && recorder.state !== 'inactive') { discardRequested = false; accumulatedMs = elapsed(); phase = 'stopping'; recorder.stop(); }
      else { phase = 'idle'; resetAfterCapture(); busy(false); $('start-label').textContent = 'Start Recording'; await bridge.request('idle').catch(() => {}); }
      showError(error);
    }
  }
  async function control(action) {
    if (action === 'hide' && phase === 'idle') { closeMicConfirm(); resetAfterCapture(); return; }
    if (action === 'revoke') {
      closeMicConfirm();
      $('copy').hidden = true;
      setMessage('');
      captureGeneration++;
      if (recorder && recorder.state !== 'inactive') { discardRequested = false; accumulatedMs = elapsed(); phase = 'stopping'; recorder.stop(); }
      else if (phase === 'preparing' || phase === 'idle') { phase = 'idle'; resetAfterCapture(); busy(false); $('start-label').textContent = 'Start Recording'; showError(new Error('Recording stopped because the signed-in account or workspace changed.')); await bridge.request('idle'); }
      return;
    }
    if (!recorder) return;
    if (action === 'pause' && phase === 'recording') { accumulatedMs = elapsed(); recorder.pause(); phase = 'paused'; await publish(); }
    else if (action === 'resume' && phase === 'paused') { recorder.resume(); activeSince = Date.now(); phase = 'recording'; await publish(); }
    else if ((action === 'stop' || action === 'discard') && (phase === 'recording' || phase === 'paused')) { discardRequested = action === 'discard'; durationMs = elapsed(); accumulatedMs = durationMs; phase = 'stopping'; recorder.stop(); }
  }
  $('mode').onchange = () => { clearError(); void loadSources(); };
  $('refresh').onclick = () => { clearError(); void loadSources(); };
  $('camera').onclick = () => { clearError(); void enableCamera(!cameraStream).catch(showError); };
  $('mic').onclick = () => { clearError(); void enableMic(!micStream).catch(showError); };
  $('camera-device').onchange = () => { if (cameraStream) { clearError(); void enableCamera(true).catch(showError); } };
  $('mic-device').onchange = () => { if (micStream) { clearError(); void enableMic(true).catch(showError); } };
  $('start').onclick = () => { void start(); };
  $('mic-off-confirm').onclick = () => { confirmMicOff(); };
  $('mic-off-cancel').onclick = () => { closeMicConfirm(); };
  if (micDialog && typeof micDialog.addEventListener === 'function') micDialog.addEventListener('cancel', () => { closeMicConfirm(); });
  $('close').onclick = () => { resetAfterCapture(); void bridge.request('close').catch(showError); };
  $('retry').onclick = () => { void upload(); };
  $('copy-link').onclick = async () => { const generation = captureGeneration; const current = () => generation === captureGeneration && !$('copy').hidden; clearError(); $('copy-link').disabled = true; try { await bridge.request('copyLink'); if (current()) setMessage('Link copied.'); } catch (error) { if (current()) { setMessage(''); showError(error); } } finally { $('copy-link').disabled = false; } };
  $('discard-saved').onclick = async () => { $('discard-saved').disabled = true; try { await bridge.request('discardPending'); pendingBlob = undefined; pendingMetadata = undefined; chunks = []; phase = 'idle'; $('recovery').hidden = true; $('retry').hidden = false; setMessage('Recording discarded.'); clearError(); busy(false); } catch (error) { showError(error); } finally { $('discard-saved').disabled = false; } };
  unsubscribe = bridge.onCommand((action) => { void control(action).catch(showError); });
  document.addEventListener('keydown', (event) => { if (event.key !== 'Escape') return; if (micConfirmOpen) closeMicConfirm(); else if (phase === 'idle') $('close').click(); });
  void loadSources();
  void loadDevices().catch(showError);
})();
</script></body></html>`;
}
