import { findText, indexText } from "./search.js";
import { chapterVersion, readEpub, relocatePosition } from "./epub.js";
import { listBooks, loadBook, addBook, deleteBook, savePosition, loadSettings, saveSettings, updateChapters, loadChapterAudio } from "./storage.js";

const element = id => document.getElementById(id);
const ui = Object.fromEntries([
  "library", "reader", "notice", "reader-notice", "import", "files", "empty", "books", "back", "book-title",
  "author", "chapter-name", "search-toggle", "search-close", "percentage", "progress", "voice", "speed", "chapter", "content",
  "previous", "play", "next", "audio-status", "audio", "search-panel", "search-form", "search-query",
  "search-status", "search-results", "chapter-scroll",
].map(id => [id, element(id)]));
const synth = window.speechSynthesis;
const mediaSession = navigator.mediaSession;
let voices = [];
const neuralVoice = "local-fr";
const preparationKey = "epub-speaker:lecture-en-preparation";
let settings = { voice: neuralVoice, rate: 1 };
let active;
let opening = false;
let playback = "";
let speechToken = 0;
let utterance;
let currentMark;
let marks = [];
let track;
let audioLoad = 0;
let preparation;
let queuedTrack;
let priming = false;

function notice(message = "", error = false) {
  const target = ui.reader.hidden ? ui.notice : ui["reader-notice"];
  target.textContent = message;
  target.classList.toggle("error", error);
  target.hidden = !message;
}

function errorMessage(error, fallback) {
  if (error?.name === "QuotaExceededError") return "Il manque de place pour enregistrer ce livre sur cet iPhone.";
  return error?.name === "Error" ? error.message : fallback;
}

function option(label, value) {
  return new Option(label, value);
}

function refreshVoices() {
  voices = (synth?.getVoices() || []).filter(voice => /^fr(?:[-_]|$)/i.test(voice.lang) && voice.localService);
  const systemVoice = preferredSystemVoice();
  ui.voice.replaceChildren(option("Français · écran verrouillé", neuralVoice), ...voices.map(voice =>
    option(voice.name + " · écran allumé", voice.voiceURI)));
  ui.voice.value = settings.voice === neuralVoice ? neuralVoice : systemVoice?.voiceURI || neuralVoice;
  updateControls();
}

function preferredSystemVoice() {
  return voices.find(voice => voice.voiceURI === settings.voice) ||
    voices.find(voice => voice.lang.toLowerCase() === "fr-fr") || voices[0];
}

function setSettings() {
  settings = { voice: ui.voice.value, rate: Number(ui.speed.value), voiceVersion: 2 };
  saveSettings(settings).catch(() => notice("Les réglages de voix n’ont pas pu être enregistrés.", true));
}

async function refreshLibrary() {
  const books = await listBooks();
  books.sort((a, b) => b.updated - a.updated);
  ui.empty.hidden = books.length > 0;
  ui.books.replaceChildren(...books.map(record => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.className = "book";
    const mark = document.createElement("span");
    mark.className = "book-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = Array.from(record.title)[0]?.toLocaleUpperCase("fr") || "É";
    const info = document.createElement("span");
    info.className = "book-info";
    const title = document.createElement("strong");
    title.textContent = record.title;
    const detail = document.createElement("small");
    const progress = record.position.finished ? "Terminé" : record.percent + " % lu";
    detail.textContent = [record.author, progress].filter(Boolean).join(" · ");
    info.append(title, detail);
    button.append(mark, info);
    button.onclick = () => openBook(record);
    const remove = document.createElement("button");
    remove.className = "remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "Retirer " + record.title);
    remove.onclick = async () => {
      if (!confirm("Retirer « " + record.title + " » de la bibliothèque ? Sa progression sera effacée.")) return;
      try {
        await deleteBook(record.id);
        await refreshLibrary();
      } catch {
        notice("Impossible de retirer ce livre.", true);
      }
    };
    li.append(button, remove);
    return li;
  }));
}

