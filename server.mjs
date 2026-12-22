import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const maxAudio = 14 * 1024 * 1024;
const google = "https://generativelanguage.googleapis.com/v1beta";
const locales = new Set(["pt-PT", "en-GB", "en-US"]);
const audioExtensions = {
  "audio/webm": "webm", "audio/mp4": "m4a", "video/mp4": "m4a",
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav",
  "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/flac": "flac",
  "audio/x-m4a": "m4a"
};
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/estilos.css", ["estilos.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/provedores.js", ["provedores.js", "text/javascript; charset=utf-8"]],
  ["/captura.js", ["captura.js", "text/javascript; charset=utf-8"]],
  ["/whisper-worker.js", ["whisper-worker.js", "text/javascript; charset=utf-8"]],
  ["/microfone-worklet.js", ["microfone-worklet.js", "text/javascript; charset=utf-8"]]
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

async function readBody(request, limit) {
  if (Number(request.headers["content-length"]) > limit) {
    request.resume();
    throw new RequestError(413, "A gravação ultrapassa o limite deste modelo.");
  }

  const chunks = [];
  let length = 0;
  let exceeded = false;
  for await (const chunk of request) {
    length += chunk.length;
    exceeded ||= length > limit;
    if (!exceeded) chunks.push(chunk);
  }
  if (exceeded) throw new RequestError(413, "A gravação ultrapassa o limite deste modelo.");
  if (!length) throw new RequestError(400, "O pedido não contém áudio ou dados.");
  return Buffer.concat(chunks, length);
}

async function bodyJson(request, limit) {
  const bytes = await readBody(request, limit);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new RequestError(400, "Dados inválidos.");
  }
}

async function providerRequest(fetchProvider, provider, url, options) {
  let response;
  try {
    response = await fetchProvider(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(150_000),
        ...(options.signal ? [options.signal] : [])
      ])
    });
  } catch {
    throw new RequestError(502, "Não foi possível contactar " + provider + ". Verifica a ligação e tenta novamente.");
  }

  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403
      ? " Verifica a chave e se a conta tem acesso ao modelo."
      : response.status === 429
        ? " Verifica a quota e a faturação da conta."
        : " Verifica os dados do pedido e a disponibilidade do modelo.";
    await response.body?.cancel().catch(() => {});
    throw new RequestError(502, provider + " respondeu com HTTP " + response.status + "." + hint);
  }

  return response;
}

function requestJSON(headers, body) {
  return { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) };
}

function interactionText(result) {
  return result.steps?.flatMap((step) => step.type === "model_output"
    ? (step.content || []).filter((item) => item.type === "text").map((item) => item.text)
    : []).join("\n") || result.output_text || "";
}

function languageInstruction(locale) {
  if (locale === "pt-PT") return "Responde sempre em português de Portugal.";
  if (locale === "en-GB") return "Always respond in British English.";
  return "Always respond in American English.";
}

function mimeType(header) {
  const type = (header || "").split(";")[0].toLowerCase();
  if (!Object.hasOwn(audioExtensions, type)) throw new RequestError(415, "Formato de áudio não suportado.");
  if (type === "audio/x-wav") return "audio/wav";
  if (type === "audio/mp3") return "audio/mpeg";
  if (type === "video/mp4" || type === "audio/x-m4a") return "audio/mp4";
  return type;
}

async function createAzureToken(fetchProvider, key, region, signal) {
  if (!/^[a-z][a-z0-9]{1,39}$/.test(region || "")) {
    throw new RequestError(400, "Indica a região do recurso Azure, por exemplo westeurope.");
  }

  const response = await providerRequest(fetchProvider, "Azure Speech",
    "https://" + region + ".api.cognitive.microsoft.com/sts/v1.0/issueToken", {
      method: "POST",
      headers: { "Ocp-Apim-Subscription-Key": key },
      body: "",
      signal
    });
  const token = (await response.text()).trim();
  if (!token) throw new RequestError(502, "O Azure não devolveu um token de sessão.");
  return { token, region };
}

