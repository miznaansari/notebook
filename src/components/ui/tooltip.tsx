"use client";

import * as React from "react";
import { createPortal } from "react-dom";

export interface TooltipProps {
  label: React.ReactNode;
  shortcut?: string;
  side?: "top" | "bottom";
  disabled?: boolean;
  children: React.ReactElement;
}

const OPEN_DELAY_MS = 350;
const WARM_WINDOW_MS = 300;
const LONG_PRESS_MS = 500;
const TOUCH_LINGER_MS = 1500;
const GAP = 8;
const MARGIN = 8;

// Module-level timestamp of the last time any tooltip was visible.
let lastVisibleAt = 0;

function isMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Only call after interaction (client-side), never during initial render. */
export function formatShortcut(shortcut: string): string {
  return formatParts(shortcut).join(isMac() ? "" : "+");
}

function formatParts(shortcut: string): string[] {
  const mac = isMac();
  const parts = shortcut.split("+").filter(Boolean);
  if (!mac) {
    return parts.map((p) => (p === "Mod" ? "Ctrl" : p));
  }
  const macMap: Record<string, string> = {
    Mod: "⌘",
    Shift: "⇧",
    Alt: "⌥",
    Ctrl: "⌃",
  };
  const mods = ["Ctrl", "Alt", "Shift", "Mod"];
  const modParts = mods.filter((m) => parts.includes(m)).map((m) => macMap[m]);
  const rest = parts.filter((p) => !mods.includes(p));
  return [...modParts, ...rest];
}

function subscribeNoop(): () => void {
  return () => {};
}

type Pos = { top: number; left: number };

interface BubbleProps {
  anchor: DOMRect;
  side: "top" | "bottom";
  label: React.ReactNode;
  shortcut?: string;
}

function Bubble({ anchor, side, label, shortcut }: BubbleProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<Pos | null>(null);
  const [shown, setShown] = React.useState(false);
  const keys = React.useMemo(
    () => (shortcut ? formatParts(shortcut) : []),
    [shortcut]
  );

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const topY = anchor.top - GAP - height;
    const bottomY = anchor.bottom + GAP;
    const fitsTop = topY >= MARGIN;
    const fitsBottom = bottomY + height <= vh - MARGIN;
    let useTop = side === "top";
    if (useTop && !fitsTop && fitsBottom) useTop = false;
    else if (!useTop && !fitsBottom && fitsTop) useTop = true;
    const top = useTop ? topY : bottomY;
    const center = anchor.left + anchor.width / 2;
    const left = Math.max(
      MARGIN,
      Math.min(center - width / 2, vw - width - MARGIN)
    );
    setPos({ top, left });
  }, [anchor, side, label, shortcut]);

  React.useEffect(() => {
    if (!pos) return;
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, [pos]);

  return (
    <div
      ref={ref}
      role="tooltip"
      style={{
        position: "fixed",
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        visibility: pos ? "visible" : "hidden",
        pointerEvents: "none",
      }}
      className={
        "z-[1000] flex max-w-[240px] items-center rounded-md bg-gray-900 px-2 py-1 text-xs font-semibold text-white shadow-lg transition duration-100 motion-reduce:transition-none " +
        (shown ? "opacity-100 scale-100" : "opacity-0 scale-95 motion-reduce:opacity-100 motion-reduce:scale-100")
      }
    >
      <span className="min-w-0 break-words">{label}</span>
      {keys.map((k, i) => (
        <kbd
          key={i}
          className={
            "rounded bg-white/15 px-1 font-sans text-[10px] font-bold " +
            (i === 0 ? "ml-2" : "ml-0.5")
          }
        >
          {k}
        </kbd>
      ))}
    </div>
  );
}

type Handler = (event: never) => void;

