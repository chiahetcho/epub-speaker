const phonemizer = "https://cdn.jsdelivr.net/npm/@spelling-creator/spellophone@0.2.1/";
const runtime = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.3/dist/";
const model = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fr/fr_FR/siwis/low/fr_FR-siwis-low.onnx";
const firstTrack = { seconds: 20, budgetMs: 4500 };
const bufferedTrack = { seconds: 110, budgetMs: 25000 };

function bufferBudget(seconds, playbackRate, slack) {
  return Math.max(1200, Math.min(bufferedTrack.budgetMs, seconds / playbackRate * 800 - slack));
}

async function voiceAsset(suffix) {
  const url = model + suffix;
  let cache;
  try {
    cache = await caches.open("epub-speaker:siwis:v1");
    const cached = await cache.match(url);
    if (cached) return cached;
  } catch {
    // Download normally if Cache Storage is unavailable.
  }
  let response = await fetch(url).catch(() => null);
  if (!response?.ok) response = await fetch(url + "?download=true&retry=" + Date.now());
  if (!response.ok) throw new Error("Voice download failed: " + response.status);
  if (!cache) return response;
  try {
    // Store the download before loading it into the inference engine.
    await cache.put(url, response);
    const cached = await cache.match(url);
    if (cached) return cached;
  } catch {
    if (!response.bodyUsed) return response;
  }
  response = await fetch(url);
  if (!response.ok) throw new Error("Voice download unavailable: " + response.status);
  return response;
}

function wav(chunks, length, rate) {
  const bytes = new Uint8Array(44);
  const header = new DataView(bytes.buffer);
  const size = length * 2;
  bytes.set([82, 73, 70, 70], 0); // RIFF
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  header.setUint32(4, size + 36, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  bytes.set([100, 97, 116, 97], 36); // data
  header.setUint32(40, size, true);
  return new Blob([bytes, ...chunks], { type: "audio/wav" });
}

self.onmessage = async ({ data: { sentences, startFast, bufferSeconds, playbackRate } }) => {
  let stage = "moteur";
  try {
    stage = "chargement de la prononciation";
    const { createEspeak } = await import(phonemizer + "dist/browser.js");
    let espeak = await createEspeak({
      dataUrl: phonemizer + "espeak-ng-data/",
      wasmUrl: phonemizer + "wasm/espeak-ng.wasm",
      languages: ["fr"],
    });
    espeak.setVoice("fr-fr");
    const config = await voiceAsset(".json").then(response => response.json());
    const mapping = config.phoneme_id_map;

    // Convert to IDs before allocating the neural engine's model memory.
    const input = sentences.map(({ text, ...position }) => {
      const phonemes = espeak.phonemes(text);
      const ids = [...mapping["^"], ...mapping["_"]];
      const punctuation = text.trim().match(/[.!?,;:]$/)?.[0];
      for (const phoneme of phonemes.replace(/\n/g, " ")) {
        if (Object.hasOwn(mapping, phoneme)) ids.push(...mapping[phoneme], ...mapping["_"]);
      }
      if (punctuation && !phonemes.endsWith(punctuation)) {
        ids.push(...mapping[punctuation], ...mapping["_"]);
      }
      ids.push(...mapping["$"]);
      return { ...position, ids: BigInt64Array.from(ids, BigInt) };
    });
    espeak.dispose?.();
    espeak = null;

    stage = "chargement de la voix";
    self.postMessage({ phase: "Chargement de la voix française…" });
    importScripts(runtime + "ort.wasm.min.js");
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = runtime;
    let weights = await voiceAsset("").then(response => response.arrayBuffer());
    const session = await ort.InferenceSession.create(weights, {
      executionProviders: ["wasm"],
      enableCpuMemArena: false,
      enableMemPattern: false,
      graphOptimizationLevel: "basic",
    });
    weights = null;
    const rate = config.audio.sample_rate;
    const { noise_scale, length_scale, noise_w } = config.inference;
    const scales = new ort.Tensor("float32", [noise_scale, length_scale, noise_w]);
    let chunks = [];
    let marks = [];
    let length = 0;
    let elapsedSecond = -1;
    let started = performance.now();
    let initial = startFast;
    let target = initial ? firstTrack : {
      ...bufferedTrack, budgetMs: bufferBudget(bufferSeconds, playbackRate, 1600),
    };
    stage = "synthèse";
    for (const { chapter, sentence, ids } of input) {
      const { output } = await session.run({
        input: new ort.Tensor("int64", ids, [1, ids.length]),
        input_lengths: new ort.Tensor("int64", [BigInt(ids.length)], [1]),
        scales,
      });
      const pcm = Int16Array.from(output.data, sample =>
        Math.round(Math.max(-1, Math.min(1, sample)) * 32767));
      output.dispose?.();
      if (!pcm.length) throw new Error("Empty speech");
      marks.push({ chapter, sentence, time: length / rate });
      chunks.push(pcm);
      length += pcm.length;
      const seconds = Math.floor(length / rate);
      if (seconds !== elapsedSecond) {
        elapsedSecond = seconds;
        self.postMessage({ seconds });
      }
      if (seconds >= target.seconds || (seconds >= 5 && performance.now() - started >= target.budgetMs)) {
        if (!initial) break;
        if (marks.length === input.length) break;
        const duration = length / rate;
        self.postMessage({ audio: wav(chunks, length, rate), marks, duration, final: false });
        chunks = [];
        marks = [];
        length = 0;
        elapsedSecond = -1;
        started = performance.now();
        initial = false;
        target = { ...bufferedTrack, budgetMs: bufferBudget(duration, playbackRate, 0) };
      }
    }
    await session.release();
    if (!length) throw new Error("No audio generated");
    self.postMessage({ audio: wav(chunks, length, rate), marks, duration: length / rate, final: true });
  } catch (error) {
    console.error("Erreur Piper", error);
    self.postMessage({ error: stage + ": " + String(error.message || error) });
  }
};
