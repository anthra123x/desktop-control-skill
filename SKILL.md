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
| Auditoría visual multipágina, desktop + móvil, overflow, imágenes rotas, consola o HTTP `>= 400` en cualquier proyecto | [cdp-cli.mjs](./scripts/cdp-cli.mjs) (`audit`, `skeleton`, `eval`) | Cero dependencias npm; abre pestaña aislada, captura PNGs, recolecta errores y cierra limpiamente. |
| Flujo E2E programático (login, formularios React/Vue, mocks/pausa `Fetch`, modales, animaciones, roundtrips) | Importar [cdp-browser.mjs](./scripts/cdp-browser.mjs) en script temporal (`scratch/`) | `withCdpTab`, `fillInput` real (`Input.insertText`), `pauseMatching`, `inspectMotion` y cierre garantizado en `finally`. |
| Ventanas nativas OS, workspaces, capturas por monitor (`eDP-1`, `HDMI-A-1`), teclado/portapapeles Linux | [hypr-manager.sh](./scripts/hypr-manager.sh), [desktop-vision.sh](./scripts/desktop-vision.sh), [desktop-input.sh](./scripts/desktop-input.sh), [clipboard-sync.sh](./scripts/clipboard-sync.sh) | Control exacto por dirección `0x...` / clase / título y `grim`/`wtype`/`wl-copy`. |
| Exploración visual libre en sitios externos sin selectores conocidos o interacción guiada paso a paso | Subagente `browser` (`TypeName: "browser"`) | Mantiene contexto visual interactivo cuando no conviene un script CDP determinista. |

---

## 2. Arquitectura y Entorno Verificado

* **CDP en navegador vivo:** `http://127.0.0.1:9222` (configurable con `CDP_URL`). Brave (`/usr/bin/brave`) lee `~/.config/brave-flags.conf` con `--remote-debugging-port=9222`, Wayland Ozone y límites de memoria (`--renderer-process-limit=8`). Nunca invocar `/opt/brave-bin/brave` directo porque omite el archivo de flags.
* **Runtime CDP sin dependencias:** `node` (v24.21.0) incluye `fetch` y `WebSocket` nativos; cualquier proyecto web (React, Next, Vite, Laravel, Vue, HTML estático) se audita sin instalar Playwright ni Puppeteer en el repo.
* **Escritorio Hyprland `0.57.0`:** Usa despachadores Lua (`hl.dsp.*`). Soporta múltiples monitores (`eDP-1`, `HDMI-A-1`).
* **Hardware (i3-N305, 8 GB RAM):** Preferir pestañas CDP temporales (`withCdpTab`) frente a abrir ventanas nuevas (`isolate`). Cerrar siempre la pestaña/ventana creada al terminar.

---

## 3. Herramientas en `scripts/`

### A. CLI CDP instantánea (`scripts/cdp-cli.mjs`)

Ejecuta validaciones en cualquier URL local o remota sin crear archivos auxiliares:

```bash
# Comprobar endpoint CDP (agrega --launch para iniciar Brave automáticamente si estaba cerrado)
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs status --launch

# Auditar múltiples rutas en Desktop (1440x900) y Móvil (390x844), capturando PNGs y errores
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs audit http://127.0.0.1:5173 \
  --routes "/,/login,/socios" --mobile --out-dir ./scratch/audit

# Pausar peticiones API para comprobar y capturar skeletons de carga ([aria-busy="true"])
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs skeleton http://127.0.0.1:5173/ \
  --match "*api/*" --out ./scratch/skeleton.png

# Evaluar JS arbitrario en pestaña asentada
node ~/.gemini/config/skills/desktop-control/scripts/cdp-cli.mjs eval http://127.0.0.1:5173/ \
  "document.querySelectorAll('h1').length" --mobile
```

### B. Módulo reutilizable CDP (`scripts/cdp-browser.mjs`)

