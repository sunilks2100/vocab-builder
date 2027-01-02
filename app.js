let words = deduplicateWords(JSON.parse(localStorage.getItem('vocabWords')) || []);
const noteTexts = {
  suffixes: localStorage.getItem('vocabSuffixes') || '',
  usage: localStorage.getItem('vocabCorrectUsage') || '',
  sounds: localStorage.getItem('vocabSoundsRules') || '',
  roots: localStorage.getItem('vocabRoots') || ''
};
const noteMeta = {
  suffixes: { tabId: 'tabSuffixes', wrapperId: 'suffixesWrapper', storage: 'vocabSuffixes', label: 'suffixes notes' },
  usage: { tabId: 'tabUsage', wrapperId: 'usageWrapper', storage: 'vocabCorrectUsage', label: 'correct usage notes' },
  sounds: { tabId: 'tabSounds', wrapperId: 'soundsWrapper', storage: 'vocabSoundsRules', label: 'sounds rules notes' },
  roots: { tabId: 'tabRoots', wrapperId: 'rootsWrapper', storage: 'vocabRoots', label: 'roots notes' }
};

let editingNoteType = null;
let currentTab = 'learning';
let highlightedWordId = null;
const pinnedVisibleIds = new Set();
let currentPage = 0;
let notePage = 0;

function isNoteTab(tab) {
  return Boolean(noteMeta[tab]);
}

function getRowsPerPage() {
  const availableHeight = window.innerHeight - 225;
  const rowHeight = window.innerWidth <= 640 ? 30 : 34;
  return Math.max(5, Math.min(12, Math.floor(availableHeight / rowHeight)));
}

function getLinesPerNotePage() {
  const availableHeight = window.innerHeight - 210;
  const lineHeight = 23.1;
  return Math.max(8, Math.floor(availableHeight / lineHeight));
}

function normalizeStoredNoteHtml(raw) {
  if (!raw) return '';
  const hasHtmlTags = /<(b|strong|i|em|u|mark|p|div|br|ul|ol|li|span)\b[^>]*>/i.test(raw);
  if (hasHtmlTags) return raw;

  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return escaped
    .replace(/==(.+?)==/g, '<mark class="note-mark">$1</mark>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .split(/\r?\n/)
    .map(function(line) {
      return line.trim() === '' ? '<div><br></div>' : '<div>' + line + '</div>';
    })
    .join('');
}

function sanitizeRichHtml(dirtyHtml) {
  const temp = document.createElement('div');
  temp.innerHTML = dirtyHtml;

  const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'MARK', 'BR', 'P', 'DIV', 'UL', 'OL', 'LI', 'SPAN']);

  function cleanNode(node) {
    const children = Array.from(node.childNodes);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        continue;
      }

      const tag = child.tagName.toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'META' || tag === 'LINK') {
        child.remove();
        continue;
      }

      cleanNode(child);

      if (!allowedTags.has(tag)) {
        const frag = document.createDocumentFragment();
        while (child.firstChild) frag.appendChild(child.firstChild);
        child.replaceWith(frag);
        continue;
      }

      const fontWeight = child.style ? child.style.fontWeight : '';
      const fontStyle = child.style ? child.style.fontStyle : '';
      const textDec = child.style ? child.style.textDecoration : '';
      const bgColor = child.style ? child.style.backgroundColor : '';

      const isBoldSpan = tag === 'SPAN' && (fontWeight === 'bold' || parseInt(fontWeight, 10) >= 600);
      const isItalicSpan = tag === 'SPAN' && fontStyle === 'italic';
      const isUnderlineSpan = tag === 'SPAN' && textDec.includes('underline');
      const isHighlightSpan = (tag === 'SPAN' || tag === 'MARK') && bgColor && bgColor !== 'transparent' && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'rgb(255, 255, 255)';

      child.removeAttribute('style');
      child.removeAttribute('class');

      if (tag === 'MARK' || isHighlightSpan) {
        const markEl = document.createElement('mark');
        markEl.className = 'note-mark';
        while (child.firstChild) markEl.appendChild(child.firstChild);
        child.replaceWith(markEl);
      } else if (tag === 'SPAN') {
        let wrapper = null;
        if (isBoldSpan) wrapper = document.createElement('strong');
        else if (isItalicSpan) wrapper = document.createElement('em');
        else if (isUnderlineSpan) wrapper = document.createElement('u');

        if (wrapper) {
          while (child.firstChild) wrapper.appendChild(child.firstChild);
          child.replaceWith(wrapper);
        } else {
          const frag = document.createDocumentFragment();
          while (child.firstChild) frag.appendChild(child.firstChild);
          child.replaceWith(frag);
        }
      }
    }
  }

  cleanNode(temp);
  return temp.innerHTML;
}

