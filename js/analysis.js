/* Impromptu — speech delivery analysis.
   Pure functions, no DOM. Deterministic signal processing only:
   energy-based voice activity, pause profile, syllable-nuclei pace estimate
   (de Jong & Wempe 2009), YIN pitch (de Cheveigné & Kawahara 2002).
   Loads in the browser (window.ImpromptuAnalysis) and in Node (module.exports). */
(function(root) {
  'use strict';

  var HOP = 0.01; // seconds per analysis frame

  // Thresholds in one place. Sources are in README; heuristics are labelled in the UI.
  var LIMITS = {
    pauseMin: 0.25,       // hesitation threshold (Goldman-Eisler; de Jong & Bosker 2013)
    pauseMedium: 0.6,     // listener-preferred pause lengths 0.6–1.2 s (Frontiers 2022)
    pauseLong: 1.2,
    deadAir: 2.0,
    minSeparationDb: 15,  // speech must sit this far above the room to measure delivery
    minVoicedSec: 5,
    startGood: 3,
    startWatch: 6,
    // Detected syllable nuclei per second over speaking time. The detector undercounts
    // (about 1.25–1.45 detected nuclei per English word), so 2.7–3.8 ≈ 120–170 words/min.
    nucleiPerWord: [1.25, 1.45],
    paceGood: [2.7, 3.8],
    paceWatch: [2.25, 4.3],
    pitchGood: 5,         // semitones, P10–P90 of voiced frames (guide value)
    pitchWatch: 4,
    volumeGood: 8,        // dB, P10–P90 of speech frames (guide value)
    volumeWatch: 6,
    trailDropDb: 6,
    tempoWindow: 10,      // seconds per tempo window
    tempoMinSec: 4,       // a window needs this much speaking time to count
    tempoShift: 1.2,      // a window 20% faster than the rest reads as rushing
    energyDropDb: 4,      // last third this much quieter than the first (heuristic)
    energyPitchShare: 0.6,
    endingSt: 1,          // final pitch movement that reads as a fall or a rise
    endingFadeDb: 5,
    flatWindow: 6,
    flatVolumeDb: 5,
    flatWatchSec: 8
  };

  // ─── Small helpers ───────────────────────────

  function percentile(values, p) {
    if (!values.length) return NaN;
    var sorted = Array.prototype.slice.call(values).sort(function(a, b) { return a - b; });
    var idx = Math.min(sorted.length - 1, Math.max(0, (sorted.length - 1) * p));
    var lo = Math.floor(idx);
    var hi = Math.ceil(idx);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function median(values) { return percentile(values, 0.5); }

  function toDb(meanSquare) { return 10 * Math.log10(meanSquare + 1e-12); }

  /** Timing-light thresholds for a target answer length, rescaled from
      Toastmasters Table Topics (green 1:00, yellow 1:30, red 2:00, cutoff 2:30). */
  function timingLights(target) {
    return {
      green: target - Math.min(30, target / 2),
      amber: target - Math.min(15, target / 4),
      red: target,
      stop: target + Math.min(30, target / 2)
    };
  }

  // ─── Frames ──────────────────────────────────

  /** dB level per HOP using a window of `windowSec` centred on each frame. */
  function levelFrames(samples, sr, windowSec) {
    var hop = Math.round(sr * HOP);
    var half = Math.round(sr * windowSec / 2);
    var count = Math.floor(samples.length / hop);
    var out = new Float32Array(count);
    // Prefix sum of squares makes every window O(1).
    var prefix = new Float64Array(samples.length + 1);
    for (var i = 0; i < samples.length; i++) prefix[i + 1] = prefix[i] + samples[i] * samples[i];
    for (var f = 0; f < count; f++) {
      var centre = f * hop + (hop >> 1);
      var a = Math.max(0, centre - half);
      var b = Math.min(samples.length, centre + half);
      out[f] = toDb((prefix[b] - prefix[a]) / Math.max(1, b - a));
    }
    return out;
  }

  // ─── Voice activity ─────────────────────────

  /** Hysteresis voice activity with gap closing (no hangover, so pause
      boundaries are not shifted). Returns per-frame flags and segments. */
  function detectVoice(db, calibrationDb) {
    var p5 = percentile(db, 0.05);
    var floor = isFinite(calibrationDb) ? Math.min(calibrationDb, p5) : p5;
    var top = percentile(db, 0.95);
    var separation = top - floor;
    // Relative to the loudest speech too, so a noise gate's digital silence can't drag the threshold down.
    var onDb = Math.max(floor + Math.max(9, Math.min(15, separation * 0.35)), top - 30);
    var offDb = onDb - 4;

    var flags = new Uint8Array(db.length);
    var active = false;
    for (var i = 0; i < db.length; i++) {
      if (!active && db[i] >= onDb) active = true;
      else if (active && db[i] < offDb) active = false;
      flags[i] = active ? 1 : 0;
    }
    fillRuns(flags, 0, 10); // close gaps shorter than 100 ms (stop closures)
    fillRuns(flags, 1, 8);  // drop clicks shorter than 80 ms

    return { flags: flags, floor: floor, onDb: onDb, separation: separation };
  }

  function fillRuns(flags, value, maxLen) {
    var other = value ? 0 : 1;
    var start = -1;
    for (var i = 0; i <= flags.length; i++) {
      var v = i < flags.length ? flags[i] : -1;
      if (v === value) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        var bounded = start > 0 && i < flags.length;
        if (bounded && i - start < maxLen) for (var j = start; j < i; j++) flags[j] = other;
        start = -1;
      }
    }
  }

  function runs(flags, value) {
    var out = [];
    var start = -1;
    for (var i = 0; i <= flags.length; i++) {
      var on = i < flags.length && flags[i] === value;
      if (on && start < 0) start = i;
      if (!on && start >= 0) { out.push({ start: start * HOP, end: i * HOP }); start = -1; }
    }
    return out;
  }

  // ─── Pauses ──────────────────────────────────

  function pauseKind(dur) {
    if (dur >= LIMITS.deadAir) return 'dead';
    if (dur >= LIMITS.pauseLong) return 'long';
    if (dur >= LIMITS.pauseMedium) return 'medium';
    return 'short';
  }

  function pauseProfile(segments) {
    var pauses = [];
    for (var i = 1; i < segments.length; i++) {
      var start = segments[i - 1].end;
      var dur = segments[i].start - start;
      if (dur >= LIMITS.pauseMin) pauses.push({ start: start, end: segments[i].start, dur: dur, kind: pauseKind(dur) });
    }
    var counts = { short: 0, medium: 0, long: 0, dead: 0 };
    var longest = null;
    pauses.forEach(function(p) {
      counts[p.kind]++;
      if (!longest || p.dur > longest.dur) longest = p;
    });
    return { list: pauses, counts: counts, longest: longest };
  }

  // ─── Pitch (YIN) ─────────────────────────────

  /** Halve the sample rate after a [1,2,1] low-pass; pitch lives far below 4 kHz. */
  function decimate2(x) {
    var out = new Float32Array(x.length >> 1);
    for (var i = 0; i < out.length; i++) {
      var j = i * 2;
      var a = x[j > 0 ? j - 1 : 0];
      var c = x[j + 1 < x.length ? j + 1 : j];
      out[i] = 0.25 * a + 0.5 * x[j] + 0.25 * c;
    }
    return out;
  }

  /** F0 per HOP frame in Hz (0 = unvoiced), only where `flags` marks speech. */
  function pitchTrack(samples, sr, flags) {
    var x = samples;
    var rate = sr;
    while (rate >= 16000) { x = decimate2(x); rate /= 2; }
    var W = Math.round(rate * 0.025);
    var tauMin = Math.floor(rate / 400);
    var tauMax = Math.ceil(rate / 70);
    var hop = rate * HOP;
    var d = new Float64Array(tauMax + 1);
    var track = new Float32Array(flags.length);

    for (var f = 0; f < flags.length; f++) {
      if (!flags[f]) continue;
      var s = Math.round(f * hop + hop / 2 - (W + tauMax) / 2);
      if (s < 0 || s + W + tauMax >= x.length) continue;
      for (var tau = 1; tau <= tauMax; tau++) {
        var sum = 0;
        for (var j = 0; j < W; j++) {
          var diff = x[s + j] - x[s + j + tau];
          sum += diff * diff;
        }
        d[tau] = sum;
      }
      // Cumulative mean normalised difference, in place.
      var running = 0;
      d[0] = 1;
      for (tau = 1; tau <= tauMax; tau++) {
        running += d[tau];
        d[tau] = running > 0 ? d[tau] * tau / running : 1;
      }
      // First dip under the absolute threshold; otherwise the global minimum if it is still clearly periodic.
      var best = -1;
      var globalMin = tauMin;
      for (tau = tauMin; tau <= tauMax; tau++) {
        if (d[tau] < 0.2) {
          while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
          best = tau;
          break;
        }
        if (d[tau] < d[globalMin]) globalMin = tau;
      }
      if (best < 0 && d[globalMin] < 0.35) best = globalMin;
      if (best < 0) continue;
      var refined = best;
      if (best > 1 && best < tauMax) {
        var a = d[best - 1], b = d[best], c = d[best + 1];
        var denom = a - 2 * b + c;
        if (denom !== 0) refined = best + 0.5 * (a - c) / denom;
      }
      var hz = rate / refined;
      if (hz >= 70 && hz <= 400) track[f] = hz;
    }
    return cleanPitch(track);
  }

  /** Drop octave jumps and single-frame islands against a local median. */
  function cleanPitch(track) {
    var out = new Float32Array(track.length);
    for (var i = 0; i < track.length; i++) {
      if (!track[i]) continue;
      var near = [];
      for (var j = Math.max(0, i - 3); j <= Math.min(track.length - 1, i + 3); j++) if (track[j]) near.push(track[j]);
      if (near.length < 3) continue;
      var m = median(near);
      if (Math.abs(12 * Math.log2(track[i] / m)) <= 5) out[i] = track[i];
    }
    return out;
  }

  function pitchProfile(track) {
    var voiced = [];
    for (var i = 0; i < track.length; i++) if (track[i]) voiced.push(track[i]);
    if (voiced.length < 100) return { reliable: false, voicedSec: voiced.length * HOP };
    var med = median(voiced);
    var st = voiced.map(function(hz) { return 12 * Math.log2(hz / med); });
    var p10 = percentile(st, 0.1);
    var p90 = percentile(st, 0.9);
    return { reliable: true, medianHz: med, p10: p10, p90: p90, rangeSt: p90 - p10, voicedSec: voiced.length * HOP };
  }

  // ─── Pace (syllable nuclei) ──────────────────

  function syllableNuclei(intensity, flags, pitch, minDb) {
    function voiced(idx) {
      for (var j = Math.max(0, idx - 3); j <= Math.min(pitch.length - 1, idx + 3); j++) if (pitch[j]) return true;
      return false;
    }
    // Voiced peaks only, filtered before the prominence test so fricatives can't mask a dip.
    var cands = [];
    for (var i = 1; i < intensity.length - 1; i++) {
      if (!flags[i] || intensity[i] < minDb) continue;
      if (intensity[i] > intensity[i - 1] && intensity[i] >= intensity[i + 1] && voiced(i)) cands.push(i);
    }
    // A peak counts only when the contour dips ≥2 dB between it and its neighbour.
    var kept = [];
    for (var k = 0; k < cands.length; k++) {
      var idx = cands[k];
      if (!kept.length) { kept.push(idx); continue; }
      var prev = kept[kept.length - 1];
      var dip = Infinity;
      for (var j = prev; j <= idx; j++) dip = Math.min(dip, intensity[j]);
      if (intensity[prev] - dip >= 2 && intensity[idx] - dip >= 2) kept.push(idx);
      else if (intensity[idx] > intensity[prev]) kept[kept.length - 1] = idx;
    }
    return kept.map(function(idx) { return idx * HOP; });
  }

  /** Speech needs voicing as independent evidence: steady noise above the threshold has no pitch. */
  function confirmVoiced(flags, pitch) {
    var start = -1;
    for (var i = 0; i <= flags.length; i++) {
      var on = i < flags.length && flags[i] === 1;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        var voicedFrames = 0;
        for (var j = start; j < i; j++) if (pitch[j]) voicedFrames++;
        if (voicedFrames < 5 || voicedFrames / (i - start) < 0.15) for (j = start; j < i; j++) flags[j] = 0;
        start = -1;
      }
    }
  }

  // ─── Loudness ────────────────────────────────

  function loudnessProfile(db, flags, segments, onDb) {
    // Only frames that are clearly voiced: closed gaps and phrase edges would inflate the range.
    var speech = [];
    for (var i = 0; i < db.length; i++) if (flags[i] && db[i] >= onDb) speech.push(db[i]);
    var range = percentile(speech, 0.9) - percentile(speech, 0.1);
    var phrases = 0;
    var fading = 0;
    segments.forEach(function(seg) {
      if (seg.end - seg.start < 0.8) return;
      var a = Math.round(seg.start / HOP);
      var b = Math.round(seg.end / HOP);
      var tail = Math.round(0.3 / HOP);
      var body = Array.prototype.slice.call(db, a, b - tail);
      var end = Array.prototype.slice.call(db, b - tail, b);
      phrases++;
      if (median(body) - median(end) > LIMITS.trailDropDb) fading++;
    });
    return { rangeDb: range, phrases: phrases, fading: fading, speechDb: median(speech) };
  }

  // ─── Over time ───────────────────────────────

  /** Talking speed per 10 s window: syllable nuclei over voiced time, so pauses don't read as slowness. */
  function tempoCurve(nuclei, flags, first, last) {
    var size = LIMITS.tempoWindow;
    var edges = [];
    for (var a = first; a < last; a += size) edges.push([a, Math.min(last, a + size)]);
    // A short final window joins the one before it.
    if (edges.length > 1 && edges[edges.length - 1][1] - edges[edges.length - 1][0] < LIMITS.tempoMinSec) {
      edges[edges.length - 2][1] = edges.pop()[1];
    }
    return edges.filter(function(w) { return w[1] - w[0] >= LIMITS.tempoMinSec; }).map(function(w) {
      var n = 0;
      for (var i = 0; i < nuclei.length; i++) if (nuclei[i] >= w[0] && nuclei[i] < w[1]) n++;
      var voiced = 0;
      for (var f = Math.round(w[0] / HOP); f < Math.min(flags.length, Math.round(w[1] / HOP)); f++) voiced += flags[f];
      var sps = n / (w[1] - w[0]);
      return { start: w[0], end: w[1], nuclei: n, voicedSec: voiced * HOP, sps: sps, rate: voiced ? n / (voiced * HOP) : 0 };
    });
  }

  function semitonesOf(pitch, a, b, medHz) {
    var out = [];
    for (var i = a; i < b; i++) if (pitch[i]) out.push(12 * Math.log2(pitch[i] / medHz));
    return out;
  }

  function speechDbOf(db, flags, a, b, onDb) {
    var out = [];
    for (var i = a; i < b; i++) if (flags[i] && db[i] >= onDb) out.push(db[i]);
    return out;
  }

  /** Level and pitch range of the first and last thirds of the answer. */
  function energyArc(db, flags, pitch, onDb, first, last, medHz) {
    var a = Math.round(first / HOP);
    var b = Math.round(last / HOP);
    var third = Math.floor((b - a) / 3);
    if (third < 500) return null; // under 5 s a third says nothing
    function part(lo, hi) {
      var level = speechDbOf(db, flags, lo, hi, onDb);
      var st = medHz ? semitonesOf(pitch, lo, hi, medHz) : [];
      return {
        db: level.length >= 200 ? median(level) : NaN,
        rangeSt: st.length >= 150 ? percentile(st, 0.9) - percentile(st, 0.1) : NaN
      };
    }
    var open = part(a, a + third);
    var close = part(b - third, b);
    if (!isFinite(open.db) || !isFinite(close.db)) return null;
    var pitchKnown = isFinite(open.rangeSt) && isFinite(close.rangeSt) && open.rangeSt > 0;
    return {
      changeDb: close.db - open.db,
      openSt: open.rangeSt,
      closeSt: close.rangeSt,
      pitchShare: pitchKnown ? close.rangeSt / open.rangeSt : NaN
    };
  }

  /** Pitch direction and level of the last phrase; null when the take cut it off. */
  function endingShape(db, flags, pitch, segments, onDb, speechDb, duration) {
    var seg = null;
    for (var i = segments.length - 1; i >= 0; i--) {
      if (segments[i].end - segments[i].start >= 0.5) { seg = segments[i]; break; }
    }
    if (!seg || duration - seg.end < 0.15) return null;
    var a = Math.round(seg.start / HOP);
    var b = Math.round(seg.end / HOP);
    var voiced = [];
    for (var j = a; j < b; j++) if (pitch[j]) voiced.push(pitch[j]);
    var level = speechDbOf(db, flags, a, b, onDb);
    var out = {
      start: seg.start,
      end: seg.end,
      quietDb: level.length >= 30 && isFinite(speechDb) ? speechDb - median(level) : NaN,
      moveSt: NaN
    };
    if (voiced.length >= 45) {
      var tail = voiced.slice(-15);
      var before = voiced.slice(-45, -15);
      out.moveSt = 12 * Math.log2(median(tail) / median(before));
    }
    return out;
  }

  /** Longest stretch where pitch and volume both stayed narrow, against the speaker's own range. */
  function flatStretch(db, flags, pitch, onDb, first, last, medHz, rangeSt, pauses) {
    var size = LIMITS.flatWindow;
    var limitSt = Math.max(2, 0.45 * rangeSt);
    var breaks = pauses.filter(function(p) { return p.kind === 'dead'; });
    var marks = [];
    for (var t = first; t + size <= last; t += 0.5) {
      var end = t + size;
      // A stretch can't run across a silence over 2 s, and needs speech through most of it.
      if (breaks.some(function(p) { return p.start < end && p.end > t; })) continue;
      var a = Math.round(t / HOP);
      var b = Math.round(end / HOP);
      var st = semitonesOf(pitch, a, b, medHz);
      var level = speechDbOf(db, flags, a, b, onDb);
      if (st.length < 250 || level.length < 300) continue;
      var pr = percentile(st, 0.9) - percentile(st, 0.1);
      var dr = percentile(level, 0.9) - percentile(level, 0.1);
      if (pr < limitSt && dr < LIMITS.flatVolumeDb) marks.push([t, end, pr]);
    }
    // Merge overlapping flat windows into stretches and keep the longest.
    var best = null;
    var cur = null;
    marks.forEach(function(m) {
      if (cur && m[0] <= cur.end) { cur.end = m[1]; cur.maxSt = Math.max(cur.maxSt, m[2]); }
      else { cur = { start: m[0], end: m[1], maxSt: m[2] }; }
      if (!best || cur.end - cur.start > best.end - best.start) best = { start: cur.start, end: cur.end, maxSt: cur.maxSt };
    });
    return best;
  }

  // ─── Main entry ──────────────────────────────

  /**
   * @param {Float32Array} samples mono PCM in [-1, 1]
   * @param {number} sr sample rate
   * @param {{target:number, calibrationDb?:number}} opts target answer length in seconds
   */
  function analyze(samples, sr, opts) {
    var target = opts.target;
    var duration = samples.length / sr;
    var db = levelFrames(samples, sr, 0.02);
    var vad = detectVoice(db, opts.calibrationDb);
    var pitch = pitchTrack(samples, sr, vad.flags);
    confirmVoiced(vad.flags, pitch);
    var segments = runs(vad.flags, 1);
    var result = {
      duration: duration,
      target: target,
      lights: timingLights(target),
      db: db,
      floor: vad.floor,
      separation: vad.separation,
      segments: segments,
      spoke: segments.length > 0
    };
    if (!segments.length) return finish(result);

    result.firstVoice = segments[0].start;
    result.lastVoice = segments[segments.length - 1].end;
    result.speakingSec = result.lastVoice - result.firstVoice;
    result.voicedSec = segments.reduce(function(sum, s) { return sum + s.end - s.start; }, 0);
    result.silentPct = result.speakingSec > 0 ? 1 - result.voicedSec / result.speakingSec : 0;
    result.pauses = pauseProfile(segments);
    result.pitchTrack = pitch;
    result.pitch = pitchProfile(pitch);
    result.measurable = vad.separation >= LIMITS.minSeparationDb && result.voicedSec >= LIMITS.minVoicedSec;

    if (result.measurable) {
      var intensity = levelFrames(samples, sr, 0.04);
      var nuclei = syllableNuclei(intensity, vad.flags, pitch, vad.onDb);
      var sps = nuclei.length / Math.max(1, result.speakingSec);
      result.pace = nuclei.length >= 10 ? {
        syllables: nuclei.length,
        nuclei: nuclei,
        sps: sps,
        wpmLow: Math.round(sps * 60 / LIMITS.nucleiPerWord[1]),
        wpmHigh: Math.round(sps * 60 / LIMITS.nucleiPerWord[0])
      } : null;
      result.loudness = loudnessProfile(db, vad.flags, segments, vad.onDb);
      var medHz = result.pitch.reliable ? result.pitch.medianHz : 0;
      result.tempo = result.pace ? tempoCurve(result.pace.nuclei, vad.flags, result.firstVoice, result.lastVoice) : [];
      result.energy = energyArc(db, vad.flags, pitch, vad.onDb, result.firstVoice, result.lastVoice, medHz);
      result.ending = endingShape(db, vad.flags, pitch, segments, vad.onDb, result.loudness.speechDb, duration);
      result.flat = medHz ? flatStretch(db, vad.flags, pitch, vad.onDb, result.firstVoice, result.lastVoice, medHz, result.pitch.rangeSt, result.pauses.list) : null;
    }
    return finish(result);
  }

  // ─── Coaching rules ──────────────────────────

  function fmt(sec) {
    var s = Math.max(0, Math.round(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function band(value, good, watch, higherIsBetter) {
    if (higherIsBetter) return value >= good ? 'good' : value >= watch ? 'watch' : 'work';
    return value <= good ? 'good' : value <= watch ? 'watch' : 'work';
  }

  /** One finding per dimension, each with a status, a plain reading, and a drill. */
  function findings(r) {
    var out = [];
    if (!r.spoke) return out;
    var L = r.lights;

    // Under 0.2 s means voice was already there when the clock started: an early start or other sound.
    var instant = r.firstVoice < 0.2;
    out.push({
      key: 'start', label: 'Start',
      status: band(r.firstVoice, LIMITS.startGood, LIMITS.startWatch, false),
      value: instant ? 'at once' : r.firstVoice.toFixed(1) + ' s',
      reading: instant
        ? 'Sound was already coming in when the answer began: you started early, or the microphone picked up other sound.'
        : 'First words ' + r.firstVoice.toFixed(1) + ' s after the answer began.',
      noStrength: instant,
      strength: 'You started fast: first words at ' + r.firstVoice.toFixed(1) + ' s.',
      drill: 'Open with a direct position: "Yes, because…" or "The short answer is…", then build.'
    });

    var end = r.lastVoice;
    var lengthStatus = end > L.red + (L.stop - L.red) / 2 ? 'work'
      : end > L.red ? 'watch'
      : end >= L.green ? 'good'
      : end >= L.green * 0.75 ? 'watch' : 'work';
    var lengthReading = end > L.red
      ? 'Finished at ' + fmt(end) + ', ' + Math.round(end - L.red) + ' s past the ' + fmt(L.red) + ' target.'
      : 'Finished at ' + fmt(end) + ' of ' + fmt(L.red) + '.';
    out.push({
      key: 'length', label: 'Length',
      status: lengthStatus,
      value: fmt(end),
      reading: lengthReading,
      strength: 'You landed inside the time: done at ' + fmt(end) + '.',
      drill: end > L.red
        ? 'Start your close when the clock says wrap up, and land your last line before the end.'
        : 'Add one concrete example before you close; it fills time with substance.'
    });

    if (!r.measurable) return out;

    var dead = r.pauses.counts.dead;
    var mid = r.pauses.counts.medium + r.pauses.counts.long;
    out.push({
      key: 'pauses', label: 'Pauses',
      status: dead >= 3 ? 'work' : dead >= 1 ? 'watch' : 'good',
      value: dead ? dead + ' over 2 s' : 'none over 2 s',
      reading: mid + (mid === 1 ? ' pause' : ' pauses') + ' of 0.6–2 s, ' + dead + (dead === 1 ? ' silence' : ' silences') + ' over 2 s' +
        (r.pauses.longest ? '; longest ' + r.pauses.longest.dur.toFixed(1) + ' s at ' + fmt(r.pauses.longest.start) : '') + '.',
      strength: 'No silence over 2 s' + (mid ? ', with ' + mid + ' pauses of 0.6–2 s to let points land.' : '.'),
      drill: 'When you lose the thread, restate your point in one sentence instead of waiting in silence.'
    });

    if (r.pace) {
      var sps = r.pace.sps;
      var paceStatus = sps >= LIMITS.paceGood[0] && sps <= LIMITS.paceGood[1] ? 'good'
        : sps >= LIMITS.paceWatch[0] && sps <= LIMITS.paceWatch[1] ? 'watch' : 'work';
      var fast = sps > LIMITS.paceGood[1];
      out.push({
        key: 'pace', label: 'Pace',
        status: paceStatus,
        value: '≈' + r.pace.wpmLow + '–' + r.pace.wpmHigh + ' wpm',
        reading: 'About ' + sps.toFixed(1) + ' syllables a second, roughly ' + r.pace.wpmLow + '–' + r.pace.wpmHigh + ' words a minute (estimate).' +
          (paceStatus === 'good' ? '' : (fast ? ' Faster' : ' Slower') + ' than a comfortable 120–170 words a minute.'),
        strength: 'Comfortable pace, roughly ' + r.pace.wpmLow + '–' + r.pace.wpmHigh + ' words a minute.',
        drill: fast
          ? 'Slow your first sentence on purpose and pause after each key point.'
          : 'Pick up the tempo between points; save the slow delivery for the key line.'
      });
    }

    // Every window needs real speech behind it, or an edge window says nothing about the opening or close.
    var tempo = (r.tempo || []).filter(function(w) { return w.nuclei >= 8 && w.voicedSec >= 3; });
    if (tempo.length >= 3 && tempo[0].start - r.firstVoice < 1 && r.lastVoice - tempo[tempo.length - 1].end < 1) {
      var rates = tempo.map(function(w) { return w.rate; });
      var openShift = rates[0] / median(rates.slice(1));
      var closeShift = rates[rates.length - 1] / median(rates.slice(0, -1));
      var fastOpen = openShift > LIMITS.tempoShift;
      var spedUp = !fastOpen && closeShift > LIMITS.tempoShift;
      var pct = function(shift) {
        var p = Math.round((shift - 1) * 100);
        return Math.abs(p) < 5 ? 'about the same speed as' : Math.abs(p) + '% ' + (p > 0 ? 'faster' : 'slower') + ' than';
      };
      out.push({
        key: 'tempo', label: 'Tempo',
        status: fastOpen || spedUp ? 'watch' : 'good',
        value: fastOpen ? 'faster opening' : spedUp ? 'faster close' : 'steady',
        reading: 'Your first ' + LIMITS.tempoWindow + ' s ran ' + pct(openShift) + ' the rest; your close ran ' + pct(closeShift) + ' what came before. Talking speed only, pauses left out.',
        strength: 'Steady talking speed from opening to close.',
        drill: fastOpen
          ? 'Breathe before your first sentence and say it at half speed; the opening sets the pace for the rest.'
          : spedUp
            ? 'Slow down for the close: give your last line your slowest delivery.'
            : 'Slow down on purpose for the one sentence that matters most.'
      });
    }

    if (r.pitch.reliable) {
      out.push({
        key: 'pitch', label: 'Pitch variety',
        status: band(r.pitch.rangeSt, LIMITS.pitchGood, LIMITS.pitchWatch, true),
        value: r.pitch.rangeSt.toFixed(1) + ' st',
        reading: 'Your voice moved across ' + r.pitch.rangeSt.toFixed(1) + ' semitones (middle 80% of voiced speech). Guide: 5+ sounds varied.',
        strength: 'Your voice moved: ' + r.pitch.rangeSt.toFixed(1) + ' semitones of range.',
        drill: 'Pick the one word that carries each point and lift your pitch on it.'
      });
    }

    var flat = r.flat;
    if (r.pitch.reliable) {
      var flatSec = flat ? flat.end - flat.start : 0;
      out.push({
        key: 'flat', label: 'Flat stretch',
        status: flatSec >= LIMITS.flatWatchSec ? 'watch' : 'good',
        value: flatSec >= LIMITS.flatWatchSec ? Math.round(flatSec) + ' s' : 'none long',
        reading: flatSec >= LIMITS.flatWatchSec
          ? 'From ' + fmt(flat.start) + ' to ' + fmt(flat.end) + ' your pitch and volume barely moved (under ' + flat.maxSt.toFixed(1) + ' semitones).'
          : flatSec ? 'Your flattest stretch lasted ' + Math.round(flatSec) + ' s, at ' + fmt(flat.start) + '.' : 'No stretch of 6 s or more where your voice stayed flat.',
        strength: 'No long flat stretch: your voice kept moving.',
        drill: 'Play back the flat stretch and say it again with one word stressed in each sentence.'
      });
    }

    var lo = r.loudness;
    var fadeShare = lo.phrases ? lo.fading / lo.phrases : 0;
    var volStatus = band(lo.rangeDb, LIMITS.volumeGood, LIMITS.volumeWatch, true);
    if (fadeShare > 0.5 && volStatus === 'good') volStatus = 'watch';
    out.push({
      key: 'volume', label: 'Volume',
      status: volStatus,
      value: lo.rangeDb.toFixed(0) + ' dB range',
      reading: lo.rangeDb.toFixed(0) + ' dB between your quieter and louder speech' +
        (lo.phrases ? '; ' + lo.fading + ' of ' + lo.phrases + ' phrases faded at the end' : '') + '.',
      strength: 'You used volume: ' + lo.rangeDb.toFixed(0) + ' dB between quiet and strong moments.',
      drill: fadeShare > 0.5
        ? 'Keep your breath through the last word of each sentence; land it, then pause.'
        : 'Drop your volume for one line, then come back strong on the next.'
    });

    var en = r.energy;
    if (en) {
      var dropped = -en.changeDb >= LIMITS.energyDropDb;
      var narrowed = isFinite(en.pitchShare) && en.pitchShare < LIMITS.energyPitchShare && en.openSt >= 3 && en.openSt - en.closeSt >= 1.5;
      var change = Math.round(en.changeDb);
      out.push({
        key: 'energy', label: 'Energy',
        status: dropped || narrowed ? 'watch' : 'good',
        value: dropped ? change + ' dB at the end' : narrowed ? 'flatter at the end' : 'held',
        reading: 'Recorded level in your last third was ' + (change < 0 ? -change + ' dB under' : change > 0 ? change + ' dB over' : 'the same as') + ' your first third' +
          (isFinite(en.pitchShare) ? '; pitch range ' + en.closeSt.toFixed(1) + ' semitones against ' + en.openSt.toFixed(1) + '.' : '.'),
        strength: 'You held your energy to the end of the answer.',
        drill: 'Know your last line before you start, and say it at your opening volume.'
      });
    }

    var endShape = r.ending;
    if (endShape && (isFinite(endShape.moveSt) || isFinite(endShape.quietDb))) {
      var rose = endShape.moveSt >= LIMITS.endingSt;
      var fell = endShape.moveSt <= -LIMITS.endingSt;
      var quiet = endShape.quietDb >= LIMITS.endingFadeDb;
      var shapeText = rose ? 'rose ' + endShape.moveSt.toFixed(1) + ' semitones; on a statement that can sound like a question'
        : fell ? 'fell ' + (-endShape.moveSt).toFixed(1) + ' semitones, the sound of a finished thought'
        : isFinite(endShape.moveSt) ? 'stayed level in pitch' : 'had too little pitch to read';
      out.push({
        key: 'ending', label: 'Last line',
        status: rose || quiet ? 'watch' : 'good',
        value: quiet ? 'quieter' : rose ? 'rose' : fell ? 'fell' : 'level',
        reading: 'Your last phrase (' + fmt(endShape.start) + ') ' + shapeText +
          (quiet ? ', and it was ' + Math.round(endShape.quietDb) + ' dB quieter than the rest of your answer.' : '.'),
        noStrength: !fell || quiet,
        strength: 'You landed your last line: pitch down at full voice.',
        drill: rose
          ? 'End your last line on a downward note, as if writing a full stop, then hold the silence.'
          : 'Say your last line at full voice, then stop and hold the silence.'
      });
    }
    return out;
  }

  /** Toastmasters-style evaluation: one strength, one focus, one drill. */
  function coach(list) {
    var rank = { work: 2, watch: 1, good: 0 };
    var strength = list.filter(function(f) { return f.status === 'good' && !f.noStrength; })[0] || null;
    var focus = list.filter(function(f) { return f.status !== 'good'; })
      .sort(function(a, b) { return rank[b.status] - rank[a.status]; })[0] || null;
    return { strength: strength, focus: focus };
  }

  function finish(result) {
    result.findings = findings(result);
    result.coach = coach(result.findings);
    return result;
  }

  var api = {
    HOP: HOP,
    LIMITS: LIMITS,
    analyze: analyze,
    timingLights: timingLights,
    percentile: percentile,
    formatClock: fmt
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ImpromptuAnalysis = api;
})(this);
