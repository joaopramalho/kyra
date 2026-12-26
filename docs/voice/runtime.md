# Understand the voice runtime

LobbyStack answers calls with OpenAI's GPT-Live model (`gpt-live-1`). OpenAI hosts the audio: phone calls reach it over SIP and browser calls over WebRTC. The admin app starts each call and the worker runs it. This page explains how a call flows, what each runtime does, and how to configure the phone path.

## How a GPT-Live call works

GPT-Live talks with the caller and hands anything that needs business data to LobbyStack. OpenAI calls this client delegation. The worker holds a sideband WebSocket to each session, receives the delegated request, and answers it with the agent core.

The agent core (`packages/agent-core`) is an AI SDK `ToolLoopAgent`. Its tools cover:

- business hours, services, and answers from the business's knowledge
- finding openings and booking, or taking a booking request, depending on the business's booking mode
- looking up, cancelling, and rescheduling a caller's appointment after verifying the caller
- taking a message for the team
- transferring the call (phone only) and ending it

The agent runs on the text model set by the `AI_CHAT_*` variables. On OpenAI it uses `gpt-6-luna` with high reasoning through the Responses API. In local tests it answers a delegated request in 3 to 4 seconds.

## Follow a phone call

A Twilio Elastic SIP trunk sends calls for its numbers to your OpenAI project's SIP address. The call then goes through these steps:

1. OpenAI sends a `live.transport.incoming` webhook to `/api/webhooks/openai/live` on the admin app.
2. The admin reads the dialled number from the SIP `Diversion` header, then falls back to `To`, and finds the business.
3. The admin records the call and checks the plan's minutes. It rejects the call with SIP 486 (busy) when the plan is out of minutes, and 603 when the caller is blocked.
4. The admin accepts the call with the business's instructions, then asks the worker to attach.
5. The worker opens the sideband, speaks the greeting, and handles the call until it ends.

## Follow a browser call

Dashboard test calls, the website widget, prospect demos, and the landing site demo all start at `/api/voice/live/session`. The browser sends its WebRTC offer, and the admin:

1. checks who is calling: an operator from the dashboard, a widget session token from its allowed site, a prospect demo token, or the landing site's public demo business
2. applies rate limits, checks the plan's minutes, and loads the business snapshot
3. creates the GPT-Live session, records the call, and asks the worker to attach
4. returns OpenAI's answer so the browser connects its audio

The worker replies to step 3 as soon as its sideband is open. The browser has no audio until step 4, so waiting for the greeting there, as a phone call does, would fail every browser call. The worker sends the greeting right away and sends it again, up to three times, until OpenAI accepts it or someone speaks.

The browser can only close the session. It can't change instructions or answer delegations. Prospect demos don't count against minutes, and their agent can only answer questions and take messages.

## What the worker does during a call

Once attached, the worker owns the call until OpenAI closes the session. It:

