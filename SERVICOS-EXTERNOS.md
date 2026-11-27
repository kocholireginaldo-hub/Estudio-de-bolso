# Serviços externos

Nada aqui é necessário para gravar, editar, equalizar, mixar ou exportar. Nenhuma chave
acompanha o app e nenhum serviço foi contratado.

> **Importante:** as integrações foram testadas apenas com **respostas simuladas**. Nenhuma
> chamada real foi feita (sem chaves e sem acesso a esses serviços no ambiente de
> desenvolvimento). Ao configurar, teste primeiro com um texto curto. Se um serviço tiver
> mudado o formato, ou bloquear chamadas vindas do navegador (CORS), o app mostrará o erro.

## Segurança das chaves

Um app que roda inteiro no celular não consegue esconder uma chave de quem controla o aparelho
ou de código malicioso executado na mesma página.

O que o app faz:

- por padrão, a chave fica **só na memória** e some ao fechar;
- opcionalmente, guarda um **cofre cifrado** (AES-GCM, chave derivada da sua senha por PBKDF2);
- chaves nunca entram em projetos, `.studio` ou exportações;
- chaves vão no cabeçalho do pedido, nunca no endereço.

O que você deve fazer:

- criar uma chave exclusiva para o app, restrita ao serviço usado;
- definir cotas e alertas de gasto no console do provedor;
- não publicar chaves no GitHub;
- para mais de uma pessoa, usar um proxy.

## Proxy do Gemini (recomendado)

`proxy-cloudflare-worker.js` mantém a chave do Google no servidor.

1. Em uma conta da Cloudflare, crie um **Worker** e cole o conteúdo do arquivo.
2. Em *Settings › Variables*, crie:
   - `GEMINI_KEY` (Secret): sua chave;
   - `ACCESS_TOKEN` (Secret): uma senha longa e aleatória;
   - `ALLOWED_ORIGIN`: `https://seuusuario.github.io` (sem caminho e sem barra no fim).
3. No app, em **Configurações › IA**: preencha o proxy com
   `https://SEU-WORKER.workers.dev/v1beta` e, **no campo da chave do Gemini, a senha
   `ACCESS_TOKEN`**.

O proxy aceita apenas a origem configurada e a senha correta, permite só listar modelos e gerar
conteúdo, e limita o tamanho do pedido. O cabeçalho de origem pode ser forjado fora do
navegador, por isso a senha é a proteção principal. Ele não limita a quantidade de pedidos:
defina cotas no Google. Foi testado com chamadas simuladas, não implantado.

## Gemini na IA Sonoplasta

1. Crie a chave no Google AI Studio.
2. **Configurações › IA**: informe a chave, toque em **Testar conexão** e escolha o modelo.
3. Em **IA Sonoplasta**, em *Quem propõe*, selecione **Google Gemini**.

**O que é enviado:** medidas numéricas, nomes das faixas e ajustes atuais. Áudio só se você
ativar a opção: um trecho de até 20 s da mixagem, em 16 kHz.

**Controle de uso:** o app conta consultas e *tokens* do dia e respeita o limite diário que você
definir (padrão: 20). Esse contador é local e não substitui as cotas do Google.

**Proteções:** a resposta precisa seguir um formato definido; ações ou processadores que não
existem são recusados; valores são limitados a faixas seguras. Se o serviço falhar, as regras
locais assumem.

Termos do Gemini API consultados em 26–27/11/2026:

- no uso **gratuito**, o Google pode usar o conteúdo enviado e as respostas para melhorar
  produtos, com possível revisão humana: não envie material sigiloso ou pessoal;
- no uso **pago**, os pedidos não são usados para melhorar produtos (há registro temporário
  para detectar abusos);
- é preciso ter **18 anos ou mais**;
- para oferecer o app a usuários no Espaço Econômico Europeu, só o serviço pago é permitido;
- os termos dizem que o serviço é voltado a quem desenvolve para fins profissionais ou
  comerciais, não ao consumidor final;
- o Google declara não reivindicar a propriedade do conteúdo gerado.

## Provedores de voz — comparação

Pesquisa feita em 26–27/11/2026 em páginas oficiais. **Preços e termos mudam: confira antes
de usar.** Valores em dólar.

