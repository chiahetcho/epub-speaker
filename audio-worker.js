const packageUrl = "https://cdn.jsdelivr.net/npm/@spelling-creator/spellophone@0.2.1/";

self.onmessage = async ({ data: sentences }) => {
  try {
    const { createEspeak, encodeWav } = await import(packageUrl + "dist/browser.js");
    const espeak = await createEspeak({
      dataUrl: packageUrl + "espeak-ng-data/",
      wasmUrl: packageUrl + "wasm/espeak-ng.wasm",
      languages: ["fr"],
    });
    espeak.setVoice("fr-fr");

    const chunks = [];
    const marks = [];
    let length = 0;
    let rate = 0;
    for (const { chapter, sentence, text } of sentences) {
      const { samples, sampleRate } = espeak.synthesize(text);
      rate = sampleRate;
      if (length && (length + samples.length) / rate > 20 * 60) break;
      marks.push({ chapter, sentence, time: length / rate });
      chunks.push(samples.slice());
      length += samples.length;
    }
    if (!length) throw new Error("No audio generated");
    const samples = new Int16Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    const audio = new Blob([encodeWav(samples, rate)], { type: "audio/wav" });
    self.postMessage({ audio, marks, duration: length / rate });
  } catch (error) {
    console.error("Erreur de synthèse locale", error);
    self.postMessage({ error: true });
  }
};
