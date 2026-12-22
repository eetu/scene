// @ts-nocheck
/*
 * Vendored from chiptune3@0.8.7 (DrSnuggles), MIT — libopenmpt parts BSD.
 * https://github.com/DrSnuggles/chiptune
 *
 * Heavily reworked for OFF-THREAD decoding: upstream parses + renders the
 * module inside the AudioWorklet (audio thread), so constructing a module on a
 * song change blocks the render and causes audible jitter. Here libopenmpt
 * lives in a regular module Worker (`decoder.worker.js`) that renders PCM ahead
 * of time and ships chunks straight to the worklet over a MessagePort; the
 * worklet (`chiptune3.worklet.js`) only drains the queue. This wrapper keeps
 * the same public API (load/play/stop/pause/.../onMetadata/onProgress/…), wires
 * the Worker↔worklet channel, and relays events:
 *   - onMetadata / onParsed / load errors  ← from the Worker
 *   - onProgress (pos/vu) / onEnded         ← from the worklet (synced to audio)
 * A generation counter (bumped on load/seek) lets the worklet drop stale chunks.
 */

const defaultCfg = {
	repeatCount: -1, // -1 = play endless, 0 = play once, do not repeat
	stereoSeparation: 100, // percents
	interpolationFilter: 0,
	context: false,
	// Base-aware so the worklet/worker resolve under a non-root deploy (the
	// GitHub Pages build serves the app + its /vendor assets under /scene/).
	// import.meta.env.BASE_URL is '/' for the backend build, '/scene/' on Pages.
	workletUrl: (import.meta.env.BASE_URL || '/') + 'vendor/chiptune3/chiptune3.worklet.js',
	workerUrl: (import.meta.env.BASE_URL || '/') + 'vendor/chiptune3/decoder.worker.js'
};

/** Smallest response `load()` will hand to a decoder. See the note there. */
const MIN_TUNE_BYTES = 128;

