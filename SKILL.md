---
name: desktop-control
description: >-
  Direct, zero-dependency control of the user's browser (Chrome/Brave/Chromium/Edge via Chrome DevTools Protocol on port 9222 with native Node WebSocket) plus native desktop automation on Hyprland/Wayland, X11, macOS, and Windows, and interactive browser workflows across any project. Use for automated multi-route UI verification, responsive desktop/mobile overflow audits, skeleton & Fetch interception testing, CSS/motion telemetry, console/HTTP error checks, screenshots, window isolation, or native desktop control.
---

# Desktop & Browser Control

Skill multiproyecto y zero-dependency para controlar el navegador vivo vía **Chrome DevTools Protocol (CDP)** y el escritorio nativo con backends por plataforma (Hyprland/Wayland, X11, macOS y Windows).

> **Convención de rutas:** `$SKILL_DIR` es el directorio que contiene este `SKILL.md`, sin importar dónde lo haya instalado el harness (OpenCode, Claude Code, Antigravity, Cursor, Codex o un checkout). Si un script externo vive fuera de la skill, exporta `DESKTOP_CONTROL_DIR="$SKILL_DIR"`. El `.env` de la skill se carga automáticamente.

```bash
# Instalar/enlazar la skill en un harness (o usa --target <dir>)
node "$SKILL_DIR/scripts/install.mjs" --harness opencode
node "$SKILL_DIR/scripts/install.mjs" --harness claude
node "$SKILL_DIR/scripts/install.mjs" --harness antigravity

# Punto de entrada único: primero descubre el entorno
node "$SKILL_DIR/scripts/cdp-cli.mjs" doctor
```

## 1. Matriz de Selección de Modo

Elige el mecanismo de menor fricción según la tarea:

| Necesidad | Herramienta recomendada | Por qué |
| :--- | :--- | :--- |
| Saber qué soporta el host antes de elegir estrategia (OS, navegador, compositor, herramientas) | [cdp-cli.mjs](./scripts/cdp-cli.mjs) (`doctor`) | Reporte JSON de capacidades reales; permite degradar sin asumir una distro o compositor concretos. |
| Auditoría visual multipágina, desktop + móvil, overflow, imágenes rotas, capturas puntuales, espera o interacción CLI rápida | [cdp-cli.mjs](./scripts/cdp-cli.mjs) (`audit`, `screenshot`, `wait`, `click`, `fill`, `skeleton`, `eval`) | Cero dependencias npm; abre pestaña aislada, ejecuta la acción, captura PNGs/errores y cierra limpiamente. |
| Flujo E2E programático (login, formularios Shadow DOM / `contenteditable`, uploads, cookies, hover/drag-and-drop, mocks/pausa `Fetch`, animaciones) | Importar [cdp-browser.mjs](./scripts/cdp-browser.mjs) en script temporal (`scratch/`) | `withCdpTab`, `fillInput` real (`Input.insertText`), `hover`, `scroll`, `uploadFile`, `dragAndDrop`, `waitForNetworkIdle`, `pauseMatching`, `inspectMotion` y cierre garantizado en `finally`. |
| Escritorio nativo multiplataforma: capturas, teclado/atajos, portapapeles y ventanas | [desktop.mjs](./scripts/desktop.mjs) (`info`, `capture`, `type`, `key`, `clipboard-*`, `windows`, `focus`) | Backends Hyprland/Wayland, X11, macOS y Windows; planes de comando puros y `doctor` reporta qué operaciones funcionan. |
| Extras específicos de Hyprland: workspaces, monitor por nombre, ventana por dirección, imágenes en portapapeles | [hypr-manager.sh](./scripts/hypr-manager.sh), [desktop-vision.sh](./scripts/desktop-vision.sh), [desktop-input.sh](./scripts/desktop-input.sh), [clipboard-sync.sh](./scripts/clipboard-sync.sh) | Control exacto por `0x...`/clase/título, `grim`, `wtype` y `wl-clipboard` (solo si `doctor` detecta `hyprland`). |
| Exploración visual libre en sitios externos sin selectores conocidos o interacción guiada paso a paso | Usar la herramienta de navegador del harness si existe; si no, `cdp-cli.mjs screenshot`/`eval` | Mantiene contexto visual interactivo cuando no conviene un script CDP determinista. |

---

## 2. Arquitectura y Entorno Verificado

