---
name: desktop-control
description: >-
  Direct, zero-dependency control of the user's browser (Chrome/Brave CDP on port 9222 via native Node 24 WebSocket), Hyprland 0.57 multi-monitor desktop, Wayland screenshots/clipboard/input, and interactive browser workflows across any project. Use for automated multi-route UI verification, responsive desktop/mobile overflow audits, skeleton & Fetch interception testing, CSS/motion telemetry, console/HTTP error checks, screenshots, window isolation, or native desktop control.
---

# Desktop & Browser Control

Skill universal y multiproyecto para controlar de forma autónoma, determinista y no destructiva el navegador vivo vía **Chrome DevTools Protocol (CDP)** y el entorno de escritorio **Hyprland / Wayland en CachyOS**.

## 1. Matriz de Selección de Modo

Elige el mecanismo de menor fricción según la tarea:

| Necesidad | Herramienta recomendada | Por qué |
| :--- | :--- | :--- |
| Auditoría visual multipágina, desktop + móvil, overflow, imágenes rotas, capturas puntuales, espera o interacción CLI rápida | [cdp-cli.mjs](./scripts/cdp-cli.mjs) (`audit`, `screenshot`, `wait`, `click`, `fill`, `skeleton`, `eval`) | Cero dependencias npm; abre pestaña aislada, ejecuta la acción, captura PNGs/errores y cierra limpiamente. |
| Flujo E2E programático (login, formularios Shadow DOM / `contenteditable`, uploads, cookies, hover/drag-and-drop, mocks/pausa `Fetch`, animaciones) | Importar [cdp-browser.mjs](./scripts/cdp-browser.mjs) en script temporal (`scratch/`) | `withCdpTab`, `fillInput` real (`Input.insertText`), `hover`, `scroll`, `uploadFile`, `dragAndDrop`, `waitForNetworkIdle`, `pauseMatching`, `inspectMotion` y cierre garantizado en `finally`. |
| Ventanas nativas OS, workspaces, capturas por monitor (`eDP-1`, `HDMI-A-1`), teclado/scroll/portapapeles Linux | [hypr-manager.sh](./scripts/hypr-manager.sh), [desktop-vision.sh](./scripts/desktop-vision.sh), [desktop-input.sh](./scripts/desktop-input.sh), [clipboard-sync.sh](./scripts/clipboard-sync.sh) | Validación previa de dependencias, control exacto por dirección `0x...` / clase / título, `grim`, `wtype` y `wl-clipboard` (incluyendo imágenes). |
| Exploración visual libre en sitios externos sin selectores conocidos o interacción guiada paso a paso | Subagente `browser` (`TypeName: "browser"`) | Mantiene contexto visual interactivo cuando no conviene un script CDP determinista. |

---

## 2. Arquitectura y Entorno Verificado

* **CDP en navegador vivo:** `http://127.0.0.1:9222` (configurable con `CDP_URL`). Brave (`/usr/bin/brave`) lee `~/.config/brave-flags.conf` con `--remote-debugging-port=9222`, Wayland Ozone y límites de memoria (`--renderer-process-limit=8`). Nunca invocar `/opt/brave-bin/brave` directo porque omite el archivo de flags.
* **Runtime CDP sin dependencias:** `node` (`>= 24.x`) incluye `fetch`, `WebSocket` y `node:test` nativos; cualquier proyecto web (React, Next, Vite, Laravel, Vue, HTML estático) se audita sin instalar Playwright ni Puppeteer en el repo. Incluye tipos en [cdp-browser.d.ts](./scripts/cdp-browser.d.ts) y constantes centralizadas en [config.mjs](./scripts/config.mjs).
* **Escritorio Hyprland `0.57.0+`:** `hypr-manager.sh` usa despachadores Lua nativos (`hl.dsp.*`) y detecta automáticamente la versión vía `hyprctl version -j` (con fallback Hyprlang para `< 0.57`). Soporta múltiples monitores (`eDP-1`, `HDMI-A-1`).
* **Hardware (i3-N305, 8 GB RAM):** Preferir pestañas CDP temporales (`withCdpTab`) frente a abrir ventanas nuevas (`isolate`). Cerrar siempre la pestaña/ventana creada al terminar.

---

## 3. Herramientas en `scripts/`

### A. CLI CDP instantánea (`scripts/cdp-cli.mjs`)

Opciones globales aplicables a cualquier comando: `--cdp-url <url>`, `--timeout <ms>` (o `CDP_TIMEOUT_MS`), `--viewport <preset|WxH>`, `--mobile`, `--compact` (JSON de una línea) y `--background`.

