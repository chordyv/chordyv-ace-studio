const IGNORED_VALUES = new Set(['', 'N', 'NC', 'NONE', 'NULL', 'UNDEFINED', '.']);

function extractChordLabel(item) {
  if (!item) return '';

  if (typeof item === 'string') {
    const trimmed = item.trim();
    return IGNORED_VALUES.has(trimmed.toUpperCase()) ? '' : trimmed;
  }

  if (typeof item === 'object') {
    // Check common chord property names from Python MIR/ACE engines
    const candidate =
      item.chord ??
      item.label ??
      item.symbol ??
      item.chord_name ??
      item.name ??
      item.harmony ??
      item.display ??
      item.text ??
      item.value;

    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      return IGNORED_VALUES.has(trimmed.toUpperCase()) ? '' : trimmed;
    }

    // Fallback: pick first short chord-like string property in the object
    for (const [k, v] of Object.entries(item)) {
      if (typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 12) {
        const keyLower = k.toLowerCase();
        if (!keyLower.includes('id') && !keyLower.includes('time') && !keyLower.includes('bar')) {
          const trimmed = v.trim();
          return IGNORED_VALUES.has(trimmed.toUpperCase()) ? '' : trimmed;
        }
      }
    }
  }

  return '';
}

function findBarsArray(payload) {
  if (!payload || typeof payload !== 'object') return null;

  const root = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const directKeys = ['bars', 'grid', 'measures', 'progression', 'chart', 'result'];

  for (const key of directKeys) {
    if (Array.isArray(root[key]) && root[key].length > 0) {
      return root[key];
    }
  }
  return null;
}

export function normalizeEngineChords(apiResponse, beatsPerBar = 4) {
  if (apiResponse && Object.keys(apiResponse).length > 0) {
    console.log('[ChordyV ACE Raw Engine JSON]:', apiResponse);
  }

  const rawBars = findBarsArray(apiResponse);
  if (rawBars) {
    return rawBars.map((bar) => {
      const slots = Array.isArray(bar)
        ? bar
        : Array.isArray(bar?.chords)
        ? bar.chords
        : Array.isArray(bar?.beats)
        ? bar.beats
        : Array.isArray(bar?.slots)
        ? bar.slots
        : [bar];

      const normalized = slots.map(extractChordLabel);
      while (normalized.length < 6) normalized.push('');
      return normalized;
    });
  }

  const root = apiResponse?.data && typeof apiResponse.data === 'object' ? apiResponse.data : apiResponse;
  const events = root?.chords || root?.events || root?.beats || [];
  if (Array.isArray(events) && events.length > 0) {
    const bars = [];
    for (let i = 0; i < events.length; i += beatsPerBar) {
      const slice = events.slice(i, i + beatsPerBar).map(extractChordLabel);
      while (slice.length < 6) slice.push('');
      bars.push(slice);
    }
    return bars;
  }

  return [
    ['Bm', '', '', '', '', ''],
    ['F#7', '', '', '', '', ''],
    ['A', '', 'E', '', '', ''],
    ['E', '', '', '', '', ''],
    ['G', '', 'D', '', '', ''],
    ['Em', '', 'F#7', '', '', ''],
    ['Bm', '', '', '', '', ''],
    ['F#7', '', '', '', '', ''],
  ];
}

export function formatChordsToChordyVText({
  trackTitle = 'Track',
  bpm = 120,
  meter = '4/4',
  key = 'C',
  t0 = 0,
  beatMode = 4,
  beatsPerBar = 4,
  barsData = [],
}) {
  const step = beatMode === 2 ? 2 : 1;
  const limit = beatMode === 2 ? 4 : beatsPerBar;
  const barsPerLine = 4;

  // 1. Format isi setiap bar menjadi string beat (misal: "E . . .")
  const formattedBars = barsData.map((bar) => {
    const tokens = [];
    for (let s = 0; s < limit; s += step) {
      const val = (bar[s] || '').trim();
      tokens.push(val === '' ? '.' : val);
    }
    return tokens.join(' ');
  });

  // 2. Hitung lebar maksimum tiap kolom (Kolom 0, 1, 2, 3) agar tanda | sejajar lurus
  const colWidths = [0, 0, 0, 0];
  formattedBars.forEach((barStr, idx) => {
    const col = idx % barsPerLine;
    if (barStr.length > colWidths[col]) {
      colWidths[col] = barStr.length;
    }
  });

  // 3. Susun baris demi baris dengan padding spasi menyesuaikan lebar kolomnya
  const lines = [];
  for (let i = 0; i < formattedBars.length; i += barsPerLine) {
    const chunk = formattedBars.slice(i, i + barsPerLine);
    const paddedCells = chunk.map((barStr, colIdx) =>
      barStr.padEnd(colWidths[colIdx], ' ')
    );
    lines.push(`| ${paddedCells.join(' | ')} |`);
  }

  const header = `[${trackTitle} | ${Number(bpm).toFixed(1)} BPM | ${meter} | Key: ${key} | t0: ${Number(t0).toFixed(2)}s]`;
  return `${header}\n\n${lines.join('\n')}`;
}

export function parseChordyVTextToBars(rawText, currentBars) {
  const barChunks = rawText
    .split('|')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk && !chunk.startsWith('['));

  if (barChunks.length === 0) return currentBars;

  const updated = [...currentBars];
  barChunks.forEach((chunk, idx) => {
    const tokens = chunk.split(/\s+/);
    const newBar = ['', '', '', '', '', ''];
    tokens.forEach((tok, tIdx) => {
      if (tIdx < 6) newBar[tIdx] = tok === '.' ? '' : tok;
    });
    if (idx < updated.length) {
      updated[idx] = newBar;
    } else {
      updated.push(newBar);
    }
  });
  return updated;
}