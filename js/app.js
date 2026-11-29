/* Impromptu — practice flow, review, and history.
   Flow: setup → question (5 s) → countdown → prepare → countdown → answer → review. */
(function() {
  'use strict';

  var Analysis = window.ImpromptuAnalysis;
  var Mic = window.ImpromptuMic;

  // ─── Frameworks ──────────────────────────────

  var FRAMEWORKS = {
    storyarc: {
      name: 'Story Arc',
      steps: [
        { letter: 'H', label: 'Hook', hint: 'Grab attention with a bold statement', timePercent: 15 },
        { letter: 'D', label: 'Detail', hint: 'Add context and background', timePercent: 25 },
        { letter: 'E', label: 'Example', hint: 'Share a specific example or story', timePercent: 40 },
        { letter: 'C', label: 'Close', hint: 'End with a memorable conclusion', timePercent: 20 }
      ]
    },
    prep: {
      name: 'PREP',
      steps: [
        { letter: 'P', label: 'Point', hint: 'State your main point clearly', timePercent: 15 },
        { letter: 'R', label: 'Reason', hint: 'Explain why you believe this', timePercent: 25 },
        { letter: 'E', label: 'Example', hint: 'Give a concrete example', timePercent: 40 },
        { letter: 'P', label: 'Point', hint: 'Restate your point to close', timePercent: 20 }
      ]
    },
    star: {
      name: 'STAR',
      steps: [
        { letter: 'S', label: 'Situation', hint: 'Set the scene and context', timePercent: 20 },
        { letter: 'T', label: 'Task', hint: 'Describe the challenge or task', timePercent: 15 },
        { letter: 'A', label: 'Action', hint: 'Explain what you did', timePercent: 40 },
        { letter: 'R', label: 'Result', hint: 'Share the outcome and lesson', timePercent: 25 }
      ]
    }
  };

  // One tap after an answer: what you'd change next time.
  var CHANGES = [
    { key: 'structure', name: 'Structure' },
    { key: 'opening', name: 'Opening' },
    { key: 'example', name: 'A concrete example' },
    { key: 'ending', name: 'Ending' },
    { key: 'pace', name: 'Pace' },
    { key: 'voice', name: 'Voice and energy' },
    { key: 'fillers', name: 'Fewer ums' }
  ];
  var CHANGE_NAMES = {};
  CHANGES.forEach(function(c) { CHANGE_NAMES[c.key] = c.name; });
  var KEEP_TAKES = 20;
  var Store = window.ImpromptuStore;

  var BAND_TEXT = { good: 'Good', watch: 'Watch', work: 'Work on' };
  var TOPIC_MS = 5000;
  var COUNTDOWN_MS = 5000;
  var PREP_OPTIONS = [15, 30, 45, 60, 90, 120];
  var SPEECH_OPTIONS = [30, 45, 60, 90, 120, 180];
  var HISTORY_KEY = 'impromptu-history';
  var HISTORY_CAP = 100;

  // ─── Timer ───────────────────────────────────

  function Timer(durationMs, onTick, onComplete) {
    this.duration = durationMs;
    this.onTick = onTick;
    this.onComplete = onComplete;
    this.startTime = 0;
    this.banked = 0;
    this.rafId = 0;
    this.running = false;
    this.paused = false;
  }
  Timer.prototype.elapsed = function() {
    return this.banked + (this.running && !this.paused ? performance.now() - this.startTime : 0);
  };
  Timer.prototype.start = function() {
    this.startTime = performance.now();
    this.running = true;
    this._tick();
  };
  Timer.prototype._tick = function() {
    if (!this.running || this.paused) return;
    var elapsed = this.elapsed();
    var remaining = Math.max(0, this.duration - elapsed);
    this.onTick(elapsed, remaining, Math.min(1, elapsed / this.duration));
    if (remaining <= 0) {
      // Bank the full duration so elapsed() still answers after completion.
      this.banked = this.duration;
      this.running = false;
      this.onComplete();
      return;
    }
    this.rafId = requestAnimationFrame(this._tick.bind(this));
  };
  Timer.prototype.pause = function() {
    if (!this.running || this.paused) return;
    this.banked += performance.now() - this.startTime;
    this.paused = true;
    cancelAnimationFrame(this.rafId);
  };
  Timer.prototype.resume = function() {
    if (!this.running || !this.paused) return;
    this.paused = false;
    this.startTime = performance.now();
    this._tick();
  };
  Timer.prototype.stop = function() {
    if (this.running && !this.paused) this.banked += performance.now() - this.startTime;
    this.running = false;
    cancelAnimationFrame(this.rafId);
  };

  // ─── State ───────────────────────────────────

  var settings = { framework: 'storyarc', category: '', difficulty: '', prepSec: 60, speechSec: 60, mic: false };
  var flow = {
    state: 'idle',
    run: 0,
    timer: null,
    topic: null,
    target: 'prep',
    calibration: [],
    finishing: false
  };
  var take = { url: null, entryId: null, result: null, duration: 0 };

  // ─── DOM helpers ─────────────────────────────

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function mark(letter) { return el('b', 'mark', letter); }

  function clock(sec) { return Analysis.formatClock(sec); }

  function lengthLabel(sec) {
    if (sec < 60) return sec + ' s';
    return sec % 60 ? Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s' : (sec / 60) + ' min';
  }

  function restartAnimation(node, className) {
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
  }

  // ─── Storage ─────────────────────────────────

  var memorySettings = Object.create(null);
  var storageUnavailable = false;
  var topicFailureMessage = '';

  function readSetting(key) {
    if (!storageUnavailable) {
      try {
        memorySettings[key] = localStorage.getItem(key);
      } catch (_) {
        storageUnavailable = true;
        updateAppMessage();
      }
    }
    return memorySettings[key] == null ? null : memorySettings[key];
  }

  function writeSetting(key, value) {
    memorySettings[key] = String(value);
    if (storageUnavailable) return;
    try {
      localStorage.setItem(key, String(value));
    } catch (_) {
      storageUnavailable = true;
      updateAppMessage();
    }
  }

  function readJson(key, fallback) {
    try {
      var value = JSON.parse(readSetting(key) || 'null');
      return value == null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  function finiteOr(value, fallback) {
    return typeof value === 'number' && isFinite(value) ? value : fallback;
  }

  /** Rebuild a saved rep from typed fields only, so a damaged record renders as blanks instead of throwing. */
  function normalizeEntry(e) {
    if (!e || typeof e !== 'object' || finiteOr(e.id, null) === null) return null;
    var wpm = Array.isArray(e.wpm) && e.wpm.length === 2 && e.wpm.every(function(v) { return finiteOr(v, null) !== null; })
      ? [Math.round(e.wpm[0]), Math.round(e.wpm[1])] : null;
    var rating = finiteOr(e.rating, null);
    // Reps saved under the old five-row rubric keep their average, labelled as the old scale.
    var legacy = finiteOr(e.legacyScore, null);
    if (legacy === null && e.self && typeof e.self === 'object') {
      var old = Object.keys(e.self).map(function(k) { return e.self[k]; })
        .filter(function(v) { return typeof v === 'number' && v >= 1 && v <= 5; });
      if (old.length) legacy = round1(old.reduce(function(a, b) { return a + b; }, 0) / old.length);
    }
    var status = e.micStatus && typeof e.micStatus === 'object' ? e.micStatus : {};
    return {
      id: e.id,
      rep: finiteOr(e.rep, null),
      at: typeof e.at === 'string' ? e.at : '',
      topicId: e.topicId == null ? null : e.topicId,
      topic: typeof e.topic === 'string' ? e.topic : '',
      framework: typeof e.framework === 'string' ? e.framework : '',
      prepSec: finiteOr(e.prepSec, null),
      speechSec: finiteOr(e.speechSec, null),
      elapsed: finiteOr(e.elapsed, 0),
      measured: e.measured === true,
      micOn: e.micOn === true,
      micStatus: {
        status: typeof status.status === 'string' ? status.status : '',
        detail: typeof status.detail === 'string' ? status.detail : ''
      },
      interrupted: e.interrupted === true,
      calibrationDb: finiteOr(e.calibrationDb, null),
      rating: rating !== null && rating >= 1 && rating <= 5 ? Math.round(rating) : null,
      change: typeof e.change === 'string' && CHANGE_NAMES[e.change] ? e.change : null,
      legacyScore: legacy,
      firstVoice: finiteOr(e.firstVoice, null),
      lastVoice: finiteOr(e.lastVoice, null),
      dead: finiteOr(e.dead, null),
      deliberate: finiteOr(e.deliberate, null),
      wpm: wpm,
      pitchSt: finiteOr(e.pitchSt, null),
      volumeDb: finiteOr(e.volumeDb, null),
      flatSec: finiteOr(e.flatSec, null),
      energyDb: finiteOr(e.energyDb, null)
    };
  }

  /** Saved reps, keeping only well-formed entries so one bad record can't break rendering. */
  function loadHistory() {
    var list = readJson(HISTORY_KEY, []);
    if (!Array.isArray(list)) return [];
    return list.map(normalizeEntry).filter(Boolean);
  }

  function saveHistory(list) { writeSetting(HISTORY_KEY, JSON.stringify(list.slice(-HISTORY_CAP))); }

  function updateEntry(id, patch) {
    var list = loadHistory();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { Object.assign(list[i], patch); break; }
    }
    saveHistory(list);
  }

  function updateAppMessage() {
    var node = $('app-message');
    if (!node) return;
    node.textContent = topicFailureMessage || (storageUnavailable
      ? 'Practice works, but this browser cannot save your settings or history. They will last only in this tab.'
      : '');
    node.hidden = !node.textContent;
  }

  // ─── Topics ──────────────────────────────────

  function loadedTopics() {
    return typeof TOPICS !== 'undefined' && Array.isArray(TOPICS) ? TOPICS : [];
  }

  function selectTopic() {
    var usedIds = readJson('impromptu-usedTopics', []);
    if (!Array.isArray(usedIds)) usedIds = [];
    var pool = loadedTopics().filter(function(t) {
      return (!settings.category || t.category === settings.category) && (!settings.difficulty || t.difficulty === settings.difficulty);
    });
    if (!pool.length) return null;
    var available = pool.filter(function(t) { return usedIds.indexOf(t.id) < 0; });
    if (!available.length) {
      usedIds = [];
      available = pool;
    }
    var topic = available[Math.floor(Math.random() * available.length)];
    usedIds.push(topic.id);
    writeSetting('impromptu-usedTopics', JSON.stringify(usedIds));
    return topic;
  }

  function syncDifficultyOptions() {
    var select = $('difficulty-filter');
    var levels = new Set(loadedTopics().filter(function(t) {
      return !settings.category || t.category === settings.category;
    }).map(function(t) { return t.difficulty; }));
    Array.prototype.forEach.call(select.options, function(option) {
      option.disabled = Boolean(option.value) && !levels.has(option.value);
    });
    if (select.selectedIndex < 0 || select.options[select.selectedIndex].disabled) {
      select.value = '';
      settings.difficulty = '';
      writeSetting('impromptu-difficulty', '');
    }
  }

  // ─── Settings ────────────────────────────────

  function pickOption(value, options, fallback) {
    var n = parseInt(value, 10);
    return options.indexOf(n) >= 0 ? n : fallback;
  }

  function loadSettings() {
    var fw = readSetting('impromptu-framework');
    settings.framework = Object.prototype.hasOwnProperty.call(FRAMEWORKS, fw) ? fw : 'storyarc';
    settings.category = readSetting('impromptu-category') || '';
    settings.difficulty = readSetting('impromptu-difficulty') || '';
    settings.prepSec = pickOption(readSetting('impromptu-prep'), PREP_OPTIONS, 60);
    settings.speechSec = pickOption(readSetting('impromptu-speech'), SPEECH_OPTIONS, 60);
    settings.mic = readSetting('impromptu-mic') === 'on';
  }

  function renderSettings() {
    var radios = document.querySelectorAll('input[name="framework"]');
    Array.prototype.forEach.call(radios, function(r) { r.checked = r.value === settings.framework; });
    $('framework-field').dataset.fw = settings.framework;
    var category = $('category-filter');
    category.value = settings.category;
    if (category.selectedIndex < 0) { category.value = ''; settings.category = ''; }
    $('difficulty-filter').value = settings.difficulty;
    syncDifficultyOptions();
    $('prep-length').value = String(settings.prepSec);
    $('speech-length').value = String(settings.speechSec);
    $('mic-toggle').checked = settings.mic;
    $('mic-check').hidden = !settings.mic;
    document.body.dataset.mic = settings.mic ? 'on' : 'off';
  }

  // ─── Microphone status ───────────────────────

  var MIC_TEXT = {
    off: '',
    asking: 'Waiting for microphone permission…',
    ready: 'Microphone on.',
    denied: '',
    missing: '',
    unsupported: '',
    error: '',
    interrupted: ''
  };

  function micText(status) { return status.detail || MIC_TEXT[status.status] || ''; }

  function renderMicStatus(status) {
    var bad = /denied|missing|unsupported|error|interrupted/.test(status.status);
    var setupStatus = $('setup-mic-status');
    setupStatus.textContent = micText(status);
    setupStatus.dataset.tone = bad ? 'bad' : '';
    var live = $('mic-live-text');
    if (status.status === 'ready') live.textContent = flow.state === 'speech' && Mic.recording() ? 'Recording on this device' : 'Microphone on';
    else live.textContent = micText(status) || 'Microphone off';
  }

  /** Level meters draw to canvas: no per-frame DOM changes for session replay to pick up.
      VU-style ballistics, timed in ms so they match at any refresh rate: rise quickly
      (half the gap per 16.7 ms), fall slowly (90% of full scale per second). db == null resets. */
  function paintMeter(id, db) {
    var canvas = $(id);
    var g = canvas.getContext('2d');
    var style = getComputedStyle(canvas);
    var now = performance.now();
    var dt = canvas.meterAt ? Math.min(100, now - canvas.meterAt) : 16.7;
    var target = db == null ? 0 : Math.max(0, Math.min(1, (db + 60) / 50));
    var prev = canvas.meterLevel || 0;
    var level = db == null ? 0
      : target > prev ? prev + (target - prev) * (1 - Math.pow(0.5, dt / 16.7))
      : Math.max(target, prev - 0.9 * dt / 1000);
    canvas.meterLevel = level;
    canvas.meterAt = db == null ? 0 : now;
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = style.getPropertyValue('--line').trim() || 'rgba(0,0,0,0.15)';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = style.color;
    g.fillRect(0, 0, Math.round(level * canvas.width), canvas.height);
  }

  var micCheck = { active: false, raf: 0 };

  function runMicCheck() {
    if (micCheck.active) { stopMicCheck(); return; }
    micCheck.active = true;
    $('btn-mic-check').textContent = 'Stop check';
    Mic.acquire();
    renderMicStatus(Mic.status());
    var shown = '';
    var heard = false;
    var voiceMs = 0;
    var last = performance.now();
    var loop = function() {
      if (!micCheck.active) return;
      var now = performance.now();
      var dt = Math.min(100, now - last);
      last = now;
      var db = Mic.levelDb();
      paintMeter('setup-meter', db);
      if (Mic.ready()) {
        // Latch after ~0.25 s of voice. Short gaps between words drain it slowly; scattered blips don't add up.
        voiceMs = db > -45 ? voiceMs + dt : Math.max(0, voiceMs - dt / 2);
        if (voiceMs >= 250) heard = true;
        var text = heard ? 'Hearing you. Levels look good.' : 'Say a few words at your normal volume.';
        if (text !== shown) {
          shown = text;
          var s = $('setup-mic-status');
          s.dataset.tone = '';
          s.textContent = text;
        }
      }
      micCheck.raf = requestAnimationFrame(loop);
    };
    loop();
  }

  function stopMicCheck() {
    if (!micCheck.active) return;
    micCheck.active = false;
    cancelAnimationFrame(micCheck.raf);
    $('btn-mic-check').textContent = 'Check microphone';
    paintMeter('setup-meter', null);
  }

  function updateStageMeter() {
    if (!settings.mic) return;
    paintMeter('stage-meter', Mic.levelDb());
  }

  // ─── State machine ───────────────────────────

  function stopTimer() {
    if (flow.timer) flow.timer.stop();
    flow.timer = null;
  }

  function setPaused(paused) {
    $('btn-pause').textContent = paused ? 'Resume' : 'Pause';
    $('paused-note').hidden = !paused;
  }

  function setState(next) {
    if (next === 'topic') {
      var topic = selectTopic();
      if (!topic) {
        topicFailureMessage = 'No questions are loaded for this selection. Refresh the page to load the question list, or choose another category.';
        next = 'idle';
      } else {
        flow.topic = topic;
        topicFailureMessage = '';
      }
      updateAppMessage();
    }

    stopTimer();
    setPaused(false);
    flow.state = next;
    document.body.dataset.state = next;
    document.body.dataset.light = '';
    paintMeter('stage-meter', null); // no level carried across stages or reps

    var step = next === 'transition' ? flow.target : next === 'analyzing' ? 'review' : next;
    document.querySelectorAll('.stage-steps li').forEach(function(li) {
      if (li.dataset.step === step) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    });

    switch (next) {
      case 'idle': initIdle(); break;
      case 'topic': initTopic(); break;
      case 'transition': initTransition(); break;
      case 'prep': initPrep(); break;
      case 'speech': initSpeech(); break;
      case 'analyzing': break;
      case 'review': break;
    }
    renderMicStatus(Mic.status());
  }

  /** Begin a fresh rep. Must run inside a click handler so the mic request has a user gesture. */
  function startRep() {
    flow.run++;
    discardTake();
    stopMicCheck();
    if (settings.mic) Mic.acquire();
    setState('topic');
  }

  function discardTake() {
    Mic.discardRecording();
    var audio = $('take-audio');
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (take.url) URL.revokeObjectURL(take.url);
    $('btn-download').removeAttribute('href');
    take = { url: null, entryId: null, result: null, duration: 0 };
    strip.result = null;
    strip.base = null;
    strip.span = 0;
  }

  // ─── IDLE ────────────────────────────────────

  function initIdle() {
    flow.run++;
    discardTake();
    Mic.release();
    loadSettings();
    renderSettings();
    if (!loadedTopics().length) topicFailureMessage = 'The question list did not load. Refresh this page to try again.';
    updateAppMessage();
    renderLastRep();
  }

  // ─── TOPIC ───────────────────────────────────

  function setQuestion() {
    var q = $('stage-question');
    q.textContent = flow.topic ? flow.topic.text : '';
    restartAnimation(q, 'reveal');
  }

  function clearTrack() {
    $('track-marks').textContent = '';
    $('track-fill').style.width = '0%';
  }

  function initTopic() {
    setQuestion();
    clearTrack();
    $('btn-advance').textContent = 'Skip';
    flow.target = 'prep';
    var fill = $('track-fill');
    flow.timer = new Timer(TOPIC_MS, function(_, __, progress) {
      fill.style.width = progress * 100 + '%';
    }, function() { setState('transition'); });
    flow.timer.start();
  }

  // ─── COUNTDOWN ───────────────────────────────

  function initTransition() {
    var toSpeech = flow.target === 'speech';
    $('countdown-label').textContent = toSpeech ? 'Your answer starts in' : 'Preparation starts in';
    $('btn-advance').textContent = 'Skip';
    var note = $('countdown-note');
    var num = $('countdown-num');
    flow.calibration = [];

    function micNote() {
      if (!toSpeech || !settings.mic) return '';
      if (Mic.ready()) return 'Stay quiet for a moment while the room level is measured.';
      return micText(Mic.status()) || 'The microphone is not ready, so this answer won’t be measured.';
    }

    num.textContent = '5';
    restartAnimation(num, 'tick');
    note.textContent = micNote();
    var last = 5;
    flow.timer = new Timer(COUNTDOWN_MS, function(elapsed, remaining) {
      var value = Math.max(1, Math.ceil(remaining / 1000));
      if (value !== last) {
        last = value;
        num.textContent = String(value);
        restartAnimation(num, 'tick');
        note.textContent = micNote();
      }
      updateStageMeter();
      if (toSpeech && elapsed > 1500 && Mic.ready()) {
        var db = Mic.levelDb();
        if (db != null) flow.calibration.push(db);
      }
    }, function() { setState(flow.target); });
    flow.timer.start();
  }

  // ─── PREPARE ─────────────────────────────────

  function beatStarts(fw) {
    var t = 0;
    return fw.steps.map(function(step) {
      var start = t;
      t += step.timePercent / 100;
      return start;
    });
  }

  function activeBeat(progress, fw) {
    var cumulative = 0;
    for (var i = 0; i < fw.steps.length; i++) {
      cumulative += fw.steps[i].timePercent / 100;
      if (progress < cumulative) return i;
    }
    return fw.steps.length - 1;
  }

  /** Rehearsal marks along the time track; `scale` maps beat fractions onto the track. */
  function buildTrack(fw, scale) {
    var marks = $('track-marks');
    marks.textContent = '';
    beatStarts(fw).forEach(function(start, i) {
      var m = el('span', 'track-mark');
      m.style.left = start * scale * 100 + '%';
      m.dataset.index = String(i);
      m.appendChild(mark(fw.steps[i].letter));
      marks.appendChild(m);
    });
    $('track-fill').style.width = '0%';
  }

  function markActive(index) {
    document.querySelectorAll('.track-mark').forEach(function(m, i) {
      m.classList.toggle('active', i === index);
      m.classList.toggle('done', i < index);
    });
    document.querySelectorAll('.beat').forEach(function(b, i) {
      b.classList.toggle('active', i === index);
      if (i === index) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    });
    var fw = FRAMEWORKS[settings.framework];
    var step = fw.steps[index];
    var cue = $('cue');
    cue.textContent = '';
    if (!step) return;
    cue.appendChild(mark(step.letter));
    var text = el('span');
    text.appendChild(el('span', 'cue-label', step.label + ' '));
    text.appendChild(el('span', 'cue-hint', step.hint));
    cue.appendChild(text);
  }

  function initPrep() {
    var fw = FRAMEWORKS[settings.framework];
    var list = $('beat-list');
    list.textContent = '';
    fw.steps.forEach(function(step) {
      var li = el('li', 'beat');
      li.appendChild(mark(step.letter));
      li.appendChild(el('span', 'beat-label', step.label));
      li.appendChild(el('span', 'beat-hint', step.hint));
      list.appendChild(li);
    });
    buildTrack(fw, 1);
    $('btn-advance').textContent = 'Skip';
    flow.target = 'speech';

    var total = settings.prepSec;
    var display = $('clock');
    var fill = $('track-fill');
    var shown = '';
    var current = -1;
    display.textContent = clock(total);
    $('light-label').textContent = '';
    flow.timer = new Timer(total * 1000, function(elapsed, remaining, progress) {
      var text = clock(Math.ceil(remaining / 1000));
      if (text !== shown) { shown = text; display.textContent = text; }
      fill.style.width = progress * 100 + '%';
      var idx = activeBeat(progress, fw);
      if (idx !== current) { current = idx; markActive(idx); }
      updateStageMeter();
    }, function() { setState('transition'); });
    flow.timer.start();
  }

  // ─── ANSWER ──────────────────────────────────

  // SpeakEasy lamp scheme: the clock stays ink until wrap-up time; no green on stage.
  // Lamps are named by what they mean, not by colour.
  var LIGHT_NAME = { amber: 'wrap up', red: 'end' };
  var LIGHT_TEXT = {
    '': '',
    amber: 'Time to wrap up',
    red: 'End · finish your sentence'
  };

  function initSpeech() {
    var fw = FRAMEWORKS[settings.framework];
    var target = settings.speechSec;
    var lights = Analysis.timingLights(target);
    flow.finishing = false;
    buildTrack(fw, target / lights.stop);
    var marks = $('track-marks');
    ['amber', 'red'].forEach(function(name) {
      var tick = el('span', 'track-light', name);
      tick.dataset.lamp = name;
      tick.dataset.label = clock(lights[name]) + ' ' + LIGHT_NAME[name];
      tick.style.left = lights[name] / lights.stop * 100 + '%';
      marks.appendChild(tick);
    });
    $('btn-advance').textContent = 'Done';
    $('beat-list').textContent = '';

    var recordingFailed = settings.mic && Mic.status().status === 'ready' && !Mic.startRecording();
    renderMicStatus(Mic.status());
    if (recordingFailed) $('mic-live-text').textContent = 'Recording isn’t available in this browser. The clock still runs.';

    var display = $('clock');
    var label = $('light-label');
    var fill = $('track-fill');
    var shown = '';
    flow.light = '';
    var current = -1;
    display.textContent = clock(target);
    label.textContent = '';
    flow.timer = new Timer(lights.stop * 1000, function(elapsedMs) {
      var t = elapsedMs / 1000;
      var text = t < target ? clock(Math.ceil(target - t)) : '+' + clock(Math.floor(t - target));
      if (text !== shown) { shown = text; display.textContent = text; }
      fill.style.width = Math.min(1, t / lights.stop) * 100 + '%';
      var next = t >= lights.red ? 'red' : t >= lights.amber ? 'amber' : '';
      if (next !== flow.light) {
        flow.light = next;
        document.body.dataset.light = next;
        label.textContent = LIGHT_TEXT[next];
      }
      var idx = activeBeat(Math.min(0.999, t / target), fw);
      if (idx !== current) { current = idx; markActive(idx); }
      updateStageMeter();
    }, function() { finishSpeech(); });
    flow.timer.start();
  }

  /** Idempotent end of the answer: Done, hard stop, or Done while paused. */
  function finishSpeech() {
    if (flow.finishing) return;
    flow.finishing = true;
    var elapsed = flow.timer ? flow.timer.elapsed() / 1000 : 0;
    stopTimer();
    var run = flow.run;
    var meta = {
      topic: flow.topic,
      framework: settings.framework,
      prepSec: settings.prepSec,
      speechSec: settings.speechSec,
      elapsed: elapsed,
      micOn: settings.mic,
      micStatus: Object.assign({}, Mic.status()),
      interrupted: Mic.status().status === 'interrupted',
      calibrationDb: flow.calibration.length ? Analysis.percentile(flow.calibration, 0.2) : undefined
    };

    if (!Mic.recording()) {
      Mic.release();
      showReview(meta, null, null);
      return;
    }

    setState('analyzing');
    Mic.stopRecording().then(function(rec) {
      if (run !== flow.run) return null;
      Mic.release();
      if (!rec) { showReview(meta, null, null); return null; }
      var url = URL.createObjectURL(rec.blob);
      return Mic.decode(rec.blob).then(function(pcm) {
        // Let the "Measuring" screen paint before the synchronous analysis.
        return new Promise(function(resolve) { setTimeout(resolve, 30); }).then(function() {
          return Analysis.analyze(pcm.samples, pcm.sampleRate, { target: meta.speechSec, calibrationDb: meta.calibrationDb });
        });
      }).catch(function(err) {
        console.warn('Impromptu: analysis failed', err);
        return null;
      }).then(function(result) {
        if (run !== flow.run) { URL.revokeObjectURL(url); return; }
        showReview(meta, result, { url: url, mime: rec.mime, blob: rec.blob });
      });
    });
  }

  // ─── Controls ────────────────────────────────

  function togglePause() {
    var timer = flow.timer;
    if (!timer || !timer.running) return;
    if (timer.paused) {
      timer.resume();
      if (flow.state === 'speech') Mic.resumeRecording();
      setPaused(false);
    } else {
      timer.pause();
      if (flow.state === 'speech') {
        Mic.pauseRecording();
        // Lamps mean time running: dark while paused, relit by the next tick on resume.
        flow.light = null;
        document.body.dataset.light = '';
        $('light-label').textContent = '';
      }
      paintMeter('stage-meter', null);
      setPaused(true);
    }
  }

  function advance() {
    switch (flow.state) {
      case 'topic': setState('transition'); break;
      case 'transition': setState(flow.target); break;
      case 'prep': flow.target = 'speech'; setState('transition'); break;
      case 'speech': finishSpeech(); break;
    }
  }

  // ─── REVIEW ──────────────────────────────────

  function showReview(meta, result, recording) {
    var entry = recordRep(meta, result, recording);
    renderReview(entry, meta, result, recording);
  }

  /** Save a finished rep to history, and its recording and measurements to the take store. */
  function recordRep(meta, result, recording) {
    var sessions = Math.max(0, parseInt(readSetting('impromptu-sessions') || '0', 10) || 0) + 1;
    writeSetting('impromptu-sessions', String(sessions));
    var list = loadHistory();
    var lastId = list.length ? list[list.length - 1].id : 0;
    var entry = {
      id: Math.max(Date.now(), lastId + 1),
      rep: sessions,
      at: new Date().toISOString(),
      topicId: meta.topic ? meta.topic.id : null,
      topic: meta.topic ? meta.topic.text : '',
      framework: meta.framework,
      prepSec: meta.prepSec,
      speechSec: meta.speechSec,
      elapsed: Math.round(meta.elapsed),
      measured: Boolean(result && result.spoke),
      micOn: meta.micOn,
      micStatus: { status: meta.micStatus.status || '', detail: meta.micStatus.detail || '' },
      interrupted: meta.interrupted,
      calibrationDb: finiteOr(meta.calibrationDb, null),
      rating: null,
      change: null
    };
    if (result && result.spoke) {
      entry.firstVoice = round1(result.firstVoice);
      entry.lastVoice = round1(result.lastVoice);
      if (result.measurable) {
        entry.dead = result.pauses.counts.dead;
        entry.deliberate = result.pauses.counts.medium + result.pauses.counts.long;
        entry.wpm = result.pace ? [result.pace.wpmLow, result.pace.wpmHigh] : null;
        entry.pitchSt = result.pitch.reliable ? round1(result.pitch.rangeSt) : null;
        entry.volumeDb = Math.round(result.loudness.rangeDb);
        entry.flatSec = result.pitch.reliable ? (result.flat ? round1(result.flat.end - result.flat.start) : 0) : null;
        entry.energyDb = result.energy ? Math.round(result.energy.changeDb) : null;
      }
    }
    list.push(entry);
    saveHistory(list);

    // Touch stored audio only when history persisted. Otherwise the new take could not be cleared after a
    // reload, and pruning against an in-memory list could delete takes that saved history still points at.
    if (!storageUnavailable) {
      // Recordings are kept for the newest reps only, counted by rep, so mic-off reps age old takes out too.
      var keep = loadHistory().slice(-KEEP_TAKES).map(function(e) { return e.id; });
      var saved = recording && recording.blob
        ? Store.put({ id: entry.id, blob: recording.blob, mime: recording.mime, result: result })
        : Promise.resolve(false);
      saved.then(function() { return Store.retain(keep); });
    }
    return normalizeEntry(entry);
  }

  function metaFromEntry(entry, archived) {
    return {
      topic: { id: entry.topicId, text: entry.topic },
      framework: FRAMEWORKS[entry.framework] ? entry.framework : 'storyarc',
      prepSec: entry.prepSec || 60,
      speechSec: entry.speechSec || 60,
      elapsed: entry.elapsed,
      micOn: entry.micOn,
      micStatus: entry.micStatus,
      interrupted: entry.interrupted,
      archived: archived
    };
  }

  /** Show a saved rep's review again: from its kept recording when there is one, else from its numbers. */
  function openReview(id) {
    if (flow.state !== 'idle' && flow.state !== 'review') return;
    var entry = loadHistory().filter(function(e) { return e.id === id; })[0];
    if (!entry) return;
    var dlg = $('dlg-history');
    if (dlg.open) dlg.close();
    stopMicCheck();
    Mic.release();
    flow.run++;
    var run = flow.run;
    discardTake();
    Store.get(id).then(function(saved) {
      if (run !== flow.run) return;
      if (saved && saved.blob) {
        var url = URL.createObjectURL(saved.blob);
        renderReview(entry, metaFromEntry(entry, false), saved.result || null, { url: url, mime: saved.mime || saved.blob.type });
      } else {
        renderReview(entry, metaFromEntry(entry, entry.measured || entry.micOn), null, null);
      }
    });
  }

  function renderReview(entry, meta, result, recording) {
    take.result = result;
    take.url = recording ? recording.url : null;
    take.duration = result ? result.duration : 0;
    take.entryId = entry.id;

    setState('review');
    var fw = FRAMEWORKS[meta.framework];
    var date = new Date(entry.at);
    $('review-meta').textContent = [
      entry.rep ? 'Rep ' + entry.rep : '',
      fw.name,
      'Prepared ' + clock(meta.prepSec),
      'Answer target ' + clock(meta.speechSec),
      isNaN(date) ? '' : date.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    ].filter(Boolean).join(' · ');
    $('review-question').textContent = entry.topic;

    renderCoach(meta, result);
    renderTake(result, recording, fw, meta.speechSec);
    if (recording && meta.interrupted) {
      var note = $('take-note');
      note.hidden = false;
      note.textContent = 'The microphone stopped during the answer, so the recording and measurements cover only the part before it stopped.';
    }
    renderMeasures(meta, result, entry);
    renderSelfReview(entry);
    $('review-question').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function round1(n) { return Math.round(n * 10) / 10; }

  function noMeasureReason(meta, result) {
    if (meta.archived) return 'This rep’s recording isn’t kept in this browser (recordings are kept for the last ' + KEEP_TAKES + ' reps), so there is no playback or timeline. Its saved numbers are below.';
    if (!meta.micOn) return 'Microphone feedback was off, so there are no delivery measurements. Use your own read below, or turn the microphone on in settings.';
    if (!result && meta.micStatus.status !== 'ready') return (meta.micStatus.detail || 'The microphone wasn’t ready when the answer started.') + ' This answer wasn’t measured.';
    if (!result) return 'The recording couldn’t be measured in this browser. Playback may still work.';
    if (!result.spoke) return 'No speech came through the microphone. Use Check microphone in settings to test the input level.';
    return '';
  }

  function renderCoach(meta, result) {
    var box = $('coach');
    box.textContent = '';
    var reason = noMeasureReason(meta, result);
    if (reason) {
      box.appendChild(el('p', 'coach-single', reason));
      return;
    }
    var c = result.coach;
    var items = [
      { term: 'Keep', status: 'good', text: c.strength ? c.strength.strength : 'You finished a full rep. That counts.' },
      { term: 'Work on', status: c.focus ? c.focus.status : 'good', text: c.focus ? c.focus.reading : 'Nothing stood out this time. Try a harder level or a shorter prep.' },
      { term: 'Try next time', status: null, text: c.focus ? c.focus.drill : 'Cut your prep to 30 seconds and see what holds.' }
    ];
    if (!result.measurable) {
      items[2] = { term: 'Room check', status: null, text: 'Your voice wasn’t far enough above the room noise to measure pace, pitch, and volume. Move closer to the microphone or find a quieter room.' };
    }
    items.forEach(function(item) {
      var div = el('div', 'coach-item');
      var term = el('p', 'coach-term');
      if (item.status) term.appendChild(el('span', 'dot dot-' + item.status));
      term.appendChild(document.createTextNode(item.term));
      div.appendChild(term);
      div.appendChild(el('p', 'coach-text', item.text));
      box.appendChild(div);
    });
  }

  // How each measurement reads from a saved rep, for trends and for reps whose recording is gone.
  var SAVED = {
    start: { label: 'Start', get: function(e) { return e.firstVoice; }, fmt: function(v) { return v.toFixed(1) + ' s'; } },
    length: { label: 'Length', same: 'speechSec', get: function(e) { return e.lastVoice; }, fmt: function(v) { return clock(v); } },
    pauses: { label: 'Pauses', get: function(e) { return e.dead; }, fmt: function(v) { return (Math.round(v * 10) / 10) + ' over 2 s'; } },
    pace: { label: 'Pace', get: function(e) { return e.wpm ? (e.wpm[0] + e.wpm[1]) / 2 : null; }, fmt: function(v) { return '≈' + Math.round(v) + ' wpm'; } },
    pitch: { label: 'Pitch variety', get: function(e) { return e.pitchSt; }, fmt: function(v) { return v.toFixed(1) + ' st'; } },
    flat: { label: 'Flat stretch', get: function(e) { return e.flatSec; }, fmt: function(v) { return v >= 1 ? Math.round(v) + ' s longest' : 'none'; } },
    volume: { label: 'Volume', get: function(e) { return e.volumeDb; }, fmt: function(v) { return Math.round(v) + ' dB range'; } },
    energy: { label: 'Energy', get: function(e) { return e.energyDb; }, fmt: function(v) { var d = Math.round(v); return (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d) + ' dB at the end'; } }
  };

  /** Mean of the same measurement over up to five earlier reps; '' with fewer than two. */
  function trendText(list, entry, key) {
    var spec = SAVED[key];
    if (!spec) return '';
    var prior = list.filter(function(e) {
      return e.id < entry.id && finiteOr(spec.get(e), null) !== null && (!spec.same || e[spec.same] === entry[spec.same]);
    }).slice(-5);
    if (prior.length < 2) return '';
    var mean = prior.reduce(function(sum, e) { return sum + spec.get(e); }, 0) / prior.length;
    return 'Your previous ' + prior.length + ': ' + spec.fmt(mean) + ' on average.';
  }

  function savedRows(entry) {
    return Object.keys(SAVED).filter(function(key) { return finiteOr(SAVED[key].get(entry), null) !== null; }).map(function(key) {
      return { key: key, label: SAVED[key].label, value: SAVED[key].fmt(SAVED[key].get(entry)), status: null, reading: '' };
    });
  }

  function renderMeasures(meta, result, entry) {
    var box = $('measures');
    box.textContent = '';
    var rows = result && result.findings ? result.findings : meta.archived ? savedRows(entry) : [];
    if (!rows.length) {
      box.appendChild(el('p', 'measure-empty', meta.elapsed
        ? 'You spoke for ' + clock(meta.elapsed) + ' of a ' + clock(meta.speechSec) + ' target. ' + (noMeasureReason(meta, result) ? 'No microphone measurements for this rep.' : '')
        : 'No measurements for this rep.'));
      return;
    }
    var list = loadHistory();
    rows.forEach(function(f) {
      var row = el('div', 'measure');
      row.appendChild(el('span', 'measure-name', f.label));
      row.appendChild(el('span', 'measure-value', f.value));
      var bandNode = el('span', f.status ? 'measure-band band-' + f.status : 'measure-band');
      if (f.status) {
        bandNode.appendChild(el('span', 'dot dot-' + f.status));
        bandNode.appendChild(document.createTextNode(BAND_TEXT[f.status]));
      }
      row.appendChild(bandNode);
      var reading = el('span', 'measure-reading', f.reading);
      var trend = trendText(list, entry, f.key);
      if (trend) reading.appendChild(el('span', 'measure-trend', trend));
      row.appendChild(reading);
      box.appendChild(row);
    });
  }

  /** Two taps: an overall score and the one thing to change. Restores what this rep already has. */
  function renderSelfReview(entry) {
    var box = $('self-form');
    box.textContent = '';

    var overall = el('fieldset', 'self-row');
    overall.appendChild(el('legend', 'self-name', 'Overall'));
    var scale = el('div', 'scale');
    for (var v = 1; v <= 5; v++) {
      var label = el('label');
      var input = el('input');
      input.type = 'radio';
      input.name = 'rating';
      input.value = String(v);
      input.checked = entry.rating === v;
      input.setAttribute('aria-label', 'Overall ' + v + ' of 5');
      label.appendChild(input);
      label.appendChild(el('span', null, String(v)));
      scale.appendChild(label);
    }
    overall.appendChild(scale);
    overall.appendChild(el('span', 'self-hint', '1 rough · 5 ready for the real thing'));
    box.appendChild(overall);

    var change = el('fieldset', 'self-row');
    change.appendChild(el('legend', 'self-name', 'Next time I’d change'));
    var chips = el('div', 'chip-row');
    CHANGES.forEach(function(c) {
      var chip = el('label', 'chip');
      var input = el('input');
      input.type = 'radio';
      input.name = 'change';
      input.value = c.key;
      input.checked = entry.change === c.key;
      chip.appendChild(input);
      chip.appendChild(el('span', null, c.name));
      chips.appendChild(chip);
    });
    change.appendChild(chips);
    box.appendChild(change);
  }

  function saveSelfReview() {
    if (!take.entryId) return;
    var rating = document.querySelector('#self-form input[name="rating"]:checked');
    var change = document.querySelector('#self-form input[name="change"]:checked');
    updateEntry(take.entryId, {
      rating: rating ? parseInt(rating.value, 10) : null,
      change: change ? change.value : null
    });
  }

  // ─── The take strip ──────────────────────────

  var strip = { base: null, span: 0, padL: 14, padR: 14, plotW: 0 };

  function renderTake(result, recording, fw, target) {
    var section = $('take');
    var audio = $('take-audio');
    var note = $('take-note');
    var canvas = $('take-canvas');
    section.hidden = !recording;
    if (!recording) return;

    var download = $('btn-download');
    var ext = /mp4/.test(recording.mime) ? 'm4a' : /ogg/.test(recording.mime) ? 'ogg' : 'webm';
    download.href = recording.url;
    download.download = 'impromptu-answer.' + ext;

    audio.src = recording.url;
    fixDuration(audio);

    var hasStrip = Boolean(result && result.db && result.spoke);
    canvas.parentNode.hidden = !hasStrip;
    $('legend').hidden = !hasStrip;
    note.hidden = hasStrip;
    note.textContent = hasStrip ? '' : 'The recording is available to play back; there is no timeline because nothing could be measured.';
    if (hasStrip) {
      strip.result = result;
      strip.fw = fw;
      strip.target = target;
      // Canvas text needs the web font; draw once it is ready.
      (document.fonts ? document.fonts.ready : Promise.resolve()).then(function() { requestAnimationFrame(drawStrip); });
    }
    updatePlayback();
  }

  /** MediaRecorder WebM files report an infinite duration until the end is read. */
  function fixDuration(audio) {
    audio.onloadedmetadata = function() {
      if (audio.duration === Infinity) {
        audio.ondurationchange = function() {
          audio.ondurationchange = null;
          audio.currentTime = 0;
        };
        audio.currentTime = 1e101;
      }
    };
  }

  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  function drawStrip() {
    var r = strip.result;
    if (!r) return;
    var canvas = $('take-canvas');
    var dpr = window.devicePixelRatio || 1;
    var W = canvas.clientWidth;
    var H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    var g = canvas.getContext('2d', { willReadFrequently: true });
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    var ink = cssVar('--ink');
    var ink3 = cssVar('--ink-3');
    var rule = cssVar('--rule');
    var font = cssVar('--font');

    var span = Math.max(r.duration, r.target);
    var padL = strip.padL, padR = strip.padR;
    var plotW = W - padL - padR;
    var top = 34, bottom = H - 48;
    var mid = (top + bottom) / 2;
    var half = (bottom - top) / 2;
    strip.span = span;
    strip.plotW = plotW;
    function x(t) { return padL + t / span * plotW; }

    g.clearRect(0, 0, W, H);

    // Staff hairlines
    g.strokeStyle = rule;
    g.lineWidth = 1;
    for (var s = 0; s < 5; s++) {
      var y = Math.round(top + (bottom - top) * s / 4) + 0.5;
      g.beginPath(); g.moveTo(padL, y); g.lineTo(W - padR, y); g.stroke();
    }

    // Pauses as rests
    g.font = '600 11px ' + font;
    g.textAlign = 'center';
    r.pauses.list.forEach(function(p) {
      if (p.kind === 'short') return;
      var dead = p.kind === 'dead';
      g.fillStyle = dead ? '#C9CED7' : '#E4E7EC';
      g.fillRect(x(p.start), top, Math.max(1, x(p.end) - x(p.start)), bottom - top);
      if (p.dur >= 1.2 && x(p.end) - x(p.start) > 26) {
        g.fillStyle = dead ? ink : cssVar('--ink-2');
        g.fillText(p.dur.toFixed(1) + ' s', (x(p.start) + x(p.end)) / 2, bottom - 6);
      }
    });

    // Barlines: a faint measure every label step
    var step = [5, 10, 15, 30, 60].filter(function(s) { return s / span * plotW >= 48; })[0] || 60;
    g.strokeStyle = rule;
    g.globalAlpha = 0.6;
    for (var bar = step; bar < span; bar += step) {
      var barX = Math.round(x(bar)) + 0.5;
      g.beginPath(); g.moveTo(barX, top); g.lineTo(barX, bottom); g.stroke();
    }
    g.globalAlpha = 1;

    // Voice envelope: a light single-sided fill rising from the bottom line of the staff
    var db = r.db;
    var lo = r.floor;
    var hi = Analysis.percentile(db, 0.99);
    var frames = db.length;
    g.fillStyle = 'rgba(20, 23, 31, 0.2)';
    for (var px = 0; px < plotW; px++) {
      var a = Math.floor(px / plotW * span / Analysis.HOP);
      var b = Math.min(frames, Math.floor((px + 1) / plotW * span / Analysis.HOP));
      if (a >= frames) break;
      var peak = -Infinity;
      for (var f = a; f < Math.max(b, a + 1); f++) if (db[f] > peak) peak = db[f];
      var h = Math.max(0, Math.min(1, (peak - lo) / Math.max(1, hi - lo))) * (bottom - top) * 0.6;
      if (h > 0.5) g.fillRect(padL + px, bottom - h, 1, h);
    }

    // Pitch as the melody line on top, ±8 semitones around the speaker's median
    if (r.pitchTrack && r.pitch && r.pitch.reliable) {
      var track = r.pitchTrack;
      var median = r.pitch.medianHz;
      g.strokeStyle = ink;
      g.lineWidth = 2.25;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.beginPath();
      var drawing = false;
      for (var col = 0; col < plotW; col++) {
        var fa = Math.floor(col / plotW * span / Analysis.HOP);
        var fb = Math.min(track.length, Math.floor((col + 1) / plotW * span / Analysis.HOP));
        var sum = 0, n = 0;
        for (var k = fa; k < Math.max(fb, fa + 1) && k < track.length; k++) if (track[k]) { sum += 12 * Math.log2(track[k] / median); n++; }
        if (!n) { drawing = false; continue; }
        var py = mid - Math.max(-8, Math.min(8, sum / n)) / 8 * half * 0.92;
        if (drawing) g.lineTo(padL + col, py); else g.moveTo(padL + col, py);
        drawing = true;
      }
      g.stroke();
      g.lineWidth = 1;
    }

    // The longest flat stretch, bracketed over the staff when it is long enough to coach
    var flat = r.flat;
    if (flat && flat.end - flat.start >= Analysis.LIMITS.flatWatchSec) {
      var fx0 = Math.round(x(flat.start)) + 0.5;
      var fx1 = Math.round(x(flat.end)) - 0.5;
      var fy = top + 6.5;
      g.strokeStyle = ink;
      g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(fx0, fy + 6); g.lineTo(fx0, fy); g.lineTo(fx1, fy); g.lineTo(fx1, fy + 6); g.stroke();
      g.lineWidth = 1;
      var flatLabel = 'flat ' + Math.round(flat.end - flat.start) + ' s';
      g.font = '700 11px ' + font;
      g.textAlign = 'left';
      var lw = g.measureText(flatLabel).width;
      g.fillStyle = cssVar('--sheet');
      g.fillRect(fx0 + 4, fy + 3, lw + 6, 14);
      g.fillStyle = ink;
      g.fillText(flatLabel, fx0 + 7, fy + 14);
    }

    // Tempo lane: talking speed per 10 s window against this answer's median
    var tempo = (r.tempo || []).filter(function(w) { return w.nuclei >= 8 && w.voicedSec >= 3; });
    if (tempo.length >= 3) {
      var medRate = Analysis.percentile(tempo.map(function(w) { return w.rate; }), 0.5);
      g.font = '600 11px ' + font;
      g.textAlign = 'center';
      tempo.forEach(function(w) {
        var shift = Math.round((w.rate / medRate - 1) * 100);
        if (Math.abs(shift) < 5) return; // steady windows stay blank
        g.fillStyle = shift >= (Analysis.LIMITS.tempoShift - 1) * 100 ? ink : ink3;
        g.fillText((shift > 0 ? '+' : '−') + Math.abs(shift) + '%', x((w.start + w.end) / 2), H - 30);
      });
    }

    // Planned beats as rehearsal marks
    g.font = '800 11px ' + font;
    var t0 = 0;
    strip.fw.steps.forEach(function(step) {
      var bx = x(t0 * r.target);
      g.strokeStyle = ink3;
      g.setLineDash([2, 3]);
      g.beginPath(); g.moveTo(Math.round(bx) + 0.5, top - 6); g.lineTo(Math.round(bx) + 0.5, bottom); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = ink;
      g.lineWidth = 1.5;
      g.strokeRect(Math.round(bx) + 0.75, 6.75, 18, 18);
      g.fillStyle = ink;
      g.fillText(step.letter, Math.round(bx) + 9.75, 20);
      g.lineWidth = 1;
      t0 += step.timePercent / 100;
    });

    // Timing lights along the axis
    var L = r.lights;
    var axisY = H - 18;
    [['#F2B231', L.amber, L.red], ['#C3302A', L.red, span]].forEach(function(seg) {
      if (seg[1] >= span) return;
      g.fillStyle = seg[0];
      g.fillRect(x(seg[1]), axisY, Math.max(1, x(Math.min(seg[2], span)) - x(seg[1])), 4);
    });
    g.fillStyle = rule;
    g.fillRect(padL, axisY + 4, plotW, 1);

    // Time labels on the barlines
    g.fillStyle = ink3;
    g.font = '500 11px ' + font;
    for (var t = 0; t <= span + 0.01; t += step) {
      g.textAlign = t === 0 ? 'left' : 'center';
      if (x(t) > W - 24) break;
      g.fillText(clock(t), x(t), H - 2);
    }

    strip.base = g.getImageData(0, 0, canvas.width, canvas.height);
    drawPlayhead();
  }

  function drawPlayhead() {
    var canvas = $('take-canvas');
    if (!strip.base || !strip.span) return;
    var g = canvas.getContext('2d');
    g.putImageData(strip.base, 0, 0);
    var t = $('take-audio').currentTime || 0;
    if (t <= 0) return;
    var px = strip.padL + Math.min(1, t / strip.span) * strip.plotW;
    g.fillStyle = cssVar('--ink');
    g.fillRect(Math.round(px) - 1, 28, 2, canvas.clientHeight - 76);
  }

  function updatePlayback() {
    var audio = $('take-audio');
    var btn = $('btn-play');
    var playing = !audio.paused && !audio.ended;
    btn.dataset.playing = String(playing);
    btn.setAttribute('aria-label', playing ? 'Pause recording' : 'Play recording');
    var total = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : take.duration;
    $('take-time').textContent = clock(audio.currentTime || 0) + ' / ' + clock(total || 0);
    drawPlayhead();
  }

  var playRaf = 0;
  function playLoop() {
    updatePlayback();
    if (!$('take-audio').paused) playRaf = requestAnimationFrame(playLoop);
  }

  // ─── History ─────────────────────────────────

  function ratingText(e) {
    if (e.rating != null) return e.rating + ' / 5';
    if (e.legacyScore != null) return e.legacyScore.toFixed(1) + ' / 5 (old scale)';
    return '–';
  }

  function renderHistory() {
    var box = $('history');
    box.textContent = '';
    var list = loadHistory().slice().reverse();
    $('btn-clear-history').hidden = !list.length;
    if (!list.length) {
      box.appendChild(el('p', 'history-empty', 'No reps yet. Finish an answer and it shows up here.'));
      return;
    }
    var table = el('table');
    var head = el('tr');
    ['Date', 'Question', 'Framework', 'Finished', 'Start', 'Silences over 2 s', 'Pace (wpm, est.)', 'Pitch range', 'Your rating'].forEach(function(h) {
      var th = el('th', null, h);
      th.scope = 'col';
      head.appendChild(th);
    });
    var thead = el('thead');
    thead.appendChild(head);
    table.appendChild(thead);
    var body = el('tbody');
    list.forEach(function(e) {
      var tr = el('tr');
      var date = new Date(e.at);
      tr.appendChild(el('td', 'num', isNaN(date) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })));
      var q = el('td', 'q');
      var open = el('button', 'history-open', e.topic || 'Untitled rep');
      open.type = 'button';
      open.dataset.id = String(e.id);
      q.appendChild(open);
      tr.appendChild(q);
      [
        [FRAMEWORKS[e.framework] ? FRAMEWORKS[e.framework].name : '', ''],
        [(e.lastVoice != null ? clock(e.lastVoice) : clock(e.elapsed || 0)) + ' / ' + clock(e.speechSec || 60), 'num'],
        [e.firstVoice != null ? e.firstVoice.toFixed(1) + ' s' : '–', 'num'],
        [e.dead != null ? String(e.dead) : '–', 'num'],
        [e.wpm ? e.wpm[0] + '–' + e.wpm[1] : '–', 'num'],
        [e.pitchSt != null ? e.pitchSt.toFixed(1) + ' st' : '–', 'num'],
        [ratingText(e), 'num']
      ].forEach(function(c) { tr.appendChild(el('td', c[1] || null, c[0])); });
      body.appendChild(tr);
    });
    table.appendChild(body);
    box.appendChild(table);
    // Mark the reps whose recording is still kept.
    Store.keys().then(function(keys) {
      var kept = {};
      keys.forEach(function(k) { kept[k] = true; });
      box.querySelectorAll('.history-open').forEach(function(btn) {
        if (kept[btn.dataset.id] && !btn.querySelector('.history-rec')) btn.appendChild(el('span', 'history-rec', 'Recording'));
      });
    });
  }

  function renderLastRep() {
    var list = loadHistory();
    var box = $('last-rep');
    var last = list[list.length - 1];
    box.hidden = !last;
    if (!last) return;
    $('last-question').textContent = last.topic;
    $('btn-open-last').dataset.id = String(last.id);
  }

  // ─── Wiring ──────────────────────────────────

  document.addEventListener('DOMContentLoaded', function() {
    Mic.onStatus(renderMicStatus);

    // Dialogs
    document.querySelectorAll('[data-open]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var dlg = $(btn.dataset.open);
        if (btn.dataset.open === 'dlg-history') renderHistory();
        dlg.showModal();
      });
    });
    document.querySelectorAll('dialog').forEach(function(dlg) {
      dlg.addEventListener('click', function(e) {
        if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
      });
    });
    $('btn-clear-history').addEventListener('click', function() {
      if (!window.confirm('Delete all saved reps and recordings from this browser?')) return;
      saveHistory([]);
      if (flow.state === 'review') {
        // The review behind the dialog is one of the deleted reps: drop its recording and go back to setup.
        setState('idle');
      } else {
        flow.run++; // a review still loading belongs to the history being cleared
        discardTake();
      }
      renderHistory();
      renderLastRep();
      var status = $('history-status');
      status.textContent = '';
      Store.clear().then(function(ok) {
        if (!ok) status.textContent = 'The saved recordings couldn’t be deleted. Clear this site’s data in your browser settings to remove them.';
      });
    });
    $('history').addEventListener('click', function(e) {
      var btn = e.target.closest('.history-open');
      if (btn) openReview(Number(btn.dataset.id));
    });
    $('btn-open-last').addEventListener('click', function() { openReview(Number(this.dataset.id)); });

    // Settings
    document.querySelectorAll('input[name="framework"]').forEach(function(r) {
      r.addEventListener('change', function() {
        settings.framework = r.value;
        $('framework-field').dataset.fw = r.value;
        writeSetting('impromptu-framework', r.value);
      });
    });
    $('category-filter').addEventListener('change', function() {
      settings.category = this.value;
      writeSetting('impromptu-category', this.value);
      syncDifficultyOptions();
      topicFailureMessage = '';
      updateAppMessage();
    });
    $('difficulty-filter').addEventListener('change', function() {
      settings.difficulty = this.value;
      writeSetting('impromptu-difficulty', this.value);
      topicFailureMessage = '';
      updateAppMessage();
    });
    $('prep-length').addEventListener('change', function() {
      settings.prepSec = pickOption(this.value, PREP_OPTIONS, 60);
      writeSetting('impromptu-prep', settings.prepSec);
    });
    $('speech-length').addEventListener('change', function() {
      settings.speechSec = pickOption(this.value, SPEECH_OPTIONS, 60);
      writeSetting('impromptu-speech', settings.speechSec);
    });
    $('mic-toggle').addEventListener('change', function() {
      settings.mic = this.checked;
      writeSetting('impromptu-mic', settings.mic ? 'on' : 'off');
      $('mic-check').hidden = !settings.mic;
      document.body.dataset.mic = settings.mic ? 'on' : 'off';
      if (settings.mic) runMicCheck();
      else { stopMicCheck(); Mic.release(); $('setup-mic-status').textContent = ''; }
    });
    $('btn-mic-check').addEventListener('click', function() {
      if (micCheck.active) { stopMicCheck(); Mic.release(); } else runMicCheck();
    });

    $('setup-form').addEventListener('submit', function(e) {
      e.preventDefault();
      startRep();
    });

    // Stage controls
    $('btn-pause').addEventListener('click', togglePause);
    $('btn-advance').addEventListener('click', advance);
    $('btn-new').addEventListener('click', function() { startRep(); });

    // Review
    $('btn-again').addEventListener('click', function() { startRep(); });
    $('btn-settings').addEventListener('click', function() { setState('idle'); });
    $('self-form').addEventListener('change', saveSelfReview);

    var audio = $('take-audio');
    $('btn-play').addEventListener('click', function() {
      if (audio.paused) {
        var p = audio.play();
        if (p && p.catch) p.catch(function() {
          var note = $('take-note');
          note.hidden = false;
          note.textContent = 'This browser can’t play the recording. Use Download to keep it.';
        });
      } else audio.pause();
    });
    audio.addEventListener('play', function() { cancelAnimationFrame(playRaf); playLoop(); });
    ['pause', 'ended', 'seeked', 'loadedmetadata', 'durationchange'].forEach(function(ev) {
      audio.addEventListener(ev, updatePlayback);
    });
    function seekTo(t) {
      var limit = isFinite(audio.duration) ? audio.duration : take.duration;
      audio.currentTime = Math.max(0, Math.min(limit || 0, t));
      updatePlayback();
    }
    $('take-canvas').addEventListener('click', function(e) {
      if (!strip.span) return;
      var rect = this.getBoundingClientRect();
      seekTo((e.clientX - rect.left - strip.padL) / strip.plotW * strip.span);
    });
    $('take-canvas').addEventListener('keydown', function(e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      seekTo((audio.currentTime || 0) + (e.key === 'ArrowRight' ? 5 : -5));
    });

    var resizeRaf = 0;
    window.addEventListener('resize', function() {
      if (flow.state !== 'review') return;
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(drawStrip);
    });

    // A hidden tab pauses the rep: the clock and the recording stop together.
    document.addEventListener('visibilitychange', function() {
      if (document.hidden && flow.timer && flow.timer.running && !flow.timer.paused) togglePause();
    });

    setState('idle');
  });
})();
