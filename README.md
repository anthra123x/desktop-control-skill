# desktop-control-skill

Skill multiproyecto y sin dependencias externas para automatización de navegadores vía Chrome DevTools Protocol (CDP) y control nativo de escritorio mediante backends por plataforma (Hyprland/Wayland, X11, macOS y Windows). Permite ejecutar auditorías multi-ruta (desktop y móvil), interacciones reales (`hover`, `scroll`, `dragAndDrop`, `uploadFile`, Shadow DOM y `contenteditable`), gestión de cookies por origen, intercepción/mockeo de red con `Fetch`, telemetría de animaciones CSS, captura de pantalla, entrada de teclado, portapapeles y gestión de ventanas.

---

## 1. Arquitectura y flujo de datos

```mermaid
flowchart LR
    Agent["Agente / Script E2E"] -->|"Subcomandos CLI"| CLI["scripts/cdp-cli.mjs"]
    Agent -->|"Import ESM (withCdpTab)"| Core["scripts/cdp-browser.mjs"]
    CLI --> Core
    Core --> Cfg["scripts/config.mjs"]
    Core -->|"HTTP /json/* + WebSocket nativo"| CDP["Navegador Chromium/Brave (127.0.0.1:9222)"]
    CDP -->|"Pestaña aislada (targetId)"| App["Aplicación Web bajo prueba"]

    Agent -->|"Gestión de ventanas/WS"| Hypr["scripts/hypr-manager.sh"]
    Agent -->|"Capturas grim"| Vision["scripts/desktop-vision.sh"]
    Agent -->|"Teclado / Scroll"| Input["scripts/desktop-input.sh"]
    Agent -->|"wl-copy / wl-paste"| Clip["scripts/clipboard-sync.sh"]

    Hypr --> Common["scripts/common.sh"]
    Vision --> Common
    Input --> Common
    Clip --> Common

    Hypr -->|"hyprctl + hl.dsp.*"| Comp["Compositor Hyprland"]
    Vision -->|"grim + hyprctl"| Comp
    Input -->|"wtype + wl-copy"| Wayland["Wayland Display"]
    Clip -->|"wl-clipboard"| Wayland
```

Flujo de aislamiento de pestañas CDP (`withCdpTab` / `openIsolatedTab`):
1. Verifica disponibilidad del endpoint CDP (`ensureCdpBrowser`); si está cerrado y `launchIfClosed` es verdadero, inicia el binario detectado con `--remote-debugging-port`.
2. Registra la pestaña activa previa (`previousTabId`), crea un target limpio en `about:blank` mediante `PUT /json/new` y abre el WebSocket antes de navegar.
3. Habilita los dominios `Page`, `Runtime`, `Log` y `Network` para capturar errores JS, HTTP `>= 400` y actividad de red en vuelo (`inflightRequests`) desde el primer byte.
4. Ejecuta `Page.bringToFront()` (salvo `--background`) para evitar que Chromium pause animaciones CSS, aplica el viewport solicitado (preset, `WxH` o personalizado) y navega al destino.
5. En el bloque `finally`, rechaza promesas WebSocket pendientes, cierra únicamente el `targetId` creado y restaura el foco a la pestaña previa del usuario.

---

## 2. Stack tecnológico

| Componente | Tecnología / Herramienta | Versión / Requisito verificado | Rol |
| :--- | :--- | :--- | :--- |
| Runtime CDP | Node.js (ESM, `fetch`, `WebSocket`, `node:test` nativos) | `>= 22.x` (probado en `v24.21.0`) | Cliente CDP, CLI, configuración y pruebas sin dependencias `npm` |
| Navegador | Chrome / Brave / Chromium / Edge | Cualquier build con CDP `1.3` | Host de ejecución con `--remote-debugging-port` en perfil aislado |
| Shell scripting | GNU Bash (`set -euo pipefail`) | `5.3+` | Envoltorios deterministas de escritorio con validación previa de dependencias |
| Compositor | Hyprland (`hyprctl`) | `0.57.0+` (`hl.dsp.*`) y fallback `< 0.57` | Gestión de ventanas, monitores y workspaces |
| Captura visual | `grim` | Wayland `grim` | Capturas de pantalla completa, monitor o ventana con escala/formato/calidad |
| Entrada y portapapeles | `wtype`, `wl-clipboard` (`wl-copy`, `wl-paste`) | `wl-clipboard 2.3.0` | Inyección de teclado UTF-8, navegación, atajos y portapapeles texto/imagen |
| Utilidades POSIX | `jq`, `curl`, `comm` | `jq 1.8+`, `curl 8.x` | Parseo JSON de `hyprctl` y sondeo HTTP CDP |

