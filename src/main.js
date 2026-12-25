import './style.css';
import {
  GOOGLE_CLIENT_ID,
  getSavedAuth,
  saveAuthSession,
  clearAuthSession,
  decodeJwtPayload,
  exchangeGoogleToken,
  fetchCurrentUser,
  analyzeTrack,
  recalculateChords,
  getStemStreamUrl,
  createTopupTransaction,
  loadMidtransSnapScript,
  createDodoCheckout,
} from './api.js';
import { StudioAudioEngine } from './audioEngine.js';
import {
  normalizeEngineChords,
  formatChordsToChordyVText,
  parseChordyVTextToBars,
} from './chordGrid.js';

const engine = new StudioAudioEngine();
const savedAuth = getSavedAuth();

const state = {
  idToken: savedAuth.token || '',
  userProfile: savedAuth.profile || null,
  isPro: false,
  creditsLeft: 0,
  sessionId: null,
  trackTitle: 'Demo_Session.mp3',
  detectedKey: 'Bm',
  bpm: 120.4,
  meter: '4/4',
  beatMode: 4,
  t0: 0.84,
  masterVolume: 0.9,
  isMasterMuted: false,
  selectedFile: null,
  isScanning: false,
  isMiniDock: false,
  isStageView: false,
  isEditMode: false,
  isUserScrolling: false,
  activeSlotGlobalIndex: -1,
  barsData: normalizeEngineChords({}),
  stemsList: [
    { id: 'vocals', name: 'Vocals', color: 'text-sky-400', vol: 85, muted: false, solo: false },
    { id: 'drums', name: 'Drums', color: 'text-emerald-400', vol: 90, muted: false, solo: false },
    { id: 'bass', name: 'Bass', color: 'text-indigo-400', vol: 88, muted: false, solo: false },
    { id: 'guitar', name: 'Guitar', color: 'text-cyan-400', vol: 82, muted: false, solo: false },
    { id: 'piano', name: 'Piano', color: 'text-purple-400', vol: 80, muted: false, solo: false },
    { id: 'other', name: 'Other / Strings', color: 'text-slate-300', vol: 75, muted: false, solo: false },
    { id: 'no_vocals', name: 'No Vocals (Minus One)', color: 'text-amber-300', vol: 100, muted: false, solo: false, highlight: true },
  ],
};

function getBeatsPerBar() {
  if (state.meter === '3/4') return 3;
  if (state.meter === '6/8') return 6;
  return 4;
}

function formatTime(sec) {
  const safe = Math.max(0, Number(sec) || 0);
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = (safe % 60).toFixed(2).padStart(5, '0');
  return `${mins}:${secs}`;
}

function formatElapsedClock(totalSec) {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

// --- GOOGLE AUTH & QUOTA SYNC ---
function initGoogleSignIn() {
  const container = document.getElementById('googleSignInContainer');
  if (!container) return;

  const tryRender = () => {
    if (window.google?.accounts?.id) {
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: handleGoogleCredentialResponse,
        auto_select: false,
      });
      container.innerHTML = '';
      window.google.accounts.id.renderButton(container, {
        theme: 'filled_black',
        size: 'medium',
        shape: 'pill',
        text: 'signin_with',
        width: 220,
      });
      return true;
    }
    return false;
  };

  if (!tryRender()) {
    const timer = setInterval(() => {
      if (tryRender()) clearInterval(timer);
    }, 300);
    setTimeout(() => clearInterval(timer), 10000);
  }
}

async function handleGoogleCredentialResponse(response) {
  const credential = response?.credential;
  if (!credential) return;

  try {
    const sessionData = await exchangeGoogleToken(credential);
    state.idToken = sessionData.session_token;
    state.creditsLeft = Number(sessionData.credits_remaining ?? 0);
    state.isPro = Boolean(sessionData.is_pro);
    state.userProfile = {
      email: sessionData.email,
      name: sessionData.name,
      picture: sessionData.picture || '/logo.png',
    };
    saveAuthSession(state.idToken, state.userProfile);
    syncTierUI();
  } catch (err) {
    alert(`Login Error: ${err.message}`);
  }
}

function handleSignOut() {
  clearAuthSession();
  state.idToken = '';
  state.userProfile = null;
  state.isPro = false;
  state.creditsLeft = 0;
  if (window.google?.accounts?.id) {
    window.google.accounts.id.disableAutoSelect();
  }
  syncTierUI();
}

async function refreshQuotaFromBackend() {
  if (!state.idToken) {
    state.isPro = false;
    state.creditsLeft = 0;
    syncTierUI();
    return;
  }

  try {
    const q = await fetchCurrentUser(state.idToken);
    state.creditsLeft = Number(q.credits_remaining ?? 0);
    state.isPro = Boolean(q.is_pro);
    state.userProfile = {
      email: q.email,
      name: q.name,
      picture: q.picture || '/logo.png',
    };
    saveAuthSession(state.idToken, state.userProfile);
  } catch (err) {
    if (err.status === 401) {
      // Token kedaluwarsa (Google ID token berlaku 1 jam) -> minta sign-in ulang
      handleSignOut();
      return;
    }
  }
  syncTierUI();
}

function updateAnalyzeButtonState() {
  const btn = document.getElementById('startAnalyzeBtn');
  const isAgreed = document.getElementById('termsCheckbox').checked;
  const isSignedIn = Boolean(state.idToken);

  if (isSignedIn && isAgreed && !state.isScanning) {
    btn.disabled = false;
    btn.className = 'tactile-btn-gold px-5 py-2 rounded-lg text-xs cursor-pointer';
  } else {
    btn.disabled = true;
    btn.className = 'px-5 py-2 rounded-lg text-xs font-bold bg-slate-800 text-slate-500 cursor-not-allowed transition';
  }
}

