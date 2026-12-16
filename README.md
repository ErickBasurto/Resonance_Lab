# Resonance Lab

**Resonance Lab** es un laboratorio de acústica computacional y visualización científica en tiempo real para **Windows**. Captura el audio del sistema (o utiliza un sintetizador acústico integrado) para analizar su contenido espectral y espacial en milisegundos, transformando el sonido en fenómenos físicos interactivos en 3D: figuras nodales de Chladni, espacio fase estéreo X-Y, cascada espectral tridimensional y análisis comparativo A/B.

---

## La Física detrás del Laboratorio

### 1. Figuras de Chladni y Ondas Estacionarias
Cuando una placa elástica vibra a determinadas frecuencias propias de resonancia, se forman **ondas estacionarias** bidimensionales. Las partículas finas (como arena o sal) migran desde los antinodos de máxima vibración hacia las **líneas nodales**, donde la amplitud neta es nula ($u(x, y) = 0$).

* **Placa Cuadrada:** Los patrones nodales siguen la superposición de modos ortogonales $(n, m)$ gobernados por la ecuación:

  $$\cos(n\pi x)\cos(m\pi y) - \cos(m\pi x)\cos(n\pi y) = 0$$

  Al variar la frecuencia dominante y las relaciones entre los índices modales $n$ y $m$, emergen geometrías simétricas cada vez más complejas.
* **Placa Circular:** Se utilizan **modos de Bessel** (funciones de Bessel de primera especie $J_n(k_{nm} r) \cos(n\theta)$), que describen las vibraciones radiales y azimutales propias de membranas y discos circulares.

### 2. Análisis Espectral (FFT) y Descriptores Acústicos
El motor de procesamiento digital de señales (DSP) analiza el flujo de audio continuo mediante:
* **Transformada Rápida de Fourier (FFT) de 4096 muestras** combinada con una **ventana de Hann** para minimizar el derrame espectral (*spectral leakage*).
* **Bandas logarítmicas (20 Hz – 20 kHz):** Distribución perceptual de energía en graves, medios y agudos alineada con la respuesta del oído humano.
* **Centroide Espectral:** Representa el «centro de masa» del espectro en hercios, indicando si el timbre es cálido/grave o brillante/agudo.
* **Detección de Nota Fundamental:** Identifica la frecuencia fundamental dominante, su nota musical más cercana y la desviación en *cents*.

### 3. Espacio Fase X-Y, Cascada 3D y Comparador Acústico A/B
* **Osciloscopio de Espacio Fase X-Y:** Grafica el canal izquierdo frente al canal derecho para visualizar **curvas de Lissajous**, amplitud estéreo y **correlación de fase** ($[-1, +1]$) entre ambos canales.
* **Cascada Espectral 3D:** Evolución temporal de la energía frecuencial en profundidad, permitiendo observar transitorios, armónicos sostenidos y decaimientos.
* **Comparador Acústico A/B:** Permite grabar dos muestras de **10 segundos** (Pista A y Pista B) para contrastar balances tonales, rango dinámico, densidad armónica, centroide promedio y picos dominantes, con exportación directa en **Markdown** o **JSON**.

---

## Arquitectura del Sistema

Resonance Lab separa el cálculo DSP de baja latencia del renderizado gráfico acelerado por GPU:

* **Motor DSP en Rust (`backend/`):**
  * Captura de audio del sistema en Windows mediante **`cpal` (WASAPI loopback)** sin requerir cables virtuales.
  * **Generador sintético automático** (con modos como barrido armónico, acordes y síntesis sinfónica) que actúa como respaldo inmediato o fuente de pruebas calibradas.
  * Análisis espectral en tiempo real con **`rustfft`**.
  * Servidor **WebSocket** en `ws://127.0.0.1:9001` que transmite tramas acústicas (`AudioFrame`) y recibe comandos de control desde la interfaz.
* **Visualización Científica (`frontend/`):**
  * Aplicación en **React + TypeScript**.
  * Simulación y renderizado en **Three.js** con **shaders GLSL** personalizados para partículas de Chladni, superficies nodales y cascada espectral en tiempo real.

---

## Requisitos e Inicio Rápido

### Requisitos previos
* **Sistema operativo:** Windows 10 o Windows 11.
* **Rust y Cargo:** Necesarios para compilar el motor DSP (`rustup` / `cargo`).
* **Node.js (y npm):** Necesario para compilar y servir la interfaz web.

### Inicio con un solo clic (recomendado)
1. Haz doble clic en **`iniciar_laboratorio.bat`** en la raíz del proyecto.
2. Si es la primera ejecución (o aún no existen los artefactos compilados), el script compilará automáticamente el motor en Rust (`release`) y la interfaz web.
3. El lanzador iniciará el motor DSP en segundo plano, abrirá tu navegador predeterminado en `http://127.0.0.1:4173` y levantará el servidor de vista previa.
4. Al cerrar o detener la ventana del lanzador, se detendrá `backend.exe` para no dejar procesos huérfanos.

### Compilación y ejecución manual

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
