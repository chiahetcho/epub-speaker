const phonemizer = "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/";
const runtime = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.3/dist/";
const model = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fr/fr_FR/siwis/low/fr_FR-siwis-low.onnx";
const maxSeconds = 300;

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
  if (cache) cache.put(url, response.clone()).catch(() => {});
  return response;
}

function wav(samples, rate) {
  const bytes = new Uint8Array(44);
  const header = new DataView(bytes.buffer);
  const size = samples.length * 2;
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
  return new Blob([bytes, samples], { type: "audio/wav" });
}

self.onmessage = async ({ data: sentences }) => {
  let stage = "moteur";
  try {
    importScripts(runtime + "ort.wasm.min.js", phonemizer + "piper_phonemize.js");
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = runtime;
    stage = "téléchargement de la voix";
    const phonemes = [];
    const [config, weights, piper] = await Promise.all([
      voiceAsset(".json").then(res => res.json()),
      voiceAsset("").then(res => res.arrayBuffer()),
      createPiperPhonemize({
        locateFile: file => phonemizer + file,
        print: line => phonemes.push(JSON.parse(line).phonemes),
      }),
    ]);
    stage = "initialisation de la voix";
    const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
    const rate = config.audio.sample_rate;
    const { noise_scale, length_scale, noise_w } = config.inference;
    const scales = new ort.Tensor("float32", [noise_scale, length_scale, noise_w]);
    const chunks = [];
    const marks = [];
    let length = 0;
    let elapsedSecond = -1;
    let synthesized = 0;
    // Bound preparation time on slower phones while yielding a substantial initial track.
    const started = Date.now();
    for (let start = 0; start < sentences.length; start += 12) {
      const batch = sentences.slice(start, start + 12);
      phonemes.length = 0;
      stage = "prononciation";
      const result = piper.callMain([
        "--espeak_data", "/espeak-ng-data", "--language", config.espeak.voice,
        "--input", JSON.stringify(batch.map(({ text }) => ({ text }))),
      ]);
      if ((result != null && result !== 0) || phonemes.length !== batch.length) {
        throw new Error("Phonemization failed (" + result + ", " + phonemes.length + "/" + batch.length + ")");
      }
      stage = "synthèse";
      for (let i = 0; i < batch.length; i++) {
        // The phonemizer and this model can use different numeric dictionaries.
        // Encode the symbols using the voice model's own mapping.
        const mapping = config.phoneme_id_map;
        const pad = mapping["_"];
        const tokens = [...mapping["^"], ...pad];
        for (const phoneme of Array.from(phonemes[i]).flat()) {
          if (Object.hasOwn(mapping, phoneme)) tokens.push(...mapping[phoneme], ...pad);
        }
        tokens.push(...mapping["$"]);
        const ids = BigInt64Array.from(tokens, BigInt);
        const { output } = await session.run({
          input: new ort.Tensor("int64", ids, [1, ids.length]),
          input_lengths: new ort.Tensor("int64", [BigInt(ids.length)], [1]),
          scales,
        });
        const pcm = Int16Array.from(output.data, sample => Math.round(Math.max(-1, Math.min(1, sample)) * 32767));
        if (!pcm.length) throw new Error("Empty speech");
        if (length && (length + pcm.length) / rate > maxSeconds) break;
        const { chapter, sentence } = batch[i];
        marks.push({ chapter, sentence, time: length / rate });
        chunks.push(pcm);
        length += pcm.length;
        synthesized++;
        const seconds = Math.floor(length / rate);
        if (seconds !== elapsedSecond) {
          elapsedSecond = seconds;
          self.postMessage({ seconds });
        }
        if (seconds >= 20 && Date.now() - started > 35000) break;
      }
      if (synthesized < start + batch.length || Date.now() - started > 35000) break;
    }
    if (!length) throw new Error("No audio generated");
    const samples = new Int16Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    self.postMessage({ audio: wav(samples, rate), marks, duration: length / rate });
  } catch (error) {
    console.error("Erreur Piper", error);
    self.postMessage({ error: stage + ": " + String(error.message || error) });
  }
};
