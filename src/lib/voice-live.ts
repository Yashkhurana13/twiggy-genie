import { readAnswer } from '@/genie/confirm';
import { ApiError, type Turn } from './chat-client';
import { microphoneMessage, type VoiceSnapshot, type VoiceTurnResult } from './voice-loop';
import type { LiveVoiceAudio } from './voice-live-audio';
import { checkVoiceReply, remainingVoiceReply, voiceReplyOnTrack } from './voice-reply-check';
import { chatGreeting, fallbackGreeting } from './chat-greeting';

export type LiveSocket = {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<string | Blob>) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string): void;
  close(): void;
};
export type LiveStatus = { live: boolean; connecting: boolean; muted: boolean };
type Dependencies = {
  audio: LiveVoiceAudio;
  fetch: typeof fetch;
  connect(url: string): LiveSocket;
  send(input: Turn, signal: AbortSignal): Promise<VoiceTurnResult>;
  language(): string;
  bill(): string | undefined;
  timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'>;
  onChange(snapshot: VoiceSnapshot): void;
  onStatus(status: LiveStatus): void;
  onSignIn(): void;
  onFallback(): void;
};
type Utterance = { text: string; bill?: string; started: boolean; called: boolean; complete: boolean; approval: boolean; held?: Job; quiet?: ReturnType<typeof setTimeout>; deadline?: ReturnType<typeof setTimeout> };
type Job = { input: Turn; utterance?: Utterance; joined?: boolean; id?: string; name: string; cancelled: boolean; timer?: ReturnType<typeof setTimeout>; repeats?: Job[]; reply?: string; result?: VoiceTurnResult };
type Reading = { reply: string; spoken: string; held: string[]; onTrack: boolean; resumed: boolean; introduction: boolean; received: boolean; allowed: boolean; complete: boolean; result: VoiceTurnResult; job: Job; timer?: ReturnType<typeof setTimeout> };
type ServerMessage = {
  setupComplete?: object;
  serverContent?: {
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
    interrupted?: boolean;
    turnComplete?: boolean;
  };
  toolCall?: { functionCalls?: { id: string; name: string; args?: { text?: unknown } }[] };
  toolCallCancellation?: { ids?: string[] };
  goAway?: object;
};
const unsure = "I'm not sure I heard you. Tap the button to order, or say it again.";
const silence = 'I didn’t hear anything. Tap the mic to try again, or type.';
const screenReply = 'Please read the reply on screen.';