* **CDP en navegador vivo:** `http://127.0.0.1:9222` (configurable con `CDP_URL`). El navegador se resuelve automáticamente entre Chrome, Brave, Chromium y Edge en Linux, macOS y Windows (`CDP_BROWSER_BIN` fuerza uno). Si el endpoint no responde, se lanza una instancia con perfil aislado (`--user-data-dir`, por defecto `<tmpdir>/desktop-control-cdp-profile`), requisito de Chrome/Chromium 136+ y garantía de no tocar el perfil personal.
* **Runtime CDP sin dependencias:** `node` (`>= 22.x`, con `fetch`, `WebSocket` y `node:test` nativos); cualquier proyecto web (React, Next, Vite, Laravel, Vue, HTML estático) se audita sin instalar Playwright ni Puppeteer en el repo. Incluye tipos en [cdp-browser.d.ts](./scripts/cdp-browser.d.ts), constantes en [config.mjs](./scripts/config.mjs) y detección de entorno en [platform.mjs](./scripts/platform.mjs).
* **Escritorio multiplataforma:** [desktop.mjs](./scripts/desktop.mjs) expone `info`, `capture`, `type`, `key`, `clipboard-copy`, `clipboard-paste`, `windows` y `focus` con backends `hyprland`, `wayland` (wlroots), `x11`, `macos` y `windows`. `doctor` reporta capacidades reales y `desktop.mjs info` resume el backend activo.
* **Hyprland `0.57.0+` (extras):** los `.sh` usan despachadores Lua (`hl.dsp.*`) con fallback Hyprlang y añaden workspaces, monitor por nombre, ventana por dirección e imágenes en portapapeles. Solo aplican si el backend detectado es `hyprland`.
* **Aislamiento CDP:** al abrir una pestaña se detecta la pestaña realmente visible (`document.visibilityState`) para restaurarla al cerrar, y el navegador lanzado usa perfil aislado.
* **Hardware modesto:** preferir pestañas CDP temporales (`withCdpTab`) frente a ventanas nuevas (`isolate`). Cerrar siempre la pestaña/ventana creada al terminar.

---

## 3. Herramientas en `scripts/`

### A. CLI CDP instantánea (`scripts/cdp-cli.mjs`)

Opciones globales aplicables a cualquier comando: `--cdp-url <url>`, `--timeout <ms>` (o `CDP_TIMEOUT_MS`), `--viewport <preset|WxH>`, `--mobile`, `--compact` (JSON de una línea) y `--background`.

```bash
SKILL_DIR="${DESKTOP_CONTROL_DIR:-$PWD}"   # o la ruta real donde vive esta skill

# Detectar capacidades del host sin asumir OS/compositor: OS, navegador, backend, herramientas
node "$SKILL_DIR/scripts/cdp-cli.mjs" doctor
node "$SKILL_DIR/scripts/cdp-cli.mjs" doctor --probe --launch

# Comprobar endpoint CDP (agrega --launch para iniciar el navegador si estaba cerrado)
node "$SKILL_DIR/scripts/cdp-cli.mjs" status --launch

# Auditar múltiples rutas en Desktop (1440x900) y Móvil (390x844), capturando PNGs y errores
node "$SKILL_DIR/scripts/cdp-cli.mjs" audit http://127.0.0.1:5173 \
  --routes "/,/login,/socios" --mobile --wait-idle --out-dir ./scratch/audit

# Captura puntual de página completa o recortada a un selector
node "$SKILL_DIR/scripts/cdp-cli.mjs" screenshot http://127.0.0.1:5173/dashboard \
  --out ./scratch/card.png --selector ".summary-card" --viewport 1280x720

# Esperar condición (texto, selector, pathname o red inactiva)
node "$SKILL_DIR/scripts/cdp-cli.mjs" wait http://127.0.0.1:5173 \
  --text "Panel" --network-idle --timeout 30000

# Click o llenado rápido one-off
node "$SKILL_DIR/scripts/cdp-cli.mjs" click http://127.0.0.1:5173 \
  --text "Guardar" --wait-text "Guardado" --out ./scratch/after_click.png
node "$SKILL_DIR/scripts/cdp-cli.mjs" fill http://127.0.0.1:5173/login \
  --label "Correo" --value "user@example.com" --submit --wait-path "/"

# Pausar peticiones API para comprobar y capturar skeletons de carga ([aria-busy="true"])
node "$SKILL_DIR/scripts/cdp-cli.mjs" skeleton http://127.0.0.1:5173/ \
  --match "*api/*" --out ./scratch/skeleton.png

# Evaluar JS arbitrario en pestaña asentada
node "$SKILL_DIR/scripts/cdp-cli.mjs" eval http://127.0.0.1:5173/ \
  "document.querySelectorAll('h1').length" --mobile
```

### B. Módulo reutilizable CDP (`scripts/cdp-browser.mjs`)

