# Recetas CDP y Escritorio Multiproyecto (`cdp-browser.mjs` + Shell)

Plantillas listas para adaptar en cualquier proyecto web o aplicación nativa desde scripts temporales en `scratch/`.

> Los imports resuelven `DESKTOP_CONTROL_DIR` o, si no está definida, el directorio actual (`cwd`). Ejecuta con `DESKTOP_CONTROL_DIR="$SKILL_DIR" node scratch/tu-script.mjs` cuando el scratch viva fuera de la skill.

---

## 1. Smoke E2E completo (Login + Consola/HTTP `0` errores)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const report = await withCdpTab({ url: 'http://127.0.0.1:5173/login', viewport: 'desktop' }, async (tab) => {
  await tab.waitForText('Iniciar sesión');
  await tab.fillInput('Correo', 'usuario@ejemplo.com');
  await tab.fillInput('Contraseña', 'secreto');
  await tab.clickText('Ingresar');
  await tab.waitForPath('/');

  const desktopAudit = await tab.auditPage();
  const desktopShot = await tab.screenshot('./scratch/desktop_home.png');

  await tab.setViewport('mobile');
  const mobileAudit = await tab.auditPage();
  const mobileShot = await tab.screenshot('./scratch/mobile_home.png');

  return { desktopAudit, mobileAudit, shots: [desktopShot, mobileShot] };
});

console.log(JSON.stringify(report, null, 2));
```

---

## 2. Verificación determinista de Skeletons de Carga (`pauseMatching`)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const result = await withCdpTab({ url: 'http://127.0.0.1:5173/' }, async (tab) => {
  const loadingState = await tab.pauseMatching(['*api/v1/dashboard*'], async (ctl) => {
    await tab.reload({ waitUntil: false });
    await tab.waitForSelector('[aria-busy="true"], [class*="skeleton"]');
    await new Promise((r) => setTimeout(r, 150));
    const motion = await tab.inspectMotion(['[class*="skeleton"]', '[class*="animate"]', '[aria-busy="true"]']);
    const shot = await tab.screenshot('./scratch/loading_skeleton.png');
    const pausedRequests = ctl.getPausedCount();
    await ctl.continueAll();
    return { pausedRequests, motion, shot };
  });

  await tab.waitUntilSettled();
  const settledShot = await tab.screenshot('./scratch/settled.png');
  return { loadingState, settledShot, audit: await tab.auditPage() };
});

console.log(JSON.stringify(result, null, 2));
```

---

## 3. Simulación de Error `500` / Estado Vacío (`mockRoute`) + `prefers-reduced-motion`

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const res = await withCdpTab({ url: 'about:blank' }, async (tab) => {
  await tab.emulateReducedMotion(true);
  return tab.mockRoute(
    '*api/v1/items*',
    { status: 500, body: { error: { message: 'Simulated upstream error' } } },
    async () => {
      await tab.navigate('http://127.0.0.1:5173/', { waitUntil: false });
      await tab.waitForSelector('[role="alert"], main');
      const motion = await tab.inspectMotion();
      const shot = await tab.screenshot('./scratch/error_state.png');
      return { motion, shot, audit: await tab.auditPage({ ignoreStatuses: [500] }) };
    },
  );
});

