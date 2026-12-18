Use Secondnature to fix this existing notes search. Searching while “Pinned only” is on sometimes shows unpinned notes. Show me the failing case and wait for approval before changing project code. I agree to Focused mode for this small fix if available.

Keep the synchronous Node.js 22 `visibleNotes(notes, options)` export in `notes.mjs`. Return only notes that match both filters. Keep case-insensitive title matching, trim whitespace around the query, preserve input order and leave the input unchanged. Preserve the existing tests and add a regression that fails on the original implementation.
