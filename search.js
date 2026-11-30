const fold = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr")
  .replace(/[’‘]/g, "'").replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/\s+/g, " ").trim();

export function indexText(sentences) {
  return sentences.map(chapter => {
    const offsets = [];
    let offset = 0;
    const rows = chapter.map(text => {
      const normalized = fold(text);
      offsets.push(offset);
      offset += normalized.length + 1;
      return normalized;
    });
    return { text: rows.join(" "), offsets };
  });
}

export function findText(index, query, limit = 100) {
  const needle = fold(query);
  const matches = [];
  if (!needle) return matches;
  for (let chapter = 0; chapter < index.length; chapter++) {
    const { text, offsets } = index[chapter];
    let cursor = 0;
    let sentence = 0;
    while (matches.length < limit) {
      const found = text.indexOf(needle, cursor);
      if (found < 0) break;
      while (offsets[sentence + 1] <= found) sentence++;
      let end = sentence;
      while (offsets[end + 1] < found + needle.length) end++;
      matches.push({ chapter, sentence, end });
      cursor = offsets[sentence + 1] ?? text.length;
    }
    if (matches.length === limit) break;
  }
  return matches;
}
