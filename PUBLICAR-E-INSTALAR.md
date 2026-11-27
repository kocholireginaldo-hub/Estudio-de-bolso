# Publicar e instalar

Os nomes dos botões do GitHub e do Android podem mudar um pouco entre versões.

## 1. Extrair o ZIP no celular

1. Baixe o ZIP.
2. Abra o app **Files do Google** (ou o gerenciador de arquivos do aparelho).
3. Toque no ZIP e escolha **Extrair**.

Todos os arquivos ficam em uma única pasta, sem subpastas.

## 2. Enviar ao GitHub pelo navegador

1. Em <https://github.com>, entre na sua conta.
2. Crie um repositório (**+ › New repository**). Para usar o GitHub Pages em conta gratuita, o
   repositório precisa ser **público**.
3. No repositório vazio, toque em **uploading an existing file** (ou **Add file › Upload
   files**). Se a opção não aparecer, ative *Site para computador* no menu do Chrome.
4. Toque em **choose your files**, abra a pasta extraída e selecione **todos** os arquivos
   (toque e segure no primeiro, depois *Selecionar tudo*).
5. Toque em **Commit changes**.

Confira se `index.html` aparece na raiz do repositório, e não dentro de uma pasta.

> O arquivo `proxy-cloudflare-worker.js` é um exemplo para o seu servidor. Publicá-lo não expõe
> nenhum segredo (as chaves ficam em variáveis do servidor), e o app não o utiliza.
> **Nunca** coloque chaves de API em arquivos do repositório.

## 3. Ativar o GitHub Pages

1. **Settings › Pages**.
2. Em *Build and deployment*, **Source: Deploy from a branch**.
3. **Branch: main**, pasta **/ (root)** → **Save**.
4. Aguarde alguns minutos. O endereço aparece na mesma página, no formato
   `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

## 4. Instalar no Android

1. Abra o endereço no **Chrome**.
2. Menu **⋮ › Instalar app** (ou **Adicionar à tela inicial**).
3. Na primeira gravação, permita o uso do **microfone**.
4. Em **Configurações › Armazenamento**, toque em **Pedir proteção** para o navegador não apagar
   os dados quando faltar espaço.

Depois da primeira abertura completa, o app funciona sem internet.

### Se algo não funcionar

| Sintoma | O que verificar |
|---|---|
| Tela vazia | Os arquivos estão na raiz? O endereço começa com `https://`? Atualize o Chrome. |
| Erro 404 | O Pages ainda está publicando, ou o nome do repositório no endereço está diferente. |
| Microfone bloqueado | Cadeado do endereço › Permissões › Microfone; ou Android › Apps › Chrome › Permissões. |
| Gravação fora de tempo | Refaça a calibração em Configurações. Fones Bluetooth têm atraso alto: prefira fio. |
| Sem som ao gravar | Em Configurações, teste a entrada e escolha o dispositivo correto. |

## 5. Atualizar o app

1. Envie os arquivos novos ao repositório (substituindo os antigos).
2. **Obrigatório:** em `sw.js`, mude `VERSION` (por exemplo, `estudio-1.0.1`). Sem isso, os
   aparelhos continuam com a versão guardada. Se criar um arquivo novo, inclua-o na lista
   `FILES` do mesmo `sw.js`.
3. No celular, feche todas as janelas do app e abra de novo (às vezes duas vezes).

Os projetos não são apagados na atualização. Eles pertencem ao endereço do site: se mudar de
endereço, exporte antes cada projeto em `.studio` e importe no novo.

**Apagar os dados do Chrome ou do site apaga os projetos.** Mantenha cópias `.studio` fora do
aparelho.

## 6. Android nativo com Capacitor (opcional, não testado)

O app foi preparado para ser embrulhado com o Capacitor, mas **nenhum APK foi gerado nem
testado**. É preciso um computador com Node.js e Android Studio, nas versões pedidas pela
documentação do Capacitor.

```bash
npm init -y
npm install @capacitor/core @capacitor/android
npm install -D @capacitor/cli

mkdir -p www
cp *.html *.css *.js *.json *.woff *.png LICENCA-FONTES.txt www/
rm www/proxy-cloudflare-worker.js www/package*.json www/capacitor.config.json

# edite appId em capacitor.config.json antes do próximo passo
npx cap add android
npx cap sync
npx cap open android
```

Em `android/app/src/main/AndroidManifest.xml`, confirme as permissões:

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
```

Pontos que ainda exigem trabalho em código nativo:

- **Exportar arquivos:** o download usado no navegador normalmente não salva nada dentro de um
  WebView. É preciso integrar os plugins de arquivos e compartilhamento do Capacitor em
  `download()` e `share()` (`project-io.js`). Sem isso, não use o APK para exportar.
- **Gravação em segundo plano** (tela apagada): exige um serviço em primeiro plano.
- **Baixa latência e várias entradas USB:** exigem um plugin de áudio nativo (Oboe/AAudio).
- Os dados do APK são separados dos dados do site: migre os projetos por `.studio`.

Para a loja de aplicativos, revise também ícones, política de privacidade e assinatura.
