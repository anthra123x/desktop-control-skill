export const DEFAULT_CDP_URL: string;
export const SKILL_DIR: string;

export const DEFAULT_TIMEOUTS: Readonly<{
  navigate: number;
  settled: number;
  selector: number;
  text: number;
  path: number;
  networkIdle: number;
  browserLaunch: number;
  skeletonPause: number;
  poll: number;
  settledPoll: number;
  postSettle: number;
}>;

export const VIEWPORT_PRESETS: Readonly<
  Record<
    'desktop' | 'laptop' | 'tablet' | 'mobile' | 'wide',
    Readonly<{
      width: number;
      height: number;
      deviceScaleFactor: number;
      mobile: boolean;
    }>
  >
>;

export const DEFAULT_MOTION_SELECTORS: readonly string[];

export interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  windowsVirtualKeyCode: number;
  text?: string;
}

export const KEY_DEFS: Readonly<Record<string, KeyDef>>;

export interface ViewportConfig {
  width: number;
  height: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
  exactCssViewport?: boolean;
}

export type ViewportSpec = keyof typeof VIEWPORT_PRESETS | `${number}x${number}` | ViewportConfig;

export interface CookieInput {
  name: string;
  value?: string;
  url?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  expires?: number;
}

export interface WaitUntilSettledOptions {
  timeoutMs?: number;
  minBodyLen?: number;
  stableChecks?: number;
  pollMs?: number;
  postSettleMs?: number;
  loadingSelector?: string;
  loadingTextPattern?: string | null;
}

export interface WaitForNetworkIdleOptions {
  timeoutMs?: number;
  idleTimeMs?: number;
  maxInflight?: number;
  pollMs?: number;
  ignoreUrlPatterns?: Array<string | RegExp>;
  ignoreTypes?: string[];
}

export interface ScrollOptions {
  x?: number;
  y?: number;
  top?: number;
  left?: number;
  deltaX?: number;
  deltaY?: number;
  selector?: string;
  behavior?: 'instant' | 'smooth' | 'auto';
  pierce?: boolean;
}

export interface AuditReport {
  url: string;
  path: string;
  title: string;
  viewport: { width: number; height: number };
  visibilityState: string;
  horizontalOverflowPx: number;
  overflowingElements: Array<{ tag: string; className: string; overflowPx: number }>;
  brokenImages: Array<string | null>;
  busyNodes: number;
  headings: string[];
  textLength: number;
  consoleErrors: string[];
  httpErrors: Array<{ url: string; status: number; statusText: string }>;
  failedRequests: Array<{ url: string; errorText: string }>;
  warnings: string[];
  dialogs: Array<{ type: string; message: string; defaultPrompt: string; url: string }>;
}

export function parseViewportSpec(spec: ViewportSpec): ViewportConfig;
export function resolveKeyCombo(keyOrCombo: string): { def: KeyDef; modifiers: number };
export function getCdpVersion(cdpUrl?: string): Promise<Record<string, any>>;
export function listCdpTargets(cdpUrl?: string): Promise<Array<Record<string, any>>>;
export function detectActivePageId(
  cdpUrl?: string,
  options?: { timeoutMs?: number },
): Promise<string | null>;
export function ensureCdpBrowser(options?: {
  cdpUrl?: string;
  launchIfClosed?: boolean;
  timeoutMs?: number;
  bin?: string;
  profileDir?: string;
}): Promise<{
  cdpUrl: string;
  version: Record<string, any>;
  launched: boolean;
  bin: string | null;
  profileDir: string | null;
}>;

export interface DesktopInfo {
  id: string;
  session: 'native' | 'wayland' | 'x11' | 'headless';
  supported: boolean;
}

export function detectOs(): {
  platform: string;
  arch: string;
  type: string;
  release: string;
  isWindows: boolean;
  isMac: boolean;
  isLinux: boolean;
};
export function detectDesktop(env?: NodeJS.ProcessEnv, platform?: string): DesktopInfo;
export function resolveBrowserExecutable(
  env?: NodeJS.ProcessEnv,
  platform?: string,
): { bin: string; source: 'env' | 'auto' } | null;
export function resolveProfileDir(env?: NodeJS.ProcessEnv): string;
export function whichSync(command: string, env?: NodeJS.ProcessEnv): string | null;

export class CdpTab {
  targetId: string;
  cdpUrl: string;
  defaultTimeoutMs: number | null;
  consoleErrors: string[];
  httpErrors: Array<{ url: string; status: number; statusText: string }>;
  failedRequests: Array<{ url: string; errorText: string }>;
  warnings: string[];
  dialogs: Array<{ type: string; message: string; defaultPrompt: string; url: string }>;
  closed: boolean;

