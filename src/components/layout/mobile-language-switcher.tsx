"use client";

import { useState } from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import { FinalUrlLink, usePathname } from "@/i18n/routing";
import {
  LOCALES_CONFIG,
  type ConfiguredLocale,
} from "@/config/paths/locales-config";
import { cn } from "@/lib/utils";
import { useLocaleSwitchHref } from "@/components/layout/use-locale-switch-href";
import { rememberPreferredLocale } from "@/lib/i18n/preferred-locale";

interface MobileLanguageSwitcherProps {
  locale: ConfiguredLocale;
}

const LANGUAGE_OPTIONS = LOCALES_CONFIG.locales.map((locale) => ({
  locale,
  label: LOCALES_CONFIG.displayNames[locale],
}));

export function MobileLanguageSwitcher({
  locale,
}: MobileLanguageSwitcherProps) {
  const pathname = usePathname();
  const localeSwitchHref = useLocaleSwitchHref(pathname);
  const tAccessibility = useTranslations("accessibility");
  const tNavigation = useTranslations("navigation");
  const currentLocale = locale;
  const currentLanguageLabel = LOCALES_CONFIG.displayNames[currentLocale];
  const [open, setOpen] = useState(false);

  return (
    <details
      className="group max-w-full min-w-0"
      data-testid="mobile-language-switcher"
      onToggle={(event) => setOpen(event.currentTarget.open)}
      translate="no"
    >
      <summary
        className="flex min-h-11 max-w-full min-w-0 cursor-pointer list-none flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-[var(--control-radius)] px-1.5 py-2 text-base font-medium [overflow-wrap:anywhere] text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground [&::-webkit-details-marker]:hidden"
        aria-label={tAccessibility("language", {
          language: currentLanguageLabel,
        })}
        data-testid="mobile-language-trigger"
      >
        <span className="flex max-w-full min-w-0 items-center gap-1.5">
          <Globe aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {tNavigation("language")}
          </span>
        </span>
        <span className="flex max-w-full min-w-0 items-center gap-1.5">
          <span
            className="min-w-0 [overflow-wrap:anywhere]"
            lang={currentLocale}
          >
            {currentLanguageLabel}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </span>
      </summary>

      <div className="mt-1 space-y-0.5">
        {LANGUAGE_OPTIONS.map((option) =>
          option.locale === currentLocale ? (
            <span
              key={option.locale}
              aria-current="true"
              lang={option.locale}
              className="flex min-h-11 max-w-full min-w-0 items-center justify-between gap-1.5 rounded-[var(--control-radius)] py-2 pr-1.5 pl-3 text-base font-medium [overflow-wrap:anywhere] text-foreground"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {option.label}
              </span>
              <Check aria-hidden="true" className="size-4 shrink-0" />
            </span>
          ) : (
            <FinalUrlLink
              key={option.locale}
              href={localeSwitchHref(option.locale)}
              hrefLang={option.locale}
              prefetch={false}
              onClick={() => rememberPreferredLocale(option.locale)}
              className={cn(
                "flex min-h-11 max-w-full min-w-0 items-center justify-between gap-1.5 rounded-[var(--control-radius)] py-2 pr-1.5 pl-3 text-base font-medium [overflow-wrap:anywhere] text-muted-foreground",
                "transition-colors duration-150 ease-out hover:text-foreground focus-visible:text-foreground",
              )}
              data-locale={option.locale}
              data-testid={`mobile-language-option-${option.locale}`}
              lang={option.locale}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {option.label}
              </span>
            </FinalUrlLink>
          ),
        )}
      </div>
    </details>
  );
}
