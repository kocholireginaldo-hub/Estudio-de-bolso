# Registro do desenvolvimento

Versão 1.0.0 — 26 e 27/11/2026.

## Etapas

| Etapa | Situação |
|---|---|
| Análise de requisitos e arquitetura | concluída |
| Fundação: dados, armazenamento, DSP, formatos | concluída |
| Motor, efeitos, gravação e sincronia | concluída (falta aparelho real) |
| Multipista, mesa, canal, editor | concluída |
| Projetos, `.studio`, importação, exportação | concluída |
| Voz, batidas, instrumentos, biblioteca, player, ajustes | concluída |
| IA Sonoplasta | concluída (Gemini apenas simulado) |
| PWA e modo offline | concluída (instalação no Android não verificada) |
| Testes automatizados e documentação | concluída |
| Pacote ZIP | concluído |
| Validação em Android real e com serviços reais | **pendente** |
| APK com Capacitor | **pendente** (configuração e instruções apenas) |

## Arquivos

A relação e a função de cada um estão em [DOCUMENTACAO-TECNICA.md](DOCUMENTACAO-TECNICA.md).

## Testes executados

20 sem navegador e 32 no Chromium, todos aprovados na versão entregue. Detalhes em
[TESTES.md](TESTES.md).

## Problemas encontrados e corrigidos

| Problema | Correção |
|---|---|
| MP3 com ruído e deslocado no tempo | Escala de entrada e atraso do codificador corrigidos |
| Controles segmentados e deslizantes desalinhados | Estilos com classes próprias |
| Botões do transporte cortados em tela de 360 px | Regra de largura mínima corrigida |
| Modo Expert: rótulo não mudava ao ativar aplicação direta | Tela é redesenhada |
| Áudio recém-usado podia aparecer como “sem uso” e ser apagado | Projeto é salvo antes da contagem |
| Desfazer podia apontar para áudio já apagado | Histórico é reiniciado nesse caso |
| Desfazer revertia roteiro de voz, repetição, punch e andamento | Ajustes fora do histórico são preservados |
| Parar durante a preparação não cancelava a gravação | Cancelamento verificado a cada etapa |
| Arquivos parciais podiam sobrar se a gravação falhasse ao iniciar | Descarte cobre toda a preparação |
| Regravação 27 ms atrasada com limiter e redução de ruído ativos | Latência dos efeitos entra no alinhamento e no metrônomo |
| Celular deitado: mesa e teclado cortados | Navegação lateral e layout compacto |
| IA local não avisava de graves, agressividade, compressão e conflitos | Detecções acrescentadas |

Alguns testes também falharam por erro do próprio teste (contagem de efeitos, posições
esperadas no editor, esperas assíncronas); foram ajustados.

## Decisões

Resumidas na tabela de [DOCUMENTACAO-TECNICA.md](DOCUMENTACAO-TECNICA.md#decisões). As
principais: sem dependências e sem compilação; instrumentos sintetizados; processamento em Web
Audio e AudioWorklet; originais nunca reescritos; IA só propõe parâmetros validados.

## Próximas ações sugeridas

1. Rodar o roteiro de celular de [TESTES.md](TESTES.md) e registrar modelo do aparelho,
   latência medida e problemas.
2. Testar Gemini e um provedor de voz com chaves próprias.
3. Leitura de áudio por blocos (*streaming*) para projetos longos.
4. Compensar o atraso do efeito de altura.
5. APK: plugins de arquivo e compartilhamento; depois, áudio nativo de baixa latência.
6. Bibliotecas de samples com licença clara para piano, cordas, sanfona e bateria.
7. Tomadas múltiplas por faixa e automação de volume desenhada.