function paginateRichNoteHtml(rawContent) {
  const html = normalizeStoredNoteHtml(rawContent);
  const linesPerPage = getLinesPerNotePage();
  const maxCharsPerLine = window.innerWidth <= 640 ? 46 : 92;

  const container = document.createElement('div');
  container.innerHTML = html;

  const blocks = [];
  let inlineBuffer = '';

  function flushBuffer() {
    if (inlineBuffer !== '') {
      const splitLines = inlineBuffer.split(/\r?\n/);
      for (let s = 0; s < splitLines.length; s++) {
        const part = splitLines[s];
        blocks.push(part.trim() === '' ? '<div><br></div>' : '<div>' + part + '</div>');
      }
      inlineBuffer = '';
    }
  }

  Array.from(container.childNodes).forEach(function(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const safeText = node.textContent
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      inlineBuffer += safeText;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.tagName.toUpperCase();
      if (tag === 'BR') {
        flushBuffer();
        blocks.push('<div><br></div>');
      } else if (tag === 'DIV' || tag === 'P' || tag === 'LI') {
        flushBuffer();
        const inner = node.innerHTML.trim();
        blocks.push(tag === 'LI' ? '<div>• ' + inner + '</div>' : '<div>' + (inner || '<br>') + '</div>');
      } else if (tag === 'UL' || tag === 'OL') {
        flushBuffer();
        Array.from(node.querySelectorAll('li')).forEach(function(li, idx) {
          const prefix = tag === 'OL' ? (idx + 1) + '. ' : '• ';
          blocks.push('<div>' + prefix + li.innerHTML + '</div>');
        });
      } else {
        inlineBuffer += node.outerHTML;
      }
    }
  });
  flushBuffer();

  if (blocks.length === 0) return [''];

  const pages = [];
  let currentChunk = [];
  let currentLineCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = blocks[i];
    const plainLen = (tempDiv.textContent || '').length;
    const estimatedLines = Math.max(1, Math.ceil(plainLen / maxCharsPerLine));

    if (currentLineCount + estimatedLines > linesPerPage && currentChunk.length > 0) {
      pages.push(currentChunk.join(''));
      currentChunk = [];
      currentLineCount = 0;
    }
    currentChunk.push(blocks[i]);
    currentLineCount += estimatedLines;
  }

  if (currentChunk.length > 0) {
    pages.push(currentChunk.join(''));
  }
  return pages.length > 0 ? pages : [''];
}

function applyRichFormat(command) {
  document.execCommand(command, false, null);
}

function applyRichHighlight() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;

  const range = sel.getRangeAt(0);
  const parentEl = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentElement;

  const existingMark = parentEl ? parentEl.closest('mark.note-mark') : null;
  if (existingMark) {
    const textNode = document.createTextNode(existingMark.textContent);
    existingMark.replaceWith(textNode);
    return;
  }

  const mark = document.createElement('mark');
  mark.className = 'note-mark';
  try {
    range.surroundContents(mark);
  } catch (e) {
    const extracted = range.extractContents();
    mark.appendChild(extracted);
    range.insertNode(mark);
  }
  sel.removeAllRanges();
}

// Smooth scroll pagination inside the Edit box while keeping ~3 lines (70px) of context overlap
function getEditorStepSize(editor) {
  const overlapPx = 70; // ~3 lines of context kept visible from previous/next screen
  return Math.max(100, editor.clientHeight - overlapPx);
}

