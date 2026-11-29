# Impromptu

Practice answering on the spot. Impromptu gives you a question you haven't seen, time to prepare with a speech framework, a timed answer out loud, and delivery feedback measured from your microphone on your own device. Inspired by Toastmasters Table Topics; built for interview and meeting practice.

Live: https://datal3x.github.io/impromptu/

## How a rep works

1. **Question** (5 s): a random question from 610, filtered by category and level.
2. **Prepare** (15 s to 2 min, default 1 min): the chosen framework's beats are shown as rehearsal marks along the clock.
3. **Answer** (30 s to 3 min, default 1 min): the clock stays plain until it's time to wrap up. Then the clock and a band under the top bar turn amber ("Time to wrap up"), and red at the end of your time ("End · finish your sentence"). The timeline marks them as "wrap up" and "end". The background never changes colour. After a grace period it stops on its own; **Done** ends the answer early.
4. **Review**: coach notes, your recording drawn as a timeline, measurements, and a self-review.

Frameworks: Story Arc (Hook, Detail, Example, Close), PREP (Point, Reason, Example, Point), STAR (Situation, Task, Action, Result).

## Microphone feedback (no AI)

Turn on **Microphone feedback** in settings. The answer is recorded with `MediaRecorder`, decoded to 16 kHz mono, and measured with deterministic signal processing in `js/analysis.js`. No model, no server, no upload.

| Measure | Method | Bands |
|---|---|---|
| Start | Time to first voice from an energy voice-activity detector (hysteresis, gaps under 100 ms closed). The room level is measured during the countdown before the answer. | Good ≤ 3 s, watch ≤ 6 s |
| Length | Last voice against the target | Good from the minimum length (Toastmasters' green time, half the target or 30 s before it) to the target |
| Pauses | Gaps ≥ 0.25 s between speech: deliberate 0.6–2 s, silence over 2 s | Any silence over 2 s is flagged |
| Pace | Syllable nuclei (de Jong & Wempe 2009): intensity peaks with ≥ 2 dB dips on both sides and a voiced pitch nearby. Shown as an estimated words-per-minute range. | Good ≈ 120–170 wpm |
| Pitch variety | YIN pitch tracking at 8 kHz; middle 80% range of voiced frames in semitones around your own median | Guide: 5+ st varied, under 4 st flat |
| Volume | Middle 80% range of speech level in dB; phrases whose last 300 ms drop more than 6 dB | Guide: 8+ dB varied |
| Tempo | Talking speed per 10 s window (syllable nuclei over voiced time, pauses left out), against the rest of the answer | Flagged when the opening or close runs 20%+ faster |
| Flat stretch | Longest run of 6 s windows, inside one breath group, where pitch stayed within 45% of your own range (min 2 st) and level within 5 dB | Flagged at 8 s or longer |
| Energy | Recorded speech level and pitch range of the last third against the first third | Flagged at 4 dB quieter, or pitch range under 60% |
| Last line | Pitch movement over the last voiced frames of the final phrase; its level against the rest | A fall reads as finished; a rise or a 5 dB drop is flagged |

The coach note follows the Toastmasters evaluation shape: one thing to keep, one thing to work on, and one drill, all picked by fixed rules. When the voice isn't at least 15 dB above the room noise, pace, pitch and volume are not reported. Pitch, volume, tempo, flat-stretch and energy bands are heuristics; each measurement also shows your average over up to five earlier reps, so compare reps with each other rather than against the numbers.

Content and structure can't be judged without AI, so the review asks for two taps: an overall 1–5 and the one thing you'd change next time.

Browser speech recognition is deliberately not used: Chrome sends that audio to Google, it drops most "um"/"uh", and on iOS Safari it conflicts with microphone capture.

### Sources for the thresholds

- Toastmasters Table Topics timing (green 1:00, yellow 1:30, red 2:00, cutoff 2:30): https://district1toastmasters.org/wp-content/uploads/2016/04/Table-Topics-Ctst-Timers-Guide.pdf
- Pause thresholds and listener preferences: de Jong & Bosker 2013 (https://www.isca-archive.org/diss_2013/jong13_diss.pdf); Frontiers in Psychology 2022 (https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2022.778018/full)
- Syllable nuclei speech rate: de Jong & Wempe 2009 (https://link.springer.com/article/10.3758/BRM.41.2.385)
- Speaking-rate bands: Tauroza & Allison 1990
- YIN: de Cheveigné & Kawahara, JASA 2002

## Privacy

- Recordings of the last 20 reps, with their measurements, are kept in this browser's IndexedDB so a review can be opened again from **Last rep** or **History**. Older reps keep their numbers only. **Download** saves a recording to your device.
- History (last 100 reps: timings, measurements, self-ratings) lives in `localStorage`. **Clear history** deletes it and the kept recordings.
- Microsoft Clarity runs only on the production hostname. The review screen, last-rep summary and history are masked (`data-clarity-mask`), and the timeline is a canvas, which Clarity doesn't capture.

## File structure

```
impromptu/
  index.html          App shell: setup, stage, review, guides, history
  css/style.css       Visual system: paper and ink, stage field, timing lights
  js/app.js           Flow, timers, settings, review, history
  js/audio.js         Microphone, level meter, recorder, decode
  js/store.js         Kept recordings and measurements (IndexedDB)
  js/analysis.js      Voice activity, pauses, pace, pitch, volume, tempo, energy, coach rules (pure)
  js/topics.js        610 curated questions, including 90 tense questions
  assets/favicon.svg  App icon
```

No dependencies, no build step.

## Local development

Microphone access needs a secure context, so serve over localhost:

```bash
python -m http.server 8080
```

Opening `index.html` directly works for timed practice; the browser may block the microphone on `file://`.

Keep the `v` token on the stylesheet and all script URLs in `index.html` in sync, and bump it when changing app code or questions, so a cached question list or script never mixes with a newer page. A missing question list shows a recovery message instead of an empty topic screen; unavailable browser storage falls back to in-tab memory.

## Deploy

GitHub Pages publishes the repository root from `master` at https://datal3x.github.io/impromptu/. Release changes only after owner approval, an independent review, and browser verification. Deploy the HTML, versioned script references, and matching question data together; verify the live page after the Pages build completes.

## License

MIT
