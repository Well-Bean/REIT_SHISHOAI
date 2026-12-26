/** スキンの見本。色は点検を通った値だけで、CSS の変数として部品の中にだけ当てる。 */
import { define, UiElement } from '#ui-kit/element';
import { SKIN_TOKENS, type SkinColors } from '#ui-kit/skin';
import { h, type Child } from '#ui-kit/vdom';

export class SkinSample extends UiElement<{ colors: SkinColors | null }> {
  static readonly tag = 'app-skin-sample';
  static override readonly css = `
    :host { display: block; }
    /* 決定案の見本：空の暗い色から光の色、差し色へ流れる帯 */
    .sample { height: 44px; border-radius: 10px; border: 1px solid var(--border); background: linear-gradient(90deg, var(--glow-mid), var(--glow) 55%, var(--accent)); }
  `;
  protected defaults(): { colors: SkinColors | null } {
    return { colors: null };
  }
  protected override updated(): void {
    const { colors } = this.model;
    // 部品の中だけに効く変数。属性の style は使わない（CSP）
    if (colors) for (const token of SKIN_TOKENS) this.style.setProperty(`--${token}`, colors.tokens[token]);
  }
  protected render(): Child {
    return h('div', { class: 'sample', attrs: { 'aria-hidden': 'true' } });
  }
}
define(SkinSample);
