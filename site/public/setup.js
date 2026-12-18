export function selectedOptions(inputs, search) {
  const params = new URLSearchParams(search);
  const choices = new Map();
  for (const { name, value, defaultChecked } of inputs) {
    if (params.get(name) === value || (defaultChecked && !choices.has(name))) {
      choices.set(name, value);
    }
  }
  return choices;
}

function setupGuide(guide) {
  if (!guide) {
    return;
  }
  const inputs = guide.querySelectorAll('input[type="radio"]');
  let currentHost;

  function selectTab(id) {
    const tab = document.getElementById(id);
    if (tab && tab.getAttribute('aria-selected') !== 'true') {
      tab.dispatchEvent(new Event('select-tab'));
    }
  }

  function updateGuide() {
    const options = selectedOptions(inputs, location.search);
    for (const input of inputs) {
      input.checked = options.get(input.name) === input.value;
    }
    for (const [name, value] of options) {
      for (const node of guide.querySelectorAll(`[data-${name}]`)) {
        node.hidden = node.dataset[name] !== value;
      }
    }
    const host = options.get('host');
    if (host !== currentHost) {
      currentHost = host;
      selectTab(host === 'antigravity' ? 'host-agy-tab' : 'host-codex-tab');
      selectTab(host === 'antigravity' ? 'maint-agy-global-tab' : 'maint-codex-personal-tab');
    }
  }

  function revealSection(hash) {
    const target = document.getElementById(hash.slice(1));
    if (!target || !guide.contains(target)) {
      return;
    }
    if (target.matches('[role="tab"]')) {
      selectTab(target.id);
    }
    for (let node = target; node !== guide; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement) {
        node.open = true;
      }
      if (node.matches('[role="tabpanel"][hidden]')) {
        selectTab(node.getAttribute('aria-labelledby'));
      }
    }
  }

  function restoreGuide() {
    updateGuide();
    revealSection(location.hash);
  }

  for (const input of inputs) {
    input.addEventListener('change', () => {
      const url = new URL(location.href);
      url.searchParams.set(input.name, input.value);
      history.replaceState(null, '', url);
      updateGuide();
    });
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }
    const link = event.target.closest('a[href^="#"]');
    if (link) {
      revealSection(link.hash);
    }
  });
  window.addEventListener('hashchange', () => revealSection(location.hash));
  window.addEventListener('popstate', restoreGuide);
  restoreGuide();
}

if (typeof document !== 'undefined') {
  setupGuide(document.querySelector('.setup'));
}