async function openBook(record) {
  if (opening) return;
  opening = true;
  notice();
  try {
    let book = await loadBook(record.id);
    if (!book) throw new Error("Ce livre n’est plus dans la bibliothèque.");
    let position = record.position;
    if (book.epub && book.chapterVersion !== chapterVersion) {
      try {
        const revised = await readEpub(book.epub, book.title);
        const relocated = relocatePosition(revised.chapters, book.chapters, position);
        const updated = { ...book, chapters: revised.chapters, chapterVersion };
        await updateChapters(updated, relocated);
        book = updated;
        position = relocated;
      } catch (error) {
        console.warn("Impossible de mettre à jour les chapitres", error);
      }
    }
    const sentences = book.chapters.map(chapter => chapter.groups.flat());
    let total = 0;
    const offsets = sentences.map(chapter => {
      const offset = total;
      total += chapter.length;
      return offset;
    });
    active = { book, sentences, offsets, total, ...position };
    ui["book-title"].textContent = book.title;
    ui.author.textContent = book.author;
    ui.chapter.replaceChildren(...book.chapters.map((chapter, index) =>
      option("　".repeat(Math.min(chapter.level || 0, 6)) + chapter.title, index)));
    ui.library.hidden = true;
    ui.reader.hidden = false;
    document.body.classList.add("reading");
    refreshVoices();
    renderChapter();
    setSearchOpen(false);
    ui["search-query"].value = "";
    ui["search-status"].textContent = "";
    ui["search-results"].replaceChildren();
    refreshChapterAudio();
    ui["book-title"].focus({ preventScroll: true });
    if (record.percent || active.sentence) revealSentence();
  } catch (error) {
    notice(errorMessage(error, "Impossible d’ouvrir ce livre."), true);
  } finally {
    opening = false;
  }
}

function renderChapter() {
  const { book, chapter } = active;
  ui.chapter.value = String(chapter);
  ui["chapter-name"].textContent = book.chapters[chapter].title;
  currentMark = undefined;
  marks = [];
  const paragraphs = document.createDocumentFragment();
  for (const group of book.chapters[chapter].groups) {
    const p = document.createElement("p");
    group.forEach((sentence, index) => {
      if (index) p.append(" ");
      const span = document.createElement("span");
      span.className = "sentence";
      span.textContent = sentence;
      marks.push(span);
      p.append(span);
    });
    paragraphs.append(p);
  }
  ui.content.replaceChildren(paragraphs);
  ui.content.scrollTop = 0;
  updateChapterScroll();
  updateReader();
}

function updateChapterScroll() {
  const rail = ui["chapter-scroll"];
  const { clientHeight, scrollHeight, scrollTop } = ui.content;
  const range = scrollHeight - clientHeight;
  rail.hidden = !clientHeight || range <= 1 || !ui["search-panel"].hidden;
  if (rail.hidden) return;
  const height = rail.clientHeight;
  const thumbHeight = Math.min(height, Math.max(22, height * clientHeight / scrollHeight));
  const ratio = Math.min(1, Math.max(0, scrollTop / range));
  const thumb = rail.firstElementChild;
  thumb.style.height = thumbHeight + "px";
  thumb.style.transform = "translateY(" + (height - thumbHeight) * ratio + "px)";
}

ui.content.addEventListener("scroll", updateChapterScroll, { passive: true });
new ResizeObserver(updateChapterScroll).observe(ui.content);

function percentage() {
  if (active.finished) return 100;
  return Math.floor(100 * (active.offsets[active.chapter] + active.sentence) / active.total);
}

function updateReader() {
  currentMark?.removeAttribute("aria-current");
  currentMark = active.finished ? undefined : marks[active.sentence];
  currentMark?.setAttribute("aria-current", "true");
  const percent = percentage();
  ui.progress.value = percent;
  ui.percentage.textContent = percent + " %";
  updateControls();
}