export class ChiptuneJsPlayer {
	constructor(cfg) {
		this.config = { ...defaultCfg, ...cfg };

		if (this.config.context) {
			if (!this.config.context.destination) throw 'ChiptuneJsPlayer: This is not an audio context';
			this.context = this.config.context;
			this.destination = false;
		} else {
			// latencyHint 'playback', not the default 'interactive'. The default asks for the
			// smallest output buffer the browser will give, which is also the least tolerant of
			// the audio thread being serviced late — measured here at up to 10% behind the wall
			// clock while the window was hidden under load, heard as a pitch/tempo wobble. A
			// larger buffer absorbs that jitter. This is a DIFFERENT buffer from the decoder's
			// jitter buffer (decoder.worker.js TARGET): that one keeps the worklet fed, this one
			// gives the audio thread slack against the OS.
			//
			// The cost is output latency, which the jam sampler shares (jam.ts plays on this
			// context) — so pressing a key takes longer to sound. The browser picks the actual
			// size, so it is logged rather than assumed.
			this.context = new AudioContext({ latencyHint: 'playback' });
			this.destination = this.context.destination;
		}
		const workletUrl = this.config.workletUrl;
		const workerUrl = this.config.workerUrl;
		// A second decoder (SID, via sid.worker.ts) supplies its own Worker
		// instead of a URL: it's bundled TypeScript with an npm dependency, not a
		// vendored static asset, so only Vite can construct it. The audio graph,
		// the worklet and the whole PCM/credit protocol are shared either way —
		// the worklet is format-agnostic, it just drains tagged chunks.
		const workerFactory = this.config.workerFactory;
		delete this.config.context;
		delete this.config.workletUrl;
		delete this.config.workerUrl;
		delete this.config.workerFactory;

		this.gain = this.context.createGain();
		this.gain.gain.value = 1;
		// All audible output flows gain → monoNode → sinks. monoNode stays 2ch for
		// its whole life — its channel count is NEVER mutated, because doing so on a
		// node feeding a live MediaStream/<audio> (the background-playback route)
		// mutes the element until a reload. Mono (accessibility: one-earphone /
		// hearing-impaired listening) is instead a dedicated 1ch downmix node fed
		// into monoNode, toggled by (re)connecting the signal — connect/disconnect
		// is reliable at runtime and never changes any sink's channel count.
		this.monoNode = this.context.createGain();
		this.monoDownmix = this.context.createGain();
		this.monoDownmix.channelCount = 1;
		this.monoDownmix.channelCountMode = 'explicit'; // collapse L+R → 1ch
		this.monoDownmix.connect(this.monoNode); // …then monoNode upmixes 1→2ch

		this.handlers = [];
		this.gen = 0;
		this.loadSeq = 0; // identifies the newest load(); stop() retires it
		this.currentTime = 0;
		this.workerReady = false;
		this.nodeReady = false;
		this.initFired = false;

		// Custom-build capability (sample extraction). Reported by the worker's
		// `ready` message; false on the stock build so UI degrades cleanly.
		this.capabilities = { canReadSamples: false, canMuteChannels: false, canReadCells: false };
		// Pending request/response tables for async sample reads.
		this.sampleReqId = 0;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		this.pendingSample = new Map();
		this.rawReqId = 0;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		this.pendingRaw = new Map();
		this.decodeReqId = 0;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		this.pendingDecode = new Map();
		// Resolves once the decoder Worker's WASM is up (independent of the audio
		// worklet, which the browser may not init until a user gesture). Lets the
		// app decode a module for display before audio can start.
		this.workerReadyPromise = new Promise((res) => (this._resolveWorkerReady = res));

		// Decoder Worker (module worker → can `import` the libopenmpt glue).
		this.worker = workerFactory ? workerFactory() : new Worker(workerUrl, { type: 'module' });
		this.worker.onmessage = (e) => this.handleWorkerMessage_(e.data);
		this.worker.onerror = () => this.fireEvent('onError', { type: 'Worker' });

		this.context.audioWorklet
			.addModule(workletUrl)
			.then(() => {
				this.processNode = new AudioWorkletNode(this.context, 'libopenmpt-processor', {
					numberOfInputs: 0,
					numberOfOutputs: 1,
					outputChannelCount: [2]
				});
				this.processNode.port.onmessage = (e) => this.handleNodeMessage_(e.data);

				// Direct Worker→worklet PCM pipe (no main-thread relay).
				const mc = new MessageChannel();
				this.processNode.port.postMessage({ cmd: 'pcmport', port: mc.port1 }, [mc.port1]);
				this.worker.postMessage(
					{ cmd: 'pcmport', port: mc.port2, sampleRate: this.context.sampleRate, config: this.config },
					[mc.port2]
				);

				this.processNode.connect(this.gain);
				this.gain.connect(this.monoNode);
				if (this.destination) this.monoNode.connect(this.destination);

				this.nodeReady = true;
				this.maybeInit_();
			})
			.catch((e) => {
				// Worklet module load/compile failure (bad deploy, CSP block,
				// unsupported browser). Surface it like the worker path
				// (`worker.onerror`) so awaiters of init don't hang forever —
				// otherwise `nodeReady` never flips and `onInitialized` never fires.
				console.error(e);
				this.fireEvent('onError', { type: 'Worklet' });
			});
	}

	maybeInit_() {
		if (this.workerReady && this.nodeReady && !this.initFired) {
			this.initFired = true;
			this.fireEvent('onInitialized');
		}
	}

	handleWorkerMessage_(d) {
		switch (d.cmd) {
			case 'renderload':
				this.fireEvent('onRenderLoad', d);
				break;
			case 'rows':
				// SID trace rows, straight from the decoder (ahead of playback).
				// A batch from before a seek or a track change describes a
				// timeline that no longer exists — dropped here, where `gen`
				// already lives, so consumers never see one.
				if (d.gen !== this.gen) break;
				this.fireEvent('onTraceRows', d);
				break;
			case 'ready':
				this.workerReady = true;
				if (d.caps) this.capabilities = d.caps;
				this._resolveWorkerReady?.();
				this.maybeInit_();
				break;
			case 'decoded': {
				const r = this.pendingDecode.get(d.id);
				if (r) {
					this.pendingDecode.delete(d.id);
					r(d.meta ?? null);
				}
				break;
			}
			case 'sample': {
				const r = this.pendingSample.get(d.id);
				if (r) {
					this.pendingSample.delete(d.id);
					r(d.info ? { info: d.info, pcm: d.pcm } : null);
				}
				break;
			}
			case 'sampleRaw': {
				const r = this.pendingRaw.get(d.id);
				if (r) {
					this.pendingRaw.delete(d.id);
					r(d.info ? { info: d.info, raw: d.raw } : null);
				}
				break;
			}
			case 'meta':
				this.meta = d.meta;
				this.duration = d.meta.dur;
				this.fireEvent('onMetadata', this.meta);
				break;
			case 'parsed':
				this.fireEvent('onParsed', { id: d.id, meta: d.meta });
				break;
			case 'err':
				this.fireEvent('onError', { type: d.val });
				break;
			default:
				break;
		}
	}

