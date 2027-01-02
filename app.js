let words = deduplicateWords(JSON.parse(localStorage.getItem('vocabWords')) || []);
let suffixText = localStorage.getItem('vocabSuffixes') || '';
let isEditingSuffixes = false;
let currentTab = 'learning';
let highlightedWordId = null;
const pinnedVisibleIds = new Set();
let currentPage = 0;

function getRowsPerPage() {
  const availableHeight = window.innerHeight - 225;
  const rowHeight = window.innerWidth <= 640 ? 30 : 34;
  return Math.max(5, Math.min(12, Math.floor(availableHeight / rowHeight)));
}

window.addEventListener('storage', function(e) {
  if (e.key === 'vocabWords' && e.newValue) {
    words = deduplicateWords(JSON.parse(e.newValue));
    renderTable();
  }
  if (e.key === 'vocabSuffixes' && e.newValue !== null) {
    suffixText = e.newValue;
    if (!isEditingSuffixes) renderSuffixes();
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
  hideNotice();

  document.getElementById('tabLearning').classList.toggle('active', tab === 'learning');
  document.getElementById('tabCompleted').classList.toggle('active', tab === 'completed');
  document.getElementById('tabRemoved').classList.toggle('active', tab === 'removed');
  document.getElementById('tabSuffixes').classList.toggle('active', tab === 'suffixes');

  const isTableTab = tab === 'learning' || tab === 'completed';
  document.getElementById('controlsRow').style.display = isTableTab ? 'flex' : 'none';
  document.getElementById('tableWrapper').style.display = isTableTab ? 'block' : 'none';
  document.getElementById('removedWrapper').style.display = tab === 'removed' ? 'block' : 'none';
  document.getElementById('suffixesWrapper').style.display = tab === 'suffixes' ? 'flex' : 'none';

  if (tab === 'suffixes') {
    renderSuffixes();
  }
  renderTable();
}

function renderSuffixes() {
  const viewBox = document.getElementById('suffixViewBox');
  const editBox = document.getElementById('suffixEditBox');
  const editBtn = document.getElementById('suffixEditBtn');
  const saveBtn = document.getElementById('suffixSaveBtn');
  const cancelBtn = document.getElementById('suffixCancelBtn');

  if (isEditingSuffixes) {
    viewBox.style.display = 'none';
    editBox.style.display = 'block';
    editBtn.style.display = 'none';
    saveBtn.style.display = 'inline-block';
    cancelBtn.style.display = 'inline-block';
  } else {
    editBox.style.display = 'none';
    viewBox.style.display = 'block';
    editBtn.style.display = 'inline-block';
    saveBtn.style.display = 'none';
    cancelBtn.style.display = 'none';

    if (suffixText.trim()) {
      viewBox.textContent = suffixText;
      viewBox.style.color = '#1e293b';
    } else {
      viewBox.textContent = 'No suffixes notes added yet. Click "Edit" to write your notes.';
      viewBox.style.color = '#64748b';
    }
  }
}

function enableSuffixEdit() {
  isEditingSuffixes = true;
  const editBox = document.getElementById('suffixEditBox');
  editBox.value = suffixText;
  renderSuffixes();
  editBox.focus();
}

function cancelSuffixEdit() {
  isEditingSuffixes = false;
  renderSuffixes();
}

async function saveSuffixText() {
  const editBox = document.getElementById('suffixEditBox');
  const saveBtn = document.getElementById('suffixSaveBtn');
  suffixText = editBox.value;
  isEditingSuffixes = false;
  renderSuffixes();

  saveBtn.disabled = true;
  await pushSuffixesToGitHub(suffixText);
  saveBtn.disabled = false;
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

function showNotice(html, isInfo) {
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
  const target = words.find(function(w) { return w.id === id && !w.removed; });
  if (!target) return;

  document.getElementById('wordInput').value = '';
  document.getElementById('clearInputBtn').style.display = 'none';
  document.getElementById('ratingFilter').value = 'all';
  pinnedVisibleIds.clear();

  const targetTab = target.done ? 'completed' : 'learning';
  switchTab(targetTab);

  const tabList = words.filter(function(w) { return !w.removed && Boolean(w.done) === Boolean(target.done); });
  const indexInTab = tabList.findIndex(function(w) { return w.id === id; });
  const pageSize = getRowsPerPage();
  currentPage = indexInTab >= 0 ? Math.floor(indexInTab / pageSize) : 0;

  highlightedWordId = id;
  renderTable();
  scrollToTableTop();
  setTimeout(function() { highlightedWordId = null; }, 2000);
}

function moveExistingToLearn(id) {
  hideNotice();
  const target = words.find(function(w) { return w.id === id; });
  if (!target) return;
  document.getElementById('wordInput').value = '';
  document.getElementById('clearInputBtn').style.display = 'none';
  target.done = false;
  target.removed = false;
  words = [target, ...words.filter(function(w) { return w.id !== id; })];
  highlightedWordId = id;
  switchTab('learning');
  queueGitHubSync(false);
  setTimeout(function() { highlightedWordId = null; }, 2000);
}

async function processBulkWordText(rawText, sourceLabel, progressCallback) {
  const rawTokens = rawText.split(/[\r\n,]+/);
  const activeKeys = new Set(words.filter(function(w) { return !w.removed; }).map(function(w) { return w.word.toLowerCase(); }));
  const seenInBatch = new Set();
  const candidates = [];
  let duplicateCount = 0;

  for (const token of rawTokens) {
    const formatted = formatWord(token);
    if (!formatted) continue;
    const key = formatted.toLowerCase();

    if (activeKeys.has(key) || seenInBatch.has(key)) {
      duplicateCount++;
      continue;
    }
    seenInBatch.add(key);
    candidates.push(formatted);
  }

  if (candidates.length === 0) {
    const msg = duplicateCount > 0
      ? 'ℹ️ All <strong>' + duplicateCount + '</strong> valid words from <strong>' + sourceLabel + '</strong> are already in your list.'
      : '⚠️ No valid words found. Make sure words are separated by commas or new lines.';
    showNotice(msg, duplicateCount > 0);
    return;
  }

  const validNewWords = [];
  const invalidWords = [];
  const BATCH_SIZE = 5;

  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const batch = candidates.slice(i, i + BATCH_SIZE);
    if (progressCallback) {
      progressCallback('Checking ' + Math.min(i + BATCH_SIZE, candidates.length) + '/' + candidates.length + '...');
    }

    const results = await Promise.all(
      batch.map(async function(w) {
        const details = await fetchWordDetailsLive(w);
        return { word: w, valid: details.meanings.length > 0 };
      })
    );

    for (const r of results) {
      if (r.valid) validNewWords.push(r.word);
      else invalidWords.push(r.word);
    }
  }

  if (validNewWords.length > 0) {
    const now = Date.now();
    const validLowerSet = new Set(validNewWords.map(function(w) { return w.toLowerCase(); }));
    words = words.filter(function(w) { return !(w.removed && validLowerSet.has(w.word.toLowerCase())); });

    const entriesToAdd = validNewWords.map(function(w, idx) {
      return {
        id: now + idx + Math.random(),
        word: w,
        rating: 0,
        done: false,
        removed: false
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
    parts.push('✅ Added <strong>' + validNewWords.length + '</strong> word' + (validNewWords.length === 1 ? '' : 's') + ' from <strong>' + sourceLabel + '</strong>');
  }
  if (duplicateCount > 0) {
    parts.push('skipped <strong>' + duplicateCount + '</strong> duplicate' + (duplicateCount === 1 ? '' : 's'));
  }
  if (invalidWords.length > 0) {
    const sample = invalidWords.slice(0, 4).join(', ') + (invalidWords.length > 4 ? '...' : '');
    parts.push('ignored <strong>' + invalidWords.length + '</strong> unrecognized (' + sample + ')');
  }

  showNotice('<span>' + parts.join(' • ') + '</span>', validNewWords.length > 0);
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

  await new Promise(function(resolve) { setTimeout(resolve, 400); });

  const fileBtn = document.getElementById('fileBtn');
  const addBtn = document.getElementById('addBtn');
  const bulkBtn = document.getElementById('bulkBtn');
  fileBtn.disabled = true;
  addBtn.disabled = true;
  bulkBtn.disabled = true;
  fileBtn.textContent = 'Reading...';
  hideNotice();

  try {
    const content = await file.text();
    await processBulkWordText(content, file.name, function(status) {
      fileBtn.textContent = status;
    });
  } catch (err) {
    scheduleError('Failed to read or import file', false, false);
  } finally {
    fileBtn.disabled = false;
    addBtn.disabled = false;
    bulkBtn.disabled = false;
    fileBtn.textContent = '📄 Add from File';
  }
}

function openBulkModal() {
  document.getElementById('bulkStatus').textContent = '';
  document.getElementById('bulkModal').classList.add('open');
  setTimeout(function() {
    document.getElementById('bulkTextarea').focus();
  }, 50);
}

function closeBulkModal() {
  document.getElementById('bulkModal').classList.remove('open');
}

function clearBulkTextarea() {
  const box = document.getElementById('bulkTextarea');
  box.value = '';
  document.getElementById('bulkStatus').textContent = '';
  box.focus();
}

async function submitBulkWords() {
  const box = document.getElementById('bulkTextarea');
  const rawText = box.value.trim();
  const statusEl = document.getElementById('bulkStatus');

  if (!rawText) {
    statusEl.textContent = 'Please type or paste at least one word.';
    box.focus();
    return;
  }

  const addBtn = document.getElementById('bulkAddBtn');
  const clearBtn = document.getElementById('bulkClearBtn');
  const closeBtn = document.getElementById('bulkCloseBtn');

  addBtn.disabled = true;
  clearBtn.disabled = true;
  closeBtn.disabled = true;
  addBtn.textContent = 'Checking...';
  statusEl.textContent = '';

  try {
    await processBulkWordText(rawText, 'text input', function(status) {
      addBtn.textContent = status;
    });
    box.value = '';
    closeBulkModal();
  } catch (err) {
    statusEl.textContent = 'Lookup failed. Please check your internet connection.';
  } finally {
    addBtn.disabled = false;
    clearBtn.disabled = false;
    closeBtn.disabled = false;
    addBtn.textContent = '+ Add';
  }
}

async function addWord(overrideWord) {
  const input = document.getElementById('wordInput');
  const clearBtn = document.getElementById('clearInputBtn');
  const btn = document.getElementById('addBtn');
  const hasOverride = typeof overrideWord === 'string';
  const rawText = hasOverride ? overrideWord : input.value;
  const formattedWord = formatWord(rawText);
  if (!formattedWord) return;

  const existing = words.find(function(w) { return !w.removed && w.word.toLowerCase() === formattedWord.toLowerCase(); });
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

  if (!hasOverride) {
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
          .map(function(s) { return '<button class="suggestion-chip" onclick="addWord(\'' + s.replace(/'/g, "\\'") + '\')">' + s + '</button>'; })
          .join(' ');
        showNotice('<span>⚠️ <strong>"' + formattedWord + '"</strong> not found. Did you mean:</span> ' + chips, false);
      } else {
        showNotice('<span>⚠️ <strong>"' + formattedWord + '"</strong> not found in dictionary.</span>', false);
      }
      renderTable();
      return;
    }

    if (words.some(function(w) { return !w.removed && w.word.toLowerCase() === formattedWord.toLowerCase(); })) return;

    words = words.filter(function(w) { return !(w.removed && w.word.toLowerCase() === formattedWord.toLowerCase()); });

    const newId = Date.now() + Math.random();
    words.unshift({
      id: newId,
      word: formattedWord,
      rating: 0,
      done: false,
      removed: false
    });

    input.value = '';
    clearBtn.style.display = 'none';
    highlightedWordId = newId;
    switchTab('learning');
    queueGitHubSync(false);
    setTimeout(function() { highlightedWordId = null; }, 2000);
  } catch (err) {
    scheduleError('Lookup failed (check internet connection)', false, false);
  } finally {
    btn.disabled = false;
    btn.textContent = '+ Add';
  }
}

async function openWordModal(id) {
  const item = words.find(function(w) { return w.id === id; });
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
    ? '<ul class="meaning-list">' + details.meanings.map(function(m) { return '<li><span class="pos-tag">(' + m.pos + ')</span> ' + m.def + '</li>'; }).join('') + '</ul>'
    : '<div style="color:#64748b;font-size:13.5px;">No definition found online.</div>';

  const examplesHTML = details.examples.length > 0
    ? '<div class="usage-list">' + details.examples.map(function(ex) { return '<div class="usage-item">"' + ex + '"</div>'; }).join('') + '</div>'
    : '<div style="color:#64748b;font-size:13.5px;">No usage sentences returned for this word.</div>';

  document.getElementById('modalBodyContent').innerHTML =
    '<div class="modal-section"><div class="modal-label">Meanings</div>' + meaningsHTML + '</div>' +
    '<div class="modal-section" style="margin-bottom:0;"><div class="modal-label">Usage Examples</div>' + examplesHTML + '</div>';
}

function closeModal() {
  document.getElementById('wordModal').classList.remove('open');
}

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') {
    closeModal();
    closeBulkModal();
  }
});

function setRating(id, ratingValue) {
  const item = words.find(function(w) { return w.id === id; });
  if (item) {
    pinnedVisibleIds.add(id);
    item.rating = ratingValue;
    queueGitHubSync(false);
  }
}

function clearRating(id) {
  const item = words.find(function(w) { return w.id === id; });
  if (item) {
    pinnedVisibleIds.add(id);
    item.rating = 0;
    queueGitHubSync(false);
  }
}

function toggleDone(id) {
  const item = words.find(function(w) { return w.id === id; });
  if (item) {
    pinnedVisibleIds.delete(id);
    item.done = !item.done;
    queueGitHubSync(false);
  }
}

function deleteWord(id) {
  const item = words.find(function(w) { return w.id === id; });
  if (!item) return;

  pinnedVisibleIds.delete(id);
  item.removed = true;
  item.done = false;
  words = [item, ...words.filter(function(w) { return w.id !== id; })];
  queueGitHubSync(false);
}

function permanentlyDeleteWord(id) {
  words = words.filter(function(w) { return w.id !== id; });
  queueGitHubSync(false);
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

  const presentRatings = new Set(tabWords.map(function(w) { return w.rating || 0; }));
  const hasAnyRated = [1, 2, 3, 4, 5].some(function(r) { return presentRatings.has(r); });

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
  if (hasPrev) buttonsHTML += '<button class="btn-page" onclick="prevPage()">← Less</button>';
  if (hasNext) buttonsHTML += '<button class="btn-page" onclick="nextPage()">More →</button>';

  bar.innerHTML =
    '<div class="page-buttons">' + buttonsHTML + '</div>' +
    '<span class="page-info">Showing ' + endIdx + ' of ' + totalFiltered + '</span>';
  bar.classList.add('visible');
}

function renderTable() {
  const toLearn = words.filter(function(w) { return !w.removed && !w.done; });
  const completed = words.filter(function(w) { return !w.removed && w.done; });
  const removed = words.filter(function(w) { return w.removed; });
  const isMobile = window.innerWidth <= 640;

  document.getElementById('thAudio').textContent = isMobile ? 'Audio' : 'Pronunciation';
  document.getElementById('learnCount').textContent = toLearn.length;
  document.getElementById('doneCount').textContent = completed.length;
  document.getElementById('removedCount').textContent = removed.length;
  document.getElementById('statsText').textContent =
    'Total: ' + (toLearn.length + completed.length) + ' | Learning: ' + toLearn.length + ' | Completed: ' + completed.length;

  if (currentTab === 'suffixes') {
    renderPagination(0, 0);
    return;
  }

  if (currentTab === 'removed') {
    renderPagination(0, 0);
    const removedBox = document.getElementById('removedWrapper');
    if (removed.length === 0) {
      removedBox.innerHTML = '<div class="empty-state">No removed words.</div>';
      return;
    }
    const chipsHTML = removed.map(function(item) {
      return (
        '<span class="removed-chip">' +
          '<span>' + item.word + '</span>' +
          '<button class="btn-perm-del" onclick="permanentlyDeleteWord(' + item.id + ')" title="Delete permanently">×</button>' +
        '</span>'
      );
    }).join('');
    removedBox.innerHTML = '<div class="removed-tags">' + chipsHTML + '</div>';
    return;
  }

  const tabWords = currentTab === 'learning' ? toLearn : completed;
  const ratingVal = updateRatingFilterOptions(tabWords);

  let filtered = tabWords;
  const query = document.getElementById('wordInput').value.trim().toLowerCase();
  if (query) {
    filtered = filtered.filter(function(w) { return w.word.toLowerCase().includes(query); });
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
            '<button class="btn-icon btn-del" onclick="deleteWord(' + item.id + ')" title="Move to Removed">✕</button>' +
          '</div>' +
        '</td>' +
      '</tr>'
    );
  }).join('');
}

window.addEventListener('resize', function() { renderTable(); });

renderTable();
pullFromGitHub();
pullSuffixesFromGitHub();