function updateControls() {
  const state = preparation && !track ? "cancel" :
    playback === "book" || (track && !ui.audio.paused) ? "pause" : "play";
  ui.play.dataset.state = state;
  ui.play.setAttribute("aria-label", state === "cancel" ? "Annuler la préparation" :
    state === "pause" ? "Pause" : active?.finished ? "Relire" : "Lire");
  if (!active) return;
  ui.play.disabled = !track && !preparation && active.audioLoading;
  ui.previous.disabled = active.chapter === 0;
  ui.next.disabled = active.chapter === active.book.chapters.length - 1;
}

function revealSentence() {
  if (!currentMark) return;
  const pane = ui.content.getBoundingClientRect();
  const mark = currentMark.getBoundingClientRect();
  const margin = 16;
  if (mark.top < pane.top + margin) ui.content.scrollTop += mark.top - pane.top - margin;
  else if (mark.bottom > pane.bottom - margin) ui.content.scrollTop += mark.bottom - pane.bottom + margin;
}

function checkpoint() {
  const { book, chapter, sentence, finished, audioPosition } = active;
  savePosition(book.id, { chapter, sentence, finished, audioPosition }, percentage())
    .catch(() => notice("La position de lecture n’a pas pu être enregistrée.", true));
}

function moveTo(chapter, sentence, finished = false) {
  const chapterChanged = active.chapter !== chapter;
  Object.assign(active, { chapter, sentence, finished, audioPosition: undefined });
  if (chapterChanged) {
    renderChapter();
    refreshChapterAudio();
  } else updateReader();
  checkpoint();
}

function advance() {
  const { chapter, sentence, sentences } = active;
  if (sentence + 1 < sentences[chapter].length) moveTo(chapter, sentence + 1);
  else if (chapter + 1 < sentences.length) moveTo(chapter + 1, 0);
  else moveTo(chapter, sentence, true);
}

function stopSpeech() {
  speechToken++;
  if (playback || utterance) synth?.cancel();
  playback = "";
  utterance = undefined;
  updateControls();
}

function speak(text, done) {
  const token = ++speechToken;
  const voice = voices.find(candidate => candidate.voiceURI === ui.voice.value);
  if (!voice) {
    stopSpeech();
    notice("Aucune voix française locale n’est disponible sur cet appareil.", true);
    return;
  }
  utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = Number(ui.speed.value);
  utterance.onend = () => {
    if (token !== speechToken) return;
    utterance = undefined;
    done();
  };
  utterance.onerror = event => {
    if (token !== speechToken) return;
    stopSpeech();
    if (!["canceled", "interrupted"].includes(event.error)) {
      notice("La voix n’a pas pu démarrer. Essaie une autre voix française.", true);
    }
  };
  synth.speak(utterance);
}

function readCurrent() {
  revealSentence();
  speak(active.sentences[active.chapter][active.sentence], () => {
    advance();
    if (active.finished) {
      stopSpeech();
      notice("Livre terminé.");
    } else readCurrent();
  });
}

function setAudioStatus(message = "") {
  ui["audio-status"].textContent = message;
  ui["audio-status"].hidden = !message;
}

async function refreshChapterAudio() {
  const { book, chapter } = active;
  const load = ++audioLoad;
  active.chapterAudio = undefined;
  active.audioLoading = true;
  updateControls();
  try {
    const audio = await loadChapterAudio(book.id, chapter);
    if (load !== audioLoad) return;
    active.chapterAudio = audio;

  } catch {
    // Direct synthesis is still available if a previously imported track cannot be read.
  } finally {
    if (load === audioLoad) {
      active.audioLoading = false;
      updateControls();
    }
  }
}

function setPreparationMarker(value) {
  try {
    if (value) localStorage.setItem(preparationKey, JSON.stringify(value));
    else localStorage.removeItem(preparationKey);
  } catch {
    // Playback also works when storage for crash recovery is unavailable.
  }
}

function stopPreparation() {
  if (!preparation) return;
  preparation.worker.terminate();
  clearTimeout(preparation.timeout);
  preparation = undefined;
  setPreparationMarker();
}

