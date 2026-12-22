# HTML Transcritor de Voz

No macOS, abre **Iniciar.command** no Finder. O servidor local abre o Chrome em **http://127.0.0.1:8765/**. Mantém a janela do Terminal aberta enquanto usas a aplicação. O projeto usa Node.js 22 ou posterior e dispensa a instalação de pacotes npm.

No Terminal, podes iniciar o mesmo servidor com `node server.mjs` a partir desta pasta. O endereço é mostrado ao arrancar. Se abrires `index.html` diretamente no Chrome, podes usar o reconhecimento de voz do navegador.

## Escolher um modelo

| Modelo | Funcionamento | Chave |
| --- | --- | --- |
| Reconhecimento do navegador | Ditado em direto | Sem chave |
| Whisper local | Microfone ou ficheiro. Processamento no computador após o descarregamento inicial do modelo | Sem chave |
| Gemini Transcribe Live 1 | Ditado em direto | Google AI Studio |
| Gemini Transcribe 1 | Microfone ou ficheiro | Google AI Studio |
| Azure Speech | Ditado em direto | Chave e região do recurso Azure Speech |
| Zoom Scribe v2.1 Pro | Microfone ou ficheiro. Inglês dos EUA, acesso Pro e cerca de 1,4 MB por pedido | Zoom AI Services |
| ElevenLabs Scribe v3 | Microfone ou ficheiro | ElevenLabs |
| Whisper API e GPT Transcribe | Microfone ou ficheiro | OpenAI |
| Gemini Live 1 e GPT-Live-1.2 | Conversa por voz em direto, com câmara opcional | Google AI Studio ou OpenAI |
| Gemini Helium | Voz e câmara por turnos. O navegador lê a resposta em voz alta | Google AI Studio |

A aplicação limita o envio de ficheiros de áudio a 14 MB. Os modos que aceitam PT-PT selecionam essa variante quando a API a distingue. O Whisper e o Scribe v3 recebem o código genérico de português ou inglês.

Cola a chave no campo do modelo escolhido. O servidor escuta apenas no computador local. A chave não é guardada pela aplicação e o campo é limpo ao mudar de modelo ou fechar a página. O serviço de cada modelo pode faturar o uso à tua conta. A disponibilidade depende do acesso da conta e do modelo.

## Onde obter as chaves

- [Google AI Studio](https://aistudio.google.com/api-keys)
- [OpenAI Platform](https://platform.openai.com/api-keys)
- [Azure Speech](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/overview)
- [ElevenLabs](https://elevenlabs.io/app/settings/api-keys)
- [Zoom AI Services](https://developers.zoom.us/docs/ai-services/auth/)
