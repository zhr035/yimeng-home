// ============================================================================
// Time-Sliced Procedural Symphony Engine (D1 = 36.708 Hz, D-Lydian, Dual Reverb)
// Based on cinematic-3d-studio 05b-audio.md — Zero main-thread startup stalls.
// ============================================================================

const FUNDAMENTAL_D1_HZ = 36.708;
const harmonicHz = (partial: number): number => FUNDAMENTAL_D1_HZ * partial;
const BANK_SR = 48000;
const IR_SR = 44100;

export const NOTE = {
  D3: 146.8324,
  Fs3: 184.9972,
  A3: 220.0,
  D4: 293.6648,
  E4: 329.6276,
  Fs4: 369.9944,
  Gs4: 415.3047,
  A4: 440.0,
  B4: 493.8833,
  Cs5: 554.3653,
  D5: 587.3295,
  E5: 659.2551,
  Fs5: 739.9888,
  A5: 880.0,
} as const;

interface RawPcm {
  sampleRate: number;
  channels: Float32Array[];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

class StateVariableFilter {
  private ic1eq = 0;
  private ic2eq = 0;
  private k = 1;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  bp = 0;

  constructor(cutoffHz: number, q = 0.707, private readonly sr = BANK_SR) {
    const g = Math.tan((Math.PI * Math.min(cutoffHz, this.sr * 0.45)) / this.sr);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  run(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    this.bp = v1 * this.k;
    return v2;
  }
}

function holdAudioParam(param: AudioParam, time: number): void {
  try {
    const ext = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
    if (typeof ext.cancelAndHoldAtTime === 'function') {
      ext.cancelAndHoldAtTime(time);
    } else {
      const cur = param.value;
      param.cancelScheduledValues(time);
      param.setValueAtTime(cur, time);
    }
  } catch {
    // Ignore scheduling edge state
  }
}

function* createReverbIrGenerator(
  durationSec: number,
  seed: number,
  preDelay: number,
  damp: number,
  bright: number,
  early: number
): Generator<void, RawPcm, unknown> {
  const len = Math.floor(durationSec * IR_SR);
  const channels: [Float32Array, Float32Array] = [new Float32Array(len), new Float32Array(len)];
  const preSamples = Math.floor(preDelay * IR_SR);
  const denom = Math.max(1, len - preSamples);

  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(seed + ch * 7);
    const data = channels[ch];
    let lp1 = 0;
    let lp2 = 0;

    for (let m = preSamples; m < len; m++) {
      const g = (m - preSamples) / denom;
      const cut = clampVal(0.62 * bright * Math.exp(-damp * g) + 0.03, 0.01, 1.0);
      lp1 += (rng() * 2 - 1 - lp1) * cut;
      lp2 += (lp1 - lp2) * clampVal(cut * 1.6, 0.0, 1.0);
      const atk = Math.min(1.0, (m - preSamples) / (0.012 * IR_SR));
      data[m] = (lp2 * Math.exp(-6.2 * g) * atk) / Math.sqrt(cut);
      if ((m & 16383) === 0) yield;
    }

    for (let e = 0; e < early; e++) {
      const idx = Math.floor((0.004 + 0.05 * Math.pow(rng(), 1.3)) * IR_SR);
      if (idx < len) {
        data[idx] += (rng() < 0.5 ? -1 : 1) * 0.5 * Math.exp(-e * 0.12);
      }
    }

    let prevX = 0;
    let prevY = 0;
    for (let m = 0; m < len; m++) {
      const g = data[m];
      prevY = g - prevX + 0.985 * prevY;
      prevX = g;
      data[m] = prevY;
    }
  }
  return { sampleRate: IR_SR, channels };
}

function* createSeamlessPadGenerator(
  baseFreq: number,
  partials: Array<[number, number, number]>,
  seed: number,
  monoBelowHz = 165
): Generator<void, RawPcm, unknown> {
  const loopDur = 5.5;
  const crossDur = 1.1;
  const totalLen = Math.floor((loopDur + crossDur) * BANK_SR);
  const loopLen = Math.floor(loopDur * BANK_SR);
  const crossLen = totalLen - loopLen;

  const rawL = new Float32Array(totalLen);
  const rawR = new Float32Array(totalLen);
  const rng = mulberry32(seed);

  for (const [mult, amp, cents] of partials) {
    for (let v = -1; v <= 1; v++) {
      const detune = Math.pow(2, (v * cents + (rng() - 0.5) * 2.2) / 1200);
      const freq = baseFreq * mult * detune;
      if (freq > BANK_SR * 0.45) continue;

      const phL = rng() * Math.PI * 2;
      const phR = freq < monoBelowHz ? phL : rng() * Math.PI * 2;
      const lfoPh = rng() * Math.PI * 2;
      const w = (Math.PI * 2 * freq) / BANK_SR;
      const lfoW = (Math.PI * 2 * (0.18 + rng() * 0.28)) / BANK_SR;
      const voiceAmp = (amp / 3) * (v === 0 ? 1.15 : 0.92);

      const cw = Math.cos(w);
      const sw = Math.sin(w);
      let sL = Math.sin(phL);
      let cL = Math.cos(phL);
      let sR = Math.sin(phR);
      let cR = Math.cos(phR);
      const cl = Math.cos(lfoW);
      const sl = Math.sin(lfoW);
      let sM = Math.sin(lfoPh);
      let cM = Math.cos(lfoPh);

      for (let i = 0; i < totalLen; i++) {
        const mod = voiceAmp * (1 + 0.08 * sM);
        rawL[i] += mod * sL;
        rawR[i] += mod * sR;
        const nsL = sL * cw + cL * sw;
        cL = cL * cw - sL * sw;
        sL = nsL;
        const nsR = sR * cw + cR * sw;
        cR = cR * cw - sR * sw;
        sR = nsR;
        const nsM = sM * cl + cM * sl;
        cM = cM * cl - sM * sl;
        sM = nsM;
      }
      yield;
    }
  }

  const outL = new Float32Array(loopLen);
  const outR = new Float32Array(loopLen);
  let peak = 1e-6;
  for (let i = 0; i < loopLen; i++) {
    let sL = rawL[i];
    let sR = rawR[i];
    if (i < crossLen) {
      const t = i / crossLen;
      const fi = Math.sin(t * Math.PI * 0.5);
      const fo = Math.cos(t * Math.PI * 0.5);
      sL = rawL[i] * fi + rawL[loopLen + i] * fo;
      sR = rawR[i] * fi + rawR[loopLen + i] * fo;
    }
    outL[i] = sL;
    outR[i] = sR;
    peak = Math.max(peak, Math.abs(sL), Math.abs(sR));
  }

  const norm = 0.34 / peak;
  for (let i = 0; i < loopLen; i++) {
    outL[i] *= norm;
    outR[i] *= norm;
  }
  return { sampleRate: BANK_SR, channels: [outL, outR] };
}

function* createSeamlessPinkNoiseGenerator(seed: number): Generator<void, RawPcm, unknown> {
  const loopLen = Math.floor(4.5 * BANK_SR);
  const crossLen = Math.floor(0.9 * BANK_SR);
  const totalLen = loopLen + crossLen;
  const channels: Float32Array[] = [];

  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(seed + ch * 97);
    const raw = new Float32Array(totalLen);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < totalLen; i++) {
      const w = rng() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      raw[i] = (b0 + b1 + b2 + w * 0.1848) * 0.09;
      if ((i & 16383) === 0) yield;
    }
    const dst = new Float32Array(loopLen);
    for (let i = 0; i < loopLen; i++) {
      if (i < crossLen) {
        const t = i / crossLen;
        dst[i] = raw[i] * Math.sin(t * Math.PI * 0.5) + raw[loopLen + i] * Math.cos(t * Math.PI * 0.5);
      } else {
        dst[i] = raw[i];
      }
    }
    channels.push(dst);
  }
  return { sampleRate: BANK_SR, channels };
}

