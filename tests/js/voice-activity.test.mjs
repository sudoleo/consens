import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { SpeechEnd } from "../../static/audio/voice-activity.js";
import { SileroVADJS } from "../../static/vendor/silvero-vad-js/0.1.0/src/silero_vad.js";
import { loadWeightsFromBuffers } from "../../static/vendor/silvero-vad-js/0.1.0/src/weights_loader.js";

const read = file => readFileSync(new URL("../../static/" + file, import.meta.url));

describe("local end of speech", () => {
  it.each([16000, 44100, 48000])("counts actual frames at %d Hz across arbitrary chunk boundaries", rate => {
    const process = vi.fn(frame => {
      expect(frame).toHaveLength(512);
      expect(frame[0]).toBeCloseTo(.125);
      expect(frame[511]).toBeCloseTo(.125);
      return 0;
    });
    const detector = new SpeechEnd({ process }, rate);
    const samples = new Float32Array(rate * 4 + 1).fill(.125);
    for (let i = 0; i < samples.length; i += 2048) detector.push(samples.subarray(i, i + 2048));
    expect(detector.samples).toBe(samples.length);
    expect(process).toHaveBeenCalledTimes(125);
    expect(detector.phase).toBe("waiting");
  });

  it("does not arm on taps, aborts a pending send on soft speech and waits for 48 quiet frames", () => {
    const vad = new SpeechEnd(null, 16000);
    function frames(p, n) {
      for (let i = 0; i < n; i++) vad.classify(p);
      return vad.phase;
    }
    expect(frames(.99, 2)).toBe("waiting");
    expect(frames(0, 100)).toBe("waiting");
    expect(frames(.72, 6)).toBe("speaking");
    expect(frames(.01, 24)).toBe("speaking");
    expect(frames(.01, 23)).toBe("pause");
    expect(frames(.34, 1)).toBe("speaking");
    expect(frames(0, 47)).toBe("pause");
    expect(frames(0, 1)).toBe("end");
    expect(frames(.4, 1)).toBe("speaking");
    expect(() => vad.classify(NaN)).toThrow();
  });

  it("recognizes highly confident one-syllable answers", () => {
    const vad = new SpeechEnd({ process: () => .98 }, 48000);
    expect(vad.push(new Float32Array(1536 * 3))).toBe("speaking");
  });

  it("keeps a generated tone, impulses and dead air local with the shipped model", () => {
    const base = "vendor/silvero-vad-js/0.1.0/weights/silero_vad_v5.";
    const bytes = read(base + "bin");
    const weights = loadWeightsFromBuffers(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      JSON.parse(read(base + "manifest.json").toString()));
    const vad = new SpeechEnd(new SileroVADJS(weights), 16000);
    const signal = Float32Array.from({ length: 16000 }, (_, i) => .45 * Math.sin(i * 2 * Math.PI * 440 / 16000));
    expect(vad.push(signal)).toBe("waiting");
    signal.fill(0);
    signal[3000] = 1;
    signal[9000] = -1;
    expect(vad.push(signal)).toBe("waiting");
    expect(vad.push(new Float32Array(32000))).toBe("waiting");
  });
});

describe("microphone worklet", () => {
  it("keeps the first and last sample and finishes only once when Stop races the limit", () => {
    const chunks = [];
    let processor;
    const port = { postMessage: (chunk, transfer) => chunks.push(structuredClone(chunk, { transfer })) };
    runInNewContext(read("audio/dictation.js").toString(), {
      sampleRate: 16000,
      AudioWorkletProcessor: class { constructor() { this.port = port; } },
      registerProcessor(name, Capture) { processor = new Capture(); },
    });
    const samples = Float32Array.from({ length: 16000 * 90 }, (_, i) => i);
    for (let i = 0; i < samples.length; i += 128) processor.process([[samples.subarray(i, i + 128)]]);
    port.onmessage("finish");
    expect(chunks.pop()).toBe(null);
    let count = 0;
    for (const chunk of chunks) {
      expect(chunk[0]).toBe(count);
      count += chunk.length;
      expect(chunk.at(-1)).toBe(count - 1);
    }
    expect(count).toBe(samples.length);
  });
});