async function createGoogleSession(fetchProvider, key, model, locale, signal) {
  const transcription = model === "gemini-transcribe-live-1";
  if (!transcription && model !== "gemini-live-1") throw new RequestError(400, "Modelo Google Live inválido.");

  const setup = {
    model: "models/" + model,
    generationConfig: { responseModalities: [transcription ? "TEXT" : "AUDIO"] },
    inputAudioTranscription: transcription ? { languageCodes: [locale] } : {}
  };

  if (!transcription) {
    setup.outputAudioTranscription = {};
    setup.systemInstruction = { parts: [{ text: languageInstruction(locale) }] };
  }

  const response = await providerRequest(fetchProvider, "Google Gemini", google + "/auth_tokens", {
    ...requestJSON({ "x-goog-api-key": key }, { uses: 1, bidiGenerateContentSetup: setup }),
    signal
  });
  const { name: token } = await response.json();
  if (typeof token !== "string" || !token) throw new RequestError(502, "O Google não devolveu um token de sessão.");
  return { token, setup };
}

async function transcribe(fetchProvider, key, model, locale, audio, type, signal) {
  if (model === "gemini-transcribe-1") {
    const response = await providerRequest(fetchProvider, "Google Gemini", google + "/interactions", {
      ...requestJSON({ "x-goog-api-key": key, "Api-Revision": "2026-05-20" }, {
        model, store: false,
        input: [{ type: "audio", mime_type: type, data: audio.toString("base64") }],
        generation_config: { transcription_config: { language_codes: [locale] } }
      }), signal
    });
    return interactionText(await response.json());
  }

  if (model === "zoom-scribe-pro") {
    if (locale !== "en-US") throw new RequestError(400, "O Zoom Scribe Pro usa inglês dos EUA.");
    const request = requestJSON({ "x-api-key": key }, {
      file: "data:" + type + ";base64," + audio.toString("base64"),
      config: { model: "zoom-scribe-en-pro", language: locale }
    });
    if (Buffer.byteLength(request.body) > 2_000_000) {
      throw new RequestError(413, "O Zoom Scribe Pro aceita gravações até cerca de 1,4 MB neste modo.");
    }
    const response = await providerRequest(fetchProvider, "Zoom", "https://api.zoom.us/v2/aiservices/scribe/transcribe", { ...request, signal });
    const data = await response.json();
    return data.result?.text_display || data.result?.text_lexical || "";
  }

  const form = new FormData();
  const file = new Blob([audio], { type });
  form.set("file", file, "ditado." + audioExtensions[type]);
  const language = locale.slice(0, 2);

  if (model === "scribe-v3") {
    form.set("model_id", "scribe_v3");
    form.set("language_code", language);
    form.set("tag_audio_events", "false");
    const response = await providerRequest(fetchProvider, "ElevenLabs", "https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST", headers: { "xi-api-key": key }, body: form, signal
    });
    return (await response.json()).text || "";
  }

  if (model === "whisper-1" || model === "gpt-transcribe") {
    form.set("model", model);
    if (model === "whisper-1") {
      form.set("language", language);
      form.set("response_format", "json");
    } else {
      form.append("languages[]", language);
    }

    const response = await providerRequest(fetchProvider, "OpenAI", "https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + key }, body: form, signal
    });
    return (await response.json()).text || "";
  }

  throw new RequestError(400, "Modelo de transcrição inválido.");
}

async function heliumTurn(fetchProvider, key, locale, body, signal) {
  const type = mimeType(body?.type);
  if (typeof body?.audio !== "string" || typeof body?.frame !== "string" ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(body.audio) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(body.frame) ||
      body.audio.length > 14 * 1024 * 1024 || body.frame.length > 550 * 1024) {
    throw new RequestError(400, "O Gemini Helium precisa de áudio e de uma imagem da câmara.");
  }
  const history = Array.isArray(body.history) ? body.history.slice(-4)
    .filter((text) => typeof text === "string")
    .map((text) => text.slice(0, 1800)).join("\n") : "";

  const response = await providerRequest(fetchProvider, "Google Gemini", google + "/interactions", {
    ...requestJSON({ "x-goog-api-key": key, "Api-Revision": "2026-05-20" }, {
      model: "gemini-helium", store: false,
      input: [
        { type: "text", text: languageInstruction(locale) +
          " Responde brevemente à pessoa com base no que diz neste áudio e no que aparece na câmara." +
          (history ? "\nContexto das respostas anteriores:\n" + history : "") },
        { type: "audio", mime_type: type, data: body.audio },
        { type: "image", mime_type: "image/jpeg", data: body.frame }
      ]
    }), signal
  });
  return { text: interactionText(await response.json()) };
}