  on(method: string, handler: (params: any) => void): () => void;
  send<T = any>(
    method: string,
    params?: Record<string, any>,
    options?: { timeoutMs?: number },
  ): Promise<T>;
  eval<T = any>(expression: string): Promise<T>;
  bringToFront(): Promise<void>;
  setViewport(presetOrSize: ViewportSpec): Promise<void>;
  emulateReducedMotion(enabled?: boolean): Promise<void>;
  navigate(
    url: string,
    options?: { waitUntil?: boolean; timeoutMs?: number; settleOptions?: WaitUntilSettledOptions },
  ): Promise<(Record<string, any> & { retried: boolean }) | null>;
  reload(options?: {
    ignoreCache?: boolean;
    waitUntil?: boolean;
    timeoutMs?: number;
    settleOptions?: WaitUntilSettledOptions;
  }): Promise<Record<string, any> | null>;
  waitUntilSettled(options?: WaitUntilSettledOptions): Promise<Record<string, any>>;
  waitForNetworkIdle(
    options?: WaitForNetworkIdleOptions,
  ): Promise<{ inflight: number; idleElapsedMs: number }>;
  waitForSelector(selector: string, timeoutMs?: number, options?: { pierce?: boolean }): Promise<number>;
  waitForText(needle: string, timeoutMs?: number): Promise<boolean>;
  waitForPath(
    expectedPath: string | RegExp,
    options?: { timeoutMs?: number; waitUntil?: boolean; settleOptions?: WaitUntilSettledOptions },
  ): Promise<any>;
  clickSelector(selector: string, options?: { pierce?: boolean; trusted?: boolean }): Promise<void>;
  clickText(
    needle: string,
    options?: { selector?: string; exact?: boolean; pierce?: boolean },
  ): Promise<void>;
  clickNav(href: string, settleOptions?: WaitUntilSettledOptions): Promise<Record<string, any>>;
  hover(
    selector: string,
    options?: { delayMs?: number; pierce?: boolean },
  ): Promise<{ x: number; y: number }>;
  scroll(
    options?: ScrollOptions,
  ): Promise<{ scrollX: number; scrollY: number; scrollWidth: number; scrollHeight: number }>;
  dragAndDrop(
    fromSelector: string,
    toSelector: string,
    options?: { steps?: number; stepDelayMs?: number; pierce?: boolean },
  ): Promise<{ from: { x: number; y: number }; to: { x: number; y: number }; steps: number }>;
  fillInput(selectorOrLabel: string, value: string, options?: { pierce?: boolean }): Promise<void>;
  selectOption(
    selectorOrLabel: string,
    valueOrLabel: string,
    options?: { pierce?: boolean },
  ): Promise<void>;
  uploadFile(
    selector: string,
    filePaths: string | string[],
    options?: { pierce?: boolean },
  ): Promise<string[]>;
  pressKey(keyName: string): Promise<void>;
  getCookies(options?: { urls?: string[] }): Promise<Array<Record<string, any>>>;
  setCookie(cookie: CookieInput): Promise<boolean>;
  deleteCookie(name: string, options?: { url?: string; domain?: string; path?: string }): Promise<void>;
  clearCookies(options?: { urls?: string[] }): Promise<number>;
  pauseMatching<T>(
    urlPatterns: string[],
    callback: (ctl: { getPausedCount: () => number; continueAll: () => Promise<void> }) => Promise<T>,
  ): Promise<T>;
  mockRoute<T>(
    urlPattern: string,
    responder:
      | { status?: number; headers?: Record<string, string>; body?: any }
      | ((request: any) => Promise<any> | any),
    callback: () => Promise<T>,
  ): Promise<T>;
  inspectMotion(selectors?: string[]): Promise<Record<string, any>>;
  auditPage(options?: { ignoreStatuses?: number[] }): Promise<AuditReport>;
  clearTelemetry(): void;
  screenshot(
    outPath: string,
    options?: {
      fullPage?: boolean;
      format?: 'png' | 'jpeg' | 'webp';
      quality?: number;
      clip?: { x: number; y: number; width: number; height: number; scale?: number };
    },
  ): Promise<string>;
  screenshotSelector(
    selector: string,
    outPath: string,
    options?: {
      format?: 'png' | 'jpeg' | 'webp';
      quality?: number;
      pierce?: boolean;
    },
  ): Promise<string>;
  close(): Promise<void>;
}

export interface OpenTabOptions {
  url?: string;
  cdpUrl?: string;
  launchIfClosed?: boolean;
  activate?: boolean;
  restorePreviousOnClose?: boolean;
  viewport?: ViewportSpec;
  enableDomains?: boolean;
  defaultTimeoutMs?: number | null;
  autoHandleDialogs?: 'dismiss' | 'accept' | false;
}

export function openIsolatedTab(options?: OpenTabOptions): Promise<CdpTab>;
export function withCdpTab<T>(
  options: string | OpenTabOptions,
  fn: (tab: CdpTab) => Promise<T>,
): Promise<T>;

