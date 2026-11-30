import { readEpub } from "./epub.js";
import { listBooks, loadBook, addBook, deleteBook, savePosition, loadSettings, saveSettings } from "./storage.js";

const element = id => document.getElementById(id);
const ui = Object.fromEntries([
  "library", "reader", "notice", "import", "files", "empty", "books", "back", "book-title",
  "author", "percentage", "progress", "voice", "preview", "speed", "chapter", "content",
  "previous", "play", "next", "prepare-audio", "audio-status", "audio",
].map(id => [id, element(id)]));
const synth = window.speechSynthesis;
const mediaSession = navigator.mediaSession;
let voices = [];
let settings = { voice: "", rate: 1 };
let active;
let opening = false;
let playback = "";
let speechToken = 0;
let utterance;
let currentMark;
let marks = [];
let audioWorker;
let audioTimeout;
let track;

function notice(message = "", error = false) {
  ui.notice.textContent = message;
  ui.notice.classList.toggle("error", error);
  ui.notice.hidden = !message;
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
  const selected = voices.find(voice => voice.voiceURI === settings.voice) ||
    voices.find(voice => voice.lang.toLowerCase() === "fr-fr") || voices[0];
  ui.voice.replaceChildren(...voices.map(voice => option(voice.name + " (" + voice.lang + ")", voice.voiceURI)));
  if (selected) ui.voice.value = selected.voiceURI;
  else ui.voice.add(option("Aucune voix française locale", ""));
  ui.voice.disabled = !selected;
  updateControls();
}

function setSettings() {
  settings = { voice: ui.voice.value, rate: Number(ui.speed.value) };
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
    const book = await loadBook(record.id);
    if (!book) throw new Error("Ce livre n’est plus dans la bibliothèque.");
    const sentences = book.chapters.map(chapter => chapter.groups.flat());
    let total = 0;
    const offsets = sentences.map(chapter => {
      const offset = total;
      total += chapter.length;
      return offset;
    });
    active = { book, sentences, offsets, total, ...record.position };
    ui["book-title"].textContent = book.title;
    ui.author.textContent = book.author;
    ui.author.hidden = !book.author;
    ui.chapter.replaceChildren(...book.chapters.map((chapter, index) => option(chapter.title, index)));
    ui.library.hidden = true;
    ui.reader.hidden = false;
    refreshVoices();
    renderChapter();
    ui["book-title"].focus();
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
  updateReader();
}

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
  ui.play.disabled = !voices.length;
  ui.preview.disabled = !voices.length;
  ui.play.textContent = playback === "book" ? "⏸ Pause" :
    active?.finished ? "↻ Relire" : "▶ Lire";
  ui.preview.textContent = playback === "preview" ? "Arrêter l’aperçu" : "Écouter un aperçu";
  if (!active) return;
  const index = active.offsets[active.chapter] + active.sentence;
  ui.previous.disabled = !active.finished && index === 0;
  ui.next.disabled = active.finished || index === active.total - 1;
}

function revealSentence() {
  currentMark?.scrollIntoView({ block: "nearest" });
}

function checkpoint() {
  const { book, chapter, sentence, finished } = active;
  savePosition(book.id, { chapter, sentence, finished }, percentage())
    .catch(() => notice("La position de lecture n’a pas pu être enregistrée.", true));
}

function moveTo(chapter, sentence, finished = false) {
  const chapterChanged = active.chapter !== chapter;
  Object.assign(active, { chapter, sentence, finished });
  if (chapterChanged) renderChapter();
  else updateReader();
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

function clearAudioWorker() {
  audioWorker?.terminate();
  audioWorker = undefined;
  clearTimeout(audioTimeout);
  ui["prepare-audio"].disabled = false;
}

function clearTrack() {
  clearAudioWorker();
  if (track) {
    const { url } = track;
    track = undefined;
    ui.audio.pause();
    ui.audio.removeAttribute("src");
    ui.audio.load();
    URL.revokeObjectURL(url);
    if (mediaSession) {
      mediaSession.setActionHandler("play", null);
      mediaSession.setActionHandler("pause", null);
      mediaSession.metadata = null;
      mediaSession.playbackState = "none";
    }
    if (navigator.audioSession) navigator.audioSession.type = "auto";
  }
  ui.audio.hidden = true;
  ui["prepare-audio"].hidden = false;
  setAudioStatus();
}

function syncAudioPosition() {
  if (!track || !active) return;
  // Find the last sentence whose audio has started, including after a seek.
  let low = 0;
  let high = track.marks.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (track.marks[mid].time <= ui.audio.currentTime) low = mid;
    else high = mid;
  }
  const { chapter, sentence } = track.marks[low];
  if (chapter === active.chapter && sentence === active.sentence) return;
  moveTo(chapter, sentence);
  if (document.visibilityState === "visible") revealSentence();
}

