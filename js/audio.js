/* Impromptu — microphone capture.
   Live level for the meter, a MediaRecorder take for playback, and a decode of
   that take to 16 kHz mono PCM for analysis. Nothing leaves the browser. */
(function(root) {
  'use strict';

  var MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'];
  var ANALYSIS_RATE = 16000;

  var ctx = null;
  var analyser = null;
  var levelBuffer = null;
  var source = null;
  var stream = null;
  var pending = null;
  var wanted = false;
  var recorder = null;
  var listeners = [];

  // status: off | asking | ready | denied | missing | unsupported | error | interrupted
  var state = { status: 'off', detail: '' };

  function setStatus(status, detail) {
    state.status = status;
    state.detail = detail || '';
    listeners.forEach(function(fn) { fn(state); });
  }

  function supported() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (root.AudioContext || root.webkitAudioContext));
  }

  /** Start acquiring the mic. Call synchronously from a click handler; never awaited by the flow. */
  function acquire() {
    wanted = true;
    if (!supported()) {
      setStatus('unsupported', root.isSecureContext === false
        ? 'Microphone feedback needs the https:// page.'
        : 'This browser cannot record audio.');
      return;
    }
    // Create and resume inside the user gesture, before any await.
    if (!ctx) ctx = new (root.AudioContext || root.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    if (stream || pending) return;
    setStatus('asking');
    pending = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
    }).then(function(s) {
      pending = null;
      if (!wanted) { s.getTracks().forEach(function(t) { t.stop(); }); return; }
      stream = s;
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      levelBuffer = new Float32Array(analyser.fftSize);
      source.connect(analyser); // never to destination: no feedback through speakers
      stream.getAudioTracks().forEach(function(track) {
        track.addEventListener('ended', function() {
          if (!stream || stream.getAudioTracks().indexOf(track) < 0) return;
          // Drop the dead stream so the next acquire() asks for a fresh one.
          disconnect();
          setStatus('interrupted', 'The microphone stopped.');
        });
      });
      setStatus('ready');
    }).catch(function(err) {
      pending = null;
      var name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') setStatus('denied', 'Microphone blocked. Allow it from the address bar to get feedback.');
      else if (name === 'NotFoundError' || name === 'OverconstrainedError') setStatus('missing', 'No microphone found.');
      else setStatus('error', 'The microphone could not start.');
    });
  }

  function disconnect() {
    if (source) { try { source.disconnect(); } catch (_) { /* already gone */ } }
    if (stream) stream.getTracks().forEach(function(t) { t.stop(); });
    stream = null; source = null; analyser = null;
  }

  /** Stop the tracks so the browser's mic indicator turns off. */
  function release() {
    wanted = false;
    discardRecording();
    disconnect();
    if (state.status === 'ready' || state.status === 'asking' || state.status === 'interrupted') setStatus('off');
  }

  function ready() { return state.status === 'ready' && Boolean(stream); }

  /** Current input level in dBFS, or null when no mic is live. */
  function levelDb() {
    if (!analyser) return null;
    analyser.getFloatTimeDomainData(levelBuffer);
    var sum = 0;
    for (var i = 0; i < levelBuffer.length; i++) sum += levelBuffer[i] * levelBuffer[i];
    return 10 * Math.log10(sum / levelBuffer.length + 1e-12);
  }

  function pickMime() {
    if (!root.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    for (var i = 0; i < MIME_CANDIDATES.length; i++) if (MediaRecorder.isTypeSupported(MIME_CANDIDATES[i])) return MIME_CANDIDATES[i];
    return '';
  }

  function startRecording() {
    if (!ready() || !root.MediaRecorder) return false;
    var mime = pickMime();
    var rec;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (_) {
      try { rec = new MediaRecorder(stream); } catch (__) { return false; }
    }
    // Each take owns its chunks, so a late event from an old take can't leak into a new one.
    var takeChunks = [];
    rec.takeChunks = takeChunks;
    rec.ondataavailable = function(e) { if (e.data && e.data.size) takeChunks.push(e.data); };
    rec.onerror = function() { if (recorder === rec) setStatus('interrupted', 'Recording failed.'); };
    rec.onstop = function() { rec.stopped = true; if (rec.onDone) rec.onDone(); };
    try {
      rec.start(1000);
    } catch (_) {
      return false;
    }
    recorder = rec;
    return true;
  }

  function pauseRecording() { if (recorder && recorder.state === 'recording') recorder.pause(); }
  function resumeRecording() { if (recorder && recorder.state === 'paused') recorder.resume(); }
  function recording() { return Boolean(recorder); }

  /** Resolves with {blob, mime} after the final dataavailable, or null when nothing was recorded. */
  function stopRecording() {
    var rec = recorder;
    recorder = null;
    if (!rec) return Promise.resolve(null);
    return new Promise(function(resolve) {
      var done = false;
      function assemble() {
        if (done) return;
        done = true;
        var parts = rec.takeChunks;
        var type = rec.mimeType || (parts[0] && parts[0].type) || 'audio/webm';
        var blob = parts.length ? new Blob(parts, { type: type }) : null;
        resolve(blob && blob.size ? { blob: blob, mime: type } : null);
      }
      // A recorder that stopped on its own (mic track ended) has its last data already, or about to arrive.
      if (rec.stopped) { assemble(); return; }
      rec.onDone = assemble;
      setTimeout(assemble, 1500);
      if (rec.state !== 'inactive') {
        try { rec.stop(); } catch (_) { assemble(); }
      }
    });
  }

  function discardRecording() {
    if (!recorder) return;
    recorder.ondataavailable = null;
    recorder.onDone = null;
    try { recorder.stop(); } catch (_) { /* already stopped */ }
    recorder = null;
  }

  function decodeWith(rate, buffer) {
    var Offline = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    var offline = new Offline(1, rate, rate);
    return new Promise(function(resolve, reject) {
      // Callback form for older Safari; promise form everywhere else.
      var p = offline.decodeAudioData(buffer, resolve, reject);
      if (p && p.then) p.then(resolve, reject);
    });
  }

  /** Decode a take to mono PCM. Tries a 16 kHz context first so the browser resamples. */
  function decode(blob) {
    return blob.arrayBuffer().then(function(bytes) {
      return decodeWith(ANALYSIS_RATE, bytes.slice(0)).catch(function() {
        return decodeWith(ctx ? ctx.sampleRate : 48000, bytes.slice(0));
      });
    }).then(function(audio) {
      var mono = new Float32Array(audio.length);
      for (var c = 0; c < audio.numberOfChannels; c++) {
        var data = audio.getChannelData(c);
        for (var i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
      }
      return { samples: mono, sampleRate: audio.sampleRate };
    });
  }

  root.ImpromptuMic = {
    acquire: acquire,
    release: release,
    ready: ready,
    levelDb: levelDb,
    startRecording: startRecording,
    pauseRecording: pauseRecording,
    resumeRecording: resumeRecording,
    stopRecording: stopRecording,
    discardRecording: discardRecording,
    recording: recording,
    decode: decode,
    supported: supported,
    status: function() { return state; },
    onStatus: function(fn) { listeners.push(fn); }
  };
})(window);