function syncTierUI() {
  const badge = document.getElementById('tierToggleBtn');
  const quotaCounter = document.getElementById('quotaCounter');
  const quotaBarFill = document.getElementById('quotaBarFill');
  const miniQuotaText = document.getElementById('miniQuotaText');
  const tierLimitLabel = document.getElementById('tierLimitLabel');
  const stemBanner = document.getElementById('stemProBanner');
  const stemLockBadge = document.getElementById('stemLockBadge');
  const uploadDurationNote = document.getElementById('uploadDurationNote');
  const signInWrapper = document.getElementById('googleSignInWrapper');
  const profileCard = document.getElementById('userProfileCard');
  const uploadSignInAlert = document.getElementById('uploadSignInAlert');

  const isSignedIn = Boolean(state.idToken && state.userProfile);

  if (isSignedIn) {
    signInWrapper.classList.add('hidden');
    profileCard.classList.remove('hidden');
    uploadSignInAlert.classList.add('hidden');

    document.getElementById('userNameText').textContent = state.userProfile.name || 'User';
    document.getElementById('userEmailText').textContent = state.userProfile.email || '';
    document.getElementById('userAvatarImg').src = state.userProfile.picture || '/logo.png';

    quotaCounter.textContent = `${state.creditsLeft} Left`;
    miniQuotaText.textContent = String(state.creditsLeft);
    const barPct = state.creditsLeft > 0 ? Math.min(100, Math.max(15, (state.creditsLeft / (state.isPro ? 15 : 2)) * 100)) : 0;
    quotaBarFill.style.width = `${barPct}%`;
  } else {
    signInWrapper.classList.remove('hidden');
    profileCard.classList.add('hidden');
    uploadSignInAlert.classList.remove('hidden');

    quotaCounter.textContent = 'Sign In';
    miniQuotaText.textContent = '-';
    quotaBarFill.style.width = '0%';
  }

  if (state.isPro) {
    badge.textContent = 'PRO STUDIO';
    badge.className = 'sidebar-label px-2 py-1 rounded-md text-[9px] font-mono-tech font-bold uppercase tracking-wider bg-sky-500/20 text-sky-300 border border-sky-400/50 shrink-0';
    tierLimitLabel.textContent = 'Max 8m • Full MP3 Stems';
    stemBanner.classList.add('hidden');
    stemLockBadge.textContent = 'UNLOCKED';
    stemLockBadge.className = 'sidebar-label text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
    uploadDurationNote.textContent = 'Max 8 minutes (Pro Tier)';
  } else {
    badge.textContent = 'FREE TRIAL';
    badge.className = 'sidebar-label px-2 py-1 rounded-md text-[9px] font-mono-tech font-bold uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-400/40 shrink-0';
    tierLimitLabel.textContent = 'Max 4m • Preview Stems';
    stemBanner.classList.remove('hidden');
    stemLockBadge.textContent = 'PRO DL';
    stemLockBadge.className = 'sidebar-label text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30';
    uploadDurationNote.textContent = 'Max 4 minutes (Free Trial)';
  }

  updateAnalyzeButtonState();
  renderStems();
}

// --- WAVEFORM & MASTER SEEK BAR RENDERING ---
function drawWaveform() {
  const duration = engine.duration || 240;
  const playheadPct = (engine.currentTime / duration) * 100;

  document.getElementById('currentTimeDisplay').textContent = formatTime(engine.currentTime);
  document.getElementById('totalTimeDisplay').textContent = ` / ${formatTime(duration)}`;
  const seekFill = document.getElementById('masterSeekFill');
  if (seekFill) {
    seekFill.style.width = `${Math.min(100, playheadPct)}%`;
  }

  const canvas = document.getElementById('waveformCanvas');
  const container = document.getElementById('waveformContainer');
  if (!canvas || !container || container.clientWidth === 0) return;

  canvas.width = container.clientWidth * 2;
  canvas.height = container.clientHeight * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);

  const w = container.clientWidth;
  const h = container.clientHeight;
  const centerY = h / 2;

  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 28) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  const peaks = engine.peaks.length
    ? engine.peaks
    : Array.from({ length: Math.floor(w / 4) }, (_, i) =>
        0.25 + 0.6 * Math.abs(Math.sin(i * 0.23) * Math.cos(i * 0.07))
      );

  const stepW = w / peaks.length;
  peaks.forEach((amp, i) => {
    const x = i * stepW;
    const pct = (x / w) * 100;
    const barH = Math.min(0.92, amp) * (h * 0.82);
    ctx.fillStyle = pct <= playheadPct ? '#38BDF8' : 'rgba(100, 116, 139, 0.48)';
    ctx.fillRect(x, centerY - barH / 2, Math.max(2, stepW - 1.5), barH);
  });

  const t0Pct = Math.min(98, (state.t0 / duration) * 100);
  document.getElementById('t0Marker').style.left = `${t0Pct}%`;
  document.getElementById('t0BadgeVal').textContent = `${state.t0.toFixed(2)}s`;
  document.getElementById('playheadCursor').style.left = `${Math.min(100, playheadPct)}%`;
}

// --- 4-BAR CHORD GRID ---
function openInlineSlotEditor(slotBtn, barIdx, beatIdx, currentVal) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = currentVal;
  input.placeholder = '.';
  input.maxLength = 12;
  input.className =
    'w-full py-3 px-1 rounded-lg bg-slate-950 border border-amber-400 text-amber-300 font-mono-tech font-bold text-sm text-center focus:outline-none shadow-[0_0_12px_rgba(251,191,36,0.25)]';

  const commit = () => {
    const cleaned = input.value.trim();
    state.barsData[barIdx][beatIdx] = cleaned === '.' ? '' : cleaned;
    renderChordGrid();
  };

  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      renderChordGrid();
    }
  };
  input.onblur = commit;

  slotBtn.replaceWith(input);
  input.focus();
  input.select();
}

