(() => {
  'use strict';
  const key = 'wifikuTheme';
  let selected;
  try { selected = localStorage.getItem(key); } catch {}
  const system = window.matchMedia?.('(prefers-color-scheme: dark)');
  const apply = value => {
    document.documentElement.dataset.theme = value === 'dark' ? 'dark' : 'light';
    document.documentElement.style.colorScheme = value === 'dark' ? 'dark' : 'light';
    const button = document.getElementById('wifikuThemeButton');
    const label = value === 'dark' ? 'Gunakan tema terang' : 'Gunakan tema gelap';
    if (button) { button.title = label; button.setAttribute('aria-label', label); button.setAttribute('aria-pressed', String(value === 'dark')); }
    window.dispatchEvent(new Event('wifiku-theme-change'));
  };
  apply(selected === 'dark' || selected === 'light' ? selected : system?.matches ? 'dark' : 'light');
  document.addEventListener('DOMContentLoaded', () => {
    apply(document.documentElement.dataset.theme);
    document.getElementById('wifikuThemeButton')?.addEventListener('click', () => {
      selected = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(key, selected); } catch {}
      apply(selected);
    });
  }, { once: true });
  system?.addEventListener?.('change', event => { if (!['light', 'dark'].includes(selected)) apply(event.matches ? 'dark' : 'light'); });
})();