```bash
# Comprobar endpoint CDP (agrega --launch para iniciar Brave automáticamente si estaba cerrado)
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs status --launch

# Auditar múltiples rutas en Desktop (1440x900) y Móvil (390x844), capturando PNGs y errores
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs audit http://127.0.0.1:5173 \
  --routes "/,/login,/socios" --mobile --wait-idle --out-dir ./scratch/audit

# Captura puntual de página completa o recortada a un selector
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs screenshot http://127.0.0.1:5173/dashboard \
  --out ./scratch/card.png --selector ".summary-card" --viewport 1280x720

# Esperar condición (texto, selector, pathname o red inactiva)
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs wait http://127.0.0.1:5173 \
  --text "Panel" --network-idle --timeout 30000

# Click o llenado rápido one-off
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs click http://127.0.0.1:5173 \
  --text "Guardar" --wait-text "Guardado" --out ./scratch/after_click.png
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs fill http://127.0.0.1:5173/login \
  --label "Correo" --value "user@example.com" --submit --wait-path "/"

# Pausar peticiones API para comprobar y capturar skeletons de carga ([aria-busy="true"])
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs skeleton http://127.0.0.1:5173/ \
  --match "*api/*" --out ./scratch/skeleton.png

# Evaluar JS arbitrario en pestaña asentada
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs eval http://127.0.0.1:5173/ \
  "document.querySelectorAll('h1').length" --mobile
```

### B. Módulo reutilizable CDP (`scripts/cdp-browser.mjs`)

Para flujos E2E complejos, importar desde `~/.gemini/config/skills/desktop-control/scripts/cdp-browser.mjs` (con autocompletado en [cdp-browser.d.ts](./scripts/cdp-browser.d.ts)). Consulta plantillas listas en [cdp-recipes.md](./references/cdp-recipes.md).

Capacidades principales de `CdpTab` y `withCdpTab`:
* **Ciclo aislado, diálogos y timeouts:** `ensureCdpBrowser(...)`, `withCdpTab({ url, viewport, defaultTimeoutMs, autoHandleDialogs }, async (tab) => ...)`. Abre `about:blank` tras habilitar `Page/Runtime/Log/Network`, ejecuta `Page.bringToFront()`, tolera destrucción transitoria de contexto durante redirecciones, maneja diálogos nativos (`alert`/`confirm`/`prompt`, registrando en `tab.dialogs` sin colgar `eval`), compensa zoom/DPR y cierra únicamente su `targetId` en `finally` restaurando la pestaña previa del usuario.
* **Esperas deterministas:** `waitUntilSettled(...)`, `waitForNetworkIdle({ idleTimeMs, maxInflight, ignoreUrlPatterns })` (ignora `data:`, `blob:`, `WebSocket` y `EventSource`), `waitForSelector(sel)`, `waitForText(needle)`, `waitForPath(path)`. Los errores incluyen contexto diagnóstico `[url=..., viewport=..., readyState=...]`.
* **Interacciones reales:** `clickSelector(sel, { trusted })`, `clickText(txt, opts)`, `clickNav(href)`, `hover(sel)` (con corrección por zoom/escala vía `Page.getLayoutMetrics`), `scroll({ x, y, deltaX, deltaY, selector })`, `dragAndDrop(fromSel, toSel)`, `fillInput(selOrLabel, val)` (inputs, textareas, `contenteditable` y Shadow DOM abierto), `selectOption(selOrLabel, valOrLabel)`, `uploadFile(sel, paths)` (`DOM.setFileInputFiles`), `pressKey(combo)` (>28 teclas: navegación, `Delete`, `Home`/`End`, `PageUp`/`PageDown`, `F1`-`F12` y acordes `Control+a`, `Shift+Tab`).
* **Cookies por origen, red, capturas y telemetría:** `getCookies()`, `setCookie(cookie)`, `deleteCookie(name, opts)`, `clearCookies()` (borra únicamente cookies visibles del origen/URL indicado, nunca sesiones globales del usuario), `pauseMatching(patterns, fn)`, `mockRoute(pattern, responder, fn)`, `inspectMotion(selectors)` (selectores universales + `activeWebAnimations`), `auditPage()`, `screenshot(outPath, { fullPage, format, quality, clip })`, `screenshotSelector(sel, outPath)`.

### C. Gestor Hyprland (`scripts/hypr-manager.sh`)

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