- speaks the business greeting as soon as the session starts
- saves each caller and receptionist turn to the transcript
- transfers phone calls with a SIP REFER to the destination number, then [checks whether anyone answered](#know-whether-a-transfer-was-answered)
- ends the call after 75 seconds of silence, or at the duration limit: 30 minutes for phone calls, and the plan's remaining minutes for browser calls
- records the final call state, billed seconds, and estimated cost
- queues the `call.saveRecording` job, which copies OpenAI's stored recording into LobbyStack storage, where it follows the plan's retention. The job is queued with the call's final record, so a restart can't lose it, and it tries for about two hours
- reports the call to the dashboard's live-call count

If the worker can't attach, the admin hangs up the session and records the call as `setup_failed`, so nothing talks or bills without the worker.

## Interruptions and background noise

OpenAI handles turn-taking. GPT-Live listens while it speaks, stops when the caller talks over it, and decides when the caller has finished. The session has no turn-detection or noise-reduction settings to tune. You can only shape this behavior through the live instructions in `packages/agent-core/src/instructions.ts`.

In the browser, the microphone runs with echo cancellation, noise suppression, and automatic gain control turned on. Phone audio arrives at OpenAI as the carrier sends it.

## Verify caller hangup

The worker detects explicit hangup requests from caller input transcript deltas, aggregates fragments briefly, and stops accepting delegations once closing begins. It sends the farewell and then calls the Live SIP hangup endpoint. Output audio deltas do not include a documented completion event, so the final-audio drain uses a bounded quiet/max-duration heuristic; it cannot prove what the caller physically heard.

For a real inbound SIP smoke test, use an authorized test number and caller, say “I called by mistake. Can you please hang up?”, and verify the caller hears one farewell and the call disconnects. Correlate `live.hangup_intent.detected`, `live.provider_hangup.requested`, `live.provider_hangup.accepted`, `live.hangup_succeeded`, and `live.closed` by `callId` and `sessionId`. Confirm `live.closed.closeReason`, `providerHangupOutcome`, `sessionConfirmedClosed`, and `providerCallDisconnected`; an accepted HTTP request or a Sideband close alone does not confirm SIP disconnection. If the provider request fails or times out, `session.close` is attempted only as recovery and is not reported as proof of a phone hangup. Do not use a production caller or number for this smoke test without the business’s required consent and recording disclosures.

## Configure the runtime

The admin and worker read these variables:

| Variable | Service | Purpose |
| --- | --- | --- |
| `LIVE_PROTOTYPE_ENABLED` | admin, worker | Set to `true` to accept GPT-Live calls. Browser calls fail without it. |
| `OPENAI_API_KEY` | admin, worker | Creates, accepts, and ends sessions, and downloads recordings. |
| `OPENAI_WEBHOOK_SECRET` | admin | Verifies OpenAI's incoming-call webhook. Phone path only. |
| `INTERNAL_SERVICE_TOKEN` | admin, worker | Authenticates the admin's attach request to the worker. |
| `WORKER_INTERNAL_URL` | admin | Private URL of the worker's HTTP port, for example `http://worker:3002`. |
| `TWILIO_SIP_TRUNK_SID` | worker | Adds new phone numbers to the SIP trunk. The worker refuses to provision a number without it. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | operator scripts | Authenticated Twilio API access for the explicit, dry-run-by-default number migration script. Never expose these to the browser. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | worker | How long a deploy waits for calls in progress. Set it to `1830`. See [Deploy without cutting off callers](#deploy-without-cutting-off-callers). |
| `WEB_CALL_MAX_DURATION_MS` | admin | Optional cap on browser call length. |
| `WEB_CALL_PUBLIC_BUSINESS_SLUG`, `WEB_CALL_ALLOWED_ORIGINS` | admin | The business the landing demo calls, and the sites allowed to start it. |
| `AI_CHAT_MODEL`, `AI_CHAT_REASONING_EFFORT` | admin, worker | The agent's model and, on OpenAI, its reasoning effort. Leave both blank for `gpt-6-luna` on `high`. |
| `AI_SUMMARY_MODEL`, `AI_SUMMARY_REASONING_EFFORT` | worker | The model and reasoning effort for the one-line summary written after each call. Leave both blank to use the agent's model on `low`. |

The worker listens on its health port for `/internal/live/attach`. Keep that port on the private network.

Phone sessions use the existing 30-minute hard maximum and 75-second silence timeout in the worker. Each inbound phone call reserves/settles usage through the existing per-business voice billing path, persists transcript and provider usage, and queues the Twilio price reconciliation separately. Do not change those controls to bypass billing. Session closure, caller hangup, worker disconnect, duplicate webhook delivery, transfer, and retry recovery remain handled by the existing live-call controller/worker.

In LMC pilot mode, inbound phone calls additionally require the tenant's `businesses.lmc_voice_enabled` flag and the assigned phone number's existing `phone_numbers.voice_enabled` flag. The LMC flag defaults to `false` and is changed only by an authenticated platform administrator in the client's managed-onboarding screen. This is separate from the missed-call callback preference (`voiceCallbackEnabled`), which governs outbound callbacks and does not enable inbound calls.

### Deploy without cutting off callers

When a deploy replaces the worker, the old one stops taking calls and waits for the calls it holds. Railway kills it after `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, so the worker stops waiting 15 seconds earlier to save what's left. A phone call can run 30 minutes, so a value that never cuts one off is 1,800 + 15 = 1,815 seconds. Use `1830` for some margin. The old worker exits as soon as its last call ends, so most deploys don't take that long.

If the variable is unset, or 15 or less, a deploy hangs up on every caller at once. The worker logs `live.drain.too_short` at startup in production when the value doesn't cover a full call. A phone call that is cut off is recorded as `connection_lost`, and the team gets a callback request and an alert.

## Set up the phone path

The phone path needs an OpenAI project with SIP enabled and a Twilio account. To connect them:

1. In the OpenAI dashboard, add a webhook for `live.transport.incoming` that points to `https://your_app_domain/api/webhooks/openai/live`, and set its secret as `OPENAI_WEBHOOK_SECRET` on the admin.
2. In Twilio, create an Elastic SIP trunk with the origination URI `sip:your_openai_project_id@sip.api.openai.com;transport=tls`, and set its transfer mode to allow transfers to any number.
3. Set `TWILIO_SIP_TRUNK_SID` on the worker. New numbers join the trunk when you provision them, and provisioning fails without it.
4. Move each existing number onto the trunk with `scripts/operations/move-number-to-gpt-live.ts`.

The script only prints what it would change until you pass `--apply`:

```sh
pnpm exec tsx scripts/operations/move-number-to-gpt-live.ts \
  --business-id your_business_id --number +15815550123 --apply
```

A number off the trunk has nothing to answer its calls, so keep every number on it.

For the first real LMC test, select only the demo tenant in the Super Admin client screen and enable **Inbound AI voice** after confirming it has an active phone number. Apply the migration, configure the OpenAI webhook and Twilio trunk, and move that already-owned number with the script's dry run first. Review the proposed change, then explicitly run with `--apply`; do not purchase a number or change production credentials as part of this release. Configure the receptionist behavior and transfer destination under Agent settings. Call that number from a test phone, confirm the business's required recording/AI disclosure and consent procedure before collecting any recording, then verify the resulting call, transcript, summary, and any booking/transfer in the tenant's Calls page. Disable the tenant voice flag to stop inbound acceptance.

## Live SIP turn control and human handoff

The production worker and admin were both running `ed869cd7873581fc37f7000e783f7a8cb697f42e` on `lmc/v1` during this investigation. The worker deployment `79d79eab-b017-4307-94a8-53099392eadf` recorded two voice sessions on November 30, 2026 UTC that became ready and closed with zero delegations (21:04:52–21:05:22 and 21:16:53–21:17:54). Two other sessions authorized one caller turn and invoked `transferCall` before closing (21:05:32–21:06:38 and 21:13:18–21:14:00). Each session logged one application greeting send. The founder reported an answered transfer and supplied a separate transcript showing three refusals without backend delegation. Earlier `transferred` labels were set by REFER HTTP acceptance. Treat them as legacy submission records unless a destination leg or a human listener confirms connection. The available logs contain setup, delegation and close evidence. No correlated recording or per-turn provider trace was available to independently distinguish audible model continuation, transcript attribution errors, acoustic/media echo or false speech detection in those calls. [Railway worker deployment](https://railway.com/project/01885b31-1852-451c-b357-ff2ec81f5c21/service/624c1ae3-77d1-4675-a1ae-f3470604ee24?environmentId=62f2c213-71b1-4e55-bfaf-f32196417ed3)

- The worker sends one initial greeting per attached session. It deduplicates caller transcript events, rejects stale and recognizable echoed input, and consumes a turn before starting backend work. It tracks the selected caller turn through a delegation and suppresses its commentary after a newer turn. A later utterance can abort pending text inference. Database work already committed remains committed.
- The controller recognizes direct English and Brazilian Portuguese handoff requests from the caller input transcript. It uses a short quiet window for completed phrases and a longer one for unpunctuated fragments. The backend evaluates the call's published tenant snapshot, its configured number, policy and current business hours/closures. It validates E.164, checks outbound voice and reserves usage. It claims one attempt per active tenant-owned phone session. The model's existing urgent escalation tool shares these worker checks and carries urgency evidence only.
- Silence defaults to 75 seconds and the phone session retains its 30-minute cap. Assistant output without fresh caller evidence or worker commentary does not refresh the silence countdown. The controller emits one polite closing message and requests hangup after the bounded farewell drain. It records suspected repeated greeting or continuation and sends at most one silent correction. This detection uses media offsets and a grace period for delayed transcript events.
- Live input transcript deltas lack a turn-complete event, and the installed SDK's SIP accept config exposes no explicit turn control or output cancellation. The documented standby/VAD setting is for WebRTC session creation. Live `response.create` controls delegated Responses work. `session.input_audio.mute` mutes model input, which can suppress a real interruption. The SIP sideband observes copies and cannot block audio on the primary SIP path. The detector is a transcript heuristic. Background conversation transcribed as caller speech or an echo that differs from the observed output can evade it. Simulated tests establish worker decisions and bounded behavior, while real calls must establish the caller experience. [Live server-side controls](https://developers.openai.com/api/docs/guides/voice-server-controls?voice-api=live) · [Managing Live sessions](https://developers.openai.com/api/docs/guides/live-conversations)
- The one-attempt claim is durable across concurrent workers. A clear API rejection permits a message offer while the original session is active. HTTP success records `submitted`; closing without destination evidence records `outcome_unknown`. An SDK/request timeout records `timed_out`, and ambiguous network/server errors remain unconfirmed. The controller never retries an ambiguous submission. A worker crash between the durable claim and submission can strand a request, so operators should correlate provider evidence before taking further action. Normal inbound duration settlement, recording, summary and SIP price reconciliation continue.
- Twilio handles the referred destination and reports SIP NOTIFY to its peer. OpenAI does not document delivery of correlated REFER progress to this Live sideband. The SDK's `transport.ringing`, `transport.answered` and `transport.failed` describe an OpenAI-originated outbound session and carry no REFER child-leg identifier. A close reason or matching by phone number and approximate time cannot establish connection, busy, unanswered, or a verified fallback path. Twilio's console exposes the child call on the original call record. Use that linkage to check outcome manually. [OpenAI SIP](https://developers.openai.com/api/docs/guides/voice-sip?api=live) · [Twilio SIP REFER](https://www.twilio.com/docs/sip-trunking/call-transfer)

### Know whether a transfer was answered

OpenAI doesn't report what happened to a transfer, so the worker asks Twilio. Twilio records the transfer as a child of the caller's trunk call. `findTransferLeg` reads the child whose destination matches the business's transfer number.

- While the caller is still connected, `liveTransfer.ts` looks every 3 seconds. If the line is busy, unanswered or unreachable, it saves an urgent callback request, alerts the team, and the receptionist resumes the conversation. It also gives up when no transfer appears within 45 seconds, or when the number is still ringing after 65 seconds.
- After the call ends, the `call.checkTransfer` job settles the outcome. It is queued before the REFER is sent, so a worker restart can't lose it. An answered call that ends in under 15 seconds counts as unanswered, because it probably reached voicemail. A longer voicemail message still counts as answered.
- When Twilio has no answer after 10 minutes, or `TWILIO_SIP_TRUNK_SID` is missing, the transfer is `unconfirmed` and the team is asked to check.

`calls.transfer_state` ends as `completed`, `unanswered` or `unconfirmed`. Automated tests use simulated provider responses. Confirm with an authorized real call that Twilio lists the child call, and that the original call stays connected when nobody answers.

### When to revisit the media path

The existing direct SIP path preserves native full-duplex audio, low latency and operational simplicity. If authorized tests still reproduce unsolicited speech, evaluate a media bridge with application-owned playback gating. A bridge can discard stale or unauthorized audio and preserve interruptions if it manages playback queues and barge-in. It adds buffering latency, SIP or Media Streams infrastructure, transcoding risk, transport cost and new monitoring requirements. A voice provider mode with explicit response grants may also improve predictability, but requires a separate comparison of voice quality, latency and pricing. If test calls show that missed or busy transfers don't return callers to the receptionist, use a supervised bridge that holds the original leg and observes the destination answer/failure. That adds a second managed leg and its associated charges. Targeted call tests and measured business impact should justify either change.

### Release and post-deployment checks

1. Following review and deployment authorization, release admin and worker from the same revision. There is no schema or provider configuration change. Avoid replacing the worker during test calls. Confirm both Railway deployment SHAs and health. Record the previous successful deployments for rollback.
2. Use only authorized test callers, numbers, destinations and tenants. Check Twilio trunk **Call Transfer (SIP REFER)**, **Enable PSTN Transfer**, **Caller ID for Transfer Target**, geographic permissions and allowed PSTN destinations. A valid US or Brazilian E.164 number still requires the corresponding permissions. Preserve the existing recording and consent procedure.
3. On at least three independent calls, hear exactly one greeting and remain silent. Repeat with background noise, speakerphone echo and silence after a genuine question. Verify one closing prompt, a bounded disconnect, stable transcripts and zero business actions. Correlate `live.commentary.sent`, `live.caller_input.rejected`, `live.assistant.unexpected_continuation` and `live.closed`. Use the recording's input and output channels, a caller who can confirm audible playback, and timeline offsets when diagnosing anomalies.
4. Ask about HVAC services, interrupt naturally with a clarification and book an appointment on the test tenant. Confirm the appointment, call recording, transcript, summary and usage. Exercise each enabled booking mode, plus reschedule and cancel with the usual verification.
5. Repeat the handoff from independent calls with several direct English and Portuguese phrasings. Match `live.transfer.intent_detected`, `live.transfer.policy_evaluated`, reservation and REFER response by call and session ID. Confirm the child leg rings in the Twilio console, answer it and verify two-way audio. Check the app labels the outcome unconfirmed when the only app evidence is REFER acceptance. On test destinations that are busy or unanswered, check the child-leg outcome separately and record what happened to the original caller.
6. Using a test tenant whose transfer is disabled or restricted by hours, ask for a person. Confirm that policy is evaluated before the receptionist explains unavailability and offers to take a message. Accept the offer and verify an actual saved message. Repeat with a negated request and an airport-transfer question. Neither should initiate a handoff.
7. If regression requires rollback, use the prior successful worker and admin revisions together, or revert the PR and redeploy after authorization. No database downgrade is needed. Retain and inspect any `submitted`, `timed_out` or `outcome_unknown` records against Twilio child legs. These statuses are evidence of prior attempts, so do not replay them after rollback.

## Test calls (evaluator)

`/internal/evaluations` lets a platform administrator put a client's receptionist through calls with a recorded customer. The scenarios and every line the customer can say are in `packages/shared/src/agentEvaluation.ts`.

- The admin saves a run and queues `agentEvaluation.advance`. The worker runs one call at a time, checks back every 5 seconds, grades the finished call, and queues its next step. It claims a call before it starts and never repeats one.
- The customer's voice was made once with ElevenLabs (voice "Mark - Natural Conversations", `eleven_multilingual_v2`) and is stored in `apps/worker/evaluation-audio` as 8 kHz mono μ-law, one file for each line. Nothing is synthesised during a run. When you change a line's text, record it again: `ffmpeg -i line.mp3 -ar 8000 -ac 1 -f mulaw <id>.ulaw`.
- `RecordedCaller` opens a GPT-Live WebSocket session and plays the lines in real time. A small text model picks the next line from the scenario's list. The receptionist attaches the way it does for a browser call, with the same instructions, tools, and hangup.
- There is no phone line, so these calls don't test Twilio, SIP, caller ID, or transfers. Check those with a real phone call.
- Our own records decide what they can prove: that the receptionist answered, booked once, saved the address, and ended the call. A text model grades the rest. A failed record check always fails the call.
- The calls cost OpenAI time. They don't use the client's minutes and stay out of the lead counts. They do send the usual booking and alert emails, and leave any message taken in the client's inbox. Bookings are cancelled after grading.
- A run lives in one worker process. If the worker restarts, the call in progress ends as "interrupted" and the run goes on.

The recorded caller has a fictional caller ID, as a phone caller would. The worker logs `evaluation.call_graded` with the verdict and the failed checks, never what was said.

## Bookings the voice model only claims

GPT-Live can say "you're booked" without delegating, so nothing is saved. After times were looked up, `LiveCallController` checks such a claim against the action ledger. With nothing saved, it logs `live.booking_claim.unsaved` and has the text agent book the visit or ask for what is missing. If the call ends first, the team gets an urgent callback request (`live.booking_claim.left_unsaved`). The phrases are in `packages/agent-core/src/live/bookingClaim.ts`.