function renderChordGrid() {
  const container = document.getElementById('chordGridContainer');
  container.innerHTML = '';
  let globalCounter = 0;
  const totalBeats = getBeatsPerBar();
  const step = state.beatMode === 2 ? 2 : 1;
  const limit = state.beatMode === 2 ? 4 : totalBeats;

  document.getElementById('barsCountLabel').textContent = `${state.barsData.length} BARS LOADED`;

  state.barsData.forEach((barChords, barIdx) => {
    const isCurrentBar =
      Math.floor(state.activeSlotGlobalIndex / (state.beatMode === 2 ? 2 : totalBeats)) === barIdx;

    const measureCard = document.createElement('div');
    measureCard.className = `recessed-well rounded-xl p-2.5 flex flex-col gap-2 ${
      state.isEditMode ? 'border border-amber-400/35' : ''
    }`;
    if (isCurrentBar && engine.isPlaying) {
      measureCard.dataset.activeBar = 'true';
    }

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between text-[10px] font-mono-tech text-slate-400 px-0.5';
    const beatLabels =
      state.beatMode === 2
        ? '1 • 3'
        : Array.from({ length: totalBeats }, (_, i) => i + 1).join(' • ');
    header.innerHTML = `<span>BAR #${barIdx + 1}</span><span>${
      state.isEditMode ? '<span class="text-amber-300">✎ EDIT</span>' : beatLabels
    }</span>`;
    measureCard.appendChild(header);

    const slotsWrap = document.createElement('div');
    if (state.beatMode === 2) slotsWrap.className = 'grid grid-cols-2 gap-1.5';
    else if (totalBeats === 3) slotsWrap.className = 'grid grid-cols-3 gap-1.5';
    else if (totalBeats === 6) slotsWrap.className = 'grid grid-cols-6 gap-1';
    else slotsWrap.className = 'grid grid-cols-4 gap-1.5';

    for (let s = 0; s < limit; s += step) {
      const currentIdx = globalCounter++;
      const chordVal = barChords[s] || '';
      const isEmpty = chordVal === '';

      const slotBtn = document.createElement('button');
      slotBtn.className = `chord-slot py-3.5 px-1 rounded-lg font-mono-tech font-bold text-sm text-center truncate ${
        state.isEditMode
          ? 'border border-dashed border-amber-400/50 hover:border-amber-300 text-amber-200 cursor-text'
          : currentIdx === state.activeSlotGlobalIndex
          ? 'active-playhead'
          : isEmpty
          ? 'text-slate-600'
          : 'text-slate-100'
      }`;
      slotBtn.textContent = isEmpty ? '·' : chordVal;
      slotBtn.title = state.isEditMode
        ? 'Click to type chord (Enter to save, "." or blank = sustain)'
        : 'Click to seek • Double-click or toggle EDIT CHORDS to edit';

      slotBtn.onclick = () => {
        if (state.isEditMode) {
          openInlineSlotEditor(slotBtn, barIdx, s, chordVal);
          return;
        }
        state.activeSlotGlobalIndex = currentIdx;
        const secPerBeat = 60 / (Number(state.bpm) || 120);
        const targetSec = state.t0 + (barIdx * totalBeats + s) * secPerBeat;
        engine.seek(targetSec);
        drawWaveform();
        renderChordGrid();
      };

      slotBtn.ondblclick = (e) => {
        e.stopPropagation();
        openInlineSlotEditor(slotBtn, barIdx, s, chordVal);
      };

      slotsWrap.appendChild(slotBtn);
    }

    measureCard.appendChild(slotsWrap);
    container.appendChild(measureCard);
  });

  if (engine.isPlaying && !state.isEditMode && !state.isUserScrolling) {
    const activeCard = container.querySelector('[data-active-bar="true"]');
    const scrollArea = document.getElementById('workspace-grid');
    if (activeCard && scrollArea) {
      const cardRect = activeCard.getBoundingClientRect();
      const areaRect = scrollArea.getBoundingClientRect();
      const isOutOfView =
        cardRect.bottom > areaRect.bottom - 24 || cardRect.top < areaRect.top + 24;

      if (isOutOfView) {
        activeCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }
}

function applyMasterVolume() {
  const effectiveVol = state.isMasterMuted ? 0 : state.masterVolume;
  if (engine.mainAudio) {
    engine.mainAudio.volume = effectiveVol;
  }
  const scaledStems = state.stemsList.map((s) => ({
    ...s,
    vol: Math.round(s.vol * effectiveVol),
  }));
  engine.syncStemMix(scaledStems);

  const label = document.getElementById('masterVolLabel');
  const icon = document.getElementById('masterVolIcon');
  if (label) {
    label.textContent = state.isMasterMuted ? 'MUTE' : `${Math.round(state.masterVolume * 100)}%`;
  }
  if (icon) {
    icon.innerHTML =
      state.isMasterMuted || state.masterVolume === 0
        ? `<path stroke-linecap="round" stroke-linejoin="round" d="M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6"/>`
        : `<path stroke-linecap="round" stroke-linejoin="round" d="M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 010 7.07M19.07 4.93a10 10 0 010 14.14"/>`;
  }
}

// --- 6-STEM & MINUS ONE RACK ---
function renderStems() {
  const container = document.getElementById('stemChannelsContainer');
  container.innerHTML = '';

  state.stemsList.forEach((stem, idx) => {
    const isBuffering = engine.bufferingStems.has(stem.id);
    const card = document.createElement('div');
    card.className = `console-chassis rounded-xl p-4 flex flex-col justify-between gap-3 ${
      stem.highlight ? 'border-amber-400/50' : ''
    }`;

    card.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-bold ${stem.color} truncate">${stem.name}</span>
        ${
          isBuffering
            ? `<span class="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/50 text-[9px] font-mono-tech font-bold text-sky-300 animate-pulse shrink-0">BUFFERING...</span>`
            : `<span class="text-[10px] font-mono-tech text-slate-400 shrink-0">${stem.vol}%</span>`
        }
      </div>

      <div class="h-12 rounded-lg recessed-well flex items-center justify-center px-2 overflow-hidden">
        <div class="w-full flex items-center gap-[2px] h-7">
          ${Array.from({ length: 34 }, (_, i) => {
            const h = 20 + Math.abs(Math.sin((i + idx) * 0.7)) * 75;
            const barColor = stem.muted
              ? 'bg-slate-700'
              : stem.highlight
              ? 'bg-amber-400/80'
              : 'bg-sky-400/80';
            return `<div class="flex-1 rounded-full ${barColor}" style="height:${h}%"></div>`;
          }).join('')}
        </div>
      </div>

      <div class="flex items-center gap-2">
        <button data-mute="${idx}" class="px-2 py-1 rounded text-[10px] font-mono-tech font-bold ${
          stem.muted ? 'bg-rose-500 text-white' : 'tactile-btn text-slate-300'
        }">M</button>
        <button data-solo="${idx}" class="px-2 py-1 rounded text-[10px] font-mono-tech font-bold ${
          stem.solo ? 'bg-amber-400 text-slate-950' : 'tactile-btn text-slate-300'
        }">S</button>
        <input data-vol="${idx}" type="range" min="0" max="100" value="${stem.vol}" class="flex-1 ${
          stem.highlight ? 'gold-slider' : ''
        }" />
      </div>

      <button data-dl="${stem.id}" class="w-full py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
        state.isPro
          ? stem.highlight
            ? 'tactile-btn-gold'
            : 'tactile-btn-cyan'
          : 'tactile-btn text-slate-400'
      }">
        ${state.isPro ? '↓ Download MP3' : '🔒 Pro Feature — Download MP3'}
      </button>
    `;
    container.appendChild(card);
  });

  container.querySelectorAll('[data-mute]').forEach((btn) => {
    btn.onclick = () => {
      const i = Number(btn.dataset.mute);
      state.stemsList[i].muted = !state.stemsList[i].muted;
      engine.syncStemMix(state.stemsList);
      renderStems();
    };
  });

  container.querySelectorAll('[data-solo]').forEach((btn) => {
    btn.onclick = () => {
      const i = Number(btn.dataset.solo);
      state.stemsList[i].solo = !state.stemsList[i].solo;
      engine.syncStemMix(state.stemsList);
      renderStems();
    };
  });

  container.querySelectorAll('[data-vol]').forEach((slider) => {
    slider.oninput = () => {
      const i = Number(slider.dataset.vol);
      state.stemsList[i].vol = Number(slider.value);
      engine.syncStemMix(state.stemsList);
      renderStems();
    };
  });

  container.querySelectorAll('[data-dl]').forEach((btn) => {
    btn.onclick = () => {
      if (!state.isPro) {
        switchWorkspace('plans');
        return;
      }
      if (!state.sessionId) {
        alert('Please scan an audio track first to generate downloadable stems.');
        return;
      }
      const url = getStemStreamUrl(state.sessionId, btn.dataset.dl, state.idToken, true);
      window.open(url, '_blank');
    };
  });
}

// --- UPLOAD & ANALYZE FLOW ---
function setUploadControlsLocked(locked) {
  const dropzone = document.getElementById('uploadDropzone');
  const termsCheckbox = document.getElementById('termsCheckbox');
  const termsLabelBox = document.getElementById('termsLabelBox');
  const cancelBtn = document.getElementById('btnCancelUpload');

  if (locked) {
    dropzone.classList.add('pointer-events-none', 'opacity-60');
    termsLabelBox.classList.add('pointer-events-none', 'opacity-60');
    termsCheckbox.disabled = true;
    cancelBtn.disabled = true;
    cancelBtn.classList.add('opacity-50', 'pointer-events-none');
  } else {
    dropzone.classList.remove('pointer-events-none', 'opacity-60');
    termsLabelBox.classList.remove('pointer-events-none', 'opacity-60');
    termsCheckbox.disabled = false;
    cancelBtn.disabled = false;
    cancelBtn.classList.remove('opacity-50', 'pointer-events-none');
  }
}

async function handleAnalyzeSubmit() {
  if (state.isScanning) return;
  if (!state.idToken) {
    alert('Please Sign In with Google on the left sidebar first to claim your 2 Free Trial credits.');
    return;
  }
  if (!state.selectedFile) {
    alert('Please select an audio file first.');
    return;
  }

  const btn = document.getElementById('startAnalyzeBtn');
  const progressPanel = document.getElementById('analyzeProgressPanel');
  const stageText = document.getElementById('analyzeStageText');
  const timerText = document.getElementById('analyzeTimerText');
  const progressBar = document.getElementById('analyzeProgressBar');
  const statusDot = document.getElementById('analyzeStatusDot');

  state.isScanning = true;
  setUploadControlsLocked(true);

  btn.disabled = true;
  btn.className = 'px-5 py-2 rounded-lg text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-400/40 cursor-wait transition';
  btn.textContent = 'ANALYZING...';

  progressPanel.classList.remove('hidden');
  statusDot.className = 'w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_#FBBF24] animate-pulse shrink-0';
  stageText.textContent = 'Uploading & conditioning audio...';
  timerText.textContent = '00:00';
  progressBar.style.width = '5%';

  const startedAt = Date.now();
  const progressTicker = setInterval(() => {
    const elapsedSec = (Date.now() - startedAt) / 1000;
    timerText.textContent = formatElapsedClock(elapsedSec);

    let pct = 5;
    if (elapsedSec < 8) {
      stageText.textContent = 'Uploading & conditioning audio...';
      pct = 5 + (elapsedSec / 8) * 14;
    } else if (elapsedSec < 45) {
      stageText.textContent = 'Extracting multi-layer harmonic textures...';
      pct = 19 + ((elapsedSec - 8) / 37) * 55;
    } else if (elapsedSec < 58) {
      stageText.textContent = 'Mapping tonal progression & beat grid...';
      pct = 74 + ((elapsedSec - 45) / 13) * 14;
    } else {
      stageText.textContent = 'Finalizing studio session...';
      const extra = elapsedSec - 58;
      pct = 88 + 7 * (1 - Math.exp(-extra / 25));
    }

    progressBar.style.width = `${Math.min(95, pct).toFixed(1)}%`;
  }, 500);

  try {
    await engine.loadLocalFile(state.selectedFile);
    const res = await analyzeTrack({
      file: state.selectedFile,
      token: state.idToken,
      agreedTerms: true,
      beatMode: state.beatMode,
    });

    clearInterval(progressTicker);

    statusDot.className = 'w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34D399] shrink-0';
    stageText.textContent = 'Studio session ready!';
    progressBar.style.width = '100%';

    state.sessionId = res.session_id;
    state.trackTitle = state.selectedFile.name;
    state.detectedKey = res.key || res.detected_key || 'C';
    state.bpm = Number(res.bpm || 120).toFixed(1);
    state.meter = res.meter || '4/4';
    state.t0 = Number(res.t0 ?? 0);
    state.barsData = normalizeEngineChords(res, getBeatsPerBar());

    document.getElementById('sessionBadge').textContent = `SESSION #${String(state.sessionId).slice(0, 6).toUpperCase()}`;
    document.getElementById('activeTrackTitle').textContent = state.trackTitle;
    document.getElementById('activeTrackMeta').textContent = `${formatTime(engine.duration)} • Ready`;
    document.getElementById('detectedKeyText').textContent = state.detectedKey;
    document.getElementById('engineT0Text').textContent = `${state.t0.toFixed(2)}s`;
    document.getElementById('bpmInput').value = state.bpm;
    document.getElementById('meterSelect').value = state.meter;
    document.getElementById('t0Input').value = state.t0.toFixed(2);

    const stemMap = {};
    state.stemsList.forEach((s) => {
      stemMap[s.id] = getStemStreamUrl(state.sessionId, s.id, state.idToken, false);
    });
    engine.attachStemUrls(stemMap);

    await refreshQuotaFromBackend();
    await new Promise((r) => setTimeout(r, 350));

    progressPanel.classList.add('hidden');
    switchWorkspace('grid');
    drawWaveform();
    renderChordGrid();
  } catch (err) {
    clearInterval(progressTicker);
    progressPanel.classList.add('hidden');
    if (err.status === 401) {
      handleSignOut();
      alert('Your Google login session expired. Please Sign In again and retry.');
    } else if (err.status === 402) {
      alert(err.message);
      switchWorkspace('plans');
    } else {
      alert(`Scan Error: ${err.message}`);
    }
  } finally {
    state.isScanning = false;
    setUploadControlsLocked(false);
    btn.textContent = 'ANALYZE TRACK (1 CREDIT)';
    updateAnalyzeButtonState();
  }
}

