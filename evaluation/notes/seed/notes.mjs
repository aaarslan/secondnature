export function visibleNotes(notes, { query = '', pinnedOnly = false } = {}) {
  const search = query.trim().toLowerCase();
  if (search) {
    return notes.filter((note) => note.title.toLowerCase().includes(search));
  }
  return notes.filter((note) => !pinnedOnly || note.pinned);
}
