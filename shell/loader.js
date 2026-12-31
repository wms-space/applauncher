/**
 * AppLauncher shell
 *
 * Injected at build time into every HTML page of the packaged web app. It adds
 * the desktop-app behaviour around the page: a localized context menu, keyboard
 * shortcuts, external links opened in the system browser and a small error
 * panel. Everything lives in a Shadow DOM so it cannot clash with the app.
 */
(() => {
  'use strict';

  if (window.__APPLAUNCHER_LOADED__) return;
  window.__APPLAUNCHER_LOADED__ = true;

  const config = Object.assign(
    { language: 'auto', contextMenu: true, errorOverlay: true },
    window.__APPLAUNCHER__ || {}
  );

  // -------------------------------------------------------------------------
  // i18n
  // -------------------------------------------------------------------------
  const STRINGS = {
    en: {
      menuLabel: 'App menu',
      back: 'Back',
      forward: 'Forward',
      reload: 'Reload',
      copy: 'Copy',
      selectAll: 'Select all',
      errorTitle: 'Something went wrong',
      errorMessage: 'The application ran into an unexpected error.',
      details: 'Details',
      close: 'Close',
      version: 'Version',
      released: 'Released',
    },
    zh: {
      menuLabel: '应用菜单',
      back: '后退',
      forward: '前进',
      reload: '重新加载',
      copy: '复制',
      selectAll: '全选',
      errorTitle: '应用出错了',
      errorMessage: '应用遇到了意外错误。',
      details: '详情',
      close: '关闭',
      version: '版本',
      released: '发布',
    },
    th: {
      menuLabel: 'เมนูแอป',
      back: 'ย้อนกลับ',
      forward: 'ไปข้างหน้า',
      reload: 'โหลดใหม่',
      copy: 'คัดลอก',
      selectAll: 'เลือกทั้งหมด',
      errorTitle: 'เกิดข้อผิดพลาด',
      errorMessage: 'แอปพลิเคชันเกิดข้อผิดพลาดที่ไม่คาดคิด',
      details: 'รายละเอียด',
      close: 'ปิด',
      version: 'เวอร์ชัน',
      released: 'เผยแพร่',
    },
  };

  function normalizeLanguage(value) {
    if (typeof value !== 'string') return null;
    const tag = value.toLowerCase();
    if (tag.startsWith('zh')) return 'zh';
    if (tag.startsWith('th')) return 'th';
    if (tag.startsWith('en')) return 'en';
    return null;
  }

  function detectLanguage() {
    if (config.language !== 'auto') {
      const forced = normalizeLanguage(config.language);
      if (forced) return forced;
    }
    const candidates = [];
    if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
    if (navigator.language) candidates.push(navigator.language);
    for (const candidate of candidates) {
      const language = normalizeLanguage(candidate);
      if (language) return language;
    }
    return 'en';
  }

  const language = detectLanguage();
  const t = (key) =>
    (STRINGS[language] && STRINGS[language][key]) || STRINGS.en[key] || key;

  const isMac = /mac/i.test(navigator.platform || navigator.userAgent);
  const modKey = isMac ? '⌘' : 'Ctrl';

  // -------------------------------------------------------------------------
  // Shadow host
  // -------------------------------------------------------------------------
  if (!document.documentElement) return;

  const host = document.createElement('div');
  host.setAttribute('data-applauncher', '');
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      pointer-events: none;
      color-scheme: light dark;
      --al-bg: #ffffff;
      --al-fg: #1f2328;
      --al-muted: #667085;
      --al-border: rgba(0, 0, 0, 0.1);
      --al-hover: rgba(0, 0, 0, 0.06);
      --al-shadow: 0 12px 32px rgba(0, 0, 0, 0.18), 0 2px 8px rgba(0, 0, 0, 0.08);
      --al-danger: #d1242f;
      --al-danger-bg: rgba(209, 36, 47, 0.1);
      --al-accent: #0969da;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
        "Noto Sans", "Noto Sans SC", "Noto Sans Thai", sans-serif;
      font-size: 13px;
      line-height: 1.45;
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --al-bg: #22272e;
        --al-fg: #e6edf3;
        --al-muted: #9aa4b2;
        --al-border: rgba(255, 255, 255, 0.12);
        --al-hover: rgba(255, 255, 255, 0.08);
        --al-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.3);
        --al-danger: #ff7b72;
        --al-danger-bg: rgba(255, 123, 114, 0.12);
        --al-accent: #4493f8;
      }
    }
    *, *::before, *::after { box-sizing: border-box; }

    .menu, .panel { pointer-events: auto; }

    .menu {
      position: fixed;
      min-width: 184px;
      padding: 6px;
      border-radius: 10px;
      background: var(--al-bg);
      color: var(--al-fg);
      border: 1px solid var(--al-border);
      box-shadow: var(--al-shadow);
      user-select: none;
    }
    .menu[hidden] { display: none; }
    .menu button {
      all: unset;
      display: flex;
      align-items: center;
      gap: 12px;
      width: 100%;
      padding: 7px 10px;
      border-radius: 6px;
      cursor: default;
      white-space: nowrap;
    }
    .menu button:hover:not(:disabled) { background: var(--al-hover); }
    .menu button:focus-visible { background: var(--al-hover); outline: none; }
    .menu button:disabled { opacity: 0.4; }
    .menu .shortcut {
      margin-left: auto;
      padding-left: 20px;
      opacity: 0.55;
      font-size: 11px;
    }
    .menu .separator {
      height: 1px;
      margin: 5px 8px;
      background: var(--al-border);
    }
    .menu .menu-meta {
      padding: 6px 10px 4px;
      color: var(--al-muted);
      font-size: 11px;
      line-height: 1.55;
      white-space: nowrap;
      user-select: none;
    }
    .menu .menu-meta .name {
      display: block;
      color: var(--al-fg);
      font-size: 12px;
      font-weight: 600;
      max-width: 260px;
      white-space: normal;
    }

    .panel {
      position: fixed;
      right: 16px;
      bottom: 16px;
      width: min(420px, calc(100vw - 32px));
      max-height: min(70vh, 560px);
      overflow: auto;
      padding: 16px;
      border-radius: 12px;
      background: var(--al-bg);
      color: var(--al-fg);
      border: 1px solid var(--al-border);
      border-left: 3px solid var(--al-danger);
      box-shadow: var(--al-shadow);
    }
    .panel[hidden] { display: none; }
    .panel-header { display: flex; align-items: flex-start; gap: 10px; }
    .panel-icon {
      flex: none;
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: var(--al-danger-bg);
      color: var(--al-danger);
      font-weight: 700;
    }
    .panel-heading { flex: 1; min-width: 0; }
    .panel-heading h2 { margin: 0; font-size: 14px; font-weight: 600; }
    .panel-heading p { margin: 2px 0 0; color: var(--al-muted); }
    .panel-close {
      all: unset;
      flex: none;
      padding: 0 4px;
      font-size: 18px;
      line-height: 1;
      color: var(--al-muted);
      border-radius: 4px;
      cursor: default;
    }
    .panel-close:hover { color: var(--al-fg); background: var(--al-hover); }
    .panel details { margin-top: 12px; }
    .panel summary { color: var(--al-muted); cursor: default; }
    .panel pre {
      margin: 8px 0 0;
      padding: 10px;
      max-height: 160px;
      overflow: auto;
      border-radius: 8px;
      background: rgba(127, 127, 127, 0.12);
      white-space: pre-wrap;
      word-break: break-word;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
    }
    .panel-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 14px;
    }
    .panel-actions button {
      all: unset;
      padding: 6px 14px;
      border-radius: 6px;
      border: 1px solid var(--al-border);
      color: var(--al-fg);
      cursor: default;
    }
    .panel-actions button:hover { background: var(--al-hover); }
    .panel-actions button.primary {
      color: #ffffff;
      background: var(--al-accent);
      border-color: transparent;
    }
    .panel-actions button.primary:hover { filter: brightness(1.08); }
  `;
  shadow.appendChild(style);

  // -------------------------------------------------------------------------
  // Context menu
  // -------------------------------------------------------------------------
  let savedRange = null;
  let savedInputSelection = null;
  let savedActiveElement = null;

  function isTextInput(element) {
    return (
      !!element &&
      (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') &&
      typeof element.selectionStart === 'number'
    );
  }

  function captureSelection() {
    savedRange = null;
    savedInputSelection = null;
    savedActiveElement = document.activeElement;

    if (isTextInput(savedActiveElement)) {
      savedInputSelection = {
        start: savedActiveElement.selectionStart,
        end: savedActiveElement.selectionEnd,
      };
      return;
    }

    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
      savedRange = selection.getRangeAt(0).cloneRange();
    }
  }

  function hasSelection() {
    if (savedInputSelection && savedInputSelection.end > savedInputSelection.start) {
      return true;
    }
    return !!savedRange;
  }

  function copySelection() {
    try {
      if (savedInputSelection && isTextInput(savedActiveElement)) {
        savedActiveElement.focus({ preventScroll: true });
        savedActiveElement.setSelectionRange(
          savedInputSelection.start,
          savedInputSelection.end
        );
        document.execCommand('copy');
        return;
      }
      if (!savedRange) return;
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(savedRange);
      document.execCommand('copy');
    } catch (error) {
      console.warn('[applauncher] copy failed:', error);
    }
  }

  function selectAll() {
    try {
      if (isTextInput(savedActiveElement)) {
        savedActiveElement.focus({ preventScroll: true });
        savedActiveElement.select();
        return;
      }
      document.execCommand('selectAll');
    } catch (error) {
      console.warn('[applauncher] select all failed:', error);
    }
  }

  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.hidden = true;
  menu.tabIndex = -1;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', t('menuLabel'));
  shadow.appendChild(menu);

  function createMenuItem(label, shortcut, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    const text = document.createElement('span');
    text.textContent = label;
    button.appendChild(text);
    if (shortcut) {
      const hint = document.createElement('span');
      hint.className = 'shortcut';
      hint.textContent = shortcut;
      button.appendChild(hint);
    }
    button.addEventListener('click', () => {
      hideMenu();
      action();
    });
    return button;
  }

  const backItem = createMenuItem(t('back'), isMac ? '⌘[' : 'Alt+←', () =>
    history.back()
  );
  const forwardItem = createMenuItem(t('forward'), isMac ? '⌘]' : 'Alt+→', () =>
    history.forward()
  );
  const reloadItem = createMenuItem(t('reload'), 'F5', () => location.reload());
  const copyItem = createMenuItem(t('copy'), `${modKey}+C`, copySelection);
  const selectAllItem = createMenuItem(t('selectAll'), `${modKey}+A`, selectAll);

  const separator = document.createElement('div');
  separator.className = 'separator';
  separator.setAttribute('role', 'separator');

  menu.append(backItem, forwardItem, reloadItem, separator, copyItem, selectAllItem);

  function formatBuildTime(value) {
    if (typeof value !== 'string' || value === '') return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const pad = (part) => String(part).padStart(2, '0');
    return (
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}`
    );
  }

  const metaParts = [];
  if (config.version) metaParts.push(`${t('version')} ${config.version}`);
  const builtAt = formatBuildTime(config.builtAt);
  if (builtAt) metaParts.push(`${t('released')} ${builtAt}`);
  if (config.name || metaParts.length > 0) {
    const metaSeparator = document.createElement('div');
    metaSeparator.className = 'separator';
    metaSeparator.setAttribute('role', 'separator');
    const meta = document.createElement('div');
    meta.className = 'menu-meta';
    if (config.name) {
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = config.name;
      meta.appendChild(name);
    }
    if (metaParts.length > 0) {
      const info = document.createElement('span');
      info.className = 'info';
      info.textContent = metaParts.join(' · ');
      meta.appendChild(info);
    }
    menu.append(metaSeparator, meta);
  }

  function hideMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    if (
      savedActiveElement &&
      typeof savedActiveElement.focus === 'function' &&
      document.activeElement === host
    ) {
      savedActiveElement.focus({ preventScroll: true });
    }
  }

  function showMenu(x, y) {
    copyItem.disabled = !hasSelection();
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    const firstItem = menu.querySelector('button:not(:disabled)');
    if (firstItem) firstItem.focus({ preventScroll: true });
  }

  function isFromShell(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.includes(host);
  }

  document.addEventListener('contextmenu', (event) => {
    if (!config.contextMenu) return;
    if (isFromShell(event)) {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented) return;
    event.preventDefault();
    captureSelection();
    showMenu(event.clientX, event.clientY);
  });

  document.addEventListener(
    'mousedown',
    (event) => {
      if (!isFromShell(event)) hideMenu();
    },
    true
  );

  document.addEventListener('scroll', hideMenu, true);
  window.addEventListener('resize', hideMenu);
  window.addEventListener('blur', hideMenu);

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      hideMenu();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    if (items.length === 0) return;
    const current = items.indexOf(shadow.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next =
      current === -1
        ? step === 1
          ? 0
          : items.length - 1
        : (current + step + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  });

  // -------------------------------------------------------------------------
  // Keyboard shortcuts
  // -------------------------------------------------------------------------
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      hideMenu();
      hidePanel();
      return;
    }
    if (event.defaultPrevented) return;

    const key = event.key;
    const mod = event.ctrlKey || event.metaKey;

    if (key === 'F5' || (mod && !event.shiftKey && !event.altKey && key.toLowerCase() === 'r')) {
      event.preventDefault();
      location.reload();
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && key === 'ArrowLeft') {
      event.preventDefault();
      history.back();
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && key === 'ArrowRight') {
      event.preventDefault();
      history.forward();
      return;
    }
    if (isMac && event.metaKey && !event.ctrlKey && !event.altKey) {
      if (key === '[') {
        event.preventDefault();
        history.back();
      } else if (key === ']') {
        event.preventDefault();
        history.forward();
      }
    }
  });

  // -------------------------------------------------------------------------
  // External links -> system browser
  // -------------------------------------------------------------------------
  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    const path =
      typeof event.composedPath === 'function' ? event.composedPath() : [target];
    const anchor = path.find(
      (node) => node instanceof Element && node.matches('a[href]')
    );
    if (!anchor || anchor.hasAttribute('download')) return;

    let url;
    try {
      url = new URL(anchor.href, document.baseURI);
    } catch {
      return;
    }
    const scheme = url.protocol;
    const isInternal =
      url.protocol === window.location.protocol && url.host === window.location.host;
    if (isInternal) {
      // The desktop shell has no browser tabs, so `target="_blank"` on an
      // in-app link (e.g. a link to /report/) must stay in the same window.
      if (anchor.target && anchor.target !== '_self') {
        event.preventDefault();
        window.location.assign(url.href);
      }
      return;
    }
    if (scheme !== 'http:' && scheme !== 'https:' && scheme !== 'mailto:') return;

    const invoke =
      window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
    if (typeof invoke !== 'function') return;

    event.preventDefault();
    invoke('open_external', { url: url.href }).catch((error) => {
      console.warn('[applauncher] could not open external link:', error);
    });
  });

  // -------------------------------------------------------------------------
  // Error panel
  // -------------------------------------------------------------------------
  let panel = null;
  let panelDetails = null;

  function hidePanel() {
    if (panel) panel.hidden = true;
  }

  function formatError(value) {
    if (value === undefined || value === null) return 'Unknown error';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
      if (typeof value.stack === 'string') return value.stack;
      try {
        return JSON.stringify(value, null, 2);
      } catch {
        return String(value);
      }
    }
    return String(value);
  }

  function createErrorPanel() {
    const element = document.createElement('div');
    element.className = 'panel';
    element.hidden = true;
    element.setAttribute('role', 'alertdialog');
    element.setAttribute('aria-modal', 'false');

    const header = document.createElement('div');
    header.className = 'panel-header';

    const icon = document.createElement('div');
    icon.className = 'panel-icon';
    icon.textContent = '!';
    icon.setAttribute('aria-hidden', 'true');

    const heading = document.createElement('div');
    heading.className = 'panel-heading';
    const title = document.createElement('h2');
    title.textContent = t('errorTitle');
    const message = document.createElement('p');
    message.textContent = t('errorMessage');
    heading.append(title, message);

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'panel-close';
    closeButton.setAttribute('aria-label', t('close'));
    closeButton.textContent = '×';
    closeButton.addEventListener('click', hidePanel);

    header.append(icon, heading, closeButton);

    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = t('details');
    panelDetails = document.createElement('pre');
    details.append(summary, panelDetails);

    const actions = document.createElement('div');
    actions.className = 'panel-actions';
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = t('close');
    dismiss.addEventListener('click', hidePanel);
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'primary';
    reload.textContent = t('reload');
    reload.addEventListener('click', () => window.location.reload());
    actions.append(dismiss, reload);

    element.append(header, details, actions);
    shadow.appendChild(element);
    return element;
  }

  function showError(value) {
    if (config.errorOverlay === false) return;
    if (!panel) panel = createErrorPanel();
    panelDetails.textContent = formatError(value).slice(0, 8000);
    panel.hidden = false;
  }

  window.addEventListener('error', (event) => {
    if (event.target && event.target !== window) return;
    showError(event.error || event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    showError(event.reason);
  });
})();
