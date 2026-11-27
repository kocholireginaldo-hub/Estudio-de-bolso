# Testes

## Como executar

Em um computador com Node.js 22, Python 3 (`playwright` com Chromium) e `ffmpeg`, na pasta do
projeto:

```bash
node test-dsp.mjs        # processamento, formatos, regras da IA e proxy (sem navegador)
python3 test-e2e.py      # o app no Chromium (alguns minutos)
python3 test-e2e.py ia   # apenas os grupos cujo nome contém "ia"
```

`SHOTS=pasta python3 test-e2e.py` grava capturas de tela. Nenhum teste usa chaves, rede
externa ou serviço pago.

Para abrir o app localmente: `python3 -m http.server 8080` e <http://localhost:8080>.

## Condições dos testes

- Chromium sem janela, em computador Linux com 2 núcleos.
- Telas de 360×700, 412×880, 800×380 e 1280×800; toque simulado.
- Microfone: sinal sintético. Na sincronia, a própria saída do app é ligada à entrada
  (*loopback* por software).
- Gemini e provedores de voz: **respostas simuladas**.

## Resultado em 27/11/2026

### Sem navegador (`test-dsp.mjs`): 20 de 20

WAV 16/24/32 · loudness ITU-R BS.1770 · pico real · analisador · picos da forma de onda ·
redução de ruído · mudança de altura · localização de atraso · ducking · MP3 decodificado pelo
`ffmpeg` · ZIP com detecção de corrupção · validador de ações da IA · aplicação · regras
locais · detecção de problemas de mixagem · proxy do Gemini · saneamento de parâmetros · SSML
e montagem de locução · sequenciador.

### No navegador (`test-e2e.py`): 32 de 32

| Área | O que foi verificado |
|---|---|
| Telas | As 12 abrem sem erro no console e sem rolagem lateral nos 4 tamanhos |
| Faixas | Criar, renomear, duplicar, reordenar, remover, desfazer, refazer; 42 faixas |
| Importação | MP3, WAV, OGG e FLAC; arquivo inválido avisado; original idêntico guardado |
| Gravação | Pelo botão; recusa de entrada repetida; cancelamento na preparação |
| Sincronia | Overdub após calibração com erro abaixo de 5 ms, com e sem efeitos que atrasam o sinal |
| Punch | Só o trecho é regravado; original mantido |
| Recuperação | Página fechada durante a gravação e recuperada ao reabrir |
| Reprodução | Cursor, medidores, pausa, repetição de trecho |
| Efeitos | Os 18 alteram o sinal, sem valores inválidos; teto do limiter respeitado |
| Mesa | Fader, pan, mute, solo, ganho, master, passa-baixa, envio; arraste, snapshots, presets |
| Editor | Dividir, copiar, colar, apagar, aparar, fades, volume, normalizar, mesclar, desfazer |
| Processamento | Redução de ruído, efeitos de voz, congelar, ducking; seleção e arraste por toque |
| Projetos | Salvar, reabrir, versões; desfazer preserva ajustes fora do histórico |
| Exportação | WAV 16/24/32 e MP3 192/320 em 44,1/48 kHz; normalização; stems; download |
| `.studio` | Exportar, apagar tudo, importar com mesma mixagem; adulterado recusado; sem chaves |
| IA | Assistente não altera sem aprovação; reversão; 8 perfis; expert com prévia e direto |
| Gemini simulado | Validação, limites, chave só no cabeçalho, falhas caem nas regras locais, uso |
| Vozes simuladas | Quatro provedores, pausas, inserção no multipista, efeitos, vinheta |
| Chaves | Não ficam em texto aberto; cofre abre só com a senha |
| Beats, instrumentos | Passos, toques, envio; todos os timbres e peças; performance em faixa |
| Biblioteca, player | Busca, favoritos, proteção de áudio em uso, fila e repetição |
| Configurações | Persistência, taxa de amostragem, integridade, limpeza de áudios sem uso |
| Projeto grande | 24 faixas de 1 minuto com efeitos: toca, salva e exporta |
| Offline | Todos os arquivos em cache; abre, grava, exporta e usa a IA local sem rede |

### O provedor “Meu servidor (HTTP)” não tem teste automatizado.

## Roteiro no celular (a fazer por você)

Marque cada item no aparelho real.

1. [ ] Instalar pelo Chrome e abrir em modo avião.
2. [ ] Conceder o microfone; gravar e ouvir uma voz.
3. [ ] Calibrar a latência com o alto-falante.
4. [ ] Importar um playback MP3 e gravar voz por cima com fone com fio; conferir o tempo.
5. [ ] Gravar 10 minutos seguidos.
6. [ ] Bloquear a tela durante uma gravação de teste e anotar o que acontece.
7. [ ] Fechar o app durante uma gravação e recuperar.
8. [ ] Conectar a interface USB e ver quantas entradas aparecem.
9. [ ] Exportar MP3 e WAV, localizar em *Downloads* e abrir em outro app; testar
       *Compartilhar*.
10. [ ] Exportar `.studio`, apagar o projeto e importar.
11. [ ] Tocar pads e teclado com vários dedos; avaliar o atraso.
12. [ ] Montar um projeto do tamanho que você costuma usar e observar travamentos.
13. [ ] Com chave própria: testar conexão do Gemini, uma análise e uma locução curta.

## Regressão

Depois de qualquer alteração: execute os dois conjuntos, mude `VERSION` em `sw.js` e repita no
celular os itens 4, 9 e 10.
