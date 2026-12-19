// @vitest-environment jsdom
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginView } from "./LoginView";
import type { AuthUser } from "../lib/tauri";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function jsonResponse(body: unknown, status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    text: async () => JSON.stringify(body),
  } as Response;
}

function mount(onSignedIn: (user: AuthUser) => void): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(<LoginView onSignedIn={onSignedIn} />);
  });
}

function setInput(name: string, value: string): void {
  const input = host?.querySelector<HTMLInputElement>(`input[name='${name}']`);
  if (input === null || input === undefined) {
    throw new Error(`Missing input: ${name}`);
  }
  input.value = value;
}

async function submit(): Promise<void> {
  const form = host?.querySelector("form");
  if (form === null || form === undefined) {
    throw new Error("Missing login form");
  }
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  if (root !== null) {
    act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  vi.unstubAllGlobals();
});

describe("LoginView", () => {
  it("submits credentials and reports the signed-in user", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { ok: true, result: { user: "alice", name: "Alice Example" } },
        200,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSignedIn = vi.fn();
    mount(onSignedIn);

    setInput("username", "alice");
    setInput("password", "secret");
    await submit();

    expect(onSignedIn).toHaveBeenCalledWith({
      user: "alice",
      name: "Alice Example",
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      user: "alice",
      password: "secret",
    });
  });

  it("shows the server error for invalid credentials", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          { ok: false, error: "invalid username or password" },
          401,
        ),
      ),
    );
    const onSignedIn = vi.fn();
    mount(onSignedIn);

    setInput("username", "alice");
    setInput("password", "wrong");
    await submit();

    expect(onSignedIn).not.toHaveBeenCalled();
    expect(host?.querySelector("[role='alert']")?.textContent).toContain(
      "invalid username or password",
    );
  });

  it("validates empty fields before calling the server", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mount(vi.fn());

    await submit();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(host?.querySelector("[role='alert']")?.textContent).toContain(
      "Enter your username and password",
    );
  });
});
