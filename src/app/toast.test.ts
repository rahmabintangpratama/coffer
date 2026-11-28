import { beforeEach, describe, expect, it } from "vitest";
import { useToasts } from "./toast";

beforeEach(() => {
  useToasts.setState({ toasts: [] });
});

describe("toast store", () => {
  it("adds toasts with increasing ids and removes one by id", () => {
    const first = useToasts.getState().push({ message: "One" });
    const second = useToasts.getState().push({ message: "Two", actionLabel: "Undo", onAction: () => undefined });
    expect(second).toBeGreaterThan(first);
    expect(useToasts.getState().toasts.map((toast) => toast.message)).toEqual(["One", "Two"]);

    useToasts.getState().dismiss(first);
    expect(useToasts.getState().toasts.map((toast) => toast.message)).toEqual(["Two"]);
  });

  it("AC-36.8 withdraws a toast whose Undo depends on keys a later operation touches, and only that one", () => {
    const store = useToasts.getState();
    store.push({ message: "Moved a", actionLabel: "Undo", onAction: () => undefined, about: ["dst/a.txt"] });
    store.push({ message: "Moved folder", actionLabel: "Undo", onAction: () => undefined, about: ["dst/docs/"] });
    store.push({ message: "Moved b", actionLabel: "Undo", onAction: () => undefined, about: ["dst/b.txt"] });
    store.push({ message: "Starred" });
    useToasts.getState().supersede(["dst/a.txt", "dst/docs/inner.txt"]);
    expect(useToasts.getState().toasts.map((toast) => toast.message)).toEqual(["Moved b", "Starred"]);
    // A folder operation reaches the keys inside it.
    useToasts.getState().supersede(["dst/"]);
    expect(useToasts.getState().toasts.map((toast) => toast.message)).toEqual(["Starred"]);
  });
});

