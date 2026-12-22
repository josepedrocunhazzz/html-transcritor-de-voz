"use strict";

const DitadoCapture = (() => {
  function stopTracks(stream) {
    stream?.getTracks().forEach((track) => track.stop());
  }

  async function getMedia(signal, { audio = true, video = false } = {}) {
    signal.throwIfAborted();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Abre a aplicação no Google Chrome para usar o microfone e a câmara.");
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audio && { echoCancellation: true, noiseSuppression: true },
      video: video && { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }
    });
    if (signal.aborted) {
      stopTracks(stream);
      signal.throwIfAborted();
    }
    return stream;
  }

  function recordClip(stream, maxBytes, onLimit) {
    const formats = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"];
    const mimeType = formats.find((type) => MediaRecorder.isTypeSupported(type));
    const audio = new MediaStream(stream.getAudioTracks());
    const recorder = new MediaRecorder(audio, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
    const chunks = [];
    let bytes = 0;
    let active = true;
    const finished = new Promise((resolve, reject) => {
      recorder.addEventListener("dataavailable", (event) => {
        if (!event.data.size) return;
        bytes += event.data.size;
        chunks.push(event.data);
        if (active && bytes >= maxBytes - 24 * 1024) onLimit();
      });
      recorder.addEventListener("error", () => reject(new Error("A gravação de áudio foi interrompida.")), { once: true });
      recorder.addEventListener("stop", () => {
        active = false;
        resolve(new Blob(chunks, { type: (recorder.mimeType || chunks[0]?.type || "audio/webm").split(";")[0] }));
      }, { once: true });
    });
    finished.catch(() => {});
    recorder.start(250);
    return {
      async stop() {
        active = false;
        if (recorder.state !== "inactive") recorder.stop();
        return finished;
      }
    };
  }

  function toBase64(bytes) {
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
    }
    return btoa(chunks.join(""));
  }

  async function blobBase64(blob) {
    return toBase64(new Uint8Array(await blob.arrayBuffer()));
  }

  async function pcmFrames(context, stream, send) {
    await context.audioWorklet.addModule("/microfone-worklet.js");
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, "ditado-pcm");
    let flushed;
    node.port.onmessage = ({ data }) => {
      if (data === "flushed") flushed?.();
      else send(data);
    };
    source.connect(node).connect(context.destination);
    await context.resume();

    return {
      async stop() {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 160);
          flushed = () => { clearTimeout(timer); resolve(); };
          node.port.postMessage("flush");
        });
        source.disconnect();
        node.disconnect();
        node.port.close();
      }
    };
  }

  function playback(context) {
    const playing = new Set();
    let next = 0;

    function clear() {
      for (const source of playing) source.stop();
      playing.clear();
      next = 0;
    }

    function play(base64, mime = "") {
      const rate = Number(/rate=(\d+)/.exec(mime)?.[1]) || 24000;
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const samples = Math.floor(bytes.length / 2);
      if (!samples) return;
      const buffer = context.createBuffer(1, samples, rate);
      const output = buffer.getChannelData(0);
      const pcm = new DataView(bytes.buffer);
      for (let i = 0; i < samples; i += 1) output[i] = pcm.getInt16(i * 2, true) / 32768;

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => playing.delete(source);
      next = Math.max(next, context.currentTime + 0.045);
      playing.add(source);
      source.start(next);
      next += buffer.duration;
    }

    return { clear, play };
  }

  function cameraFrame(video) {
    if (!video.videoWidth || video.readyState < 2) return "";
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 640 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
  }

  return { stopTracks, getMedia, recordClip, blobBase64, toBase64, pcmFrames, playback, cameraFrame };
})();
