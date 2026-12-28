import { NavigationPending } from "@/components/navigation/navigation-pending";
import type { ComponentProps, MouseEventHandler, ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { PATHS_CONFIG } from "@/config/paths/paths-config";
import {
  SINGLE_SITE_NAVIGATION,
  type SiteNavigationItem,
} from "@/config/single-site-navigation";
import {
  filterVisibleNavigationItems,
  isActivePath,
  resolvePublicStaticAssetHref,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { Link } from "@/i18n/routing";
import { buttonVariants } from "@/components/ui/button-variants";

export interface MobileNavigationLinksProps extends Omit<
  ComponentProps<"nav">,
  "children"
> {
  contactSalesLabel?: string;
  currentPathname?: string;
  languageSwitcher?: ReactNode;
  onNavigate?: MouseEventHandler<HTMLAnchorElement>;
}

export function MobileNavigationLinks({
  className,
  contactSalesLabel,
  currentPathname,
  languageSwitcher,
  onNavigate,
  ...props
}: MobileNavigationLinksProps) {
  const t = useTranslations("navigation");
  const tAccessibility = useTranslations("accessibility");
  const resolvedContactSalesLabel = contactSalesLabel ?? t("contactSales");
  const contactHref = PATHS_CONFIG.contact;
  const visibleNavigationItems = filterVisibleNavigationItems(
    SINGLE_SITE_NAVIGATION,
  );

  return (
    <nav
      aria-label={tAccessibility("mobileNavigation")}
      className={cn("flex max-w-full min-w-0 flex-col space-y-1", className)}
      {...props}
    >
      {visibleNavigationItems.length > 0 ? (
        <ul className="min-w-0 space-y-1">
          {visibleNavigationItems.map((item) => {
            if (item.groups) {
              return (
                <li key={item.key} className="min-w-0">
                  <MobileNavigationGroups
                    item={item}
                    currentPathname={currentPathname}
                    onNavigate={onNavigate}
                  />
                </li>
              );
            }
            const isActive =
              typeof currentPathname === "string" &&
              isActivePath(currentPathname, item.href);

            return (
              <li key={item.key} className="min-w-0">
                <Link
                  href={item.href as "/"}
                  prefetch={false}
                  className={cn(
                    "flex min-h-11 max-w-full min-w-0 items-center rounded-[var(--control-radius)] px-3 py-2 text-base font-medium [overflow-wrap:anywhere] transition-colors duration-150 ease-out",
                    isActive
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  aria-current={isActive ? "page" : undefined}
                  onClick={onNavigate}
                >
                  {t(item.messageKey)}
                  <NavigationPending />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="pt-3">
        <Link
          href={contactHref}
          prefetch={false}
          className={buttonVariants({
            className: "min-h-11 w-full text-base",
          })}
          onClick={onNavigate}
        >
          {resolvedContactSalesLabel}
          <NavigationPending />
        </Link>
      </div>
      {languageSwitcher ? (
        <div className="mt-4 min-w-0 border-t border-border pt-4">
          {languageSwitcher}
        </div>
      ) : null}
    </nav>
  );
}

const SUB_LINK_CLASS =
  "flex min-h-11 max-w-full min-w-0 items-center gap-1 rounded-[var(--control-radius)] px-3 py-2 text-base [overflow-wrap:anywhere] text-foreground";

// 带 groups 的项在抽屉里用原生 details 折叠展开（同 Vercel），无 JS 也能用。
// 仅由已完成过滤的 MobileNavigationLinks 调用，此处直接渲染非空分组。
function MobileNavigationGroups({
  item,
  currentPathname,
  onNavigate,
}: {
  item: Extract<SiteNavigationItem, { groups: readonly unknown[] }>;
  currentPathname?: string | undefined;
  onNavigate?: MouseEventHandler<HTMLAnchorElement> | undefined;
}) {
  const t = useTranslations("navigation");

  return (
    <details
      name="mobile-navigation-groups"
      className="group max-w-full min-w-0"
    >
      <summary className="flex min-h-11 max-w-full min-w-0 cursor-pointer list-none items-center justify-between gap-2 rounded-[var(--control-radius)] px-3 py-2 text-base font-medium [overflow-wrap:anywhere] text-muted-foreground transition-colors duration-150 ease-out group-open:text-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        {t(item.messageKey)}
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-current transition-transform duration-150 ease-out group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="flex min-w-0 flex-col gap-6 px-3 pt-2 pb-4">
        {item.groups.map((group) => (
          <div key={group.key} className="min-w-0">
            <div className="mb-2 max-w-full min-w-0 text-sm font-medium [overflow-wrap:anywhere] text-muted-foreground">
              {t(group.messageKey)}
            </div>
            <ul
              aria-label={t(group.messageKey)}
              className="-mx-3 flex min-w-0 flex-col"
            >
              {group.links.map((link) => {
                const staticAssetHref = link.external
                  ? null
                  : resolvePublicStaticAssetHref(link.href);
                return (
                  <li key={link.key} className="min-w-0">
                    {link.external ? (
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={SUB_LINK_CLASS}
                        onClick={onNavigate}
                      >
                        {t(link.messageKey)}
                        <span aria-hidden="true" className="shrink-0">
                          ↗
                        </span>
                      </a>
                    ) : staticAssetHref !== null ? (
                      // public/ 下的静态资源不带语言前缀，绕过 next-intl Link 并使用规范化 manifest 路径避免 404。
                      <a
                        href={staticAssetHref}
                        className={SUB_LINK_CLASS}
                        onClick={onNavigate}
                      >
                        {t(link.messageKey)}
                      </a>
                    ) : (
                      <Link
                        href={link.href as "/"}
                        prefetch={false}
                        className={SUB_LINK_CLASS}
                        aria-current={
                          currentPathname !== undefined &&
                          isActivePath(currentPathname, link.href)
                            ? "page"
                            : undefined
                        }
                        onClick={onNavigate}
                      >
                        {t(link.messageKey)}
                        <NavigationPending />
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}
