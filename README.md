# T3 Code para VS Code

Extensión personalizada para conectar **VS Code** (y **WSL Remote**) con tu servidor de **T3 Code** usando exclusivamente el endpoint oficial **MCP Streamable HTTP (`/mcp`)** y **OAuth 2.1 (PKCE)**.

## Qué incluye

- **Chat lateral estilo Copilot (`T3 Code` en la barra de actividad)**:
  - Historial en vivo con renderizado Markdown, bloques de código con botones **Copiar** e **Insertar** en el editor, y enlaces clicables a archivos y líneas.
  - Selector de hilos en la cabecera (`+ Nuevo hilo`, alternar vista **Chat / Actividad**, recargar y abrir en T3 Web).
  - Selector de modelo directamente en el chat.
  - Compositor inferior con chips de contexto (`+ Selección`), botón **Detener** (`t3_thread_interrupt`) y respuesta a peticiones pendientes (`t3_pending_request`).
- **Acción rápida T3 (`Ctrl+Alt+T` / `Cmd+Alt+T`)**:
  - Menú flotante con 8 acciones sobre tu selección o archivo actual (Explicar, Buscar bugs, Refactorizar, Escribir tests, Optimizar rendimiento, Documentar y tipar, Arreglar diagnósticos leyendo los errores/avisos de VS Code, e Instrucción personalizada).
  - Menú contextual (clic derecho → **T3 Code**) y bombilla de acciones de código (`Ctrl+.`).
  - Selector de destino (`Chat actual`, `Nuevo hilo` detectando el proyecto del workspace, o cualquier hilo reciente).
- **Barra de estado + notificaciones**: muestra hilos en ejecución (`run`), en espera (`wait`) o con fallo (`fail`) y avisa cuando un hilo termina.

## Instalación para el equipo

1. Descarga el archivo `.vsix` más reciente desde la pestaña **Releases** del repositorio.
2. Instálalo en VS Code:
   - Por terminal:
     ```bash
     code --install-extension t3-vscode-quick-0.1.0.vsix
     ```
   - O desde la interfaz: abre **Extensions** (`Ctrl+Shift+X`) → menú `...` (arriba a la derecha) → **Install from VSIX…** y selecciona el archivo descargado.
3. Abre la vista **T3 Code** en la barra lateral, pulsa **Configurar MCP URL** (o ejecuta `T3 Code: Configurar conexión MCP`), pega tu URL (`Settings → Environments → Copy MCP URL` en T3 Code) e inicia sesión con OAuth 2.1.

## Publicar una nueva versión (Releases)

1. Actualiza `"version"` en `package.json` si corresponde y haz commit de los cambios.
2. Crea y sube un tag `v*` para que GitHub Actions compile, pruebe y adjunte el `.vsix` automáticamente en **Releases**:
   ```bash
   git tag v0.1.0
   git push origin main --tags
   ```

## Cómo poner el chat a la derecha (estilo Copilot)

1. Abre la vista **T3 Code** desde el icono de la barra de actividad (izquierda) o pulsando **`Ctrl+Alt+L`**.
2. Arrastra el icono **T3 Code** (o el título **Chat T3 Code**) hacia la **Barra Lateral Secundaria (derecha)** de VS Code.

## Conexión y autenticación

- Si ya iniciaste sesión en Neovim (`~/.config/t3-nvim/`), la extensión **reutiliza automáticamente** esa URL y sesión OAuth (configurable con `t3Code.importNeovimAuth`).
- También puedes ejecutar **`T3 Code: Configurar conexión MCP`** desde la paleta de comandos (`Ctrl+Shift+P`) para usar otra URL o hacer login OAuth 2.1 / pegar un Bearer token propio en el `SecretStorage` de VS Code.

## Atajos de teclado por defecto

| Atajo | Mac | Acción |
| --- | --- | --- |
| `Ctrl+Alt+T` | `Cmd+Alt+T` | Abrir menú **Acción rápida T3** |
| `Ctrl+Alt+L` | `Cmd+Alt+L` | Abrir / enfocar chat lateral |
| `Ctrl+Alt+S` | `Cmd+Alt+S` | Enviar selección a un hilo T3 |
| `Ctrl+Alt+N` | `Cmd+Alt+N` | Nuevo hilo T3 |