Para flujos E2E complejos, importar desde `$SKILL_DIR/scripts/cdp-browser.mjs` (con autocompletado en [cdp-browser.d.ts](./scripts/cdp-browser.d.ts)). Si el script vive fuera de la skill, exporta `DESKTOP_CONTROL_DIR="$SKILL_DIR"`. Consulta plantillas listas en [cdp-recipes.md](./references/cdp-recipes.md).

Capacidades principales de `CdpTab` y `withCdpTab`:
* **Ciclo aislado, diálogos y timeouts:** `ensureCdpBrowser(...)`, `withCdpTab({ url, viewport, defaultTimeoutMs, autoHandleDialogs }, async (tab) => ...)`. Abre `about:blank` tras habilitar `Page/Runtime/Log/Network`, ejecuta `Page.bringToFront()`, tolera destrucción transitoria de contexto durante redirecciones, maneja diálogos nativos (`alert`/`confirm`/`prompt`, registrando en `tab.dialogs` sin colgar `eval`), compensa zoom/DPR y cierra únicamente su `targetId` en `finally` restaurando la pestaña previa del usuario.
* **Esperas deterministas:** `waitUntilSettled(...)`, `waitForNetworkIdle({ idleTimeMs, maxInflight, ignoreUrlPatterns })` (ignora `data:`, `blob:`, `WebSocket` y `EventSource`), `waitForSelector(sel)`, `waitForText(needle)`, `waitForPath(path)`. Los errores incluyen contexto diagnóstico `[url=..., viewport=..., readyState=...]`.
* **Interacciones reales:** `clickSelector(sel, { trusted })`, `clickText(txt, opts)`, `clickNav(href)`, `hover(sel)` (con corrección por zoom/escala vía `Page.getLayoutMetrics`), `scroll({ x, y, deltaX, deltaY, selector })`, `dragAndDrop(fromSel, toSel)`, `fillInput(selOrLabel, val)` (inputs, textareas, `contenteditable` y Shadow DOM abierto), `selectOption(selOrLabel, valOrLabel)`, `uploadFile(sel, paths)` (`DOM.setFileInputFiles`), `pressKey(combo)` (>28 teclas: navegación, `Delete`, `Home`/`End`, `PageUp`/`PageDown`, `F1`-`F12` y acordes `Control+a`, `Shift+Tab`).
* **Cookies por origen, red, capturas y telemetría:** `getCookies()`, `setCookie(cookie)`, `deleteCookie(name, opts)`, `clearCookies()` (borra únicamente cookies visibles del origen/URL indicado, nunca sesiones globales del usuario), `pauseMatching(patterns, fn)`, `mockRoute(pattern, responder, fn)`, `inspectMotion(selectors)` (selectores universales + `activeWebAnimations`), `auditPage()`, `screenshot(outPath, { fullPage, format, quality, clip })`, `screenshotSelector(sel, outPath)`.

### C. Escritorio multiplataforma (`scripts/desktop.mjs`)

Punto de entrada portable para tareas nativas. `info` reporta el backend y qué operaciones están disponibles; el resto acepta `--backend <hyprland|wayland|x11|macos|windows>` para forzar uno.

```bash
node "$SKILL_DIR/scripts/desktop.mjs" info
node "$SKILL_DIR/scripts/desktop.mjs" capture --out ./scratch/screen.png
node "$SKILL_DIR/scripts/desktop.mjs" capture --out ./scratch/region.png --region 0,0,800,600
node "$SKILL_DIR/scripts/desktop.mjs" type "texto UTF-8"
node "$SKILL_DIR/scripts/desktop.mjs" key ctrl+shift+t
node "$SKILL_DIR/scripts/desktop.mjs" clipboard-copy "texto"   # o leer stdin
node "$SKILL_DIR/scripts/desktop.mjs" clipboard-paste
node "$SKILL_DIR/scripts/desktop.mjs" windows                   # JSON: id, class, title
node "$SKILL_DIR/scripts/desktop.mjs" focus "Título o clase"
```

Backends y dependencias: Hyprland/Wayland (`grim`, `wtype`, `wl-clipboard`), X11 (`scrot`, `xdotool`, `xclip`, `wmctrl`), macOS (`screencapture`, `osascript`, `pbcopy`), Windows (PowerShell). macOS/Windows/X11 están implementados pero no verificados en el host del mantenedor.

### D. Gestor Hyprland (`scripts/hypr-manager.sh`)

Los siguientes comandos asumen `cwd = $SKILL_DIR` y solo aplican si `doctor` detecta `hyprland`.