ui["prepare-audio"].onclick = () => {
  stopSpeech();
  clearTrack();
  notice();
  if (active.finished) moveTo(0, 0);
  const sentences = [];
  for (let chapter = active.chapter; chapter < active.sentences.length && sentences.length < 1800; chapter++) {
    const start = chapter === active.chapter ? active.sentence : 0;
    for (let sentence = start; sentence < active.sentences[chapter].length && sentences.length < 1800; sentence++) {
      sentences.push({ chapter, sentence, text: active.sentences[chapter][sentence] });
    }
  }
  ui["prepare-audio"].disabled = true;
  setAudioStatus("Préparation de la piste en français…");
  const failed = () => {
    clearTrack();
    setAudioStatus("Impossible de préparer l’audio. Vérifie la connexion puis réessaie.");
  };
  let worker;
  try {
    worker = new Worker(new URL("./audio-worker.js", import.meta.url), { type: "module" });
  } catch {
    failed();
    return;
  }
  audioWorker = worker;
  audioTimeout = setTimeout(failed, 90000);
  worker.onerror = failed;
  worker.onmessage = ({ data }) => {
    if (worker !== audioWorker) return;
    clearAudioWorker();
    if (data.error) {
      failed();
      return;
    }
    track = { url: URL.createObjectURL(data.audio), marks: data.marks };
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    ui.audio.src = track.url;
    ui.audio.playbackRate = Number(ui.speed.value);
    ui.audio.hidden = false;
    ui["prepare-audio"].hidden = true;
    const minutes = Math.max(1, Math.round(data.duration / 60));
    setAudioStatus("Piste prête · environ " + minutes + " min. Lance l’audio, puis verrouille l’écran.");
  };
  worker.postMessage(sentences);
};

ui.audio.onplay = () => {
  if (!track || !active) return;
  stopSpeech();
  if (!mediaSession) return;
  mediaSession.setActionHandler("play", () => {
    if (track) ui.audio.play().catch(() => setAudioStatus("Relance la piste depuis l’application."));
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
  if (track && mediaSession) mediaSession.playbackState = "playing";
};
ui.audio.ontimeupdate = syncAudioPosition;
ui.audio.onpause = () => {
  if (track && mediaSession) mediaSession.playbackState = "paused";
  syncAudioPosition();
};
ui.audio.onerror = () => {
  if (!track) return;
  clearTrack();
  setAudioStatus("Le navigateur n’a pas pu lire la piste générée.");
};
ui.audio.onended = () => {
  if (!track) return;
  syncAudioPosition();
  clearTrack();
  advance();
  setAudioStatus(active.finished ? "Livre terminé." : "Fin de la piste. Prépare la suite pour continuer.");
};

function step(direction) {
  syncAudioPosition();
  clearTrack();
  const playing = playback === "book";
  stopSpeech();
  const { chapter, sentence, sentences, finished } = active;
  if (direction > 0) advance();
  else if (finished) moveTo(chapter, sentence);
  else if (sentence > 0) moveTo(chapter, sentence - 1);
  else if (chapter > 0) moveTo(chapter - 1, sentences[chapter - 1].length - 1);
  revealSentence();
  if (playing && !active.finished) {
    playback = "book";
    updateControls();
    readCurrent();
  }
}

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
  syncAudioPosition();
  clearTrack();
  stopSpeech();
  active = undefined;
  notice();
  ui.reader.hidden = true;
  ui.library.hidden = false;
  try { await refreshLibrary(); }
  catch { notice("Impossible d’actualiser la bibliothèque.", true); }
  window.scrollTo(0, 0);
  ui.import.focus();
};

ui.play.onclick = () => {
  syncAudioPosition();
  clearTrack();
  if (playback === "book") {
    stopSpeech();
    checkpoint();
    return;
  }
  stopSpeech();
  notice();
  if (active.finished) moveTo(0, 0);
  playback = "book";
  updateControls();
  checkpoint();
  readCurrent();
};

ui.preview.onclick = () => {
  ui.audio.pause();
  const wasPreview = playback === "preview";
  stopSpeech();
  if (wasPreview) return;
  notice();
  playback = "preview";
  updateControls();
  speak("Bonjour ! Voici un aperçu de la voix qui lira tes livres.", stopSpeech);
};

ui.voice.onchange = ui.speed.onchange = () => {
  const playing = playback === "book";
  stopSpeech();
  setSettings();
  if (track) ui.audio.playbackRate = Number(ui.speed.value);
  if (playing) {
    playback = "book";
    updateControls();
    readCurrent();
  }
};

ui.chapter.onchange = () => {
  clearTrack();
  stopSpeech();
  moveTo(Number(ui.chapter.value), 0);
  revealSentence();
};
ui.previous.onclick = () => step(-1);
ui.next.onclick = () => step(1);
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
  syncAudioPosition();
  stopSpeech();
});

async function initialize() {
  try {
    settings = await loadSettings() || settings;
    ui.speed.value = String(settings.rate);
    refreshVoices();
    await refreshLibrary();
    ui.import.disabled = false;
  } catch {
    notice("Le stockage local est indisponible. Essaie d’ouvrir l’application dans Safari.", true);
  }
}
initialize();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Cache hors ligne indisponible", error));
}
