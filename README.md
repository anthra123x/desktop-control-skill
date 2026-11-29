# desktop-control-skill

Skill multiproyecto y sin dependencias externas para automatización de navegadores vía Chrome DevTools Protocol (CDP) y control nativo de escritorio sobre Hyprland/Wayland. Permite ejecutar auditorías multi-ruta (desktop y móvil), intercepción y mockeo de red mediante `Fetch`, telemetría de animaciones CSS, captura de pantalla, manejo de ventanas/workspaces y entrada de teclado o portapapeles.

---

## 1. Arquitectura y flujo de datos

```mermaid
flowchart LR
    Agent["Agente / Script E2E"] -->|"Subcomandos CLI"| CLI["scripts/cdp-cli.mjs"]
    Agent -->|"Import ESM (withCdpTab)"| Core["scripts/cdp-browser.mjs"]
    CLI --> Core
    Core -->|"HTTP /json/* + WebSocket nativo"| CDP["Navegador Chromium/Brave (127.0.0.1:9222)"]
    CDP -->|"Pestaña aislada (targetId)"| App["Aplicación Web bajo prueba"]

    Agent -->|"Gestión de ventanas/WS"| Hypr["scripts/hypr-manager.sh"]
    Agent -->|"Capturas grim"| Vision["scripts/desktop-vision.sh"]
    Agent -->|"Teclado / Portapapeles"| Input["scripts/desktop-input.sh"]
    Agent -->|"wl-copy / wl-paste"| Clip["scripts/clipboard-sync.sh"]

    Hypr -->|"hyprctl + hl.dsp.*"| Comp["Compositor Hyprland"]
    Vision -->|"grim + hyprctl"| Comp
    Input -->|"wtype + wl-copy"| Wayland["Wayland Display"]
    Clip -->|"wl-clipboard"| Wayland
```

Flujo de aislamiento de pestañas CDP (`withCdpTab` / `openIsolatedTab`):
1. Verifica disponibilidad del endpoint CDP (`ensureCdpBrowser`); si está cerrado y `launchIfClosed` es verdadero, inicia el binario detectado con `--remote-debugging-port`.
2. Registra la pestaña activa previa (`previousTabId`), crea un target limpio en `about:blank` mediante `PUT /json/new` y abre el WebSocket antes de navegar.
3. Habilita los dominios `Page`, `Runtime`, `Log` y `Network` para capturar errores JS y HTTP `>= 400` desde el primer byte.
4. Ejecuta `Page.bringToFront()` (salvo `--background`) para evitar que Chromium pause animaciones CSS, aplica el viewport solicitado y navega al destino.
5. En el bloque `finally`, cierra únicamente el `targetId` creado y restaura el foco a la pestaña previa del usuario.

---

## 2. Stack tecnológico

| Componente | Tecnología / Herramienta | Versión / Requisito verificado | Rol |
| :--- | :--- | :--- | :--- |
| Runtime CDP | Node.js (ESM, `fetch` y `WebSocket` nativos) | `>= 24.x` (probado en `v24.21.0`) | Cliente CDP y CLI sin dependencias `npm` |
| Navegador | Brave / Google Chrome / Chromium | Brave `156.x` o Chromium compatible CDP | Host de ejecución con `--remote-debugging-port=9222` |
| Shell scripting | GNU Bash (`set -euo pipefail`) | `5.3+` | Envoltorios deterministas de escritorio |
| Compositor | Hyprland (`hyprctl` + despachadores `hl.dsp.*`) | `0.57.0` | Gestión de ventanas, monitores y workspaces |
| Captura visual | `grim` | Wayland `grim` | Capturas de pantalla completa, monitor o ventana |
| Entrada y portapapeles | `wtype`, `wl-clipboard` (`wl-copy`, `wl-paste`) | `wl-clipboard 2.3.0` | Inyección de teclado UTF-8, atajos y portapapeles |
| Utilidades POSIX | `jq`, `curl`, `comm` | `jq 1.8+`, `curl 8.x` | Parseo JSON de `hyprctl` y sondeo HTTP CDP |

---

## 3. Estructura del repositorio

