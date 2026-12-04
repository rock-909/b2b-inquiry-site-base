/**
 * @vitest-environment jsdom
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HeaderNavMenuBar,
  type HeaderNavItem,
} from "@/components/layout/header-nav-menu";

const mockPathname = vi.hoisted(() => ({ current: "/" }));

vi.mock("@/i18n/routing", () => ({
  Link: ({
    prefetch: _prefetch,
    ...props
  }: ComponentProps<"a"> & {
    prefetch?: boolean;
  }) => <a {...props} />,
  usePathname: () => mockPathname.current,
}));

const ITEMS: HeaderNavItem[] = [
  {
    key: "products",
    label: "Products",
    groups: [
      {
        key: "catalog",
        label: "Catalog",
        links: [{ key: "all", href: "/products", label: "All products" }],
      },
    ],
  },
  { key: "contact", label: "Contact", href: "/contact" },
];

describe("HeaderNavMenuBar", () => {
  beforeEach(() => {
    mockPathname.current = "/";
  });

  it("stays closed after navigating away and returning to the route where it opened", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<HeaderNavMenuBar items={ITEMS} />);
    const trigger = screen.getByRole("button", { name: "Products" });

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    // 持久页头不卸载：先换到别的路径，再像浏览器后退一样回到原路径。
    mockPathname.current = "/contact";
    rerender(<HeaderNavMenuBar items={ITEMS} />);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    mockPathname.current = "/";
    rerender(<HeaderNavMenuBar items={ITEMS} />);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(
      document.getElementById("header-nav-panel-products"),
    ).toHaveAttribute("hidden");
  });
});