function clearTrack() {
  stopPreparation();
  queuedTrack = undefined;
  if (track || priming) {
    const url = track?.url;
    track = undefined;
    priming = false;
    ui.audio.loop = false;
    ui.audio.pause();
    ui.audio.removeAttribute("src");
    ui.audio.load();
    if (url) URL.revokeObjectURL(url);
    if (mediaSession) {
      mediaSession.setActionHandler("play", null);
      mediaSession.setActionHandler("pause", null);
      mediaSession.metadata = null;
      mediaSession.playbackState = "none";
    }
    if (navigator.audioSession) navigator.audioSession.type = "auto";
  }
  setAudioStatus();
  updateControls();
}

function audioIndex(offsets, target) {
  let low = 0;
  let high = offsets.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] <= target) low = mid;
    else high = mid;
  }
  return low;
}

function syncAudioPosition(force = false) {
  if (!track?.duration || !active || ui.audio.seeking) return;
  const time = ui.audio.currentTime;
  if (track.marks) {
    const { chapter, sentence } = track.marks[audioIndex(track.offsets, time)];
    if (chapter !== active.chapter || sentence !== active.sentence) {
      moveTo(chapter, sentence);
      if (document.visibilityState === "visible") revealSentence();
    }
    return;
  }
  const last = active.audioPosition?.time ?? -1;
  if (force !== true && Math.abs(time - last) < 1) return;
  const index = audioIndex(track.offsets, time / track.duration * track.total);
  active.audioPosition = { revision: track.revision, time };
  if (active.sentence !== index) {
    active.sentence = index;
    updateReader();
    if (document.visibilityState === "visible") revealSentence();
  }
  checkpoint();
}

function startSystemVoice() {
  playback = "book";
  updateControls();
  checkpoint();
  readCurrent();
}

function neuralFailed(error) {
  if (error) {
    ui["audio-status"].dataset.error = error.message || String(error);
    console.warn("La voix locale n’a pas démarré", error.message || error);
  }
  clearTrack();
  const fallback = preferredSystemVoice();
  if (!fallback) {
    setAudioStatus("La voix locale n’a pas pu démarrer. Réessaie avec une connexion Internet.");
    return;
  }
  settings.voice = fallback.voiceURI;
  ui.voice.value = fallback.voiceURI;
  setAudioStatus("La voix Apple prend le relais. Garde l’écran allumé pour continuer.");
  startSystemVoice();
}

function primeAudio() {
  priming = true;
  if (navigator.audioSession) navigator.audioSession.type = "playback";
  ui.audio.src = new URL("./silence.wav", import.meta.url);
  ui.audio.loop = true;
  ui.audio.play().catch(() => {});
}

function playGenerated({ audio, marks }) {
  priming = false;
  ui.audio.loop = false;
  track = { url: URL.createObjectURL(audio), marks, offsets: marks.map(mark => mark.time), fraction: 0 };
  ui.audio.src = track.url;
  ui.audio.playbackRate = Number(ui.speed.value);
  updateControls();
  playTrack();
}

function followingSentence({ chapter, sentence }) {
  if (sentence + 1 < active.sentences[chapter].length) return { chapter, sentence: sentence + 1 };
  if (chapter + 1 < active.sentences.length) return { chapter: chapter + 1, sentence: 0 };
}