	handleNodeMessage_(d) {
		switch (d.cmd) {
			case 'pos':
				this.currentTime = d.pos;
				this.order = d.order;
				this.pattern = d.pattern;
				this.row = d.row;
				this.fireEvent('onProgress', d);
				break;
			case 'end':
				this.fireEvent('onEnded');
				break;
			case 'err':
				this.fireEvent('onError', { type: d.val });
				break;
			case 'underrun':
				this.fireEvent('onUnderrun', d);
				break;
			case 'loadgap':
				this.fireEvent('onLoadGap', d);
				break;
			case 'ratedrift':
				this.fireEvent('onRateDrift', d);
				break;
			default:
				break;
		}
	}

	fireEvent(eventName, response) {
		for (const h of this.handlers) if (h.eventName === eventName) h.handler(response);
	}
	addHandler(eventName, handler) {
		this.handlers.push({ eventName, handler });
	}
	onInitialized(h) {
		this.addHandler('onInitialized', h);
	}
	onEnded(h) {
		this.addHandler('onEnded', h);
	}
	/** The audio thread ran out of decoded PCM and emitted silence. Reported at most
	 *  once a second, and only when frames were actually lost. */
	onUnderrun(h) {
		this.addHandler('onUnderrun', h);
	}
	/** Silence between a load/seek and the first audio of the new stream — the fetch,
	 *  parse and first render, not the decoder falling behind. */
	onLoadGap(h) {
		this.addHandler('onLoadGap', h);
	}
	/** The audio device is consuming audio faster or slower than its nominal rate —
	 *  heard as pitch and tempo wobble. Measured on the audio thread. */
	onRateDrift(h) {
		this.addHandler('onRateDrift', h);
	}
	/** Share of real time the decoder spends rendering — tells compute-bound apart
	 *  from simply-not-scheduled when audio drops out. */
	onRenderLoad(h) {
		this.addHandler('onRenderLoad', h);
	}
	/** SID only: whole raster frames of reconstructed chip state, sent as they are
	 *  decoded — which is ahead of playback by the jitter buffer, so the trace grid
	 *  can show what's coming. Each row carries the playback time it belongs to. */
	onTraceRows(h) {
		this.addHandler('onTraceRows', h);
	}
	onError(h) {
		this.addHandler('onError', h);
	}
	onMetadata(h) {
		this.addHandler('onMetadata', h);
	}
	onProgress(h) {
		this.addHandler('onProgress', h);
	}
	onFullAudioData(h) {
		this.addHandler('onFullAudioData', h);
	}
	onParsed(h) {
		this.addHandler('onParsed', h);
	}

