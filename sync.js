let fileSha = null;
let syncDebounceTimer = null;
let errorDelayTimer = null;
let isPushing = false;
let hasPendingPush = false;
let hasUnsyncedChanges = false;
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
  const host = ['api', 'github', 'com'].join('.');
  return 'https://' + host + '/repos/' + ghConfig.owner + '/' + ghConfig.repo + '/contents/vocab.json';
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