Para scripts de prueba complejos en cualquier repo (sin duplicar boilerplate WebSocket), importar desde `~/.gemini/config/skills/desktop-control/scripts/cdp-browser.mjs`. Consulta recetas listas para copiar en [cdp-recipes.md](./references/cdp-recipes.md).

Capacidades principales de `CdpTab` y `withCdpTab`:
* `ensureCdpBrowser({ launchIfClosed: true })` y `withCdpTab({ url, viewport }, async (tab) => ...)`: crea pestaña desde `about:blank` tras habilitar dominios `Page/Runtime/Log/Network` (captura errores desde el primer byte), llama `Page.bringToFront()` (evita que Chromium congele animaciones CSS en segundo plano) y en `finally` cierra solo su `targetId` restaurando el foco a la pestaña previa del usuario.
* `waitUntilSettled(...)`: verifica `readyState === 'complete'`, cero nodos `[aria-busy="true"], [role="progressbar"]`, todas las `<img>` visibles cargadas (`complete && naturalWidth > 0`) y estabilidad de 2 muestreos consecutivos.
* Interacciones compatibles con React/Vue/SPA: `clickText(texto)`, `clickSelector(sel)`, `clickNav(href)`, `fillInput(selectorOLabel, valor)` (usa `Input.insertText`), `selectOption(selectorOLabel, valorOLabel)`, `pressKey('Enter' | 'Escape')`.
* Simulación y diagnóstico: `setViewport('desktop' | 'laptop' | 'tablet' | 'mobile' | 'wide')`, `emulateReducedMotion(true)`, `pauseMatching(patterns, fn)`, `mockRoute(pattern, responder, fn)`, `inspectMotion(selectors)`, `auditPage()`, `screenshot(outPath, { fullPage })`.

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

```bash
scripts/desktop-vision.sh info                       # Monitores, resolución, escala y foco
scripts/desktop-vision.sh focused /ruta/monitor.png  # Captura limpia solo del monitor enfocado (1920x1080)
scripts/desktop-vision.sh monitor /ruta/out.png HDMI-A-1 # Captura monitor específico (eDP-1 / HDMI-A-1)
scripts/desktop-vision.sh screen /ruta/todo.png      # Captura completa combinada de escritorio
scripts/desktop-vision.sh window /ruta/win.png [addr|clase|txt] # Recorte exacto de ventana
```

### E. Teclado nativo Wayland (`scripts/desktop-input.sh`) y Portapapeles (`scripts/clipboard-sync.sh`)

```bash
scripts/desktop-input.sh type <target|-> "texto"     # Teclea texto directo con wtype
scripts/desktop-input.sh paste <target|-> "texto con tildes" [ctrl+v] # Pega vía wl-copy (ideal para UTF-8)
scripts/desktop-input.sh key <target|-> ctrl+l       # Combinación de teclas (ctrl, shift, alt, super, Return, Escape)
scripts/clipboard-sync.sh copy "texto"               # Copia seguro con printf
scripts/clipboard-sync.sh paste-clean                # Lee portapapeles sin salto de línea final
```

---

## 4. Reglas Operativas y Errores Comunes a Evitar

1. **Hermetismo estricto:** Nunca cerrar ni modificar pestañas o ventanas personales del usuario (YouTube Music, WhatsApp, Docs, otros proyectos). Cerrar únicamente la pestaña creada por el agente (`tab.close()` o `withCdpTab`).
2. **Inspección visual real:** Tras generar capturas PNG (desktop, móvil o skeletons), abrir las imágenes relevantes con `read_file` para inspeccionar visualmente jerarquía, contrastes, recorte de textos y alineación; no fiarse solo de contadores DOM.
3. **Resolución de `visibilityState`:** Si una auditoría requiere medir animaciones CSS, keyframes o transiciones, no usar `--background` (`activate: false`), ya que Chromium pausa animaciones en pestañas ocultas.
4. **Cero evasión de seguridad o CAPTCHA:** Si una URL exige login real no provisto o muestra un CAPTCHA / anti-bot, detenerse e informar al usuario.