// --- RECALCULATE (CPU MODAL) ---
async function handleRecalculate() {
  const icon = document.getElementById('recalcIcon');
  icon.classList.add('animate-spin');

  state.bpm = Number(document.getElementById('bpmInput').value) || 120;
  state.meter = document.getElementById('meterSelect').value;
  state.t0 = Math.max(0, Number(document.getElementById('t0Input').value) || 0);

  try {
    if (state.sessionId) {
      const res = await recalculateChords({
        sessionId: state.sessionId,
        bpm: state.bpm,
        meter: state.meter,
        beatMode: state.beatMode,
        t0: state.t0,
      });
      state.barsData = normalizeEngineChords(res, getBeatsPerBar());
    }
    drawWaveform();
    renderChordGrid();
  } catch (err) {
    alert(`Recalculate Error: ${err.message}`);
  } finally {
    icon.classList.remove('animate-spin');
  }
}

// --- WORKSPACE & HARDWARE SIDEBAR ---
function switchWorkspace(target) {
  if (state.isScanning && target !== 'grid') return;

  ['grid', 'stems', 'upload', 'plans'].forEach((ws) => {
    const panel = document.getElementById(`workspace-${ws}`);
    panel.classList.add('hidden');
    panel.classList.remove('flex');
    const nav = document.getElementById(`nav-${ws}`);
    if (nav) nav.classList.remove('active');
  });

  const activePanel = document.getElementById(`workspace-${target}`);
  activePanel.classList.remove('hidden');
  activePanel.classList.add('flex');

  const activeNav = document.getElementById(`nav-${target}`);
  if (activeNav) activeNav.classList.add('active');

  const transportBar = document.getElementById('masterTransportBar');
  const resetMixBtn = document.getElementById('btnResetMix');
  if (target === 'grid' || target === 'stems') {
    transportBar.classList.remove('hidden');
    transportBar.classList.add('flex');
  } else {
    transportBar.classList.add('hidden');
    transportBar.classList.remove('flex');
  }

  if (target === 'grid') {
    drawWaveform();
  }

  if (target === 'stems') {
    resetMixBtn.classList.remove('hidden');
    engine.preloadStemsOnDemand();
  } else {
    resetMixBtn.classList.add('hidden');
  }
}

