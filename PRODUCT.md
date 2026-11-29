# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Professionals preparing for job interviews and work meetings who need to answer an unexpected question out loud, on the spot, with structure. They practice alone, at a laptop or phone, usually shortly before an interview or a meeting where they will be put on the spot.

## Product Purpose

Impromptu turns a random question into a timed rep: read the question, prepare with a speech framework, answer out loud against the clock, then review how the answer sounded. Success is more reps, answers that land inside the time, and delivery that improves from one session to the next.

## Positioning

Free, no signup, opens straight into practice. Feedback on delivery is computed on the user's own device from their microphone with deterministic signal analysis; no AI model, no server, no account.

## Operating Context

- Flow: question reveal → preparation with a framework (Story Arc, PREP, STAR) → spoken answer with a countdown → review.
- Toastmasters Table Topics is the inspiration; interview answers are the main use.
- Practice is solo; the device is a laptop or phone in a quiet room.

## Capabilities and Constraints

- Static site: vanilla HTML/CSS/JS, no build step, no runtime dependencies. Published by GitHub Pages from `master` at https://datal3x.github.io/impromptu/.
- 610 curated questions in `js/topics.js` (General, Philosophical, Funny, Hypothetical, Personal, Opinion, Professional, Creative, plus Past/Present/Future tense sets), with difficulty levels.
- Preparation and speech have default lengths that the user can change.
- Settings, question history, and session history live in `localStorage`; the app must keep working when storage is unavailable.
- No AI or cloud speech processing for feedback. Microphone audio stays in the browser.
- Microphone access needs HTTPS and a user permission; practice must still work without a microphone.

## Brand Commitments

- Name: Impromptu.
- Part of the DATAL3x family of free tools; keep the DATAL3x brand link (always written `DATAL3x`).
- Microsoft Clarity analytics stays, limited to the production hostname.

## Evidence on Hand

- Question bank: `js/topics.js` (610 questions).
- Framework guide and tips copy in `index.html`.
- No testimonials, user counts, or outcome data exist; do not invent them.

## Product Principles

1. Practice first: one click from landing to a question.
2. Feedback must be honest about what a browser can measure; label estimates as estimates.
3. Private by default: recordings and metrics never leave the device.
4. Coach, don't grade: every metric comes with one concrete thing to try next time.

## Accessibility & Inclusion

Timers and states must not rely on color alone; respect reduced motion; full keyboard operation.
