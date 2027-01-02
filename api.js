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
        // Only accept Datamuse definitions if the returned word is an EXACT spelling match
        if (dmData[0] && dmData[0].word && dmData[0].word.toLowerCase() === key && dmData[0].defs) {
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
