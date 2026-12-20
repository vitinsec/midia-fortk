# TokRank

Consulte vídeos públicos de um perfil do TikTok e ordene os resultados por curtidas. Digite o link do perfil ou o @usuário.

- **Top 10** mostra os dez primeiros do ranking entre os vídeos já carregados. Conforme você carrega mais, vídeos podem entrar no top 10.
- Em **Quantidade**, escolha quantos vídeos quer consultar. **Carregar mais vídeos** aumenta a busca em lotes de 10, até 100, conforme o perfil disponibilizar. **Todos carregados** mostra a lista completa da consulta.
- **Baixar MP4** baixa um vídeo. O **ZIP** aceita até 20 selecionados e até 300 MB. Se parte do lote falhar, o ZIP inclui os arquivos concluídos e um `falhas.txt`.
- Os resultados dependem dos dados públicos que o TikTok entrega ao servidor. Quando o TikTok limita a consulta, o TokRank informa o problema e mantém o que já carregou. **Importar vídeos por link** consulta as curtidas dos links colados. Você também pode informar as contagens manualmente.

## Quando o TikTok limitar o carregamento

1. No TokRank, abra **Importar vídeos por link**. Para copiar vários de uma vez, arraste **Copiar vídeos do TikTok** para a barra de favoritos do navegador.
2. Abra o perfil no TikTok, role para que a página carregue os vídeos e clique no favorito.
3. Cole os links no TokRank e clique em **Importar para o ranking**. O app consulta as curtidas sem exigir que você digite as contagens.

Também dá para copiar e colar links individuais, um por linha.

## GitHub e Render

1. Extraia o ZIP. Crie um repositório vazio no GitHub e envie **o conteúdo da pasta do projeto**. O `render.yaml`, o `Dockerfile` e o `package.json` devem ficar na raiz do repositório. Se usar a opção de upload do GitHub, inclua também `.gitignore` e `.dockerignore`.
2. No painel do [Render](https://dashboard.render.com/), escolha **New → Blueprint** e conecte o repositório. Confira o serviço `tokrank` antes de aplicar.
3. Aguarde a compilação e abra o endereço `onrender.com` fornecido pelo Render. O teste de saúde usa `/healthz`.

O Blueprint pede o plano gratuito. O Docker instala Node.js, Chromium, yt-dlp, FFmpeg e zip durante o build. O servidor inicia com `npm start` e usa a porta definida pelo Render. A primeira visita pode demorar se o serviço estiver inativo.

Você também pode criar um serviço manualmente com **New → Web Service**, escolher o repositório e selecionar **Docker** como runtime. Use `/healthz` como Health Check Path e deixe o comando de inicialização do Dockerfile.

## Executar no computador

**Windows.** Instale Node.js 22 ou mais recente e dê duplo clique em `Iniciar.cmd`. Ele prepara o Chromium e abre o navegador. Para habilitar os downloads, execute `Instalar-Baixador.cmd` uma vez e reabra o app.

**Linux ou macOS.** Na pasta do projeto, rode:

```sh
npm ci
npm exec -- playwright-core install --only-shell chromium
npm start
```

No Linux, caso faltem bibliotecas do Chromium, use `npm exec -- playwright-core install --with-deps --only-shell chromium`. Para usar um Chromium já instalado, indique seu executável em `CHROMIUM_PATH`. Os downloads precisam de `yt-dlp`, `ffmpeg` e `zip` no PATH.

Por padrão o app abre em http://127.0.0.1:4765. Cada vídeo baixado pode ter até 150 MB e deve ter menos de 10 minutos. O app usa armazenamento temporário e remove os arquivos depois do download.

Referências de implantação [Web Services no Render](https://render.com/docs/web-services) e [Docker no Render](https://render.com/docs/docker).
