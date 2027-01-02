const items = new Map();
let next = 1;

export const notes = {
  list: () => [...items.values()],
  add: (title) => {
    const note = { id: String(next++), title };
    items.set(note.id, note);
    return note;
  },
  remove: (id) => items.delete(id),
};
