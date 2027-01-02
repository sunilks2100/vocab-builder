let fileSha = null;
let suffixFileSha = null;
let usageFileSha = null;
let syncDebounceTimer = null;
let errorDelayTimer = null;
let isPushing = false;
let hasPendingPush = false;
let hasUnsyncedChanges = false;
let pendingNoteSync = null;
let isFilePickerOpen = false;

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

function isExactAdminUrl() {
  const search = window.location.search.trim();
  const hash = window.location.hash.trim();
  return search === '?admin' || hash === '#admin';
}

const detected = detectRepoFromUrl();
const savedConfig = JSON.parse(localStorage.getItem('ghVocabConfig')) || {};
const ghConfig = {
  owner: savedConfig.owner || detected.owner,
  repo: savedConfig.repo || detected.repo,
  token: savedConfig.token || ''
};

function hasAdminToken() {
  return Boolean(ghConfig.token && ghConfig.token.trim().length > 0);
}

function isWriteModeEnabled() {
  return hasAdminToken() || isExactAdminUrl();
}

function applyAccessModeUI() {
  const writeEnabled = isWriteModeEnabled();
  document.body.classList.toggle('guest-mode', !writeEnabled);

  const input = document.getElementById('wordInput');
  if (input) {
    input.placeholder = writeEnabled ? 'Search or add word...' : 'Search word...';
  }
}

document.getElementById('ghOwner').value = ghConfig.owner;
document.getElementById('ghRepo').value = ghConfig.repo;
document.getElementById('ghToken').value = ghConfig.token;
applyAccessModeUI();

function getGitHubApiUrl(filename) {
  const host = ['api', 'github', 'com'].join('.');
  const target = filename || 'vocab.json';
  return 'https://' + host + '/repos/' + ghConfig.owner + '/' + ghConfig.repo + '/contents/' + target;
}

function promptForTokenToSave() {
  const panel = document.getElementById('settingsPanel');
  panel.classList.add('open');
  const el = document.getElementById('syncStatus');
  el.textContent = 'Enter token to save changes';
  el.className = 'status-badge status-error';
  const tokenInput = document.getElementById('ghToken');
  if (tokenInput) tokenInput.focus();
}

