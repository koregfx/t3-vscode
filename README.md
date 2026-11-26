# T3 Code para VS Code

Extensión personalizada para conectar **VS Code** (y **WSL Remote**) con tu servidor de **T3 Code** usando exclusivamente el endpoint oficial **MCP Streamable HTTP (`/mcp`)** y **OAuth 2.1 (PKCE)**.

## Qué incluye (v0.3.0)

- **Chat lateral estilo Copilot (`T3 Code` en la barra de actividad)**:
  - **Botones de prompts configurables (para reuniones)**: píldoras de un clic encima del compositor con prompts predefinidos (*Resumen reunión*, *Explicar pantalla*, *Checklist demo*, *Tarea de reunión*) + asistente visual (`⚙`) para crear, editar, eliminar o restaurar tus propios botones.
  - **Tres vistas integradas (`Hilos | Chat | Act`)**:
    - **Hilos**: chats separados automáticamente en **`Working`**, **`Completados`** y **`Settled`**, con filtros rápidos y botón **Settle / Reabrir** en un clic.
    - **Chat**: conversación agrupada por turno con píldora colapsable de pasos ejecutados, renderizado Markdown, bloques de código con **Copiar** e **Insertar** en el editor, y enlaces clicables a archivos y líneas.
    - **Act**: traza completa de razonamiento, comandos y cambios de archivos.
  - **Tarjeta de Archivos modificados al pie de cada turno**: siempre visible en Chat y Actividad, con contadores `+añadidas / -eliminadas`, diff unificado coloreado inline y botones directos **`Diff`** (abre el Diff Editor nativo *side-by-side* de VS Code) y **`Abrir`**.
  - **Modelos con favoritos**: sincroniza favoritos desde T3 Code y permite fijar/quitar estrellas directamente en el selector (`Favoritos` / `Todos los modelos`).
  - **Compositor inferior**: chips de contexto (`+ Selección`), botón **Detener** (`t3_thread_interrupt`) y respuesta a peticiones pendientes (`t3_pending_request`).
- **Acción rápida T3 (`Ctrl+Alt+T` / `Cmd+Alt+T`)**:
  - Menú flotante con 8 acciones sobre tu selección o archivo actual (*Explicar código*, *Buscar bugs y edge cases*, *Refactorizar y limpiar*, *Escribir tests*, *Optimizar rendimiento*, *Documentar y tipar*, *Arreglar diagnósticos* inyectando automáticamente los errores/avisos de VS Code, e *Instrucción personalizada*).
  - Menú contextual (clic derecho → **T3 Code**) y bombilla de acciones de código (`Ctrl+.`).
  - Selector de destino agrupado en **Working / Completados / Settled** (`Chat actual`, `Nuevo hilo` detectando el proyecto del workspace, o cualquier hilo existente).
- **Barra de estado + notificaciones**: muestra hilos en ejecución (`run`), en espera (`wait`) o con fallo (`fail`) y avisa cuando un hilo termina.

## Requisitos

- **VS Code** `>= 1.90.0` (compatible con **WSL Remote**).
- Una instancia de **T3 Code** accesible con su endpoint **MCP** habilitado (local o vía relay de T3 Code).

## Instalación rápida (desde Releases)