---

## 3. Estructura del repositorio

```text
desktop-control-skill/
├── SKILL.md                    # Definición operativa de la skill, matriz de selección y troubleshooting
├── README.md                   # Documentación técnica pública del repositorio
├── LICENSE                     # Licencia MIT (Copyright anthra123x)
├── .env.example                # Plantilla de variables de entorno soportadas
├── .gitignore                  # Exclusión de memoria local de agente, capturas temporales y artefactos
├── references/
│   └── cdp-recipes.md          # 8 recetas multiproyecto de E2E, a11y, responsive, rendimiento y escritorio
└── scripts/
    ├── config.mjs              # Timeouts por defecto, VIEWPORT_PRESETS, KEY_DEFS (>28 teclas) y acordes
    ├── env.mjs                 # Resolución de SKILL_DIR y carga de .env sin dependencias
    ├── platform.mjs            # Detección OS/navegador/escritorio y lanzamiento CDP en perfil aislado
    ├── doctor.mjs              # Reporte de capacidades del host (OS, navegador, backend, herramientas)
    ├── desktop.mjs             # Escritorio multiplataforma: captura, teclado, portapapeles y ventanas
    ├── install.mjs             # Instalación por harness (symlink o copia) y ruta DESKTOP_CONTROL_DIR
    ├── cdp-browser.mjs         # Librería core CDP sobre WebSocket nativo (CdpTab, withCdpTab)
    ├── cdp-browser.d.ts        # Declaraciones TypeScript para autocompletado sin build step
    ├── cdp-cli.mjs             # CLI multipropósito: doctor, status, tabs, audit, screenshot, skeleton, wait, click, fill, eval
    ├── smoke-test.mjs          # Suite unitaria zero-dep con node:test para módulos ESM y scripts Bash
    ├── common.sh               # Helper compartido: check_deps, resolución de ventanas y dispatchers Hyprland
    ├── hypr-manager.sh         # Control de ventanas, monitores, workspaces y aislamiento de navegador
    ├── desktop-vision.sh       # Capturas Wayland por pantalla, monitor o ventana (--scale, --format, --quality, --compression)
    ├── desktop-input.sh        # Enfoque de ventana por activewindow + escritura, atajos, pegado y scroll de teclado
    └── clipboard-sync.sh       # Operaciones de lectura, escritura, tipos MIME e imágenes sobre wl-clipboard
```

---

## 4. Requisitos previos

- **Sistema operativo (capa web/CDP)**: Linux, macOS o Windows con Node.js. El navegador se auto-detecta entre Chrome, Brave, Chromium y Edge.
- **Sistema operativo (capa nativa/escritorio)**: Hyprland/Wayland, Wayland genérico (wlroots), X11, macOS o Windows. `cdp-cli.mjs doctor` y `desktop.mjs info` reportan el backend real y las operaciones disponibles. Los backends macOS/Windows/X11 están implementados pero no verificados en el host del mantenedor.
- **Node.js**: Versión `22` o superior (requerido para `WebSocket` global nativo y `node:test` sin paquetes externos).
- **Herramientas de sistema por backend**: Hyprland/Wayland (`grim`, `wtype`, `wl-clipboard`, `hyprctl`), X11 (`scrot`, `xdotool`, `xclip`, `wmctrl`), macOS (`screencapture`, `osascript`, `pbcopy`), Windows (PowerShell). Los extras Hyprland en Bash requieren además `bash`, `jq` y `curl`.
- **Navegador**: Chrome/Brave/Chromium/Edge en una ruta conocida o en `PATH`, o ruta explícita en `CDP_BROWSER_BIN`. Si no hay endpoint activo, se lanza una instancia con perfil aislado.

---

## 5. Variables de entorno

Las variables configurables coinciden exactamente con [.env.example](./.env.example). El archivo `<SKILL_DIR>/.env` se carga automáticamente al importar `config.mjs` (sin sobrescribir variables ya definidas en el entorno).