function applySidebarLayout() {
  const rail = document.getElementById('sidebarRail');
  const labels = document.querySelectorAll('.sidebar-label');
  const latchArrow = document.getElementById('latchArrowIcon');
  const miniPill = document.getElementById('miniDockCreditPill');
  const stageBtn = document.getElementById('stageViewBtn');
  const stageLed = document.getElementById('stageLed');

  if (state.isStageView) {
    rail.classList.add('hidden');
    rail.classList.remove('flex');
    stageBtn.classList.add('border-sky-400', 'text-sky-300');
    stageLed.className = 'w-2 h-2 rounded-full bg-sky-400 shadow-[0_0_8px_#38BDF8]';
  } else {
    rail.classList.remove('hidden');
    rail.classList.add('flex');
    stageBtn.classList.remove('border-sky-400', 'text-sky-300');
    stageLed.className = 'w-2 h-2 rounded-full bg-slate-600';

    if (state.isMiniDock) {
      rail.classList.remove('lg:w-72');
      rail.classList.add('lg:w-[68px]');
      labels.forEach((el) => el.classList.add('hidden'));
      latchArrow.classList.add('rotate-180');
      miniPill.classList.remove('hidden');
    } else {
      rail.classList.remove('lg:w-[68px]');
      rail.classList.add('lg:w-72');
      labels.forEach((el) => el.classList.remove('hidden'));
      latchArrow.classList.remove('rotate-180');
      miniPill.classList.add('hidden');
    }
  }
  setTimeout(drawWaveform, 230);
}

