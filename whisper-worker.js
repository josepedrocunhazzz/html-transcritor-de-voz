import { env, pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

let model;

self.onmessage = async ({ data: { audio, locale } }) => {
  try {
    model ||= pipeline("automatic-speech-recognition", "Xenova/whisper-base", {
      device: "wasm",
      dtype: "q8",
      progress_callback: (event) => {
        if (event.status === "progress" && Number.isFinite(event.progress)) {
          self.postMessage({ progress: Math.round(event.progress) });
        } else if (event.status === "ready") {
          self.postMessage({ ready: true });
        }
      }
    });
    const infer = await model;
    self.postMessage({ ready: true });
    const result = await infer(audio, {
      language: locale === "pt-PT" ? "portuguese" : "english",
      task: "transcribe",
      chunk_length_s: 30,
      stride_length_s: 5
    });
    self.postMessage({ text: result.text });
  } catch {
    model = null;
    self.postMessage({ error: "O Whisper local não conseguiu carregar o modelo ou processar o áudio. Na primeira utilização, verifica a ligação à internet." });
  }
};
