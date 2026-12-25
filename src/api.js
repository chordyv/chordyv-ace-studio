const API_BASE = import.meta.env.VITE_API_URL || 'https://mulfiethea--chordyv-ace-studio-fastapi-app.us-east.modal.run';

export const GOOGLE_CLIENT_ID = '61933969611-cp1rdv7uouaessk4k0sl4luq0bosmktg.apps.googleusercontent.com';

const TOKEN_STORAGE_KEY = 'chordyv_session_token';
const PROFILE_STORAGE_KEY = 'chordyv_google_profile';

export function getSavedAuth() {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  let profile = null;
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) profile = JSON.parse(raw);
  } catch {
    profile = null;
  }
  return { token, profile };
}

export function saveAuthSession(token, profile) {
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
  if (profile) {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  }
}

export function clearAuthSession() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  localStorage.removeItem(PROFILE_STORAGE_KEY);
  localStorage.removeItem('chordyv_google_id_token');
}

export function decodeJwtPayload(token) {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

export async function exchangeGoogleToken(googleCredential) {
  const res = await fetch(`${API_BASE}/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: googleCredential }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || 'Google sign-in verification failed');
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function fetchCurrentUser(token) {
  const res = await fetch(`${API_BASE}/me`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || 'Failed to verify session');
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function analyzeTrack({ file, token, agreedTerms, beatMode = 4 }) {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('agreed_terms', String(agreedTerms));
  formData.append('beat_mode', String(beatMode));

  const res = await fetch(`${API_BASE}/analyze`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || `Analyze failed (${res.status})`);
    err.status = res.status;
    throw err;
  }

  if (data.status === 'completed' && data.result) {
    return data.result;
  }

  const jobId = data.job_id;
  while (true) {
    await new Promise((r) => setTimeout(r, 3000));
    const pollRes = await fetch(`${API_BASE}/jobs/${encodeURIComponent(jobId)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const pollData = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok) {
      const err = new Error(pollData.detail || `Scan failed (${pollRes.status})`);
      err.status = pollRes.status;
      throw err;
    }
    if (pollData.status === 'completed' && pollData.result) {
      return pollData.result;
    }
  }
}

export async function recalculateChords({ sessionId, bpm, meter, beatMode, t0 }) {
  const res = await fetch(`${API_BASE}/recalculate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId,
      bpm: Number(bpm),
      meter,
      beat_mode: Number(beatMode),
      density: `${Number(beatMode)}beat`,
      t0: Number(t0),
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Recalculate failed (${res.status})`);
  }
  return data;
}

export function getStemStreamUrl(sessionId, stemName, token, download = false) {
  const params = new URLSearchParams({
    token: token || '',
    download: download ? '1' : '0',
  });
  return `${API_BASE}/stems/${encodeURIComponent(sessionId)}/${encodeURIComponent(stemName)}.mp3?${params.toString()}`;
}
export async function createTopupTransaction(token, packageId) {
  const res = await fetch(`${API_BASE}/billing/create-transaction`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ package_id: packageId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Failed to create payment (${res.status})`);
  }
  return data;
}

export function loadMidtransSnapScript(clientKey, isProduction = false) {
  return new Promise((resolve, reject) => {
    if (window.snap) {
      resolve(window.snap);
      return;
    }
    const existing = document.getElementById('midtrans-snap-script');
    if (existing) {
      existing.addEventListener('load', () => resolve(window.snap));
      return;
    }
    const script = document.createElement('script');
    script.id = 'midtrans-snap-script';
    script.src = isProduction
      ? 'https://app.midtrans.com/snap/snap.js'
      : 'https://app.sandbox.midtrans.com/snap/snap.js';
    script.setAttribute('data-client-key', clientKey);
    script.onload = () => resolve(window.snap);
    script.onerror = () => reject(new Error('Failed to load Midtrans payment popup.'));
    document.head.appendChild(script);
  });
}

export async function createDodoCheckout(token, packageId) {
  const res = await fetch(`${API_BASE}/billing/dodo/create-checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ package_id: packageId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Failed to create global checkout (${res.status})`);
  }
  return data;
}