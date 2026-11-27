# Limitações conhecidas

## Ainda não verificado

- **Aparelho Android real.** Os testes foram no Chromium em computador, com telas e toque
  simulados. Microfone, alto-falante, fones, interface USB, instalação como app, consumo de
  bateria e desempenho no celular precisam ser conferidos por você.
- **Serviços externos.** Gemini, Google Cloud, Azure e ElevenLabs foram testados só com
  respostas simuladas. Formatos, nomes de modelos, preços e permissão de chamadas pelo
  navegador (CORS) podem diferir.
- **Proxy da Cloudflare** testado em simulação, não implantado.
- **APK com Capacitor:** não gerado.
- **Qualidade sonora** de efeitos, instrumentos, redução de ruído, mudança de altura e
  sugestões da IA: os testes medem sinal (nível, pico, duração), não julgam o som.
- **Leitor de tela** e navegação só por teclado não foram testados de ponta a ponta.

## Gravação e tempo real

- A sincronia depende de calibrar. No teste por *loopback* de software o erro ficou perto de
  1 ms; em aparelhos reais a latência é maior e varia. Fones Bluetooth são inadequados para
  gravar acompanhando um playback.
- Várias entradas simultâneas só existem se o Android e o Chrome entregarem canais separados.
  Muitos aparelhos entregam 1 ou 2, mesmo com interface de vários canais.
- Gravar com a tela apagada ou o app em segundo plano não é garantido. O app pede para a tela
  ficar ligada quando o navegador permite.
- Após fechamento inesperado, recupera-se o que já foi salvo; pode faltar cerca do último
  segundo.
- O monitoramento passa pelo navegador e tem atraso perceptível. Prefira monitoramento direto
  da interface, se houver.
- Limiter e redução de ruído seguram o sinal por alguns milissegundos. O app compensa isso
  entre as faixas, no metrônomo, na gravação e na exportação. O efeito de **altura** em tempo
  real também atrasa, e esse atraso **não** é compensado: para vozes que precisam ficar no
  tempo, aplique a mudança de altura no trecho pelo Editor.
- A escolha da saída de áudio depende de recurso que muitos celulares não oferecem.

## Tamanho e desempenho

- Não há limite fixo de faixas, mas os áudios usados são carregados inteiros na memória para
  tocar. Um minuto mono a 48 kHz ocupa cerca de 11,5 MB (estéreo, o dobro). Projetos longos
  com muitas faixas podem fechar o navegador em aparelhos modestos. Use *freeze* e divida
  projetos grandes.
- Referência medida em um servidor de 2 núcleos: 24 faixas de 1 minuto com EQ e compressor
  levaram cerca de 2 s para começar a tocar e 26 s para exportar em MP3. No celular, espere
  mais.
- Importação limitada a 600 MB por arquivo; a memória do aparelho pode impor menos.
- Não há medidor de uso do processador.
- O espaço disponível é definido pelo navegador. O aviso de pouco espaço aparece ao abrir o
  app (menos de 200 MB).

## Áudio

- **MP3:** codificador simples, CBR, sem modelo psicoacústico. Use 192 kbps ou mais para
  música; para a melhor qualidade, exporte WAV e converta em um codificador dedicado.
- **Formatos de importação:** os que o navegador decodifica (WAV, MP3, em geral OGG, FLAC, M4A).
- **Instrumentos e bateria** são sintetizados; não substituem bibliotecas de samples. A
  sanfona, o piano e as cordas soam como sintetizadores.
- **Redução de ruído, de-esser e mudança de altura** são processadores simples e podem criar
  artefatos. Os efeitos de voz não clonam nem imitam pessoas.
- **Camadas:** cada camada é uma faixa. Regravar por cima substitui o trecho na faixa
  (desfazer recupera); não há várias tomadas lado a lado dentro da mesma faixa.
- Não há automação desenhada de volume ou panorama (a automação existente é a do ducking).
- Não há mudança de duração sem alterar a altura (*time-stretch*), nem edição MIDI: a
  performance dos instrumentos vira áudio.

## IA Sonoplasta

- As regras locais são heurísticas baseadas em medidas. Não entendem estilo, arranjo nem
  intenção. Ouça antes de aprovar.
- "Compressão excessiva" e "conflito entre instrumentos" são alertas indicativos; sons
  contínuos podem disparar o primeiro.
- Ela atua em volume, ganho, panorama, envios, EQ, filtros, dinâmica, ambiência e limiter. Não
  corta, move nem regrava.
- O alvo de loudness depende do material; o limite de pico tem prioridade.

## Dados e segurança

- Tudo fica no navegador. Limpar os dados do site apaga projetos. Faça cópias `.studio`.
- Não há sincronização entre aparelhos nem contas de usuário.
- `.studio` não inclui o histórico de versões, nem áudios da biblioteca que o projeto não usa.
- Chaves usadas direto no celular não ficam protegidas de quem controla o aparelho. Para uso
  compartilhado, use proxy.
- O uso do Gemini é contado localmente; o limite que vale para cobrança é o do Google.

## Interface

- Somente em português do Brasil.
- Somente tema escuro.
- Em telas muito estreitas, algumas barras de ferramentas rolam para o lado.
- Com o celular deitado, a mesa esconde panorama e processadores; toque no nome do canal.
