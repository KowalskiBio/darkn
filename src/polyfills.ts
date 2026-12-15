// WKWebView has no Node globals; Plotly's deps (e.g. has-hover) expect them.
const w = window as typeof window & { global?: typeof globalThis };
w.global = w.global ?? window;