| Variable | Tipo | Obligatoria | Descripción | Valor de ejemplo seguro |
| :--- | :--- | :--- | :--- | :--- |
| `DESKTOP_CONTROL_DIR` | `path` | No | Ruta absoluta de la skill para scripts externos (`scratch/`) que importan `cdp-browser.mjs`. Los scripts internos se auto-localizan. | `~/.config/opencode/skills/desktop-control` |
| `CDP_URL` | `string` | No | URL HTTP base del endpoint de depuración remota CDP del navegador. Por defecto `http://127.0.0.1:9222`. | `http://127.0.0.1:9222` |
| `CDP_BROWSER_BIN` | `string` | No | Ruta absoluta al ejecutable Chromium/Brave usado al lanzar el navegador automáticamente. Si se omite, se auto-detecta por SO. | `/usr/bin/brave` |
| `CDP_USER_DATA_DIR` | `string` | No | Directorio de perfil aislado usado al lanzar el navegador para CDP. Por defecto `<tmpdir>/desktop-control-cdp-profile`. | `/tmp/desktop-control-cdp-profile` |
| `CDP_TIMEOUT_MS` | `integer` | No | Timeout por defecto en milisegundos para esperas y navegación CDP cuando no se especifica por llamada o `--timeout`. | `25000` |
| `FOCUS_DELAY_MS` | `integer` | No | Pausa adicional en milisegundos tras confirmar el cambio de `activewindow` en `desktop-input.sh`. Por defecto `50`. | `50` |
| `GRIM_SCALE` | `number` | No | Factor de escala por defecto (`-s`) usado por `grim` en `desktop-vision.sh`. | `1` |
| `GRIM_PNG_LEVEL` | `integer` | No | Nivel de compresión PNG (`0`-`9`, bandera `-l`) por defecto en `desktop-vision.sh`. | `6` |

---

## 6. Instalación y ejecución

### Instalación por harness (o checkout local)

```bash
# Enlaza esta skill en el directorio de skills del harness elegido
node scripts/install.mjs --harness opencode
node scripts/install.mjs --harness claude
node scripts/install.mjs --harness antigravity
node scripts/install.mjs --harness cursor
node scripts/install.mjs --harness codex
node scripts/install.mjs --harness agents

# Copia en lugar de symlink (Windows sin privilegios, contenedores, etc.)
node scripts/install.mjs --harness claude --copy

# Destino explícito
node scripts/install.mjs --target "$HOME/.config/opencode/skills"

# Ruta para scripts externos (scratch) que importan cdp-browser.mjs
export DESKTOP_CONTROL_DIR="$HOME/.config/opencode/skills/desktop-control"
```

El instalador no sobrescribe un directorio ajeno salvo `--force`. Después, valida con `node "$DESKTOP_CONTROL_DIR/scripts/cdp-cli.mjs" doctor`.

---

## 7. Uso, contratos y endpoints principales

### A. CLI CDP (`scripts/cdp-cli.mjs`)

Banderas globales: `--cdp-url <url>`, `--timeout <ms>`, `--viewport <preset|WxH>`, `--mobile`, `--compact`, `--background`. Soporta sintaxis `--flag valor` y `--flag=valor`.

| Comando | Parámetros y banderas | Salida JSON / Efecto |
| :--- | :--- | :--- |
| `doctor` | `[--probe] [--launch]` | Reporta OS, Node, navegador resuelto, backend de escritorio, herramientas y capacidades; `--probe` consulta CDP y `--launch` lo inicia si falta. |
| `status` | `[--launch]` | Verifica conectividad con `/json/version` y reporta `{ cdpUrl, version, launched, bin, profileDir, openTabs }`. |
| `tabs` | *(banderas globales)* | Lista targets `type === 'page'` abiertos (`id`, `title`, `url`) en modo solo lectura. |
| `audit` | `<url> [--routes "/,/login"] [--viewport "desktop,mobile"] [--mobile] [--desktop-only] [--full-page] [--out-dir <dir>] [--reduced-motion] [--wait-idle]` | Audita cada ruta/viewport, captura PNGs opcionales y reporta overflow horizontal, imágenes rotas, errores de consola y respuestas HTTP `>= 400`. |
| `screenshot` | `<url> --out <png> [--selector <css>] [--full-page] [--wait-idle] [--reduced-motion]` | Captura PNG de página completa o recortada a `--selector`. |
| `skeleton` | `<url> --match <pattern> [--out <png>]` | Pausa peticiones coincidentes vía `Fetch.enable` (hasta `--timeout`), mide `[aria-busy="true"]` y skeletons, captura estado de carga y reanuda la red. |
| `wait` | `<url> [--selector <css>] [--text <str>] [--path <path>] [--network-idle] [--out <png>]` | Navega sin bloquear y espera selectores, texto, pathname o inactividad HTTP antes de capturar estado y telemetría. |
| `click` | `<url> (--selector <css> \| --text <str>) [--exact] [--wait-path <p>] [--wait-text <t>] [--wait-selector <s\>] [--wait-idle] [--out <png>]` | Ejecuta click real y aplica esperas/captura posteriores opcionales. |
| `fill` | `<url> (--target <q> \| --label <q> \| --selector <css>) --value <v> [--submit \| --click-text <t> \| --click-selector <s\>] [--wait-*] [--out <png>]` | Rellena input/textarea/`contenteditable` (con soporte Shadow DOM) y opcionalmente envía o espera confirmación. |
| `eval` | `<url> "<js>" [--out <png>] [--full-page]` | Evalúa una expresión JS sobre la página asentada en pestaña aislada y retorna `{ value, screenshot, telemetry }`. |