	// --- transport --------------------------------------------------------
	// `subsong` rides along with the load rather than following it: a
	// multi-tune file (SID) would otherwise race — the worker's load is async,
	// so a separate selectSubsong could land while the tune is still opening and
	// be undone by it. 0 is every module and every single-tune file.
	load(url, subsong = 0) {
		const seq = ++this.loadSeq;
		fetch(url)
			.then((r) => {
				// fetch only rejects on a *network* failure, so an error status (or a
				// 200 with no body) otherwise reaches the decoder as bytes. Both engines
				// then report the failure in their own vocabulary from deep inside the
				// WASM — a truncated SID surfaces as "SID buffer too small", which reads
				// like a bug in the player rather than "the file never arrived".
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				return r.arrayBuffer();
			})
			.then((ab) => {
				// A PSID header alone is 0x7c bytes and the smallest module is larger
				// still, so nothing under this floor can be a tune — it's an empty or
				// truncated response.
				if (ab.byteLength < MIN_TUNE_BYTES) throw new Error(`${ab.byteLength} bytes`);
				// Stopped, or another track picked, while the bytes were in flight.
				if (seq === this.loadSeq) this.play(ab, subsong);
			})
			.catch((e) => {
				if (seq === this.loadSeq) this.fireEvent('onError', { type: `Load (${e.message})` });
			});
	}
	play(buffer, subsong = 0) {
		this.gen++;
		// New song: flush the worklet's queue, then hand the bytes to the worker.
		this.processNode?.port.postMessage({ cmd: 'flush', gen: this.gen });
		this.worker.postMessage({ cmd: 'load', bytes: buffer, gen: this.gen, subsong }, [buffer]);
	}
	stop() {
		this.loadSeq++;
		this.gen++; // chunks already on their way to the worklet are stale
		this.worker.postMessage({ cmd: 'stop' });
		this.processNode?.port.postMessage({ cmd: 'flush', gen: this.gen });
	}
	pause() {
		this.processNode?.port.postMessage({ cmd: 'pause' });
	}
	unpause() {
		this.processNode?.port.postMessage({ cmd: 'unpause' });
	}
	togglePause() {
		this.processNode?.port.postMessage({ cmd: 'togglePause' });
	}
	setRepeatCount(val) {
		this.worker.postMessage({ cmd: 'repeatCount', val });
	}
	setPitch(val) {
		this.worker.postMessage({ cmd: 'setPitch', val });
	}
	setTempo(val) {
		this.worker.postMessage({ cmd: 'setTempo', val });
	}
	setPos(val) {
		this.gen++;
		this.processNode?.port.postMessage({ cmd: 'flush', gen: this.gen });
		this.worker.postMessage({ cmd: 'setPos', val, gen: this.gen });
	}
	setOrderRow(o, r) {
		this.gen++;
		this.processNode?.port.postMessage({ cmd: 'flush', gen: this.gen });
		this.worker.postMessage({ cmd: 'setOrderRow', val: { o, r }, gen: this.gen });
	}
	setVol(val) {
		this.gain.gain.value = val;
	}
	/** Collapse output to mono (true) or pass stereo through (false). Reroutes the
	 *  gain → sink edge through (mono) or around (stereo) the 1ch downmix node.
	 *  monoNode's own channel count never changes, so the MediaStream feeding the
	 *  background <audio> keeps a constant 2ch layout and doesn't mute. */
	setMono(on) {
		if (!this.gain || !this.nodeReady) return;
		try {
			this.gain.disconnect(this.monoNode);
		} catch {
			/* edge not present */
		}
		try {
			this.gain.disconnect(this.monoDownmix);
		} catch {
			/* edge not present */
		}
		this.gain.connect(on ? this.monoDownmix : this.monoNode);
	}
	selectSubsong(val) {
		this.worker.postMessage({ cmd: 'selectSubsong', val });
	}
	/** Mute/unmute pattern channel `ch` (0-based) on the live module — for editor
	 *  solo/mute. No-op on the stock build (canMuteChannels false). */
	muteChannel(ch, on) {
		if (!this.capabilities.canMuteChannels) return;
		this.worker.postMessage({ cmd: 'muteChannel', ch, on });
	}
	seek(val) {
		this.setPos(val);
	}
	getCurrentTime() {
		return this.currentTime;
	}
	decodeAll() {
		/* unused in this app — full-PCM decode path not wired in the worker */
	}
	parse(id, ab) {
		this.worker.postMessage({ cmd: 'parse', id, file: ab });
	}

	/** Resolves once the decoder Worker's WASM is ready — independent of the audio
	 *  worklet (which the browser may hold suspended until a user gesture). */
	whenWorkerReady() {
		return this.workerReadyPromise;
	}

	/** Decode a module's full metadata + song (patterns/cells) WITHOUT starting
	 *  audio — for showing the pattern of a track restored on a cold reload. When
	 *  idle, the worker keeps the decoded module resident so the samples view can
	 *  read waveforms without a gesture. Resolves with the meta (incl. `song`). */
	decodeSong(ab) {
		const id = ++this.decodeReqId;
		return new Promise((resolve) => {
			this.pendingDecode.set(id, resolve);
			this.worker.postMessage({ cmd: 'decodeSong', id, file: ab });
		});
	}

	/** Read one sample's PCM + metadata (1-based index). Resolves with
	 *  { info, pcm:Float32Array } or null. (Jamming plays this PCM via Web Audio
	 *  in the store — no engine round-trip needed.) */
	readSample(idx) {
		if (!this.capabilities.canReadSamples) return Promise.resolve(null);
		const id = ++this.sampleReqId;
		return new Promise((resolve) => {
			this.pendingSample.set(id, resolve);
			this.worker.postMessage({ cmd: 'readSample', id, idx });
		});
	}
	/** Read a sample's RAW bytes (native format) + info, for WAV export. Resolves
	 *  with { info, raw:Uint8Array } or null. */
	readSampleRaw(idx) {
		if (!this.capabilities.canReadSamples) return Promise.resolve(null);
		const id = ++this.rawReqId;
		return new Promise((resolve) => {
			this.pendingRaw.set(id, resolve);
			this.worker.postMessage({ cmd: 'readSampleRaw', id, idx });
		});
	}
}