```bash
scripts/hypr-manager.sh list                         # Ventanas abiertas (0x..., WS, Class, Title)
scripts/hypr-manager.sh monitors                     # Monitores activos y monitor enfocado
scripts/hypr-manager.sh workspaces                   # Workspaces activos
scripts/hypr-manager.sh active                       # Ventana y workspace activos
scripts/hypr-manager.sh focus-window <addr|clase|txt> # Enfoque insensible a mayúsculas
scripts/hypr-manager.sh move <ws> <addr|clase|txt>   # Mover ventana silenciosamente
scripts/hypr-manager.sh close <addr|clase|txt>       # Cerrar ventana de prueba
scripts/hypr-manager.sh ensure-browser [9222] [ws]   # Verifica o arranca Brave con flags y puerto CDP
scripts/hypr-manager.sh isolate "<URL>" <ws>         # Abre ventana nueva vía /usr/bin/brave en WS destino
```

### E. Visión Wayland (`scripts/desktop-vision.sh`)

Flags opcionales en cualquier comando de captura: `--scale <factor>`, `--format <png|jpeg|ppm>`, `--quality <0-100>` (JPEG), `--compression <0-9>` (PNG), `--cursor`.

```bash
scripts/desktop-vision.sh info                         # Monitores, resolución, escala y foco
scripts/desktop-vision.sh focused /ruta/monitor.png    # Captura limpia solo del monitor enfocado
scripts/desktop-vision.sh monitor /ruta/out.png HDMI-A-1 --scale 0.5
scripts/desktop-vision.sh screen /ruta/todo.png --compression 9
scripts/desktop-vision.sh window /ruta/win.png [addr|clase|txt] --cursor
```

### F. Teclado/Scroll Wayland (`scripts/desktop-input.sh`) y Portapapeles (`scripts/clipboard-sync.sh`)

```bash
scripts/desktop-input.sh type <target|-> "texto"       # Espera confirmación de foco en Hyprland + wtype
scripts/desktop-input.sh paste <target|-> "texto UTF-8" [shift+Insert] # Pega vía wl-copy + Shift+Insert
scripts/desktop-input.sh key <target|-> shift+Insert   # Combinación XKB (alt, shift, Return, Escape, Insert)
scripts/desktop-input.sh scroll <target|-> page-down 2 # Navegación por teclas (down|up|left|right|page-down|page-up|home|end)
scripts/clipboard-sync.sh copy "texto"                 # Copia seguro con printf
scripts/clipboard-sync.sh paste-clean                  # Lee portapapeles sin salto de línea final
scripts/clipboard-sync.sh types                        # Lista tipos MIME disponibles en portapapeles
scripts/clipboard-sync.sh copy-image /ruta/img.png     # Copia binario image/png al portapapeles
scripts/clipboard-sync.sh paste-image /ruta/out.png    # Extrae binario image/png del portapapeles
```

---

## 4. Reglas Operativas y Límites de Seguridad

1. **Hermetismo estricto:** Nunca cerrar ni modificar pestañas, ventanas o sesiones personales del usuario (YouTube Music, WhatsApp, Docs, otros proyectos). Cerrar únicamente la pestaña creada por el agente (`tab.close()` o `withCdpTab`) y nunca limpiar cookies globales del perfil (`clearCookies()` está limitado al origen activo).
2. **Inspección visual real:** Tras generar capturas PNG (desktop, móvil o skeletons), abrir las imágenes relevantes con `read_file` para inspeccionar jerarquía, contrastes, recorte de textos y alineación; no fiarse solo de contadores DOM.
3. **Presupuesto de capturas (host 8 GB RAM):** Limitar capturas de auditoría a **<= 5 PNGs por ruta/flujo** o usar `--scale 0.5` / `--compression 9` en escritorio nativo; eliminar archivos temporales de `scratch/` cuando ya no se necesiten.
4. **Resolución de `visibilityState`:** Si una auditoría requiere medir animaciones CSS, keyframes, Web Animations o transiciones (`inspectMotion`), no usar `--background` (`activate: false`), ya que Chromium congela animaciones en pestañas ocultas.
5. **Cero evasión de seguridad o CAPTCHA:** Si una URL exige login real no provisto o muestra un CAPTCHA / anti-bot, detenerse e informar al usuario.

---

## 5. Troubleshooting