function prepareBatch(position, startFast = false, bufferSeconds = 0) {
  if (!position) return;
  const sentences = [];
  for (let chapter = position.chapter; chapter < active.sentences.length && sentences.length < 100; chapter++) {
    const start = chapter === position.chapter ? position.sentence : 0;
    for (let sentence = start; sentence < active.sentences[chapter].length && sentences.length < 100; sentence++) {
      sentences.push({ chapter, sentence, text: active.sentences[chapter][sentence] });
    }
  }
  const failed = error => {
    if (!track) {
      neuralFailed(error);
      return;
    }
    // A failure in the next passage should not interrupt the current one.
    stopPreparation();
  };
  let worker;
  try {
    worker = new Worker(new URL("./audio-worker.js", import.meta.url));
  } catch (error) {
    failed(error);
    return;
  }
  preparation = { worker, timeout: setTimeout(failed, 180000) };
  setPreparationMarker({ id: active.book.id, started: Date.now() });
  updateControls();
  worker.onerror = event => {
    if (preparation?.worker === worker) failed(event.message || "Moteur indisponible");
  };
  worker.onmessage = ({ data }) => {
    if (preparation?.worker !== worker) return;
    if (data.phase || typeof data.seconds === "number") {
      if (!track) setAudioStatus(data.phase || "Préparation de l’audio · " + data.seconds + " s générées");
      return;
    }
    if (data.error) {
      failed(data.error);
      return;
    }
    if (data.final) stopPreparation();
    if (track) {
      queuedTrack = data;
    } else {
      playGenerated(data);
      if (data.final) prepareBatch(followingSentence(data.marks.at(-1)), false, data.duration);
    }
  };
  worker.postMessage({ sentences, startFast, bufferSeconds, playbackRate: Number(ui.speed.value) });
}

function startNeuralVoice() {
  clearTrack();
  delete ui["audio-status"].dataset.error;
  setAudioStatus("Préparation de la voix française…");
  primeAudio();
  checkpoint();
  prepareBatch(active, true);
}

function startChapterAudio() {
  const { chapter, chapterAudio, sentences, audioPosition, sentence } = active;
  let total = 0;
  const offsets = sentences[chapter].map(text => {
    const offset = total;
    total += text.length + 6;
    return offset;
  });
  const resume = audioPosition?.revision === chapterAudio.revision ? audioPosition.time : null;
  track = { url: URL.createObjectURL(chapterAudio.data), offsets, total, revision: chapterAudio.revision,
    fraction: offsets[sentence] / total, resume };
  if (navigator.audioSession) navigator.audioSession.type = "playback";
  ui.audio.src = track.url;
  ui.audio.playbackRate = Number(ui.speed.value);
  playTrack();
}

ui.audio.onloadedmetadata = () => {
  if (!track || !Number.isFinite(ui.audio.duration) || ui.audio.duration <= 0) return;
  track.duration = ui.audio.duration;
  const start = track.resume ?? track.fraction * track.duration;
  ui.audio.currentTime = Math.max(0, Math.min(start, track.duration - 0.05));
};

function playTrack() {
  const current = track;
  ui.audio.play().catch(() => {
    if (track === current) setAudioStatus("Piste prête. Appuie sur Lire pour la lancer.");
    updateControls();
  });
}

ui.audio.onplay = () => {
  if (!track || !active) return;
  stopSpeech();
  if (!mediaSession) return;
  mediaSession.setActionHandler("play", () => {
    if (track) playTrack();
  });
  mediaSession.setActionHandler("pause", () => {
    if (track) ui.audio.pause();
  });
  if (typeof MediaMetadata === "function") {
    mediaSession.metadata = new MediaMetadata({
      title: active.book.title,
      artist: active.book.author || "EPUB Speaker",
      artwork: [{ src: new URL("./icon-512.png", import.meta.url).href, sizes: "512x512", type: "image/png" }],
    });
  }
};
ui.audio.onplaying = () => {
  if (!track) return;
  if (mediaSession) mediaSession.playbackState = "playing";
  setAudioStatus();
  updateControls();
};
ui.audio.ontimeupdate = syncAudioPosition;
ui.audio.onpause = () => {
  if (track && mediaSession) mediaSession.playbackState = "paused";
  syncAudioPosition(true);
  updateControls();
};
ui.audio.onerror = () => {
  if (!track) return;
  clearTrack();
  setAudioStatus("Le navigateur n’a pas pu lire la piste générée.");
};
ui.audio.onended = () => {
  if (!track) return;
  if (track.marks) {
    syncAudioPosition(true);
    const finishedTrack = track;
    track = undefined;
    advance();
    if (active.finished) {
      // Restore the track briefly so cleanup clears the media element and its controls.
      track = finishedTrack;
      clearTrack();
      setAudioStatus("Livre terminé.");
      return;
    }
    if (queuedTrack) {
      const next = queuedTrack;
      queuedTrack = undefined;
      playGenerated(next);
      prepareBatch(followingSentence(next.marks.at(-1)), false, next.duration);
    } else {
      setAudioStatus("Préparation de la suite…");
      primeAudio();
      if (!preparation) prepareBatch(active, true);
      updateControls();
    }
    URL.revokeObjectURL(finishedTrack.url);
    return;
  }
  clearTrack();
  const lastChapter = active.book.chapters.length - 1;
  if (active.chapter < lastChapter) {
    moveTo(active.chapter + 1, 0);
    setAudioStatus("Chapitre terminé. Appuie sur Lire pour continuer.");
  } else {
    moveTo(lastChapter, active.sentences[lastChapter].length - 1, true);
    setAudioStatus("Livre terminé.");
  }
};

