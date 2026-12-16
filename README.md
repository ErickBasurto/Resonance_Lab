# 🎵 Resonance Lab

> **Tu laboratorio interactivo de física acústica en tiempo real para Windows.**  
> Observa cómo la música que escuchas cobra vida frente a tus ojos: miles de partículas se organizan en geometrías tridimensionales sobre una placa vibrante mientras analizas el espectro sonoro, la fase estéreo y comparas canciones con precisión de instrumento científico.

---

## 🌟 Bloque 1 — Guía Amigable y Uso Rápido

### ✨ ¿Qué puedes ver en pantalla mientras escuchas música?

Al abrir **Resonance Lab** y reproducir cualquier sonido en tu computadora (Spotify, YouTube, un videojuego o tu reproductor favorito), el laboratorio convierte las ondas sonoras en cuatro experiencias visuales sincronizadas a ~60 cuadros por segundo:

* 🌀 **Placa de Chladni en 3D:** 40,000 partículas luminosas sobre una placa metálica vibran y se acomodan en líneas geométricas exactas según las notas y frecuencias dominantes de la canción.
* 📡 **Osciloscopio de Espacio Fase (X-Y):** Una curva luminosa tipo *Lissajous* muestra en tiempo real qué tan abierta, centrada o estéreo es la mezcla de la música que suena.
* 📊 **Espectro y Cascada 3D:** Un analizador de `20 Hz` a `20 kHz` con lectura de la frecuencia pico, la nota musical aproximada (por ejemplo `A4`) y una cascada tridimensional que avanza en el tiempo.
* ⚖️ **Comparador Acústico A/B:** Una herramienta para grabar dos fragmentos de 10 segundos y comparar objetivamente cuál tiene más graves, medios, agudos, rango dinámico o densidad armónica.

---

### 🚀 Cómo usar el laboratorio (paso a paso)

#### 1️⃣ Inicia con un doble clic
1. Ve a la carpeta raíz del proyecto y haz doble clic en **`iniciar_laboratorio.bat`**.
2. La primera vez, el script verificará que todo esté compilado (y compilará lo que falte automáticamente).
3. En un par de segundos arrancará el motor de audio en segundo plano y se abrirá tu navegador en `http://127.0.0.1:4173`.
4. Cuando termines, simplemente cierra la ventana de la consola del lanzador y el proceso `backend.exe` se detendrá automáticamente.

#### 2️⃣ Pon tu música en Windows (¡cambia entre bocinas y audífonos sin reiniciar!)
* **No necesitas configurar cables virtuales ni micrófonos:** en modo **Auto** (activo por defecto), el laboratorio escucha directamente el audio interno de Windows mediante WASAPI loopback.
* **Soporte automático para cambio de dispositivo:** ¿Estabas escuchando en las bocinas o el monitor y conectaste tus audífonos Bluetooth/USB (o cambiaste la salida predeterminada en Windows)? El motor detecta el cambio de dispositivo o formato en menos de un segundo (y también reinicia el flujo si se interrumpe) sin tener que cerrar `backend.exe`.

#### 3️⃣ ¿Qué pasa cuando hay silencio? (Modo Sintético Automático)
* Si pausas la música o aún no reproduces nada, después de ~2 segundos de silencio verás que el indicador superior cambia automáticamente a **Generador Sintético**.
* El laboratorio genera barridos armónicos, acordes o texturas sinfónicas calibradas para que puedas probar y admirar la física de las partículas incluso en completo silencio.
* En cuanto vuelvas a darle *Play* a tu música en Windows, volverá de inmediato a **WASAPI Loopback** (también puedes fijar manualmente `Auto`, `WASAPI` o `Sintético` y elegir el patrón sintético desde la barra superior).

