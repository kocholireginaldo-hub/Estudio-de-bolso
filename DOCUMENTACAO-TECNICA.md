# Documentação técnica

## Visão geral

Aplicação estática em módulos ES nativos. Sem framework, sem pacotes, sem compilação.

```
Telas (view-*.js, timeline.js, ui.js)
        │  commit() / eventos
Estado do projeto (store.js) ── histórico, autosave
        │
Motor (engine.js) ── effects.js ── dsp-worklet.js (thread de áudio)
        │
Gravação (recorder.js) · Edição (edit.js) · Exportação (project-io.js)
        │
Armazenamento (storage.js, IndexedDB) · Trabalho pesado (worker.js → dsp.js, mp3-encoder.js)
```

## Módulos

| Arquivo | Responsabilidade |
|---|---|
| `index.html`, `styles.css`, `app.js` | Estrutura, identidade visual, navegação, transporte, recuperação |
| `ui.js`, `timeline.js` | Componentes (faders, medidores, folhas) e linha do tempo em canvas |
| `view-home.js` | Início, Meus Projetos e folha de exportação |
| `view-tracks.js`, `view-mixer.js`, `view-channel.js`, `view-editor.js` | Multipista, mesa, canal (EQ/efeitos) e editor |
| `view-ai.js`, `view-voice.js`, `view-beats.js`, `view-instruments.js` | IA, voz, batidas, instrumentos |
| `view-library.js`, `view-player.js`, `view-settings.js` | Biblioteca, player, configurações |
| `store.js` | Modelo do projeto, validação, desfazer/refazer, autosave |
| `storage.js` | Banco local, mídia, projetos, versões |
| `engine.js` | Grafo de mixagem, transporte, medição, renderização offline |
| `effects.js`, `presets.js`, `dsp-worklet.js` | Processadores, presets e AudioWorklets |
| `recorder.js` | Entrada, gravação sincronizada, punch, calibração, recuperação |
| `edit.js` | Operações não destrutivas, processamento de trechos, freeze, ducking |
| `project-io.js`, `zip.js` | Importação, exportação, `.studio`, stems |
| `dsp.js`, `jobs.js`, `worker.js`, `mp3-encoder.js`, `mp3-tables.js` | Análise e processamento fora da interface |
| `ai-core.js`, `ai.js` | Regras, validador e aplicação (sem rede); camada Gemini, prévia, histórico |
| `tts.js` | Provedores de voz |
| `synth.js`, `beat-core.js` | Instrumentos sintetizados e sequenciador |
| `prefs.js` | Preferências e cofre de chaves |
| `sw.js`, `manifest.json`, ícones | PWA e modo offline |

Fora do app: `test-dsp.mjs`, `test-e2e.py`, `proxy-cloudflare-worker.js`,
`capacitor.config.json`.

## Motor de áudio

Cadeia de cada canal: regiões (ganho e fades) → ganho de entrada e efeitos → fader →
panorama → master, com envios para os barramentos de reverb e delay. O master tem fader e
cadeia próprios.

- **Referência única de tempo:** todas as regiões são agendadas no relógio do `AudioContext`.
  O temporizador JavaScript só antecipa agendamentos (1,2 s à frente); não define o instante.
- **Mesmo grafo ao tocar e exportar:** `Mix` é montado em `AudioContext` ou
  `OfflineAudioContext`. A latência dos processadores é compensada na renderização.
- **Processadores:** nós nativos (filtros, atraso, convolução, forma de onda) e AudioWorklets
  próprios (compressor, limiter, gate, de-esser, redução de ruído, altura, captura).

## Gravação e sincronia

1. A captura é um AudioWorklet que envia blocos marcados com o número do quadro.
2. O início do playback é agendado; o primeiro quadro aproveitado é
   `(início + latência) × taxa`.
3. A latência vem da calibração (um ruído é tocado e localizado na captura por correlação) ou,
   sem calibração, dos valores informados pelo navegador, mais um ajuste manual.
4. Cada bloco é gravado no IndexedDB enquanto chega. Um marcador `pendingRecording` permite
   recuperar a gravação se o app fechar.
5. O monitoramento é um caminho separado: seus volumes não alteram o que é gravado.

Várias faixas só gravam ao mesmo tempo se cada uma usar um canal físico diferente aberto pelo
navegador. O app não duplica uma entrada para simular várias.

## Dados

### IndexedDB `estudio-bolso`

| Tabela | Conteúdo |
|---|---|
| `projects` | Projetos editáveis (parâmetros e referências) |
| `versions` | Versões manuais, automáticas (as 15 mais recentes) e de segurança |
| `media` | Ficha de cada áudio, com picos da forma de onda |
| `files` | Arquivos importados, byte a byte, com SHA-256 |
| `chunks` | Gravações e renderizações em PCM float, em blocos |
| `kv` | Preferências, cofre cifrado, marcadores |

Os três níveis: **originais** (`files`/`chunks`, nunca reescritos; todo processamento
destrutivo cria um áudio novo) → **projeto** (`projects`) → **arquivo final** (exportação).

### Projeto