```text
desktop-control-skill/
├── SKILL.md                    # Definición operativa de la skill y matriz de selección para agentes
├── README.md                   # Documentación técnica pública del repositorio
├── LICENSE                     # Licencia MIT (Copyright anthra123x)
├── .env.example                # Plantilla de variables de entorno soportadas
├── .gitignore                  # Exclusión de memoria local de agente, capturas temporales y artefactos
├── references/
│   └── cdp-recipes.md          # Plantillas listas de flujos E2E, skeletons y simulación de errores
└── scripts/
    ├── cdp-browser.mjs         # Librería core CDP sobre WebSocket nativo (CdpTab, withCdpTab)
    ├── cdp-cli.mjs             # CLI multipropósito: status, tabs, audit, skeleton, eval
    ├── hypr-manager.sh         # Control de ventanas, monitores, workspaces y aislamiento de navegador
    ├── desktop-vision.sh       # Capturas Wayland por pantalla, monitor enfocado o geometría de ventana
    ├── desktop-input.sh        # Enfoque de ventana + escritura directa o pegado seguro en Wayland
    └── clipboard-sync.sh       # Operaciones de lectura, escritura y limpieza sobre wl-clipboard
```

---

## 4. Requisitos previos

- **Sistema operativo**: Linux con sesión Wayland activa y compositor Hyprland (`0.57+` con despachadores Lua `hl.dsp.*` para comandos de movimiento, enfoque y cierre en `hypr-manager.sh`).
- **Node.js**: Versión `24` o superior (requerido para `WebSocket` global nativo sin paquetes externos).
- **Herramientas de sistema**: `bash`, `jq`, `curl`, `grim`, `wtype`, `wl-clipboard`.
- **Navegador**: `/usr/bin/brave`, `/usr/bin/google-chrome`, `/usr/bin/chromium` o binario `brave` en `PATH`, configurado con `--remote-debugging-port=9222` (por ejemplo en `~/.config/brave-flags.conf`).

---

## 5. Variables de entorno

Las variables configurables coinciden exactamente con [.env.example](./.env.example):

| Variable | Tipo | Obligatoria | Descripción | Valor de ejemplo seguro |
| :--- | :--- | :--- | :--- | :--- |
| `CDP_URL` | `string` | No | URL HTTP base del endpoint de depuración remota CDP del navegador. Por defecto `http://127.0.0.1:9222`. | `http://127.0.0.1:9222` |
| `CDP_BROWSER_BIN` | `string` | No | Ruta absoluta al ejecutable Chromium/Brave usado al lanzar el navegador automáticamente. | `/usr/bin/brave` |

---

## 6. Instalación y ejecución

### Instalación como skill de Antigravity / agente local

```bash
# Clonar en el directorio estándar de skills
git clone https://github.com/anthra123x/desktop-control-skill.git ~/.gemini/config/skills/desktop-control

# Garantizar permisos de ejecución en scripts
chmod +x ~/.gemini/config/skills/desktop-control/scripts/*.sh \
         ~/.gemini/config/skills/desktop-control/scripts/*.mjs

# (Opcional) Preparar entorno si se sobreescriben variables
cp ~/.gemini/config/skills/desktop-control/.env.example ~/.gemini/config/skills/desktop-control/.env
```

### Verificación inicial del endpoint CDP

```bash
# Comprueba el puerto 9222 y lanza el navegador si estaba cerrado
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs status --launch
```

---

## 7. Uso, contratos y endpoints principales

### A. CLI CDP (`scripts/cdp-cli.mjs`)

| Comando | Parámetros y banderas | Salida JSON / Efecto |
| :--- | :--- | :--- |
| `status` | `[--launch] [--cdp-url <url>]` | Verifica conectividad con `/json/version` y reporta `{ cdpUrl, version, launched, openTabs }`. |
| `tabs` | `[--cdp-url <url>]` | Lista targets `type === 'page'` abiertos (`id`, `title`, `url`) en modo solo lectura. |
| `audit` | `<url> [--routes "/,/login"] [--mobile] [--desktop-only] [--full-page] [--out-dir <dir>] [--reduced-motion] [--background] [--cdp-url <url>]` | Audita cada ruta/viewport, captura PNGs opcionales y reporta overflow horizontal, imágenes rotas, errores de consola y respuestas HTTP `>= 400`. |
| `skeleton` | `<url> --match <pattern> [--out <png>] [--background] [--cdp-url <url>]` | Pausa peticiones coincidentes vía `Fetch.enable`, mide `[aria-busy="true"]` y skeletons, captura estado de carga y reanuda la red. |
| `eval` | `<url> "<js>" [--mobile] [--out <png>] [--full-page] [--background] [--cdp-url <url>]` | Evalúa una expresión JS sobre la página asentada en pestaña aislada y retorna `{ value, screenshot, telemetry }`. |