function jumpTo(chapter, sentence = 0) {
  if (chapter < 0 || chapter >= active.book.chapters.length) return;
  clearTrack();
  stopSpeech();
  notice();
  moveTo(chapter, sentence);
  revealSentence();
}

ui.content.addEventListener("click", event => {
  if (!active || track || preparation || ui.voice.value === neuralVoice ||
      window.getSelection()?.isCollapsed === false) return;
  const sentence = marks.indexOf(event.target.closest(".sentence"));
  if (sentence < 0) return;
  const wasPlaying = playback === "book";
  jumpTo(active.chapter, sentence);
  if (wasPlaying) startSystemVoice();
});

function setSearchOpen(open, restoreFocus = false) {
  ui["search-panel"].hidden = !open;
  ui.content.inert = open;
  updateChapterScroll();
  ui["search-toggle"].setAttribute("aria-expanded", String(open));
  if (open) ui["search-query"].focus({ preventScroll: true });
  else if (restoreFocus) ui["search-toggle"].focus({ preventScroll: true });
}

ui["search-toggle"].onclick = () => setSearchOpen(ui["search-panel"].hidden, true);
ui["search-close"].onclick = () => setSearchOpen(false, true);
ui["search-panel"].onkeydown = event => {
  if (event.key === "Escape") setSearchOpen(false, true);
};
ui["search-form"].onsubmit = event => {
  event.preventDefault();
  if (!active) return;
  const query = ui["search-query"].value.trim();
  ui["search-results"].replaceChildren();
  ui["search-status"].textContent = "";
  if (!query) return;
  active.searchIndex ||= indexText(active.sentences);
  const matches = findText(active.searchIndex, query, 101);
  ui["search-status"].textContent = matches.length > 100 ? "100 premiers résultats" :
    matches.length === 0 ? "Aucun résultat" : matches.length + (matches.length === 1 ? " résultat" : " résultats");
  const list = document.createDocumentFragment();
  for (const { chapter, sentence, end } of matches.slice(0, 100)) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const title = document.createElement("strong");
    title.textContent = active.book.chapters[chapter].title;
    const excerpt = document.createElement("span");
    const found = active.sentences[chapter].slice(sentence, end + 1).join(" ");
    excerpt.textContent = found.length > 360 ? found.slice(0, 359) + "…" : found;
    button.append(title, excerpt);
    button.onclick = () => {
      setSearchOpen(false);
      jumpTo(chapter, sentence);
      if (currentMark) {
        currentMark.tabIndex = -1;
        currentMark.focus({ preventScroll: true });
      }
    };
    li.append(button);
    list.append(li);
  }
  ui["search-results"].append(list);
};
ui["search-query"].onsearch = () => {
  if (!ui["search-query"].value) ui["search-form"].requestSubmit();
};