console.log(JSON.stringify(res, null, 2));
```

---

## 4. Auditoría de Accesibilidad y Semántica (`auditPage` + ARIA/Labels/Focus)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const a11y = await withCdpTab({ url: 'http://127.0.0.1:5173/', viewport: 'desktop' }, async (tab) => {
  const baseAudit = await tab.auditPage();
  const domA11y = await tab.eval(`(() => {
    const h1Count = document.querySelectorAll('h1').length;
    const landmarks = Array.from(document.querySelectorAll('header, nav, main, footer, [role="main"]'))
      .map((el) => el.getAttribute('role') || el.tagName.toLowerCase());
    const unlabeledInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea'))
      .filter((el) => {
        const id = el.getAttribute('id');
        const hasFor = id && document.querySelector(\`label[for="\${id}"]\`);
        const wrapped = el.closest('label');
        return !hasFor && !wrapped && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby');
      })
      .map((el) => el.name || el.id || el.type);
    const missingAlt = Array.from(document.querySelectorAll('img:not([alt])')).map((img) => img.src);
    return { h1Count, landmarks, unlabeledInputs, missingAlt };
  })()`);

  return { baseAudit, domA11y };
});

console.log(JSON.stringify(a11y, null, 2));
```

---

## 5. Matriz Visual Responsiva (`desktop` -> `laptop` -> `tablet` -> `mobile`)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const presets = ['desktop', 'laptop', 'tablet', 'mobile'];
const matrix = await withCdpTab({ url: 'http://127.0.0.1:5173/', viewport: 'desktop' }, async (tab) => {
  const out = [];
  for (const preset of presets) {
    await tab.setViewport(preset);
    await new Promise((r) => setTimeout(r, 150));
    const audit = await tab.auditPage();
    const shot = await tab.screenshot(`./scratch/responsive_${preset}.png`, { fullPage: true });
    out.push({
      preset,
      viewport: audit.viewport,
      horizontalOverflowPx: audit.horizontalOverflowPx,
      overflowingElements: audit.overflowingElements,
      shot,
    });
  }
  return out;
});

console.log(JSON.stringify(matrix, null, 2));
```

---

## 6. Formulario Completo con Select, Upload, Cookies y `waitForNetworkIdle`

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const result = await withCdpTab({ url: 'http://127.0.0.1:5173/profile', defaultTimeoutMs: 30000 }, async (tab) => {
  await tab.setCookie({ name: 'qa_flag', value: 'enabled' });
  await tab.reload();

  await tab.fillInput('Nombre completo', 'Ana Pérez');
  await tab.selectOption('Rol', 'Editor');
  await tab.uploadFile('input[type="file"]', './scratch/avatar.png');
  await tab.hover('button[type="submit"]');
  await tab.clickText('Guardar cambios');

  const idle = await tab.waitForNetworkIdle({ idleTimeMs: 400 });
  await tab.waitForText('Perfil actualizado');
  const shot = await tab.screenshot('./scratch/profile_saved.png');

  await tab.deleteCookie('qa_flag');
  return { idle, shot, audit: await tab.auditPage() };
});

console.log(JSON.stringify(result, null, 2));
```

---

## 7. Telemetría de Rendimiento y Pintado (`PerformanceNavigationTiming` + Paint)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(process.env.DESKTOP_CONTROL_DIR || process.cwd(), 'scripts/cdp-browser.mjs')).href
);

const perf = await withCdpTab({ url: 'http://127.0.0.1:5173/' }, async (tab) => {
  await tab.waitForNetworkIdle({ idleTimeMs: 500 });
  const timings = await tab.eval(`(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(
      performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)]),
    );
    const resources = performance.getEntriesByType('resource');
    const slowest = [...resources]
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 5)
      .map((r) => ({ name: r.name, type: r.initiatorType, durationMs: Math.round(r.duration) }));
    return {
      ttfbMs: nav ? Math.round(nav.responseStart - nav.requestStart) : null,
      domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
      paints,
      resourceCount: resources.length,
      slowest,
    };
  })()`);

  return { timings, motion: await tab.inspectMotion() };
});

console.log(JSON.stringify(perf, null, 2));
```

---

## 8. Prueba de Aplicación Nativa en Escritorio

Portable: `desktop.mjs` (cualquier backend). Extras Hyprland: `desktop-vision.sh` + `desktop-input.sh`.

```bash
# Backend-agnóstico (Linux/macOS/Windows)
SKILL="${DESKTOP_CONTROL_DIR:-$(pwd)}"
node "$SKILL/scripts/desktop.mjs" info
node "$SKILL/scripts/desktop.mjs" capture --out ./scratch/native_before.png
node "$SKILL/scripts/desktop.mjs" windows
node "$SKILL/scripts/desktop.mjs" focus "zathura"
node "$SKILL/scripts/desktop.mjs" key ctrl+PageDown
node "$SKILL/scripts/desktop.mjs" capture --out ./scratch/native_after.png
```

Extras específicos de Hyprland (solo si `doctor` reporta `hyprland`):

```bash
#!/usr/bin/env bash
set -euo pipefail

SKILL="${DESKTOP_CONTROL_DIR:-$(pwd)}/scripts"

# 1. Identificar monitores y ventana objetivo (p. ej. visor PDF o app nativa)
"$SKILL/desktop-vision.sh" info
"$SKILL/hypr-manager.sh" list

# 2. Enfocar, capturar estado inicial y recorrer páginas con scroll de teclado
"$SKILL/hypr-manager.sh" focus-window "zathura"
"$SKILL/desktop-vision.sh" window ./scratch/native_before.png "zathura" --scale 1
"$SKILL/desktop-input.sh" scroll "zathura" page-down 2 80
"$SKILL/desktop-vision.sh" window ./scratch/native_after.png "zathura"

# 3. Inspeccionar o transferir texto/imágenes vía portapapeles Wayland
"$SKILL/clipboard-sync.sh" copy-image ./scratch/native_after.png
"$SKILL/clipboard-sync.sh" types
```