function* createKarplusPluckGenerator(freq: number, seed: number): Generator<void, RawPcm, unknown> {
  const dur = freq > 400 ? 2.0 : 2.8;
  const len = Math.floor(dur * BANK_SR);
  const out = new Float32Array(len);
  const rng = mulberry32(seed);

  const exactDelay = BANK_SR / freq - 0.5;
  const delayInt = Math.max(2, Math.floor(exactDelay));
  const frac = exactDelay - delayInt;
  const ringLen = delayInt + 1;
  const ring = new Float32Array(ringLen + 1);

  let initLp = 0;
  for (let b = 0; b < ringLen; b++) {
    initLp += (rng() * 2 - 1 - initLp) * 0.42;
    ring[b] = initLp;
  }

  const pickOffset = Math.max(1, Math.floor(delayInt * 0.19));
  const snapshot = ring.slice();
  for (let b = 0; b < ringLen; b++) {
    ring[b] = snapshot[b] - 0.85 * snapshot[(b + pickOffset) % ringLen];
  }

  let idx = 0;
  let bridgeLp = 0;
  const loss = Math.exp(-6.91 / (freq * (freq > 400 ? 1.5 : 2.4)));
  const damping = 0.36;

  for (let b = 0; b < len; b++) {
    const y0 = ring[idx];
    const nextIdx = (idx + 1) % ringLen;
    const y1 = ring[nextIdx];
    bridgeLp = (y0 + (y1 - y0) * (1 - frac)) * (1 - damping) + bridgeLp * damping;
    out[b] = y0;
    ring[idx] = bridgeLp * loss;
    idx = nextIdx;
    if ((b & 8191) === 0) yield;
  }

  const bodyRes = new StateVariableFilter(210, 1.6, BANK_SR);
  const topTone = new StateVariableFilter(3600, 0.6, BANK_SR);
  let peak = 1e-6;
  for (let b = 0; b < len; b++) {
    bodyRes.run(out[b]);
    const shaped = topTone.run(out[b] + bodyRes.bp * 0.7) * Math.min(1, b / 40);
    out[b] = shaped;
    peak = Math.max(peak, Math.abs(shaped));
  }

  const fadeSamples = Math.floor(0.5 * BANK_SR);
  for (let b = 0; b < len; b++) {
    const tail = b > len - fadeSamples ? (len - b) / fadeSamples : 1;
    out[b] = (out[b] / peak) * 0.30 * tail;
  }
  return { sampleRate: BANK_SR, channels: [out] };
}