// --- BIND ALL DOM EVENTS ---
function bindEvents() {
  engine.onTick = (currentSec) => {
    drawWaveform();
    if (currentSec >= state.t0) {
      const totalBeats = getBeatsPerBar();
      const secPerBeat = 60 / (Number(state.bpm) || 120);
      const elapsedBeats = Math.floor((currentSec - state.t0) / secPerBeat);
      const slotsPerBar = state.beatMode === 2 ? 2 : totalBeats;
      const barIdx = Math.floor(elapsedBeats / totalBeats);
      const beatInBar = elapsedBeats % totalBeats;
      const slotOffset = state.beatMode === 2 ? Math.floor(beatInBar / 2) : beatInBar;
      const nextGlobalIdx = barIdx * slotsPerBar + slotOffset;

      if (nextGlobalIdx !== state.activeSlotGlobalIndex) {
        state.activeSlotGlobalIndex = nextGlobalIdx;
        renderChordGrid();
      }
    }
  };

  let scrollTimeout = null;
  document.getElementById('workspace-grid').addEventListener('wheel', () => {
    state.isUserScrolling = true;
    clearTimeout(scrollTimeout);
    scrollTimeout = setTimeout(() => {
      state.isUserScrolling = false;
    }, 3000);
  }, { passive: true });

  engine.onEnded = () => {
    document.getElementById('playIcon').innerHTML = `<path d="M8 5v14l11-7z"/>`;
    drawWaveform();
  };

  engine.onBufferingChange = () => {
    renderStems();
  };

  // Sign Out
  document.getElementById('btnSignOut').onclick = handleSignOut;

  // Navigation
  document.getElementById('btnNewScan').onclick = () => switchWorkspace('upload');
  document.getElementById('nav-grid').onclick = () => switchWorkspace('grid');
  document.getElementById('nav-stems').onclick = () => switchWorkspace('stems');
  document.getElementById('nav-plans').onclick = () => switchWorkspace('plans');
  document.getElementById('btnCancelUpload').onclick = () => switchWorkspace('grid');
  document.getElementById('btnTopUpShortcut').onclick = () => switchWorkspace('plans');
  document.getElementById('miniDockCreditPill').onclick = () => switchWorkspace('plans');
  document.getElementById('btnUnlockStems').onclick = () => switchWorkspace('plans');

  // Edge-Latch & Stage View
  document.getElementById('edgeLatchBtn').onclick = () => {
    state.isStageView = false;
    state.isMiniDock = !state.isMiniDock;
    applySidebarLayout();
  };
  document.getElementById('stageViewBtn').onclick = () => {
    state.isStageView = !state.isStageView;
    applySidebarLayout();
  };

  // Master Seek Bar & Waveform Seek
  document.getElementById('masterSeekBar').onclick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const dur = engine.duration || 240;
    engine.seek(ratio * dur);
    drawWaveform();
  };

  document.getElementById('waveformContainer').onclick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const dur = engine.duration || 240;
    engine.seek(ratio * dur);
    drawWaveform();
  };

  document.getElementById('btnResetMix').onclick = () => {
    state.stemsList.forEach((s) => {
      s.muted = false;
      s.solo = false;
    });
    engine.syncStemMix(state.stemsList);
    renderStems();
  };

  // Master Volume & Mute
  document.getElementById('masterVolSlider').oninput = (e) => {
    state.masterVolume = Number(e.target.value) / 100;
    if (state.masterVolume > 0) state.isMasterMuted = false;
    applyMasterVolume();
  };

  document.getElementById('btnMasterMute').onclick = () => {
    state.isMasterMuted = !state.isMasterMuted;
    applyMasterVolume();
  };

  // Play / Pause
  document.getElementById('playPauseBtn').onclick = () => {
    if (!engine.mainAudio.src) {
      switchWorkspace('upload');
      return;
    }
    if (engine.isPlaying) {
      engine.pause();
      document.getElementById('playIcon').innerHTML = `<path d="M8 5v14l11-7z"/>`;
    } else {
      engine.play();
      document.getElementById('playIcon').innerHTML = `<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>`;
    }
  };

  // t0 Calibration
  document.getElementById('btnSetT0').onclick = () => {
    state.t0 = Number(engine.currentTime.toFixed(2));
    document.getElementById('t0Input').value = state.t0.toFixed(2);
    drawWaveform();
  };
  document.getElementById('btnNudgeMinus').onclick = () => {
    state.t0 = Math.max(0, Number((state.t0 - 0.01).toFixed(2)));
    document.getElementById('t0Input').value = state.t0.toFixed(2);
    drawWaveform();
  };
  document.getElementById('btnNudgePlus').onclick = () => {
    state.t0 = Number((state.t0 + 0.01).toFixed(2));
    document.getElementById('t0Input').value = state.t0.toFixed(2);
    drawWaveform();
  };
  document.getElementById('t0Input').onchange = (e) => {
    state.t0 = Math.max(0, Number(e.target.value) || 0);
    drawWaveform();
  };

  // Beat Mode & Meter
  document.getElementById('mode2Beat').onclick = () => {
    state.beatMode = 2;
    document.getElementById('mode2Beat').className = 'px-2.5 py-1 rounded text-[11px] font-mono-tech font-semibold bg-sky-500/20 text-sky-300 border border-sky-400/40';
    document.getElementById('mode4Beat').className = 'px-2.5 py-1 rounded text-[11px] font-mono-tech font-semibold text-slate-400 hover:text-white';
    renderChordGrid();
  };
  document.getElementById('mode4Beat').onclick = () => {
    state.beatMode = 4;
    document.getElementById('mode4Beat').className = 'px-2.5 py-1 rounded text-[11px] font-mono-tech font-semibold bg-sky-500/20 text-sky-300 border border-sky-400/40';
    document.getElementById('mode2Beat').className = 'px-2.5 py-1 rounded text-[11px] font-mono-tech font-semibold text-slate-400 hover:text-white';
    renderChordGrid();
  };
  document.getElementById('meterSelect').onchange = (e) => {
    state.meter = e.target.value;
    renderChordGrid();
  };

  // Recalculate
  document.getElementById('recalcBtn').onclick = handleRecalculate;

  // Extract & Import Modals
  document.getElementById('btnExtractChords').onclick = () => {
    const txt = formatChordsToChordyVText({
      trackTitle: state.trackTitle,
      bpm: document.getElementById('bpmInput').value,
      meter: state.meter,
      key: state.detectedKey,
      t0: state.t0,
      beatMode: state.beatMode,
      beatsPerBar: getBeatsPerBar(),
      barsData: state.barsData,
    });
    document.getElementById('extractedTextArea').value = txt;
    document.getElementById('copyFeedback').textContent = '';
    document.getElementById('extractModal').classList.remove('hidden');
  };
  document.getElementById('btnCloseExtract').onclick = () => document.getElementById('extractModal').classList.add('hidden');
  document.getElementById('btnCopyExtracted').onclick = () => {
    navigator.clipboard.writeText(document.getElementById('extractedTextArea').value);
    document.getElementById('copyFeedback').textContent = '✓ Copied to clipboard!';
  };
  document.getElementById('btnDownloadTxt').onclick = () => {
    const blob = new Blob([document.getElementById('extractedTextArea').value], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.trackTitle.replace(/\.[^/.]+$/, '')}_ChordyV.txt`;
    a.click();
  };
  document.getElementById('btnSendToEditor').onclick = () => {
    const chordText = document.getElementById('extractedTextArea').value.trim();
    if (!chordText) return;

    const encoded = btoa(unescape(encodeURIComponent(chordText)));
    window.open(`https://app.chordyv.com/#import=${encoded}`, '_blank', 'noopener');
    document.getElementById('copyFeedback').textContent = '✓ Sent to Web Studio!';
  };

  document.getElementById('btnToggleEditGrid').onclick = () => {
    state.isEditMode = !state.isEditMode;
    const btn = document.getElementById('btnToggleEditGrid');
    if (state.isEditMode) {
      btn.className =
        'px-2.5 py-1 rounded text-[10px] font-bold bg-amber-400 text-slate-950 shadow-[0_0_12px_rgba(251,191,36,0.35)] flex items-center gap-1.5 cursor-pointer';
      btn.innerHTML = '<span>✓ DONE EDITING</span>';
    } else {
      btn.className =
        'tactile-btn px-2.5 py-1 rounded text-[10px] font-bold text-slate-200 hover:text-amber-300 flex items-center gap-1.5 cursor-pointer';
      btn.innerHTML = '<span>✎ EDIT CHORDS</span>';
    }
    renderChordGrid();
  };

  document.getElementById('btnOpenImport').onclick = () => document.getElementById('importModal').classList.remove('hidden');
  document.getElementById('btnCloseImport').onclick = () => document.getElementById('importModal').classList.add('hidden');
  document.getElementById('btnApplyImport').onclick = () => {
    state.barsData = parseChordyVTextToBars(document.getElementById('importTextArea').value, state.barsData);
    renderChordGrid();
    document.getElementById('importModal').classList.add('hidden');
  };

  // File Input & Terms Gatekeeper
  const fileInput = document.getElementById('audioFileInput');
  document.getElementById('uploadDropzone').onclick = () => fileInput.click();
  fileInput.onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.selectedFile = file;
    const badge = document.getElementById('selectedFileBadge');
    badge.textContent = `✓ Selected: ${file.name} (${(file.size / (1024 * 1024)).toFixed(1)} MB)`;
    badge.classList.remove('hidden');
  };

  document.getElementById('termsCheckbox').onchange = () => {
    updateAnalyzeButtonState();
  };
  document.getElementById('startAnalyzeBtn').onclick = handleAnalyzeSubmit;

  // Quick Guide & Legal
  document.getElementById('btnQuickGuide').onclick = () => {
    document.getElementById('infoModalTitle').textContent = 'Quick Studio Guide';
    document.getElementById('infoModalBody').innerHTML = `
      <p><strong class="text-sky-400">1. Calibrate Tempo, Meter &amp; Downbeat (t0):</strong> Adjust <strong>BPM</strong>, <strong>Time Signature</strong> (4/4, 3/4, 6/8), <strong>2-Beat / 4-Beat Mode</strong>, or click the waveform at Beat 1 and press <strong>SET t0</strong> (or nudge <strong>-10ms / +10ms</strong>), then hit <strong>RECALCULATE</strong> to re-align the chord grid.</p>
      <p><strong class="text-sky-400">2. Edit &amp; Export Chord Grid:</strong> Single-click any slot to seek audio. Toggle <strong>EDIT CHORDS</strong> (or double-click a slot) to modify chords—leave blank or enter <code>.</code> for sustained beats, then use <strong>EXTRACT CHORDS</strong> to copy or download for ChordyV.</p>
      <p><strong class="text-amber-300">3. Focus &amp; Stage Modes:</strong> Click the <strong>vertical edge-latch</strong> to collapse into Mini-Dock Rail, or press <strong>F</strong> / <strong>STAGE VIEW</strong> for full-screen chord reading with auto-scroll.</p>
      <p><strong class="text-emerald-400">4. 6-Stem Mixer &amp; 2-Hour Retention:</strong> Switch to <strong>6-Stem &amp; Minus One</strong> to solo/mute instruments. Separated MP3 stems stay available on cloud storage for <strong>2 hours</strong> before automatic deletion.</p>
    `;
    document.getElementById('infoModal').classList.remove('hidden');
  };

  const legalContents = {
  Terms: `
    <p><strong class="text-slate-100">1. Personal &amp; Educational Use:</strong> ChordyV ACE Studio is designed for private practice, music transcription, harmonic study, and arrangement preparation.</p>
    <p><strong class="text-slate-100">2. User Content Responsibility:</strong> You confirm that you hold the necessary rights or permissions for any audio files uploaded. Redistribution or commercial resale of separated stems from copyrighted recordings is prohibited.</p>
    <p><strong class="text-slate-100">3. Service Limits &amp; Credits:</strong> Free Trial (2 credits per Google account) supports tracks up to <strong>4 minutes</strong> (preview stems). Pro Studio credits unlock tracks up to <strong>8 minutes</strong> and full 6-stem + Minus One MP3 downloads.</p>
    <p><strong class="text-slate-100">4. Payment &amp; Pricing Terms:</strong> All scan credits are sold as one-time top-up purchases (not recurring subscriptions) in the currency displayed at checkout. Credits are added to your account immediately after payment confirmation.</p>
    <p><strong class="text-slate-100">5. Refund &amp; Cancellation Policy:</strong> Due to the digital nature of audio processing credits, all completed purchases are <strong>non-refundable</strong> once credits have been delivered or used. Refunds or credit replacements are only considered in the event of a verified technical failure on our end. To request assistance, please contact us within 7 days of the transaction.</p>
    <p><strong class="text-slate-100">6. Merchant Information &amp; Support:</strong> ChordyV ACE Studio is operated from Bandung, Indonesia. For billing, technical, or policy inquiries, please contact <a href="mailto:masprodios.chordyv@gmail.com" class="text-sky-400 hover:text-sky-300 underline">masprodios.chordyv@gmail.com</a>.</p>
    <p><strong class="text-slate-100">7. Governing Law:</strong> These terms are governed by and construed in accordance with the laws of the Republic of Indonesia.</p>
  `,
  Privacy: `
    <p><strong class="text-sky-400">1. Automatic 2-Hour Purge:</strong> Uploaded audio files and separated 6-stem tracks are stored temporarily on cloud processing servers and are <strong>automatically and permanently deleted after 2 hours</strong>.</p>
    <p><strong class="text-sky-400">2. No Model Training:</strong> Your uploaded recordings are processed strictly to generate your chord grid and stems—they are never shared, published, or used to train AI models.</p>
    <p><strong class="text-sky-400">3. Google Sign-In Data:</strong> We only use your Google account email, name, and profile picture to authenticate your studio session and keep your scan credit balance synced.</p>
    <p><strong class="text-sky-400">4. Payment Processing &amp; Security:</strong> We do <strong>not</strong> collect or store your credit/debit card numbers or banking credentials. All payment transactions are processed securely through our third-party payment gateway partner (<strong>Midtrans</strong>).</p>
    <p><strong class="text-sky-400">5. Data Retention &amp; Account Deletion:</strong> In addition to the automatic deletion of uploaded audio files within 2 hours, you may request the deletion of your account data (such as your Google account email and profile) at any time by emailing <a href="mailto:masprodios.chordyv@gmail.com" class="text-sky-400 hover:text-sky-300 underline">masprodios.chordyv@gmail.com</a>.</p>
    <p><strong class="text-sky-400">6. Privacy Contact:</strong> If you have any questions regarding how your data is handled, please reach out to us at <a href="mailto:masprodios.chordyv@gmail.com" class="text-sky-400 hover:text-sky-300 underline">masprodios.chordyv@gmail.com</a>.</p>
  `,
  Support: `
    <p>Need help with <strong class="text-amber-300">credit top-ups</strong>, audio scan issues, or billing inquiries?</p>
    <p class="recessed-well p-3 rounded-lg border border-slate-700/70">
      <span class="block text-[10px] font-mono-tech uppercase text-slate-400 mb-1">Official Support Email</span>
      <a href="mailto:masprodios.chordyv@gmail.com" class="text-sky-400 hover:text-sky-300 font-mono-tech font-bold underline">masprodios.chordyv@gmail.com</a>
    </p>
    <p class="text-[11px] text-slate-400">Tip: Include your <strong>Session ID</strong> (shown at the top of the grid) or your <strong>Google Account Email</strong> when reporting an issue so we can assist you faster.</p>
  `,
};

  document.querySelectorAll('[data-legal]').forEach((btn) => {
    btn.onclick = () => {
      const raw = (btn.dataset.legal || btn.textContent || '').toLowerCase();

      if (raw.includes('term')) {
        document.getElementById('infoModalTitle').textContent = 'Terms of Service';
        document.getElementById('infoModalBody').innerHTML = legalContents.Terms;
      } else if (raw.includes('priv')) {
        document.getElementById('infoModalTitle').textContent = 'Privacy Policy';
        document.getElementById('infoModalBody').innerHTML = legalContents.Privacy;
      } else {
        document.getElementById('infoModalTitle').textContent = 'Studio Support';
        document.getElementById('infoModalBody').innerHTML = legalContents.Support;
      }

      document.getElementById('infoModal').classList.remove('hidden');
    };
  });
  document.getElementById('btnCloseInfo').onclick = () => document.getElementById('infoModal').classList.add('hidden');

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      state.isStageView = !state.isStageView;
      applySidebarLayout();
    } else if (e.code === 'Space') {
      e.preventDefault();
      document.getElementById('playPauseBtn').click();
    }
  });

  window.addEventListener('resize', drawWaveform);
}

