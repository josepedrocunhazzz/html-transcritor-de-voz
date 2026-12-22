"use strict";

const DitadoProviders = (() => {
  const capture = DitadoCapture;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const models = {
    navegador: { label: "Reconhecimento do navegador", mode: "stream", info: "Ditado em direto sem chave. O navegador pode enviar o áudio para o seu serviço de voz." },
    whisperLocal: { label: "Whisper local", mode: "file", info: "Transcreve no computador após parar. Na primeira utilização, o navegador descarrega o modelo Whisper Base." },
    "whisper-1": { label: "Whisper · OpenAI API", mode: "file", key: "OpenAI", info: "Transcrição após parar, com chave OpenAI. A OpenAI anunciou a descontinuação em 26 de fevereiro de 2027." },
    "gpt-transcribe": { label: "GPT Transcribe · OpenAI", mode: "file", key: "OpenAI", info: "Transcrição após parar, com chave OpenAI." },
    "gemini-transcribe-live-1": { label: "Gemini Transcribe Live 1", mode: "stream", key: "Google AI Studio", info: "Mostra texto à medida que falas. Suporta PT-PT e inglês." },
    "gemini-transcribe-1": { label: "Gemini Transcribe 1", mode: "file", key: "Google AI Studio", info: "Transcrição de gravações e ficheiros de áudio. Suporta PT-PT e inglês." },
    azure: { label: "Azure Speech", mode: "stream", key: "Azure Speech", info: "Ditado em direto. Usa a chave e a região do teu recurso Azure Speech." },
    "zoom-scribe-pro": { label: "Zoom Scribe v2.1 Pro", mode: "file", key: "Zoom AI Services", englishOnly: true, info: "Transcrição após parar. Inglês dos EUA, acesso Pro e gravações até cerca de 1,4 MB." },
    "scribe-v3": { label: "ElevenLabs Scribe v3", mode: "file", key: "ElevenLabs", info: "Transcrição após parar. O fornecedor aceita português ou inglês como idioma da gravação." },
    "gemini-live-1": { label: "Gemini Live 1", mode: "conversation", key: "Google AI Studio", info: "Conversa por voz em direto, com câmara opcional e legendas no painel." },
    "gpt-live-1.2": { label: "GPT-Live-1.2", mode: "conversation", key: "OpenAI", info: "Conversa por voz em direto, com câmara opcional. A tua conta OpenAI precisa de acesso ao modelo." },
    "gemini-helium": { label: "Gemini Helium · por turnos", mode: "turn", key: "Google AI Studio", info: "Usa a câmara. Ao terminares cada intervenção, o Gemini recebe a tua fala e uma imagem. O navegador lê a resposta." }
  };

  function closeContext(context) {
    if (context.state !== "closed") context.close().catch(() => {});
  }

  function bounded(promise, signal, ms, message) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const aborted = () => settle(reject, signal.reason);
      const timeout = setTimeout(() => settle(reject, new Error(message)), ms);
      function settle(done, value) {
        clearTimeout(timeout);
        signal.removeEventListener("abort", aborted);
        done(value);
      }
      signal.addEventListener("abort", aborted, { once: true });
      promise.then((value) => settle(resolve, value), (error) => settle(reject, error));
    });
  }

  async function api(route, ctx, body, extra) {
    const params = new URLSearchParams({ model: ctx.model, locale: ctx.locale, ...extra });
    const response = await fetch("/api/" + route + "?" + params, {
      method: "POST",
      headers: { "X-Ditado-Key": ctx.key },
      cache: "no-store",
      body,
      signal: ctx.signal
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  }

  function nativeBrowser(ctx) {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) throw new Error("Abre a aplicação no Google Chrome para usar o ditado do navegador.");
    const speech = new Recognition();
    speech.lang = ctx.locale;
    speech.continuous = true;
    speech.interimResults = true;

    const errors = {
      "not-allowed": "Permite o acesso ao microfone nas definições do navegador.",
      "service-not-allowed": "O navegador bloqueou o reconhecimento de voz.",
      "audio-capture": "Verifica se tens um microfone ligado e selecionado.",
      network: "O serviço de voz está indisponível. Verifica a ligação à internet.",
      "no-speech": "O microfone não detetou fala.",
      "language-not-supported": "O navegador não reconhece o idioma selecionado."
    };

    let stopRequested = false;
    let error = "";
    let resolveEnd;
    const finished = new Promise((resolve) => { resolveEnd = resolve; });

    return new Promise((resolve, reject) => {
      ctx.signal.addEventListener("abort", () => {
        if (!stopRequested) speech.abort();
        reject(ctx.signal.reason);
      }, { once: true });
      speech.onstart = () => resolve({
        async stop() {
          stopRequested = true;
          speech.stop();
          await Promise.race([finished, wait(3500)]);
          if (error) throw new Error(error);
        }
      });
      speech.onerror = (event) => {
        if (ctx.signal.aborted) return;
        error = errors[event.error] || "O reconhecimento de voz foi interrompido.";
      };
      speech.onend = () => {
        resolveEnd();
        if (!stopRequested && !ctx.signal.aborted) ctx.ended(error);
        reject(new Error(error || "O navegador terminou o reconhecimento."));
      };
      speech.onresult = (event) => {
        const interim = [];
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          if (result.isFinal) ctx.commit(result[0].transcript);
          else interim.push(result[0].transcript.trim());
        }
        ctx.draft(interim.join(" "));
      };
      speech.start();
    });
  }

  let azureScript;
  function loadAzure() {
    azureScript ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/microsoft-cognitiveservices-speech-sdk@1.52.0/distrib/browser/microsoft.cognitiveservices.speech.sdk.bundle-min.js";
      script.onload = () => window.SpeechSDK
        ? resolve(window.SpeechSDK)
        : reject(new Error("O navegador não conseguiu carregar o SDK do Azure Speech."));
      script.onerror = () => {
        script.remove();
        reject(new Error("Não foi possível descarregar o SDK do Azure Speech."));
      };
      document.head.append(script);
    }).catch((error) => {
      azureScript = null;
      throw error;
    });
    return azureScript;
  }

  async function azure(ctx) {
    const [sdk, auth] = await Promise.all([
      loadAzure(),
      api("azure", ctx, undefined, { region: ctx.region })
    ]);
    ctx.signal.throwIfAborted();
    const settings = sdk.SpeechConfig.fromAuthorizationToken(auth.token, auth.region);
    settings.speechRecognitionLanguage = ctx.locale;

    const mic = sdk.AudioConfig.fromDefaultMicrophoneInput();
    const recognizer = new sdk.SpeechRecognizer(settings, mic);
    let stopped = false;
    ctx.signal.addEventListener("abort", () => {
      recognizer.close();
      mic.close();
    }, { once: true });
    recognizer.recognizing = (_sender, { result }) => ctx.draft(result.text);
    recognizer.recognized = (_sender, { result }) => {
      if (result.reason === sdk.ResultReason.RecognizedSpeech) ctx.commit(result.text);
      ctx.draft("");
    };
    recognizer.canceled = () => { if (!stopped) ctx.ended("O Azure Speech interrompeu o ditado. Verifica a ligação e as permissões."); };
    recognizer.sessionStopped = () => { if (!stopped) ctx.ended(); };

    const refresh = setInterval(async () => {
      try {
        recognizer.authorizationToken = (await api("azure", ctx, undefined, { region: ctx.region })).token;
      } catch {
        if (!ctx.signal.aborted) ctx.ended("Não foi possível renovar a sessão Azure.");
      }
    }, 8 * 60 * 1000);
    ctx.signal.addEventListener("abort", () => clearInterval(refresh), { once: true });
    await bounded(new Promise((resolve, reject) => {
      recognizer.startContinuousRecognitionAsync(resolve, () => reject(new Error("O Azure Speech não conseguiu iniciar o microfone.")));
    }), ctx.signal, 15000, "O Azure Speech demorou a iniciar.");

    return {
      async stop() {
        stopped = true;
        await bounded(new Promise((resolve, reject) => {
          recognizer.stopContinuousRecognitionAsync(resolve, () => reject(new Error("A sessão Azure terminou com um erro.")));
        }), ctx.signal, 4500, "O Azure demorou a concluir o ditado.");
      }
    };
  }

  let whisper;
  async function localWhisper(ctx, audio) {
    ctx.status("A preparar o Whisper", "O áudio é processado neste computador.");
    const decoder = new OfflineAudioContext(1, 1, 16000);
    const decoded = await decoder.decodeAudioData(await audio.arrayBuffer());
    ctx.signal.throwIfAborted();
    const mono = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      const data = decoded.getChannelData(channel);
      for (let sample = 0; sample < mono.length; sample += 1) mono[sample] += data[sample] / decoded.numberOfChannels;
    }
    whisper ||= new Worker("/whisper-worker.js", { type: "module" });
    const worker = whisper;
    return new Promise((resolve, reject) => {
      function finish(done, value, terminate = false) {
        ctx.signal.removeEventListener("abort", abort);
        worker.onmessage = null;
        worker.onerror = null;
        if (terminate) {
          worker.terminate();
          whisper = null;
        }
        done(value);
      }
      const abort = () => finish(reject, ctx.signal.reason, true);
      ctx.signal.addEventListener("abort", abort, { once: true });
      worker.onerror = () => finish(reject, new Error("O navegador não conseguiu carregar o Whisper local."), true);
      worker.onmessage = ({ data }) => {
        if (data.error) finish(reject, new Error(data.error), true);
        else if (data.text !== undefined) finish(resolve, data.text);
        else if (data.ready) ctx.status("A transcrever", "O Whisper está a processar a gravação no computador.");
        else if (data.progress !== undefined) ctx.status("A descarregar o Whisper", "Ficheiro do modelo: " + data.progress + "%.");
      };
      worker.postMessage({ audio: mono, locale: ctx.locale }, [mono.buffer]);
    });
  }

  async function transcribeFile(ctx, file) {
    const zoomLimit = 1_475_000;
    const generalLimit = 14 * 1024 * 1024;
    if (!file.size) throw new Error("A gravação ficou vazia.");
    if (file.size > (ctx.model === "zoom-scribe-pro" ? zoomLimit : generalLimit)) {
      throw new Error(ctx.model === "zoom-scribe-pro"
        ? "O Zoom Scribe Pro aceita gravações até cerca de 1,4 MB. Experimenta uma gravação mais curta."
        : "O ficheiro ultrapassa o limite de 14 MB da aplicação.");
    }

    if (ctx.model === "whisperLocal") return localWhisper(ctx, file);
    let audio = file;
    if (!/^audio\//.test(file.type) && file.name) {
      const formats = { m4a: "audio/mp4", mp4: "audio/mp4", webm: "audio/webm", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac" };
      const fallback = formats[file.name.split(".").pop().toLowerCase()];
      if (fallback) audio = new Blob([file], { type: fallback });
    }
    return (await api("transcrever", ctx, audio)).text;
  }

  async function recordForFile(ctx) {
    const stream = await capture.getMedia(ctx.signal);
    ctx.signal.addEventListener("abort", () => capture.stopTracks(stream), { once: true });
    const max = ctx.model === "zoom-scribe-pro" ? 1_475_000 : 14 * 1024 * 1024;
    const recorder = capture.recordClip(stream, max, ctx.limit);
    return {
      async stop() {
        const audio = await recorder.stop().finally(() => capture.stopTracks(stream));
        ctx.status("A transcrever", "A processar a gravação.");
        ctx.commit(await transcribeFile(ctx, audio));
      }
    };
  }

  async function helium(ctx) {
    const stream = await capture.getMedia(ctx.signal, { video: true });
    ctx.signal.addEventListener("abort", () => {
      capture.stopTracks(stream);
      ctx.preview(null);
    }, { once: true });
    ctx.preview(stream);
    const recorder = capture.recordClip(stream, 8 * 1024 * 1024, ctx.limit);

    return {
      async stop() {
        const frame = ctx.frame();
        const audio = await recorder.stop().finally(() => {
          capture.stopTracks(stream);
          ctx.preview(null);
        });
        if (!frame) throw new Error("A câmara ainda não tinha imagem. Tenta novamente.");
        if (!audio.size) throw new Error("A gravação ficou vazia.");
        ctx.status("A preparar a resposta", "A enviar a fala e uma imagem ao Gemini Helium.");
        const { text } = await api("helium", ctx, JSON.stringify({
          audio: await capture.blobBase64(audio),
          type: audio.type,
          frame,
          history: ctx.history
        }));
        if (text) ctx.response(text);
        if (text && window.speechSynthesis) {
          const voice = new SpeechSynthesisUtterance(text);
          voice.lang = ctx.locale;
          window.speechSynthesis.speak(voice);
        }
      }
    };
  }

  async function googleLive(ctx) {
    const conversation = ctx.model === "gemini-live-1";
    const context = new AudioContext({ sampleRate: 16000 });
    context.resume().catch(() => {});
    const speaker = capture.playback(context);
    let stream;
    let socket;
    let sender;
    let videoTimer;
    let stopping = false;
    let googleEnded = false;
    let lastFinal = 0;
    ctx.signal.addEventListener("abort", () => {
      clearInterval(videoTimer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
      capture.stopTracks(stream);
      ctx.preview(null);
      speaker.clear();
      closeContext(context);
    }, { once: true });

    stream = await capture.getMedia(ctx.signal, { video: conversation && ctx.camera });
    if (conversation && ctx.camera) ctx.preview(stream);
    ctx.status("A estabelecer ligação", "A aguardar pela sessão Gemini.");
    const { token, setup } = await api("google-live", ctx);
    ctx.signal.throwIfAborted();

    const endpoint = new URL("wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained");
    endpoint.searchParams.set("access_token", token);
    socket = new WebSocket(endpoint);
    socket.binaryType = "arraybuffer";
    const send = (payload) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
    };

    await bounded(new Promise((resolve, reject) => {
      socket.onopen = () => send({ setup });
      socket.onmessage = ({ data }) => {
        let message;
        try {
          message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        } catch { return; }
        if (message.setupComplete) resolve();

        const result = message.serverContent;
        if (!result) return;
        if (result.interimInputTranscription?.text) ctx.draft(result.interimInputTranscription.text);
        if (result.inputTranscription?.text) {
          if (conversation) ctx.delta("input", result.inputTranscription.text);
          else ctx.commit(result.inputTranscription.text);
          ctx.draft("");
          if (stopping) lastFinal = performance.now();
        }
        if (result.interrupted) speaker.clear();
        if (result.outputTranscription?.text) ctx.delta("output", result.outputTranscription.text);
        if (conversation && !stopping) {
          for (const part of result.modelTurn?.parts || []) {
            if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/pcm")) {
              speaker.play(part.inlineData.data, part.inlineData.mimeType);
            }
          }
        }
      };
      socket.onerror = () => reject(new Error("Não foi possível ligar à sessão Gemini Live."));
      socket.onclose = ({ code }) => {
        googleEnded = true;
        const error = code === 1000 ? "" : "A sessão Gemini Live foi interrompida. Verifica a ligação e o acesso ao modelo.";
        reject(new Error(error || "A sessão Gemini foi encerrada."));
        if (!stopping && !ctx.signal.aborted) ctx.ended(error);
      };
    }), ctx.signal, 15000, "O Gemini demorou a estabelecer a ligação.");

    sender = await capture.pcmFrames(context, stream, (buffer) => send({
      realtimeInput: { audio: { data: capture.toBase64(new Uint8Array(buffer)), mimeType: "audio/pcm;rate=16000" } }
    }));
    ctx.signal.throwIfAborted();

    if (conversation && ctx.camera) {
      videoTimer = setInterval(() => {
        const frame = ctx.frame();
        if (frame) send({ realtimeInput: { video: { data: frame, mimeType: "image/jpeg" } } });
      }, 1000);
    }

    return {
      async stop() {
        stopping = true;
        clearInterval(videoTimer);
        await sender.stop();
        capture.stopTracks(stream);
        ctx.preview(null);
        if (!conversation && !googleEnded) {
          send({ realtimeInput: { audioStreamEnd: true } });
          const deadline = performance.now() + 4500;
          while (!googleEnded && performance.now() < deadline) {
            if (lastFinal && performance.now() - lastFinal >= 450) break;
            await wait(100);
          }
        }
      }
    };
  }

  function gatherIce(peer) {
    if (peer.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, 1800);
      function done() {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", change);
        resolve();
      }
      function change() { if (peer.iceGatheringState === "complete") done(); }
      peer.addEventListener("icegatheringstatechange", change);
    });
  }

  async function openAILive(ctx) {
    const peer = new RTCPeerConnection();
    const channel = peer.createDataChannel("oai-events");
    const player = new Audio();
    player.autoplay = true;
    let stream;
    let stopping = false;
    let sessionStarted;
    let sessionClosed;
    const started = new Promise((resolve) => { sessionStarted = resolve; });
    const closed = new Promise((resolve) => { sessionClosed = resolve; });

    ctx.signal.addEventListener("abort", () => {
      capture.stopTracks(stream);
      ctx.preview(null);
      peer.close();
      player.srcObject = null;
    }, { once: true });
    peer.ontrack = ({ track, streams }) => {
      if (track.kind === "audio") {
        player.srcObject = streams[0] || new MediaStream([track]);
        player.play().catch(() => ctx.status("A conversar em direto", "O navegador bloqueou a reprodução da voz."));
      }
    };
    peer.onconnectionstatechange = () => {
      if (!stopping && peer.connectionState === "failed") ctx.ended("A ligação de voz e vídeo à OpenAI falhou.");
    };
    channel.onmessage = ({ data }) => {
      let event;
      try { event = JSON.parse(data); } catch { return; }
      if (event.type === "session.started") sessionStarted();
      if (event.type === "session.closed") {
        sessionClosed();
        if (!stopping) ctx.ended();
      }
      if (event.type === "error" || event.type === "session.error") ctx.ended("A OpenAI interrompeu a conversa.");
      if (event.type === "session.input_transcript.delta") ctx.delta("input", event.delta);
      if (event.type === "session.output_transcript.delta") ctx.delta("output", event.delta);
    };

    stream = await capture.getMedia(ctx.signal, { video: ctx.camera });
    const audio = stream.getAudioTracks()[0];
    const video = stream.getVideoTracks()[0];
    peer.addTrack(audio, stream);
    const videoSender = peer.addTransceiver("video", { direction: "sendonly" }).sender;

    await peer.setLocalDescription(await peer.createOffer());
    await gatherIce(peer);
    ctx.signal.throwIfAborted();
    ctx.status("A estabelecer ligação", "A aguardar pela sessão GPT-Live.");
    const { sdp } = await api("openai-live", ctx, peer.localDescription.sdp);
    await peer.setRemoteDescription({ type: "answer", sdp });
    await bounded(started, ctx.signal, 15000, "A sessão GPT-Live demorou a responder.");

    if (video) {
      await videoSender.replaceTrack(video);
      ctx.preview(stream);
    }

    return {
      async stop() {
        stopping = true;
        capture.stopTracks(stream);
        ctx.preview(null);
        if (channel.readyState === "open") {
          channel.send(JSON.stringify({ type: "session.close" }));
          await Promise.race([closed, wait(750)]);
        }
      }
    };
  }

  function start(ctx) {
    switch (ctx.model) {
      case "navegador": return nativeBrowser(ctx);
      case "azure": return azure(ctx);
      case "gemini-live-1":
      case "gemini-transcribe-live-1": return googleLive(ctx);
      case "gpt-live-1.2": return openAILive(ctx);
      case "gemini-helium": return helium(ctx);
      default: return recordForFile(ctx);
    }
  }

  return { models, start, transcribeFile };
})();
