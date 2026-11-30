import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TransferPanel } from "./TransferPanel";
import { discardPaused, resumePaused, startOverPaused } from "./paused";
import { cancelTransfer, dismissTransfer } from "./queue";
import { type PausedUpload, useTransfers, type Transfer } from "./store";

vi.mock("./queue", () => ({ cancelTransfer: vi.fn(), retryTransfer: vi.fn(), dismissTransfer: vi.fn() }));
vi.mock("./paused", () => ({ resumePaused: vi.fn(() => Promise.resolve()), discardPaused: vi.fn(() => Promise.resolve()), startOverPaused: vi.fn(() => Promise.resolve()) }));

const transfer = (over: Partial<Transfer>): Transfer => ({ id: "t1", name: "movie.mp4", folder: "videos", size: 1024 * 1024 * 100, bytesDone: 0, status: "running", ...over });

const paused = (over: Partial<PausedUpload> = {}): PausedUpload => ({
  id: "u1", name: "big.iso", folder: "backups", partsDone: 2, partsTotal: 5,
  connection: { id: "c1", name: "n", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1", addressingStyle: "path", bucket: "b", access: "readWrite", createdAt: "2026-01-01T00:00:00Z" },
  record: { id: "u1", connectionId: "c1", endpoint: "https://s3.example.test", bucket: "b", key: "backups/big (1).iso", uploadId: "up", partSize: 8, size: 40, parts: [], startedAt: "2026-11-28T00:00:00Z", file: { name: "big.iso", lastModified: 1 }, sample: "ab" },
  ...over,
});

const resizeObservers: { callback: () => void }[] = [];
beforeEach(() => {
  useTransfers.getState().reset();
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resizeObservers.push({ callback }); } observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  resizeObservers.length = 0;
  document.documentElement.style.removeProperty("--cf-tray-height");
});

describe("the page keeps clear of the panel", () => {
  it("publishes the panel's height for the page's bottom padding while it shows, and takes it back when it goes", () => {
    useTransfers.getState().add([transfer({})]);
    const { unmount } = render(<TransferPanel />);
    expect(document.documentElement.style.getPropertyValue("--cf-tray-height")).toMatch(/^\d+px$/);
    unmount();
    expect(document.documentElement.style.getPropertyValue("--cf-tray-height")).toBe("");
  });

  it("publishes nothing when there is nothing to show", () => {
    render(<TransferPanel />);
    expect(document.documentElement.style.getPropertyValue("--cf-tray-height")).toBe("");
  });
});

