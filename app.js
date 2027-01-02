let words = JSON.parse(localStorage.getItem('vocabWords')) || [];
let currentTab = 'learning';
let fileSha = null;
let currentAudioPlayer = null;
let highlightedWordId = null;
const runtimeCache = {};
const pinnedVisibleIds = new Set();

let lastDeleted = null;
let undoTimer = null;

let syncDebounceTimer = null;
let errorDelayTimer = null;
let isPushing = false;
let hasPendingPush = false;
let hasUnsyncedChanges = false;
let isFilePickerOpen = false;

let currentPage = 0;

function getRowsPerPage() {
  const availableHeight = window.innerHeight - 225;
  const rowHeight = window.innerWidth <= 640 ? 30 : 34;
  return Math.max(5, Math.min(12, Math.floor(availableHeight / rowHeight)));
}

function formatWord(str) {
  const clean = str
    .replace(/[^a-zA-Z\s'-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
}

function deduplicateWords(list) {
  const seen = new Set();
  const unique = [];
  for (const item of list) {
    const formatted = formatWord(item.word);
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push({
        id: item.id || (Date.now() + Math.random()),
        word: formatted,
        rating: item.rating || 0,
        done: !!item.done
      });
    }
  }
  return unique;
}

function getGoogleSearchUrl(word) {
  const url = new URL('https://google.com');
  url.searchParams.set('q', word.toLowerCase() + ' meaning and pronunciation');
  return url.toString();
}

function detectRepoFromUrl() {
  const host = window.location.hostname;
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  if (host.endsWith('.github.io')) {
    const user = host.replace('.github.io', '');
    return {
      owner: user,
      repo: pathParts[0] || (user + '.github.io')
    };
  }
  return { owner: '', repo: '' };
}

const detected = detectRepoFromUrl();
const savedConfig = JSON.parse(localStorage.getItem('ghVocabConfig')) || {};
const ghConfig = {
  owner: savedConfig.owner || detected.owner,
  repo: savedConfig.repo || detected.repo,
  token: savedConfig.token || ''
};

document.getElementById('ghOwner').value = ghConfig.owner;
document.getElementById('ghRepo').value = ghConfig.repo;
document.getElementById('ghToken').value = ghConfig.token;

function getGitHubApiUrl() {
  return 'https://github.com' + ghConfig.owner + '/' + ghConfig.repo + '/contents/vocab.json';
}

function scheduleError(text, openPanel = false, immediate = false) {
  if (isFilePickerOpen) return;
  if (errorDelayTimer) clearTimeout(errorDelayTimer);

  const displayFn = function() {
    if (isFilePickerOpen) return;
    const el = document.getElementById('syncStatus');
    el.textContent = text;
    el.className = 'status-badge status-error';
    if (openPanel) {
      document.getElementById('settingsPanel').classList.add('open');
    }
  };

  if (immediate) {
    displayFn();
  } else {
    errorDelayTimer = setTimeout(displayFn, 5000);
  }
}

function clearError() {
  if (errorDelayTimer) {
    clearTimeout(errorDelayTimer);
    errorDelayTimer = null;
  }
  const el = document.getElementById('syncStatus');
  el.textContent = '';
  el.className = 'status-badge';
  document.getElementById('settingsPanel').classList.remove('open');
}

async function saveSettings() {
  ghConfig.owner = document.getElementById('ghOwner').value.trim();
  ghConfig.repo = document.getElementById('ghRepo').value.trim();
  ghConfig.token = document.getElementById('ghToken').value.trim();
  localStorage.setItem('ghVocabConfig', JSON.stringify(ghConfig));
  clearError();

  if (words.length > 0 && !fileSha) {
    await pullFromGitHub(true);
  } else {
    await pullFromGitHub(false);
  }
}

async function fetchWithMobileRetry(url, options = {}) {
  try {
    return await fetch(url, options);
  } catch (err) {
    await new Promise(function(resolve) { setTimeout(resolve, 1500); });
    return await fetch(url, options);
  }
}

async function pullFromGitHub(pushLocalAfter = false) {
  if (!ghConfig.owner || !ghConfig.repo || isFilePickerOpen) return;

  const headers = { 'Accept': 'application/vnd.github.v3+json' };
  if (ghConfig.token) {
    headers['Authorization'] = 'Bearer ' + ghConfig.token;
  }

  try {
    const res = await fetchWithMobileRetry(getGitHubApiUrl(), { headers, cache: 'no-store' });

    if (res.status === 404) {
      if (ghConfig.token && words.length > 0) {
        queueGitHubSync(true);
      }
      return;
    }
    if (!res.ok) {
      throw new Error('HTTP ' + res.status);
    }

    const data = await res.json();
    fileSha = data.sha;
    const decodedContent = decodeURIComponent(escape(atob(data.content.replace(/\n/g, ''))));
    const rawRemote = JSON.parse(decodedContent);
    const remoteWords = deduplicateWords(rawRemote);
    const hadRemoteDuplicates = remoteWords.length < rawRemote.length;

    if (pushLocalAfter) {
      const existingKeys = new Set(remoteWords.map(w => w.word.toLowerCase()));
      const newLocal = words.filter(w => !existingKeys.has(w.word.toLowerCase()));
      words = deduplicateWords([...newLocal, ...remoteWords]);
      queueGitHubSync(true);
    } else {
      words = remoteWords;
      localStorage.setItem('vocabWords', JSON.stringify(words));
      renderTable();
      if (hadRemoteDuplicates && ghConfig.token) {
        queueGitHubSync(true);
      }
    }
    hasUnsyncedChanges = false;
    clearError();
  } catch (err) {
    if (isFilePickerOpen) return;
    console.error('Pull Error:', err);
    scheduleError('Sync Error (' + err.message + ')', true, false);
  }
}

function queueGitHubSync(immediate = false) {
  words = deduplicateWords(words);
  hasUnsyncedChanges = true;
  localStorage.setItem('vocabWords', JSON.stringify(words));
  renderTable();

  if (isFilePickerOpen) return;

  if (!ghConfig.token) {
    scheduleError('Token required to save to GitHub', true, true);
    return;
  }

  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(function() {
    executeQueuedPush();
  }, immediate ? 0 : 1200);
}

async function executeQueuedPush() {
  if (isFilePickerOpen) {
    hasPendingPush = true;
    return;
  }
  if (isPushing) {
    hasPendingPush = true;
    return;
  }

  isPushing = true;
  hasPendingPush = false;

  const jsonString = JSON.stringify(words, null, 2);
  const base64Content = btoa(unescape(encodeURIComponent(jsonString)));

  const body = {
    message: 'Update vocabulary list (' + new Date().toLocaleTimeString() + ')',
    content: base64Content
  };
  if (fileSha) body.sha = fileSha;

  try {
    const res = await fetchWithMobileRetry(getGitHubApiUrl(), {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + ghConfig.token,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (res.status === 409) {
      const latestRes = await fetchWithMobileRetry(getGitHubApiUrl(), {
        headers: {
          'Authorization': 'Bearer ' + ghConfig.token,
          'Accept': 'application/vnd.github.v3+json'
        },
        cache: 'no-store'
      });
      if (latestRes.ok) {
        const latestData = await latestRes.json();
        fileSha = latestData.sha;
        hasPendingPush = true;
      } else {
        throw new Error('HTTP 409');
      }
    } else if (!res.ok) {
      throw new Error('HTTP ' + res.status);
    } else {
      const data = await res.json();
      fileSha = data.content.sha;
      hasUnsyncedChanges = false;
      clearError();
    }
  } catch (err) {
    if (isFilePickerOpen) return;
    console.error('Push Error:', err);
    scheduleError('Sync Error (' + err.message + ')', true, false);
  } finally {
    isPushing = false;
    if (hasPendingPush && !isFilePickerOpen) {
      executeQueuedPush();
    }
  }
}

window.addEventListener('focus', function() {
  if (isFilePickerOpen) {
    setTimeout(function() {
      isFilePickerOpen = false;
      if (hasUnsyncedChanges && ghConfig.token) {
        executeQueuedPush();
      }
    }, 600);
  }
});

window.addEventListener('online', function() {
  if (hasUnsyncedChanges && ghConfig.token && !isFilePickerOpen) {
    executeQueuedPush();
  }
});

window.addEventListener('beforeunload', function(e) {
  if ((isPushing || hasUnsyncedChanges) && ghConfig.token) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('storage', function(e) {
  if (e.key === 'vocabWords' && e.newValue) {
    words = deduplicateWords(JSON.parse(e.newValue));
    renderTable();
  }
});

function scrollToTableTop() {
  const tableEl = document.getElementById('tableWrapper');
  if (tableEl) {
    tableEl.scrollTop = 0;
    tableEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function onUnifiedInput() {
  const input = document.getElementById('wordInput');
  const clearBtn = document.getElementById('clearInputBtn');
  clearBtn.style.display = input.value.length > 0 ? 'inline-block' : 'none';
  pinnedVisibleIds.clear();
  currentPage = 0;
  renderTable();
}

function clearUnifiedInput() {
  const input = document.getElementById('wordInput');
  input.value = '';
  document.getElementById('clearInputBtn').style.display = 'none';
  hideNotice();
  resetPageAndRender();
  input.focus();
}

function resetPageAndRender() {
  pinnedVisibleIds.clear();
  currentPage = 0;
  renderTable();
}

function switchTab(tab) {
  pinnedVisibleIds.clear();
  currentTab = tab;
  currentPage = 0;
  document.getElementById('tabLearning').classList.toggle('active', tab === 'learning');
  document.getElementById('tabCompleted').classList.toggle('active', tab === 'completed');
  renderTable();
}

function nextPage() {
  currentPage += 1;
  renderTable();
  scrollToTableTop();
}

function prevPage() {
  currentPage = Math.max(0, currentPage - 1);
  renderTable();
  scrollToTableTop();
}

function showNotice(html, isInfo = false) {
  const bar = document.getElementById('noticeBar');
  bar.className = 'notice-bar open' + (isInfo ? ' info' : '');
  bar.innerHTML = html + ' <button class="notice-dismiss" onclick="hideNotice()" title="Dismiss">✕</button>';
}

function hideNotice() {
  const bar = document.getElementById('noticeBar');
  bar.className = 'notice-bar';
  bar.innerHTML = '';
}

function locateExistingWord(id) {
  hideNotice();
  const target = words.find(w => w.id === id);
  if (!target) return;

  document.getElementById('wordInput').value = '';
  document.getElementById('clearInputBtn').style.display = 'none';
  document.getElementById('ratingFilter').value = 'all';
  pinnedVisibleIds.clear();

  const targetTab = target.done ? 'completed' : 'learning';
  currentTab = targetTab;
  document.getElementById('tabLearning').classList.toggle('active', targetTab === 'learning');
  document.getElementById('tabCompleted').classList.toggle('active', targetTab === 'completed');

  const tabList = words.filter(w => !!w.done === !!target.done);
  const indexInTab = tabList.findIndex(w => w.id === id);
  const pageSize = getRowsPerPage();
  currentPage = indexInTab >= 0 ? Math.floor(indexInTab / pageSize) : 0;

  highlightedWordId = id;
  renderTable();
  scrollToTableTop();
  setTimeout(function() { highlightedWordId = null; }, 2000);
}

function moveExistingToLearn(id) {
  hideNotice();
  const target = words.find(w => w.id === id);
  if (!target) return;
  document.getElementById('wordInput').value = '';
  document.getElementById('clearInputBtn').style.display = 'none';
  target.done = false;
  words = [target, ...words.filter(w => w.id !== id)];
  highlightedWordId = id;
  switchTab('learning');
  queueGitHubSync(false);
  setTimeout(function() { highlightedWordId = null; }, 2000);
}

async function fetchSpellingSuggestions(wrongWord) {
  try {
    const res = await fetchWithMobileRetry('https://datamuse.com' + encodeURIComponent(wrongWord) + '&max=6');
    if (!res.ok) return [];
    const list = await res.json();
    const existingKeys = new Set(words.map(w => w.word.toLowerCase()));
    return list
      .map(item => formatWord(item.word))
      .filter(w => w && w.toLowerCase() !== wrongWord.toLowerCase() && !existingKeys.has(w.toLowerCase()))
      .slice(0, 5);
  } catch (e) {
    return [];
  }
}

async function fetchWordDetailsLive(word) {
  const key = word.toLowerCase();
  if (runtimeCache[key]) return runtimeCache[key];

  const result = {
    phonetic: '',
    audioUS: '',
    audioUK: '',
    meanings: [],
    examples: []
  };

  try {
    const res = await fetchWithMobileRetry('https://dictionaryapi.dev' + encodeURIComponent(key));
    if (res.ok) {
      const entries = await res.json();
      for (const entry of entries) {
        if (!result.phonetic && entry.phonetic) result.phonetic = entry.phonetic;
        if (entry.phonetics) {
          for (const p of entry.phonetics) {
            if (!result.phonetic && p.text) result.phonetic = p.text;
            if (p.audio) {
              const url = p.audio.startsWith('//') ? 'https:' + p.audio : p.audio;
              if (url.includes('-us.') || url.includes('_us_')) {
                if (!result.audioUS) result.audioUS = url;
              } else if (url.includes('-uk.') || url.includes('-gb.') || url.includes('_gb_')) {
                if (!result.audioUK) result.audioUK = url;
              } else if (!result.audioUS) {
                result.audioUS = url;
              }
            }
          }
        }
        if (entry.meanings) {
          for (const m of entry.meanings) {
            for (const d of m.definitions) {
              if (result.meanings.length < 4) {
                result.meanings.push({ pos: m.partOfSpeech, def: d.definition });
              }
              if (d.example && result.examples.length < 3 && !result.examples.includes(d.example)) {
                result.examples.push(d.example);
              }
            }
          }
        }
      }
    }
  } catch (e) {}

  if (result.meanings.length === 0) {
    try {
      const dmRes = await fetchWithMobileRetry('https://datamuse.com' + encodeURIComponent(key) + '&md=d&max=1');
      if (dmRes.ok) {
        const dmData = await dmRes.json();
        if (dmData[0] && dmData[0].defs) {
          dmData[0].defs.slice(0, 4).forEach(function(rawDef) {
            const parts = rawDef.split('\t');
            result.meanings.push({ pos: parts[0] || 'def', def: parts[1] || rawDef });
          });
        }
      }
    } catch (e) {}
  }

  if (result.examples.length < 2) {
    try {
      const tatUrl = 'https://tatoeba.org' + encodeURIComponent(key) + '&sort=relevance';
      const tatRes = await fetchWithMobileRetry(tatUrl);
      if (tatRes.ok) {
        const tatData = await tatRes.json();
        if (tatData.results) {
          for (const item of tatData.results) {
            if (item.text && item.text.length <= 160 && !result.examples.includes(item.text)) {
              result.examples.push(item.text);
              if (result.examples.length >= 3) break;
            }
          }
        }
      }
    } catch (e) {}
  }

  runtimeCache[key] = result;
  return result;
}

function triggerFileUpload() {
  isFilePickerOpen = true;
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  if (errorDelayTimer) clearTimeout(errorDelayTimer);
  const fileInput = document.getElementById('wordFileInput');
  fileInput.value = '';
  fileInput.click();
}

async function handleFileUpload(event) {
  isFilePickerOpen = false;
  const file = event.target.files && event.target.files[0];
  if (!file) {
    if (hasUnsyncedChanges && ghConfig.token) executeQueuedPush();
    return;
  }

  // Give mobile network 400ms to wake back up after file dialog closes
  await new Promise(function(resolve) { setTimeout(resolve, 400); });

  const fileBtn = document.getElementById('fileBtn');
  const addBtn = document.getElementById('addBtn');
  fileBtn.disabled = true;
  addBtn.disabled = true;
  fileBtn.textContent = 'Reading...';
  hideNotice();

  try {
    const content = await file.text();
    const rawTokens = content.split(/[\r\n,]+/);

    const existingKeys = new Set(words.map(w => w.word.toLowerCase()));
    const seenInFile = new Set();
    const candidates = [];
    let duplicateCount = 0;

    for (const token of rawTokens) {
      const formatted = formatWord(token);
      if (!formatted) continue;
      const key = formatted.toLowerCase();

      if (existingKeys.has(key) || seenInFile.has(key)) {
        duplicateCount++;
        continue;
      }
      seenInFile.add(key);
      candidates.push(formatted);
    }

    if (candidates.length === 0) {
      const msg = duplicateCount > 0
        ? 'ℹ️ All <strong>' + duplicateCount + '</strong> valid words in <strong>' + file.name + '</strong> are already in your list.'
        : '⚠️ No valid words found in <strong>' + file.name + '</strong>. Make sure words are separated by commas or new lines.';
      showNotice(msg, duplicateCount > 0);
      fileBtn.disabled = false;
      addBtn.disabled = false;
      fileBtn.textContent = '📄 Add from File';
      return;
    }

    const validNewWords = [];
    const invalidWords = [];
    const BATCH_SIZE = 5;

    for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
      const batch = candidates.slice(i, i + BATCH_SIZE);
      fileBtn.textContent = 'Checking ' + Math.min(i + BATCH_SIZE, candidates.length) + '/' + candidates.length + '...';

      const results = await Promise.all(
        batch.map(async function(w) {
          const details = await fetchWordDetailsLive(w);
          return { word: w, valid: details.meanings.length > 0 };
        })
      );

      for (const r of results) {
        if (r.valid) {
          validNewWords.push(r.word);
        } else {
          invalidWords.push(r.word);
        }
      }
    }

    if (validNewWords.length > 0) {
      const now = Date.now();
      const entriesToAdd = validNewWords.map(function(w, idx) {
        return {
          id: now + idx + Math.random(),
          word: w,
          rating: 0,
          done: false
        };
      });

      document.getElementById('wordInput').value = '';
      document.getElementById('clearInputBtn').style.display = 'none';
      words = [...entriesToAdd, ...words];
      highlightedWordId = entriesToAdd[0].id;
      switchTab('learning');
      queueGitHubSync(false);
      setTimeout(function() { highlightedWordId = null; }, 2000);
    }

    const parts = [];
    if (validNewWords.length > 0) {
      parts.push('✅ Added <strong>' + validNewWords.length + '</strong> word' + (validNewWords.length === 1 ? '' : 's') + ' from <strong>' + file.name + '</strong>');
    }
    if (duplicateCount > 0) {
      parts.push('skipped <strong>' + duplicateCount + '</strong> duplicate' + (duplicateCount === 1 ? '' : 's'));
    }
    if (invalidWords.length > 0) {
      const sample = invalidWords.slice(0, 4).join(', ') + (invalidWords.length > 4 ? '...' : '');
      parts.push('ignored <strong>' + invalidWords.length + '</strong> unrecognized (' + sample + ')');
    }

    showNotice('<span>' + parts.join(' • ') + '</span>', validNewWords.length > 0);
  } catch (err) {
    scheduleError('Failed to read or import file', false, false);
  } finally {
    fileBtn.disabled = false;
    addBtn.disabled = false;
    fileBtn.textContent = '📄 Add from File';
  }
}

async function addWord(overrideWord = null) {
  const input = document.getElementById('wordInput');
  const clearBtn = document.getElementById('clearInputBtn');
  const btn = document.getElementById('addBtn');
  const rawText = overrideWord !== null ? overrideWord : input.value;
  const formattedWord = formatWord(rawText);
  if (!formattedWord) return;

  const existing = words.find(w => w.word.toLowerCase() === formattedWord.toLowerCase());
  if (existing) {
    locateExistingWord(existing.id);
    if (existing.done) {
      showNotice(
        '<span>ℹ️ <strong>"' + existing.word + '"</strong> is in your <strong>Completed Words</strong> list.</span> ' +
        '<button class="suggestion-chip" onclick="moveExistingToLearn(' + existing.id + ')">↩ Move Back to Learn</button>',
        true
      );
    }
    return;
  }

  if (overrideWord === null) {
    input.value = '';
    clearBtn.style.display = 'none';
  }
  hideNotice();
  btn.disabled = true;
  btn.textContent = '...';

  try {
    const details = await fetchWordDetailsLive(formattedWord);

    if (details.meanings.length === 0) {
      const suggestions = await fetchSpellingSuggestions(formattedWord);
      if (suggestions.length > 0) {
        const chips = suggestions
          .map(s => '<button class="suggestion-chip" onclick="addWord(\'' + s.replace(/'/g, "\\'") + '\')">' + s + '</button>')
          .join(' ');
        showNotice('<span>⚠️ <strong>"' + formattedWord + '"</strong> not found. Did you mean:</span> ' + chips, false);
      } else {
        showNotice('<span>⚠️ <strong>"' + formattedWord + '"</strong> not found in dictionary.</span>', false);
      }
      btn.disabled = false;
      btn.textContent = '+ Add';
      renderTable();
      return;
    }

    if (words.some(w => w.word.toLowerCase() === formattedWord.toLowerCase())) {
      btn.disabled = false;
      btn.textContent = '+ Add';
      return;
    }

    const newId = Date.now() + Math.random();
    words.unshift({
      id: newId,
      word: formattedWord,
      rating: 0,
      done: false
    });

    input.value = '';
    clearBtn.style.display = 'none';
    highlightedWordId = newId;
    btn.disabled = false;
    btn.textContent = '+ Add';
    switchTab('learning');
    queueGitHubSync(false);
    setTimeout(function() { highlightedWordId = null; }, 2000);
  } catch (err) {
    scheduleError('Lookup failed (check internet connection)', false, false);
    btn.disabled = false;
    btn.textContent = '+ Add';
  }
}

async function playPronunciation(wordText, accent) {
  if (currentAudioPlayer) {
    currentAudioPlayer.pause();
    currentAudioPlayer = null;
  }
  window.speechSynthesis.cancel();

  const details = await fetchWordDetailsLive(wordText);
  const audioUrl = accent === 'en-US' ? details.audioUS : details.audioUK;

  if (audioUrl) {
    currentAudioPlayer = new Audio(audioUrl);
    currentAudioPlayer.play().catch(function() { speakFallback(wordText, accent); });
  } else {
    speakFallback(wordText, accent);
  }
}

function speakFallback(text, accent) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = accent;
  const voices = window.speechSynthesis.getVoices();
  const matchedVoice = voices.find(v => v.lang.replace('_', '-') === accent);
  if (matchedVoice) utterance.voice = matchedVoice;
  window.speechSynthesis.speak(utterance);
}

if (typeof window.speechSynthesis !== 'undefined') {
  window.speechSynthesis.onvoiceschanged = function() { window.speechSynthesis.getVoices(); };
}

async function openWordModal(id) {
  const item = words.find(w => w.id === id);
  if (!item) return;
  const safeWord = item.word.replace(/'/g, "\\'");

  document.getElementById('modalWordTitle').textContent = item.word;
  document.getElementById('modalIpa').textContent = '';
  document.getElementById('modalAudioBtns').innerHTML =
    '<button class="btn-audio" onclick="playPronunciation(\'' + safeWord + '\', \'en-US\')">🔊 US</button>' +
    '<button class="btn-audio" onclick="playPronunciation(\'' + safeWord + '\', \'en-GB\')">🔊 UK</button>' +
    '<a class="google-link" href="' + getGoogleSearchUrl(item.word) + '" target="_blank" rel="noopener noreferrer" title="Search meaning & pronunciation on Google">Google ↗</a>';

  document.getElementById('modalBodyContent').innerHTML = '<div class="loading-spinner">Fetching live meaning & usage examples...</div>';
  document.getElementById('wordModal').classList.add('open');

  const details = await fetchWordDetailsLive(item.word);
  document.getElementById('modalIpa').textContent = details.phonetic || '';

  const meaningsHTML = details.meanings.length > 0
    ? '<ul class="meaning-list">' + details.meanings.map(m => '<li><span class="pos-tag">(' + m.pos + ')</span> ' + m.def + '</li>').join('') + '</ul>'
    : '<div style="color:#64748b;font-size:13.5px;">No definition found online.</div>';

  const examplesHTML = details.examples.length > 0
    ? '<div class="usage-list">' + details.examples.map(ex => '<div class="usage-item">"' + ex + '"</div>').join('') + '</div>'
    : '<div style="color:#64748b;font-size:13.5px;">No usage sentences returned for this word.</div>';

  document.getElementById('modalBodyContent').innerHTML =
    '<div class="modal-section"><div class="modal-label">Meanings</div>' + meaningsHTML + '</div>' +
    '<div class="modal-section" style="margin-bottom:0;"><div class="modal-label">Usage Examples</div>' + examplesHTML + '</div>';
}

function closeModal() {
  document.getElementById('wordModal').classList.remove('open');
}

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') closeModal();
});

function setRating(id, ratingValue) {
  const item = words.find(w => w.id === id);
  if (item) {
    pinnedVisibleIds.add(id);
    item.rating = ratingValue;
    queueGitHubSync(false);
  }
}

function clearRating(id) {
  const item = words.find(w => w.id === id);
  if (item) {
    pinnedVisibleIds.add(id);
    item.rating = 0;
    queueGitHubSync(false);
  }
}

function toggleDone(id) {
  const item = words.find(w => w.id === id);
  if (item) {
    pinnedVisibleIds.delete(id);
    item.done = !item.done;
    queueGitHubSync(false);
  }
}

function deleteWord(id) {
  const idx = words.findIndex(w => w.id === id);
  if (idx === -1) return;

  lastDeleted = { item: { ...words[idx] }, index: idx };
  pinnedVisibleIds.delete(id);
  words.splice(idx, 1);
  queueGitHubSync(false);

  const toast = document.getElementById('undoToast');
  document.getElementById('undoText').textContent = 'Removed "' + lastDeleted.item.word + '"';
  toast.classList.add('open');
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = setTimeout(function() {
    toast.classList.remove('open');
    lastDeleted = null;
  }, 5000);
}

function undoDelete() {
  if (!lastDeleted) return;
  if (undoTimer) clearTimeout(undoTimer);
  document.getElementById('undoToast').classList.remove('open');

  if (!words.some(w => w.word.toLowerCase() === lastDeleted.item.word.toLowerCase())) {
    const restoreIdx = Math.min(lastDeleted.index, words.length);
    words.splice(restoreIdx, 0, lastDeleted.item);
    highlightedWordId = lastDeleted.item.id;
    queueGitHubSync(false);
    setTimeout(function() { highlightedWordId = null; }, 2000);
  }
  lastDeleted = null;
}

function renderStarsHTML(item) {
  const current = item.rating || 0;
  let html = '<div class="rating-wrap"><div class="stars" title="Rate this word">';
  for (let i = 1; i <= 5; i++) {
    const cls = i <= current ? 'star-filled' : 'star-empty';
    html += '<span class="' + cls + '" onclick="setRating(' + item.id + ', ' + i + ')">★</span>';
  }
  html += '</div>';
  if (current > 0) {
    html += '<button class="btn-clear-rating" onclick="clearRating(' + item.id + ')" title="Clear rating">×</button>';
  }
  html += '</div>';
  return html;
}

function updateRatingFilterOptions(tabWords) {
  const select = document.getElementById('ratingFilter');
  const prevValue = select.value || 'all';

  const presentRatings = new Set(tabWords.map(w => w.rating || 0));
  const hasAnyRated = [1, 2, 3, 4, 5].some(r => presentRatings.has(r));

  if (!hasAnyRated) {
    select.innerHTML = '';
    select.value = 'all';
    select.style.display = 'none';
    return 'all';
  }

  const starLabels = {
    5: '★★★★★ (5)',
    4: '★★★★☆ (4)',
    3: '★★★☆☆ (3)',
    2: '★★☆☆☆ (2)',
    1: '★☆☆☆☆ (1)'
  };

  let optionsHTML = '<option value="all">All Ratings</option>';
  [5, 4, 3, 2, 1].forEach(function(r) {
    if (presentRatings.has(r)) {
      optionsHTML += '<option value="' + r + '">' + starLabels[r] + '</option>';
    }
  });
  if (presentRatings.has(0)) {
    optionsHTML += '<option value="0">Unrated</option>';
  }

  select.innerHTML = optionsHTML;
  select.style.display = '';

  if (prevValue === 'all' || presentRatings.has(parseInt(prevValue, 10))) {
    select.value = prevValue;
  } else {
    select.value = 'all';
  }
  return select.value;
}

function renderPagination(totalFiltered, endIdx) {
  const bar = document.getElementById('paginationBar');
  const hasPrev = currentPage > 0;
  const hasNext = endIdx < totalFiltered;

  if (!hasPrev && !hasNext) {
    bar.classList.remove('visible');
    bar.innerHTML = '';
    return;
  }

  let buttonsHTML = '';
  if (hasPrev) {
    buttonsHTML += '<button class="btn-page" onclick="prevPage()">← Less</button>';
  }
  if (hasNext) {
    buttonsHTML += '<button class="btn-page" onclick="nextPage()">More →</button>';
  }

  bar.innerHTML =
    '<div class="page-buttons">' + buttonsHTML + '</div>' +
    '<span class="page-info">Showing ' + endIdx + ' of ' + totalFiltered + '</span>';
  bar.classList.add('visible');
}

function renderTable() {
  const toLearn = words.filter(w => !w.done);
  const completed = words.filter(w => w.done);
  const isMobile = window.innerWidth <= 640;

  document.getElementById('thAudio').textContent = isMobile ? 'Audio' : 'Pronunciation';
  document.getElementById('learnCount').textContent = toLearn.length;
  document.getElementById('doneCount').textContent = completed.length;
  document.getElementById('statsText').textContent =
    'Total: ' + words.length + ' | Learning: ' + toLearn.length + ' | Completed: ' + completed.length;

  const tabWords = currentTab === 'learning' ? toLearn : completed;
  const ratingVal = updateRatingFilterOptions(tabWords);

  let filtered = tabWords;

  const query = document.getElementById('wordInput').value.trim().toLowerCase();
  if (query) {
    filtered = filtered.filter(w => w.word.toLowerCase().includes(query));
  }

  if (ratingVal && ratingVal !== 'all') {
    const targetRating = parseInt(ratingVal, 10);
    filtered = filtered.filter(function(w) {
      if (pinnedVisibleIds.has(w.id)) return true;
      return (w.rating || 0) === targetRating;
    });
  }

  const tbody = document.getElementById('tableBody');
  if (filtered.length === 0) {
    const emptyMsg = query
      ? 'No matching word in this tab — press <strong>Enter</strong> or click <strong>+ Add</strong> to add it.'
      : 'No words match your current filter.';
    tbody.innerHTML = '<tr><td colspan="4" class="empty-state">' + emptyMsg + '</td></tr>';
    renderPagination(0, 0);
    return;
  }

  const pageSize = getRowsPerPage();
  const maxPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  if (currentPage > maxPage) currentPage = maxPage;

  const startIdx = currentPage * pageSize;
  const endIdx = Math.min(filtered.length, startIdx + pageSize);
  const visibleItems = filtered.slice(startIdx, endIdx);

  renderPagination(filtered.length, endIdx);

  tbody.innerHTML = visibleItems.map(function(item) {
    const safeWord = item.word.replace(/'/g, "\\'");
    const doneLabel = item.done
      ? (isMobile ? '↩' : '↩ Move to Learn')
      : (isMobile ? '✓' : '✓ Mark Done');
    const usLabel = isMobile ? '🔊🇺🇸' : '🔊 US';
    const ukLabel = isMobile ? '🔊🇬🇧' : '🔊 UK';
    const rowClass = item.id === highlightedWordId ? ' class="highlight-row"' : '';

    return (
      '<tr' + rowClass + '>' +
        '<td>' +
          '<div class="word-cell-flex">' +
            '<span class="word-link" onclick="openWordModal(' + item.id + ')" title="Click for meaning & usage">' + item.word + '</span>' +
            '<a class="google-link" href="' + getGoogleSearchUrl(item.word) + '" target="_blank" rel="noopener noreferrer" title="Search meaning & pronunciation on Google">' + (isMobile ? 'G↗' : 'Google ↗') + '</a>' +
          '</div>' +
        '</td>' +
        '<td>' +
          '<div class="audio-group">' +
            '<button class="btn-audio" onclick="playPronunciation(\'' + safeWord + '\', \'en-US\')" title="American Pronunciation">' + usLabel + '</button>' +
            '<button class="btn-audio" onclick="playPronunciation(\'' + safeWord + '\', \'en-GB\')" title="British Pronunciation">' + ukLabel + '</button>' +
          '</div>' +
        '</td>' +
        '<td>' + renderStarsHTML(item) + '</td>' +
        '<td class="actions-cell">' +
          '<div class="action-group">' +
            '<button class="pill-status ' + (item.done ? 'pill-done' : 'pill-learn') + '" onclick="toggleDone(' + item.id + ')" title="' + (item.done ? 'Move to Learn' : 'Mark Done') + '">' + doneLabel + '</button>' +
            '<button class="btn-icon btn-del" onclick="deleteWord(' + item.id + ')" title="Delete">✕</button>' +
          '</div>' +
        '</td>' +
      '</tr>'
    );
  }).join('');
}

window.addEventListener('resize', function() { renderTable(); });

words = deduplicateWords(words);
renderTable();
pullFromGitHub();