1. Descarga el archivo **`t3-vscode-quick-0.3.0.vsix`** desde la página de [Releases](https://github.com/koregfx/t3-vscode/releases/latest).
2. Instálalo en VS Code:
   - **Por terminal**:
     ```bash
     code --install-extension t3-vscode-quick-0.3.0.vsix
     ```
     > **Nota para WSL:** si trabajas sobre WSL Remote, ejecuta ese comando dentro de la terminal de **WSL** para que se instale directamente en tu VS Code Server de WSL.
   - **Desde la interfaz**: abre **Extensions** (`Ctrl+Shift+X`) → menú `...` (arriba a la derecha) → **Install from VSIX…** y selecciona el archivo descargado.
3. Recarga la ventana si VS Code te lo pide (`Developer: Reload Window`).

## Cómo conectarlo a T3 Code (paso a paso)

Cada persona conecta su propia instancia o cuenta de T3 Code:

1. **Obtén tu MCP URL en T3 Code**:
   - Abre la app de **T3 Code** → **Settings → Environments** → **Copy MCP URL**.
   - Tendrá un formato como `https://<tu-entorno>.t3coderelay.com/mcp` (o `http://127.0.0.1:<puerto>/mcp` si usas un servidor local).
2. **Configura la URL en VS Code**:
   - Haz clic en el icono **T3 Code** de la barra de actividad (o pulsa `Ctrl+Shift+P` → **`T3 Code: Configurar conexión MCP`**).
   - Pulsa **Configurar MCP URL** y pega la URL copiada en el paso anterior.
3. **Autentícate**:
   - **Login con navegador (OAuth 2.1 · Recomendado)**: se abrirá tu navegador para autorizar acceso con PKCE y, como respaldo, la URL también se copia al portapapeles (útil en WSL o sesiones remotas). El token se guarda de forma segura en el `SecretStorage` de VS Code.
   - **Bearer token manual**: si tu servidor usa un token estático, elige *Pegar Bearer token manualmente* (o ejecuta **`T3 Code: Configurar Bearer Token`**).
4. **Reutilización automática opcional**:
   - Si ya usas `t3.nvim` (`~/.config/t3-nvim/`), la extensión reutiliza automáticamente esa URL y sesión OAuth (`t3Code.importNeovimAuth`).
   - Si ejecutas T3 Code en la misma máquina (`~/.t3/userdata/settings.json`), importa automáticamente tus modelos favoritos (`t3Code.importT3Favorites`).
5. **Verifica o resuelve problemas comunes**:
   - Ejecuta **`T3 Code: Ver estado de conexión`** desde `Ctrl+Shift+P` para comprobar URL, método de autenticación e hilos detectados.
   - Si ves un error **HTTP 401**, vuelve a ejecutar **`T3 Code: Iniciar sesión (OAuth 2.1)`**.
   - En **WSL**, si el navegador de Windows no se abre automáticamente al autenticar, pega en tu navegador la URL copiada al portapapeles (`Ctrl+V`).
   - Para que la detección automática de proyectos y los diffs inline funcionen, asegúrate de que la carpeta abierta en VS Code coincida con el `workspaceRoot` del proyecto registrado en T3 Code.

## Cómo poner el chat a la derecha (estilo Copilot)

1. Abre la vista **T3 Code** desde el icono de la barra de actividad (izquierda) o pulsando **`Ctrl+Alt+L`**.
2. Arrastra el icono **T3 Code** (o la pestaña **Chat T3 Code**) hacia la **Barra Lateral Secundaria (derecha)** de VS Code.

## Atajos de teclado por defecto

| Atajo | Mac | Acción |
| --- | --- | --- |
| `Ctrl+Alt+T` | `Cmd+Alt+T` | Abrir menú **Acción rápida T3** |
| `Ctrl+Alt+P` | `Cmd+Alt+P` | Lanzar **Botón de prompt** preconfigurado |
| `Ctrl+Alt+L` | `Cmd+Alt+L` | Abrir / enfocar chat lateral |
| `Ctrl+Alt+S` | `Cmd+Alt+S` | Enviar selección a un hilo T3 |
| `Ctrl+Alt+N` | `Cmd+Alt+N` | Nuevo hilo T3 |

## Botones de prompts configurables (para reuniones)

Encima del compositor verás botones rápidos listos para usar en directo durante una reunión (también accesibles con **`Ctrl+Alt+P`**):

- **Por defecto incluye 4 botones**: *Resumen reunión*, *Explicar pantalla*, *Checklist demo* y *Tarea de reunión*.
- **Personalización sin editar JSON**: pulsa el icono de engranaje al final de la fila de botones (o ejecuta **`T3 Code: Configurar botones de prompts`**) para crear, editar, lanzar, borrar o restaurar botones mediante un asistente paso a paso.
- **Variables disponibles** en `prompt` y `title`: `{{input}}` (texto rápido que introduces al pulsar), `{{file}}` (archivo activo), `{{branch}}` (rama actual) y `{{workspace}}` (nombre del workspace).
- **Modos de ejecución (`mode`)**:
  - `new_thread`: crea un hilo nuevo en el proyecto actual y envía el prompt al instante.
  - `current_thread`: lo envía al chat abierto (o crea uno si no hay hilo activo).
  - `composer`: rellena la caja de texto del chat (y adjunta la selección si `includeSelection: true`) para ajustarlo antes de enviar.

Ejemplo en `settings.json`:

```json
"t3Code.promptButtons": [
  {
    "id": "standup",
    "label": "Resumen daily",
    "icon": "list",
    "mode": "new_thread",
    "title": "Daily {{workspace}}",
    "prompt": "Resume en 3 puntos los cambios recientes en {{workspace}} (rama {{branch}}) y qué queda pendiente para hoy."
  },
  {
    "id": "meeting-fix",
    "label": "Apuntar bug reunión",
    "icon": "zap",
    "mode": "new_thread",
    "askInput": true,
    "includeSelection": true,
    "inputPrompt": "¿Qué fallo o ajuste se comentó en la reunión?",
    "title": "Bug reunión: {{input}}",
    "prompt": "Durante la reunión surgió esto sobre {{file}}: {{input}}. Analiza la causa y propón la solución."
  }
]
```

## Configuración (`settings.json`)

- `t3Code.promptButtons`: array de botones predefinidos encima del compositor.

- `t3Code.mcpUrl`: URL del endpoint MCP de T3 Code (opcional si reutilizas `~/.config/t3-nvim`).
- `t3Code.importNeovimAuth`: reutilizar sesión de `~/.config/t3-nvim` si VS Code no tiene credenciales propias (`true` por defecto).
- `t3Code.importT3Favorites`: importar favoritos desde `~/.t3/userdata/settings.json` (`true` por defecto).
- `t3Code.pollIntervalMs`: intervalo de refresco en segundo plano en ms (mínimo `5000`, por defecto `15000`).
- `t3Code.customQuickActions`: array de acciones rápidas personalizadas añadidas antes de *Instrucción personalizada...*:
  ```json
  "t3Code.customQuickActions": [
    {
      "id": "security",
      "label": "Auditoría de seguridad",
      "prompt": "Revisa este código en busca de vulnerabilidades de seguridad, inyecciones y fugas de datos.",
      "icon": "shield"
    }
  ]
  ```

## Compilar desde código fuente

```bash
git clone https://github.com/koregfx/t3-vscode.git
cd t3-vscode
npm install
npm run typecheck
npm run test
npm run package
code --install-extension t3-vscode-quick-0.3.0.vsix
```

## Publicar una nueva versión (Releases)

1. Actualiza `"version"` en `package.json` y haz commit de los cambios.
2. Crea y sube un tag `v*` para que GitHub Actions compile, ejecute los tests, empaquete y adjunte el `.vsix` automáticamente en **Releases**:
   ```bash
   git tag v0.2.1
   git push origin main --tags
   ```