### B. API programática ESM (`scripts/cdp-browser.mjs` y `scripts/cdp-browser.d.ts`)

- **Constantes y utilidades (`scripts/config.mjs`)**:
  - `DEFAULT_CDP_URL`: `process.env.CDP_URL || 'http://127.0.0.1:9222'`
  - `DEFAULT_TIMEOUTS`: `navigate` (`25000`), `settled` (`25000`), `selector` (`15000`), `text` (`15000`), `path` (`20000`), `networkIdle` (`15000`), `browserLaunch` (`12000`), `skeletonPause` (`12000`) — sobrescribibles con `CDP_TIMEOUT_MS`.
  - `VIEWPORT_PRESETS`: `desktop` (`1440x900`), `laptop` (`1280x800`), `tablet` (`768x1024`, móvil), `mobile` (`390x844`, móvil, DPR 2), `wide` (`1920x1080`), más cadenas `"WIDTHxHEIGHT"` vía `parseViewportSpec`.
  - `KEY_DEFS` y `resolveKeyCombo(combo)`: teclas de navegación, edición (`Delete`, `Insert`, `Home`, `End`, `PageUp`, `PageDown`), `F1`–`F12`, modificadores y acordes (`Control+a`, `Shift+Tab`).
  - `DEFAULT_MOTION_SELECTORS`: `['[class*="animate"]', '[class*="transition"]', '[class*="skeleton"]', '[aria-busy="true"]']`.
- **Funciones exportadas**:
  - `getCdpVersion(cdpUrl?)`, `listCdpTargets(cdpUrl?)`, `ensureCdpBrowser({ cdpUrl?, launchIfClosed?, timeoutMs? })`
  - `openIsolatedTab({ url?, cdpUrl?, launchIfClosed?, activate?, restorePreviousOnClose?, viewport?, enableDomains?, defaultTimeoutMs? })`
  - `withCdpTab(options, async (tab) => ...)`
- **Métodos principales de `CdpTab`**:
  - Navegación y espera: `navigate(url, opts)`, `reload(opts)`, `bringToFront()`, `waitUntilSettled(opts)`, `waitForNetworkIdle(opts)`, `waitForSelector(sel, timeoutMs?, opts?)`, `waitForText(needle, timeoutMs?)`, `waitForPath(expectedPath, opts)`, `close()`.
  - Emulación e interacción: `setViewport(presetOrSize)`, `emulateReducedMotion(enabled)`, `clickSelector(sel, opts)`, `clickText(needle, opts)`, `clickNav(href, opts)`, `hover(sel, opts)`, `scroll(opts)`, `dragAndDrop(fromSel, toSel, opts)`, `fillInput(selectorOrLabel, value, opts)`, `selectOption(selectorOrLabel, valueOrLabel, opts)`, `uploadFile(selector, filePaths, opts)`, `pressKey(keyOrCombo)`.
  - Cookies por origen: `getCookies(opts)`, `setCookie(cookie)`, `deleteCookie(name, opts)`, `clearCookies(opts)`.
  - Intercepción y telemetría: `pauseMatching(urlPatterns, callback)`, `mockRoute(urlPattern, responder, callback)`, `inspectMotion(selectors)`, `auditPage({ ignoreStatuses? })`, `clearTelemetry()`, `screenshot(outPath, { fullPage?, format?, quality?, clip? })`, `screenshotSelector(selector, outPath, opts?)`, `eval(expression)`.
  - Resiliencia CDP: tolera destrucción de contexto en redirecciones 302, auto-gestiona diálogos nativos (`autoHandleDialogs`, registrados en `tab.dialogs`), timeout configurable en `send()` y rechazo limpio de promesas ante cierre/error WebSocket.

