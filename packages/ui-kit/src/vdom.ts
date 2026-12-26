/**
 * 画面の描画の唯一の入口。「こうあってほしい形」を h() で書き、patch() が DOM との差だけを直す。
 * 文字は必ずテキストノードとして入れる。HTML として解釈される経路は、ここで作れないようにする。
 */
export interface ElementClass<M extends object = object> {
  readonly tag: string;
  new (): HTMLElement & { model: M };
}

export type Handlers = { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void };

export interface VProps {
  /** 並べ替わる一覧で、同じものを見分ける印 */
  key?: string;
  class?: string;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  props?: Record<string, unknown>;
  on?: Handlers;
  /** UiElement に渡す入力 */
  model?: object;
}

export interface VNode {
  readonly tag: string;
  readonly data: VProps;
  readonly children: readonly (VNode | string)[];
}
export type Child = VNode | string | number | false | null | undefined | readonly Child[];

type ModelProps<M> = Omit<VProps, 'model'> & { model?: Partial<M> };

export function h<M extends object>(type: ElementClass<M>, data?: ModelProps<M> | null, ...children: Child[]): VNode;
export function h(type: string, data?: VProps | null, ...children: Child[]): VNode;
export function h(type: string | ElementClass, data?: VProps | null, ...children: Child[]): VNode {
  const safe = data ?? {};
  const tag = typeof type === 'string' ? type : type.tag;
  if (/^(script|iframe|object|embed|base|style|link|meta)$/i.test(tag)) throw new Error(`使えない要素です: ${tag}`);
  for (const name of Object.keys(safe.props ?? {})) {
    if (/^(inner|outer)HTML$|^srcdoc$|^on/i.test(name)) throw new Error(`使えないプロパティです: ${name}`);
  }
  for (const [name, value] of Object.entries(safe.attrs ?? {})) {
    if (/^on|^srcdoc$|^style$/i.test(name)) throw new Error(`使えない属性です: ${name}`);
    const isUrl = /^(href|src|action|formaction|xlink:href)$/i.test(name);
    if (isUrl && value && !/^(https:|#|\.?\/(?!\/))/i.test(String(value))) throw new Error(`使えない URL です: ${name}`);
  }
  return { tag, data: safe, children: flatten(children) };
}

function flatten(children: readonly Child[], out: (VNode | string)[] = []): (VNode | string)[] {
  for (const child of children) {
    if (Array.isArray(child)) flatten(child as readonly Child[], out);
    else if (typeof child === 'string' || typeof child === 'number') {
      if (child !== '') out.push(String(child));
    } else if (child) out.push(child as VNode);
  }
  return out;
}

/** DOM の節点が、前回どの形から作られたか */
const rendered = new WeakMap<Node, VNode | string>();
const handlers = new WeakMap<Element, Map<string, (event: Event) => void>>();

export function patch(parent: ParentNode & Node, next: Child): void {
  const wanted = flatten([next]);
  const keyed = new Map<string, ChildNode>();
  const loose: ChildNode[] = [];
  for (const node of parent.childNodes) {
    const key = keyOf(rendered.get(node));
    if (key === undefined) loose.push(node);
    else keyed.set(key, node);
  }

  const used = new Set<Node>();
  const nodes = wanted.map((vnode): ChildNode => {
    const key = keyOf(vnode);
    let node: ChildNode | undefined;
    if (key === undefined) {
      const index = loose.findIndex((n) => sameType(n, vnode));
      if (index >= 0) node = loose.splice(0, index + 1)[index];
    } else {
      const found = keyed.get(key);
      if (found && sameType(found, vnode)) node = found;
      keyed.delete(key);
    }
    node ??= typeof vnode === 'string' ? document.createTextNode('') : document.createElement(vnode.tag);
    used.add(node);
    return node;
  });

  for (const node of [...parent.childNodes]) if (!used.has(node)) node.remove();
  let cursor = parent.firstChild;
  nodes.forEach((node, i) => {
    apply(node, wanted[i]!);
    if (node === cursor) cursor = cursor.nextSibling;
    // moveBefore は、動かしてもフォーカスやスクロールの位置を失わない
    else if (node.parentNode === parent && node.isConnected) parent.moveBefore(node, cursor);
    else parent.insertBefore(node, cursor);
  });
}

function keyOf(vnode: VNode | string | undefined): string | undefined {
  return typeof vnode === 'object' ? vnode.data.key : undefined;
}

function sameType(node: Node, vnode: VNode | string): boolean {
  const old = rendered.get(node);
  if (typeof vnode === 'string') return typeof old === 'string';
  return typeof old === 'object' && old.tag === vnode.tag;
}

function apply(node: Node, vnode: VNode | string): void {
  const old = rendered.get(node);
  rendered.set(node, vnode);
  if (typeof vnode === 'string') {
    if (old !== vnode) (node as Text).data = vnode;
    return;
  }
  const el = node as HTMLElement;
  const before: VProps = typeof old === 'object' ? old.data : {};
  const { data } = vnode;

  if (before.class !== data.class) {
    if (data.class) el.className = data.class;
    else el.removeAttribute('class');
  }
  for (const name of Object.keys({ ...before.attrs, ...data.attrs })) {
    const value = data.attrs?.[name];
    if (before.attrs?.[name] === value) continue;
    if (value === null || value === undefined || value === false) el.removeAttribute(name);
    else el.setAttribute(name, value === true ? '' : String(value));
  }
  for (const name of Object.keys({ ...before.on, ...data.on })) listen(el, name, data.on?.[name as keyof Handlers]);
  if (data.model) (el as unknown as { model: object }).model = data.model;
  patch(el, vnode.children);
  // 選択肢などの中身がそろってから値を入れる
  const target = el as unknown as Record<string, unknown>;
  for (const [name, value] of Object.entries(data.props ?? {})) {
    if (before.props?.[name] !== value && target[name] !== value) target[name] = value;
  }
}

/** 描き直すたびに付け外ししないよう、登録は1度だけにして中身を差し替える。 */
function listen(el: HTMLElement, name: string, handler: unknown): void {
  let map = handlers.get(el);
  if (!map) handlers.set(el, (map = new Map()));
  const known = map.has(name);
  map.set(name, (handler as ((event: Event) => void) | undefined) ?? (() => {}));
  if (!known) el.addEventListener(name, (event) => map.get(name)!(event));
}
