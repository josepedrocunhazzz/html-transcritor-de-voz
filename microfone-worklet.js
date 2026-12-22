class DictationProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(1600);
    this.offset = 0;
    this.port.onmessage = ({ data }) => {
      if (data === "flush") {
        this.emit();
        this.port.postMessage("flushed");
      }
    };
  }

  emit() {
    if (!this.offset) return;
    const bytes = this.frame.slice(0, this.offset).buffer;
    this.port.postMessage(bytes, [bytes]);
    this.offset = 0;
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let index = 0; index < channels[0].length; index += 1) {
      let value = 0;
      for (const channel of channels) value += channel[index];
      value = Math.max(-1, Math.min(1, value / channels.length));
      this.frame[this.offset++] = value < 0 ? value * 32768 : value * 32767;
      if (this.offset === this.frame.length) this.emit();
    }
    return true;
  }
}
registerProcessor("ditado-pcm", DictationProcessor);