### B. API programática ESM (`scripts/cdp-browser.mjs`)

- **Constantes exportadas**:
  - `DEFAULT_CDP_URL`: `process.env.CDP_URL || 'http://127.0.0.1:9222'`
  - `VIEWPORT_PRESETS`: `desktop` (`1440x900`), `laptop` (`1280x800`), `tablet` (`768x1024`, móvil), `mobile` (`390x844`, móvil, DPR 2), `wide` (`1920x1080`).
- **Funciones exportadas**:
  - `getCdpVersion(cdpUrl?)`
  - `listCdpTargets(cdpUrl?)`
  - `ensureCdpBrowser({ cdpUrl?, launchIfClosed?, timeoutMs? })`
  - `openIsolatedTab({ url?, cdpUrl?, launchIfClosed?, activate?, restorePreviousOnClose?, viewport?, enableDomains? })`
  - `withCdpTab(options, async (tab) => ...)`
- **Métodos principales de `CdpTab`**:
  - Navegación y ciclo: `navigate(url, opts)`, `reload(opts)`, `bringToFront()`, `waitUntilSettled(opts)`, `waitForSelector(sel, timeoutMs)`, `waitForText(needle, timeoutMs)`, `waitForPath(expectedPath, opts)`, `close()`.
  - Emulación e interacción: `setViewport(presetOrSize)`, `emulateReducedMotion(enabled)`, `clickSelector(sel)`, `clickText(needle, opts)`, `clickNav(href, opts)`, `fillInput(selectorOrLabel, value)`, `selectOption(selectorOrLabel, valueOrLabel)`, `pressKey(keyName)`.
  - Intercepción y telemetría: `pauseMatching(urlPatterns, callback)`, `mockRoute(urlPattern, responder, callback)`, `inspectMotion(selectors)`, `auditPage({ ignoreStatuses? })`, `clearTelemetry()`, `screenshot(outPath, { fullPage?, format? })`, `eval(expression)`.

### C. Scripts nativos de escritorio (`scripts/*.sh`)

| Script | Comandos soportados | Descripción técnica |
| :--- | :--- | :--- |
| `hypr-manager.sh` | `list`, `list-json`, `monitors`, `workspaces`, `active`, `move <ws> <target>`, `focus-window <target>`, `focus-ws <ws>`, `close <target>`, `ensure-browser [port] [ws]`, `isolate <url> <ws>` | Resuelve direcciones `0x...`, clases o títulos vía `hyprctl -j` y despacha acciones `hl.dsp.*` o lanza navegador aislado. |
| `desktop-vision.sh` | `screen <out.png>`, `focused <out.png>`, `monitor <out.png> <name>`, `window <out.png> [target]`, `info` | Captura PNGs con `grim` usando monitor enfocado o geometría calculada desde `hyprctl clients -j`. |
| `desktop-input.sh` | `type <target\|-> <text>`, `paste <target\|-> <text> [ctrl+v]`, `key <target\|-> <combo>` | Enfoca la ventana objetivo (o usa foco actual con `-`) y envía pulsaciones con `wtype` o pegado UTF-8 vía `wl-copy`. |
| `clipboard-sync.sh` | `copy [text]`, `paste`, `paste-clean`, `clear` | Interfaz estable sobre `wl-copy` y `wl-paste` (sin salto de línea final en `paste-clean`). |

---

## 8. Scripts disponibles y suite de pruebas

No requiere instalación de dependencias ni compilación. Validación estática y de humo ejecutable localmente:

```bash
# Chequeo sintáctico de módulos ESM (Node >= 24)
node --check scripts/cdp-browser.mjs
node --check scripts/cdp-cli.mjs

# Chequeo sintáctico de scripts Bash
bash -n scripts/hypr-manager.sh scripts/desktop-vision.sh scripts/desktop-input.sh scripts/clipboard-sync.sh

# Validación de ayuda CLI y estado CDP en vivo
node scripts/cdp-cli.mjs help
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
