const STORAGE_KEY = 'color-scheme';
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function readStoredScheme() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function getSystemScheme() {
  return darkQuery.matches ? 'dark' : 'light';
}

function applyScheme(stored) {
  if (!colorSchemeMeta) {
    return;
  }
  colorSchemeMeta.content = stored ?? 'light dark';
}

const themeToggle = document.getElementById('theme-toggle');
if (themeToggle) {
  themeToggle.addEventListener('click', () => {
    const currentRendered = readStoredScheme() ?? getSystemScheme();
    const target = currentRendered === 'dark' ? 'light' : 'dark';
    const nextStored = target === getSystemScheme() ? null : target;
    try {
      if (nextStored) {
        localStorage.setItem(STORAGE_KEY, nextStored);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {}
    applyScheme(nextStored);
  });
}

window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY) {
    const val = event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : null;
    applyScheme(val);
  }
});

function setupTabs(shell) {
  const tablist = shell.querySelector('[role="tablist"]');
  if (!tablist) {
    return;
  }
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const panels = [...shell.querySelectorAll('[role="tabpanel"]')];

  function activateTab(selectedTab, shouldFocus) {
    for (const tab of tabs) {
      const isSelected = tab === selectedTab;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      tab.toggleAttribute('focusgroupstart', isSelected);
    }
    for (const panel of panels) {
      const matches = panel.getAttribute('aria-labelledby') === selectedTab.id;
      if (matches) {
        panel.removeAttribute('hidden');
        panel.tabIndex = 0;
      } else {
        panel.setAttribute('hidden', 'until-found');
        panel.removeAttribute('tabindex');
      }
    }
    selectedTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (shouldFocus) {
      selectedTab.focus({ preventScroll: true });
    }
  }

  for (const tab of tabs) {
    const isInitial = tab.getAttribute('aria-selected') === 'true';
    tab.tabIndex = isInitial ? 0 : -1;
    tab.addEventListener('click', () => activateTab(tab, false));
    tab.addEventListener('keydown', (event) => {
      const index = tabs.indexOf(tab);
      let nextIndex = -1;
      if (event.key === 'ArrowRight') {
        nextIndex = (index + 1) % tabs.length;
      } else if (event.key === 'ArrowLeft') {
        nextIndex = (index - 1 + tabs.length) % tabs.length;
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = tabs.length - 1;
      }
      if (nextIndex >= 0) {
        event.preventDefault();
        const nextTab = tabs[nextIndex];
        if (nextTab) {
          activateTab(nextTab, true);
        }
      }
    });
  }

  for (const panel of panels) {
    panel.addEventListener('beforematch', () => {
      const tabId = panel.getAttribute('aria-labelledby');
      const ownerTab = tabs.find((item) => item.id === tabId);
      if (ownerTab) {
        activateTab(ownerTab, false);
      }
    });
  }
}

for (const shell of document.querySelectorAll('[data-tabs]')) {
  setupTabs(shell);
}

const copyTimers = new WeakMap();
let lastCopyAnnouncement = '';

function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');
  let message = ok ? 'Copied' : 'Copy failed';
  if (message === lastCopyAnnouncement) {
    message += '\u00A0';
  }
  lastCopyAnnouncement = message;
  if (tip) {
    tip.textContent = '';
  }
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  requestAnimationFrame(() => {
    if (tip) {
      tip.textContent = message;
    }
  });
  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      if (tip) {
        tip.textContent = '';
      }
    }, 2000)
  );
}

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    if (previousFocus instanceof HTMLElement) {
      previousFocus.focus({ preventScroll: true });
    }
  }
}

async function copyFromTarget(button, target) {
  const text = target.matches('input, textarea') ? target.value : target.innerText.trim();
  if (!text) {
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    reportCopy(button, true);
  } catch {
    if (legacyCopy(text)) {
      reportCopy(button, true);
    } else {
      reportCopy(button, false);
    }
  }
}

document.addEventListener(
  'command',
  (event) => {
    if (event.command === '--copy' && event.source instanceof HTMLElement && event.target instanceof HTMLElement) {
      void copyFromTarget(event.source, event.target);
    }
  },
  true
);

if (!('CommandEvent' in window)) {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) {
      return;
    }
    const button = event.target.closest('button[command="--copy"]');
    if (!(button instanceof HTMLElement)) {
      return;
    }
    const targetId = button.getAttribute('commandfor');
    const target = targetId ? document.getElementById(targetId) : null;
    if (target) {
      void copyFromTarget(button, target);
    }
  });
}
