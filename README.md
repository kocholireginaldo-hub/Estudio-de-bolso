# Estúdio de Bolso 1.0.0

Estúdio de áudio para Android que roda no navegador e pode ser instalado como app (PWA).
Gravador multipista, mesa digital, equalizadores e efeitos, editor não destrutivo, locução por
texto, batidas, instrumentos virtuais, biblioteca, player, projetos `.studio`, exportação em
WAV/MP3 e uma assistente de mixagem opcional (IA Sonoplasta).

Sem instalação de dependências, sem etapa de compilação e sem servidor próprio: são arquivos
estáticos na raiz. Projetos e áudios ficam somente no aparelho.

**Situação:** testado no Chromium em computador, com tela e toque de celular simulados e
microfone sintético. **Ainda não foi testado em um aparelho Android real** nem com os serviços
externos de verdade. Leia [LIMITACOES.md](LIMITACOES.md) antes de usar em um trabalho
importante.

## Publicar e instalar

Passo a passo pelo celular em [PUBLICAR-E-INSTALAR.md](PUBLICAR-E-INSTALAR.md). Em resumo:

1. Extraia o ZIP no celular.
2. Crie um repositório no GitHub e envie todos os arquivos para a raiz.
3. Em *Settings › Pages*, publique a branch `main`, pasta `/ (root)`.
4. Abra o endereço `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/` no Chrome e escolha
   *Instalar app*.

O app precisa de HTTPS (o GitHub Pages já oferece). Abrir o `index.html` direto do
armazenamento do celular **não funciona**: o navegador bloqueia os módulos e o microfone.

## Primeiros passos

1. **Início** → *Novo projeto*.
2. **Ajustes › Gravação** → *Calibrar latência* (sem fones, ambiente silencioso). Isso alinha
   o que você grava com o que está tocando. Refaça ao trocar de fone ou de interface.
3. **Pistas** → *Nova faixa*: vazia, para gravar, ou importando um playback.
4. Toque em **R** para armar a faixa, conecte os fones e toque no botão vermelho.
5. **Mesa**: volumes, panorama, mute, solo. Toque no nome do canal para equalizar e aplicar
   efeitos.
6. **Editor**: selecione trechos para cortar, copiar, aplicar fades ou processar.
7. **Exportar** (em Pistas ou Início): MP3 ou WAV para distribuir; `.studio` para guardar o
   projeto completo.

## Módulos

| Tela | O que faz |
|---|---|
| Início | Projeto em andamento, atalhos, exportação e versões |
| Gravador multipista | Faixas sem limite fixo, overdub, punch in/out, contagem, metrônomo, camadas |
| Mesa digital | Faders, medidores de pico/RMS, clipping, mute, solo, pan, envios, master, snapshots |
| Editor | Forma de onda, zoom, dividir, copiar, colar, mesclar, mover, aparar, fades, normalizar, desfazer |
| IA Sonoplasta | Desativada, Assistente (sugere) e Expert (prévia ou aplicação direta), sempre reversível |
| Voice Studio | Texto para voz com Gemini, Google Cloud, Azure, ElevenLabs ou servidor próprio |
| Beat Studio | 16 pads, 4 padrões, sequenciador, quantização, swing, envio ao multipista |
| Instrumentos | Teclado com 11 timbres e bateria virtual, com gravação da performance |
| Biblioteca | Categorias, favoritos, busca, importação |
| Player | Fila, avançar, voltar, repetição, volume |
| Meus projetos | Abrir, duplicar, renomear, importar, apagar, versões |
| Configurações | Áudio, dispositivos, latência, armazenamento, exportação, IA, vozes, chaves, permissões |

**Processadores:** EQ gráfico de 10 bandas, EQ paramétrico com passa-alta e passa-baixa, filtro,
compressor, limiter, noise gate, de-esser, redução de ruído, saturação, distorção, reverb,
delay, echo, chorus, flanger, phaser, modulador em anel e alteração de altura. As cadeias podem
ser reordenadas, comparadas (A/B), salvas como preset e congeladas (*freeze*).

## O que depende de terceiros

Tudo o que é essencial funciona sem internet. Só precisam de conta e conexão:

- locução por texto (Voice Studio);
- sugestões do Gemini na IA Sonoplasta (as regras locais funcionam sem ele).

Veja [SERVICOS-EXTERNOS.md](SERVICOS-EXTERNOS.md), inclusive os cuidados com chaves de API.

## Documentação

- [PUBLICAR-E-INSTALAR.md](PUBLICAR-E-INSTALAR.md) — GitHub Pages, instalação, atualização e Android nativo
- [SERVICOS-EXTERNOS.md](SERVICOS-EXTERNOS.md) — chaves, proxy, comparação de provedores de voz
- [DOCUMENTACAO-TECNICA.md](DOCUMENTACAO-TECNICA.md) — arquitetura, decisões, formato `.studio`, dependências
- [TESTES.md](TESTES.md) — como testar e o que foi verificado
- [LIMITACOES.md](LIMITACOES.md) — o que o app não faz
- [REGISTRO-DO-DESENVOLVIMENTO.md](REGISTRO-DO-DESENVOLVIMENTO.md) — etapas, problemas encontrados e próximas ações

## Licenças de terceiros

- Fontes Fira Sans e Anton: SIL Open Font License 1.1 ([LICENCA-FONTES.txt](LICENCA-FONTES.txt)).
- `mp3-tables.js`: tabelas numéricas definidas pela norma ISO/IEC 11172-3, extraídas da
  biblioteca livre *shine* (LGPL-2). Se for distribuir o app comercialmente, avalie esse ponto.
- Timbres e sons de bateria são sintetizados pelo próprio código; não há samples de terceiros.
