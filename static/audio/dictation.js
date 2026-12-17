// Capture at the device rate. A fixed-rate live AudioContext cannot
// accept microphone streams in every browser. Resample once after Stop.
class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.offset = 0;
    this.remaining = sampleRate * 90;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (!this.buffer) return;
    this.remaining = 0;
    if (this.offset) this.port.postMessage(this.buffer.subarray(0, this.offset), [this.buffer.buffer]);
    this.buffer = null;
    this.port.postMessage(null);
  }

  process(inputs) {
    if (!this.remaining) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.buffer[this.offset++] = sample;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(2048);
        this.offset = 0;
      }
      if (--this.remaining === 0) {
        this.finish();
        return false;
      }
    }
    return true;
  }
}
registerProcessor("dictation-capture", DictationCapture);
