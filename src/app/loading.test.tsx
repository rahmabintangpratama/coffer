import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSummary } from "@/lib/types";
import { App } from "./App";
import ConnectedApp from "./ConnectedApp";
import { useSession } from "./session";

// AC-22.11, C-71: while a route's code and copy load, the page says so; it is never empty.
const connection: ConnectionSummary = {
  id: "c1", name: "n", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1",
  addressingStyle: "path", bucket: "photos", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); }); });
afterEach(() => {
  vi.unstubAllGlobals();
  useSession.getState().disconnect();
  window.location.hash = "";
});

describe("loading states", () => {
  it("shows one before the connected app itself has loaded", () => {
    useSession.getState().connect(connection);
    render(<App />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
  });

  for (const route of ["/", "/files", "/starred", "/recent", "/trash", "/storage"]) {
    it(`the page ${route} is not empty while it loads`, () => {
      window.location.hash = `#${route}`;
      useSession.getState().connect(connection);
      render(<ConnectedApp connection={connection} />);
      const loading = within(screen.getByRole("main")).getByRole("status", { name: "Loading" });
      expect(loading.querySelector('[data-component="Skeleton"]')).not.toBeNull();
    });
  }

  it("Settings is not empty from its first frame", () => {
    window.location.hash = "#/settings/security";
    useSession.getState().connect(connection);
    render(<ConnectedApp connection={connection} />);
    const main = within(screen.getByRole("main"));
    expect(main.queryByRole("status", { name: "Loading" }) ?? main.queryByRole("heading", { level: 1, name: "Settings" })).not.toBeNull();
  });
});