async function openAIAnswer(fetchProvider, key, locale, sdp, signal) {
  if (!sdp.startsWith("v=0")) throw new RequestError(400, "Oferta WebRTC inválida.");
  const response = await providerRequest(fetchProvider, "OpenAI", "https://api.openai.com/v1/live/sessions", {
    ...requestJSON({ Authorization: "Bearer " + key }, {
      transport: { type: "webrtc", sdp },
      session: { model: "gpt-live-1.2", store: false, instructions: languageInstruction(locale) }
    }), signal
  });
  const { transport } = await response.json();
  if (!transport?.sdp) throw new RequestError(502, "A OpenAI não devolveu a resposta WebRTC.");
  return { sdp: transport.sdp };
}

export function createAppServer(fetchProvider = fetch) {
  return createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    const listenPort = request.socket.localPort;
    const origin = "http://127.0.0.1:" + listenPort;
    if (request.headers.host !== "127.0.0.1:" + listenPort) {
      json(response, 403, { error: "Usa o endereço 127.0.0.1 indicado no arranque." });
      return;
    }
    const disconnected = new AbortController();
    response.once("close", () => {
      if (!response.writableEnded) disconnected.abort();
    });

    try {
      const url = new URL(request.url, origin);
      if (request.method === "GET") {
        const file = staticFiles.get(url.pathname);
        if (!file) throw new RequestError(404, "Página não encontrada.");
        const contents = await readFile(new URL(file[0], import.meta.url));
        response.writeHead(200, { "Content-Type": file[1] });
        response.end(contents);
        return;
      }

      if (request.method !== "POST" || request.headers.origin !== origin || request.headers["sec-fetch-site"] === "cross-site") {
        throw new RequestError(403, "Abre a aplicação pelo servidor local para usar as APIs.");
      }
      const key = request.headers["x-ditado-key"];
      if (typeof key !== "string" || !/^[\x21-\x7e]{1,1024}$/.test(key)) {
        throw new RequestError(400, "Indica uma chave de API válida para este fornecedor.");
      }

      const locale = url.searchParams.get("locale");
      if (!locales.has(locale)) throw new RequestError(400, "Idioma inválido.");
      const model = url.searchParams.get("model");
      const signal = disconnected.signal;
      let result;

      switch (url.pathname) {
        case "/api/azure":
          result = await createAzureToken(fetchProvider, key, url.searchParams.get("region"), signal);
          break;
        case "/api/google-live":
          result = await createGoogleSession(fetchProvider, key, model, locale, signal);
          break;
        case "/api/openai-live":
          result = await openAIAnswer(fetchProvider, key, locale, (await readBody(request, 128 * 1024)).toString("utf8"), signal);
          break;
        case "/api/helium":
          result = await heliumTurn(fetchProvider, key, locale, await bodyJson(request, 15 * 1024 * 1024), signal);
          break;
        case "/api/transcrever": {
          const type = mimeType(request.headers["content-type"]);
          const audio = await readBody(request, model === "zoom-scribe-pro" ? 1_475_000 : maxAudio);
          result = { text: await transcribe(fetchProvider, key, model, locale, audio, type, signal) };
          break;
        }
        default:
          throw new RequestError(404, "Pedido não encontrado.");
      }

      if (!response.destroyed) json(response, 200, result);
    } catch (error) {
      if (!response.destroyed) json(response, error instanceof RequestError ? error.status : 502, {
        error: error instanceof RequestError ? error.message : "Não foi possível concluir o pedido. Tenta novamente."
      });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.DITADO_PORT || "8765");
  const server = createAppServer();
  server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? "A porta " + port + " já está em uso." : error.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const url = "http://127.0.0.1:" + server.address().port;
    console.log("Transcrição de voz disponível em " + url);
    console.log("Carrega em Ctrl+C para terminar.");
    if (process.argv.includes("--open") && process.platform === "darwin") {
      spawn("/usr/bin/open", ["-a", "Google Chrome", url], { stdio: "ignore" })
        .once("exit", (code) => {
          if (code) spawn("/usr/bin/open", [url], { stdio: "ignore" });
        });
    }
  });
}