function createGlassBellPcm(freq: number, seed: number): RawPcm {
  const len = Math.floor(3.0 * BANK_SR);
  const rng = mulberry32(seed);
  const partials: Array<[number, number, number]> = [
    [1.0, 0.90, 2.5],
    [2.003, 0.13, 1.4],
    [2.756, 0.10, 0.7],
    [5.404, 0.03, 0.3],
  ];
  const channels: Float32Array[] = [];
  const atkSamples = 0.012 * BANK_SR;

  for (let ch = 0; ch < 2; ch++) {
    const out = new Float32Array(len);
    for (const [ratio, amp, tau] of partials) {
      const f = freq * ratio * (1 + (rng() - 0.5) * 0.0012);
      if (f > BANK_SR * 0.44) continue;
      const ph = rng() * 0.5;
      const w = (Math.PI * 2 * f) / BANK_SR;
      const cw = Math.cos(w);
      const sw = Math.sin(w);
      const step = Math.exp(-6.91 / (tau * BANK_SR));
      let s = Math.sin(ph);
      let c = Math.cos(ph);
      let env = amp;
      for (let i = 0; i < len; i++) {
        out[i] += Math.min(1, i / atkSamples) * env * s;
        const ns = s * cw + c * sw;
        c = c * cw - s * sw;
        s = ns;
        env *= step;
      }
    }
    let peak = 1e-6;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(out[i]));
    const fade = Math.floor(0.55 * BANK_SR);
    for (let i = 0; i < len; i++) {
      const tail = i > len - fade ? (len - i) / fade : 1;
      out[i] = (out[i] / peak) * 0.28 * tail;
    }
    channels.push(out);
  }
  return { sampleRate: BANK_SR, channels };
}

