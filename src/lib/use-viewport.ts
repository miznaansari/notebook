"use client";

import * as React from "react";

// Whether a CSS media query matches, kept current as the window changes. False on the server.
export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query]
  );
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  );
}

// Phones: below Tailwind's md breakpoint, where the workspace uses its mobile layout
export const useIsPhone = () => useMediaQuery("(max-width: 47.98rem)");

function subscribeToViewport(onChange: () => void) {
  const vv = window.visualViewport;
  vv?.addEventListener("resize", onChange);
  vv?.addEventListener("scroll", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    vv?.removeEventListener("resize", onChange);
    vv?.removeEventListener("scroll", onChange);
    window.removeEventListener("resize", onChange);
  };
}

// How much of the page an on-screen keyboard covers, in px. Android resizes the page for the
// keyboard (the root layout asks for resizes-content), so this stays 0 there; iOS Safari draws the
// keyboard over the page instead, and this is how far a bottom toolbar must rise to stay above it.
// Pinch-zoom also shrinks the visible viewport, so a zoomed view counts as no keyboard.
function keyboardInset(): number {
  const vv = window.visualViewport;
  if (!vv || vv.scale > 1.01) return 0;
  const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop);
  // Small gaps are browser chrome (a collapsing address bar), not a keyboard
  return covered > 80 ? covered : 0;
}

export function useKeyboardInset(enabled = true): number {
  return React.useSyncExternalStore(
    subscribeToViewport,
    () => (enabled ? keyboardInset() : 0),
    () => 0
  );
}
