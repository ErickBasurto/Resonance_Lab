@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ========================================================
echo   Resonance Lab - Laboratorio Acustico en Tiempo Real
echo ========================================================
echo.

if not exist "backend\target\release\backend.exe" (
    echo [1/2] No se encontro backend.exe. Compilando motor DSP en Rust ^(release^)...
    cargo build --release --manifest-path backend\Cargo.toml
    if errorlevel 1 (
        echo.
        echo [ERROR] Fallo la compilacion del motor DSP ^(backend^).
        echo Verifica que Rust / Cargo este instalado en el PATH y vuelve a intentarlo.
        pause
        exit /b 1
    )
    echo.
)

if not exist "frontend\dist\index.html" (
    echo [2/2] No se encontro la compilacion del frontend. Construyendo interfaz...
    if not exist "frontend\node_modules" (
        echo Instalando dependencias de Node.js...
        call npm --prefix frontend install
        if errorlevel 1 (
            echo.
            echo [ERROR] Fallo la instalacion de dependencias de Node.js.
            pause
            exit /b 1
        )
    )
    call npm --prefix frontend run build
    if errorlevel 1 (
        echo.
        echo [ERROR] Fallo la compilacion del frontend.
        echo Verifica que Node.js y npm esten instalados en el PATH y vuelve a intentarlo.
        pause
        exit /b 1
    )
    echo.
)

echo Limpiando instancias previas del motor DSP...
taskkill /F /IM backend.exe >nul 2>&1

echo Iniciando motor DSP en segundo plano ^(ws://127.0.0.1:9001^)...
start "Resonance Lab DSP Engine" /min "%~dp0backend\target\release\backend.exe"

echo Esperando inicializacion del motor...
timeout /t 2 /nobreak >nul

echo Abriendo Resonance Lab en el navegador ^(http://127.0.0.1:4173^)...
start "" "http://127.0.0.1:4173"

echo.
echo Servidor frontend activo en http://127.0.0.1:4173
echo Presiona Ctrl+C en esta ventana para detener el laboratorio.
echo.

call npm --prefix frontend run preview -- --host 127.0.0.1 --port 4173

echo.
echo Deteniendo motor DSP ^(backend.exe^)...
taskkill /F /IM backend.exe >nul 2>&1
echo Resonance Lab finalizado.
endlocal
