/** 選んだスキンを画面に当て続ける（FR-42）。OS の明るさが変わったときも当て直す。 */
import { applySkin, colorsFor, type Scheme, type Skin } from '#ui-kit/skin';
import type { AppStore } from './app-store.ts';

export function followSkin(store: AppStore, root: HTMLElement = document.documentElement): () => void {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let applied = '';
  const apply = () => {
    const { settings, skins } = store.state;
    const skin = skins.find((s) => s.id === settings?.skinId) as Skin | undefined;
    if (!settings || !skin) return;
    const os: Scheme = dark.matches ? 'dark' : 'light';
    const colors = colorsFor(skin, os, settings.followOsTheme);
    const key = `${skin.id}:${colors.scheme}`;
    if (key === applied) return;
    applied = key;
    applySkin(colors, root);
    root.dataset['gate'] = skin.gate;
  };
  const unsubscribe = store.subscribe(apply);
  dark.addEventListener('change', apply);
  apply();
  return () => {
    unsubscribe();
    dark.removeEventListener('change', apply);
  };
}
