// The theme of this window. The main process decides it (the choice in the settings, or the
// computer's light/dark) and tells every window when it changes; here it becomes CSS variables.
const AppTheme = (() => {
  let state = window.api.theme.get(); // { choice, id }
  const listeners = new Set();
  const current = () => Themes.get(state.id);

  function paint() {
    const theme = current();
    const { style, dataset } = document.documentElement;
    for (const name of [...style].filter((n) => n.startsWith('--'))) style.removeProperty(name);
    for (const [name, value] of Object.entries(Themes.cssVars(theme))) style.setProperty(name, value);
    style.colorScheme = theme.dark ? 'dark' : 'light';
    dataset.theme = theme.id;
    dataset.scheme = theme.dark ? 'dark' : 'light';
  }

  window.api.theme.onChange((next) => {
    const same = next.id === state.id;
    state = next;
    if (!same) paint();
    for (const fn of [...listeners]) {
      try {
        fn(current());
      } catch (err) {
        console.warn('[theme]', err);
      }
    }
  });
  paint();

  return {
    current,
    choice: () => state.choice, // a theme id, or 'system'
    choose: (id) => window.api.theme.set(id),
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
