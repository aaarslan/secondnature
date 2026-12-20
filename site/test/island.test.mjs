import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlPlayback } from '../public/scenes.js';

test('scene playback respects reduced motion, explicit pause and time spent offscreen', (t) => {
  const frames = new Map();
  const motion = Object.assign(new EventTarget(), { matches: true });
  const button = Object.assign(new EventTarget(), { classList: { toggle() {} }, setAttribute() {} });
  const page = new EventTarget();
  let id = 0;
  globalThis.document = page;
  globalThis.requestAnimationFrame = callback => {
    frames.set(++id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = key => frames.delete(key);
  t.after(() => {
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });

  function tick(now) {
    assert.equal(frames.size, 1);
    const [key, callback] = frames.entries().next().value;
    frames.delete(key);
    callback(now);
  }

  let time;
  const playback = controlPlayback(seconds => { time = seconds; }, button, motion, 'island');
  playback.setVisible(true);
  assert.equal(frames.size, 0);
  assert.equal(button.title, 'Play island animation');
  button.dispatchEvent(new Event('click'));
  tick(100);
  tick(125);
  assert.equal(time, 0.025);

  playback.setVisible(false);
  assert.equal(frames.size, 0);
  playback.setVisible(true);
  playback.refresh();
  tick(10000);
  assert.equal(time, 0.025);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 0);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  tick(20000);
  assert.equal(time, 0.025);

  button.dispatchEvent(new Event('click'));
  playback.setVisible(false);
  playback.setVisible(true);
  assert.equal(frames.size, 0);
  motion.matches = false;
  motion.dispatchEvent(new Event('change'));
  assert.equal(frames.size, 1);
  motion.matches = true;
  motion.dispatchEvent(new Event('change'));
  assert.equal(frames.size, 0);

  const valleyButton = Object.assign(new EventTarget(), { classList: { toggle() {} }, setAttribute() {} });
  let valleyTime;
  const valley = controlPlayback(seconds => { valleyTime = seconds; }, valleyButton, motion, 'valley');
  valley.setVisible(true);
  assert.equal(valleyButton.title, 'Play valley animation');
  valleyButton.dispatchEvent(new Event('click'));
  assert.equal(valleyButton.title, 'Pause valley animation');
  assert.equal(button.title, 'Play island animation');
  for (let i = 0; i <= 250; i++) tick(21000 + i * 50);
  assert.ok(Math.abs(valleyTime - 12.5) < 1e-6);
  assert.equal(time, 0.025);
});
