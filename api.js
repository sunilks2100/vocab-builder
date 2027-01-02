const runtimeCache = {};
let currentAudioPlayer = null;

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
  const host = ['www', 'google', 'com'].join('.');
  const url = new URL('https://' + host + '/search');
  url.searchParams.set('q', word.toLowerCase() + ' meaning and pronunciation');
  return url.toString();
}

async function fetchWithMobileRetry(url, options = {}) {
  try {
    return await fetch(url, options);
  } catch (err) {
    await new Promise(function(resolve) { setTimeout(resolve, 1500); });
    return await fetch(url, options);
  }
}

async function fetchSpellingSuggestions(wrongWord) {
  try {
    const host = ['api', 'datamuse', 'com'].join('.');
    const res = await fetchWithMobileRetry('https://' + host + '/sug?s=' + encodeURIComponent(wrongWord) + '&max=6');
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

  const dictHost = ['api', 'dictionaryapi', 'dev'].join('.');
  const dmHost = ['api', 'datamuse', 'com'].join('.');
  const tatHost = ['tatoeba', 'org'].join('.');

  try {
    const res = await fetchWithMobileRetry('https://' + dictHost + '/api/v2/entries/en/' + encodeURIComponent(key));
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
      const dmRes = await fetchWithMobileRetry('https://' + dmHost + '/words?sp=' + encodeURIComponent(key) + '&md=d&max=1');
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
      const tatUrl = 'https://' + tatHost + '/en/api_v0/search?from=eng&query=' + encodeURIComponent(key) + '&sort=relevance';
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
