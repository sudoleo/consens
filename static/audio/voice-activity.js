import { SileroVADJS } from "../vendor/silvero-vad-js/0.1.0/src/silero_vad.js";
import { loadWeights } from "../vendor/silvero-vad-js/0.1.0/src/weights_loader.js";

// Silero expects consecutive 32 ms frames at 16 kHz. Count actual samples,
// never wall time. A suspended tab or an interrupted mic is not a pause.
export class SpeechEnd {
  constructor(model, rate) {
    this.model = model;
    this.rate = rate;
    this.frame = new Float32Array(512);
    this.offset = this.sum = this.weight = this.samples = 0;
    this.evidence = this.quiet = 0;
    this.phase = "waiting";
  }

  push(chunk) {
    // Fractionally weighted box filter for detection only, also at 44.1 kHz.
    // The high quality Web Audio resampler handles the actual recording.
    const width = this.rate / 16000;
    for (let i = 0; i < chunk.length; i++) {
      let left = 1;
      while (left > 0) {
        const take = Math.min(left, width - this.weight);
        this.sum += chunk[i] * take;
        this.weight += take;
        left -= take;
        if (this.weight >= width) {
          this.frame[this.offset++] = this.sum / width;
          this.sum = this.weight = 0;
          if (this.offset === this.frame.length) {
            this.offset = 0;
            this.classify(this.model.process(this.frame));
          }
        }
      }
    }
    this.samples += chunk.length;
    return this.phase;
  }

  classify(probability) {
    if (!Number.isFinite(probability)) throw new Error("Missing speech score");
    // A transient (keys, taps) should not arm sending. Once we have speech,
    // a softer syllable suffices to interrupt the countdown.
    if (this.phase === "waiting") {
      // Short replies can contain under 150 ms of voiced sound. Accept
      // three very confident frames or require twice the evidence.
      this.evidence = Math.max(0, this.evidence + (probability >= .96 ? 2 : probability >= .65 ? 1 : -2));
      if (this.evidence >= 6) this.phase = "speaking";
      return;
    }
    this.quiet = probability < .32 ? this.quiet + 1 : 0;
    this.phase = this.quiet >= 48 ? "end" : this.quiet >= 25 ? "pause" : "speaking";
  }
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const folder = new URL("../vendor/silvero-vad-js/0.1.0/weights/", import.meta.url);
  const loaded = loadWeights(new URL("silero_vad_v5.bin", folder), new URL("silero_vad_v5.manifest.json", folder))
    .then(weights => {
      self.postMessage({ phase: "ready" });
      return new SileroVADJS(weights);
    }).catch(() => { self.postMessage({ phase: "failed" }); });
  let detector;
  self.onmessage = async ({ data }) => {
    try {
      const model = await loaded;
      if (!model) return;
      detector ??= new SpeechEnd(model, data.rate);
      const phase = detector.push(data.chunk);
      self.postMessage({ phase, samples: detector.samples });
    } catch {
      self.postMessage({ phase: "failed" });
    }
  };
}