function scheduleError(text, openPanel, immediate) {
  if (isFilePickerOpen || !isWriteModeEnabled()) return;
  if (errorDelayTimer) clearTimeout(errorDelayTimer);

  const displayFn = function() {
    if (isFilePickerOpen || !isWriteModeEnabled()) return;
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
  applyAccessModeUI();

  if (typeof renderTable === 'function') renderTable();

  if (hasAdminToken()) {
    // Push any changes made before the token was entered
    if (hasUnsyncedChanges) {
      await executeQueuedPush();
    } else if (words.length > 0 && !fileSha) {
      await pullFromGitHub(true);
    } else {
      await pullFromGitHub(false);
    }

    if (pendingNoteSync) {
      const noteToPush = pendingNoteSync;
      pendingNoteSync = null;
      await pushNoteToGitHub(noteToPush.noteType, noteToPush.text);
    }
  } else {
    await pullFromGitHub(false);
  }

  await pullNoteFromGitHub('suffixes');
  await pullNoteFromGitHub('usage');
}

async function pullFromGitHub(pushLocalAfter) {
  if (!ghConfig.owner || !ghConfig.repo || isFilePickerOpen) return;

  const headers = { 'Accept': 'application/vnd.github.v3+json' };
  if (hasAdminToken()) {
    headers['Authorization'] = 'Bearer ' + ghConfig.token;
  }

  try {
    const res = await fetchWithMobileRetry(getGitHubApiUrl('vocab.json'), { headers: headers, cache: 'no-store' });

    if (res.status === 404) {
      if (hasAdminToken() && words.length > 0) {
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

    if (pushLocalAfter && hasAdminToken()) {
      const existingKeys = new Set(remoteWords.map(function(w) { return w.word.toLowerCase(); }));
      const newLocal = words.filter(function(w) { return !existingKeys.has(w.word.toLowerCase()); });
      words = deduplicateWords([].concat(newLocal, remoteWords));
      queueGitHubSync(true);
    } else {
      words = remoteWords;
      localStorage.setItem('vocabWords', JSON.stringify(words));
      if (typeof renderTable === 'function') renderTable();
      if (hadRemoteDuplicates && hasAdminToken()) {
        queueGitHubSync(true);
      }
    }
    hasUnsyncedChanges = false;
    clearError();
  } catch (err) {
    if (isFilePickerOpen || !hasAdminToken()) return;
    console.error('Pull Error:', err);
    scheduleError('Sync Error (' + err.message + ')', true, false);
  }
}

async function pullNoteFromGitHub(noteType) {
  if (!ghConfig.owner || !ghConfig.repo || isFilePickerOpen) return;

  const isUsage = noteType === 'usage';
  const filename = isUsage ? 'correct_usage.txt' : 'suffixes.txt';
  const storageKey = isUsage ? 'vocabCorrectUsage' : 'vocabSuffixes';

  const headers = { 'Accept': 'application/vnd.github.v3+json' };
  if (hasAdminToken()) {
    headers['Authorization'] = 'Bearer ' + ghConfig.token;
  }

  try {
    const res = await fetchWithMobileRetry(getGitHubApiUrl(filename), { headers: headers, cache: 'no-store' });
    if (res.status === 404 || !res.ok) return;

    const data = await res.json();
    if (isUsage) {
      usageFileSha = data.sha;
    } else {
      suffixFileSha = data.sha;
    }
    const decoded = decodeURIComponent(escape(atob(data.content.replace(/\n/g, ''))));
    if (isUsage) {
      usageText = decoded;
    } else {
      suffixText = decoded;
    }
    localStorage.setItem(storageKey, decoded);
    if (typeof renderNotePage === 'function' && currentTab === noteType) {
      renderNotePage(noteType);
    }
  } catch (e) {
    console.error('Pull Note Error:', e);
  }
}

async function pushNoteToGitHub(noteType, textToSave) {
  if (!isWriteModeEnabled()) return;

  const isUsage = noteType === 'usage';
  const filename = isUsage ? 'correct_usage.txt' : 'suffixes.txt';
  const storageKey = isUsage ? 'vocabCorrectUsage' : 'vocabSuffixes';
  const label = isUsage ? 'correct usage notes' : 'suffixes notes';

  localStorage.setItem(storageKey, textToSave);
  if (!ghConfig.owner || !ghConfig.repo) return;

  // Ask for token only when saving a change if token is missing
  if (!hasAdminToken()) {
    pendingNoteSync = { noteType: noteType, text: textToSave };
    promptForTokenToSave();
    return;
  }

  const base64Content = btoa(unescape(encodeURIComponent(textToSave)));
  const currentSha = isUsage ? usageFileSha : suffixFileSha;
  const body = {
    message: 'Update ' + label + ' (' + new Date().toLocaleTimeString() + ')',
    content: base64Content
  };
  if (currentSha) body.sha = currentSha;

  try {
    const res = await fetchWithMobileRetry(getGitHubApiUrl(filename), {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + ghConfig.token,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (res.status === 409) {
      await pullNoteFromGitHub(noteType);
      return pushNoteToGitHub(noteType, textToSave);
    }
    if (!res.ok) {
      throw new Error('HTTP ' + res.status);
    }
    const data = await res.json();
    if (isUsage) {
      usageFileSha = data.content.sha;
    } else {
      suffixFileSha = data.content.sha;
    }
    clearError();
  } catch (err) {
    scheduleError('Note Sync Error (' + err.message + ')', true, false);
  }
}

function queueGitHubSync(immediate) {
  if (!isWriteModeEnabled()) return;

  words = deduplicateWords(words);
  hasUnsyncedChanges = true;
  localStorage.setItem('vocabWords', JSON.stringify(words));
  renderTable();

  if (isFilePickerOpen) return;

  // Ask for token only when user makes a change and no token is saved yet
  if (!hasAdminToken()) {
    promptForTokenToSave();
    return;
  }

  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(function() {
    executeQueuedPush();
  }, immediate ? 0 : 1200);
}

async function executeQueuedPush() {
  if (!hasAdminToken()) return;
  if (isFilePickerOpen || isPushing) {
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
    const res = await fetchWithMobileRetry(getGitHubApiUrl('vocab.json'), {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + ghConfig.token,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (res.status === 409) {
      const latestRes = await fetchWithMobileRetry(getGitHubApiUrl('vocab.json'), {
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
      if (hasUnsyncedChanges && hasAdminToken()) {
        executeQueuedPush();
      }
    }, 600);
  }
});

window.addEventListener('online', function() {
  if (hasUnsyncedChanges && hasAdminToken() && !isFilePickerOpen) {
    executeQueuedPush();
  }
});

window.addEventListener('beforeunload', function(e) {
  if ((isPushing || hasUnsyncedChanges) && hasAdminToken()) {
    e.preventDefault();
    e.returnValue = '';
  }
});