describe("FR-44 transfer panel", () => {
  it("renders nothing without transfers", () => {
    const { container } = render(<TransferPanel />);
    expect(container).toBeEmptyDOMElement();
  });

  it("AC-44.1 shows the count and a progressbar with a text value", () => {
    useTransfers.getState().add([transfer({ bytesDone: 1024 * 1024 * 25 }), transfer({ id: "t2", name: "b.txt", status: "queued", size: 10 })]);
    render(<TransferPanel />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Uploading 2 items");
    const bar = screen.getByRole("progressbar", { name: "movie.mp4" });
    expect(bar).toHaveAttribute("aria-valuenow", "25");
    expect(bar).toHaveAttribute("aria-valuetext", "25% · 25.0 MiB of 100.0 MiB");
    expect(screen.getByRole("progressbar", { name: "b.txt" })).toHaveAttribute("aria-valuetext", "Waiting");
  });

  it("AC-44.1 collapses to its header", async () => {
    useTransfers.getState().add([transfer({})]);
    render(<TransferPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Collapse" }));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("heading", { level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show" })).toHaveAttribute("aria-expanded", "false");
  });

  it("AC-44.2 a failed row says why and offers Try again", () => {
    useTransfers.getState().add([transfer({ status: "failed", error: "accessDenied" })]);
    render(<TransferPanel />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("1 upload failed");
    expect(screen.getByRole("alert")).toHaveTextContent("This key isn’t allowed to write here.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("AC-41.3 each unfinished row has a Cancel upload button named with the file", async () => {
    useTransfers.getState().add([transfer({})]);
    render(<TransferPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel upload: movie.mp4" }));
    expect(cancelTransfer).toHaveBeenCalledWith("t1");
  });

  it("shows the finished count and Dismiss clears it", async () => {
    useTransfers.getState().add([transfer({ status: "done", bytesDone: 1024 * 1024 * 100 })]);
    render(<TransferPanel />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Uploaded 1 item");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(useTransfers.getState().transfers).toEqual([]);
  });

  it("renders a hostile name as text", () => {
    useTransfers.getState().add([transfer({ name: "<img src=x onerror=alert(1)>" })]);
    const { container } = render(<TransferPanel />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("has no axe violations", async () => {
    useTransfers.getState().add([transfer({ bytesDone: 5 }), transfer({ id: "t2", name: "x", status: "failed", error: "network" })]);
    useTransfers.getState().addPaused([paused()]);
    const { container } = render(<TransferPanel />);
    await act(async () => { await Promise.resolve(); });
    expect(await axe(container)).toHaveNoViolations();
    expect(within(container).getAllByRole("listitem").length).toBeGreaterThan(2);
  });
});

describe("FR-42 paused uploads in the panel", () => {
  it("AC-42.1 says where it stopped, with Choose file and Discard", async () => {
    useTransfers.getState().addPaused([paused()]);
    const { container } = render(<TransferPanel />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Upload paused");
    expect(screen.getByText("Upload paused when the page reloaded")).toBeInTheDocument();
    expect(screen.getByText(/stopped at part 3 of 5\. Choose the file again to continue\./)).toHaveTextContent("big.iso");
    expect(screen.getByRole("button", { name: "Choose file: big.iso" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Discard: big.iso" }));
    expect(discardPaused).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }));
    // Nothing to dismiss: a paused upload is continued or discarded.
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("AC-42.2 Choose file opens the picker and hands the file over, the same one again too", async () => {
    useTransfers.getState().addPaused([paused()]);
    render(<TransferPanel />);
    const input = screen.getByTestId<HTMLInputElement>("resume-file");
    const opened = vi.spyOn(input, "click");
    await userEvent.click(screen.getByRole("button", { name: "Choose file: big.iso" }));
    expect(opened).toHaveBeenCalled();
    const file = new File(["x"], "big.iso");
    await userEvent.upload(input, file);
    await userEvent.upload(input, file);
    expect(resumePaused).toHaveBeenCalledTimes(2);
    expect(resumePaused).toHaveBeenLastCalledWith(expect.objectContaining({ id: "u1" }), file);
  });

  it.each([
    ["mismatch", /That isn’t the same file\. Choose .*big\.iso.* as it was/],
    ["busy", /This upload is running in another tab\./],
    ["discardFailed", /Couldn’t discard it\./],
  ] as const)("AC-42.3 says why (%s)", (problem, message) => {
    useTransfers.getState().addPaused([paused({ problem })]);
    render(<TransferPanel />);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
  });

  it("AC-42.14 other content: says that continuing would corrupt it, and offers Start over and Discard", async () => {
    useTransfers.getState().addPaused([paused({ problem: "changed" })]);
    const { container } = render(<TransferPanel />);
    expect(screen.getByRole("alert")).toHaveTextContent(/big\.iso.* has other content than when the upload started, so continuing it would corrupt the file\./);
    await userEvent.click(screen.getByRole("button", { name: "Start over: big.iso" }));
    expect(startOverPaused).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }));
    expect(screen.getByRole("button", { name: "Discard: big.iso" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Choose file: big.iso" })).toBeEnabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("AC-42.15 an upload recorded without a sample offers Discard only", async () => {
    const row = paused();
    delete row.record.sample;
    useTransfers.getState().addPaused([row]);
    const { container } = render(<TransferPanel />);
    expect(screen.getByText(/can’t be continued: an earlier version of Coffer started it/)).toHaveTextContent("big.iso");
    expect(screen.queryByRole("button", { name: /Choose file/ })).toBeNull();
    expect(screen.queryByTestId("resume-file")).toBeNull();
    expect(screen.getByRole("button", { name: "Discard: big.iso" })).toBeEnabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("AC-44.2 SE-10 a continued upload the key may not do names the permission it needs", () => {
    useTransfers.getState().add([transfer({ status: "failed", error: "accessDenied", resumed: true })]);
    render(<TransferPanel />);
    expect(screen.getByRole("alert")).toHaveTextContent("This key isn’t allowed to continue this upload. A key limited by a policy also needs s3:ListMultipartUploadParts.");
  });

  it("AC-42.10 collapsed, the header carries a badge with the number of paused uploads", async () => {
    useTransfers.getState().addPaused([paused(), paused({ id: "u2", name: "b.bin" })]);
    const { container } = render(<TransferPanel />);
    expect(screen.queryByTestId("paused-badge")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Collapse" }));
    expect(screen.getByTestId("paused-badge")).toHaveTextContent("2 paused uploads");
    expect(screen.queryByRole("button", { name: /Choose file/ })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("AC-42.10 adding paused uploads opens a collapsed panel, once for each upload", () => {
    useTransfers.getState().setCollapsed(true);
    useTransfers.getState().addPaused([paused()]);
    useTransfers.getState().addPaused([paused()]);
    expect(useTransfers.getState().collapsed).toBe(false);
    expect(useTransfers.getState().paused).toHaveLength(1);
  });

  it("AC-42.5 says that an upload started again", () => {
    useTransfers.getState().add([transfer({ resumed: true, restarted: true })]);
    render(<TransferPanel />);
    expect(screen.getByRole("status")).toHaveTextContent("Your provider no longer had this upload, so it started again.");
  });

  it("D-55 Dismiss takes failed rows out through dismissTransfer, which keeps a stored upload", async () => {
    useTransfers.getState().add([transfer({ status: "failed", error: "network", resumed: true })]);
    render(<TransferPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismissTransfer).toHaveBeenCalledWith("t1");
    expect(cancelTransfer).not.toHaveBeenCalled();
  });
});