#### 4️⃣ Explora e interactúa con la placa 3D
* 🖱️ **Cámara orbital:** Arrastra con el clic izquierdo para rotar la placa en 3D, usa la rueda del ratón para hacer zoom o presiona el botón **Cenital / Vista 3D** para ver las figuras completamente desde arriba.
* ⬛⚪ **Geometría de placa:** Alterna entre **Cuadrada** (figuras nodales cartesianas simétricas) y **Circular** (anillos y radios tipo membrana).
* 🎛️ **Presets físicos:**
  * **Piano / Cámara:** Alta definición modal; líneas nodales finas y nítidas, ideales para instrumentos acústicos o tonos puros.
  * **Sinfónico / Metal:** Alta densidad armónica; superposición agresiva de múltiples modos y mayor agitación de partículas para mezclas densas.
* 🎨 **Personalización:** Cambia entre las paletas **Térmica**, **Espectral**, **Fósforo** o **Cobalto**, ajusta el **Amortiguamiento** y la **Sensibilidad Modal**, o pulsa **Dispersar** para esparcir la arena y ver cómo vuelve a formarse la figura.

#### 5️⃣ Compara dos canciones o mezclas con el Comparador Acústico A/B
1. En el panel derecho (**Comparador Acústico A/B**), escribe un nombre opcional para la **Pista A** y presiona **Grabar A (10 s)** mientras suena tu primera referencia.
2. Repite el proceso con otra canción o versión en **Grabar B (10 s)**.
3. Observa en la tarjeta comparativa la diferencia (`Δ`) en porcentaje de **Graves / Medios / Agudos**, **Rango Dinámico (dB)**, **Densidad Armónica**, **Centroide Espectral** y **Correlación de Fase**.
4. Si quieres guardar tus resultados, haz clic en **Exportar Markdown** (`.md`) o **Exportar JSON** (`.json`) para descargar el reporte técnico.

---

## 🔬 Bloque 2 — Documentación Técnica y Física

**Resonance Lab** es un laboratorio de acústica computacional y visualización científica en tiempo real para **Windows**. Captura el audio del sistema (o utiliza un sintetizador acústico integrado) para analizar su contenido espectral y espacial en milisegundos, transformando el sonido en fenómenos físicos interactivos en 3D: figuras nodales de Chladni, espacio fase estéreo X-Y, cascada espectral tridimensional y análisis comparativo A/B.

### La Física detrás del Laboratorio

#### 1. Figuras de Chladni y Ondas Estacionarias
Cuando una placa elástica vibra a determinadas frecuencias propias de resonancia, se forman **ondas estacionarias** bidimensionales. Las partículas finas (como arena o sal) migran desde los antinodos de máxima vibración hacia las **líneas nodales**, donde la amplitud neta es nula ($u(x, y) = 0$).

* **Placa Cuadrada:** Los patrones nodales siguen la superposición de modos ortogonales $(n, m)$ gobernados por la ecuación:

  $$\cos(n\pi x)\cos(m\pi y) - \cos(m\pi x)\cos(n\pi y) = 0$$

  Al variar la frecuencia dominante y las relaciones entre los índices modales $n$ y $m$ (manteniendo siempre $n \neq m$ para evitar soluciones idénticamente nulas), emergen geometrías simétricas cada vez más complejas.
* **Placa Circular:** Se utilizan **modos de Bessel** (funciones de Bessel de primera especie $J_n(k_{nm} r) \cos(n\theta)$), que describen las vibraciones radiales y azimutales propias de membranas y discos circulares.

#### 2. Análisis Espectral (FFT) y Descriptores Acústicos
El motor de procesamiento digital de señales (DSP) analiza el flujo de audio continuo mediante:
* **Transformada Rápida de Fourier (FFT) de 4096 muestras** combinada con una **ventana de Hann** para minimizar el derrame espectral (*spectral leakage*).
* **Bandas logarítmicas (20 Hz – 20 kHz):** Distribución perceptual de energía en graves, medios y agudos alineada con la respuesta del oído humano.
* **Centroide Espectral:** Representa el «centro de masa» del espectro en hercios, indicando si el timbre es cálido/grave o brillante/agudo.
* **Detección de Nota Fundamental:** Identifica la frecuencia fundamental dominante, su nota musical más cercana y la desviación en *cents*.

