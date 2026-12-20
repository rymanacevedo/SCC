import { type Handle, navigate, on } from 'remix/component';

export interface PrototypeVariant {
  key: string;
  name?: string;
}

export interface PrototypeSwitcherProps {
  variants: readonly (string | PrototypeVariant)[];
  current: string;
  param?: string;
  onSelect?: (key: string) => void;
}

let lastVariantKey: string | undefined;

function normalizeVariants(
  variants: readonly (string | PrototypeVariant)[],
): PrototypeVariant[] {
  return variants.map((variant) =>
    typeof variant === 'string' ? { key: variant } : variant,
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(target.closest('[contenteditable=""], [contenteditable="true"]'))
  );
}

export function isProductionBuild(): boolean {
  if (import.meta.env?.PROD) return true;
  return (
    typeof process !== 'undefined' && process.env?.NODE_ENV === 'production'
  );
}

export function setRememberedPrototypeVariant(key: string) {
  lastVariantKey = key;
}

export function resolvePrototypeVariant(
  url: URL | undefined,
  variants: readonly (string | PrototypeVariant)[],
  param = 'variant',
): string {
  const list = normalizeVariants(variants);
  const raw = url?.searchParams.get(param) ?? lastVariantKey;
  if (raw) {
    const match = list.find(
      (variant) => variant.key.toLowerCase() === raw.toLowerCase(),
    );
    if (match) {
      lastVariantKey = match.key;
      return match.key;
    }
  }
  const fallback = list[0]?.key ?? 'A';
  lastVariantKey = fallback;
  return fallback;
}

export function withPrototypeVariant(
  path: string,
  variant: string,
  param = 'variant',
): string {
  const url = new URL(path, 'http://prototype.local');
  url.searchParams.set(param, variant);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function PrototypeSwitcher(handle: Handle<PrototypeSwitcherProps>) {
  function selectByOffset(delta: -1 | 1) {
    const list = normalizeVariants(handle.props.variants);
    if (!list.length) return;
    const index = Math.max(
      0,
      list.findIndex((variant) => variant.key === handle.props.current),
    );
    const next = list[(index + delta + list.length) % list.length];
    if (!next) return;
    const param = handle.props.param ?? 'variant';
    lastVariantKey = next.key;
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set(param, next.key);
    handle.props.onSelect?.(next.key);
    void navigate(`${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`, {
      history: 'replace',
    });
  }

  handle.queueTask(() => {
    if (isProductionBuild() || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      if (isEditableTarget(event.target)) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectByOffset(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectByOffset(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, { signal: handle.signal });
  });

  return () => {
    if (isProductionBuild()) return null;
    const list = normalizeVariants(handle.props.variants);
    if (!list.length) return null;
    const active =
      list.find((variant) => variant.key === handle.props.current) ?? list[0];
    if (!active) return null;
    const label = active.name ? `${active.key} (${active.name})` : active.key;
    const index = list.findIndex((variant) => variant.key === active.key) + 1;

    return (
      <nav
        aria-label="Prototype variant switcher"
        className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-950/95 px-2.5 py-1.5 text-sm text-white shadow-2xl ring-1 ring-white/15 backdrop-blur"
      >
        <button
          type="button"
          aria-label="Previous variant"
          title="Previous variant (←)"
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          mix={on('click', () => selectByOffset(-1))}
        >
          ←
        </button>
        <div className="flex items-center gap-2 px-2 select-none">
          <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-amber-300 uppercase">
            Proto
          </span>
          <span className="font-medium whitespace-nowrap text-white">
            {label}
          </span>
          <span className="text-xs text-slate-400">
            {index}/{list.length}
          </span>
        </div>
        <button
          type="button"
          aria-label="Next variant"
          title="Next variant (→)"
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          mix={on('click', () => selectByOffset(1))}
        >
          →
        </button>
      </nav>
    );
  };
}
