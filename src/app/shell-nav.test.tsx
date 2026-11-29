import { render, screen, within } from "@testing-library/react";
import { Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutContext, type LayoutMode } from "@/components/layout";
import { loadCopyGroups } from "@/lib/i18n";
import type { ConnectionSummary } from "@/lib/types";
import { AppBar } from "./AppBar";
import { BottomNav } from "./BottomNav";
import { NavRail } from "./NavRail";
import { SettingsScreen } from "./screens/SettingsScreen";
import { useSession } from "./session";
import { Sidebar } from "./Sidebar";

// AC-22.2, AC-22.8 to AC-22.10: the top of the navigation is the same on every page, with one style for the current item.
const connection: ConnectionSummary = {
  id: "c1", name: "Cloudflare R2 · family-photos", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1",
  addressingStyle: "path", bucket: "family-photos", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};
const CURRENT = "aria-[current=page]:bg-accent-subtle";

const at = (layout: LayoutMode, node: React.ReactNode) =>
  render(
    <LayoutContext value={layout}>
      <Router hook={useHashLocation}>{node}</Router>
    </LayoutContext>,
  );

beforeAll(async () => { await loadCopyGroups("conn", "sec", "ro", "stored", "ob"); });
beforeEach(() => { window.location.hash = "#/settings"; useSession.setState({ connection, saved: [] }); });

describe("the sidebar and the rail", () => {
  it("start with the mark, the wordmark and the collapse button, above New and the destinations", () => {
    at("sidebar", <Sidebar collapsed={false} onToggle={vi.fn()} />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const top = nav.querySelector('[data-component="NavBrand"]');
    expect(top).toHaveTextContent("Coffer");
    expect(top?.querySelector('[data-component="CofferMark"]')).not.toBeNull();
    expect(within(top as HTMLElement).getByRole("button", { name: "Collapse sidebar" })).toHaveAttribute("title", "Collapse sidebar");
    const order = [top, document.getElementById("coffer-sidebar-new"), within(nav).getByRole("link", { name: "Home" })];
    for (let index = 1; index < order.length; index += 1) {
      expect(order[index - 1]?.compareDocumentPosition(order[index] as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("collapsed keeps the mark and the toggle, and names and titles every icon", async () => {
    at("sidebar", <Sidebar collapsed onToggle={vi.fn()} />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav.querySelector('[data-component="NavBrand"] [data-component="CofferMark"]')).not.toBeNull();
    expect(within(nav).getByRole("button", { name: "Expand sidebar" })).toHaveAttribute("title");
    expect(within(nav).getByRole("link", { name: "Starred" })).toHaveAttribute("title", "Starred");
    expect(await within(nav).findByRole("button", { name: /^Switch connection:/ })).toHaveAttribute("title", connection.name);
  });

  it("the rail has the mark and a title on each destination", () => {
    at("rail", <NavRail />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav.querySelector('[data-component="NavBrand"] [data-component="CofferMark"]')).not.toBeNull();
    expect(within(nav).getByRole("link", { name: "Trash" })).toHaveAttribute("title", "Trash");
  });

  it("the switcher shows the bucket only, with the full name as its title", async () => {
    at("sidebar", <Sidebar collapsed={false} onToggle={vi.fn()} />);
    const button = await screen.findByRole("button", { name: /^Switch connection:/ });
    expect(button).toHaveTextContent(/^family-photos$/);
    expect(button).toHaveAttribute("title", connection.name);
  });

  for (const [layout, id] of [["sidebar", "coffer-sidebar-new"], ["rail", "coffer-rail-new"]] as const) {
    it(`AC-22.10 the ${layout} keeps a slot of a button's height for New and draws no button of its own`, () => {
      // Also on a read-only key: there is nothing to switch off.
      useSession.setState({ connection: { ...connection, access: "readOnly" } });
      at(layout, layout === "sidebar" ? <Sidebar collapsed={false} onToggle={vi.fn()} /> : <NavRail />);
      expect(screen.queryByRole("button", { name: "New" })).toBeNull();
      const slot = document.getElementById(id);
      expect(slot).toBeEmptyDOMElement();
      expect(slot).toHaveClass("min-h-(--cf-size-control-md)");
      expect(slot).not.toHaveClass("empty:hidden");
    });
  }
});

describe("AC-22.8 one style for the current item", () => {
  it("navigation, bottom bar and the Settings list mark it the same way, with no halo behind the icon", () => {
    window.location.hash = "#/settings/about";
    at("rail", <><NavRail /><BottomNav onMore={vi.fn()} moreOpen={false} moreRef={{ current: null }} /><SettingsScreen connection={connection} notify={vi.fn()} /></>);
    const current = screen.getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.length).toBe(2);
    for (const link of current) {
      expect(link).toHaveClass(CURRENT);
      expect(link.innerHTML).not.toContain("bg-accent-subtle");
    }
  });
});

describe("AC-22.8 More on a phone", () => {
  const more = () => screen.getByRole("button", { name: "More" });
  for (const route of ["/trash", "/storage", "/settings", "/settings/about"]) {
    it(`is marked as the current place on ${route}`, () => {
      window.location.hash = `#${route}`;
      at("compact", <BottomNav onMore={vi.fn()} moreOpen={false} moreRef={{ current: null }} />);
      expect(more()).toHaveAttribute("aria-current", "true");
      expect(more()).toHaveClass("aria-[current=true]:bg-accent-subtle");
    });
  }
  for (const route of ["/", "/files", "/starred", "/recent"]) {
    it(`is not on ${route}`, () => {
      window.location.hash = `#${route}`;
      at("compact", <BottomNav onMore={vi.fn()} moreOpen={false} moreRef={{ current: null }} />);
      expect(more()).not.toHaveAttribute("aria-current");
    });
  }
});

describe("the app bar", () => {
  it("carries no logo from 768 px, and is not drawn there at all without anything to show", () => {
    at("sidebar", <AppBar />);
    expect(screen.queryByText("Coffer")).toBeNull();
    expect(screen.queryByRole("banner")).toBeNull();
  });

  it("keeps the logo below 768 px", () => {
    at("compact", <AppBar />);
    expect(screen.getByRole("banner")).toHaveTextContent("Coffer");
  });
});