`{ id, schema, name, bpm, beatsPerBar, loop, punch, master, buses, tracks[], mixSnapshots,
aiHistory, beat, voiceScript }`. Cada faixa tem `regions[]` com
`{ mediaId, start, offset, duration, gain, fadeIn, fadeOut }`. `normalizeProject` valida e
limita tudo o que vem do disco ou de um arquivo.

### Formato `.studio` (versão 1)

ZIP sem compressão:

- `manifest.json` — formato, versão e lista de áudios com SHA-256;
- `project.json` — o projeto;
- `media/<id>.orig` (importados, idênticos ao original) ou `media/<id>.wav` (PCM 32 bits float).

Na importação, cada áudio é conferido (CRC do ZIP e SHA-256). Mídia idêntica é reaproveitada;
conflito de identificador gera um novo, sem sobrescrever. Uma falha desfaz o que foi criado.
O `.studio` leva os áudios usados no projeto; não leva versões guardadas, o restante da
biblioteca, preferências nem chaves.

## Exportação

- **WAV:** 16 (com *dither*), 24 ou 32 bits float.
- **MP3:** codificador próprio MPEG-1 Layer III, CBR, 32/44,1/48 kHz, estéreo conjunto M/S,
  sem modelo psicoacústico; com informação de atraso para reprodução sem lacuna.
- **Volume final:** sem ajuste, pico em −1 dB, ou −14/−16/−23 LUFS, limitado a −1 dBTP
  (o ajuste é um ganho; se o alvo exigir ultrapassar o limite, o resultado fica abaixo).
- **Stems:** um WAV por faixa, após efeitos e fader, sem o master.

## Análise (local)

Pico, pico real (sobreamostragem), RMS, loudness integrado ITU-R BS.1770 com janelas e
*gating*, faixa dinâmica, piso de ruído, relação sinal/ruído, silêncio, clipping, zumbido de
50/60 Hz, energia em 8 bandas e ressonâncias.

## IA Sonoplasta

1. `ai.js` renderiza cada faixa e a mixagem, e mede tudo no aparelho.
2. `ai-core.planLocal` (regras) ou o Gemini propõem ações:
   `set_volume`, `set_gain`, `set_pan`, `set_send`, `set_effect`.
3. `validateActions` recusa o que não existe e limita valores. No máximo 80 ações.
4. A prévia aplica em uma **cópia** e ajusta o limiter ao loudness do perfil.
5. Aplicar guarda antes uma versão do projeto e o estado da mesa; reverter restaura.

Não há ação capaz de apagar ou alterar áudio ou regiões.

## Instrumentos

Todos os timbres e peças são sintetizados. Foi uma decisão para não depender de bibliotecas de
samples nesta versão (sem acesso a pacotes no desenvolvimento e para não ter dúvida de
licença). Soam como sintetizadores, não como instrumentos gravados.

## Segurança

- *Content Security Policy* restrita: scripts só do próprio site.
- Conteúdo de arquivos e nomes entram na tela como texto, nunca como HTML.
- Projetos importados passam por validação e limites.
- Chaves: memória ou cofre AES-GCM (PBKDF2-SHA-256, 310 000 iterações).
- Rede externa apenas para os serviços que você configurar.

## Decisões

| Decisão | Motivo | Custo |
|---|---|---|
| JavaScript sem framework nem compilação | Publicação pelo celular; arquivos na raiz | Mais código próprio de interface |
| Web Audio + AudioWorklet, sem WebAssembly | Atende ao processamento atual | Projetos muito grandes exportam devagar em aparelhos fracos |
| Áudio inteiro em memória para tocar (cache de 450 MB) | Agendamento preciso e simples | Limita a duração total; sem leitura por *streaming* |
| Gravação em blocos no banco | Sobrevive a falhas | Mais escritas no armazenamento |
| ZIP e MP3 próprios | Zero dependências | MP3 menos eficiente que codificadores maduros |
| Desfazer por cópias do projeto (80 passos) | Simples e confiável (áudio não é copiado) | Memória proporcional ao tamanho do projeto |
| Sem atualização forçada do Service Worker | Não troca o código no meio de uma gravação | É preciso fechar o app para atualizar |

## Dependências

**Para usar:** nenhuma. Apenas um navegador com Web Audio, AudioWorklet, IndexedDB, Web Crypto
e Service Worker (Chrome atualizado no Android).

**Para testar** (opcional): Node.js 22; Python 3 com `playwright` e o Chromium do Playwright;
`ffmpeg`.

**Para Android nativo** (opcional): pacotes `@capacitor/core`, `@capacitor/cli`,
`@capacitor/android`, Node.js e Android Studio.

## Como estender

- **Efeito:** adicione a `EFFECTS` em `effects.js` (parâmetros e `create`). Ele aparece na mesa.
  Para a IA usá-lo, inclua em `AI_EFFECTS` e defina limites em `AI_LIMITS`.
- **Preset:** `presets.js`.
- **Provedor de voz:** novo objeto em `PROVIDERS` (`voices()` e `synth()`); inclua o campo da
  chave nas configurações.
- **Provedor de IA:** produza a mesma lista de ações e passe por `validateActions`.
- **Instrumento:** `INSTRUMENTS` e `playNote` em `synth.js`.
- Arquivo novo: incluir em `sw.js` e mudar `VERSION`.
