const profiles = {
  cue: { files: ['pool-cue'], length: .092, low: 110, high: 5100, tones: [310, 980, 2260] },
  ball: { files: ['pool-ball', 'pool-ball-2'], length: .105, low: 145, high: 6600, tones: [1320, 2460, 4210] },
  rail: { files: ['pool-cushion'], length: .14, low: 48, high: 1550, tones: [126, 245, 440] },
  pocket: { files: ['pool-pocket'], length: .46, low: 58, high: 4400, tones: [89, 186, 307] },
  miscue: { files: [], length: .052, low: 160, high: 4500, tones: [540, 1860, 3470] },
};
type ImpactSound = keyof typeof profiles;
type Profile = typeof profiles[ImpactSound];

function cleanImpact(audio: AudioContext, input: AudioBuffer, profile: Profile) {
  const channels = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
  const sampleRate = input.sampleRate;
  const filtered = new Float32Array(input.length);
  const dcRate = 1 - Math.exp(-2 * Math.PI * profile.low / sampleRate);
  const smoothRate = 1 - Math.exp(-2 * Math.PI * profile.high / sampleRate);
  let dc = 0, smooth = 0, peak = 0;
  for (let i = 0; i < input.length; i++) {
    let sample = 0;
    for (const channel of channels) sample += channel[i];
    sample /= channels.length;
    dc += (sample - dc) * dcRate;
    smooth += (sample - dc - smooth) * smoothRate;
    filtered[i] = smooth;
    peak = Math.max(peak, Math.abs(smooth));
  }
  if (peak < .001) return null;
  const first = filtered.findIndex(sample => Math.abs(sample) > peak * .065);
  const offset = Math.max(0, first - Math.round(sampleRate * .002));
  const length = Math.min(input.length - offset, Math.round(sampleRate * profile.length));
  const clip = audio.createBuffer(1, length, sampleRate);
  const result = clip.getChannelData(0);
  let clipPeak = 0;
  for (let i = 0; i < length; i++) {
    const envelope = Math.min(1, i / (sampleRate * .001), (length - 1 - i) / (sampleRate * .025));
    result[i] = filtered[i + offset] * envelope;
    clipPeak = Math.max(clipPeak, Math.abs(result[i]));
  }
  if (clipPeak < .001) return null;
  for (let i = 0; i < length; i++) result[i] *= .77 / clipPeak;
  return clip;
}

function synthesize(audio: AudioContext, profile: Profile) {
  const rate = 24000;
  const buffer = audio.createBuffer(1, Math.ceil(rate * profile.length), rate);
  const samples = buffer.getChannelData(0);
  const [low, mid, high] = profile.tones;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate, phase = t * 2 * Math.PI;
    const transient = .48 * Math.sin(phase * low) + .22 * Math.sin(phase * mid) * Math.exp(-t * 55) +
      .13 * Math.sin(phase * high) * Math.exp(-t * 110);
    samples[i] = transient * Math.exp(-t * 7 / profile.length) *
      Math.min(1, t * 1600, (samples.length - 1 - i) / (rate * .02));
  }
  return buffer;
}

export class Sound {
  private context?: AudioContext;
  private effects?: GainNode;
  private fallback = new Map<ImpactSound, AudioBuffer>();
  private recorded = new Map<ImpactSound, AudioBuffer[]>();
  private last = new Map<string, number>();
  private nextSample = new Map<ImpactSound, number>();
  private voices = 0;
  volume = .58;

  start() {
    if (!this.context) {
      const Audio = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Audio) return;
      const audio = this.context = new Audio();
      const compressor = audio.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.ratio.value = 4;
      compressor.connect(audio.destination);
      this.effects = audio.createGain();
      this.effects.connect(compressor);
      void this.loadRecordings(audio);
    }
    this.update();
    if (this.context.state !== 'running' && this.context.state !== 'closed') {
      void this.context.resume().catch(() => {});
    }
  }

  private async loadRecordings(audio: AudioContext) {
    const entries = Object.entries(profiles) as [ImpactSound, Profile][];
    await Promise.allSettled(entries.flatMap(([kind, profile]) => profile.files.map(async name => {
      const response = await fetch(import.meta.env.BASE_URL + 'audio/' + name + '.mp3');
      if (!response.ok) return;
      const decoded = await audio.decodeAudioData(await response.arrayBuffer());
      const clip = cleanImpact(audio, decoded, profile);
      if (!clip) return;
      const assets = this.recorded.get(kind) ?? [];
      assets.push(clip);
      this.recorded.set(kind, assets);
    })));
  }

  update() {
    if (this.context && this.effects) this.effects.gain.setTargetAtTime(this.volume, this.context.currentTime, .04);
  }

  play(kind: ImpactSound, strength: number, pan = 0, contact = '', delay = 0) {
    const audio = this.context;
    if (audio?.state !== 'running' || !this.effects || !this.volume || strength < .026 || this.voices >= 24) return;
    const time = audio.currentTime + delay;
    const key = kind + contact;
    if (time - (this.last.get(key) ?? -1) < .039) return;
    this.last.set(key, time);
    const samples = this.recorded.get(kind);
    let clip: AudioBuffer | undefined;
    if (samples?.length) {
      const index = (this.nextSample.get(kind) ?? 0) % samples.length;
      this.nextSample.set(kind, index + 1);
      clip = samples[index];
    } else {
      clip = this.fallback.get(kind);
      if (!clip) {
        clip = synthesize(audio, profiles[kind]);
        this.fallback.set(kind, clip);
      }
    }
    const source = audio.createBufferSource(), gain = audio.createGain();
    source.buffer = clip;
    source.playbackRate.value = .97 + Math.random() * .06;
    gain.gain.value = Math.min(.73, .018 + Math.pow(strength, .67) * .23);
    source.connect(gain);
    if (audio.createStereoPanner) {
      const spatial = audio.createStereoPanner();
      spatial.pan.value = pan;
      gain.connect(spatial).connect(this.effects);
    } else gain.connect(this.effects);
    this.voices++;
    source.onended = () => { this.voices--; };
    source.start(time);
  }
}
