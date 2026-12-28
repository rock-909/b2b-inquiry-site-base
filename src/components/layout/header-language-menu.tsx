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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface LanguageMenuState {
  open: boolean;
  pathname: string;
}

interface HeaderLanguageMenuProps {
  initialOpen?: boolean;
  locale: ConfiguredLocale;
}

const LANGUAGE_OPTIONS = LOCALES_CONFIG.locales.map((locale) => ({
  locale,
  label: LOCALES_CONFIG.displayNames[locale],
}));

export function HeaderLanguageMenu({
  initialOpen = false,
  locale,
}: HeaderLanguageMenuProps) {
  const pathname = usePathname();
  const tAccessibility = useTranslations("accessibility");
  const tNavigation = useTranslations("navigation");
  const currentLocale = locale;
  const currentLanguageLabel = LOCALES_CONFIG.displayNames[currentLocale];
  const localeSwitchHref = useLocaleSwitchHref(pathname);
  const [menuState, setMenuState] = useState<LanguageMenuState>(() => ({
    open: initialOpen,
    pathname,
  }));
  // 持久页头切路由时在渲染期清掉保存的展开状态，返回旧路径时菜单不会重开。
  if (menuState.pathname !== pathname) {
    setMenuState({ open: false, pathname });
  }
  const open = menuState.pathname === pathname && menuState.open;

  return (
    <DropdownMenu
      modal={false}
      highlightItemOnHover={false}
      open={open}
      onOpenChange={(nextOpen) => setMenuState({ open: nextOpen, pathname })}
    >
      <DropdownMenuTrigger
        type="button"
        openOnHover
        delay={0}
        closeDelay={80}
        data-testid="language-toggle-button"
        aria-label={tAccessibility("language", {
          language: currentLanguageLabel,
        })}
        className={cn(
          "inline-flex min-h-8 max-w-full items-center justify-center gap-1.5 rounded-[var(--control-radius)] px-3 py-1 text-sm font-medium [overflow-wrap:anywhere] text-muted-foreground",
          "transition-colors duration-150 ease-out hover:text-foreground data-[popup-open]:text-foreground",
        )}
      >
        <Globe aria-hidden="true" className="size-4" />
        <span data-testid="language-current-label" translate="no">
          {LOCALES_CONFIG.displayNames[currentLocale]}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </DropdownMenuTrigger>

      <DropdownMenuPortal>
        <DropdownMenuPositioner sideOffset={6} align="end">
          <DropdownMenuContent
            aria-label={tNavigation("language")}
            data-testid="language-dropdown-content"
          >
            <div className="space-y-0.5">
              {LANGUAGE_OPTIONS.map((option) => {
                const isCurrent = option.locale === currentLocale;
                const optionContent = (
                  <>
                    <span lang={option.locale} translate="no">
                      {option.label}
                    </span>
                    {isCurrent ? (
                      <Check aria-hidden="true" className="ml-auto size-4" />
                    ) : null}
                  </>
                );

                if (isCurrent) {
                  return (
                    <DropdownMenuItem
                      key={option.locale}
                      aria-current="true"
                      className="text-foreground data-[disabled]:opacity-100"
                      data-locale={option.locale}
                      data-testid={`language-option-${option.locale}`}
                      disabled
                    >
                      {optionContent}
                    </DropdownMenuItem>
                  );
                }

                return (
                  <DropdownMenuLinkItem
                    key={option.locale}
                    data-locale={option.locale}
                    data-testid={`language-option-${option.locale}`}
                    render={
                      <FinalUrlLink
                        href={localeSwitchHref(option.locale)}
                        hrefLang={option.locale}
                        onClick={() => rememberPreferredLocale(option.locale)}
                        translate="no"
                      >
                        {optionContent}
                      </FinalUrlLink>
                    }
                  />
                );
              })}
            </div>
          </DropdownMenuContent>
        </DropdownMenuPositioner>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}
