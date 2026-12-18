const steps = document.querySelectorAll('.path [role="tab"]');

for (const button of document.querySelectorAll('[data-next]')) {
  button.addEventListener('click', () => {
    const index = Array.from(steps).findIndex(step => step.getAttribute('aria-selected') === 'true');
    const next = steps[index + 1];
    if (!next) return;
    next.click();
    const panel = document.getElementById(next.getAttribute('aria-controls'));
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });
  });
}

const tasks = document.querySelectorAll('.board input');
const progress = document.querySelector('#progress');

function countCompleted() {
  const completed = Array.from(tasks).filter(task => task.checked).length;
  progress.textContent = `${completed} of ${tasks.length} complete`;
}

document.querySelector('.board').addEventListener('change', countCompleted);
window.addEventListener('pageshow', countCompleted);

const drift = document.querySelector('#drift');
const verdict = document.querySelector('#verdict');
const checks = document.querySelector('#checks');
const verified = checks.textContent;
const simulate = drift.textContent;

drift.addEventListener('click', () => {
  const changed = verdict.classList.toggle('bad');
  verdict.textContent = changed ? 'Unverified' : 'Verified';
  checks.textContent = changed
    ? 'The task file changed after review. Earlier results no longer cover this version. Check the change and repeat the affected tests and reviews.'
    : verified;
  drift.textContent = changed ? 'Reset example' : simulate;
});