// --- MIDTRANS CHECKOUT HANDLER ---
// --- AUTO-DETECT REGION & DUAL PAYMENT HANDLER (MIDTRANS / GLOBAL) ---
const GLOBAL_CHECKOUT_URLS = {
  // Nanti ganti dengan link checkout asli dari Dodo Payments / Lemon Squeezy
  gig: 'https://checkout.chordyv.com/gig-pack',
  producer: 'https://checkout.chordyv.com/producer-pack',
};

function detectIndonesiaRegion() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    return [
      'Asia/Jakarta',
      'Asia/Pontianak',
      'Asia/Makassar',
      'Asia/Ujung_Pandang',
      'Asia/Jayapura',
      'Asia/Bangkok', // Fix umum untuk Windows UTC+7 (Bangkok, Hanoi, Jakarta)
    ].includes(tz);
  } catch {
    return true;
  }
}

// Mode aktif: true = Indonesia (Midtrans), false = Global
let useLocalPayment = detectIndonesiaRegion();

function syncPaymentModeUI() {
  const gigBtn = document.getElementById('btnBuyGigPack');
  const prodBtn = document.getElementById('btnBuyProducerPack');
  const gigSwitch = document.getElementById('btnSwitchGigPack');
  const prodSwitch = document.getElementById('btnSwitchProducerPack');

  if (useLocalPayment) {
    if (gigBtn) gigBtn.textContent = 'TOP-UP 15 CREDITS (QRIS / VA)';
    if (prodBtn) prodBtn.textContent = 'TOP-UP 50 CREDITS (QRIS / VA)';
    if (gigSwitch) gigSwitch.textContent = 'Using an international card? Pay globally';
    if (prodSwitch) prodSwitch.textContent = 'Using an international card? Pay globally';
  } else {
    if (gigBtn) gigBtn.textContent = 'TOP-UP 15 CREDITS (GLOBAL CARD)';
    if (prodBtn) prodBtn.textContent = 'TOP-UP 50 CREDITS (GLOBAL CARD)';
    if (gigSwitch) prodSwitch.textContent = 'In Indonesia? Pay with QRIS / VA';
    if (prodSwitch) prodSwitch.textContent = 'In Indonesia? Pay with QRIS / VA';
  }
}