| Síntoma / Error | Causa probable | Acción recomendada |
| :--- | :--- | :--- |
| `No supported Chromium-family browser found` | No hay Chrome/Brave/Chromium/Edge en rutas conocidas ni en `PATH`. | Ejecutar `cdp-cli.mjs doctor` y definir `CDP_BROWSER_BIN` con la ruta absoluta del navegador. |
| `WebSocket is not defined` o `Node >= 22 required` | Runtime Node antiguo. | Actualizar a Node 22+ (LTS) o usar el binario que reporte `doctor`. |
| `CDP endpoint ... is not reachable` / `Connection refused` | Navegador cerrado o iniciado sin `--remote-debugging-port=9222`. | Ejecutar `cdp-cli.mjs doctor --launch` o `cdp-cli.mjs status --launch`. |
| `WebSocket error` o timeout inmediato en `/json/new` | Otro proceso ocupa el puerto `9222` o instancia congelada. | Inspeccionar `lsof -i :9222` o usar un puerto alternativo con `CDP_URL=http://127.0.0.1:9223`. |
| Captura completamente negra o animaciones en `0s` / `paused` | Pestaña abierta con `--background` (`activate: false`) o pantalla bloqueada/sesión sin foco. | Omitir `--background` para forzar `Page.bringToFront()`; verificar la sesión activa con `doctor`/`desktop.mjs info`. |
| `No desktop backend available` o una operación nativa no soportada | Compositor sin backend (GNOME/KDE) o herramienta faltante. | Usar `desktop.mjs info`; si el backend no soporta la operación, limitarse a CDP o instalar las herramientas del backend. |
| `Error: missing required tools: grim` (o `wtype`, `jq`, `wl-copy`) | Falta una utilidad del backend nativo detectado. | Ejecutar `desktop.mjs info`/`doctor`; instalar las herramientas del backend (p. ej. `grim`, `wtype`, `wl-clipboard` en Hyprland; `scrot`, `xdotool`, `xclip` en X11). |
| `wtype` falla o `desktop-vision.sh` falla con error de display Wayland | Variables `WAYLAND_DISPLAY` o `XDG_RUNTIME_DIR` no exportadas en el entorno de ejecución. | Verificar `echo $WAYLAND_DISPLAY $HYPRLAND_INSTANCE_SIGNATURE` dentro de la sesión gráfica activa. |
| `wtype` no dispara `ctrl+<tecla>` en Chromium Wayland Ozone | `wtype 0.4` tiene pérdida del modificador `ctrl` al enviar keymap sintético a Ozone. | Usar `desktop-input.sh paste` (por defecto usa `shift+Insert`), atajos CDP `tab.pressKey('Control+...')` dentro de navegador, o `alt`/`shift` en `wtype`. |
| `hover` o `dragAndDrop` falla con `zero bounding box` | Elemento oculto (`display: none`), colapsado o fuera de una pestaña renderizada. | Esperar visibilidad previa con `waitForSelector` o abrir el contenedor/acordeón antes de interactuar. |

---

## 6. Extensión de la Skill

1. **Detección de entorno (`scripts/platform.mjs` + `scripts/doctor.mjs`):** añadir sistemas operativos, nombres de binarios o herramientas por grupo en `browserCandidates` / `TOOL_GROUPS`, y reflejar la capacidad en `buildCapabilities`.
2. **Backends de escritorio (`scripts/desktop.mjs`):** añadir ramas en `buildPlan`/`backendRequirements` y cubrir los argv con pruebas puras en `smoke-test.mjs`. Marcar como no verificado cualquier backend que no puedas probar en su SO real.
3. **Constantes, teclas y timeouts (`scripts/config.mjs`):** Agregar nuevos viewports en `VIEWPORT_PRESETS`, teclas en `KEY_DEFS` o timeouts por defecto en `DEFAULT_TIMEOUTS` (y reflejar overrides de entorno en `.env.example` y `README.md`).
4. **Métodos de `CdpTab` (`scripts/cdp-browser.mjs` + `scripts/cdp-browser.d.ts`):** Reutilizar `DOM_HELPERS_JS`, `this.#resolveTimeout(...)` y `this.#formatError(...)` para mantener soporte de Shadow DOM y contexto diagnóstico uniforme; declarar las firmas en `cdp-browser.d.ts`.
5. **Subcomandos CLI (`scripts/cdp-cli.mjs`):** Implementar el handler `cmdX(args)` aprovechando `commonTabOptions` / `applyPostWaitAndCapture` y registrarlo en el mapa `COMMANDS` (y `BOOLEAN_FLAGS` si introduce nuevas banderas booleanas).
6. **Scripts shell (`scripts/common.sh` + `scripts/*.sh`):** Declarar dependencias externas vía `check_deps`, reutilizar `resolve_window_addr` / `hypr_dispatch_action`, y añadir pruebas en `scripts/smoke-test.mjs` ejecutando `node --test scripts/smoke-test.mjs` tras cada cambio.
