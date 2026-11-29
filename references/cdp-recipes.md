# Recetas CDP Multiproyecto (`cdp-browser.mjs`)

Plantillas listas para adaptar en cualquier proyecto web desde scripts temporales en el directorio `scratch/` de la conversación.

## 1. Smoke E2E completo (Login + CRUD + Consola/HTTP `0` errores)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(os.homedir(), '.gemini/config/skills/desktop-control/scripts/cdp-browser.mjs')).href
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

## 2. Verificación determinista de Skeletons de Carga (`pauseMatching`)

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(os.homedir(), '.gemini/config/skills/desktop-control/scripts/cdp-browser.mjs')).href
);

const result = await withCdpTab({ url: 'http://127.0.0.1:5173/' }, async (tab) => {
  const loadingState = await tab.pauseMatching(['*api/v1/dashboard*'], async (ctl) => {
    await tab.reload({ waitUntil: false });
    await tab.waitForSelector('[aria-busy="true"]');
    await new Promise((r) => setTimeout(r, 150));
    const motion = await tab.inspectMotion(['.lobo-skeleton', '.lobo-view-enter']);
    const shot = await tab.screenshot('./scratch/loading_skeleton.png');
    await ctl.continueAll();
    return { pausedRequests: ctl.getPausedCount(), motion, shot };
  });

  await tab.waitUntilSettled();
  const settledShot = await tab.screenshot('./scratch/settled.png');
  return { loadingState, settledShot, audit: await tab.auditPage() };
});

console.log(JSON.stringify(result, null, 2));
```

## 3. Simulación de Error `500` / Estado Vacío (`mockRoute`) + `prefers-reduced-motion`

```js
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { withCdpTab } = await import(
  pathToFileURL(path.join(os.homedir(), '.gemini/config/skills/desktop-control/scripts/cdp-browser.mjs')).href
);

const res = await withCdpTab({ url: 'about:blank' }, async (tab) => {
  await tab.emulateReducedMotion(true);
  const reducedCheck = await tab.mockRoute(
    '*api/v1/items*',
    { status: 500, body: { error: { message: 'Simulated upstream error' } } },
    async () => {
      await tab.navigate('http://127.0.0.1:5173/', { waitUntil: false });
      await tab.waitForSelector('[role="alert"], main');
      const motion = await tab.inspectMotion(['.lobo-view-enter', '.lobo-modal-enter']);
      const shot = await tab.screenshot('./scratch/error_state.png');
      return { motion, shot };
    },
  );
  return reducedCheck;
});

console.log(JSON.stringify(res, null, 2));
```

