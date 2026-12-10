export class StudioAudioEngine {
  constructor() {
    this.audioCtx = null;
    this.peaks = [];
    this.duration = 0;
    this.currentTime = 0;
    this.isPlaying = false;
    this.mainAudio = new Audio();
    this.mainAudio.crossOrigin = 'anonymous';
    this.stemAudios = {};
    this.bufferingStems = new Set();
    this.lastStemsState = null;
    this.rafId = null;
    this.onTick = null;
    this.onEnded = null;
    this.onBufferingChange = null;

    this.mainAudio.addEventListener('ended', () => {
      this.isPlaying = false;
      this.currentTime = 0;
      if (this.onEnded) this.onEnded();
    });
  }

  setStemBuffering(stemId, isBuffering) {
    const prev = this.bufferingStems.has(stemId);
    if (prev === isBuffering) return;
    if (isBuffering) {
      this.bufferingStems.add(stemId);
    } else {
      this.bufferingStems.delete(stemId);
    }
    if (this.onBufferingChange) {
      this.onBufferingChange(this.bufferingStems);
    }
  }

  async loadLocalFile(file) {
    const objectUrl = URL.createObjectURL(file);
    this.mainAudio.src = objectUrl;
    this.mainAudio.muted = false;
    this.mainAudio.load();

    if (!this.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
    }

    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await this.audioCtx.decodeAudioData(arrayBuffer);
    this.duration = audioBuffer.duration;
    this.peaks = this.extractPeaks(audioBuffer, 260);
    this.currentTime = 0;
    return { duration: this.duration, peaks: this.peaks };
  }

  extractPeaks(audioBuffer, samples = 260) {
    const channelData = audioBuffer.getChannelData(0);
    const blockSize = Math.floor(channelData.length / samples);
    const peaks = [];
    for (let i = 0; i < samples; i++) {
      let sum = 0;
      const start = i * blockSize;
      for (let j = 0; j < blockSize; j++) {
        const val = Math.abs(channelData[start + j] || 0);
        if (val > sum) sum = val;
      }
      peaks.push(Math.max(0.06, sum));
    }
    return peaks;
  }

  attachStemUrls(stemUrlsMap) {
    Object.values(this.stemAudios).forEach((el) => {
      el.pause();
      el.src = '';
    });
    this.stemAudios = {};
    this.bufferingStems.clear();

    Object.entries(stemUrlsMap).forEach(([stemId, url]) => {
      const audio = new Audio(url);
      audio.crossOrigin = 'anonymous';
      audio.preload = 'none';
      audio.muted = true;

      audio.addEventListener('loadstart', () => this.setStemBuffering(stemId, true));
      audio.addEventListener('waiting', () => this.setStemBuffering(stemId, true));
      audio.addEventListener('canplay', () => this.setStemBuffering(stemId, false));
      audio.addEventListener('playing', () => this.setStemBuffering(stemId, false));
      audio.addEventListener('error', () => this.setStemBuffering(stemId, false));

      this.stemAudios[stemId] = audio;
    });

    this.mainAudio.muted = false;
  }

  preloadStemsOnDemand() {
    Object.values(this.stemAudios).forEach((audio) => {
      if (audio.preload === 'none') {
        audio.preload = 'auto';
        audio.load();
      }
    });
  }

  syncStemMix(stemsList) {
    if (stemsList) {
      this.lastStemsState = stemsList;
    }
    const list = this.lastStemsState;
    const hasLoadedStems = Object.keys(this.stemAudios).length > 0;
    if (!list || !hasLoadedStems) {
      this.mainAudio.muted = false;
      return;
    }

    const sixStemIds = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
    const anySolo = list.some((s) => s.solo);
    const anyMuted = list.some((s) => s.muted);
    const anyCustomMix = anySolo || anyMuted;

    if (!anyCustomMix) {
      this.mainAudio.muted = false;
      Object.values(this.stemAudios).forEach((el) => {
        el.muted = true;
      });
      return;
    }

    this.mainAudio.muted = true;

    list.forEach((stem) => {
      const el = this.stemAudios[stem.id];
      if (!el) return;

      let shouldPlay = false;
      if (anySolo) {
        shouldPlay = stem.solo;
      } else if (stem.id === 'no_vocals') {
        shouldPlay = false;
      } else if (sixStemIds.includes(stem.id)) {
        shouldPlay = !stem.muted;
      }

      el.muted = !shouldPlay;
      el.volume = Math.max(0, Math.min(1, Number(stem.vol) / 100));

      if (shouldPlay && this.isPlaying && el.paused) {
        this.setStemBuffering(stem.id, true);
        el.currentTime = this.mainAudio.currentTime;
        el.play().catch(() => this.setStemBuffering(stem.id, false));
      }
    });
  }

  play() {
    if (!this.mainAudio.src) return false;
    this.syncStemMix();
    this.mainAudio.play();

    Object.entries(this.stemAudios).forEach(([stemId, el]) => {
      if (!el.muted) {
        this.setStemBuffering(stemId, true);
        el.currentTime = this.mainAudio.currentTime;
        el.play().catch(() => this.setStemBuffering(stemId, false));
      }
    });

    this.isPlaying = true;
    this.startLoop();
    return true;
  }

  pause() {
    this.mainAudio.pause();
    Object.values(this.stemAudios).forEach((el) => el.pause());
    this.isPlaying = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
  }

  seek(seconds) {
    const target = Math.max(0, Math.min(this.duration || 0, seconds));
    this.currentTime = target;
    if (this.mainAudio.src) {
      this.mainAudio.currentTime = target;
    }
    Object.entries(this.stemAudios).forEach(([stemId, el]) => {
      if (!el.muted && el.readyState >= 1) {
        this.setStemBuffering(stemId, true);
        el.currentTime = target;
      }
    });
  }

  startLoop() {
    const tick = () => {
      if (!this.isPlaying) return;
      this.currentTime = this.mainAudio.currentTime;
      if (this.onTick) this.onTick(this.currentTime, this.duration);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }
}