ui.import.onclick = () => ui.files.click();
ui.files.onchange = async () => {
  const files = Array.from(ui.files.files);
  if (!files.length) return;
  ui.files.value = "";
  ui.import.disabled = true;
  const failures = [];
  let imported = 0;
  try {
    for (const file of files) {
      notice("Import de « " + file.name + " »…");
      try {
        const book = await readEpub(file);
        const id = crypto.randomUUID();
        await addBook({ ...book, id, epub: file.slice(0, file.size, "application/epub+zip") }, {
          id, title: book.title, author: book.author, updated: Date.now(),
          position: { chapter: 0, sentence: 0, finished: false }, percent: 0,
        });
        imported++;
      } catch (error) {
        failures.push(file.name + " — " + errorMessage(error, "Import impossible. Vérifie que le fichier est un EPUB sans DRM."));
      }
    }
    await refreshLibrary();
    const success = imported === 1 ? "1 livre importé." : imported + " livres importés.";
    notice([imported ? success : "", ...failures].filter(Boolean).join(" "), failures.length > 0);
  } catch {
    notice("Impossible d’actualiser la bibliothèque.", true);
  } finally {
    ui.import.disabled = false;
  }
};

ui.back.onclick = async () => {
  syncAudioPosition(true);
  clearTrack();
  stopSpeech();
  audioLoad++;
  active = undefined;
  notice();
  ui.reader.hidden = true;
  document.body.classList.remove("reading");
  ui.library.hidden = false;
  try { await refreshLibrary(); }
  catch { notice("Impossible d’actualiser la bibliothèque.", true); }
  window.scrollTo(0, 0);
  ui.import.focus();
};

ui.play.onclick = () => {
  if (track) {
    if (ui.audio.paused) playTrack();
    else ui.audio.pause();
    return;
  }
  if (preparation) {
    clearTrack();
    return;
  }
  if (playback === "book") {
    stopSpeech();
    checkpoint();
    return;
  }
  notice();
  if (active.finished) jumpTo(0, 0);
  if (active.chapterAudio) {
    startChapterAudio();
    return;
  }
  if (ui.voice.value === neuralVoice) startNeuralVoice();
  else startSystemVoice();
};

ui.voice.onchange = () => {
  syncAudioPosition(true);
  clearTrack();
  stopSpeech();
  setSettings();
};

ui.speed.onchange = () => {
  setSettings();
  if (track) ui.audio.playbackRate = Number(ui.speed.value);
  if (playback === "book") {
    stopSpeech();
    playback = "book";
    updateControls();
    readCurrent();
  }
};

ui.chapter.onchange = () => jumpTo(Number(ui.chapter.value));
ui.previous.onclick = () => jumpTo(active.chapter - 1);
ui.next.onclick = () => jumpTo(active.chapter + 1);
synth?.addEventListener("voiceschanged", refreshVoices);
window.addEventListener("pageshow", refreshVoices);
document.addEventListener("visibilitychange", () => {
  syncAudioPosition();
  if (document.visibilityState === "visible") {
    refreshVoices();
    if (ui.audio.ended && track) ui.audio.onended();
  }
});
window.addEventListener("pagehide", () => {
  syncAudioPosition(true);
  stopSpeech();
});

async function initialize() {
  try {
    const saved = await loadSettings();
    if (saved) settings = { ...saved, voice: saved.voiceVersion === 2 ? saved.voice : neuralVoice };
    let recovery;
    try { recovery = JSON.parse(localStorage.getItem(preparationKey)); } catch {}
    setPreparationMarker();
    refreshVoices();
    if (recovery && Date.now() - recovery.started < 15 * 60 * 1000) {
      settings.voice = preferredSystemVoice()?.voiceURI || "";
    }
    ui.speed.value = String(settings.rate);
    refreshVoices();
    await refreshLibrary();
    ui.import.disabled = false;
    if (recovery && Date.now() - recovery.started < 15 * 60 * 1000) {
      const record = (await listBooks()).find(book => book.id === recovery.id);
      if (record) {
        await openBook(record);
        setAudioStatus("La préparation a été interrompue. Appuie sur Lire pour reprendre.");
      }
    }
  } catch {
    notice("Le stockage local est indisponible. Essaie d’ouvrir l’application dans Safari.", true);
  }
}
initialize();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(error => console.warn("Cache hors ligne indisponible", error));
}