interface AudioRecipe {
  prio: number;
  make: () => RawPcm | Generator<void, RawPcm, unknown>;
}

export class CinemaAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private hallSend: GainNode | null = null;
  private roomSend: GainNode | null = null;
  private hallConv: ConvolverNode | null = null;
  private roomConv: ConvolverNode | null = null;
  private hallWired = false;
  private roomWired = false;

  private padVoices: Array<{
    src: AudioBufferSourceNode;
    gain: GainNode;
    filter: BiquadFilterNode;
    key: string;
  }> = [];

  private readonly ready = new Map<string, AudioBuffer>();
  private readonly recipes: Record<string, AudioRecipe>;
  private readonly queue: string[];
  private activeJob: { key: string; it: Generator<void, RawPcm, unknown> } | null = null;
  private bakeTimer: ReturnType<typeof setTimeout> | null = null;
  private enabled = false;
  private disposed = false;
  private currentAct = 0;

  constructor() {
    this.recipes = {
      'ir.hall': { prio: 0.2, make: () => createReverbIrGenerator(4.6, 71, 0.022, 3.2, 0.85, 0) },
      'ir.room': { prio: 0.3, make: () => createReverbIrGenerator(0.55, 72, 0.004, 2.0, 0.8, 14) },
      'ins.pluck.8': { prio: 0.5, make: () => createKarplusPluckGenerator(harmonicHz(8), 13) },
      'ins.pluck.16': { prio: 0.6, make: () => createKarplusPluckGenerator(harmonicHz(16), 21) },
      'pad.pink': { prio: 1.0, make: () => createSeamlessPinkNoiseGenerator(31) },
      'pad.warm': {
        prio: 1.4,
        make: () =>
          createSeamlessPadGenerator(
            harmonicHz(4),
            Array.from({ length: 14 }, (_, k) => {
              const h = k + 1;
              return [h, Math.pow(h, -1.7) / (1 + Math.pow((h * harmonicHz(4)) / 1500, 2)), 16];
            }),
            13
          ),
      },
      'pad.strings': {
        prio: 1.8,
        make: () =>
          createSeamlessPadGenerator(
            harmonicHz(6),
            Array.from({ length: 24 }, (_, k) => {
              const h = k + 1;
              const f = h * harmonicHz(6);
              const body = 1 + 0.7 * Math.exp(-Math.pow((f - 480) / 260, 2));
              return [h, (Math.pow(h, -1.15) * body) / (1 + Math.pow(f / 3200, 2)), 18];
            }),
            11
          ),
      },
      'ins.glass.16': { prio: 2.4, make: () => createGlassBellPcm(harmonicHz(16), 23) },
    };

    this.queue = Object.keys(this.recipes).sort((a, b) => this.recipes[a].prio - this.recipes[b].prio);
    if (typeof AudioBuffer !== 'undefined') {
      this.startTimeSlicedBake();
    }
  }

  private pcmToBuffer(pcm: RawPcm): AudioBuffer {
    const buf = new AudioBuffer({
      length: pcm.channels[0].length,
      numberOfChannels: pcm.channels.length,
      sampleRate: pcm.sampleRate,
    });
    pcm.channels.forEach((ch, idx) => buf.copyToChannel(ch, idx));
    return buf;
  }

  private startTimeSlicedBake(): void {
    const tick = () => {
      if (this.disposed) return;
      const t0 = performance.now();
      while (performance.now() - t0 < 3.2) {
        if (this.activeJob) {
          const res = this.activeJob.it.next();
          if (res.done) {
            this.ready.set(this.activeJob.key, this.pcmToBuffer(res.value));
            this.onBufferReady(this.activeJob.key);
            this.activeJob = null;
          }
        } else {
          const nextKey = this.queue.shift();
          if (!nextKey) {
            this.bakeTimer = null;
            return;
          }
          if (this.ready.has(nextKey)) continue;
          const out = this.recipes[nextKey].make();
          if (typeof (out as Generator<void, RawPcm, unknown>).next === 'function') {
            this.activeJob = { key: nextKey, it: out as Generator<void, RawPcm, unknown> };
          } else {
            this.ready.set(nextKey, this.pcmToBuffer(out as RawPcm));
            this.onBufferReady(nextKey);
          }
        }
      }
      this.bakeTimer = setTimeout(tick, 18);
    };
    this.bakeTimer = setTimeout(tick, 320);
  }

  private onBufferReady(key: string): void {
    if (!this.ctx) return;
    if (key === 'ir.hall' && this.hallConv && !this.hallWired) {
      this.hallConv.buffer = this.ready.get('ir.hall')!;
      this.hallWired = true;
    }
    if (key === 'ir.room' && this.roomConv && !this.roomWired) {
      this.roomConv.buffer = this.ready.get('ir.room')!;
      this.roomWired = true;
    }
    if (this.enabled && (key === 'pad.warm' || key === 'pad.strings' || key === 'pad.pink')) {
      this.ensureAmbientPads();
    }
  }

  private ensureContext(): boolean {
    if (this.disposed || typeof AudioContext === 'undefined') return false;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      const sum = this.ctx.createGain();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -15;
      comp.knee.value = 10;
      comp.ratio.value = 5;
      comp.attack.value = 0.004;
      comp.release.value = 0.22;

      const makeDown = this.ctx.createGain();
      makeDown.gain.value = 0.557;

      // Ground-truth 4x un-renormalized tanh soft-clipper (knee 0.26, ceiling 0.40)
      const shaper = this.ctx.createWaveShaper();
      const curve = new Float32Array(4097);
      for (let i = 0; i < 4097; i++) {
        const x = (i / 2048) - 1;
        const w = Math.abs(x);
        const y = w < 0.26 ? w : 0.26 + 0.14 * Math.tanh((w - 0.26) / 0.14);
        curve[i] = Math.sign(x) * y;
      }
      shaper.curve = curve;
      shaper.oversample = '4x';

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.0001;

      this.dryBus = this.ctx.createGain();
      this.hallSend = this.ctx.createGain();
      this.roomSend = this.ctx.createGain();

      this.hallConv = this.ctx.createConvolver();
      const hallRet = this.ctx.createGain();
      hallRet.gain.value = 0.85;
      if (this.ready.has('ir.hall')) {
        this.hallConv.buffer = this.ready.get('ir.hall')!;
        this.hallWired = true;
      }

      this.roomConv = this.ctx.createConvolver();
      const roomRet = this.ctx.createGain();
      roomRet.gain.value = 0.65;
      if (this.ready.has('ir.room')) {
        this.roomConv.buffer = this.ready.get('ir.room')!;
        this.roomWired = true;
      }

      this.dryBus.connect(sum);
      this.hallSend.connect(this.hallConv).connect(hallRet).connect(sum);
      this.roomSend.connect(this.roomConv).connect(roomRet).connect(sum);
      sum.connect(comp).connect(makeDown).connect(shaper).connect(this.masterGain).connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return true;
  }

  private ensureAmbientPads(): void {
    if (!this.ctx || !this.dryBus || !this.hallSend) return;
    const desired = [
      { key: 'pad.warm', baseRate: 1.0, filterHz: 620 },
      { key: 'pad.strings', baseRate: 1.0, filterHz: 1150 },
      { key: 'pad.pink', baseRate: 1.0, filterHz: 380 },
    ];
    for (const d of desired) {
      if (this.padVoices.some((v) => v.key === d.key)) continue;
      const buf = this.ready.get(d.key);
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.playbackRate.value = d.baseRate;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = d.filterHz;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      src.connect(filter).connect(gain);
      gain.connect(this.dryBus);
      gain.connect(this.hallSend);
      src.start();
      this.padVoices.push({ src, gain, filter, key: d.key });
    }
    this.applySceneMix(this.currentAct);
  }

  private applySceneMix(act: number): void {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    for (const v of this.padVoices) {
      holdAudioParam(v.gain.gain, t);
      holdAudioParam(v.filter.frequency, t);
      if (act === 0) {
        // Act 01 Dawn Paper Atelier: warm intimate chord + whisper quiet air
        const g = v.key === 'pad.warm' ? 0.19 : v.key === 'pad.strings' ? 0.05 : 0.018;
        const hz = v.key === 'pad.pink' ? 320 : v.key === 'pad.warm' ? 560 : 880;
        v.gain.gain.setTargetAtTime(g, t, 0.75);
        v.filter.frequency.setTargetAtTime(hz, t, 0.8);
      } else {
        // Act 02 Sunlit Coastal Voyage: airy Lydian strings + soft distant surf breath
        const g = v.key === 'pad.warm' ? 0.14 : v.key === 'pad.strings' ? 0.16 : 0.085;
        const hz = v.key === 'pad.pink' ? 460 : v.key === 'pad.warm' ? 760 : 1480;
        v.gain.gain.setTargetAtTime(g, t, 0.85);
        v.filter.frequency.setTargetAtTime(hz, t, 0.85);
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    if (!this.enabled) {
      if (!this.ensureContext()) return false;
      this.enabled = true;
      const t = this.ctx!.currentTime;
      holdAudioParam(this.masterGain!.gain, t);
      this.masterGain!.gain.setTargetAtTime(0.88, t, 0.25);
      this.ensureAmbientPads();
      this.playPluck(NOTE.A4, 0.14);
      return true;
    } else {
      this.enabled = false;
      if (this.ctx && this.masterGain) {
        const t = this.ctx.currentTime;
        holdAudioParam(this.masterGain.gain, t);
        this.masterGain.gain.setTargetAtTime(0.0001, t, 0.18);
      }
      return false;
    }
  }

  setAct(act: number): void {
    this.currentAct = act;
    if (this.enabled) {
      this.ensureAmbientPads();
      this.applySceneMix(act);
    }
  }

  playPluck(freqHz: number = NOTE.Fs4, level = 0.22): void {
    if (!this.enabled || !this.ctx || !this.dryBus || !this.roomSend || !this.hallSend) return;
    const key = freqHz > 420 ? 'ins.pluck.16' : 'ins.pluck.8';
    const baseHz = freqHz > 420 ? harmonicHz(16) : harmonicHz(8);
    const buf = this.ready.get(key);
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = clampVal(freqHz / baseHz, 0.45, 2.4);
    const g = this.ctx.createGain();
    g.gain.value = level;
    src.connect(g);
    g.connect(this.dryBus);
    g.connect(this.roomSend);
    g.connect(this.hallSend);
    src.start();
  }

  playGlassChime(freqHz: number = NOTE.Cs5, level = 0.18): void {
    if (!this.enabled || !this.ctx || !this.dryBus || !this.hallSend) return;
    const buf = this.ready.get('ins.glass.16');
    if (!buf) {
      this.playPluck(freqHz, level);
      return;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = clampVal(freqHz / harmonicHz(16), 0.5, 2.2);
    const g = this.ctx.createGain();
    g.gain.value = level;
    src.connect(g);
    g.connect(this.dryBus);
    g.connect(this.hallSend);
    src.start();
  }

  playFoldCue(reverse = false): void {
    if (!this.enabled || !this.ctx) return;
    const notes = reverse
      ? [NOTE.E5, NOTE.Cs5, NOTE.A4, NOTE.Fs4]
      : [NOTE.D4, NOTE.Fs4, NOTE.A4, NOTE.Cs5, NOTE.E5];
    notes.forEach((hz, idx) => {
      setTimeout(() => {
        if (!this.disposed && this.enabled) {
          this.playPluck(hz, 0.15);
        }
      }, idx * 420 + 120);
    });
    if (!reverse) {
      setTimeout(() => {
        if (!this.disposed && this.enabled) {
          this.playGlassChime(NOTE.D5, 0.16);
        }
      }, 2750);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.bakeTimer !== null) {
      clearTimeout(this.bakeTimer);
      this.bakeTimer = null;
    }
    for (const v of this.padVoices) {
      try {
        v.src.stop();
        v.src.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.padVoices = [];
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // Ignore close errors
      }
      this.ctx = null;
    }
  }
}
