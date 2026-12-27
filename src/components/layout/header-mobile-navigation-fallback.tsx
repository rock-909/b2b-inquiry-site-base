import type { MouseEventHandler, ReactNode } from "react";

interface MobileNavigationFallbackProps {
  children?: ReactNode;
  onActivate: MouseEventHandler<HTMLElement>;
  openMenuLabel: string;
}

export function MobileNavigationFallback({
  children,
  onActivate,
  openMenuLabel,
}: MobileNavigationFallbackProps) {
  return (
    <details
      className="header-mobile-nav-fallback relative"
      data-testid="header-mobile-navigation-fallback"
    >
      <summary
        className="header-mobile-nav-fallback-trigger relative inline-flex size-[min(2.5rem,44px)] cursor-pointer list-none items-center justify-center rounded-[var(--control-radius)] text-foreground transition-colors duration-150 ease-out hover:bg-muted [&::-webkit-details-marker]:hidden"
        aria-controls="mobile-navigation"
        data-testid="header-mobile-menu-button"
        onClick={onActivate}
      >
        <svg
          aria-hidden="true"
          className="size-4"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            d="M4 7h16M4 12h16M4 17h16"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
          />
        </svg>
        <span
          className="sr-only"
          data-testid="header-mobile-menu-label"
          translate="no"
        >
          {openMenuLabel}
        </span>
      </summary>
      {children ? (
        <div
          id="mobile-navigation"
          className="header-mobile-nav-fallback-panel absolute top-full right-0 z-50 mt-2 max-h-[calc(100dvh-var(--header-height)-var(--header-panel-top-offset,0px)-env(safe-area-inset-top,0px)-1rem)] w-[min(20rem,calc(100vw-2rem))] scroll-py-[min(0.75rem,12px)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-[min(0.75rem,12px)] text-popover-foreground shadow-lg"
          data-testid="header-mobile-navigation-fallback-panel"
        >
          {children}
        </div>
      ) : null}
    </details>
  );
}