function updateEditorPagination(noteType) {
  const bar = document.getElementById('paginationBar');
  if (editingNoteType !== noteType || currentTab !== noteType) return;

  const editor = document.getElementById(noteType + 'EditBox');
  if (!editor) return;

  const maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
  if (maxScroll <= 10) {
    bar.classList.remove('visible');
    bar.innerHTML = '';
    return;
  }

  const hasPrev = editor.scrollTop > 8;
  const hasNext = editor.scrollTop < maxScroll - 8;

  const step = getEditorStepSize(editor);
  const totalSections = Math.max(1, Math.ceil(maxScroll / step) + 1);
  const currentSection = !hasNext
    ? totalSections
    : Math.min(totalSections, Math.floor((editor.scrollTop + step * 0.4) / step) + 1);

  let buttonsHTML = '';
  if (hasPrev) buttonsHTML += '<button class="btn-page" onmousedown="event.preventDefault(); prevPage()">← Less</button>';
  if (hasNext) buttonsHTML += '<button class="btn-page" onmousedown="event.preventDefault(); nextPage()">More →</button>';

  bar.innerHTML =
    '<div class="page-buttons">' + buttonsHTML + '</div>' +
    '<span class="page-info">Section ' + currentSection + ' of ' + totalSections + '</span>';
  bar.classList.add('visible');
}

function scrollEditorWithOverlap(noteType, direction) {
  const editor = document.getElementById(noteType + 'EditBox');
  if (!editor) return;

  const step = getEditorStepSize(editor);
  const maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
  const targetTop = Math.max(0, Math.min(maxScroll, editor.scrollTop + (direction * step)));

  editor.scrollTo({ top: targetTop, behavior: 'smooth' });
  setTimeout(function() { updateEditorPagination(noteType); }, 250);
  setTimeout(function() { updateEditorPagination(noteType); }, 500);
}

document.addEventListener('DOMContentLoaded', function() {
  const editors = document.querySelectorAll('.rich-editor');
  editors.forEach(function(editor) {
    const noteType = editor.id.replace('EditBox', '');

    editor.addEventListener('paste', function(e) {
      e.preventDefault();
      const htmlData = e.clipboardData ? e.clipboardData.getData('text/html') : '';
      const textData = e.clipboardData ? e.clipboardData.getData('text/plain') : '';

      if (htmlData) {
        const cleanHtml = sanitizeRichHtml(htmlData);
        document.execCommand('insertHTML', false, cleanHtml);
      } else if (textData) {
        document.execCommand('insertText', false, textData);
      }
      setTimeout(function() { updateEditorPagination(noteType); }, 50);
    });

    editor.addEventListener('input', function() {
      updateEditorPagination(noteType);
    });

    editor.addEventListener('scroll', function() {
      updateEditorPagination(noteType);
    });
  });
});

window.addEventListener('storage', function(e) {
  if (e.key === 'vocabWords' && e.newValue) {
    words = deduplicateWords(JSON.parse(e.newValue));
    renderTable();
  }
  const types = Object.keys(noteMeta);
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    if (e.key === noteMeta[t].storage && e.newValue !== null) {
      noteTexts[t] = e.newValue;
      if (editingNoteType !== t && currentTab === t) renderNotePage(t);
    }
  }
});

