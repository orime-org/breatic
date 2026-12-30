// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Replace `window.Image` with a stub that resolves the preload immediately,
 * so Radix's Avatar reaches its `loaded` state and mounts the `<img>`.
 *
 * The shape is dictated by what Radix's `useImageLoadingStatus` actually
 * touches, read from the installed `@radix-ui/react-avatar` dist rather than
 * assumed: it assigns `src`, subscribes through `addEventListener`, and
 * short-circuits to `loaded` when `complete && naturalWidth > 0`. Its `load`
 * handler reads the image back off `event.currentTarget` rather than the
 * closure (1.2 changed this), so the stub hands its listeners a real event
 * shape — a bare `cb()` left that handler dereferencing undefined.
 *
 * The `src` getter is here to make the setter legal, not because anything
 * reads it back: 1.1 guarded with `if (image.src !== src)`, 1.2 assigns
 * unconditionally.
 * @param outcome - Whether the stubbed preload should succeed or fail.
 * @returns A restore function putting the real constructor back.
 */
export function stubImageLoading(outcome: 'load' | 'error'): () => void {
  const original = window.Image;
  /** An image whose preload ends by itself. */
  class StubImage {
    private listeners = new Map<string, Set<(event: { currentTarget: StubImage }) => void>>();
    private currentSrc = '';
    public complete = false;
    public naturalWidth = 0;
    public referrerPolicy = '';
    public crossOrigin: string | null = null;

    /**
     * The address last set.
     * @returns It.
     */
    public get src(): string {
      return this.currentSrc;
    }

    /**
     * Starts the preload, which ends in the outcome asked for.
     * @param value - The address.
     */
    public set src(value: string) {
      this.currentSrc = value;
      // Async completion mirrors a real network fetch, so the component goes
      // through its `loading` state rather than starting out resolved.
      queueMicrotask(() => {
        if (outcome === 'load') {
          this.complete = true;
          this.naturalWidth = 1;
        }
        for (const cb of this.listeners.get(outcome) ?? [])
          cb({ currentTarget: this });
      });
    }

    /**
     * Adds a listener.
     * @param type - The event.
     * @param cb - The listener.
     */
    public addEventListener(
      type: string,
      cb: (event: { currentTarget: StubImage }) => void,
    ): void {
      const set =
        this.listeners.get(type) ??
        new Set<(event: { currentTarget: StubImage }) => void>();
      set.add(cb);
      this.listeners.set(type, set);
    }

    /**
     * Takes a listener off.
     * @param type - The event.
     * @param cb - The listener.
     */
    public removeEventListener(
      type: string,
      cb: (event: { currentTarget: StubImage }) => void,
    ): void {
      this.listeners.get(type)?.delete(cb);
    }
  }
  window.Image = StubImage as unknown as typeof Image;
  return () => {
    window.Image = original;
  };
}
