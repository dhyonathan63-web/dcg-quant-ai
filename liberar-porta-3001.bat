@echo off
powershell -NoProfile -Command "New-NetFirewallRule -DisplayName 'DCG Quant AI Bridge 3001' -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow"
echo.
echo Porta 3001 liberada com sucesso! Pode fechar esta janela e abrir o app no celular.
pause