function scrollToContentTop() {
  const activeId = isNoteTab(currentTab) ? (currentTab + 'ViewBox') : 'tableWrapper';
  const el = document.getElementById(activeId);
  if (el) {
    el.scrollTop = 0;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
  if (tab === 'removed' && !isWriteModeEnabled()) return;

  pinnedVisibleIds.clear();
  currentTab = tab;
  currentPage = 0;
  notePage = 0;
  editingNoteType = null;
  hideNotice();

  document.getElementById('tabLearning').classList.toggle('active', tab === 'learning');
  document.getElementById('tabCompleted').classList.toggle('active', tab === 'completed');
  document.getElementById('tabRemoved').classList.toggle('active', tab === 'removed');

  const noteKeys = Object.keys(noteMeta);
  for (let i = 0; i < noteKeys.length; i++) {
    const key = noteKeys[i];
    const meta = noteMeta[key];
    document.getElementById(meta.tabId).classList.toggle('active', tab === key);
    document.getElementById(meta.wrapperId).style.display = tab === key ? 'flex' : 'none';
  }

  const isTableTab = tab === 'learning' || tab === 'completed';
  document.getElementById('controlsRow').style.display = isTableTab ? 'flex' : 'none';
  document.getElementById('tableWrapper').style.display = isTableTab ? 'block' : 'none';
  document.getElementById('removedWrapper').style.display = tab === 'removed' ? 'block' : 'none';

  renderTable();
}

function getNoteElements(noteType) {
  return {
    viewBox: document.getElementById(noteType + 'ViewBox'),
    editBox: document.getElementById(noteType + 'EditBox'),
    boldBtn: document.getElementById(noteType + 'BoldBtn'),
    italicBtn: document.getElementById(noteType + 'ItalicBtn'),
    highlightBtn: document.getElementById(noteType + 'HighlightBtn'),
    editBtn: document.getElementById(noteType + 'EditBtn'),
    saveBtn: document.getElementById(noteType + 'SaveBtn'),
    cancelBtn: document.getElementById(noteType + 'CancelBtn')
  };
}

function renderNotePage(noteType) {
  const els = getNoteElements(noteType);
  const meta = noteMeta[noteType];
  if (!els.viewBox || !meta) return;

  const isOwner = isWriteModeEnabled();
  const isEditing = isOwner && editingNoteType === noteType;
  const fullContent = noteTexts[noteType] || '';
  const placeholder = isOwner
    ? 'No ' + meta.label + ' added yet. Click "Edit" to write or paste formatted notes.'
    : 'No ' + meta.label + ' available yet.';

  if (isEditing) {
    els.viewBox.style.display = 'none';
    els.editBox.style.display = 'block';
    if (els.boldBtn) els.boldBtn.style.display = 'inline-block';
    if (els.italicBtn) els.italicBtn.style.display = 'inline-block';
    if (els.highlightBtn) els.highlightBtn.style.display = 'inline-block';
    els.editBtn.style.display = 'none';
    els.saveBtn.style.display = 'inline-block';
    els.cancelBtn.style.display = 'inline-block';
    setTimeout(function() { updateEditorPagination(noteType); }, 30);
    return;
  }

  els.editBox.style.display = 'none';
  els.viewBox.style.display = 'block';
  if (els.boldBtn) els.boldBtn.style.display = 'none';
  if (els.italicBtn) els.italicBtn.style.display = 'none';
  if (els.highlightBtn) els.highlightBtn.style.display = 'none';
  els.editBtn.style.display = isOwner ? 'inline-block' : 'none';
  els.saveBtn.style.display = 'none';
  els.cancelBtn.style.display = 'none';

  const tempCheck = document.createElement('div');
  tempCheck.innerHTML = normalizeStoredNoteHtml(fullContent);
  if (!tempCheck.textContent.trim()) {
    els.viewBox.textContent = placeholder;
    els.viewBox.style.color = '#64748b';
    renderPagination(0, 0, true);
    return;
  }

  const pages = paginateRichNoteHtml(fullContent);
  if (notePage >= pages.length) notePage = Math.max(0, pages.length - 1);

  els.viewBox.innerHTML = pages[notePage];
  els.viewBox.style.color = '#1e293b';
  renderPagination(pages.length, notePage + 1, true);
}

function enableNoteEdit(noteType) {
  if (!isWriteModeEnabled()) return;
  editingNoteType = noteType;
  renderNotePage(noteType);
  const els = getNoteElements(noteType);
  els.editBox.innerHTML = normalizeStoredNoteHtml(noteTexts[noteType] || '');
  els.editBox.scrollTop = 0;
  els.editBox.focus();
  setTimeout(function() { updateEditorPagination(noteType); }, 40);
}

function cancelNoteEdit(noteType) {
  editingNoteType = null;
  renderNotePage(noteType);
}

async function saveNoteText(noteType) {
  if (!isWriteModeEnabled()) return;
  const els = getNoteElements(noteType);
  const cleanedHtml = sanitizeRichHtml(els.editBox.innerHTML);
  noteTexts[noteType] = cleanedHtml;
  editingNoteType = null;
  notePage = 0;
  renderNotePage(noteType);

  els.saveBtn.disabled = true;
  await pushNoteToGitHub(noteType, cleanedHtml);
  els.saveBtn.disabled = false;
}

function nextPage() {
  if (isNoteTab(currentTab)) {
    if (editingNoteType === currentTab) {
      scrollEditorWithOverlap(currentTab, 1);
      return;
    }
    notePage += 1;
    renderNotePage(currentTab);
  } else {
    currentPage += 1;
    renderTable();
  }
  scrollToContentTop();
}

function prevPage() {
  if (isNoteTab(currentTab)) {
    if (editingNoteType === currentTab) {
      scrollEditorWithOverlap(currentTab, -1);
      return;
    }
    notePage = Math.max(0, notePage - 1);
    renderNotePage(currentTab);
  } else {
    currentPage = Math.max(0, currentPage - 1);
    renderTable();
  }
  scrollToContentTop();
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
  scrollToContentTop();
  setTimeout(function() { highlightedWordId = null; }, 2000);
}

function moveExistingToLearn(id) {
  if (!isWriteModeEnabled()) return;
  hideNotice();
  const target = words.find(function(w) { return w.id === id; });
  if (!target) return;
  document.getElementById('wordInput').value = '';
  document.getElementById('clearInputBtn').style.display = 'none';
  target.done = false;
  target.removed = false;
  words = [target].concat(words.filter(function(w) { return w.id !== id; }));
  highlightedWordId = id;
  switchTab('learning');
  queueGitHubSync(false);
  setTimeout(function() { highlightedWordId = null; }, 2000);
}

async function processBulkWordText(rawText, sourceLabel, progressCallback) {
  if (!isWriteModeEnabled()) return;
  const rawTokens = rawText.split(/[\r\n,]+/);
  const activeKeys = new Set(words.filter(function(w) { return !w.removed; }).map(function(w) { return w.word.toLowerCase(); }));
  const seenInBatch = new Set();
  const candidates = [];
  let duplicateCount = 0;

  for (let i = 0; i < rawTokens.length; i++) {
    const formatted = formatWord(rawTokens[i]);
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

    for (let j = 0; j < results.length; j++) {
      if (results[j].valid) validNewWords.push(results[j].word);
      else invalidWords.push(results[j].word);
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
    words = [].concat(entriesToAdd, words);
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
  if (!isWriteModeEnabled()) return;
  isFilePickerOpen = true;
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  if (errorDelayTimer) clearTimeout(errorDelayTimer);
  const fileInput = document.getElementById('wordFileInput');
  fileInput.value = '';
  fileInput.click();
}

async function handleFileUpload(event) {
  isFilePickerOpen = false;
  if (!isWriteModeEnabled()) return;
  const file = event.target.files && event.target.files[0];
  if (!file) {
    if (hasUnsyncedChanges) executeQueuedPush();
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
  if (!isWriteModeEnabled()) return;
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
  if (!isWriteModeEnabled()) return;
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
  if (!isWriteModeEnabled()) return;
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
  if (!isWriteModeEnabled()) return;
  const item = words.find(function(w) { return w.id === id; });
  if (item) {
    pinnedVisibleIds.add(id);
    item.rating = ratingValue;
    queueGitHubSync(false);
  }
}

function clearRating(id) {
  if (!isWriteModeEnabled()) return;
  const item = words.find(function(w) { return w.id === id; });
  if (item) {
    pinnedVisibleIds.add(id);
    item.rating = 0;
    queueGitHubSync(false);
  }
}

function toggleDone(id) {
  if (!isWriteModeEnabled()) return;
  const item = words.find(function(w) { return w.id === id; });
  if (item) {
    pinnedVisibleIds.delete(id);
    item.done = !item.done;
    queueGitHubSync(false);
  }
}

function deleteWord(id) {
  if (!isWriteModeEnabled()) return;
  const item = words.find(function(w) { return w.id === id; });
  if (!item) return;

  pinnedVisibleIds.delete(id);
  item.removed = true;
  item.done = false;
  words = [item].concat(words.filter(function(w) { return w.id !== id; }));
  queueGitHubSync(false);
}

function permanentlyDeleteWord(id) {
  if (!isWriteModeEnabled()) return;
  words = words.filter(function(w) { return w.id !== id; });
  queueGitHubSync(false);
}

function renderStarsHTML(item) {
  const isOwner = isWriteModeEnabled();
  const current = item.rating || 0;
  let html = '<div class="rating-wrap"><div class="stars"' + (isOwner ? ' title="Rate this word"' : '') + '>';
  for (let i = 1; i <= 5; i++) {
    const cls = i <= current ? 'star-filled' : 'star-empty';
    const clickAttr = isOwner ? ' onclick="setRating(' + item.id + ', ' + i + ')"' : '';
    html += '<span class="' + cls + '"' + clickAttr + '>★</span>';
  }
  html += '</div>';
  if (isOwner && current > 0) {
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

function renderPagination(totalItems, currentEndOrPage, isNoteMode) {
  const bar = document.getElementById('paginationBar');
  const activeIdx = isNoteMode ? notePage : currentPage;
  const hasPrev = activeIdx > 0;
  const hasNext = currentEndOrPage < totalItems;

  if (!hasPrev && !hasNext) {
    bar.classList.remove('visible');
    bar.innerHTML = '';
    return;
  }

  let buttonsHTML = '';
  if (hasPrev) buttonsHTML += '<button class="btn-page" onclick="prevPage()">← Less</button>';
  if (hasNext) buttonsHTML += '<button class="btn-page" onclick="nextPage()">More →</button>';

  const infoText = isNoteMode
    ? 'Page ' + currentEndOrPage + ' of ' + totalItems
    : 'Showing ' + currentEndOrPage + ' of ' + totalItems;

  bar.innerHTML =
    '<div class="page-buttons">' + buttonsHTML + '</div>' +
    '<span class="page-info">' + infoText + '</span>';
  bar.classList.add('visible');
}

function renderTable() {
  const isOwner = isWriteModeEnabled();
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

  if (isNoteTab(currentTab)) {
    renderNotePage(currentTab);
    return;
  }

  if (currentTab === 'removed') {
    renderPagination(0, 0, false);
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
  const colSpan = isOwner ? 4 : 3;
  if (filtered.length === 0) {
    const emptyMsg = query
      ? (isOwner
          ? 'No matching word in this tab — press <strong>Enter</strong> or click <strong>+ Add</strong> to add it.'
          : 'No matching word found.')
      : 'No words match your current filter.';
    tbody.innerHTML = '<tr><td colspan="' + colSpan + '" class="empty-state">' + emptyMsg + '</td></tr>';
    renderPagination(0, 0, false);
    return;
  }

  const pageSize = getRowsPerPage();
  const maxPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  if (currentPage > maxPage) currentPage = maxPage;

  const startIdx = currentPage * pageSize;
  const endIdx = Math.min(filtered.length, startIdx + pageSize);
  const visibleItems = filtered.slice(startIdx, endIdx);

  renderPagination(filtered.length, endIdx, false);

  tbody.innerHTML = visibleItems.map(function(item) {
    const safeWord = item.word.replace(/'/g, "\\'");
    const doneLabel = item.done
      ? (isMobile ? '↩' : '↩ Move to Learn')
      : (isMobile ? '✓' : '✓ Mark Done');
    const usLabel = isMobile ? '🔊🇺🇸' : '🔊 US';
    const ukLabel = isMobile ? '🔊🇬🇧' : '🔊 UK';
    const rowClass = item.id === highlightedWordId ? ' class="highlight-row"' : '';

    const actionsCellHTML = isOwner
      ? '<td class="actions-cell">' +
          '<div class="action-group">' +
            '<button class="pill-status ' + (item.done ? 'pill-done' : 'pill-learn') + '" onclick="toggleDone(' + item.id + ')" title="' + (item.done ? 'Move to Learn' : 'Mark Done') + '">' + doneLabel + '</button>' +
            '<button class="btn-icon btn-del" onclick="deleteWord(' + item.id + ')" title="Move to Removed">✕</button>' +
          '</div>' +
        '</td>'
      : '';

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
        actionsCellHTML +
      '</tr>'
    );
  }).join('');
}

window.addEventListener('resize', function() {
  if (editingNoteType) {
    updateEditorPagination(editingNoteType);
  } else {
    renderTable();
  }
});

renderTable();
pullFromGitHub();
pullAllNotesFromGitHub();