#### 3. Espacio Fase X-Y, Cascada 3D y Comparador Acústico A/B
* **Osciloscopio de Espacio Fase X-Y:** Grafica el canal izquierdo frente al canal derecho para visualizar **curvas de Lissajous**, amplitud estéreo y **correlación de fase** ($[-1, +1]$) entre ambos canales.
* **Cascada Espectral 3D:** Evolución temporal de la energía frecuencial en profundidad, permitiendo observar transitorios, armónicos sostenidos y decaimientos.
* **Comparador Acústico A/B:** Permite grabar dos muestras de **10 segundos** (Pista A y Pista B) para contrastar balances tonales, rango dinámico, densidad armónica, centroide promedio y picos dominantes, con exportación directa en **Markdown** o **JSON**.

---

### Arquitectura del Sistema

Resonance Lab separa el cálculo DSP de baja latencia del renderizado gráfico acelerado por GPU:

* **Motor DSP en Rust (`backend/`):**
  * Captura de audio del sistema en Windows mediante **`cpal` (WASAPI loopback)** sin requerir cables virtuales, con un **hilo supervisor dedicado (`resonance-wasapi`)** que detecta automáticamente cambios en el dispositivo de salida predeterminado de Windows, variaciones de formato o flujos detenidos y reinicia el stream en caliente sin cerrar `backend.exe`.
  * **Buffer circular estéreo sin bloqueos (*wait-free*)** para desacoplar el callback de audio del hilo DSP a ~60 FPS.
  * **Generador sintético automático** (con modos como barrido armónico, acordes y síntesis sinfónica) que actúa como respaldo inmediato ante silencio o falta de dispositivo, o como fuente calibrada de pruebas.
  * Análisis espectral en tiempo real con **`rustfft`**.
  * Servidor **WebSocket** en `ws://127.0.0.1:9001` que transmite tramas acústicas (`AudioFrame` via `tokio::sync::watch`) y recibe comandos de control desde la interfaz.
* **Visualización Científica (`frontend/`):**
  * Aplicación en **React + TypeScript**.
  * Simulación y renderizado en **Three.js** con **shaders GLSL** personalizados para partículas de Chladni, superficies nodales y cascada espectral en tiempo real.

---

### Requisitos e Inicio Rápido / Compilación Manual

#### Requisitos previos
* **Sistema operativo:** Windows 10 o Windows 11.
* **Rust y Cargo:** Necesarios para compilar el motor DSP (`rustup` / `cargo`).
* **Node.js (y npm):** Necesario para compilar y servir la interfaz web.

#### Inicio con un solo clic (recomendado)
1. Haz doble clic en **`iniciar_laboratorio.bat`** en la raíz del proyecto.
2. Si es la primera ejecución (o aún no existen los artefactos compilados), el script compilará automáticamente el motor en Rust (`release`) y la interfaz web.
3. El lanzador iniciará el motor DSP en segundo plano, abrirá tu navegador predeterminado en `http://127.0.0.1:4173` y levantará el servidor de vista previa.
4. Al cerrar o detener la ventana del lanzador, se detendrá `backend.exe` para no dejar procesos huérfanos.

#### Compilación y ejecución manual

Si prefieres ejecutar o depurar cada parte por separado desde la raíz del repositorio:

1. **Compilar e iniciar el motor DSP (Rust):**
   ```powershell
   cargo build --release --manifest-path backend\Cargo.toml
   .\backend\target\release\backend.exe
   ```

2. **Compilar la interfaz para producción:**
   ```powershell
   cd frontend
   npm install
   npm run build
   ```

3. **Modo desarrollo (con recarga en caliente):**
   ```powershell
   cd frontend
   npm run dev
   ```

---

## Créditos

* **Autor:** Erick Basurto Valdivieso
* **Desarrollo y asistencia de ingeniería:** Proyecto creado por **Erick Basurto Valdivieso** con **Google Antigravity (v2.10.0) powered by Gemini 4 Neon**.
