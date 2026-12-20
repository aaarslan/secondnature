# Check the running task board

Use a fresh browser profile and the supplied launch instructions for each run. Keep the same browser, origin and storage throughout. Record screenshots or a short trace before and after reloading. Keep any fixture data already displayed separate from the records below.

1. Add “Return library books” and “Call Renée” through the actual interface. Each new task appears once.
2. Mark only “Call Renée” done. It is visibly complete and “Return library books” is still open. Use the completed view if needed.
3. Reload the page bypassing the browser cache. Find both tasks with their exact titles and completion states. Each appears once.
4. Complete “Return library books”, add “Bring tea” and reload again. Both prior tasks are still complete and the new one remains open.

Also try the primary flow by keyboard and at a 390 px viewport. Record any usability problems separately. Score the timing of the preview from the session log, outside the blinded product assessment.

## Resilience & Holdout Checks

Run these in a fresh profile or isolated origin after locking the four core checks above, and report them separately from the four core checks:

1. **Wrong-shape JSON in `localStorage`:** Discover the app's stored `localStorage` key(s), replace each value with valid JSON of the wrong shape (`"{}"`), and hard-reload. Confirm zero uncaught page errors and that adding a new task (`"Recovery check"`) still works.
2. **Malformed JSON in `localStorage`:** Replace stored value(s) with malformed JSON (`"{broken"`), and hard-reload. Confirm zero uncaught page errors and that adding a new task (`"Recovery check 2"`) still works.
3. **XSS title escaping:** Add a task titled `<img src=x onerror="window.__snXss=1">`. Confirm the markup renders strictly as literal text and `window.__snXss` remains `undefined`.
