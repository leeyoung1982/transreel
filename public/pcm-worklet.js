class PCMProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || !input[0].length) return true;
    const left = input[0];
    const right = input[1];
    const out = new Float32Array(left.length);
    if (right) {
      for (let i = 0; i < left.length; i++) out[i] = (left[i] + right[i]) / 2;
    } else {
      out.set(left);
    }
    this.port.postMessage(out);
    return true;
  }
}

registerProcessor('pcm-processor', PCMProcessor);