/** The Live model supplies ears and mouth; every actual turn still belongs to Genie. */
export function createLiveVoice(deps: Dependencies) {
  let snapshot: VoiceSnapshot = { state: 'idle', level: 0, heard: '', message: '' };
  let status: LiveStatus = { live: false, connecting: false, muted: false };
  let epoch = 0, active = false, ready = false, fallback = false;
  let socket: LiveSocket | undefined;
  let abort: AbortController | undefined;
  let setupTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let turnTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let running: Job | undefined, pending: Job | undefined, reading: Reading | undefined;
  let previousCall: Job | undefined;
  let utterance: Utterance = fresh();
  let greeting = fallbackGreeting;
  let greetOnSetup = true;
  let openingAudio: string[] = [];
  let openingSpeechFrames = 0;
  let micRecent: string[] = [], micLoud = 0, micQuiet = 0, micOpen = false;
  const calls = new Map<string, Job>();
  const change = (value: Partial<VoiceSnapshot>) => { snapshot = { ...snapshot, ...value }; deps.onChange(snapshot); };
  const report = (value: Partial<LiveStatus>) => { status = { ...status, ...value }; deps.onStatus(status); };
  const clearTimer = (timer: ReturnType<typeof setTimeout> | undefined) => deps.timers.clearTimeout(timer);
  function fresh(): Utterance { return { text: '', started: false, called: false, complete: false, approval: false }; }
  function startUtterance() {
    if (!utterance.started) { utterance.started = true; utterance.bill = deps.bill(); }
  }
  function resetMicGate() { micRecent = []; micLoud = micQuiet = 0; micOpen = false; }
  function clearReading() { clearTimer(reading?.timer); reading = undefined; resetMicGate(); deps.audio.clear(); deps.audio.stopWait(); }
  function release() {
    ready = false; abort?.abort();
    openingAudio = [];
    clearTimer(setupTimer); clearTimer(idleTimer); clearTimer(capTimer); clearTimer(turnTimer); clearTimer(pendingTimer); pendingTimer = undefined;
    for (const job of calls.values()) clearTimer(job.timer);
    if (pending) clearTimer(pending.timer);
    if (running) clearTimer(running.timer);
    clearTimer(utterance.quiet); clearTimer(utterance.deadline);
    const old = socket; socket = undefined;
    if (old) { old.onopen = old.onmessage = old.onerror = old.onclose = null; old.close(); }
    clearReading(); deps.audio.stop();
  }
  function end(message = '') {
    ++epoch; active = false; fallback = false; pending = undefined;
    release(); calls.clear(); utterance = fresh(); previousCall = undefined;
    report({ live: false, connecting: false, muted: false });
    change({ state: 'idle', level: 0, message });
  }
  function fallBack() { end(); deps.onFallback(); }
  function failed(error?: unknown) {
    if (!active || fallback) return;
    if (error instanceof ApiError && error.status === 401) { end(); deps.onSignIn(); return; }
    const name = error instanceof Error || error instanceof DOMException ? error.name : '';
    if (['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'DevicesNotFoundError', 'TrackStartError'].includes(name)) {
      end(microphoneMessage(error)); return;
    }
    fallback = true; pending = undefined; release();
    if (!running) fallBack();
  }
  function write(value: object): boolean {
    if (!active || !ready || !socket || fallback) return false;
    try { socket.send(JSON.stringify(value)); return true; }
    catch { failed(); return false; }
  }
  function answer(job: Job, reply: string) {
    job.reply = reply;
    let sent = false;
    for (const call of [job, ...job.repeats ?? []]) {
      if (call.cancelled) continue;
      if (call.id) sent = write({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { reply } }] } }) || sent;
      else if (reply) sent = write({ realtimeInput: { text: '[GENIE REPLY] ' + reply } }) || sent;
    }
    return sent;
  }
  function startReading(job: Job, reply: string, result: VoiceTurnResult, resumed = false, introduction = false) {
    clearReading();
    clearTimer(idleTimer);
    const recipient = [job, ...job.repeats ?? []].filter(call => !call.cancelled).at(-1) ?? job;
    const current: Reading = { reply, spoken: '', held: [], onTrack: false, resumed, introduction, received: false, allowed: true, complete: false, result, job: recipient };
    reading = current;
    current.timer = deps.timers.setTimeout(() => {
      if (reading === current && !current.received) finishReading(true);
    }, 8000);
    change({ state: 'speaking', level: 0 });
  }
  function receivedOutput(current: Reading) {
    current.received = true; clearTimer(current.timer);
    if (current.introduction) current.timer = deps.timers.setTimeout(() => {
      if (reading === current) finishReading(true);
    }, 8000);
  }
  function idleClock() {
    clearTimer(idleTimer);
    if (active && ready && snapshot.state === 'listening') idleTimer = deps.timers.setTimeout(() => {
      if (!running) end(silence);
    }, 45_000);
  }
  function listen(message = '') { change({ state: running ? 'thinking' : 'listening', level: 0, message }); idleClock(); }
  function interrupt() { clearReading(); listen(); }
  function cue(job: Job) {
    job.timer = deps.timers.setTimeout(() => {
      const text = job.utterance?.text || job.input.text || '';
      const hindi = deps.language() === 'hi-IN' || /[\u0900-\u097f]|\b(haan|nahi|chahiye|karo|bhai|yaar|hai|kar|mujhe|aap|mera|kya|theek|thik|ek|teen|thoda|bhi|aur|mein|hain|yeh|kuch|wala|wali|dijiye|achha|accha)\b/i.test(text);
      if (active && !fallback && !job.cancelled && (running === job || pending === job || utterance.held === job)) void deps.audio.wait(hindi ? 'hi-IN' : 'en-IN').catch(() => {});
    }, 500);
  }
  function enqueue(job: Job) {
    if (!active || fallback || job.cancelled) return;
    if (running || pendingTimer !== undefined) {
      if (pending) {
        if (pending.utterance && job.utterance) {
          const waiting = pending.input.text?.trim() ?? '', next = job.input.text?.trim() ?? '';
          const waitingAnswer = pending.joined ? 'other' : readAnswer(pending.utterance.text.trim() || waiting);
          const nextAnswer = readAnswer(job.utterance.text.trim() || next);
          if (nextAnswer === 'yes' || readAnswer(next) === 'yes') {
            clearTimer(job.timer); answer(job, ''); change({ message: unsure }); return;
          }
          if (waitingAnswer === 'other' && nextAnswer === 'other' && readAnswer(waiting) === 'other' && readAnswer(next) === 'other') {
            let text = waiting.replace(/[.!?।]+$/, '') + '. ' + next;
            while (text.length > 500) {
              const boundary = /[.!?।]+(?!\d)(?:\s+|$)/u.exec(text);
              text = boundary ? text.slice(boundary.index + boundary[0].length) : '';
            }
            job.input = { text, via: 'voice' }; job.joined = true;
          }
        }
        clearTimer(pending.timer); answer(pending, '');
      }
      if (job.joined && !job.input.text) { clearTimer(job.timer); answer(job, ''); pending = undefined; change({ message: unsure }); return; }
      pending = job;
    } else void run(job);
  }
  function settleApproval(value: Utterance, newPiece = false) {
    if (newPiece) { clearTimer(value.quiet); value.quiet = undefined; }
    if (!value.complete || !value.text.trim() || value.quiet !== undefined) return;
    value.quiet = deps.timers.setTimeout(() => {
      value.quiet = undefined;
      const job = value.held;
      if (!job || job.cancelled || !active) return;
      clearTimer(value.deadline); value.held = undefined;
      if (!value.called) {
        value.called = true; previousCall = job;
        job.input = { text: value.text.trim(), via: 'voice' };
      }
      enqueue(job);
    }, 600);
  }
  function holdApproval(job: Job, value: Utterance) {
    if (pending?.utterance && (readAnswer(value.text.trim()) === 'yes' || readAnswer(job.input.text ?? '') === 'yes')) {
      discardApproval(value); value.called = true; previousCall = job; enqueue(job); return;
    }
    value.approval = true; value.held = job;
    value.deadline ??= deps.timers.setTimeout(() => {
      const held = value.held;
      if (!held || !active) return;
      clearTimer(value.quiet); clearTimer(held.timer); value.held = undefined;
      if (!value.called) { value.called = true; previousCall = held; }
      answer(held, ''); deps.audio.stopWait(); listen(unsure);
    }, 2000);
    settleApproval(value);
  }
  function discardApproval(value: Utterance) {
    clearTimer(value.quiet); clearTimer(value.deadline);
    value.quiet = value.deadline = undefined;
    if (value.held) {
      clearTimer(value.held.timer); answer(value.held, ''); value.held.cancelled = true;
      value.held = undefined;
    }
  }
  async function run(job: Job) {
    const ticket = epoch;
    running = job;
    turnTimer = deps.timers.setTimeout(() => { if (active && ticket === epoch) end('You can still type your message.'); }, 60_000);
    clearTimer(idleTimer); clearReading(); change({ state: 'thinking', level: 0, message: '' });
    try {
      let input = job.input;
      const heard = job.utterance?.text.trim() ?? '';
      if (!job.joined && job.utterance && (job.utterance.approval || (deps.bill() || job.utterance.bill)
        && (readAnswer(heard) === 'yes' || readAnswer(input.text ?? '') === 'yes'))) {
        if (heard && readAnswer(heard) !== 'yes') input = { text: heard, via: 'voice' };
        else if (readAnswer(heard) !== 'yes' || readAnswer(input.text ?? '') !== 'yes' || job.utterance.bill !== deps.bill()) {
          answer(job, ''); listen(unsure); return;
        }
      }
      else if (!job.joined && job.utterance && readAnswer(heard) === 'no' && readAnswer(input.text ?? '') !== 'no') input = { text: heard, via: 'voice' };
      // Never abort a turn already sent: an order must reach Chat even after End.
      const result = await deps.send(input, new AbortController().signal);
      if (!active || ticket !== epoch || fallback) return;
      job.result = result;
      if (!result.done) { answer(job, ''); listen(result.secondConfirmation ? 'Tap the button to confirm this order.' : 'You can still type your message.'); return; }
      const response = await deps.fetch('/api/voice/reply', { method: 'POST', signal: abort?.signal });
      if (!response.ok) throw new ApiError('Voice is unavailable.', response.status);
      const value: { text?: unknown } = await response.json();
      if (!active || ticket !== epoch || fallback) return;
      const reply = typeof value.text === 'string' ? value.text.trim() : '';
      deps.audio.stopWait();
      if (answer(job, reply) && reply) {
        startReading(job, reply, result);
      } else listen();
    } catch (error) {
      if (active && ticket === epoch) failed(error);
    } finally {
      clearTimer(turnTimer); clearTimer(job.timer); deps.audio.stopWait();
      if (running === job) running = undefined;
      if (active && ticket === epoch) {
        if (fallback) fallBack();
        else if (pending) {
          // Let Chat commit the completed turn's bill before checking a queued yes.
          pendingTimer = deps.timers.setTimeout(() => {
            pendingTimer = undefined;
            if (!active || ticket !== epoch) return;
            const next = pending; pending = undefined;
            if (next) enqueue(next);
          }, 0);
        }
        else if (!reading) listen(snapshot.message);
      }
    }
  }
  function releaseFrames(current: Reading) {
    for (const data of current.held) deps.audio.play(data);
    current.held = [];
  }
  function finishReading(timedOut = false) {
    const current = reading;
    if (!current || current.complete || (!current.received && !timedOut)) return;
    clearTimer(current.timer);
    current.complete = true;
    const missing = !timedOut && current.allowed ? remainingVoiceReply(current.reply, current.spoken) : undefined;
    const full = !missing && checkVoiceReply(current.reply, current.spoken, true) === 'allow';
    const rest = !current.resumed ? missing : undefined;
    if (timedOut || !current.allowed || !full && !rest) {
      if (current.introduction) { interrupt(); return; }
      current.allowed = false; current.held = []; deps.audio.clear(); listen(screenReply);
    } else releaseFrames(current);
    void deps.audio.drained().then(() => {
      if (!active || reading !== current) return;
      if (rest && write({ realtimeInput: { text: '[GENIE REPLY] ' + rest } })) {
        startReading(current.job, rest, current.result, true, current.introduction); return;
      }
      reading = undefined;
      if (current.result.secondConfirmation) end(snapshot.message || 'Tap the button to confirm this order.');
      else if (current.result.orderPlaced) end(snapshot.message);
      else listen(snapshot.message);
    }).catch(() => failed());
  }
  function receive(message: ServerMessage) {
    if (message.setupComplete && !ready) {
      ready = true; clearTimer(setupTimer); report({ connecting: false });
      const spokeWhileConnecting = openingSpeechFrames >= 3;
      if (greetOnSetup && !deps.bill() && !spokeWhileConnecting) {
        utterance = fresh();
        const reply = deps.language() === 'hi-IN' ? greeting.hindi : greeting.english;
        if (write({ realtimeInput: { text: '[GENIE REPLY] ' + reply } })) {
          startReading({ input: { via: 'voice' }, name: 'ask_genie', cancelled: false }, reply, { done: false }, false, true);
        }
      } else listen();
      if (spokeWhileConnecting) for (const data of openingAudio) write({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } });
      openingAudio = [];
    }
    if (!ready) return;
    if (message.goAway) { failed(); return; }
    for (const id of message.toolCallCancellation?.ids ?? []) {
      const job = calls.get(id);
      if (!job) continue;
      job.cancelled = true; clearTimer(job.timer);
      if (job.utterance?.held === job) discardApproval(job.utterance);
      if (pending === job) pending = undefined;
      if (reading?.job === job) interrupt();
      deps.audio.stopWait();
    }
    const content = message.serverContent;
    if (content?.interrupted) interrupt();
    if (content?.inputTranscription?.text && !status.muted) {
      if (reading?.introduction) interrupt();
      if (!utterance.called) previousCall = undefined;
      startUtterance(); utterance.text += content.inputTranscription.text;
      if (!utterance.called && !utterance.held && (deps.bill() || utterance.bill) && readAnswer(utterance.text.trim()) === 'yes') {
        holdApproval({ name: 'ask_genie', input: { text: utterance.text.trim(), via: 'voice' }, utterance, cancelled: false }, utterance);
      }
      if (utterance.held) settleApproval(utterance, true);
      change({ heard: utterance.text }); idleClock();
    }
    for (const call of message.toolCall?.functionCalls ?? []) {
      if (calls.has(call.id)) continue;
      if (reading?.introduction && !utterance.started) {
        // The introduction is output, never a request to Genie.
        const job: Job = { id: call.id, name: call.name, input: { via: 'voice' }, cancelled: false };
        calls.set(call.id, job); answer(job, ''); continue;
      }
      startUtterance(); utterance.called = true;
      const text = typeof call.args?.text === 'string' ? call.args.text : '';
      const job: Job = { id: call.id, name: call.name, input: { text, via: 'voice' }, utterance, cancelled: false };
      calls.set(call.id, job);
      if (call.name !== 'ask_genie' || !text.trim()) { discardApproval(utterance); answer(job, ''); continue; }
      if (previousCall) {
        const original = previousCall;
        if (original.reply !== undefined) {
          if (answer(job, original.reply) && original.reply && original.result) startReading(job, original.reply, original.result);
        } else (original.repeats ??= []).push(job);
        continue;
      }
      previousCall = job;
      cue(job);
      if (utterance.approval || readAnswer(text) === 'yes' && (deps.bill() || utterance.bill)) holdApproval(job, utterance);
      else enqueue(job);
    }
    if (reading && !reading.complete) {
      if (content?.outputTranscription?.text) {
        receivedOutput(reading);
        reading.spoken += content.outputTranscription.text;
        if (reading.allowed) {
          const check = checkVoiceReply(reading.reply, reading.spoken);
          if (check === 'violation') {
            if (reading.introduction) { interrupt(); return; }
            reading.allowed = false; reading.held = []; deps.audio.clear(); listen(screenReply);
          }
          else {
            reading.onTrack = voiceReplyOnTrack(reading.reply, reading.spoken);
            if (reading.onTrack) releaseFrames(reading);
          }
        }
      }
      if (reading.allowed) for (const part of content?.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) {
          receivedOutput(reading);
          if (reading.onTrack) deps.audio.play(part.inlineData.data);
          else reading.held.push(part.inlineData.data);
        }
      }
    }
    if (content?.turnComplete) {
      const finished = utterance; finished.complete = true;
      if (finished.held) settleApproval(finished);
      else if (!finished.called && finished.text.trim()) {
        finished.called = true;
        const job: Job = { name: 'ask_genie', input: { text: finished.text.trim(), via: 'voice' }, utterance: finished, cancelled: false };
        previousCall = job; cue(job);
        if (finished.approval) holdApproval(job, finished);
        else enqueue(job);
      } else finishReading();
    }
  }
  return {
    end,
    start() {
      if (active || running) return;
      const ticket = ++epoch;
      active = true; fallback = false; utterance = fresh(); calls.clear(); previousCall = undefined;
      greeting = fallbackGreeting;
      greetOnSetup = !deps.bill();
      openingSpeechFrames = 0;
      abort = new AbortController();
      report({ live: true, connecting: true, muted: false });
      change({ state: 'listening', level: 0, heard: '', message: '' });
      setupTimer = deps.timers.setTimeout(() => failed(), 6000);
      capTimer = deps.timers.setTimeout(() => end(), 540_000);
      void (async () => {
        try {
          await deps.audio.start({
            onAudio(data, level) {
              if (!active || ticket !== epoch || status.muted) return;
              if (level > .15 && utterance.held) settleApproval(utterance, true);
              change({ level });
              let frames = [data];
              if (ready && reading) {
                micRecent.push(data);
                if (micRecent.length > 3) micRecent.shift();
                micLoud = level > .12 ? micLoud + 1 : 0;
                if (!micOpen && micLoud >= 2) { micOpen = true; micQuiet = 0; frames = [...micRecent]; }
                if (!micOpen) {
                  // Keep the live input clock running without feeding speaker echo
                  // into the service's interruption detector or starting an utterance.
                  const silent = btoa('\0'.repeat(atob(data).length));
                  write({ realtimeInput: { audio: { data: silent, mimeType: 'audio/pcm;rate=16000' } } });
                  return;
                }
                micQuiet = level > .12 ? 0 : micQuiet + 1;
                if (micQuiet >= 10) { micOpen = false; micLoud = 0; }
              } else resetMicGate();
              if (!reading || level > .12) {
                if (level > .04 && utterance.called && utterance.complete && !utterance.held) utterance = fresh();
                if (level > .02) startUtterance();
              }
              if (!ready) {
                if (level > .1) openingSpeechFrames++;
                openingAudio.push(data);
                // The microphone worklet emits 100 ms frames; retain at most six seconds.
                if (openingAudio.length > 60) openingAudio.shift();
              }
              else for (const frame of frames) write({ realtimeInput: { audio: { data: frame, mimeType: 'audio/pcm;rate=16000' } } });
            }, onError: () => { if (ticket === epoch) failed(); },
          });
          if (!active || ticket !== epoch) return;
          // Independent of the token: a slow memory read must never delay setup.
          void deps.fetch('/api/chat', { signal: abort?.signal }).then(async response => {
            if (!response.ok) return;
            const value: { greeting?: unknown } = await response.json();
            if (active && ticket === epoch && !ready) greeting = chatGreeting(value.greeting);
          }).catch(() => {});
          const response = await deps.fetch(`/api/voice/live?language=${encodeURIComponent(deps.language())}`, { method: 'POST', signal: abort?.signal });
          if (!response.ok) throw new ApiError('Voice is unavailable.', response.status);
          const value: { token: string; model: string; url: string } = await response.json();
          if (!active || ticket !== epoch) return;
          const connection = deps.connect(value.url + '?access_token=' + encodeURIComponent(value.token));
          socket = connection;
          connection.onopen = () => {
            if (!active || ticket !== epoch) return;
            try { connection.send(JSON.stringify({ setup: { model: value.model } })); } catch { failed(); }
          };
          let messages = Promise.resolve();
          connection.onmessage = event => {
            messages = messages.then(async () => {
              const data = typeof event.data === 'string' ? event.data : await event.data.text();
              if (active && ticket === epoch && !fallback) receive(JSON.parse(data));
            }).catch(() => { if (ticket === epoch) failed(); });
          };
          connection.onerror = connection.onclose = () => { if (ticket === epoch) failed(); };
        } catch (error) { if (active && ticket === epoch) failed(error); }
      })();
    },
    tap() {
      if (!active || !ready) return;
      if (snapshot.state === 'speaking') interrupt();
      else if (snapshot.state === 'listening') {
        report({ muted: !status.muted }); deps.audio.mute(status.muted); change({ level: 0 });
      }
    },
    turn(input: Turn) {
      if (!active || !ready || fallback) return;
      discardApproval(utterance);
      utterance = fresh(); previousCall = undefined; clearReading();
      const job: Job = { input, name: 'ask_genie', cancelled: false };
      cue(job); enqueue(job);
    },
  };
}