async function handleBuyPackage(packageId, btnEl) {
  if (!state.idToken) {
    alert('Please sign in with your Google account first before purchasing credits.');
    return;
  }

  const origText = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = 'PREPARING CHECKOUT...';

  // Mode Global: Dodo Payments
  if (!useLocalPayment) {
    try {
      const checkout = await createDodoCheckout(state.idToken, packageId);
      window.location.href = checkout.checkout_url;
    } catch (err) {
      alert(`Checkout Error: ${err.message}`);
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
    return;
  }

  // Mode Lokal: Midtrans Snap
  try {
    const tx = await createTopupTransaction(state.idToken, packageId);
    const snap = await loadMidtransSnapScript(tx.client_key, tx.is_production);

    snap.pay(tx.snap_token, {
      onSuccess: async () => {
        await new Promise((r) => setTimeout(r, 1500));
        await refreshQuotaFromBackend();
        alert('Payment successful! Your credit balance and PRO STUDIO status are now active.');
      },
      onPending: () => {
        alert('Waiting for payment to complete. Your credits will be added automatically once the transaction is settled.');
      },
      onError: () => {
        alert('Payment failed or was canceled.');
      },
      onClose: async () => {
        await refreshQuotaFromBackend();
      },
    });
  } catch (err) {
    alert(`Checkout Error: ${err.message}`);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = origText;
  }
}

document.getElementById('btnBuyGigPack')?.addEventListener('click', (e) => {
  handleBuyPackage('gig', e.currentTarget);
});

document.getElementById('btnBuyProducerPack')?.addEventListener('click', (e) => {
  handleBuyPackage('producer', e.currentTarget);
});

// Fallback manual: ganti mode pembayaran tanpa perlu reload
function togglePaymentRegion() {
  useLocalPayment = !useLocalPayment;
  syncPaymentModeUI();
}

document.getElementById('btnSwitchGigPack')?.addEventListener('click', togglePaymentRegion);
document.getElementById('btnSwitchProducerPack')?.addEventListener('click', togglePaymentRegion);

// --- INIT ---
bindEvents();
initGoogleSignIn();
drawWaveform();
renderChordGrid();
renderStems();
syncPaymentModeUI();
refreshQuotaFromBackend();