### D. Visión Wayland (`scripts/desktop-vision.sh`)

Flags opcionales en cualquier comando de captura: `--scale <factor>`, `--format <png|jpeg|ppm>`, `--quality <0-100>` (JPEG), `--compression <0-9>` (PNG), `--cursor`.

```bash
scripts/desktop-vision.sh info                         # Monitores, resolución, escala y foco
scripts/desktop-vision.sh focused /ruta/monitor.png    # Captura limpia solo del monitor enfocado
scripts/desktop-vision.sh monitor /ruta/out.png HDMI-A-1 --scale 0.5
scripts/desktop-vision.sh screen /ruta/todo.png --compression 9
scripts/desktop-vision.sh window /ruta/win.png [addr|clase|txt] --cursor
```

### E. Teclado/Scroll Wayland (`scripts/desktop-input.sh`) y Portapapeles (`scripts/clipboard-sync.sh`)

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
| `CDP endpoint ... is not reachable` / `Connection refused` | Navegador cerrado o iniciado sin `--remote-debugging-port=9222` (p. ej. `/opt/brave-bin/brave` directo). | Ejecutar `node scripts/cdp-cli.mjs status --launch` o `scripts/hypr-manager.sh ensure-browser`. |
| `WebSocket error` o timeout inmediato en `/json/new` | Otro proceso ocupa el puerto `9222` o instancia congelada. | Inspeccionar `lsof -i :9222` o usar un puerto alternativo con `CDP_URL=http://127.0.0.1:9223`. |
| Captura completamente negra o animaciones en `0s` / `paused` | Pestaña abierta con `--background` (`activate: false`) o pantalla bloqueada en Wayland. | Omitir `--background` para forzar `Page.bringToFront()`; verificar sesión activa en `desktop-vision.sh info`. |
| `Error: missing required tools: grim` (o `wtype`, `jq`, `wl-copy`) | Falta utilidad de sistema en `$PATH`. | Instalar el paquete faltante (`grim`, `wtype`, `wl-clipboard`, `jq`, `curl`) en el host Arch/CachyOS. |
| `wtype` falla o `desktop-vision.sh` falla con error de display Wayland | Variables `WAYLAND_DISPLAY` o `XDG_RUNTIME_DIR` no exportadas en el entorno de ejecución. | Verificar `echo $WAYLAND_DISPLAY $HYPRLAND_INSTANCE_SIGNATURE` dentro de la sesión gráfica activa. |
| `wtype` no dispara `ctrl+<tecla>` en Chromium Wayland Ozone | `wtype 0.4` tiene pérdida del modificador `ctrl` al enviar keymap sintético a Ozone. | Usar `desktop-input.sh paste` (por defecto usa `shift+Insert`), atajos CDP `tab.pressKey('Control+...')` dentro de navegador, o `alt`/`shift` en `wtype`. |
| `hover` o `dragAndDrop` falla con `zero bounding box` | Elemento oculto (`display: none`), colapsado o fuera de una pestaña renderizada. | Esperar visibilidad previa con `waitForSelector` o abrir el contenedor/acordeón antes de interactuar. |

---

## 6. Extensión de la Skill

1. **Constantes, teclas y timeouts (`scripts/config.mjs`):** Agregar nuevos viewports en `VIEWPORT_PRESETS`, teclas en `KEY_DEFS` o timeouts por defecto en `DEFAULT_TIMEOUTS` (y reflejar overrides de entorno en `.env.example` y `README.md`).
2. **Métodos de `CdpTab` (`scripts/cdp-browser.mjs` + `scripts/cdp-browser.d.ts`):** Reutilizar `DOM_HELPERS_JS`, `this.#resolveTimeout(...)` y `this.#formatError(...)` para mantener soporte de Shadow DOM y contexto diagnóstico uniforme; declarar las firmas en `cdp-browser.d.ts`.
3. **Subcomandos CLI (`scripts/cdp-cli.mjs`):** Implementar el handler `cmdX(args)` aprovechando `commonTabOptions` / `applyPostWaitAndCapture` y registrarlo en el mapa `COMMANDS` (y `BOOLEAN_FLAGS` si introduce nuevas banderas booleanas).
4. **Scripts shell (`scripts/common.sh` + `scripts/*.sh`):** Declarar dependencias externas vía `check_deps`, reutilizar `resolve_window_addr` / `hypr_dispatch_action`, y añadir pruebas en `scripts/smoke-test.mjs` ejecutando `node --test scripts/smoke-test.mjs` tras cada cambio.