| Critério | Gemini TTS | Google Cloud TTS | Azure Speech | ElevenLabs |
|---|---|---|---|---|
| Preço consultado | Modelo 3.1 em prévia: gratuito no nível grátis; pago US$ 1/1M tokens de texto + US$ 20/1M de áudio. Preço do 3.8 não constava na página | Por 1M de caracteres: Standard/WaveNet US$ 4; Neural2 US$ 16; Chirp 3 HD US$ 30; Studio US$ 160 | Nível F0 gratuito; preço pago não aparecia na página consultada | Por 1 mil caracteres: v4/v3/Multilingual v2 US$ 0,08; Turbo/Flash US$ 0,04 |
| Franquia / limites | Cotas do nível gratuito variam por conta | Standard e WaveNet 4M/mês; Neural2, Chirp 3 HD e Studio 1M/mês; exige faturamento ativo | 0,5M de caracteres neurais/mês no F0 | Conforme o plano (Creator inclui 275 mil caracteres) |
| Uso comercial | Google não reivindica o conteúdo; ver termos acima | Conferir os termos do Google Cloud (não analisados) | A página de privacidade não trata de licença: conferir os termos do serviço | **Plano gratuito não permite uso comercial** e exige crédito; planos pagos permitem, com ressalvas (recursos beta não) |
| Privacidade | Gratuito: conteúdo pode ser usado e revisado; pago: não usado para melhorar produtos | A documentação afirma que não registra texto nem áudio dos clientes | Na síntese em tempo real, não guarda texto nem áudio | Conferir a política (não analisada) |
| Português do Brasil | “Português” (30 vozes multilíngues) | Vozes pt-BR de várias famílias | Vozes pt-BR e multilíngues | Vozes e modelos multilíngues |
| SSML | Não; estilo em linguagem natural e marcas no texto | Sim (varia por família de voz) | Sim, o mais completo no app (estilos por voz) | Não é usado pelo app |
| Disponibilidade | Modelos novos e em prévia podem mudar | Serviço de nuvem estabelecido | Serviço de nuvem estabelecido | Serviço de nuvem |

**Naturalidade, pronúncia, expressividade, qualidade das vozes e latência não foram avaliados**:
exigem chamadas reais e escuta. Gere o mesmo texto (com nomes, números e siglas que você usa)
em dois ou três serviços e compare.

Sugestão de ponto de partida: Gemini TTS para experimentar sem custo; Azure ou Google Cloud
para controle fino com SSML e boas franquias; ElevenLabs se a voz expressiva compensar o preço.

### Controles do app por provedor

| Controle | Gemini | Google | Azure | ElevenLabs | Servidor próprio |
|---|---|---|---|---|---|
| Velocidade | aproximada, por instrução | sim (menos em alguns modelos) | sim | faixa de 0,7 a 1,2 | enviado |
| Altura (entonação) | não | conforme a voz | sim | não | enviado |
| Estilo/emoção | instrução em texto | não | estilos suportados pela voz | não | enviado |
| Ênfase por palavra | maiúsculas | SSML, conforme a voz | SSML | não garantida | SSML |
| Pausas entre trechos, volume, pronúncia | feitos pelo app em todos | | | | |

A interface mostra os controles de cada provedor. Categorias como voz jovem ou infantil
dependem do catálogo de cada serviço; o app filtra apenas por voz feminina ou masculina.

### Onde configurar

Em **Configurações › Vozes**:

- **Gemini:** a mesma chave da IA.
- **Google Cloud:** ative a API *Cloud Text-to-Speech*, o faturamento e crie uma chave restrita
  a essa API.
- **Azure:** crie um recurso *Speech*, informe chave e região (ex.: `brazilsouth`).
- **ElevenLabs:** chave da conta.

Em celulares com voz do sistema, **Ensaiar sem internet** lê o texto para conferir o ritmo,
mas não gera arquivo.

### Servidor próprio

- `GET {endereço}/voices` (opcional) → `[{"id":"ana","name":"Ana","gender":"F"}]`
- `POST {endereço}` com JSON:

```json
{ "text": "...", "ssml": "<speak>...</speak>", "voice": "ana",
  "rate": 1, "pitch": 0, "style": "natural", "language": "pt-BR" }
```

Resposta: o próprio arquivo de áudio (WAV ou MP3). O servidor precisa permitir a origem do app
(CORS). Use HTTPS; `http://localhost` serve apenas para desenvolvimento.

## Direitos e responsabilidade

Não use vozes sintéticas para se passar por pessoas reais nem personagens protegidos sem
autorização. Os efeitos de voz do app são genéricos e não imitam pessoas identificáveis.
Informe o público sobre voz sintética quando a lei ou o contexto pedirem.

## Fontes

- <https://ai.google.dev/gemini-api/docs/models>
- <https://ai.google.dev/gemini-api/docs/generate-content/speech-generation?hl=pt-br>
- <https://ai.google.dev/gemini-api/docs/generate-content/structured-output>
- <https://ai.google.dev/gemini-api/docs/pricing>
- <https://ai.google.dev/gemini-api/terms>
- <https://cloud.google.com/text-to-speech/pricing?hl=pt-br>
- <https://docs.cloud.google.com/text-to-speech/docs/data-logging?hl=en>
- <https://azure.microsoft.com/pt-br/pricing/details/speech/>
- <https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/speech-service/text-to-speech/data-privacy-security>
- <https://elevenlabs.io/pt/pricing/api>
- <https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform>
