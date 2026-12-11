"use client";

// global-error 替换根布局，不带全局样式，需要自己引入。
import "@/app/globals.css";
import { useEffect } from "react";
import { isPublicRuntimeDevelopment } from "@/lib/public-runtime-env";

interface GlobalErrorProps {
  error: Error & { digest?: string };
  retry: () => void;
}

const GLOBAL_ERROR_LOCALE = "en" as const;
const HOME_HREF = "/";

const translations = {
  title: "Something went wrong!",
  description:
    "We apologize for the inconvenience. An unexpected error has occurred.",
  tryAgain: "Try again",
  goHome: "Go to homepage",
  devDetails: "Error Details (Development Only)",
} as const;

async function reportGlobalError(error: Error): Promise<void> {
  const { logger } = await import("@/lib/logger");
  logger.error("Global error caught", error);
}

export default function GlobalError({ error, retry }: GlobalErrorProps) {
  useEffect(() => {
    reportGlobalError(error).catch(() => undefined);
  }, [error]);

  return (
    <html lang={GLOBAL_ERROR_LOCALE}>
      <body>
        <div className="flex min-h-dvh flex-col items-center justify-center bg-background px-4">
          <div className="mx-auto max-w-md text-center">
            <h1 className="mb-4 text-2xl font-bold text-foreground">
              {translations.title}
            </h1>
            <p className="mb-6 text-muted-foreground">
              {translations.description}
            </p>
            {isPublicRuntimeDevelopment() && (
              <details className="mb-6 text-left">
                <summary className="cursor-pointer text-sm font-medium">
                  {translations.devDetails}
                </summary>
                <pre className="mt-2 overflow-auto rounded bg-muted p-2 text-xs">
                  {error.message}
                  {error.stack && (
                    <>
                      {"\n\n"}
                      {error.stack}
                    </>
                  )}
                </pre>
              </details>
            )}
            <div className="space-y-4">
              <button
                type="button"
                onClick={retry}
                className="inline-flex h-[var(--button-height-default)] w-full shrink-0 items-center justify-center rounded-[var(--button-radius)] bg-[var(--button-primary-bg)] px-5 py-2.5 text-sm font-semibold text-[var(--button-primary-fg)] transition-colors duration-150 hover:bg-[var(--button-primary-hover-bg)]"
                data-testid="try-again-button"
              >
                {translations.tryAgain}
              </button>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- 根布局已经失败，用整页跳转而不是客户端路由。 */}
              <a
                href={HOME_HREF}
                className="inline-flex h-[var(--button-height-default)] w-full shrink-0 items-center justify-center rounded-[var(--button-radius)] border-2 border-[var(--button-outline-border)] bg-transparent px-5 py-2.5 text-sm font-semibold text-[var(--button-outline-fg)] transition-colors duration-150 hover:bg-[var(--button-outline-hover-bg)]"
                data-testid="go-home-button"
              >
                {translations.goHome}
              </a>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
