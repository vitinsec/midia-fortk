@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js 22 ou mais recente em https://nodejs.org/.
  pause
  exit /b 1
)
if not exist "node_modules\playwright-core\cli.js" (
  call npm ci
  if errorlevel 1 echo Falha ao instalar as dependencias. Confira sua conexao e tente novamente.
)
if exist "node_modules\playwright-core\cli.js" (
  node node_modules\playwright-core\cli.js install --only-shell chromium
  if errorlevel 1 echo O Chromium nao foi instalado. A consulta inicial continua disponivel.
)
echo Abra http://127.0.0.1:4765 no navegador.
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:4765"
node servidor.mjs
pause
