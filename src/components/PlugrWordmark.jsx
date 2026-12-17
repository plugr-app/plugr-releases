import React, { useEffect, useState } from 'react';
// Plugr wordmark, straight from the brand kit (v2). The P in the
// wordmark IS the logo, so it is never paired with the app icon.
// Two files: silver letters for dark surfaces, ink letters for light
// ones. Loaded through <img> (not inlined) because both SVGs use the
// same internal gradient IDs and would clash on one page.
// Minimum width is 90px (BRAND.md); below that, use the icon alone.
import wordmarkOnDark from '../assets/plugr-wordmark-on-dark.svg';
import wordmarkOnLight from '../assets/plugr-wordmark-on-light.svg';

// Light-surface themes. Everything else (Dark, the dark studio
// palettes, and 'auto' when macOS is dark) gets the on-dark file.
export const LIGHT_THEMES = new Set(['light', 'abalone']);

// The resolved data-theme on <html> ('auto' is already resolved to
// light or dark by App.jsx), re-read whenever it changes.
export function useResolvedTheme() {
  const [theme, setTheme] = useState(() =>
    (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme')) || 'dark'
  );
  useEffect(() => {
    const html = document.documentElement;
    const update = () => setTheme(html.getAttribute('data-theme') || 'dark');
    const obs = new MutationObserver(update);
    obs.observe(html, { attributes: true, attributeFilter: ['data-theme'] });
    update();
    return () => obs.disconnect();
  }, []);
  return theme;
}

export default function PlugrWordmark({ width = 92, style }) {
  const theme = useResolvedTheme();
  const src = LIGHT_THEMES.has(theme) ? wordmarkOnLight : wordmarkOnDark;
  return (
    <img
      src={src}
      alt="Plugr"
      width={width}
      style={{ display: 'block', width, height: 'auto', ...style }}
      draggable={false}
    />
  );
}