### C. Escritorio nativo (`scripts/desktop.mjs` + `scripts/*.sh`)

| Script | Comandos soportados | Descripción técnica |
| :--- | :--- | :--- |
| `desktop.mjs` | `info`, `capture --out <png> [--region x,y,w,h] [--monitor <name>]`, `type <text>`, `key <combo>`, `clipboard-copy [text]`, `clipboard-paste`, `windows`, `focus <target>` + `--backend` | Backends `hyprland`, `wayland`, `x11`, `macos` y `windows`; planes de comando puros y ejecución con `spawnSync` (maneja daemons de portapapeles). |
| `hypr-manager.sh` | `list`, `list-json`, `monitors`, `workspaces`, `active`, `move <ws> <target>`, `focus-window <target>`, `focus-ws <ws>`, `close <target>`, `ensure-browser [port] [ws]`, `isolate <url> <ws>` | Extras Hyprland: valida dependencias, resuelve `0x...`/clase/título vía `hyprctl -j` y despacha `hl.dsp.*` (>=0.57) o Hyprlang clásico (<0.57). |
| `desktop-vision.sh` | `screen <out>`, `focused <out>`, `monitor <out> <name>`, `window <out> [target]`, `info` + flags `--scale`, `--format`, `--quality`, `--compression`, `--cursor` | Captura pantalla/monitor/ventana con `grim` usando geometría exacta de `hyprctl` y compresión/escala configurables. |
| `desktop-input.sh` | `type <target\|-> <text>`, `paste <target\|-> <text> [shift+Insert]`, `key <target\|-> <combo>`, `scroll <target\|-> <dir> [steps] [delay_ms]` | Espera confirmación real de foco en `activewindow` (en lugar de sleep fijo) y envía teclado/scroll con `wtype` o pegado UTF-8 vía `wl-copy` + `Shift+Insert`. |
| `clipboard-sync.sh` | `copy [text]`, `paste`, `paste-clean`, `clear`, `types`, `copy-image <file> [mime]`, `paste-image <out> [mime]` | Gestión estable de texto plano y contenido binario (imágenes PNG) sobre `wl-copy` y `wl-paste`. |

---

## 8. Scripts disponibles y suite de pruebas

No requiere instalación de dependencias externas ni compilación. Suite unitaria y validación ejecutable localmente:

```bash
# Chequeo sintáctico de módulos ESM y scripts Bash
node --check scripts/config.mjs scripts/cdp-browser.mjs scripts/cdp-cli.mjs
bash -n scripts/*.sh

# Suite de pruebas unitarias zero-dep (node:test)
node --test scripts/smoke-test.mjs

# Validación de ayuda CLI y estado CDP en vivo
node scripts/cdp-cli.mjs help
node scripts/cdp-cli.mjs doctor
node scripts/cdp-cli.mjs status
```

---

## 9. Despliegue y contenedores

Esta skill opera como tooling de control directo sobre el host del desarrollador y no está diseñada para ejecutarse aislada dentro de un contenedor sin acceso al escritorio del anfitrión:
- Requiere acceso al puerto loopback CDP del navegador (`127.0.0.1:9222`) o capacidad para iniciar el binario gráfico local.
- Los scripts Bash dependen de los sockets de IPC de Hyprland (`$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE`) y del socket del compositor Wayland (`$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY`).
- En escenarios de ejecución avanzada dentro de contenedores en Linux local, se requiere `--network=host` junto con el montaje explícito de `$XDG_RUNTIME_DIR` y las variables de entorno `WAYLAND_DISPLAY` e `HYPRLAND_INSTANCE_SIGNATURE`.

---

## 10. Licencia y autoría

Distribuido bajo la licencia MIT. Consulta el archivo [LICENSE](./LICENSE) para los términos completos.

Copyright (c) 2026 anthra123x