export function Tooltip({
  label,
  shortcut,
  side = "bottom",
  disabled = false,
  children,
}: TooltipProps): React.ReactElement {
  const [anchor, setAnchor] = React.useState<DOMRect | null>(null);
  const mounted = React.useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false
  );
  const openTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lingerTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // Element a mouse/pen pointer is over while it opens (or holds open) the bubble
  const hoverEl = React.useRef<Element | null>(null);

  const clearTimers = React.useCallback(() => {
    for (const t of [openTimer, pressTimer, lingerTimer]) {
      if (t.current) clearTimeout(t.current);
      t.current = null;
    }
  }, []);

  const close = React.useCallback(() => {
    clearTimers();
    hoverEl.current = null;
    setAnchor((prev) => {
      if (prev) lastVisibleAt = Date.now();
      return null;
    });
  }, [clearTimers]);

  React.useEffect(() => {
    return clearTimers;
  }, [clearTimers]);

  // While disabled the child gets no handlers, so it can't see the pointer leave: drop the
  // bubble (derived during render, also catching one a pending timer opens) so it never
  // reappears at a stale position, and cancel pending opens once the change is committed.
  if (disabled && anchor !== null) setAnchor(null);
  React.useEffect(() => {
    if (!disabled) return;
    clearTimers();
    hoverEl.current = null;
  }, [disabled, clearTimers]);

  const isOpen = anchor !== null && !disabled;

  // Global listeners only while open.
  React.useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    // A child that turns disabled (some browsers then fire no pointerleave) or is removed while
    // hovered would keep a hover bubble open: close once the pointer shows up anywhere else.
    const onPointerMove = (e: PointerEvent) => {
      const el = hoverEl.current;
      if (!el || e.pointerType === "touch") return;
      if (!el.isConnected || !(e.target instanceof Node && el.contains(e.target))) close();
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointermove", onPointerMove);
      lastVisibleAt = Date.now();
    };
  }, [isOpen, close]);

  if (disabled) return children;

  const child = children as React.ReactElement<Record<string, unknown>>;
  const childProps = child.props;

  const call = (name: string, event: unknown) => {
    const fn = childProps[name];
    if (typeof fn === "function") (fn as (e: unknown) => void)(event);
  };

  const show = (el: Element, instant: boolean) => {
    clearTimers();
    const open = () => {
      openTimer.current = null;
      setAnchor(el.getBoundingClientRect());
    };
    if (instant || Date.now() - lastVisibleAt < WARM_WINDOW_MS) open();
    else openTimer.current = setTimeout(open, OPEN_DELAY_MS);
  };

  const isTouch = (e: React.PointerEvent) => e.pointerType === "touch";

  const injected: Record<string, Handler> = {
    onPointerEnter: ((e: React.PointerEvent<Element>) => {
      call("onPointerEnter", e);
      if (isTouch(e)) return;
      show(e.currentTarget, false);
      hoverEl.current = e.currentTarget;
    }) as Handler,
    onPointerLeave: ((e: React.PointerEvent<Element>) => {
      call("onPointerLeave", e);
      if (isTouch(e)) return;
      close();
    }) as Handler,
    onPointerDown: ((e: React.PointerEvent<Element>) => {
      call("onPointerDown", e);
      if (isTouch(e)) {
        clearTimers();
        const el = e.currentTarget;
        pressTimer.current = setTimeout(() => {
          pressTimer.current = null;
          setAnchor(el.getBoundingClientRect());
        }, LONG_PRESS_MS);
        return;
      }
      close();
    }) as Handler,
    onPointerUp: ((e: React.PointerEvent<Element>) => {
      call("onPointerUp", e);
      if (!isTouch(e)) return;
      if (pressTimer.current) {
        clearTimeout(pressTimer.current);
        pressTimer.current = null;
      } else if (anchor) {
        lingerTimer.current = setTimeout(close, TOUCH_LINGER_MS);
      }
    }) as Handler,
    onPointerCancel: ((e: React.PointerEvent<Element>) => {
      call("onPointerCancel", e);
      if (isTouch(e)) clearTimers();
    }) as Handler,
    onClick: ((e: React.MouseEvent<Element>) => {
      call("onClick", e);
      // Keep a touch long-press tooltip alive through its linger period.
      if (lingerTimer.current) return;
      close();
    }) as Handler,
    onFocus: ((e: React.FocusEvent<Element>) => {
      call("onFocus", e);
      let visible = false;
      try {
        visible = e.currentTarget.matches(":focus-visible");
      } catch {
        visible = false;
      }
      if (visible) show(e.currentTarget, true);
    }) as Handler,
    onBlur: ((e: React.FocusEvent<Element>) => {
      call("onBlur", e);
      close();
    }) as Handler,
  };

  const extra: Record<string, unknown> = { ...injected };
  if (childProps["aria-label"] === undefined && typeof label === "string") {
    extra["aria-label"] = label;
  }
  if ("title" in childProps) extra.title = undefined;

  const cloned = React.cloneElement(child, extra);

  return (
    <>
      {cloned}
      {mounted && anchor
        ? createPortal(
            <Bubble anchor={anchor} side={side} label={label} shortcut={shortcut} />,
            document.body
          )
        : null}
    </>
  );
}
