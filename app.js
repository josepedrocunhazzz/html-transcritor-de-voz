"use strict";

const app = (() => {
  const ui = Object.fromEntries([
    "model", "locale", "credentials", "api-key", "key-label", "region-field", "region",
    "camera", "camera-option", "model-note", "server-note", "language", "preview",
    "record-status", "record-detail", "record", "file-button", "file", "transcript",
    "editor-label", "notice", "copy", "download", "privacy"
  ].map((id) => [id, document.getElementById(id)]));

  const recorder = document.querySelector(".recorder");
  const { models } = DitadoProviders;
  const localServer = location.protocol === "http:" && location.hostname === "127.0.0.1";
  let active;
  let lastLocale = ui.locale.value;
  let history = [];

  function appendText(before, after) {
    if (!after) return before;
    if (!before || /\s$/u.test(before) || /^[,.;:!?…]/u.test(after)) return before + after;
    return before + " " + after;
  }

  function showText(value) {
    ui.transcript.value = value;
    ui.transcript.scrollTop = ui.transcript.scrollHeight;
  }

  function setStatus(title, description) {
    ui["record-status"].textContent = title;
    ui["record-detail"].textContent = description;
  }

  function preview(stream) {
    ui.preview.srcObject = stream;
    ui.preview.hidden = !stream;
    recorder.dataset.preview = String(Boolean(stream));
    if (stream) ui.preview.play().catch(() => {});
  }

  function availability() {
    const model = models[ui.model.value];
    if (!model) return "Seleciona primeiro o modelo que queres usar.";
    if (!localServer && ui.model.value !== "navegador") return "Inicia o servidor local para usar este modelo.";
    if (ui.model.value === "navegador" && !(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      return "Abre esta página no Google Chrome para usar o microfone.";
    }
    if (model.key && !ui["api-key"].value.trim()) return "Cola a chave de API para poder iniciar.";
    if (ui.model.value === "azure" && !/^[a-z][a-z0-9]{1,39}$/.test(ui.region.value.trim().toLowerCase())) {
      return "Indica a região do teu recurso Azure Speech.";
    }
    return "";
  }

  function labels(model) {
    if (model?.mode === "conversation") return ["Iniciar conversa", "Terminar conversa"];
    if (model?.mode === "turn") return ["Falar", "Enviar intervenção"];
    return ["Iniciar transcrição", "Parar transcrição"];
  }

  function sync() {
    const model = models[ui.model.value];
    const locked = Boolean(active);
    const unavailable = availability();
    const [start, stop] = labels(model);

    ui.model.disabled = locked;
    ui.locale.disabled = locked || Boolean(model?.englishOnly);
    ui.camera.disabled = locked;
    ui["api-key"].disabled = locked;
    ui.region.disabled = locked;
    ui.transcript.readOnly = locked;
    ui.record.disabled = !locked && Boolean(unavailable);
    ui.record.textContent = active
      ? ({ starting: "Cancelar", listening: stop, working: "Cancelar processamento" })[active.phase]
      : start;

    ui.copy.disabled = locked || !ui.transcript.value.trim();
    ui.download.disabled = ui.copy.disabled;
    ui["file-button"].hidden = model?.mode !== "file";
    ui["file-button"].disabled = locked || Boolean(unavailable);
    ui.language.textContent = ui.locale.selectedOptions[0].textContent;
    ui["server-note"].hidden = !model || localServer || ui.model.value === "navegador";
  }

  function ready() {
    if (active) return;
    const unavailable = availability();
    recorder.dataset.phase = "idle";
    if (!ui.model.value) setStatus("Escolhe um modelo", "Dá acesso ao microfone quando iniciares.");
    else if (unavailable) setStatus("A aguardar configuração", unavailable);
    else setStatus("Pronto a iniciar", "Permite o acesso ao microfone quando o navegador pedir.");
    sync();
  }

  function selectModel() {
    const model = models[ui.model.value];
    const needsRegion = ui.model.value === "azure";
    const conversation = model?.mode === "conversation" || model?.mode === "turn";

    ui["api-key"].value = "";
    ui.region.value = "";
    ui.credentials.hidden = !model?.key;
    ui.credentials.dataset.region = String(needsRegion);
    ui["region-field"].hidden = !needsRegion;
    ui["key-label"].textContent = model?.key ? "Chave de API · " + model.key : "Chave de API";
    ui["camera-option"].hidden = model?.mode !== "conversation";
    ui.camera.checked = true;
    ui["model-note"].textContent = model?.info || "Seleciona o motor que queres usar nesta sessão.";
    ui["editor-label"].textContent = conversation ? "A tua conversa" : "A tua transcrição";
    ui.transcript.placeholder = conversation ? "As legendas ou respostas da conversa aparecem aqui." : "O texto do ditado aparece aqui.";
    ui.privacy.textContent = model?.key
      ? "O fornecedor recebe os dados deste modo. A chave fica em memória até trocares de modelo ou fechares a página."
      : model?.info || "As chaves ficam em memória durante a utilização e são apagadas ao trocar de modelo ou fechar a página.";
    if (model?.englishOnly) ui.locale.value = "en-US";
    else ui.locale.value = lastLocale;
    history = [];
    ready();
  }

  function changePhase(current, phase, title, description) {
    if (active !== current) return;
    current.phase = phase;
    recorder.dataset.phase = phase === "working" ? "stopping" : phase;
    setStatus(title, description);
    sync();
  }

  function errorMessage(error) {
    const details = {
      NotAllowedError: "Autoriza o microfone ou a câmara nas definições do Chrome e do sistema.",
      NotFoundError: "Não foi encontrado o microfone ou a câmara necessários.",
      NotReadableError: "O sistema não conseguiu abrir o microfone ou a câmara."
    };
    return details[error?.name] || error?.message || "A operação foi interrompida. Tenta novamente.";
  }

  function finish(current, error, cancelled = false) {
    if (active !== current) return;
    active = undefined;
    current.controller.abort();
    showText(current.text);
    preview(null);
    const response = Boolean(error);
    recorder.dataset.phase = response ? "failed" : "idle";
    if (cancelled) setStatus("Operação cancelada", "Podes escolher outro modelo ou iniciar novamente.");
    else if (response) setStatus("Não foi possível concluir", errorMessage(error));
    else if (current.received) setStatus("Sessão terminada", "Podes editar, copiar ou guardar o texto.");
    else setStatus("Sem texto recebido", "Verifica o microfone ou tenta uma gravação mais longa.");
    sync();
  }

  function startSession(phase) {
    window.speechSynthesis?.cancel();
    const current = {
      controller: new AbortController(),
      model: ui.model.value,
      text: ui.transcript.value,
      draft: "",
      channel: "",
      phase
    };
    active = current;
    ui.notice.textContent = "";
    const update = () => showText(appendText(current.text, current.draft));
    const valid = () => active === current;

    current.ctx = {
      model: current.model,
      locale: ui.locale.value,
      key: ui["api-key"].value.trim(),
      region: ui.region.value.trim().toLowerCase(),
      camera: ui.camera.checked,
      signal: current.controller.signal,
      history: history.slice(),
      preview: (stream) => { if (valid()) preview(stream); },
      frame: () => valid() ? DitadoCapture.cameraFrame(ui.preview) : "",
      status: (title, description) => { if (valid()) setStatus(title, description); },
      limit: () => { if (valid() && current.phase === "listening") stop(current); },
      ended: (message) => finish(current, message ? new Error(message) : undefined),
      commit(value) {
        if (!valid()) return;
        const text = value?.trim();
        if (text) {
          current.text = appendText(current.text, text);
          current.received = true;
        }
        current.draft = "";
        update();
      },
      draft(value) {
        if (!valid()) return;
        current.draft = value;
        update();
      },
      delta(channel, text) {
        if (!valid() || !text) return;
        if (channel !== current.channel) {
          current.text = current.text.trimEnd();
          if (current.text) current.text += "\n\n";
          current.text += channel === "input" ? "Tu · " : models[current.model].label + " · ";
          current.channel = channel;
        }
        current.text += text;
        current.received = true;
        update();
      },
      response(text) {
        if (!valid() || !text) return;
        history = [...history.slice(-3), text.slice(0, 1800)];
        this.delta("output", text);
      }
    };
    changePhase(current, phase, phase === "starting" ? "A iniciar" : "A transcrever",
      phase === "starting" ? "A aguardar pelo microfone ou pela ligação ao serviço." : "A processar o ficheiro de áudio.");
    return current;
  }

  async function start() {
    if (availability()) return;
    const current = startSession("starting");
    try {
      current.provider = await DitadoProviders.start(current.ctx);
      if (active !== current) return;
      const mode = models[current.model].mode;
      const details = {
        file: "Fala e termina a gravação para obteres a transcrição.",
        conversation: "Podes falar e ouvir as respostas do modelo.",
        turn: "Fala e envia a intervenção para ouvires a resposta.",
        stream: "Podes falar. O texto aparece durante o ditado."
      };
      changePhase(current, "listening", mode === "conversation" ? "A conversar em direto" : "A ouvir", details[mode]);
    } catch (error) {
      finish(current, error);
    }
  }

  async function stop(current) {
    changePhase(current, "working", "A terminar", "A aguardar o texto final.");
    try {
      await current.provider.stop();
      finish(current);
    } catch (error) {
      finish(current, error);
    }
  }

  ui.record.addEventListener("click", () => {
    if (!active) start();
    else if (active.phase === "listening") stop(active);
    else finish(active, undefined, true);
  });
  ui.model.addEventListener("change", selectModel);
  ui.locale.addEventListener("change", () => {
    lastLocale = ui.locale.value;
    history = [];
    sync();
  });
  ui["api-key"].addEventListener("input", ready);
  ui.region.addEventListener("input", ready);
  ui["file-button"].addEventListener("click", () => ui.file.click());
  ui.file.addEventListener("change", async () => {
    const file = ui.file.files[0];
    ui.file.value = "";
    if (!file || active || availability() || models[ui.model.value]?.mode !== "file") return;
    const current = startSession("working");
    try {
      current.ctx.commit(await DitadoProviders.transcribeFile(current.ctx, file));
      finish(current);
    } catch (error) {
      finish(current, error);
    }
  });

  ui.transcript.addEventListener("input", () => {
    ui.notice.textContent = "";
    sync();
  });

  ui.copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(ui.transcript.value);
      ui.notice.textContent = "Texto copiado.";
    } catch {
      ui.transcript.focus();
      ui.transcript.select();
      ui.notice.textContent = "Texto selecionado. Usa o atalho de copiar do teu dispositivo.";
    }
  });

  ui.download.addEventListener("click", () => {
    const file = new Blob([ui.transcript.value], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "transcricao.txt";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  window.addEventListener("pagehide", () => {
    ui["api-key"].value = "";
    if (active) finish(active, undefined, true);
    window.speechSynthesis?.cancel();
    sync();
  });
  selectModel();
})();
