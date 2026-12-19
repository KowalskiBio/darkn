// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isNotSignedInError,
  listProjects,
  login,
  NOT_SIGNED_IN,
  onAuthRequired,
} from "./tauri";

function jsonResponse(body: unknown, status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Unauthorized",
    text: async () => JSON.stringify(body),
  } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser auth transport", () => {
  it("treats a 401 project response as the distinct not-signed-in signal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ ok: false, error: NOT_SIGNED_IN }, 401),
      ),
    );
    const listener = vi.fn();
    const unsubscribe = onAuthRequired(listener);

    const error = await listProjects().catch((cause: unknown) => cause);
    unsubscribe();

    expect(isNotSignedInError(error)).toBe(true);
    expect((error as Error).message).toContain(NOT_SIGNED_IN);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not trigger the global auth flow for a bad login", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          { ok: false, error: "invalid username or password" },
          401,
        ),
      ),
    );
    const listener = vi.fn();
    const unsubscribe = onAuthRequired(listener);

    const error = await login("alice", "wrong").catch(
      (cause: unknown) => cause,
    );
    unsubscribe();

    expect((error as Error).message).toBe("invalid username or password");
    expect(isNotSignedInError(error)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("returns the identity from a successful login", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          { ok: true, result: { user: "alice", name: "Alice Example" } },
          200,
        ),
      ),
    );

    await expect(login("alice", "secret")).resolves.toEqual({
      user: "alice",
      name: "Alice Example",
    });
  });
});
